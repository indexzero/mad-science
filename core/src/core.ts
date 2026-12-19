// The fixer: applies validated declarative rules to the current document and
// keeps them true as the document changes.
//
// It fails closed. A rule is applied whole or not at all, only while its exact
// match count holds, only where the author supplied nothing it would
// overwrite, and only while what the patch declares is still true of the
// element. What it adds is remembered in a WeakMap keyed by the node, so the
// document carries no marker, and everything it adds can be taken back.

import { ATTRIBUTE_NAMES } from './schema.ts';
import type { Binding, Rule } from './schema.ts';
import { makeEvent, readyFields } from './events.ts';
import type {
  AdapterName,
  BrowserMetadata,
  BuildInfo,
  EventFields,
  EventKind,
  FixerEvent,
  Reason,
} from './events.ts';
import { UNDECLARED_PATH, contextOrigin, documentPath, matchScope, readContext, scopePath } from './scope.ts';
import type { DocumentContext } from './scope.ts';
import {
  currentRole,
  hasAuthorSemantics,
  hasNativeInteractiveRole,
  hasRole,
  insideNativeInteractive,
  isNativeLink,
  nameContainsVisibleText,
  resolvesEveryReference,
  supportsPatchStates,
} from './semantics.ts';
import { observeResources } from './net.ts';
import type { ResourceObserver } from './net.ts';

export interface Host {
  rules(): Rule[];
  report(event: FixerEvent): void;
  browserMetadata(): BrowserMetadata;
}

export type Clock = {
  now(): number;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
};

export type CoreOptions = {
  readonly window: any;
  readonly host: Host;
  readonly adapter: AdapterName;
  readonly build: BuildInfo;
  // The validated allowlist origins. The core runs only on a document whose
  // exact origin is one of these or the scope origin of one of its rules.
  readonly allowlist?: readonly string[];
  // Ids of rules the loader rejected; undefined where the id itself was bad.
  readonly invalidRuleIds?: readonly (string | undefined)[];
  readonly clock?: Clock;
  readonly debounceMs?: number;
  readonly maxEvaluationsPerSecond?: number;
};

export type Core = {
  // Requests one evaluation now, subject to the work budget.
  evaluate(): void;
  stop(): void;
  stats(): { evaluations: number };
};

type Written = { prior: string | null; current: string };

type NodeRecord = {
  attrs: Map<string, Written>;
  // True when this rule made the node answer the keyboard.
  keys: boolean;
  restores: number;
};

type Phase = 'new' | 'applied' | 'held' | 'frame' | 'out' | 'disabled';

type RuleState = {
  readonly rule: Rule;
  phase: Phase;
  // What holds the rule off while it is `held`, so one cause is reported once.
  cause: string;
  // Weak index of the nodes this rule has patched, so a revert can reach
  // them without the core keeping any node alive.
  readonly nodes: Set<WeakRef<Element>>;
  // True once the rule has written its patch in this document. Only then can
  // a node it holds no record for be a copy of one it patched.
  everApplied: boolean;
  // Times the rule was applied and then taken back on this page.
  flaps: number;
  // Events sent for this rule in this document.
  events: number;
  muted: boolean;
};

// A control the core makes answer the keyboard, and which keys it answers.
type KeyTarget = { readonly enter: boolean; readonly space: boolean; readonly role: string };

// A key press whose effect is decided once every listener on the page has
// seen the event.
type Decision = {
  readonly element: Element;
  readonly target: KeyTarget;
  readonly event: Event;
  clicked: boolean;
  timer: unknown;
};

// The one Space press in progress.
type Press = {
  readonly element: Element;
  readonly target: KeyTarget;
  readonly down: Event;
  // True when the keydown default was prevented by the core and by nobody
  // before it.
  ours: boolean;
  clicked: boolean;
};

// Why a rule whose count is right still cannot be applied.
type Misfit = { readonly kind: 'skipped' | 'drift'; readonly cause: string; readonly attrs?: string[] };

