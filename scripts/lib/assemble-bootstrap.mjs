// Builds the shared bootstrap document, core/dist/bootstrap.json, that the
// WKWebView shell and both browser extensions read so all three hosts run
// identical rule data.
//
// Everything is validated in memory first. Nothing is written unless every
// check passed, and the write itself is a rename, so a reader never sees a
// partial file.
//
// Who decides what
// - The remediation core decides whether an allowlist, a rule, a registry
//   entry, or a site script is valid. This file calls the core's own loaders
//   (scripts/lib/core-validators.mjs) and keeps no second copy of origin
//   parsing or scope matching. A rule or script the core would refuse in the
//   page is refused here, so it can never be assembled and then silently do
//   nothing in every browser.
// - This file decides what only it can see: that the built files are the ones
//   the core build recorded, that no rule ID repeats across packs, and that
//   the output carries every user script the core build produced, with the
//   scope and timing the build compiled into it.

import { readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { canonicalJson } from './canonical-json.mjs';
import { coreValidators } from './core-validators.mjs';
import { canonicalHash, isSha256Hex, sha256Hex } from './hash.mjs';

export const PATHS = Object.freeze({
  buildJson: 'core/dist/build.json',
  core: 'core/dist/fixer.iife.js',
  builtUserscripts: 'core/dist/userscripts',
  builtSuffix: '.iife.js',
  rulesDir: 'rules',
  rulesSuffix: '.rules.json',
  allowlist: 'rules/allowlist.json',
  userscriptsDir: 'userscripts',
  registry: 'userscripts/userscripts.json',
  output: 'core/dist/bootstrap.json',
});

export const RUN_AT = Object.freeze(['document_start', 'document_end', 'document_idle']);

const REBUILD = 'rebuild core/ (pnpm --dir core run build)';

export class AssembleError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'AssembleError';
    this.code = code;
  }
}

function fail(code, message) {
  throw new AssembleError(code, message);
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readBytes(root, relative) {
  try {
    return readFileSync(path.join(root, relative));
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
      fail('E_MISSING_INPUT', `${relative} is missing`);
    }
    fail('E_MISSING_INPUT', `${relative} cannot be read: ${error.message}`);
  }
  return undefined;
}

function readJson(root, relative, shapeCode) {
  const bytes = readBytes(root, relative);
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch (error) {
    fail(shapeCode, `${relative} is not valid JSON: ${error.message}`);
  }
  return undefined;
}

function onlyKeys(value, allowed, where, code) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) fail(code, `${where} has an unknown key "${key}"`);
  }
}

/** The core's loaders, or an AssembleError when they cannot be loaded. */
function loadCore() {
  try {
    return coreValidators();
  } catch (error) {
    fail('E_CORE_VALIDATORS', `${error.message}; nothing can be validated without them`);
  }
  return undefined;
}

/**
 * Returns the core's parsed origin when `value` is one exact origin written
 * in the core's canonical form, and null otherwise. The judgement is the
 * core's parseOrigin; this only adds that the spelling must already be
 * canonical, because every host compares origin strings as written.
 */
export function parseExactOrigin(value) {
  const parsed = loadCore().parseOrigin(value);
  return parsed.ok && parsed.origin.origin === value ? parsed.origin : null;
}

function loadBuild(root) {
  const where = PATHS.buildJson;
  const build = readJson(root, where, 'E_BUILD_SHAPE');
  if (!isPlainObject(build)) fail('E_BUILD_SHAPE', `${where} is not an object`);
  if (!isSha256Hex(build.coreHash)) {
    fail('E_BUILD_SHAPE', `${where} has no SHA-256 coreHash`);
  }
  const records = [];
  if (build.userscripts !== undefined) {
    if (!Array.isArray(build.userscripts)) {
      fail('E_BUILD_SHAPE', `${where} userscripts is not an array`);
    }
    const seen = new Set();
    for (const record of build.userscripts) {
      if (!isPlainObject(record) || typeof record.id !== 'string' || !isSha256Hex(record.hash)) {
        fail('E_BUILD_SHAPE', `${where} userscripts holds an entry without id and hash`);
      }
      if (seen.has(record.id)) fail('E_BUILD_SHAPE', `${where} records user script "${record.id}" twice`);
      seen.add(record.id);
      records.push(record);
    }
  }
  return { coreHash: build.coreHash, userscripts: records };
}

