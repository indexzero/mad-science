// The shared scope gate every owner user script runs behind.
//
// The gate checks origin, pathname pattern, and frame on the parsed URL, runs
// the script at most once per document, reports that it ran, and signals the
// script when history navigation takes the document out of scope. A script
// that throws is contained here and never breaks the page.

import { makeEvent, sanitizeEvent } from './events.ts';
import type { EventKind, FixerEvent } from './events.ts';
import { compileScriptScope, matchScope, readContext } from './scope.ts';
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
};

export type UserScriptState = 'invalid' | 'waiting' | 'ran' | 'left';

export type UserScriptGate = { state(): UserScriptState; stop(): void };

// Event kinds a script may report about its own work. The gate owns the
// `userscript-ran` and `scope-left` events; the core owns the rest.
const SCRIPT_KINDS: readonly EventKind[] = ['applied', 'skipped', 'drift', 'reverted'];
const IDLE_DELAY_MS = 200;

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
  const controller: AbortController = new win.AbortController();
  let state: UserScriptState = 'waiting';
  let due = false;
  let stopped = false;

  const identity = { scriptId: definition.id, hash: definition.hash };

  const send = (event: FixerEvent): void => {
    try {
      environment.report(event);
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
      send({
        ...makeEvent(kind, win.location, win.performance.now(), identity),
        ...(clean.matchCount !== undefined ? { matchCount: clean.matchCount } : {}),
        ...(clean.attrs !== undefined ? { attrs: clean.attrs } : {}),
        ...(clean.reason !== undefined ? { reason: clean.reason } : {}),
      });
    } catch {
      // A malformed report is dropped.
    }
  };

  const launch = (): void => {
    if (stopped || state !== 'waiting' || !due || !inScope()) return;
    state = 'ran';
    send(makeEvent('userscript-ran', win.location, win.performance.now(), identity));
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

  const recheck = (): void => {
    if (stopped) return;
    if (state === 'waiting') {
      launch();
    } else if (state === 'ran' && !inScope()) {
      state = 'left';
      try {
        controller.abort();
      } catch {
        // An abort listener in the script threw; contained.
      }
      send(makeEvent('scope-left', win.location, win.performance.now(), identity));
    }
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
      win.removeEventListener('popstate', recheck);
      win.removeEventListener('hashchange', recheck);
      win.removeEventListener('load', arrive);
    },
  };
}