const DEBOUNCE_MS = 50;
const MAX_EVALUATIONS_PER_SECOND = 20;
const BUDGET_WINDOW_MS = 1000;
// How often the core puts back an attribute the page keeps removing before it
// gives the rule up for this document.
const MAX_RESTORES = 3;
// How often a rule may be applied and taken back on one page before it is
// stopped. Two rules that undo each other, or a page that keeps toggling a
// second match, would otherwise flip for as long as the page is open.
const MAX_FLAPS = 5;
// How many events one rule may send in one document. One `skipped` event with
// reason `budget` says the limit was reached; the rule keeps working.
const MAX_RULE_EVENTS = 256;
const REFERENCE_ATTRIBUTES = ['aria-labelledby', 'aria-describedby', 'aria-controls'] as const;

const IDLE: Core = { evaluate() {}, stop() {}, stats: () => ({ evaluations: 0 }) };

function windowClock(win: any): Clock {
  return {
    now: () => win.performance.now(),
    setTimeout: (callback, ms) => win.setTimeout(callback, ms),
    clearTimeout: (handle) => win.clearTimeout(handle),
  };
}

function hasModifier(event: KeyboardEvent): boolean {
  return event.ctrlKey || event.altKey || event.metaKey || event.shiftKey;
}

// The node an event was dispatched on, before any retargeting at a shadow
// boundary: a key typed in a field inside a patched host is the field's.
function firstTarget(event: Event): EventTarget | null {
  const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
  return path.length > 0 ? path[0] : event.target;
}

// The document's exact origin when the core may run on it, else null. The
// extension's match patterns cannot name a port, so a content script also
// lands on every other port of an allowlisted host; this is where such a
// document is turned away.
export function runsOn(win: any, rules: readonly Rule[], allowlist: readonly string[]): string | null {
  const context = readContext(win);
  const origin = context === null ? null : contextOrigin(context);
  if (origin === null) return null;
  return allowlist.includes(origin) || rules.some((rule) => rule.scope.origin === origin) ? origin : null;
}

