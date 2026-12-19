#!/usr/bin/env node
// Builds one unpacked development Web Extension per target from the shared
// bootstrap file and the core's build output.
//
//   node browser-adapters/build.mjs --target chrome|safari
//        [--bootstrap <file>] [--core-dist <dir>] [--out <dir>] [--no-userscripts]
//
// Everything the extension may touch comes from the bootstrap file: the
// allowlist decides the host permissions, the bundle is the rule data, and the
// hashes pin the core and user-script bytes. The hash a user script reports
// in its events is the `eventHash` the bootstrap file pins for it. It is not
// taken on trust: it must be the digest the packaged bytes carry of
// themselves, and must equal <core-dist>/build.json when the core build left
// that record. A bootstrap file written before the key existed has none, and
// the value is then read from the packaged bytes and that record alone.
// Nothing is fetched, nothing is generated from the clock, and two runs over
// the same inputs write the same bytes.

import { createHash } from 'node:crypto';
import { access, mkdir, readFile, readdir, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

// The core owns what an exact origin is. The build never re-derives it.
import { parseOrigin } from '../core/src/scope.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEBEXT_DIR = path.join(HERE, 'webext');
const CORE_DIR = path.resolve(HERE, '..', 'core');

export const GENERATOR = 'a11y-harness/browser-adapters/build.mjs';
export const DEFAULT_CORE_DIST = path.join(CORE_DIR, 'dist');
export const DEFAULT_OUT_ROOT = path.join(HERE, 'dist');

// Target differences. This table is the only place the two browsers differ:
// everything else in the emitted directory is byte-identical between targets
// apart from the target name recorded in the generated data files.
//
// Both browsers take background.service_worker alone (Safari since 15.4), so
// the background key is the same today and stays in the table because it is
// the key most likely to diverge. Safari reads
// browser_specific_settings.safari; Chrome warns on that key, so only the
// Safari manifest carries it. 16.4 is the first Safari with storage.session,
// which the service worker needs. Source: D-005 result, section 3.
export const TARGETS = Object.freeze({
  chrome: Object.freeze({
    background: Object.freeze({ service_worker: 'service-worker.js' }),
    manifest: Object.freeze({}),
  }),
  safari: Object.freeze({
    background: Object.freeze({ service_worker: 'service-worker.js' }),
    manifest: Object.freeze({
      browser_specific_settings: Object.freeze({ safari: Object.freeze({ strict_min_version: '16.4' }) }),
    }),
  }),
});

// The complete set of top-level manifest keys this build may emit. A key that
// is not listed here fails the build, so a wider grant cannot arrive through
// the template or the target table.
export const MANIFEST_KEYS = Object.freeze([
  'manifest_version',
  'name',
  'version',
  'description',
  'permissions',
  'host_permissions',
  'background',
  'action',
  'content_security_policy',
  'content_scripts',
  'browser_specific_settings',
]);

// The keys the hand-written template must hold. Three of them are empty
// placeholders the build fills: host_permissions and content_scripts from the
// allowlist, background from the target table.
const TEMPLATE_KEYS = Object.freeze([
  'manifest_version',
  'name',
  'version',
  'description',
  'permissions',
  'host_permissions',
  'background',
  'action',
  'content_security_policy',
  'content_scripts',
]);

const RUN_AT = Object.freeze(['document_start', 'document_end', 'document_idle']);
const SHA256_HEX = /^[0-9a-f]{64}$/;
// A user-script ID becomes a file name, so it is one plain path segment. This
// is the core's own pattern (core/src/schema.ts, SCRIPT_ID): a site script's
// ID is derived from its host name, which contains dots.
const SCRIPT_ID = /^[a-z0-9][a-z0-9._-]{0,127}$/;

const STATIC_FILES = Object.freeze(['diagnostics.html', 'diagnostics.css', 'diagnostics.js']);

// The words the core's webextension adapter uses to name a browser and its
// engine in a `ready` event (core/src/adapters/webextension.ts,
// parseUserAgent). The service worker accepts these and a dotted version
// number in the browser fields, and nothing else. A test holds this list
// against that function, so a new word in the core fails here first.
export const BROWSER_LABELS = Object.freeze(['Blink', 'Chrome', 'Safari', 'WebKit', 'unknown']);

// The module name webext/service-worker.js imports its event vocabulary
// from. It is not a file: the build supplies its content when it bundles the
// worker.
export const VOCABULARY_MODULE = 'a11y-fixer:event-vocabulary';
const HASH_PLACEHOLDER = '0'.repeat(64);

export class BuildError extends Error {
  constructor(message) {
    super(message);
    this.name = 'BuildError';
  }
}

function fail(message) {
  throw new BuildError(message);
}

export function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Canonical JSON: object keys sorted recursively by UTF-16 code unit, arrays
// in order, no whitespace. Hash its UTF-8 bytes. The members are written out
// one by one because a rebuilt object would reorder integer-like keys.
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (isRecord(value)) {
    const members = Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`);
    return `{${members.join(',')}}`;
  }
  const text = JSON.stringify(value);
  if (text === undefined || (typeof value === 'number' && !Number.isFinite(value))) {
    fail('canonical JSON holds a value JSON cannot represent');
  }
  return text;
}

// `optional` names keys that may be present but need not be.
function requireKeys(value, keys, where, optional = []) {
  if (!isRecord(value)) fail(`${where} must be an object`);
  for (const key of Object.keys(value)) {
    if (!keys.includes(key) && !optional.includes(key)) fail(`${where} has unknown key "${key}"`);
  }
  for (const key of keys) {
    if (!Object.hasOwn(value, key)) fail(`${where} is missing "${key}"`);
  }
}

function requireHash(value, where) {
  if (typeof value !== 'string' || !SHA256_HEX.test(value)) {
    fail(`${where} must be 64 lowercase hex characters (SHA-256)`);
  }
}

// An object literal treats a "__proto__" key as a prototype assignment, which
// would make the generated bootstrap differ from the JSON it was built from.
function rejectProtoKeys(value, where) {
  if (Array.isArray(value)) {
    value.forEach((item, index) => rejectProtoKeys(item, `${where}[${index}]`));
  } else if (isRecord(value)) {
    for (const key of Object.keys(value)) {
      if (key === '__proto__') fail(`${where} must not hold a "__proto__" key`);
      rejectProtoKeys(value[key], `${where}.${key}`);
    }
  }
}

// One exact origin, as the core defines it, written in its canonical form.
export function parseExactOrigin(input) {
  if (typeof input === 'string' && input.includes('*')) {
    fail(`origin ${JSON.stringify(input)} uses a wildcard; the allowlist holds exact origins only`);
  }
  const parsed = parseOrigin(input);
  if (!parsed.ok) fail(`origin ${JSON.stringify(input)} is not an exact origin: ${parsed.error}`);
  if (parsed.origin.origin !== input) {
    fail(`origin ${JSON.stringify(input)} is not canonical; write it as ${JSON.stringify(parsed.origin.origin)}`);
  }
  return parsed.origin;
}

// Match patterns cannot be relied on to pin a port, so the pattern names the
// scheme and the exact host only. The core enforces the exact port and path.
export function originToMatchPattern(input) {
  const origin = parseExactOrigin(input);
  return `${origin.scheme}://${origin.hostname}/*`;
}

// The full set of patterns the extension may be granted: one per distinct
// scheme and host on the allowlist, sorted so the manifest does not depend on
// the order of the allowlist.
export function deriveMatchPatterns(origins) {
  if (!Array.isArray(origins) || origins.length === 0) {
    fail('allowlist.origins must be a non-empty array of exact origins');
  }
  const seen = new Set();
  const patterns = new Set();
  for (const origin of origins) {
    if (seen.has(origin)) fail(`allowlist.origins repeats ${JSON.stringify(origin)}`);
    seen.add(origin);
    patterns.add(originToMatchPattern(origin));
  }
  return [...patterns].sort();
}

// Validates the shared bootstrap file format, version 1, and nothing wider.
export function validateBootstrap(data) {
  requireKeys(data, ['version', 'bundle', 'allowlist', 'build', 'userscripts'], 'bootstrap');
  if (data.version !== 1) fail('bootstrap.version must be 1');

  requireKeys(data.bundle, ['version', 'rules'], 'bootstrap.bundle');
  if (data.bundle.version !== 1) fail('bootstrap.bundle.version must be 1');
  if (!Array.isArray(data.bundle.rules)) fail('bootstrap.bundle.rules must be an array');
  data.bundle.rules.forEach((rule, index) => {
    if (!isRecord(rule)) fail(`bootstrap.bundle.rules[${index}] must be an object`);
  });
  rejectProtoKeys(data.bundle, 'bootstrap.bundle');

  requireKeys(data.allowlist, ['version', 'origins'], 'bootstrap.allowlist');
  if (data.allowlist.version !== 1) fail('bootstrap.allowlist.version must be 1');
  deriveMatchPatterns(data.allowlist.origins);

  requireKeys(data.build, ['coreHash', 'rulesHash'], 'bootstrap.build');
  requireHash(data.build.coreHash, 'bootstrap.build.coreHash');
  requireHash(data.build.rulesHash, 'bootstrap.build.rulesHash');
  const rulesHash = sha256Hex(canonicalJson(data.bundle));
  if (rulesHash !== data.build.rulesHash) {
    fail(
      `bootstrap.build.rulesHash is ${data.build.rulesHash} but the canonical JSON of bootstrap.bundle ` +
        `(keys sorted recursively, no whitespace, UTF-8) hashes to ${rulesHash}`,
    );
  }

  if (!Array.isArray(data.userscripts)) fail('bootstrap.userscripts must be an array');
  const ids = new Set();
  data.userscripts.forEach((script, index) => {
    const where = `bootstrap.userscripts[${index}]`;
    // `eventHash` joined the shared format after the other four keys. It is
    // the digest the script reports in its events; `hash` pins its file.
    requireKeys(script, ['id', 'hash', 'runAt', 'scope'], where, ['eventHash']);
    if (typeof script.id !== 'string' || !SCRIPT_ID.test(script.id)) {
      fail(`${where}.id must be one plain file-name segment of lowercase letters, digits, ".", "-", and "_"`);
    }
    if (ids.has(script.id)) fail(`${where}.id repeats "${script.id}"`);
    ids.add(script.id);
    requireHash(script.hash, `${where}.hash`);
    if (Object.hasOwn(script, 'eventHash')) requireHash(script.eventHash, `${where}.eventHash`);
    if (!RUN_AT.includes(script.runAt)) fail(`${where}.runAt must be one of ${RUN_AT.join(', ')}`);
    requireKeys(script.scope, ['origin', 'pathname', 'frame'], `${where}.scope`);
    parseExactOrigin(script.scope.origin);
    if (!data.allowlist.origins.includes(script.scope.origin)) {
      fail(`${where}.scope.origin ${JSON.stringify(script.scope.origin)} is not on the allowlist`);
    }
    if (typeof script.scope.pathname !== 'string' || !script.scope.pathname.startsWith('/')) {
      fail(`${where}.scope.pathname must be a pathname pattern starting with "/"`);
    }
    // The manifest entry for a user script is all_frames: false, so a script
    // scoped to a child frame could never run. Refuse it instead of packaging
    // a script that silently does nothing.
    if (script.scope.frame !== 'top') fail(`${where}.scope.frame must be "top"`);
  });
  return data;
}

export async function loadManifestTemplate() {
  return readJson(path.join(WEBEXT_DIR, 'manifest.template.json'), 'the manifest template');
}

// Fills the hand-written template. The template carries no host and no
// content script of its own: both come from the allowlist, here.
export function buildManifest({ target, bootstrap, userscripts, template }) {
  if (!Object.hasOwn(TARGETS, target ?? '')) fail(`unknown target ${JSON.stringify(target)}; use chrome or safari`);
  const spec = TARGETS[target];
  requireKeys(template, TEMPLATE_KEYS, 'the manifest template');
  if (
    !Array.isArray(template.host_permissions) ||
    template.host_permissions.length !== 0 ||
    !Array.isArray(template.content_scripts) ||
    template.content_scripts.length !== 0 ||
    !isRecord(template.background) ||
    Object.keys(template.background).length !== 0
  ) {
    fail('the manifest template must leave host_permissions, content_scripts, and background empty');
  }
  const patterns = deriveMatchPatterns(bootstrap.allowlist.origins);
  const manifest = structuredClone(template);
  manifest.host_permissions = patterns;
  manifest.background = structuredClone(spec.background);
  manifest.content_scripts = [
    {
      matches: patterns,
      js: ['bootstrap.generated.js', 'fixer.iife.js'],
      run_at: 'document_start',
      all_frames: true,
    },
    ...userscripts.map((script) => ({
      matches: [originToMatchPattern(script.scope.origin)],
      js: [`userscripts/${script.id}.iife.js`],
      run_at: script.runAt,
      all_frames: false,
    })),
  ];
  Object.assign(manifest, structuredClone(spec.manifest));
  assertLeastPrivilege(manifest, patterns);
  return manifest;
}

// The last gate before anything is written: the manifest grants exactly the
// allowlist-derived patterns and the storage permission, and carries no key
// outside the closed set.
export function assertLeastPrivilege(manifest, patterns) {
  for (const key of Object.keys(manifest)) {
    if (!MANIFEST_KEYS.includes(key)) fail(`manifest key "${key}" is not allowed`);
  }
  if (manifest.manifest_version !== 3) fail('manifest_version must be 3');
  if (JSON.stringify(manifest.permissions) !== JSON.stringify(['storage'])) {
    fail('manifest.permissions must be exactly ["storage"]');
  }
  if (JSON.stringify(manifest.host_permissions) !== JSON.stringify(patterns)) {
    fail('manifest.host_permissions must equal the allowlist-derived patterns');
  }
  const allowed = new Set(patterns);
  manifest.content_scripts.forEach((entry, index) => {
    const where = `manifest.content_scripts[${index}]`;
    for (const key of Object.keys(entry)) {
      if (!['matches', 'js', 'run_at', 'all_frames'].includes(key)) fail(`${where} has unexpected key "${key}"`);
    }
    if (!Array.isArray(entry.matches) || entry.matches.length === 0) fail(`${where}.matches must not be empty`);
    for (const pattern of entry.matches) {
      if (!allowed.has(pattern)) fail(`${where}.matches holds ${JSON.stringify(pattern)}, which the allowlist does not derive`);
    }
  });
  const fixer = manifest.content_scripts[0];
  if (JSON.stringify(fixer.matches) !== JSON.stringify(patterns)) {
    fail('manifest.content_scripts[0].matches must equal the allowlist-derived patterns');
  }
  // Extension pages and the worker load packaged script and style only. With
  // `default-src 'none'` there is no connect, image, frame, or font source, so
  // neither can make a network request even by mistake.
  const policy = manifest.content_security_policy;
  if (!isRecord(policy) || Object.keys(policy).join() !== 'extension_pages' || typeof policy.extension_pages !== 'string') {
    fail('manifest.content_security_policy must hold exactly one string, extension_pages');
  }
  const directives = policy.extension_pages.split(';').map((directive) => directive.trim().split(/\s+/));
  if (!directives.some(([name, ...sources]) => name === 'default-src' && sources.join(' ') === "'none'")) {
    fail("manifest.content_security_policy.extension_pages must start from default-src 'none'");
  }
  for (const [name, ...sources] of directives) {
    for (const source of sources) {
      if (source !== "'self'" && source !== "'none'") {
        fail(`manifest.content_security_policy.extension_pages: ${name} may name only 'self' or 'none', not ${source}`);
      }
    }
  }
}

// U+2028 and U+2029 are legal in JSON strings and are written as escapes here
// so the generated file is plain ASCII-safe script in every engine.
function toScriptLiteral(value) {
  return JSON.stringify(value, null, 2)
    .replaceAll('\u2028', '\\u2028')
    .replaceAll('\u2029', '\\u2029');
}

export function renderBootstrapScript(bootstrap) {
  const value = {
    adapter: 'webextension',
    bundle: bootstrap.bundle,
    allowlist: bootstrap.allowlist,
    build: bootstrap.build,
  };
  return `globalThis.__A11Y_FIXER_BOOTSTRAP__ = ${toScriptLiteral(value)};\n`;
}

function renderDiagnosticsData({ target, bootstrap, userscripts, patterns }) {
  const value = {
    target,
    adapter: 'webextension',
    hosts: bootstrap.allowlist.origins.map((origin) => ({ origin, pattern: originToMatchPattern(origin) })),
    matchPatterns: patterns,
    ruleCount: bootstrap.bundle.rules.length,
    build: bootstrap.build,
    userscripts: userscripts.map((script) => ({
      id: script.id,
      hash: script.hash,
      eventHash: script.eventHash,
      runAt: script.runAt,
      scope: script.scope,
    })),
  };
  return `globalThis.__A11Y_FIXER_DIAGNOSTICS__ = ${toScriptLiteral(value)};\n`;
}

// A user script names itself in every event by a hash, and a file cannot hold
// the SHA-256 of its own bytes. The core build therefore hashes each bundle
// while 64 zeros stand where the digest will go, then writes the digest over
// them. True when `bytes` is the bundle that reports `digest`: the digest
// appears in it exactly once, and putting the zeros back reproduces it.
export function carriesOwnDigest(bytes, digest) {
  if (typeof digest !== 'string' || !SHA256_HEX.test(digest)) return false;
  const text = bytes.toString('utf8');
  const at = text.indexOf(digest);
  if (at === -1 || text.indexOf(digest, at + 1) !== -1) return false;
  const unstamped = `${text.slice(0, at)}${HASH_PLACEHOLDER}${text.slice(at + digest.length)}`;
  return sha256Hex(Buffer.from(unstamped, 'utf8')) === digest;
}

// The digest a bundle carries of itself, or null when it carries none. This
// reads the packaged bytes and nothing else, so what it returns is by
// construction the hash that file reports.
export function ownDigest(bytes) {
  const candidates = new Set(bytes.toString('utf8').match(/(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/g) ?? []);
  const carried = [...candidates].filter((candidate) => carriesOwnDigest(bytes, candidate));
  return carried.length === 1 ? carried[0] : null;
}

// Learns, for each packaged user script, the hash its `userscript-ran` events
// carry, so that the hash this build shows and the hash an event reports are
// tied to the same packaged bytes.
//
// The bootstrap file pins that hash as `eventHash`, and the core build
// records it in build.json beside the bundles. Neither is taken on trust.
// The bootstrap's value must be the digest the packaged file carries of
// itself, or, for a file that carries none, the SHA-256 of the file. When the
// record is there it must list every packaged script, each of its values
// must pass the same test, and it must say what the bootstrap file says: two
// sources, one value. When there is no record and the bootstrap file pins
// nothing, the digest the file carries is used as it stands, and a file that
// carries none has no known event hash (null): the build still packages it,
// the worker accepts no hash for it, and the popup says the hash is not
// known.
async function readEventHashes(coreDist, userscripts, files) {
  const hashes = new Map();
  if (userscripts.length === 0) return hashes;
  const recordFile = path.join(coreDist, 'build.json');
  let recorded = null;
  try {
    await access(recordFile);
    recorded = new Map();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (recorded !== null) {
    const record = await readJson(recordFile, 'the core build record');
    if (isRecord(record) && Array.isArray(record.userscripts)) {
      for (const entry of record.userscripts) {
        if (isRecord(entry) && typeof entry.id === 'string') recorded.set(entry.id, entry.hash);
      }
    }
  }
  for (const script of userscripts) {
    const relative = `userscripts/${script.id}.iife.js`;
    const carried = ownDigest(files.get(relative));
    const pinned = Object.hasOwn(script, 'eventHash') ? script.eventHash : null;
    if (pinned !== null && carried !== null && pinned !== carried) {
      fail(
        `the bootstrap file pins ${pinned} as the hash user script "${script.id}" reports in its events, ` +
          `but ${relative} carries the digest ${carried}; reassemble the bootstrap file`,
      );
    }
    if (pinned !== null && carried === null && pinned !== script.hash) {
      fail(
        `the bootstrap file pins ${pinned} as the hash user script "${script.id}" reports in its events, ` +
          `but ${relative} carries no digest of its own and that is not its SHA-256 either; reassemble the bootstrap file`,
      );
    }
    if (recorded === null) {
      hashes.set(script.id, pinned ?? carried);
      continue;
    }
    if (!recorded.has(script.id)) {
      fail(`${recordFile} does not record user script "${script.id}", so it does not describe these bundles; rebuild core/`);
    }
    const eventHash = recorded.get(script.id);
    if (typeof eventHash !== 'string' || !SHA256_HEX.test(eventHash)) {
      fail(`${recordFile}: the hash of user script "${script.id}" must be 64 lowercase hex characters (SHA-256)`);
    }
    if (carried !== null && eventHash !== carried) {
      fail(
        `${recordFile} records ${eventHash} as the hash user script "${script.id}" reports in its events, ` +
          `but ${relative} carries the digest ${carried}; rebuild core/`,
      );
    }
    if (carried === null && eventHash !== script.hash) {
      fail(
        `${recordFile} records ${eventHash} as the hash user script "${script.id}" reports in its events, ` +
          `but ${relative} carries no digest of its own and that is not its SHA-256 either; rebuild core/`,
      );
    }
    if (pinned !== null && pinned !== eventHash) {
      fail(
        `the bootstrap file pins ${pinned} as the hash user script "${script.id}" reports in its events, ` +
          `but ${recordFile} records ${eventHash}; reassemble the bootstrap file`,
      );
    }
    hashes.set(script.id, eventHash);
  }
  return hashes;
}

// The names an event from this extension's own content scripts may carry.
// The service worker hands them to the core's sanitizer, so the diagnostics
// record can only repeat what this build declares: its rule and user-script
// IDs, its build hashes and the hashes its user scripts report, the fixed
// browser labels, and the hosts its content scripts are injected on.
export function eventVocabulary(bootstrap, userscripts) {
  const ids = new Set();
  for (const rule of bootstrap.bundle.rules) {
    if (typeof rule.id === 'string') ids.add(rule.id);
  }
  for (const script of userscripts) ids.add(script.id);
  const hashes = new Set([bootstrap.build.coreHash, bootstrap.build.rulesHash]);
  for (const script of userscripts) {
    // A script whose event hash is not known has none the worker can accept.
    if (typeof script.eventHash === 'string') hashes.add(script.eventHash);
  }
  // Scheme and host, as in a match pattern: the core reports `ready` from
  // every port of an allowlisted host and enforces the exact port itself.
  const hosts = new Set();
  for (const entry of bootstrap.allowlist.origins) {
    const origin = parseExactOrigin(entry);
    hosts.add(`${origin.scheme}://${origin.hostname}`);
  }
  return {
    ids: [...ids].sort(),
    hashes: [...hashes].sort(),
    labels: [...BROWSER_LABELS],
    hosts: [...hosts].sort(),
  };
}

async function readRequired(file, what) {
  try {
    return await readFile(file);
  } catch (error) {
    if (error.code === 'ENOENT') fail(`${what} is missing: ${file}`);
    throw error;
  }
}

async function readJson(file, what) {
  const bytes = await readRequired(file, what);
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch (error) {
    return fail(`${what} is not valid JSON (${file}): ${error.message}`);
  }
}

// The worker source is hand-written; the event schema it validates against is
// the core's own module, bundled in so event meaning stays in one place. The
// vocabulary is the one generated module: it is data, written into the bundle
// as an object literal, and the worker's only import that is not a file.
async function bundleServiceWorker(vocabulary) {
  await readRequired(path.join(CORE_DIR, 'src', 'events.ts'), "the core's event sanitizer");
  const esbuild = await import('esbuild');
  const generatedVocabulary = {
    name: 'event-vocabulary',
    setup(context) {
      context.onResolve({ filter: /^a11y-fixer:/ }, (args) =>
        args.path === VOCABULARY_MODULE
          ? { path: 'event-vocabulary', namespace: 'a11y-fixer' }
          : { errors: [{ text: `unknown generated module "${args.path}"` }] },
      );
      context.onLoad({ filter: /.*/, namespace: 'a11y-fixer' }, () => ({
        contents: JSON.stringify(vocabulary),
        loader: 'json',
      }));
    },
  };
  let result;
  try {
    result = await esbuild.build({
      absWorkingDir: HERE,
      entryPoints: [path.join(WEBEXT_DIR, 'service-worker.js')],
      bundle: true,
      format: 'iife',
      platform: 'browser',
      target: ['es2022'],
      charset: 'utf8',
      legalComments: 'none',
      minify: false,
      sourcemap: false,
      write: false,
      logLevel: 'silent',
      plugins: [generatedVocabulary],
    });
  } catch (error) {
    const messages = (error.errors ?? []).map((entry) => entry.text);
    return fail(`the service worker did not bundle: ${messages.length > 0 ? messages.join('; ') : error.message}`);
  }
  return { bytes: Buffer.from(result.outputFiles[0].contents), esbuild: esbuild.version };
}

function safeRelative(file) {
  return (
    typeof file === 'string' &&
    file !== '' &&
    !path.isAbsolute(file) &&
    !file.split(/[\\/]/).some((part) => part === '' || part === '.' || part === '..')
  );
}

const PARTIAL = /\.partial-(\d+)$/;

function processIsAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

// Replaces a previous build in place, and refuses a directory this build did
// not produce.
//
// Each file arrives whole: it is written beside its destination and renamed
// over it, so a reader (a test, or a browser reloading the extension) never
// sees a truncated or missing file. Files the new build no longer emits are
// removed afterwards, and build-info.json is written last. The only files
// ever deleted are ones a previous run of this build listed in its own
// build-info.json, and its own interrupted partial writes.
async function writeOutput(outDir, files, buildInfoBytes) {
  let existing = [];
  try {
    existing = await readdir(outDir, { recursive: true });
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  let previousFiles = [];
  if (existing.length > 0) {
    let previous = null;
    try {
      previous = JSON.parse(await readFile(path.join(outDir, 'build-info.json'), 'utf8'));
    } catch {
      previous = null;
    }
    if (!isRecord(previous) || previous.generator !== GENERATOR || !Array.isArray(previous.files)) {
      fail(`refusing to write into ${outDir}: it is not empty and was not produced by this build`);
    }
    previousFiles = previous.files.map((file) => file?.path).filter(safeRelative);
    // A partial write left by a build that was killed. One that belongs to a
    // build still running is left for that build to finish.
    for (const name of existing) {
      const owner = PARTIAL.exec(name);
      if (owner !== null && !processIsAlive(Number(owner[1]))) await rm(path.join(outDir, name), { force: true });
    }
  }

  async function place(relative, bytes) {
    const destination = path.join(outDir, relative);
    const partial = `${destination}.partial-${process.pid}`;
    await mkdir(path.dirname(destination), { recursive: true });
    try {
      await writeFile(partial, bytes);
      await rename(partial, destination);
    } catch (error) {
      await rm(partial, { force: true });
      throw error;
    }
  }

  for (const [relative, bytes] of files) await place(relative, bytes);

  const stale = previousFiles.filter((file) => !files.has(file));
  for (const file of stale) await rm(path.join(outDir, file), { force: true });
  const dirs = new Set(stale.map((file) => path.dirname(file)).filter((dir) => dir !== '.'));
  for (const dir of [...dirs].sort().reverse()) {
    try {
      await rmdir(path.join(outDir, dir));
    } catch (error) {
      if (error.code !== 'ENOTEMPTY' && error.code !== 'ENOENT') throw error;
    }
  }

  await place('build-info.json', buildInfoBytes);
}

// Builds one target. Every check runs, and every byte is produced in memory,
// before the output directory is touched, so a failed build writes nothing.
export async function build(options) {
  const target = options?.target;
  if (!Object.hasOwn(TARGETS, target ?? '')) fail(`unknown target ${JSON.stringify(target)}; use chrome or safari`);
  const coreDist = path.resolve(options.coreDist ?? DEFAULT_CORE_DIST);
  const bootstrapFile = path.resolve(options.bootstrap ?? path.join(coreDist, 'bootstrap.json'));
  const outDir = path.resolve(options.out ?? path.join(DEFAULT_OUT_ROOT, target));

  const bootstrap = validateBootstrap(await readJson(bootstrapFile, 'the bootstrap file'));
  // The user scripts to package, as the bootstrap file pins them.
  const pinned = options.noUserscripts === true ? [] : bootstrap.userscripts;
  const patterns = deriveMatchPatterns(bootstrap.allowlist.origins);

  const fixer = await readRequired(path.join(coreDist, 'fixer.iife.js'), 'the core bundle');
  const fixerHash = sha256Hex(fixer);
  if (fixerHash !== bootstrap.build.coreHash) {
    fail(`fixer.iife.js hashes to ${fixerHash} but the bootstrap file pins coreHash ${bootstrap.build.coreHash}`);
  }

  const files = new Map();
  files.set('bootstrap.generated.js', Buffer.from(renderBootstrapScript(bootstrap), 'utf8'));
  files.set('fixer.iife.js', fixer);
  for (const script of pinned) {
    const relative = `userscripts/${script.id}.iife.js`;
    const bytes = await readRequired(path.join(coreDist, 'userscripts', `${script.id}.iife.js`), `user script "${script.id}"`);
    const hash = sha256Hex(bytes);
    if (hash !== script.hash) {
      fail(`${relative} hashes to ${hash} but the bootstrap file pins ${script.hash}`);
    }
    files.set(relative, bytes);
  }
  // Each packaged user script, with the hash its events carry beside the
  // hash of its file.
  const eventHashes = await readEventHashes(coreDist, pinned, files);
  const userscripts = pinned.map((script) => ({ ...script, eventHash: eventHashes.get(script.id) }));

  const worker = await bundleServiceWorker(eventVocabulary(bootstrap, userscripts));
  files.set('service-worker.js', worker.bytes);
  for (const name of STATIC_FILES) {
    files.set(name, await readRequired(path.join(WEBEXT_DIR, name), `the shared source ${name}`));
  }
  files.set(
    'diagnostics-data.generated.js',
    Buffer.from(renderDiagnosticsData({ target, bootstrap, userscripts, patterns }), 'utf8'),
  );

  const manifest = buildManifest({ target, bootstrap, userscripts, template: await loadManifestTemplate() });
  for (const entry of manifest.content_scripts) {
    for (const file of entry.js) {
      if (!files.has(file)) fail(`manifest names ${file}, which this build does not emit`);
    }
  }
  files.set('manifest.json', Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8'));

  const listing = [...files.keys()].sort().map((file) => ({
    path: file,
    sha256: sha256Hex(files.get(file)),
    bytes: files.get(file).length,
  }));
  const buildInfo = {
    version: 1,
    generator: GENERATOR,
    target,
    adapter: 'webextension',
    // One hash for the whole extension: the SHA-256 of the canonical JSON of
    // `files`. build-info.json itself is the only emitted file not listed.
    adapterHash: sha256Hex(canonicalJson(listing)),
    bootstrap: {
      coreHash: bootstrap.build.coreHash,
      rulesHash: bootstrap.build.rulesHash,
      userscripts: userscripts.map((script) => ({ id: script.id, hash: script.hash })),
    },
    // The active user scripts. `hash` is the SHA-256 of the packaged file,
    // which the bootstrap file pins. `eventHash` is the value the script
    // reports in its `userscript-ran` events; match an event to this list by
    // `eventHash`. It is null when the file carries no digest of its own and
    // the core build left no record of one.
    userscripts: userscripts.map((script) => ({ id: script.id, hash: script.hash, eventHash: script.eventHash })),
    // How this directory was asked for. With noUserscripts the user scripts
    // the bootstrap file pins were left out on purpose; without it, an empty
    // list above means the bootstrap file itself held none.
    options: { noUserscripts: options.noUserscripts === true },
    origins: [...bootstrap.allowlist.origins],
    matchPatterns: patterns,
    ruleCount: bootstrap.bundle.rules.length,
    tools: { esbuild: worker.esbuild },
    files: listing,
  };
  const buildInfoBytes = Buffer.from(`${JSON.stringify(buildInfo, null, 2)}\n`, 'utf8');

  await mkdir(outDir, { recursive: true });
  await writeOutput(outDir, files, buildInfoBytes);
  return { outDir, manifest, buildInfo };
}

const USAGE =
  'usage: node browser-adapters/build.mjs --target chrome|safari [--bootstrap <file>] [--core-dist <dir>] [--out <dir>] [--no-userscripts]';

async function main(argv) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      options: {
        target: { type: 'string' },
        bootstrap: { type: 'string' },
        'core-dist': { type: 'string' },
        out: { type: 'string' },
        'no-userscripts': { type: 'boolean', default: false },
      },
    }));
  } catch (error) {
    process.stderr.write(`${error.message}\n${USAGE}\n`);
    return 64;
  }
  if (!Object.hasOwn(TARGETS, values.target ?? '')) {
    process.stderr.write(`--target must be chrome or safari\n${USAGE}\n`);
    return 64;
  }
  try {
    const result = await build({
      target: values.target,
      bootstrap: values.bootstrap,
      coreDist: values['core-dist'],
      out: values.out,
      noUserscripts: values['no-userscripts'],
    });
    const info = result.buildInfo;
    process.stdout.write(
      [
        `built ${info.target} -> ${result.outDir}`,
        `  hosts       ${info.matchPatterns.join(' ')}`,
        `  rules       ${info.ruleCount}`,
        `  userscripts ${info.userscripts.map((script) => script.id).join(' ') || (info.options.noUserscripts ? '(off: --no-userscripts)' : '(none)')}`,
        `  coreHash    ${info.bootstrap.coreHash}`,
        `  rulesHash   ${info.bootstrap.rulesHash}`,
        `  adapterHash ${info.adapterHash}`,
        `  files       ${info.files.length + 1}`,
        '',
      ].join('\n'),
    );
    return 0;
  } catch (error) {
    if (error instanceof BuildError) {
      process.stderr.write(`build failed: ${error.message}\n`);
      return 1;
    }
    throw error;
  }
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
