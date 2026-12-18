// The fixer: applies validated declarative rules to the current document and
// keeps them true as the document changes.
//
// It fails closed. A rule is applied whole or not at all, only while its exact
// match count holds and only where the author supplied nothing it would
// overwrite. What it adds is remembered in a WeakMap keyed by the node, so the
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
import { matchScope, readContext } from './scope.ts';
import type { DocumentContext } from './scope.ts';
import { hasAuthorSemantics, hasNativeInteractiveRole } from './semantics.ts';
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
  keydown: ((event: Event) => void) | null;
  keyup: ((event: Event) => void) | null;
  restores: number;
};

type Phase = 'new' | 'applied' | 'drift' | 'author' | 'frame' | 'out' | 'disabled';

type RuleState = {
  readonly rule: Rule;
  phase: Phase;
  lastCount: number;
  // Weak index of the nodes this rule has patched, so a revert can reach
  // them without the core keeping any node alive.
  readonly nodes: Set<WeakRef<Element>>;
};

const DEBOUNCE_MS = 50;
const MAX_EVALUATIONS_PER_SECOND = 20;
const BUDGET_WINDOW_MS = 1000;
// How often the core puts back an attribute the page keeps removing before it
// gives the rule up for this document.
const MAX_RESTORES = 3;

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

