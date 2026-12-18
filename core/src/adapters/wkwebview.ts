// WKWebView adapter. The shell injects the bundle into a named content world
// and registers one script message handler there, called `fixer`. Every event
// is sanitized and posted to it.

import type { Host } from '../core.ts';
import { sanitizeEvent } from '../events.ts';
import type { BrowserMetadata, FixerEvent } from '../events.ts';
import type { Rule } from '../schema.ts';

export type Reporter = (event: FixerEvent) => void;
// The rule or script ids and the hashes this host was started with. An event
// may name only these.
export type Declared = { readonly ids: readonly string[]; readonly hashes: readonly string[] };

const NOTHING_DECLARED: Declared = { ids: [], hashes: [] };

// Returns a reporter bound to webkit.messageHandlers.fixer, or null when the
// handler is not registered in this world.
export function wkwebviewReporter(scope: any, declared: Declared = NOTHING_DECLARED): Reporter | null {
  let handler: any = null;
  try {
    handler = scope.webkit?.messageHandlers?.fixer ?? null;
  } catch {
    handler = null;
  }
  if (handler === null || typeof handler.postMessage !== 'function') return null;
  const metadata = wkwebviewMetadata(scope);
  const known = { ...declared, labels: [metadata.product, metadata.version, metadata.engine] };
  return (event) => {
    const clean = sanitizeEvent(event, known);
    if (clean === null) return;
    try {
      const reply = handler.postMessage(clean);
      if (reply !== null && reply !== undefined && typeof reply.then === 'function') {
        reply.then(undefined, () => {});
      }
    } catch {
      // The handler went away with its world; nothing to report to.
    }
  };
}

export function wkwebviewMetadata(scope: any): BrowserMetadata {
  let userAgent = '';
  try {
    userAgent = String(scope.navigator.userAgent);
  } catch {
    userAgent = '';
  }
  const engine = /AppleWebKit\/([0-9.]+)/.exec(userAgent);
  return { product: 'WKWebView', version: engine === null ? 'unknown' : engine[1], engine: 'WebKit' };
}

export function createWkwebviewHost(dependencies: { scope: any; rules: Rule[]; declared?: Declared }): Host | null {
  const report = wkwebviewReporter(dependencies.scope, dependencies.declared);
  if (report === null) return null;
  const rules = dependencies.rules;
  return {
    rules: () => rules,
    report,
    browserMetadata: () => wkwebviewMetadata(dependencies.scope),
  };
}