function loadAllowlist(root, core) {
  const where = PATHS.allowlist;
  const data = readJson(root, where, 'E_ALLOWLIST_SHAPE');
  const result = core.validateAllowlist(data);
  if (!result.ok) {
    fail('E_ALLOWLIST_SHAPE', `${where} is refused by the core loader: ${result.errors.join('; ')}`);
  }
  // The core accepts a spelled-out default port and canonicalizes it. The
  // file every host reads must hold the canonical spelling itself: the
  // extension build refuses anything else, and hosts compare these strings.
  data.origins.forEach((origin, index) => {
    if (origin !== result.origins[index]) {
      fail(
        'E_ALLOWLIST_SHAPE',
        `${where} origin ${JSON.stringify(origin)} is not in canonical form; write it as ${JSON.stringify(result.origins[index])}`);
    }
  });
  return { allowlist: { version: 1, origins: [...result.origins] }, origins: [...result.origins] };
}

/** scheme://host[:port] of a rule scope, for an error message only. */
function describeScopeOrigin(scope) {
  const defaultPort = scope.scheme === 'https' ? 443 : 80;
  const port = scope.port === undefined || scope.port === defaultPort ? '' : `:${scope.port}`;
  return `${scope.scheme}://${scope.host}${port}`;
}

const OFF_ALLOWLIST = /is not on the allowlist$/;

/**
 * Fails for the first rule of one pack that the core loader refuses. The
 * refusal is the core's; only the error code is chosen here, by asking the
 * core's scope compiler whether the scope is what it refused.
 */
function refuseInvalidRules(relative, data, result, origins, core) {
  if (result.errors.length > 0) {
    fail('E_RULES_SHAPE', `${relative} is refused by the core loader: ${result.errors.join('; ')}`);
  }
  if (result.invalid.length === 0) return;

  const [first, ...rest] = result.invalid;
  const rule = data.rules[first.index];
  const named = `${relative} rule "${rule.id}"`;
  const others = rest.length === 0
    ? ''
    : ` (and ${rest.length} more invalid rule(s) in this file: ${rest.map((entry) => JSON.stringify(data.rules[entry.index].id)).join(', ')})`;

  const scope = core.compileRuleScope(rule.scope, origins);
  if (scope.ok) {
    fail('E_RULE_INVALID', `${named} is refused by the core loader: ${first.errors.join('; ')}${others}`);
  }
  if (!scope.errors.every((error) => OFF_ALLOWLIST.test(error))) {
    fail('E_RULE_SCOPE', `${named} has a scope the core loader refuses: ${scope.errors.join('; ')}${others}`);
  }
  const what = scope.errors.some((error) => error.startsWith('scope.frame'))
    ? `scope.frame origin ${JSON.stringify(rule.scope.frame.origin)}`
    : `scope origin ${describeScopeOrigin(rule.scope)}`;
  fail('E_ORIGIN_NOT_ALLOWLISTED', `${named} ${what} is not on ${PATHS.allowlist}${others}`);
}