export function startCore(options: CoreOptions): Core {
  const win: any = options.window;
  const doc: Document = win.document;
  const host = options.host;
  const clock = options.clock ?? windowClock(win);
  const debounceMs = options.debounceMs ?? DEBOUNCE_MS;
  const maxPerSecond = options.maxEvaluationsPerSecond ?? MAX_EVALUATIONS_PER_SECOND;

  const records = new WeakMap<Element, Map<string, NodeRecord>>();
  // Attribute writes made during the evaluation in progress, so the records
  // they queue can be told apart from the page's own mutations.
  const ownWrites = new Map<Element, Set<string>>();
  const states: RuleState[] = host
    .rules()
    .map((rule) => ({ rule, phase: 'new' as Phase, lastCount: -1, nodes: new Set<WeakRef<Element>>() }));
  const stamps: number[] = [];
  let observer: MutationObserver | null = null;
  let resources: ResourceObserver | null = null;
  let debounce: unknown = null;
  let deferred: unknown = null;
  let budgetReported = false;
  let started = false;
  let stopped = false;
  let evaluations = 0;

  const emit = (kind: EventKind, fields?: EventFields): void => {
    try {
      host.report(makeEvent(kind, win.location, clock.now(), fields));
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

  // Enter activates on keydown; Space activates on keyup after its keydown
  // default was prevented. Activation is the element's own click().
  const attachKeyboard = (element: Element, record: NodeRecord): void => {
    let armed = false;
    const activate = (): void => {
      if (element.getAttribute('role') !== 'button') return;
      try {
        (element as HTMLElement).click();
      } catch {
        // The page's own handler failed; that is the page's business.
      }
    };
    record.keydown = (event: Event): void => {
      const key = event as KeyboardEvent;
      if (key.target !== element) return;
      if (key.key === 'Enter') {
        if (key.isComposing || hasModifier(key) || key.defaultPrevented) return;
        activate();
      } else if (key.key === ' ') {
        if (key.isComposing || hasModifier(key) || key.defaultPrevented) {
          armed = false;
          return;
        }
        key.preventDefault();
        if (!key.repeat) armed = true;
      }
    };
    record.keyup = (event: Event): void => {
      const key = event as KeyboardEvent;
      if (key.key !== ' ') return;
      const fire =
        armed && key.target === element && !key.isComposing && !hasModifier(key) && !key.defaultPrevented;
      armed = false;
      if (fire) activate();
    };
    element.addEventListener('keydown', record.keydown);
    element.addEventListener('keyup', record.keyup);
  };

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
    if (record.keydown !== null) element.removeEventListener('keydown', record.keydown);
    if (record.keyup !== null) element.removeEventListener('keyup', record.keyup);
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

  // Stops a rule for the rest of this document.
  const disable = (state: RuleState, reason: Reason): void => {
    if (state.nodes.size > 0) {
      const attrs = revertRule(state);
      if (state.phase === 'applied') emit('reverted', { ruleId: state.rule.id, reason, attrs });
    }
    emit('skipped', { ruleId: state.rule.id, reason });
    state.phase = 'disabled';
  };

  const evaluateRule = (state: RuleState, context: DocumentContext | null): void => {
    if (state.phase === 'disabled') return;
    const rule = state.rule;

    const scoped =
      context === null ? ({ match: false, reason: 'out-of-scope' } as const) : matchScope(rule.scope, context);
    if (!scoped.match) {
      if (state.nodes.size > 0) {
        const attrs = revertRule(state);
        emit('reverted', { ruleId: rule.id, reason: scoped.reason, attrs });
      } else if (scoped.reason === 'frame' && state.phase !== 'frame') {
        emit('skipped', { ruleId: rule.id, reason: 'frame' });
      }
      state.phase = scoped.reason === 'frame' ? 'frame' : 'out';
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

    const count = found.length;
    if (count !== rule.expectedMatches) {
      if (state.nodes.size > 0) {
        const attrs = revertRule(state);
        emit('reverted', { ruleId: rule.id, reason: 'count-mismatch', matchCount: count, attrs });
      }
      if (state.phase !== 'drift' || state.lastCount !== count) {
        emit('drift', { ruleId: rule.id, reason: 'count-mismatch', matchCount: count });
      }
      state.phase = 'drift';
      state.lastCount = count;
      return;
    }

    // A node this rule patched earlier that no longer matches is restored.
    const matched = Array.from(found);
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
    for (const element of matched) {
      const record = recordFor(element, rule.id);
      if (record === undefined) {
        if (ownedByAnotherRule(element, rule.id, desired)) {
          disable(state, 'schema');
          return;
        }
        if (!rule.override && hasAuthorSemantics(element, rule.patch)) conflict = true;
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
      const wasAuthor = state.phase === 'author';
      if (state.nodes.size > 0) {
        const attrs = revertRule(state);
        emit('reverted', { ruleId: rule.id, reason: 'author-semantics', attrs });
      }
      if (!wasAuthor) emit('skipped', { ruleId: rule.id, reason: 'author-semantics', matchCount: count });
      state.phase = gaveUp ? 'disabled' : 'author';
      return;
    }

    const reported = new Set<string>();
    let wrote = false;
    for (const element of matched) {
      let record = recordFor(element, rule.id);
      if (record === undefined) {
        record = { attrs: new Map(), keydown: null, keyup: null, restores: 0 };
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
          record.attrs.set(name, { prior: now, current: wanted });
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
      if (rule.patch.keyboardActivation === true && record.keydown === null && !hasNativeInteractiveRole(element)) {
        attachKeyboard(element, record);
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
        emit('applied', {
          ruleId: rule.id,
          matchCount: count,
          attrs: ATTRIBUTE_NAMES.filter((name) => reported.has(name)),
        });
      }
    }
    state.phase = 'applied';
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

  const expectedPaths = (): ReadonlySet<string> => {
    const paths = new Set<string>();
    const context = readContext(win);
    if (context === null) return paths;
    for (const state of states) {
      const expected = state.rule.expect?.resources;
      if (expected === undefined || !matchScope(state.rule.scope, context).match) continue;
      for (const resource of expected) paths.add(resource.path);
    }
    return paths;
  };

  const onNavigate = (): void => request();

  const begin = (): void => {
    if (stopped || started) return;
    started = true;
    observer = new win.MutationObserver(scheduleFromMutation) as MutationObserver;
    observer.observe(doc, { subtree: true, childList: true, attributes: true });
    win.addEventListener('pageshow', onNavigate);
    win.addEventListener('popstate', onNavigate);
    win.addEventListener('hashchange', onNavigate);
    resources = observeResources({
      window: win,
      paths: expectedPaths,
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
      doc.removeEventListener('DOMContentLoaded', begin);
      win.removeEventListener('pageshow', onNavigate);
      win.removeEventListener('popstate', onNavigate);
      win.removeEventListener('hashchange', onNavigate);
    },
    stats: () => ({ evaluations }),
  };
}
