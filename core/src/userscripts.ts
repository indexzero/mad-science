// The shared scope gate every owner user script runs behind.
//
// The gate checks origin, pathname pattern, and frame on the parsed URL, runs
// the script at most once per document, reports that it ran, and signals the
// script when the document leaves its scope. A script that throws is contained
// here and never breaks the page.
//
// A single-page site changes its address with history.pushState and
// replaceState, which fire no event. The gate therefore re-checks scope from
// four places: `popstate`, `hashchange`, the Navigation API's
// `currententrychange` where the engine has it, and a debounced observer of
// the document, because a route change always redraws something. That is how
// a script learns that the page left its scope, and how a script that was out
// of scope at load starts once the page navigates into it.
//
// On a document of any other origin than the script's own the gate installs
// nothing: no listener, no observer, no report.

import { makeEvent, sanitizeEvent } from './events.ts';
import type { EventKind, FixerEvent } from './events.ts';
import { compileScriptScope, contextOrigin, matchScope, readContext, scopePath } from './scope.ts';
import type { RunAt, UserScriptScope } from './schema.ts';

export type UserScriptDefinition = {
  readonly id: string;
  readonly hash: string;
  readonly scope: UserScriptScope;
  readonly runAt: RunAt;
  readonly allowlist: readonly string[];
};

export type UserScriptContext = {
  readonly document: Document;
  readonly window: any;
  readonly report: (event: unknown) => void;
  readonly signal: AbortSignal;
};

export type UserScriptRun = (context: UserScriptContext) => unknown;

export type UserScriptEnvironment = {
  readonly window: any;
  // Delivers one event to the host. The adapter sanitizes it again.
  readonly report: (event: FixerEvent) => void;
  // How long a burst of document changes may run before scope is re-checked.
  readonly debounceMs?: number;
};

export type UserScriptState = 'invalid' | 'waiting' | 'ran' | 'left';

export type UserScriptGate = { state(): UserScriptState; stop(): void };

// Event kinds a script may report about its own work. The gate owns the
// `userscript-ran` and `scope-left` events; the core owns the rest.
const SCRIPT_KINDS: readonly EventKind[] = ['applied', 'skipped', 'drift', 'reverted'];
const IDLE_DELAY_MS = 200;
const RECHECK_DEBOUNCE_MS = 50;
// How many events a script may report in one document. Past it, one
// `skipped`/`budget` event says so and the script's reports are dropped.
const MAX_SCRIPT_EVENTS = 256;

function isRecord(input: unknown): input is Record<string, unknown> {
  return typeof input === 'object' && input !== null && !Array.isArray(input);
}