function loadRules(root, origins, core) {
  let names;
  try {
    names = readdirSync(path.join(root, PATHS.rulesDir));
  } catch {
    fail('E_MISSING_INPUT', `${PATHS.rulesDir}/ is missing`);
  }
  // Code-unit order, so the result does not depend on the locale.
  const files = names.filter((name) => name.endsWith(PATHS.rulesSuffix)).sort();
  if (files.length === 0) {
    fail('E_NO_RULES', `${PATHS.rulesDir}/ holds no *${PATHS.rulesSuffix} file`);
  }
  const rules = [];
  const firstSeenIn = new Map();
  for (const name of files) {
    const relative = `${PATHS.rulesDir}/${name}`;
    const data = readJson(root, relative, 'E_RULES_SHAPE');
    if (!isPlainObject(data)) fail('E_RULES_SHAPE', `${relative} is not an object`);
    onlyKeys(data, ['version', 'rules'], relative, 'E_RULES_SHAPE');
    if (data.version !== 1) fail('E_RULES_SHAPE', `${relative} version is not 1`);
    if (!Array.isArray(data.rules)) fail('E_RULES_SHAPE', `${relative} rules is not an array`);
    data.rules.forEach((rule, index) => {
      const where = `${relative} rule ${index}`;
      if (!isPlainObject(rule)) fail('E_RULES_SHAPE', `${where} is not an object`);
      if (typeof rule.id !== 'string' || rule.id.length === 0) {
        fail('E_RULES_SHAPE', `${where} has no id`);
      }
      if (firstSeenIn.has(rule.id)) {
        fail(
          'E_DUPLICATE_RULE',
          `rule id "${rule.id}" appears in ${firstSeenIn.get(rule.id)} and again in ${relative}`);
      }
      firstSeenIn.set(rule.id, relative);
    });
    // Every pack goes through the core loader, not only the fixture pack the
    // core build happens to read.
    refuseInvalidRules(relative, data, core.validateBundle(data, origins), origins, core);
    rules.push(...data.rules);
  }

  // The assembled bundle is what the page receives, so it is what the core
  // loader must accept: every rule, with none left invalid.
  const bundle = { version: 1, rules };
  const whole = core.validateBundle(bundle, origins);
  if (whole.errors.length > 0 || whole.invalid.length > 0 || whole.rules.length !== rules.length) {
    const reasons = [
      ...whole.errors,
      ...whole.invalid.map((entry) => `rule ${JSON.stringify(entry.id ?? entry.index)}: ${entry.errors.join('; ')}`),
    ];
    fail('E_RULE_INVALID', `the assembled bundle is refused by the core loader: ${reasons.join(' | ') || 'a rule was dropped'}`);
  }
  return { bundle, files };
}

/**
 * True when `bytes` is the bundle the core build recorded as `digest`.
 *
 * A file cannot hold the SHA-256 of its own bytes. The core build therefore
 * hashes each user-script bundle while 64 zeros stand where the digest will
 * go, then writes the digest over them; the script reports that digest in
 * its `userscript-ran` event. build.json records the same digest. Putting the
 * zeros back must reproduce it, and the digest must appear exactly once.
 */
export function carriesOwnDigest(bytes, digest) {
  if (!isSha256Hex(digest)) return false;
  const text = bytes.toString('utf8');
  const at = text.indexOf(digest);
  if (at === -1 || text.indexOf(digest, at + 1) !== -1) return false;
  const unstamped = `${text.slice(0, at)}${'0'.repeat(64)}${text.slice(at + digest.length)}`;
  return sha256Hex(Buffer.from(unstamped, 'utf8')) === digest;
}

