// Web Extension adapter for the Safari and Chrome development extensions. The
// bundle runs as a content script in the isolated world. Every event is
// sanitized and sent to the extension with runtime.sendMessage.
//
// On a loopback fixture origin that is on the allowlist, and nowhere else, the
// same sanitized event is also sent to that origin's journal endpoint, so the
// fixture server can record what the fixer reported.

import type { Host } from '../core.ts';
import { sanitizeEvent } from '../events.ts';
import type { BrowserMetadata, FixerEvent } from '../events.ts';
import type { Rule } from '../schema.ts';
import { parseOrigin } from '../scope.ts';

export type Reporter = (event: FixerEvent) => void;
export type RuntimeLike = { sendMessage(message: unknown): unknown };
// The rule or script ids and the hashes this host was started with. An event
// may name only these.
export type Declared = { readonly ids: readonly string[]; readonly hashes: readonly string[] };

const NOTHING_DECLARED: Declared = { ids: [], hashes: [] };

const JOURNAL_PATH = '/__journal/fixer';

// The one compatibility boundary: prefer the portable `browser` namespace and
// fall back to `chrome` where only that exists.
export function resolveRuntime(scope: any): RuntimeLike | null {
  for (const namespace of ['browser', 'chrome']) {
    let runtime: any = null;
    try {
      runtime = scope[namespace]?.runtime ?? null;
    } catch {
      runtime = null;
    }
    if (runtime !== null && typeof runtime.sendMessage === 'function') return runtime;
  }
  return null;
}

// Returns the journal URL for a document, or null. Only an
// http://127.0.0.1:<port> document whose origin is on the allowlist has one.
export function journalEndpoint(href: unknown, allowlist: readonly string[]): string | null {
  let url: URL;
  try {
    url = new URL(String(href));
  } catch {
    return null;
  }
  if (
    url.protocol !== 'http:' ||
    url.hostname !== '127.0.0.1' ||
    url.port === '' ||
    url.username !== '' ||
    url.password !== ''
  ) {
    return null;
  }
  const port = Number(url.port);
  for (const entry of allowlist) {
    const parsed = parseOrigin(entry);
    if (
      parsed.ok &&
      parsed.origin.scheme === 'http' &&
      parsed.origin.hostname === '127.0.0.1' &&
      parsed.origin.port === port
    ) {
      return `http://127.0.0.1:${port}${JOURNAL_PATH}`;
    }
  }
  return null;
}

function readMetadata(scope: any): BrowserMetadata {
  let userAgent = '';
  try {
    userAgent = String(scope.navigator.userAgent);
  } catch {
    userAgent = '';
  }
  return parseUserAgent(userAgent);
}

export function webextensionReporter(
  scope: any,
  allowlist: readonly string[],
  declared: Declared = NOTHING_DECLARED,
): Reporter | null {
  const runtime = resolveRuntime(scope);
  if (runtime === null) return null;
  const metadata = readMetadata(scope);
  const known = { ...declared, labels: [metadata.product, metadata.version, metadata.engine] };
  return (event) => {
    const clean = sanitizeEvent(event, known);
    if (clean === null) return;
    try {
      const pending: any = runtime.sendMessage({ type: 'fixer-event', event: clean });
      if (pending !== null && pending !== undefined && typeof pending.then === 'function') {
        pending.then(undefined, () => {});
      }
    } catch {
      // No receiver, or the extension was reloaded under this page.
    }
    try {
      const endpoint = journalEndpoint(scope.location.href, allowlist);
      if (endpoint !== null && typeof scope.navigator.sendBeacon === 'function') {
        const body = new scope.Blob([JSON.stringify(clean)], { type: 'application/json' });
        scope.navigator.sendBeacon(endpoint, body);
      }
    } catch {
      // The journal is best effort.
    }
  };
}

export function parseUserAgent(userAgent: string): BrowserMetadata {
  const chromium = /\b(?:Chrome|Chromium)\/([0-9.]+)/.exec(userAgent);
  if (chromium !== null) return { product: 'Chrome', version: chromium[1], engine: 'Blink' };
  const safari = /\bVersion\/([0-9.]+).*\bSafari\//.exec(userAgent);
  if (safari !== null) return { product: 'Safari', version: safari[1], engine: 'WebKit' };
  return { product: 'unknown', version: 'unknown', engine: /AppleWebKit\//.test(userAgent) ? 'WebKit' : 'unknown' };
}

export function createWebextensionHost(dependencies: {
  scope: any;
  rules: Rule[];
  allowlist: readonly string[];
  declared?: Declared;
}): Host | null {
  const report = webextensionReporter(dependencies.scope, dependencies.allowlist, dependencies.declared);
  if (report === null) return null;
  const rules = dependencies.rules;
  return {
    rules: () => rules,
    report,
    browserMetadata: () => readMetadata(dependencies.scope),
  };
}
