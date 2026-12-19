// Bundle entry. Reads the bootstrap object once, deletes it, validates it,
// picks the adapter it names, and starts the core. With no bootstrap it does
// nothing; with an invalid one it reports `invalid-rule` when it can and does
// nothing otherwise. It never throws into the page.
//
// On a document whose exact origin is neither on the allowlist nor the scope
// origin of a rule it does nothing at all and reports nothing, whatever the
// bootstrap holds. An extension's match patterns cannot name a port, so this
// bundle is also injected on every other port of an allowlisted host.
//
// This is the composition root: the only module outside the adapters
// directory that imports an adapter.

import { createWebextensionHost } from './adapters/webextension.ts';
import { createWkwebviewHost } from './adapters/wkwebview.ts';
import { runsOn, startCore } from './core.ts';
import type { Core, Host } from './core.ts';
import { ADAPTER_NAMES, makeEvent } from './events.ts';
import type { BuildInfo } from './events.ts';
import { validateAllowlist, validateBundle } from './schema.ts';
import { UNDECLARED_PATH, documentPath, readContext } from './scope.ts';

const BOOTSTRAP_KEY = '__A11Y_FIXER_BOOTSTRAP__';
const BOOTSTRAP_KEYS = ['adapter', 'bundle', 'allowlist', 'build'];
const HASH = /^[A-Za-z0-9][A-Za-z0-9._:+-]{0,255}$/;

function isRecord(input: unknown): input is Record<string, unknown> {
  return typeof input === 'object' && input !== null && !Array.isArray(input);
}

function readBuild(input: unknown): BuildInfo | null {
  if (!isRecord(input)) return null;
  const keys = Object.keys(input);
  if (keys.length !== 2 || !keys.includes('coreHash') || !keys.includes('rulesHash')) return null;
  const { coreHash, rulesHash } = input;
  if (typeof coreHash !== 'string' || typeof rulesHash !== 'string') return null;
  if (!HASH.test(coreHash) || !HASH.test(rulesHash)) return null;
  return { coreHash, rulesHash };
}

function start(scope: any): Core | null {
  if (scope === null || scope === undefined || !Object.hasOwn(scope, BOOTSTRAP_KEY)) return null;
  const bootstrap: unknown = scope[BOOTSTRAP_KEY];
  try {
    delete scope[BOOTSTRAP_KEY];
  } catch {
    // Declared in a way that cannot be deleted; cleared below.
  }
  if (Object.hasOwn(scope, BOOTSTRAP_KEY)) {
    try {
      scope[BOOTSTRAP_KEY] = undefined;
    } catch {
      // Read-only; nothing more can be done.
    }
  }

  if (!isRecord(bootstrap)) return null;
  const adapter = ADAPTER_NAMES.find((candidate) => candidate === bootstrap.adapter);
  if (adapter === undefined) return null;

  const allowlist = validateAllowlist(bootstrap.allowlist);
  const bundle = validateBundle(bootstrap.bundle, allowlist.origins);
  const build = readBuild(bootstrap.build);
  // The only identifiers an event from this document may carry.
  const declared = {
    ids: [...bundle.rules.map((rule) => rule.id), ...bundle.invalid.flatMap((entry) => entry.id ?? [])],
    hashes: build === null ? [] : [build.coreHash, build.rulesHash],
  };
  const host: Host | null =
    adapter === 'wkwebview'
      ? createWkwebviewHost({ scope, rules: bundle.rules, declared })
      : createWebextensionHost({ scope, rules: bundle.rules, allowlist: allowlist.origins, declared });
  if (host === null) return null;

  // An invalid allowlist lists no origin, so nothing is said anywhere.
  const origin = runsOn(scope, bundle.rules, allowlist.origins);
  if (origin === null) return null;

  const unknownKey = Object.keys(bootstrap).some((key) => !BOOTSTRAP_KEYS.includes(key));
  if (unknownKey || !allowlist.ok || !bundle.ok || build === null) {
    const context = readContext(scope);
    const path =
      context === null
        ? UNDECLARED_PATH
        : documentPath(
            context,
            bundle.rules.map((rule) => rule.scope),
            allowlist.origins,
          );
    host.report(makeEvent('invalid-rule', origin, path, scope.performance.now(), { reason: 'schema' }));
    return null;
  }

  return startCore({
    window: scope,
    host,
    adapter,
    build,
    allowlist: allowlist.origins,
    invalidRuleIds: bundle.invalid.map((entry) => entry.id),
  });
}

export function boot(scope: any): Core | null {
  try {
    return start(scope);
  } catch {
    // Never throw into the page.
    return null;
  }
}

boot(globalThis);