/** Top-level regular files of a directory, sorted, as core/build.mjs lists them. */
function listFiles(root, relative) {
  try {
    return readdirSync(path.join(root, relative), { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .sort();
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw error;
  }
}

const ORIGIN_ERROR = /^script\.scope(?:\.frame)?\.origin\b/;

/**
 * Fails with the reason the core gave for refusing the user-scripts
 * directory. The refusal is collectUserScripts'; validateRegistry is asked
 * again only to name the entry and choose the error code.
 */
function refuseUserscripts(collected, registry, files, origins, core) {
  const where = PATHS.registry;
  const checked = core.validateRegistry(registry, origins, (file) => files.includes(file));
  if (checked.errors.length > 0) {
    fail('E_REGISTRY_SHAPE', `${where} is refused by the core loader: ${checked.errors.join('; ')}`);
  }
  if (checked.invalid.length > 0) {
    const [first] = checked.invalid;
    const named = `${where} script ${first.id === undefined ? `#${first.index}` : JSON.stringify(first.id)}`;
    if (first.errors.every((error) => ORIGIN_ERROR.test(error))) {
      const entry = registry.scripts[first.index];
      const frame = first.errors.some((error) => error.startsWith('script.scope.frame'));
      const origin = frame ? entry.scope.frame.origin : entry.scope.origin;
      fail(
        'E_ORIGIN_NOT_ALLOWLISTED',
        `${named} ${frame ? 'scope.frame origin' : 'scope.origin'} ${JSON.stringify(origin)} is not an origin on ${PATHS.allowlist}: ${first.errors.join('; ')}`);
    }
    fail('E_REGISTRY_SHAPE', `${named} is refused by the core loader: ${first.errors.join('; ')}`);
  }
  // The registry is sound, so what is left is a site script: a *.js file no
  // registry entry names, whose scope is its file name.
  const code = /is not on the allowlist/.test(collected.errors[0]) ? 'E_ORIGIN_NOT_ALLOWLISTED' : 'E_SITE_SCRIPT';
  fail(code, `${PATHS.userscriptsDir}/: ${collected.errors.join('; ')}`);
}

function describeScript(script) {
  return `${script.runAt} at ${canonicalJson(script.scope)}`;
}

function loadUserscripts(root, origins, buildRecords, core) {
  const registry = readJson(root, PATHS.registry, 'E_REGISTRY_SHAPE');
  // The core reads a null registry as "there is no registry". Here the file
  // exists, so anything but an object is a broken registry.
  if (!isPlainObject(registry)) fail('E_REGISTRY_SHAPE', `${PATHS.registry} is not an object`);
  const files = listFiles(root, PATHS.userscriptsDir) ?? [];

  // The same call the core build makes: the registry's entries, then one site
  // script for each top-level *.js file that no entry names.
  const collected = core.collectUserScripts({ registry, files, allowlist: origins });
  if (!collected.ok) refuseUserscripts(collected, registry, files, origins, core);
  const expected = collected.scripts.filter((script) => script.enabled);

  const recorded = new Map(buildRecords.map((record) => [record.id, record]));
  const scripts = expected.map((script) => {
    const relative = `${PATHS.builtUserscripts}/${script.id}${PATHS.builtSuffix}`;
    const kind = script.source === 'site' ? `site script "${script.file}" (${script.id})` : `enabled user script "${script.id}"`;
    let bytes;
    try {
      bytes = readFileSync(path.join(root, relative));
    } catch {
      fail('E_USERSCRIPT_NOT_BUILT', `${kind} has no built file ${relative}; ${REBUILD}`);
    }
    const hash = sha256Hex(bytes);
    const record = recorded.get(script.id);
    if (record === undefined) {
      fail(
        'E_USERSCRIPT_HASH',
        `${relative} exists but ${PATHS.buildJson} does not record "${script.id}"; the file is stale, ${REBUILD}`);
    }
    // The record is the digest the script reports in its events, and only
    // the file can show that: it must carry exactly that digest of itself. A
    // record that merely gives the file's SHA-256 pins a value the script
    // never reports, as after an edit made since the build.
    if (!carriesOwnDigest(bytes, record.hash)) {
      fail(
        'E_USERSCRIPT_HASH',
        `${relative} hashes to ${hash} and does not carry the digest ${record.hash} that ${PATHS.buildJson} records; ${REBUILD}`);
    }
    // The scope gate and the timing are compiled into the built file. The
    // build recorded what it compiled, so a registry or file name edited
    // since then is caught here; the file hash alone cannot show it.
    if (!isPlainObject(record.scope) || !RUN_AT.includes(record.runAt)) {
      fail(
        'E_BUILD_SHAPE',
        `${PATHS.buildJson} records "${script.id}" without the scope and runAt it was built with; ${REBUILD}`);
    }
    const built = { runAt: record.runAt, scope: record.scope };
    const wanted = { runAt: script.runAt, scope: script.scope };
    if (canonicalJson(built) !== canonicalJson(wanted)) {
      fail(
        'E_USERSCRIPT_STALE',
        `${kind} is now ${describeScript(wanted)} but ${relative} was built as ${describeScript(built)}; ${REBUILD}`);
    }
    return {
      id: script.id,
      hash,
      // The digest the script reports in its `userscript-ran` events, which
      // is what build.json records and what the file carries of itself. It
      // was checked against these bytes just above, so a host can join an
      // event to this entry without a second file: `hash` pins the file,
      // `eventHash` names it in an event.
      eventHash: record.hash,
      runAt: script.runAt,
      scope: {
        origin: script.scope.origin,
        pathname: script.scope.pathname,
        frame: script.scope.frame,
      },
    };
  });

  // Nothing the core build produced may be left out of the output without a
  // word: a script that is built but not listed reaches no host.
  const emitted = new Set(scripts.map((script) => script.id));
  for (const record of buildRecords) {
    if (!emitted.has(record.id)) {
      fail(
        'E_USERSCRIPT_STALE',
        `${PATHS.buildJson} records user script "${record.id}", which ${PATHS.registry} and ${PATHS.userscriptsDir}/ no longer enable; the output would omit a built script; ${REBUILD}`);
    }
  }
  for (const name of listFiles(root, PATHS.builtUserscripts) ?? []) {
    if (!name.endsWith(PATHS.builtSuffix)) continue;
    if (!emitted.has(name.slice(0, -PATHS.builtSuffix.length))) {
      fail(
        'E_USERSCRIPT_STALE',
        `${PATHS.builtUserscripts}/${name} is a built user script that no enabled registry entry or site script accounts for; the output would omit it; ${REBUILD}`);
    }
  }
  const builtOrder = buildRecords.map((record) => record.id);
  if (builtOrder.join('\n') !== scripts.map((script) => script.id).join('\n')) {
    fail(
      'E_USERSCRIPT_STALE',
      `${PATHS.buildJson} lists the user scripts as ${builtOrder.join(', ')} but the registry now orders them ${scripts.map((script) => script.id).join(', ')}; ${REBUILD}`);
  }
  return scripts;
}

/**
 * Validates every input under `root` and returns the bootstrap document and
 * its exact file text. Throws AssembleError; never writes.
 */
export function assembleBootstrap({ root, userscripts = true }) {
  const core = loadCore();
  const build = loadBuild(root);
  const coreHash = sha256Hex(readBytes(root, PATHS.core));
  if (coreHash !== build.coreHash) {
    fail(
      'E_CORE_HASH',
      `${PATHS.core} hashes to ${coreHash} but ${PATHS.buildJson} records ${build.coreHash}; ${REBUILD}`);
  }

  const { allowlist, origins } = loadAllowlist(root, core);
  const { bundle, files } = loadRules(root, origins, core);
  const scripts = userscripts ? loadUserscripts(root, origins, build.userscripts, core) : [];

  const bootstrap = {
    version: 1,
    bundle,
    allowlist,
    build: { coreHash, rulesHash: canonicalHash(bundle) },
    userscripts: scripts,
  };
  return {
    bootstrap,
    text: `${JSON.stringify(bootstrap, null, 2)}\n`,
    ruleFiles: files,
  };
}

/** Replaces core/dist/bootstrap.json in one step. */
export function writeBootstrap(root, text) {
  const target = path.join(root, PATHS.output);
  const temporary = `${target}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, text, 'utf8');
    renameSync(temporary, target);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
  return target;
}