export function startUserScript(
  definition: UserScriptDefinition,
  run: UserScriptRun,
  environment: UserScriptEnvironment,
): UserScriptGate {
  const win = environment.window;
  const compiled = compileScriptScope(definition.scope, definition.allowlist);
  if (!compiled.ok || typeof run !== 'function') {
    return { state: () => 'invalid', stop() {} };
  }
  const scope = compiled.scope;
  // Decided once: a document cannot change its origin. The bundle is injected
  // on every port of its host, and on any other origin it stays inert.
  const here = readContext(win);
  if (here === null || contextOrigin(here) !== scope.origin) {
    return { state: () => 'waiting', stop() {} };
  }

  const controller: AbortController = new win.AbortController();
  const debounceMs = environment.debounceMs ?? RECHECK_DEBOUNCE_MS;
  let state: UserScriptState = 'waiting';
  let due = false;
  let stopped = false;
  let observer: MutationObserver | null = null;
  let debounce: unknown = null;
  let reported = 0;

  const identity = { scriptId: definition.id, hash: definition.hash };
  // Every event of this script names the script's own declared pathname
  // pattern, never the address the page happens to be at.
  const path = scopePath(scope);
  const everyPath = scope.pattern !== null && scope.pattern.rest && scope.pattern.segments.length === 0;

  const send = (kind: EventKind, fields: Record<string, unknown> = {}): void => {
    try {
      environment.report(makeEvent(kind, scope.origin, path, win.performance.now(), { ...identity, ...fields }));
    } catch {
      // Reporting never breaks the page.
    }
  };

  const inScope = (): boolean => {
    const context = readContext(win);
    return context !== null && matchScope(scope, context).match;
  };

  // What the script may report: one of its own kinds, with names and counts
  // only. Identity, origin, path, and time are always the gate's.
  const reportFromScript = (input: unknown): void => {
    try {
      if (state !== 'ran' || !isRecord(input)) return;
      const kind = SCRIPT_KINDS.find((candidate) => candidate === input.kind);
      if (kind === undefined) return;
      const clean = sanitizeEvent({
        kind,
        matchCount: input.matchCount,
        attrs: input.attrs,
        reason: input.reason,
      });
      if (clean === null) return;
      if (reported > MAX_SCRIPT_EVENTS) return;
      reported += 1;
      if (reported > MAX_SCRIPT_EVENTS) {
        send('skipped', { reason: 'budget' });
        return;
      }
      send(kind, {
        ...(clean.matchCount !== undefined ? { matchCount: clean.matchCount } : {}),
        ...(clean.attrs !== undefined ? { attrs: clean.attrs } : {}),
        ...(clean.reason !== undefined ? { reason: clean.reason } : {}),
      });
    } catch {
      // A malformed report is dropped.
    }
  };

  const navigation = (): any => {
    try {
      const api = win.navigation;
      return api !== null && api !== undefined && typeof api.addEventListener === 'function' ? api : null;
    } catch {
      return null;
    }
  };

  // Stops watching the address. Nothing is left to learn once the script has
  // left its scope: it runs at most once per document.
  const unwatch = (): void => {
    win.removeEventListener('popstate', recheck);
    win.removeEventListener('hashchange', recheck);
    navigation()?.removeEventListener('currententrychange', recheck);
    if (observer !== null) observer.disconnect();
    observer = null;
    if (debounce !== null) win.clearTimeout(debounce);
    debounce = null;
  };

  const launch = (): void => {
    if (stopped || state !== 'waiting' || !due || !inScope()) return;
    state = 'ran';
    // A script scoped to every path of its origin can never leave its scope.
    if (everyPath) unwatch();
    send('userscript-ran');
    try {
      const result: any = run({
        document: win.document,
        window: win,
        report: reportFromScript,
        signal: controller.signal,
      });
      if (result !== null && result !== undefined && typeof result.then === 'function') {
        result.then(undefined, () => {});
      }
    } catch {
      // The script's failure is contained.
    }
  };

  function recheck(): void {
    if (stopped) return;
    if (state === 'waiting') {
      launch();
    } else if (state === 'ran' && !inScope()) {
      state = 'left';
      unwatch();
      try {
        controller.abort();
      } catch {
        // An abort listener in the script threw; contained.
      }
      send('scope-left');
    }
  }

  // One re-check per burst of changes. The timer does not restart on each
  // record, so a page that never stops changing is still checked.
  const onMutation = (): void => {
    if (stopped || debounce !== null) return;
    debounce = win.setTimeout(() => {
      debounce = null;
      recheck();
    }, debounceMs);
  };

  const arrive = (): void => {
    if (due) return;
    due = true;
    launch();
  };

  const doc: Document = win.document;
  const afterParse = (then: () => void): void => {
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', then, { once: true });
    else then();
  };

  win.addEventListener('popstate', recheck);
  win.addEventListener('hashchange', recheck);
  navigation()?.addEventListener('currententrychange', recheck);
  if (typeof win.MutationObserver === 'function') {
    observer = new win.MutationObserver(onMutation) as MutationObserver;
    observer.observe(doc, { subtree: true, childList: true, attributes: true, characterData: true });
  }

  if (definition.runAt === 'document_start') {
    arrive();
  } else if (definition.runAt === 'document_end') {
    afterParse(arrive);
  } else if (doc.readyState === 'complete') {
    arrive();
  } else {
    // document_idle: the load event, or a short pause after parsing,
    // whichever comes first.
    win.addEventListener('load', arrive, { once: true });
    afterParse(() => {
      win.setTimeout(arrive, IDLE_DELAY_MS);
    });
  }

  return {
    state: () => state,
    stop(): void {
      stopped = true;
      unwatch();
      win.removeEventListener('load', arrive);
    },
  };
}
