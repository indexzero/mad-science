// The remediation core's own loaders, imported from core/src/.
//
// Rule validation, origin parsing, scope matching, and user-script resolution
// live in the shared core and nowhere else. The build scripts must judge a
// rule pack, an allowlist, and a user-scripts directory exactly as the core
// will judge them in the page, so they call the core's functions instead of
// keeping a second copy. core/build.mjs and browser-adapters/build.mjs import
// the same sources the same way; Node 26 runs the TypeScript as it is.
//
// The functions come from the repository this file belongs to, not from the
// tree being assembled: they are code, and `--root` only names data.
//
// A core that cannot be loaded is never a reason to validate less. The
// failure is kept, and coreValidators() throws it for the caller to refuse.

const SOURCES = Object.freeze({
  schema: new URL('../../core/src/schema.ts', import.meta.url),
  scope: new URL('../../core/src/scope.ts', import.meta.url),
});

const NEEDED = Object.freeze({
  schema: ['validateAllowlist', 'validateBundle', 'validateRegistry', 'collectUserScripts'],
  scope: ['parseOrigin', 'compileRuleScope'],
});

let validators = null;
let failure = null;
try {
  const found = {};
  for (const [module, names] of Object.entries(NEEDED)) {
    const loaded = await import(SOURCES[module].href);
    for (const name of names) {
      if (typeof loaded[name] !== 'function') {
        throw new Error(`core/src/${module}.ts does not export a function named ${name}`);
      }
      found[name] = loaded[name];
    }
  }
  validators = Object.freeze(found);
} catch (error) {
  failure = error;
}

/**
 * The core's loaders: validateAllowlist, validateBundle, validateRegistry,
 * collectUserScripts, parseOrigin, and compileRuleScope. Throws when the
 * core's sources could not be loaded.
 */
export function coreValidators() {
  if (validators === null) {
    throw new Error(`the core's validators could not be loaded from core/src/: ${failure?.message ?? 'unknown error'}`);
  }
  return validators;
}