export function startCore(options: CoreOptions): Core {
  const win: any = options.window;
  const host = options.host;
  const rules = host.rules();
  const allowlist = options.allowlist ?? [];
  // Decided once: a document cannot change its origin. Off the allowlist the
  // core sends nothing, observes nothing, and listens to nothing.
  const origin = runsOn(win, rules, allowlist);
  if (origin === null) return IDLE;

  const doc: Document = win.document;
  const clock = options.clock ?? windowClock(win);
  const debounceMs = options.debounceMs ?? DEBOUNCE_MS;
  const maxPerSecond = options.maxEvaluationsPerSecond ?? MAX_EVALUATIONS_PER_SECOND;

  const records = new WeakMap<Element, Map<string, NodeRecord>>();
  // Attribute writes made during the evaluation in progress, so the records
  // they queue can be told apart from the page's own mutations.
  const ownWrites = new Map<Element, Set<string>>();
  const states: RuleState[] = rules.map((rule) => ({
    rule,
    phase: 'new' as Phase,
    cause: '',
    nodes: new Set<WeakRef<Element>>(),
    everApplied: false,
    flaps: 0,
    events: 0,
    muted: false,
  }));
  const scopes = rules.map((rule) => rule.scope);
  const stamps: number[] = [];
  const keyTargets = new WeakMap<Element, KeyTarget>();
  const decisions = new Set<Decision>();
  const decisionFor = new WeakMap<Event, Decision>();
  let press: Press | null = null;
  let ownClick = false;
  let keysInstalled = false;
  let observer: MutationObserver | null = null;
  let resources: ResourceObserver | null = null;
  let debounce: unknown = null;
  let deferred: unknown = null;
  let budgetReported = false;
  let started = false;
  let stopped = false;
  let evaluations = 0;

  // An event about the document as a whole. Its path is a declared one.
  const emit = (kind: EventKind, fields?: EventFields): void => {
    try {
      const context = readContext(win);
      const path = context === null ? UNDECLARED_PATH : documentPath(context, scopes, allowlist);
      host.report(makeEvent(kind, origin, path, clock.now(), fields));
    } catch {
      // Reporting never breaks the page.
    }
  };

  // An event about one rule. Its path is the rule's own, wherever the page
  // has navigated to since. Each rule has a fixed number of events to spend.
  const report = (state: RuleState, kind: EventKind, fields: EventFields = {}): void => {
    if (state.muted) return;
    const over = state.events >= MAX_RULE_EVENTS;
    state.events += 1;
    state.muted = over;
    try {
      const path = scopePath(state.rule.scope);
      const sent: EventFields = over ? { ruleId: state.rule.id, reason: 'budget' } : { ruleId: state.rule.id, ...fields };
      host.report(makeEvent(over ? 'skipped' : kind, origin, path, clock.now(), sent));
    } catch {
      // Reporting never breaks the page.
    }
  };

  // The single place an attribute is written or removed. `name` is always one
  // of ATTRIBUTE_NAMES, taken from a validated patch.
  const writeAttribute = (element: Element, name: string, next: string | null): void => {
    let names = ownWrites.get(element);
    if (names === undefined) {
      names = new Set();
      ownWrites.set(element, names);
    }
    names.add(name);
    if (next === null) element.removeAttribute(name);
    else element.setAttribute(name, next);
  };

  const isVisible = (element: Element): boolean => {
    for (let node: Element | null = element; node !== null; node = node.parentElement) {
      if (node.hasAttribute('hidden')) return false;
      if (win.getComputedStyle(node).display === 'none') return false;
    }
    const visibility = win.getComputedStyle(element).visibility;
    return visibility !== 'hidden' && visibility !== 'collapse';
  };

  // Computes a state attribute from current DOM state. Throws on a selector
  // the engine rejects.
  const bindingState = (binding: Binding): string => {
    const target = doc.querySelector(binding.bind.selector);
    if (target === null) return 'false';
    if (binding.bind.when === 'present') return 'true';
    if (binding.bind.when === 'has-class') {
      const classes = (target.getAttribute('class') ?? '').split(/\s+/);
      return classes.includes(binding.bind.class as string) ? 'true' : 'false';
    }
    return isVisible(target) ? 'true' : 'false';
  };

  const desiredAttributes = (rule: Rule): [string, string][] => {
    const desired: [string, string][] = [];
    for (const name of ATTRIBUTE_NAMES) {
      const wanted = rule.patch[name];
      if (wanted === undefined) continue;
      desired.push([name, typeof wanted === 'string' ? wanted : bindingState(wanted)]);
    }
    return desired;
  };

  // --- keyboard -------------------------------------------------------------
  //
  // Enter activates on keydown and Space on keyup, as on a native button, and
  // activation is the element's own click(). The core does not act while the
  // key event is still travelling: it decides in a task of its own, after
  // every listener of the page has run. A page that handles the key itself,
  // on the control or by delegation from an ancestor, shows by then, either
  // because it cancelled the event or because its click already reached the
  // control, and the core adds no second activation.
  //
  // All of this is done from listeners on the window, found by a WeakMap
  // lookup of the event's first target. A patched element gets no listener.

  const activate = (element: Element, target: KeyTarget): void => {
    if (stopped || keyTargets.get(element) !== target) return;
    if (element.getAttribute('role') !== target.role) return;
    ownClick = true;
    try {
      (element as HTMLElement).click();
    } catch {
      // The page's own handler failed; that is the page's business.
    } finally {
      ownClick = false;
    }
  };

  const schedule = (decision: Decision): void => {
    if (decision.timer !== null) clock.clearTimeout(decision.timer);
    decision.timer = clock.setTimeout(() => {
      decisions.delete(decision);
      if (decision.event.defaultPrevented || decision.clicked) return;
      activate(decision.element, decision.target);
    }, 0);
  };

  const decideLater = (element: Element, target: KeyTarget, event: Event, clicked: boolean): void => {
    const decision: Decision = { element, target, event, clicked, timer: null };
    decisions.add(decision);
    decisionFor.set(event, decision);
    schedule(decision);
  };

  const targetOf = (event: Event): [Element, KeyTarget] | null => {
    const first = firstTarget(event);
    if (first === null || typeof first !== 'object') return null;
    const target = keyTargets.get(first as Element);
    return target === undefined ? null : [first as Element, target];
  };

  // First on the path, so no listener of the page can hide a key from it.
  const onKeydownFirst = (event: Event): void => {
    const key = event as KeyboardEvent;
    if (key.key !== 'Enter' && key.key !== ' ') return;
    const found = targetOf(key);
    if (found === null) return;
    const [element, target] = found;
    const plain = !key.isComposing && !hasModifier(key);
    if (key.key === 'Enter') {
      // One activation for one press: a held key does not repeat it.
      if (target.enter && plain && !key.repeat) decideLater(element, target, key, false);
      return;
    }
    if (!target.space) return;
    if (!plain) press = null;
    else if (!key.repeat) press = { element, target, down: key, ours: false, clicked: false };
  };

  // Queues a decision again, behind any timer a listener of the page set
  // while it handled the same event.
  const requeue = (event: Event): void => {
    const decision = decisionFor.get(event);
    if (decision !== undefined && decisions.has(decision)) schedule(decision);
  };

  // Last on the path. A Space keydown that nobody on the page cancelled is
  // cancelled here, so the page does not scroll under the control.
  const onKeydownLast = (event: Event): void => {
    requeue(event);
    const key = event as KeyboardEvent;
    if (key.key !== ' ' || key.isComposing || hasModifier(key) || key.defaultPrevented) return;
    const found = targetOf(key);
    if (found === null || !found[1].space) return;
    key.preventDefault();
    if (press !== null && press.down === key) press.ours = true;
  };

  const onKeyupFirst = (event: Event): void => {
    const key = event as KeyboardEvent;
    // Any key coming up ends the press in progress, wherever it comes up.
    const pressed = press;
    press = null;
    if (pressed === null || key.key !== ' ' || key.isComposing || hasModifier(key)) return;
    if (firstTarget(key) !== pressed.element) return;
    // A keydown the page cancelled is not a press. The core's own cancel,
    // made only when nobody else had, does not count against it.
    if (pressed.down.defaultPrevented && !pressed.ours) return;
    decideLater(pressed.element, pressed.target, key, pressed.clicked);
  };

  // A click that reaches a control while a key press on it is undecided came
  // from the page's own key handling.
  const onClick = (event: Event): void => {
    if (ownClick) return;
    const path: EventTarget[] = typeof event.composedPath === 'function' ? event.composedPath() : [];
    for (const decision of decisions) {
      if (path.includes(decision.element)) decision.clicked = true;
    }
    if (press !== null && path.includes(press.element)) press.clicked = true;
  };

  // Focus leaving the control ends a press, as it does on a native button.
  const onBlur = (event: Event): void => {
    if (press !== null && event.target === press.element) press = null;
  };

  const installKeys = (): void => {
    if (keysInstalled) return;
    keysInstalled = true;
    win.addEventListener('keydown', onKeydownFirst, true);
    win.addEventListener('keydown', onKeydownLast, false);
    win.addEventListener('keyup', onKeyupFirst, true);
    win.addEventListener('keyup', requeue, false);
    win.addEventListener('click', onClick, true);
    win.addEventListener('blur', onBlur, true);
  };

  const removeKeys = (): void => {
    if (!keysInstalled) return;
    keysInstalled = false;
    win.removeEventListener('keydown', onKeydownFirst, true);
    win.removeEventListener('keydown', onKeydownLast, false);
    win.removeEventListener('keyup', onKeyupFirst, true);
    win.removeEventListener('keyup', requeue, false);
    win.removeEventListener('click', onClick, true);
    win.removeEventListener('blur', onBlur, true);
    for (const decision of decisions) clock.clearTimeout(decision.timer);
    decisions.clear();
    press = null;
  };

  // Which keys the core answers for on this element, or null for none. An
  // element that is keyboard operable on its own gets nothing added, with one
  // exception: a native link announced as a button under a reviewed override
  // answers Enter itself and is given Space, which every button answers.
  const keysFor = (element: Element, rule: Rule): KeyTarget | null => {
    const role = rule.patch.role as string;
    if (isNativeLink(element)) return role === 'button' ? { enter: false, space: true, role } : null;
    if (hasNativeInteractiveRole(element) || insideNativeInteractive(element)) return null;
    return { enter: true, space: role === 'button', role };
  };

  // --- records --------------------------------------------------------------

  const recordFor = (element: Element, ruleId: string): NodeRecord | undefined =>
    records.get(element)?.get(ruleId);

  const ownedByAnotherRule = (element: Element, ruleId: string, names: readonly [string, string][]): boolean => {
    const byRule = records.get(element);
    if (byRule === undefined) return false;
    for (const [owner, record] of byRule) {
      if (owner === ruleId) continue;
      for (const [name] of names) {
        if (record.attrs.has(name)) return true;
      }
    }
    return false;
  };

  // Takes back what one rule added to one node. An attribute the page has
  // since changed is no longer the core's and is left alone.
  const revertNode = (ruleId: string, element: Element, removed: Set<string>): void => {
    const byRule = records.get(element);
    const record = byRule?.get(ruleId);
    if (byRule === undefined || record === undefined) return;
    for (const [name, written] of record.attrs) {
      if (element.getAttribute(name) !== written.current) continue;
      writeAttribute(element, name, written.prior);
      removed.add(name);
    }
    if (record.keys) keyTargets.delete(element);
    byRule.delete(ruleId);
    if (byRule.size === 0) records.delete(element);
  };

  const revertRule = (state: RuleState): string[] => {
    const removed = new Set<string>();
    for (const reference of state.nodes) {
      const element = reference.deref();
      if (element !== undefined) revertNode(state.rule.id, element, removed);
    }
    state.nodes.clear();
    return ATTRIBUTE_NAMES.filter((name) => removed.has(name));
  };

  // True when a node the core holds no record for carries every attribute of
  // the patch with exactly the rule's own values. Once the rule has applied
  // in this document, such a node is a copy the page made of one it patched:
  // a clone, or the same markup parsed again. It has the attributes and none
  // of the behaviour.
  const isOrphan = (element: Element, state: RuleState, desired: readonly [string, string][]): boolean => {
    if (!state.everApplied || ownedByAnotherRule(element, state.rule.id, desired)) return false;
    return desired.every(([name, wanted]) => {
      const now = element.getAttribute(name);
      if (now === wanted) return true;
      // A bound state on a copy holds the value of the moment it was copied.
      return typeof state.rule.patch[name as keyof Rule['patch']] !== 'string' && (now === 'true' || now === 'false');
    });
  };

  // Stops a rule for the rest of this document.
  const disable = (state: RuleState, reason: Reason): void => {
    if (state.nodes.size > 0) {
      const attrs = revertRule(state);
      if (state.phase === 'applied') report(state, 'reverted', { reason, attrs });
    }
    report(state, 'skipped', { reason });
    state.phase = 'disabled';
  };

  // Holds a rule off while its count is right but it cannot be applied, or
  // while its count is wrong. Everything the rule wrote is taken back, and so
  // is what copies of its nodes still carry. The cause is reported once, and
  // again only when it changes.
  const hold = (
    state: RuleState,
    kind: 'skipped' | 'drift',
    reason: Reason,
    cause: string,
    fields: EventFields,
    matched: readonly Element[],
    desired: readonly [string, string][],
  ): void => {
    const wasApplied = state.nodes.size > 0;
    const removed = new Set<string>();
    const own = new Set<Element>();
    for (const reference of state.nodes) {
      const element = reference.deref();
      if (element === undefined) continue;
      own.add(element);
      revertNode(state.rule.id, element, removed);
    }
    state.nodes.clear();
    for (const element of matched) {
      if (own.has(element) || !isOrphan(element, state, desired)) continue;
      for (const [name] of desired) {
        writeAttribute(element, name, null);
        removed.add(name);
      }
    }
    if (removed.size > 0) {
      const count = fields.matchCount === undefined ? {} : { matchCount: fields.matchCount };
      report(state, 'reverted', { reason, ...count, attrs: ATTRIBUTE_NAMES.filter((name) => removed.has(name)) });
    }
    if (state.phase !== 'held' || state.cause !== cause) report(state, kind, { reason, ...fields });
    state.phase = 'held';
    state.cause = cause;
    if (!wasApplied) return;
    state.flaps += 1;
    if (state.flaps >= MAX_FLAPS) {
      report(state, 'skipped', { reason: 'budget' });
      state.phase = 'disabled';
    }
  };

  // What the patch declares must be true of every match: at apply, and on
  // every later evaluation, because the page goes on changing under it.
  const misfit = (rule: Rule, matched: readonly Element[]): Misfit | null => {
    const patch = rule.patch;
    // The rule says the element is already a control. A name or a state on an
    // element with no role describes nothing.
    if (rule.targetHasNativeRole && !matched.every((element) => hasRole(element))) {
      return { kind: 'skipped', cause: 'no-role' };
    }
    if (patch.role === undefined && !matched.every((element) => supportsPatchStates(element, patch))) {
      return { kind: 'skipped', cause: 'state' };
    }
    // A relationship holds only while every element it names exists.
    const dangling = REFERENCE_ATTRIBUTES.filter((name) => {
      const references = patch[name];
      return references !== undefined && !matched.every((element) => resolvesEveryReference(element, references));
    });
    if (dangling.length > 0) return { kind: 'drift', cause: `references:${dangling.join(',')}`, attrs: dangling };
    // A literal name was reviewed against the text the control showed then.
    const label = patch['aria-label'];
    if (
      label !== undefined &&
      !matched.every((element) => nameContainsVisibleText(element, label, patch.role ?? currentRole(element), win))
    ) {
      return { kind: 'drift', cause: 'name', attrs: ['aria-label'] };
    }
    return null;
  };

  const evaluateRule = (state: RuleState, context: DocumentContext | null): void => {
    if (state.phase === 'disabled') return;
    const rule = state.rule;

    const scoped =
      context === null ? ({ match: false, reason: 'out-of-scope' } as const) : matchScope(rule.scope, context);
    if (!scoped.match) {
      if (state.nodes.size > 0) {
        const attrs = revertRule(state);
        report(state, 'reverted', { reason: scoped.reason, attrs });
      } else if (scoped.reason === 'frame' && state.phase !== 'frame') {
        report(state, 'skipped', { reason: 'frame' });
      }
      state.phase = scoped.reason === 'frame' ? 'frame' : 'out';
      state.cause = '';
      // A history navigation is a new page in the same document.
      state.flaps = 0;
      return;
    }

    let found: NodeListOf<Element>;
    let desired: [string, string][];
    try {
      found = doc.querySelectorAll(rule.selector);
      desired = desiredAttributes(rule);
    } catch {
      disable(state, 'schema');
      return;
    }

    const matched = Array.from(found);
    const count = matched.length;
    if (count !== rule.expectedMatches) {
      hold(state, 'drift', 'count-mismatch', `count:${count}`, { matchCount: count }, matched, desired);
      return;
    }

    // A node this rule patched earlier that no longer matches is restored.
    const current = new Set(matched);
    for (const reference of Array.from(state.nodes)) {
      const element = reference.deref();
      if (element === undefined) {
        state.nodes.delete(reference);
      } else if (!current.has(element)) {
        revertNode(rule.id, element, new Set());
        state.nodes.delete(reference);
      }
    }

    let conflict = false;
    let gaveUp = false;
    const adopted = new Set<Element>();
    for (const element of matched) {
      const record = recordFor(element, rule.id);
      if (record === undefined) {
        if (ownedByAnotherRule(element, rule.id, desired)) {
          disable(state, 'schema');
          return;
        }
        // A copy of a patched node is taken over, not mistaken for the
        // author's work: its attributes are the core's own.
        if (isOrphan(element, state, desired)) adopted.add(element);
        else if (!rule.override && hasAuthorSemantics(element, rule.patch)) conflict = true;
      } else {
        let lost = false;
        for (const [name, written] of record.attrs) {
          const now = element.getAttribute(name);
          if (now === written.current) continue;
          if (now !== null && !rule.override) conflict = true;
          lost = true;
        }
        if (lost && record.restores >= MAX_RESTORES) gaveUp = true;
      }
      if (conflict || gaveUp) break;
    }
    if (conflict || gaveUp) {
      hold(state, 'skipped', 'author-semantics', 'author', { matchCount: count }, matched, desired);
      if (gaveUp) state.phase = 'disabled';
      return;
    }

    const unfit = misfit(rule, matched);
    if (unfit !== null) {
      const fields = unfit.attrs === undefined ? { matchCount: count } : { matchCount: count, attrs: unfit.attrs };
      hold(state, unfit.kind, 'schema', unfit.cause, fields, matched, desired);
      return;
    }

    const reported = new Set<string>();
    let wrote = false;
    for (const element of matched) {
      let record = recordFor(element, rule.id);
      if (record === undefined) {
        record = { attrs: new Map(), keys: false, restores: 0 };
        let byRule = records.get(element);
        if (byRule === undefined) {
          byRule = new Map();
          records.set(element, byRule);
        }
        byRule.set(rule.id, record);
        state.nodes.add(new WeakRef(element));
      }
      let restored = false;
      for (const [name, wanted] of desired) {
        const now = element.getAttribute(name);
        const written = record.attrs.get(name);
        if (written === undefined) {
          // What an adopted copy carries was never the author's, so there is
          // nothing to put back when the rule is reverted.
          record.attrs.set(name, { prior: adopted.has(element) ? null : now, current: wanted });
          reported.add(name);
        } else if (now === wanted) {
          written.current = wanted;
          continue;
        } else {
          if (now !== written.current) {
            // Removed by the page, or rewritten under an override rule.
            if (now !== null) written.prior = now;
            restored = true;
            reported.add(name);
          }
          written.current = wanted;
        }
        writeAttribute(element, name, wanted);
        wrote = true;
      }
      if (restored) record.restores += 1;
      if (rule.patch.keyboardActivation === true && !record.keys) {
        const target = keysFor(element, rule);
        if (target !== null) {
          keyTargets.set(element, target);
          record.keys = true;
          installKeys();
        }
      }
    }

    if (wrote) {
      // A rule whose own patch changes what its selector or bindings see would
      // flip on every pass. Detect that once and stop the rule.
      let stable = false;
      try {
        const again = doc.querySelectorAll(rule.selector);
        const next = desiredAttributes(rule);
        stable =
          again.length === matched.length &&
          matched.every((element, index) => again[index] === element) &&
          next.every(([name, wanted], index) => desired[index][0] === name && desired[index][1] === wanted);
      } catch {
        stable = false;
      }
      if (!stable) {
        disable(state, 'schema');
        return;
      }
      if (reported.size > 0) {
        report(state, 'applied', {
          matchCount: count,
          attrs: ATTRIBUTE_NAMES.filter((name) => reported.has(name)),
        });
      }
    }
    state.phase = 'applied';
    state.cause = '';
    state.everApplied = true;
  };

  const scheduleFromMutation = (): void => {
    if (stopped || debounce !== null) return;
    debounce = clock.setTimeout(() => {
      debounce = null;
      request();
    }, debounceMs);
  };

  // Drops the mutation records the evaluation itself queued, so the core's own
  // writes never schedule another pass. Anything else still pending does.
  const drainOwnRecords = (): void => {
    let foreign = false;
    if (observer !== null) {
      for (const record of observer.takeRecords()) {
        const own =
          record.type === 'attributes' &&
          record.attributeName !== null &&
          ownWrites.get(record.target as Element)?.has(record.attributeName) === true;
        if (!own) {
          foreign = true;
          break;
        }
      }
    }
    ownWrites.clear();
    if (foreign) scheduleFromMutation();
  };

  const evaluateNow = (): void => {
    evaluations += 1;
    const context = readContext(win);
    for (const state of states) {
      try {
        evaluateRule(state, context);
      } catch {
        try {
          disable(state, 'schema');
        } catch {
          state.phase = 'disabled';
        }
      }
    }
    drainOwnRecords();
  };

  // Runs an evaluation if the budget allows. Over budget, requests coalesce
  // into one deferred evaluation and one `skipped` event says so.
  function request(): void {
    if (stopped || !started || deferred !== null) return;
    const now = clock.now();
    while (stamps.length > 0 && now - stamps[0] >= BUDGET_WINDOW_MS) stamps.shift();
    if (stamps.length < maxPerSecond) {
      stamps.push(now);
      evaluateNow();
      return;
    }
    if (!budgetReported) {
      budgetReported = true;
      emit('skipped', { reason: 'budget' });
    }
    const wait = Math.max(1, BUDGET_WINDOW_MS - (now - stamps[0]));
    deferred = clock.setTimeout(() => {
      deferred = null;
      budgetReported = false;
      request();
    }, wait);
  }

  // The resources rules in scope now expect, each as origin then pathname.
  // With no origin of its own a resource is expected on the document's.
  const expectedResources = (): ReadonlySet<string> => {
    const expected = new Set<string>();
    const context = readContext(win);
    if (context === null) return expected;
    for (const state of states) {
      const wanted = state.rule.expect?.resources;
      if (wanted === undefined || !matchScope(state.rule.scope, context).match) continue;
      for (const resource of wanted) expected.add(`${resource.origin ?? origin}${resource.path}`);
    }
    return expected;
  };

  const onNavigate = (): void => request();

  // The Navigation API, where the engine has it, reports the history changes
  // that fire no other event: pushState and replaceState.
  const navigation = (): any => {
    try {
      const api = win.navigation;
      return api !== null && api !== undefined && typeof api.addEventListener === 'function' ? api : null;
    } catch {
      return null;
    }
  };

  const begin = (): void => {
    if (stopped || started) return;
    started = true;
    observer = new win.MutationObserver(scheduleFromMutation) as MutationObserver;
    // Character data is observed too: a price that changes inside one text
    // node changes what a literal name has to contain.
    observer.observe(doc, { subtree: true, childList: true, attributes: true, characterData: true });
    win.addEventListener('pageshow', onNavigate);
    win.addEventListener('popstate', onNavigate);
    win.addEventListener('hashchange', onNavigate);
    navigation()?.addEventListener('currententrychange', onNavigate);
    resources = observeResources({
      window: win,
      expected: expectedResources,
      report: (resource) => emit('resource', { resource }),
      onLimit: () => emit('skipped', { reason: 'budget' }),
    });
    request();
  };

  emit('ready', readyFields(options.adapter, host.browserMetadata(), options.build));
  for (const ruleId of options.invalidRuleIds ?? []) {
    emit('invalid-rule', ruleId === undefined ? { reason: 'schema' } : { ruleId, reason: 'schema' });
  }
  // Rules are judged against a parsed document, never a half-built one.
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', begin, { once: true });
  else begin();

  return {
    evaluate: request,
    stop(): void {
      stopped = true;
      if (observer !== null) observer.disconnect();
      if (resources !== null) resources.stop();
      if (debounce !== null) clock.clearTimeout(debounce);
      if (deferred !== null) clock.clearTimeout(deferred);
      debounce = null;
      deferred = null;
      removeKeys();
      doc.removeEventListener('DOMContentLoaded', begin);
      win.removeEventListener('pageshow', onNavigate);
      win.removeEventListener('popstate', onNavigate);
      win.removeEventListener('hashchange', onNavigate);
      navigation()?.removeEventListener('currententrychange', onNavigate);
    },
    stats: () => ({ evaluations }),
  };
}
