#!/usr/bin/env node
// Static check of the built Safari Web Extension folder. The verifier runs it,
// and so does build.sh before it tells a person the folder is ready to load.
//
//   node browser-adapters/safari/check.mjs
//        [--dist <dir>] [--bootstrap <file>] [--allowlist <file>] [--rules <dir>]
//        [--userscripts packaged|none]
//
// Five checks. All of them read files and nothing else: no browser is
// started, nothing is written, and no network request is made.
//
//   hosts        The manifest names hosts in exactly two places,
//                host_permissions and content_scripts[].matches, and the set
//                it names equals the set derived from rules/allowlist.json.
//   manifest     The manifest holds only the keys the build emits and grants
//                nothing more: permissions is exactly ["storage"], the
//                background is the one packaged service worker, a content
//                script holds four known keys, and the content security
//                policy names no source but 'self' and 'none'.
//   hashes       fixer.iife.js, every user script, and the packaged rule data
//                match the hashes in core/dist/bootstrap.json, no content
//                script loads a file those hashes do not pin, and the
//                bootstrap file is current with the rule packs in rules/.
//                Where the bootstrap file pins the hash a user script reports
//                in its events (eventHash), the packaged file must carry
//                exactly that digest of itself.
//   files        Every file in the folder is one the build listed in its own
//                record, build-info.json, with the bytes it recorded, and the
//                folder holds nothing else. The record agrees with the
//                bootstrap file, and a folder built with user scripts on
//                holds every user script the bootstrap file lists.
//   safari-keys  The manifest holds none of the known cases of a key or a
//                pattern that Safari 27 rejects or silently ignores, per the
//                D-005 result, section 3.
//
// --userscripts states which folder the caller meant to build. "packaged"
// fails unless every user script the bootstrap file lists is in the folder;
// "none" fails if any user script is in it. Without the option both pass,
// and the summary says which one this is.
//
// What this check does not prove. build-info.json is written by the build, so
// a folder whose files and record were both rewritten to agree passes the
// files check; `pnpm --dir browser-adapters test` compares the folder with a
// fresh build byte for byte. The rule packs are compared with the bootstrap
// file by hash; whether the core was rebuilt after core/ or userscripts/
// changed is not something this check can see.
//
// This file derives the expected patterns and the canonical JSON itself and
// imports nothing from the build, so a mistake in build.mjs cannot pass here
// by being repeated. test/check.test.mjs asserts the two agree.
//
// Exit status: 0 every check passed, 1 at least one finding, 64 usage error.

import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');

export const DEFAULTS = Object.freeze({
  dist: path.join(REPO_ROOT, 'browser-adapters', 'dist', 'safari'),
  bootstrap: path.join(REPO_ROOT, 'core', 'dist', 'bootstrap.json'),
  allowlist: path.join(REPO_ROOT, 'rules', 'allowlist.json'),
  rules: path.join(REPO_ROOT, 'rules'),
});

// The Safari this payload is loaded into: the installed version the D-005
// result records. A manifest version range that excludes it cannot load.
export const SAFARI_TARGET_VERSION = '27.2';

export const BUILD_COMMAND = './browser-adapters/safari/build.sh';
export const ASSEMBLE_COMMAND = 'node scripts/assemble.mjs';
export const USERSCRIPT_EXPECTATIONS = Object.freeze(['packaged', 'none']);

const MANIFEST_FILE = 'manifest.json';
const BUILD_INFO_FILE = 'build-info.json';
const BUILD_GENERATOR = 'a11y-harness/browser-adapters/build.mjs';
const BUILD_TARGET = 'safari';
const RULES_SUFFIX = '.rules.json';
const USERSCRIPT_FILE = /^userscripts\/([^/]+)\.iife\.js$/;

const FIXER_FILE = 'fixer.iife.js';
const PACKAGED_BOOTSTRAP_FILE = 'bootstrap.generated.js';
const FIXER_ENTRY_JS = Object.freeze([PACKAGED_BOOTSTRAP_FILE, FIXER_FILE]);
const PACKAGED_PREFIX = 'globalThis.__A11Y_FIXER_BOOTSTRAP__ = ';
const PACKAGED_SUFFIX = ';\n';
const PACKAGED_KEYS = Object.freeze(['adapter', 'allowlist', 'build', 'bundle']);

// Everything the build puts in the Safari manifest, and nothing else. This
// list is written out here, not imported, so a key added to the build is
// refused until someone adds it here on purpose.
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
const PERMISSIONS = Object.freeze(['storage']);
const BACKGROUND = Object.freeze({ service_worker: 'service-worker.js' });
const ACTION_KEYS = Object.freeze(['default_title', 'default_popup']);
const CONTENT_SCRIPT_KEYS = Object.freeze(['matches', 'js', 'run_at', 'all_frames']);
const CSP_SOURCES = Object.freeze(["'self'", "'none'"]);
// A content security policy separates tokens with ASCII white space only.
const CSP_SPACE = /[\t\n\f\r ]+/;

const SHA256_HEX = /^[0-9a-f]{64}$/;
const HOST_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const RUN_AT = Object.freeze(['document_start', 'document_end', 'document_idle']);
// Anything in a manifest string that names a host: the all-hosts keyword, or
// a scheme followed by "://". A match pattern and a plain URL both qualify.
const URL_TOKEN = /<all_urls>|(?:\*|[A-Za-z][A-Za-z0-9+.-]*):\/\/[^\s"'<>;,]*/g;
const HOST_PERMISSION_PATH = /^manifest\.host_permissions\[\d+\]$/;
const CONTENT_MATCH_PATH = /^manifest\.content_scripts\[\d+\]\.matches\[\d+\]$/;
// Every place a manifest holds a match pattern. The Safari pattern rules
// speak about these and nothing else.
const MATCH_PATTERN_PATH = new RegExp(
  [
    '^manifest\\.(?:optional_)?(?:host_)?permissions\\[\\d+\\]$',
    '^manifest\\.content_scripts\\[\\d+\\]\\.(?:exclude_)?matches\\[\\d+\\]$',
    '^manifest\\.web_accessible_resources\\[\\d+\\]\\.matches\\[\\d+\\]$',
    '^manifest\\.externally_connectable\\.matches\\[\\d+\\]$',
  ].join('|'),
);

function finding(check, code, message) {
  return { check, code, message };
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function quote(value) {
  return JSON.stringify(value) ?? String(value);
}

export function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

// Canonical JSON as the shared bootstrap format defines it: object keys
// sorted recursively, arrays in order, no whitespace. Its UTF-8 bytes are
// what rulesHash is the SHA-256 of.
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
    throw new TypeError('canonical JSON holds a value JSON cannot represent');
  }
  return text;
}

// The JSON path of the first value JSON cannot represent, or null. A file can
// hold one: JSON.parse reads a number too large for a double, such as 1e999,
// as Infinity. Every document is asked this before it is compared or hashed,
// so such a value is a finding and never an exception.
export function findUnrepresentable(value, where) {
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      const hit = findUnrepresentable(item, `${where}[${index}]`);
      if (hit !== null) return hit;
    }
    return null;
  }
  if (isRecord(value)) {
    for (const key of Object.keys(value)) {
      const hit = findUnrepresentable(value[key], `${where}.${key}`);
      if (hit !== null) return hit;
    }
    return null;
  }
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return null;
  if (typeof value === 'number' && Number.isFinite(value)) return null;
  return where;
}

const UNREPRESENTABLE = 'holds a value JSON cannot represent (a number such as 1e999 is read as Infinity)';

// Whether two values are the same JSON data. A value JSON cannot represent
// equals nothing, itself included.
function sameJson(left, right) {
  if (findUnrepresentable(left, '') !== null || findUnrepresentable(right, '') !== null) return false;
  return canonicalJson(left) === canonicalJson(right);
}

// --- the allowlist and the patterns it derives -------------------------------

// One exact origin gives one match pattern: its scheme and host, any path.
// A pattern carries no port, because Safari refuses a port in a pattern
// (D-005 result, section 3); the shared core enforces the exact port.
export function originToPattern(origin) {
  if (typeof origin !== 'string' || origin === '') return { ok: false, reason: 'is not a non-empty string' };
  if (origin.includes('*')) return { ok: false, reason: 'uses a wildcard' };
  let url;
  try {
    url = new URL(origin);
  } catch {
    return { ok: false, reason: 'does not parse as a URL' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, reason: 'is not an http or https origin' };
  }
  // Equality with the parsed origin refuses a path, a trailing slash, a
  // query, a fragment, user-info, upper case, and a spelled-out default port.
  if (url.origin !== origin) {
    return { ok: false, reason: 'is not written as one exact origin, scheme://host[:port] and nothing else' };
  }
  const scheme = url.protocol.slice(0, -1);
  const host = url.hostname;
  if (url.port !== '' && Number(url.port) < 1) return { ok: false, reason: 'names port 0' };
  if (scheme === 'http') {
    if (host !== '127.0.0.1' && host !== 'localhost') return { ok: false, reason: 'uses http off the loopback host' };
    if (url.port === '') return { ok: false, reason: 'is an http origin without an explicit port' };
  } else {
    const labels = host.split('.');
    if (host.length > 253 || !labels.every((label) => HOST_LABEL.test(label))) {
      return { ok: false, reason: 'does not name one exact lowercase DNS host' };
    }
    const last = labels[labels.length - 1];
    if (/^[0-9]+$/.test(last) || /^0x[0-9a-f]*$/.test(last)) {
      return { ok: false, reason: 'uses an IP literal over https' };
    }
  }
  return { ok: true, pattern: `${scheme}://${host}/*` };
}

// Reads the allowlist document and derives the full expected pattern set.
// Returns { patterns, origins, findings }; patterns is sorted and unique.
export function derivePatterns(allowlist) {
  const findings = [];
  const add = (code, message) => findings.push(finding('hosts', code, message));
  const empty = { patterns: [], origins: [], findings };
  if (!isRecord(allowlist)) {
    add('E_ALLOWLIST_SHAPE', 'the allowlist must be an object');
    return empty;
  }
  for (const key of Object.keys(allowlist)) {
    if (key !== 'version' && key !== 'origins') add('E_ALLOWLIST_SHAPE', `the allowlist has unknown key ${quote(key)}`);
  }
  if (allowlist.version !== 1) add('E_ALLOWLIST_SHAPE', 'the allowlist version must be 1');
  if (!Array.isArray(allowlist.origins) || allowlist.origins.length === 0) {
    add('E_ALLOWLIST_SHAPE', 'the allowlist origins must be a non-empty array of exact origins');
    return empty;
  }
  const seen = new Set();
  const patterns = new Set();
  for (const origin of allowlist.origins) {
    const result = originToPattern(origin);
    if (!result.ok) {
      add('E_ALLOWLIST_ORIGIN', `allowlist origin ${quote(origin)} ${result.reason}`);
    } else if (seen.has(origin)) {
      add('E_ALLOWLIST_ORIGIN', `allowlist origin ${quote(origin)} is listed twice`);
    } else {
      seen.add(origin);
      patterns.add(result.pattern);
    }
  }
  if (findings.length > 0) return empty;
  return { patterns: [...patterns].sort(), origins: [...allowlist.origins], findings };
}

// Every host-naming token in the manifest, with the JSON path of the string
// that holds it.
export function collectUrlTokens(value, where = 'manifest') {
  if (typeof value === 'string') {
    return [...value.matchAll(URL_TOKEN)].map((match) => ({ where, token: match[0] }));
  }
  if (Array.isArray(value)) return value.flatMap((item, index) => collectUrlTokens(item, `${where}[${index}]`));
  if (isRecord(value)) return Object.keys(value).flatMap((key) => collectUrlTokens(value[key], `${where}.${key}`));
  return [];
}

function contentScriptEntries(manifest) {
  return Array.isArray(manifest.content_scripts) ? manifest.content_scripts : [];
}

function entryJs(entry) {
  return isRecord(entry) && Array.isArray(entry.js) ? entry.js : [];
}

function loadsCore(entry) {
  const js = entryJs(entry);
  return js.includes(FIXER_FILE) || js.includes(PACKAGED_BOOTSTRAP_FILE);
}

// Compares one pattern list in the manifest with the patterns it must hold.
function comparePatternList(list, expected, where, add, codes) {
  if (!Array.isArray(list)) {
    add(codes.shape, `${where} must be an array of match patterns`);
    return;
  }
  const allowed = new Set(expected);
  const seen = new Set();
  for (const entry of list) {
    if (!allowed.has(entry)) {
      add(codes.extra, `${where} holds ${quote(entry)}, which is not one of the expected patterns ${quote(expected)}`);
    } else if (seen.has(entry)) {
      add(codes.duplicate, `${where} lists ${quote(entry)} more than once`);
    }
    seen.add(entry);
  }
  for (const pattern of expected) {
    if (!seen.has(pattern)) add(codes.missing, `${where} is missing ${quote(pattern)}`);
  }
}

// --- check 1: hosts ------------------------------------------------------------

export function checkHosts({ manifest, allowlist, bootstrap }) {
  const derived = derivePatterns(allowlist);
  const findings = [...derived.findings];
  if (findings.length > 0) return findings;
  const add = (code, message) => findings.push(finding('hosts', code, message));
  const expected = derived.patterns;

  // The bootstrap file the three hosts share must come from this allowlist.
  const assembled = isRecord(bootstrap) && isRecord(bootstrap.allowlist) ? bootstrap.allowlist.origins : null;
  if (!Array.isArray(assembled) || !sameJson([...assembled].sort(), [...derived.origins].sort())) {
    add(
      'E_BOOTSTRAP_ALLOWLIST',
      `the bootstrap file was assembled from origins ${quote(assembled)} but the allowlist holds ${quote(derived.origins)}. ` +
        `Run: ${ASSEMBLE_COMMAND}`,
    );
  }

  comparePatternList(manifest.host_permissions, expected, 'manifest.host_permissions', add, {
    shape: 'E_HOSTS_SHAPE',
    extra: 'E_HOSTS_EXTRA',
    duplicate: 'E_HOSTS_DUPLICATE',
    missing: 'E_HOSTS_MISSING',
  });

  const entries = contentScriptEntries(manifest);
  if (entries.length === 0) add('E_MATCHES_SHAPE', 'manifest.content_scripts must be a non-empty array');
  const coreEntries = entries.filter(loadsCore);
  if (coreEntries.length !== 1) {
    add('E_FIXER_MATCHES', `exactly one content script must load the core; found ${coreEntries.length}, so its matches cannot be checked`);
  }
  const scripts = new Map();
  if (isRecord(bootstrap) && Array.isArray(bootstrap.userscripts)) {
    for (const script of bootstrap.userscripts) {
      if (isRecord(script) && typeof script.id === 'string') scripts.set(`userscripts/${script.id}.iife.js`, script);
    }
  }
  entries.forEach((entry, index) => {
    const where = `manifest.content_scripts[${index}].matches`;
    const matches = isRecord(entry) ? entry.matches : undefined;
    if (loadsCore(entry)) {
      // The core runs on every allowlisted host and enforces the exact
      // origin, port, path, and frame itself.
      comparePatternList(matches, expected, where, add, {
        shape: 'E_MATCHES_SHAPE',
        extra: 'E_MATCHES_EXTRA',
        duplicate: 'E_MATCHES_DUPLICATE',
        missing: 'E_FIXER_MATCHES',
      });
      return;
    }
    // A user script is offered only the host of its own scope, and its scope
    // is one of the allowlisted origins exactly: the same scheme, host, and
    // port. A host that is allowlisted on another port is not enough.
    const script = scripts.get(entryJs(entry)[0]);
    const origin = script !== undefined && isRecord(script.scope) ? script.scope.origin : undefined;
    const scoped = script !== undefined ? originToPattern(origin) : null;
    if (scoped !== null && scoped.ok && derived.origins.includes(origin)) {
      comparePatternList(matches, [scoped.pattern], where, add, {
        shape: 'E_MATCHES_SHAPE',
        extra: 'E_USERSCRIPT_MATCHES',
        duplicate: 'E_MATCHES_DUPLICATE',
        missing: 'E_USERSCRIPT_MATCHES',
      });
      return;
    }
    if (script !== undefined) {
      add(
        'E_USERSCRIPT_MATCHES',
        `${where}: the scope origin of user script ${quote(script.id)} is not on the allowlist: ` +
          `${quote(origin)} is not one of ${quote(derived.origins)}`,
      );
    }
    // An entry the bootstrap file does not explain. The hashes check reports
    // the entry itself; here every pattern must still be an expected one.
    if (!Array.isArray(matches) || matches.length === 0) {
      add('E_MATCHES_SHAPE', `${where} must be a non-empty array of match patterns`);
      return;
    }
    for (const pattern of matches) {
      if (!expected.includes(pattern)) {
        add('E_MATCHES_EXTRA', `${where} holds ${quote(pattern)}, which is not one of the expected patterns ${quote(expected)}`);
      }
    }
  });

  // No other key may hold a URL or a match pattern: not
  // optional_host_permissions, not permissions, not externally_connectable.
  // The content security policy is read source by source in the manifest
  // check, because a policy source can name a host with no "://" in it.
  for (const { where, token } of collectUrlTokens(manifest)) {
    if (HOST_PERMISSION_PATH.test(where) || CONTENT_MATCH_PATH.test(where)) continue;
    add(
      'E_HOST_ELSEWHERE',
      `${where} names ${quote(token)}; a host may appear only in host_permissions and content_scripts[].matches`,
    );
  }

  // activeTab grants the page of any site the person clicks the extension on.
  for (const key of ['permissions', 'optional_permissions']) {
    if (Array.isArray(manifest[key]) && manifest[key].includes('activeTab')) {
      add('E_HOSTS_ACTIVETAB', `manifest.${key} holds "activeTab", which grants hosts outside the allowlist on a click`);
    }
  }
  return findings;
}

// --- check 2: the manifest is closed -------------------------------------------

// The manifest asks for nothing the build does not emit. `text` is the file
// as it is on disk; when it is given, its form is checked too.
export function checkManifest({ manifest, text }) {
  const findings = [];
  const add = (code, message) => findings.push(finding('manifest', code, message));

  // A repeated key is legal JSON, and two readers may keep different ones:
  // this check would see the last, and nothing here can say which Safari
  // keeps. The build writes two-space JSON with one final newline, and a
  // file with a repeated key, a comment, or hand formatting is not that.
  if (text !== undefined && text !== `${JSON.stringify(manifest, null, 2)}\n`) {
    add(
      'E_MANIFEST_FORM',
      `${MANIFEST_FILE} is not written as the build writes it (two-space JSON, each key once, one final newline), ` +
        `so Safari and this check could read different manifests. Run: ${BUILD_COMMAND}`,
    );
  }

  for (const key of Object.keys(manifest)) {
    if (!MANIFEST_KEYS.includes(key)) {
      add('E_MANIFEST_KEY', `manifest.${key} is present; the build emits only ${MANIFEST_KEYS.join(', ')}`);
    }
  }

  if (!sameJson(manifest.permissions, PERMISSIONS)) {
    add('E_PERMISSIONS', `manifest.permissions is ${quote(manifest.permissions)}; it must be exactly ${quote(PERMISSIONS)}`);
  }

  if (!sameJson(manifest.background, BACKGROUND)) {
    add('E_BACKGROUND', `manifest.background is ${quote(manifest.background)}; it must be exactly ${quote(BACKGROUND)}`);
  }

  if (Object.hasOwn(manifest, 'action')) {
    const action = manifest.action;
    if (!isRecord(action)) {
      add('E_ACTION', `manifest.action is ${quote(action)}; it must be an object`);
    } else {
      for (const key of Object.keys(action)) {
        if (!ACTION_KEYS.includes(key)) {
          add('E_ACTION', `manifest.action.${key} is present; the build emits only ${ACTION_KEYS.join(' and ')}`);
        } else if (typeof action[key] !== 'string') {
          add('E_ACTION', `manifest.action.${key} must be a string`);
        }
      }
    }
  }

  contentScriptEntries(manifest).forEach((entry, index) => {
    const where = `manifest.content_scripts[${index}]`;
    // An entry that is not an object is reported by the hashes check.
    if (!isRecord(entry)) return;
    for (const key of Object.keys(entry)) {
      if (!CONTENT_SCRIPT_KEYS.includes(key)) {
        add('E_CONTENT_SCRIPT_KEY', `${where}.${key} is present; a content script may hold only ${CONTENT_SCRIPT_KEYS.join(', ')}`);
      }
    }
    if (loadsCore(entry)) {
      // The core is offered every frame and applies each rule's frame scope
      // itself; without all_frames a rule scoped to a child frame never runs.
      if (entry.all_frames !== true) add('E_CONTENT_SCRIPT_FRAMES', `${where}.all_frames is ${quote(entry.all_frames)}; the core entry must say true`);
    } else if (entry.all_frames !== false) {
      // Every user script is scoped to the top frame.
      add('E_CONTENT_SCRIPT_FRAMES', `${where}.all_frames is ${quote(entry.all_frames)}; a user-script entry must say false`);
    }
  });

  // Extension pages and the worker load packaged script and style only.
  const policy = manifest.content_security_policy;
  if (!isRecord(policy) || !sameJson(Object.keys(policy), ['extension_pages']) || typeof policy.extension_pages !== 'string') {
    add('E_CSP', `manifest.content_security_policy is ${quote(policy)}; it must hold exactly one string, extension_pages`);
  } else {
    const where = 'manifest.content_security_policy.extension_pages';
    const directives = policy.extension_pages
      .split(';')
      .map((directive) => directive.split(CSP_SPACE).filter((token) => token !== ''))
      .filter((tokens) => tokens.length > 0);
    // A browser keeps the first of two directives with one name, so a
    // repeated name would let the later, checked one be ignored.
    const names = new Set();
    for (const [name, ...sources] of directives) {
      const lower = name.toLowerCase();
      if (names.has(lower)) add('E_CSP', `${where} holds the directive ${name} more than once`);
      names.add(lower);
      for (const source of sources) {
        if (!CSP_SOURCES.includes(source)) {
          add('E_CSP_SOURCE', `${where}: ${name} names ${source}; a source may be only 'self' or 'none'`);
        }
      }
    }
    if (!directives.some(([name, ...sources]) => name === 'default-src' && sources.length === 1 && sources[0] === "'none'")) {
      add('E_CSP', `${where} must hold the directive default-src 'none'`);
    }
  }
  return findings;
}

// --- check 3: hashes -----------------------------------------------------------

function bootstrapShapeProblems(bootstrap) {
  const problems = [];
  if (!isRecord(bootstrap)) return ['the bootstrap file must be an object'];
  const unrepresentable = findUnrepresentable(bootstrap, 'bootstrap');
  if (unrepresentable !== null) return [`${unrepresentable} ${UNREPRESENTABLE}`];
  if (!isRecord(bootstrap.build)) return ['bootstrap.build must be an object'];
  for (const key of ['coreHash', 'rulesHash']) {
    if (typeof bootstrap.build[key] !== 'string' || !SHA256_HEX.test(bootstrap.build[key])) {
      problems.push(`bootstrap.build.${key} must be 64 lowercase hex characters (SHA-256)`);
    }
  }
  if (!isRecord(bootstrap.bundle) || !Array.isArray(bootstrap.bundle.rules)) {
    problems.push('bootstrap.bundle must be an object with a rules array');
  }
  if (!isRecord(bootstrap.allowlist)) problems.push('bootstrap.allowlist must be an object');
  if (!Array.isArray(bootstrap.userscripts)) {
    problems.push('bootstrap.userscripts must be an array');
    return problems;
  }
  const ids = new Set();
  bootstrap.userscripts.forEach((script, index) => {
    const where = `bootstrap.userscripts[${index}]`;
    if (!isRecord(script)) {
      problems.push(`${where} must be an object`);
      return;
    }
    // The ID becomes a file name, so it is one plain path segment.
    if (typeof script.id !== 'string' || script.id === '' || /[/\\\u0000]/.test(script.id) || /^\.{1,2}$/.test(script.id)) {
      problems.push(`${where}.id must be one plain file-name segment`);
    } else if (ids.has(script.id)) {
      problems.push(`${where}.id repeats ${quote(script.id)}`);
    } else {
      ids.add(script.id);
    }
    if (typeof script.hash !== 'string' || !SHA256_HEX.test(script.hash)) {
      problems.push(`${where}.hash must be 64 lowercase hex characters (SHA-256)`);
    }
    // The digest the script reports in its events. The key joined the shared
    // format after the others, so a file without it is still read.
    if (Object.hasOwn(script, 'eventHash') && (typeof script.eventHash !== 'string' || !SHA256_HEX.test(script.eventHash))) {
      problems.push(`${where}.eventHash must be 64 lowercase hex characters (SHA-256)`);
    }
    if (!RUN_AT.includes(script.runAt)) problems.push(`${where}.runAt must be one of ${RUN_AT.join(', ')}`);
  });
  return problems;
}

// The digest a user-script bundle carries of itself, or null when it carries
// none. A file cannot hold the SHA-256 of its own bytes, so the core build
// hashes each bundle while 64 zeros stand where the digest will go and then
// writes the digest over them. A candidate is that digest when it appears in
// the file exactly once and putting the zeros back reproduces it. Like the
// rest of this file, this is derived here and not imported from the build.
export function digestCarried(bytes) {
  const text = bytes.toString('utf8');
  const candidates = new Set(text.match(/(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/g) ?? []);
  const own = [...candidates].filter((candidate) => {
    const parts = text.split(candidate);
    return parts.length === 2 && sha256Hex(Buffer.from(parts.join('0'.repeat(64)), 'utf8')) === candidate;
  });
  return own.length === 1 ? own[0] : null;
}

// Reads the one statement the build writes into bootstrap.generated.js. The
// value is parsed as JSON, never run, so anything that is not plain data
// fails here.
export function parsePackagedBootstrap(text) {
  if (!text.startsWith(PACKAGED_PREFIX) || !text.endsWith(PACKAGED_SUFFIX)) {
    return { ok: false, reason: 'is not the single assignment statement the build writes' };
  }
  try {
    return { ok: true, value: JSON.parse(text.slice(PACKAGED_PREFIX.length, text.length - PACKAGED_SUFFIX.length)) };
  } catch (error) {
    return { ok: false, reason: `holds something other than plain JSON data (${error.message})` };
  }
}

// `files` maps each relative POSIX path in the payload to its bytes.
export function checkHashes({ manifest, files, bootstrap }) {
  const findings = [];
  const add = (code, message) => findings.push(finding('hashes', code, message));

  const problems = bootstrapShapeProblems(bootstrap);
  if (problems.length > 0) {
    for (const problem of problems) add('E_BOOTSTRAP_SHAPE', problem);
    return findings;
  }
  const { coreHash, rulesHash } = bootstrap.build;

  const assembledRulesHash = sha256Hex(canonicalJson(bootstrap.bundle));
  if (assembledRulesHash !== rulesHash) {
    add(
      'E_BOOTSTRAP_RULES_HASH',
      `bootstrap.build.rulesHash is ${rulesHash} but the canonical JSON of bootstrap.bundle hashes to ${assembledRulesHash}. ` +
        `Run: ${ASSEMBLE_COMMAND}`,
    );
  }

  // The core, byte for byte.
  const fixer = files.get(FIXER_FILE);
  if (fixer === undefined) {
    add('E_CORE_MISSING', `${FIXER_FILE} is missing from the payload`);
  } else if (sha256Hex(fixer) !== coreHash) {
    add('E_CORE_HASH', `${FIXER_FILE} hashes to ${sha256Hex(fixer)} but the bootstrap file pins coreHash ${coreHash}`);
  }

  // Every user script in the payload, byte for byte.
  const pinned = new Map(bootstrap.userscripts.map((script) => [`userscripts/${script.id}.iife.js`, script]));
  for (const [file, bytes] of files) {
    if (!file.startsWith('userscripts/')) continue;
    const script = pinned.get(file);
    if (script === undefined) {
      add('E_USERSCRIPT_UNKNOWN', `${file} is in the payload but the bootstrap file lists no such user script`);
    } else if (sha256Hex(bytes) !== script.hash) {
      add('E_USERSCRIPT_HASH', `${file} hashes to ${sha256Hex(bytes)} but the bootstrap file pins ${script.hash}`);
    } else if (Object.hasOwn(script, 'eventHash')) {
      // The value an event from this script carries, tied to these bytes: the
      // digest the file holds of itself. A file that holds none reports none,
      // and its SHA-256 is no event's hash.
      const carried = digestCarried(bytes);
      if (carried === null || script.eventHash !== carried) {
        add(
          'E_USERSCRIPT_EVENT_HASH',
          `the bootstrap file pins eventHash ${script.eventHash} for ${file}, but ` +
            (carried === null
              ? `the file carries no digest of its own, so it reports none`
              : `the file carries the digest ${carried}`) +
            `: an event from this script would not match the bootstrap file. Run: ${ASSEMBLE_COMMAND}`,
        );
      }
    }
  }

  // A content script may load the bootstrap and the core, or one pinned user
  // script. Anything else would run in a page with no hash behind it.
  const entries = contentScriptEntries(manifest);
  if (entries.length === 0) add('E_CONTENT_SCRIPTS', 'manifest.content_scripts must be a non-empty array');
  let coreEntries = 0;
  const loaded = new Set();
  entries.forEach((entry, index) => {
    const where = `manifest.content_scripts[${index}]`;
    if (!isRecord(entry) || !Array.isArray(entry.js)) {
      add('E_CONTENT_SCRIPTS', `${where}.js must be an array of file names`);
      return;
    }
    if (Object.hasOwn(entry, 'css')) {
      add('E_SCRIPT_UNPINNED', `${where}.css is present; a content script may load only hash-pinned script files`);
    }
    if (loadsCore(entry)) {
      coreEntries += 1;
      if (!sameJson(entry.js, FIXER_ENTRY_JS)) {
        add(
          'E_FIXER_ENTRY',
          `${where}.js is ${quote(entry.js)}; it must be exactly ${quote(FIXER_ENTRY_JS)}, the bootstrap first so the core can read it`,
        );
      }
      if (entry.run_at !== 'document_start') add('E_FIXER_ENTRY', `${where}.run_at must be "document_start"`);
      return;
    }
    const script = entry.js.length === 1 ? pinned.get(entry.js[0]) : undefined;
    if (script === undefined) {
      add(
        'E_SCRIPT_UNPINNED',
        `${where}.js is ${quote(entry.js)}; a content script may load only the bootstrap and the core, or one user script the bootstrap file pins`,
      );
      return;
    }
    const file = entry.js[0];
    if (loaded.has(file)) add('E_CONTENT_SCRIPTS', `${file} is loaded by more than one content script`);
    loaded.add(file);
    if (!files.has(file)) add('E_USERSCRIPT_MISSING', `${where} loads ${file}, which is missing from the payload`);
    if (entry.run_at !== script.runAt) {
      add('E_USERSCRIPT_RUN_AT', `${where}.run_at is ${quote(entry.run_at)} but the bootstrap file says ${quote(script.runAt)}`);
    }
  });
  if (entries.length > 0 && coreEntries !== 1) {
    add('E_FIXER_ENTRY', `exactly one content script must load the core; found ${coreEntries}`);
  }

  // The rule data the extension actually runs.
  const packagedBytes = files.get(PACKAGED_BOOTSTRAP_FILE);
  if (packagedBytes === undefined) {
    add('E_PACKAGED_BOOTSTRAP', `${PACKAGED_BOOTSTRAP_FILE} is missing from the payload`);
    return findings;
  }
  const packaged = parsePackagedBootstrap(packagedBytes.toString('utf8'));
  if (!packaged.ok) {
    add('E_PACKAGED_BOOTSTRAP', `${PACKAGED_BOOTSTRAP_FILE} ${packaged.reason}`);
    return findings;
  }
  const value = packaged.value;
  const unrepresentable = findUnrepresentable(value, PACKAGED_BOOTSTRAP_FILE);
  if (unrepresentable !== null) {
    add('E_PACKAGED_BOOTSTRAP', `${unrepresentable} ${UNREPRESENTABLE}`);
    return findings;
  }
  if (!isRecord(value) || !sameJson(Object.keys(value).sort(), PACKAGED_KEYS)) {
    add('E_PACKAGED_BOOTSTRAP', `${PACKAGED_BOOTSTRAP_FILE} must hold exactly the keys ${PACKAGED_KEYS.join(', ')}`);
    return findings;
  }
  if (value.adapter !== 'webextension') {
    add('E_PACKAGED_BOOTSTRAP', `${PACKAGED_BOOTSTRAP_FILE} names adapter ${quote(value.adapter)}, not "webextension"`);
  }
  if (!sameJson(value.build, bootstrap.build)) {
    add(
      'E_PACKAGED_BUILD',
      `${PACKAGED_BOOTSTRAP_FILE} carries build ${quote(value.build)} but the bootstrap file says ${quote(bootstrap.build)}: ` +
        `the folder is stale. Run: ${BUILD_COMMAND}`,
    );
  }
  const packagedRulesHash = sha256Hex(canonicalJson(value.bundle));
  if (packagedRulesHash !== rulesHash) {
    add(
      'E_RULES_HASH',
      `the rule data in ${PACKAGED_BOOTSTRAP_FILE} hashes to ${packagedRulesHash} but the bootstrap file pins rulesHash ${rulesHash}`,
    );
  }
  if (!sameJson(value.allowlist, bootstrap.allowlist)) {
    add(
      'E_PACKAGED_ALLOWLIST',
      `${PACKAGED_BOOTSTRAP_FILE} carries allowlist ${quote(value.allowlist)} but the bootstrap file says ${quote(bootstrap.allowlist)}`,
    );
  }
  return findings;
}

// The bootstrap file is current with the rule packs it was assembled from.
// `packs` is every *.rules.json file of the rules directory, as
// [{ name, data }]. The shared format fixes the order: files in name order,
// rules in file order.
//
// This compares rule data only. Whether a rule is valid is the core loader's
// judgement, which scripts/assemble.mjs asks for; a pack assemble refuses
// never reaches the bootstrap file, so it shows up here as a difference.
export function checkRuleSources({ bootstrap, packs, where = 'rules/' }) {
  const findings = [];
  const add = (code, message) => findings.push(finding('hashes', code, message));
  // A bootstrap file without a rules hash is reported by checkHashes.
  const pinned = isRecord(bootstrap) && isRecord(bootstrap.build) ? bootstrap.build.rulesHash : undefined;
  if (typeof pinned !== 'string') return findings;

  if (packs.length === 0) {
    add('E_RULES_SOURCE', `${where} holds no *${RULES_SUFFIX} file, so the bootstrap file cannot be compared with its rule packs`);
    return findings;
  }
  const ordered = [...packs].sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
  const rules = [];
  for (const { name, data } of ordered) {
    if (!isRecord(data) || !Array.isArray(data.rules)) {
      add('E_RULES_SOURCE', `${name} must be an object with a rules array. Run: ${ASSEMBLE_COMMAND}`);
      continue;
    }
    const unrepresentable = findUnrepresentable(data, name);
    if (unrepresentable !== null) {
      add('E_RULES_SOURCE', `${unrepresentable} ${UNREPRESENTABLE}`);
      continue;
    }
    rules.push(...data.rules);
  }
  if (findings.length > 0) return findings;

  const sourceHash = sha256Hex(canonicalJson({ version: 1, rules }));
  if (sourceHash !== pinned) {
    add(
      'E_RULES_STALE',
      `the rule packs in ${where} (${ordered.map((pack) => pack.name).join(', ')}) hash to ${sourceHash} but the bootstrap file pins ` +
        `rulesHash ${pinned}: the bootstrap file was not assembled from these packs, or assemble refused them. Run: ${ASSEMBLE_COMMAND}`,
    );
  }
  return findings;
}

// --- check 4: files --------------------------------------------------------------

function safeRelative(file) {
  return (
    typeof file === 'string' &&
    file !== '' &&
    !file.startsWith('/') &&
    !file.split(/[\\/]/).some((part) => part === '' || part === '.' || part === '..')
  );
}

// Reads the build's own record out of the payload. Returns { info } or
// { problems }.
function readBuildInfo(files) {
  const bytes = files.get(BUILD_INFO_FILE);
  if (bytes === undefined) return { missing: true };
  let info;
  try {
    info = JSON.parse(bytes.toString('utf8'));
  } catch (error) {
    return { problems: [`${BUILD_INFO_FILE} is not valid JSON: ${error.message}`] };
  }
  if (!isRecord(info)) return { problems: [`${BUILD_INFO_FILE} must hold an object`] };
  const unrepresentable = findUnrepresentable(info, BUILD_INFO_FILE);
  if (unrepresentable !== null) return { problems: [`${unrepresentable} ${UNREPRESENTABLE}`] };
  if (!Array.isArray(info.files)) return { problems: [`${BUILD_INFO_FILE} must hold a files array`] };
  const problems = [];
  const seen = new Set();
  info.files.forEach((entry, index) => {
    const where = `${BUILD_INFO_FILE} files[${index}]`;
    if (!isRecord(entry)) {
      problems.push(`${where} must be an object`);
      return;
    }
    if (!safeRelative(entry.path) || entry.path === BUILD_INFO_FILE) {
      problems.push(`${where}.path must be a relative path inside the folder, and not ${BUILD_INFO_FILE} itself`);
    } else if (seen.has(entry.path)) {
      problems.push(`${where}.path repeats ${quote(entry.path)}`);
    } else {
      seen.add(entry.path);
    }
    if (typeof entry.sha256 !== 'string' || !SHA256_HEX.test(entry.sha256)) {
      problems.push(`${where}.sha256 must be 64 lowercase hex characters (SHA-256)`);
    }
    if (!Number.isSafeInteger(entry.bytes) || entry.bytes < 0) problems.push(`${where}.bytes must be a whole number of bytes`);
  });
  return problems.length > 0 ? { problems } : { info };
}

// The folder is the build's output and nothing else. `files` maps each
// relative POSIX path in the payload to its bytes; `others` names anything in
// the folder that is neither a regular file nor a directory.
export function checkFiles({ files, bootstrap, others = [] }) {
  const findings = [];
  const add = (code, message) => findings.push(finding('files', code, message));

  for (const other of others) {
    add('E_FILE_KIND', `${other} is a symbolic link or a special file; the build writes regular files only`);
  }

  const record = readBuildInfo(files);
  if (record.missing) {
    add(
      'E_BUILD_INFO_MISSING',
      `${BUILD_INFO_FILE} is missing, so nothing says which files the build wrote. Run: ${BUILD_COMMAND}`,
    );
    return findings;
  }
  if (record.problems !== undefined) {
    for (const problem of record.problems) add('E_BUILD_INFO_SHAPE', problem);
    return findings;
  }
  const info = record.info;

  if (info.generator !== BUILD_GENERATOR || info.target !== BUILD_TARGET || info.adapter !== 'webextension') {
    add(
      'E_BUILD_INFO_TARGET',
      `${BUILD_INFO_FILE} says generator ${quote(info.generator)}, target ${quote(info.target)}, adapter ${quote(info.adapter)}; ` +
        `the Safari folder is written by ${quote(BUILD_GENERATOR)} for target ${quote(BUILD_TARGET)}, adapter "webextension"`,
    );
  }

  // Every listed file, byte for byte, and no file that is not listed.
  const listed = new Map(info.files.map((entry) => [entry.path, entry]));
  for (const [file, entry] of listed) {
    const bytes = files.get(file);
    if (bytes === undefined) {
      add('E_FILE_MISSING', `${file} is listed in ${BUILD_INFO_FILE} but is missing from the payload`);
    } else if (bytes.length !== entry.bytes || sha256Hex(bytes) !== entry.sha256) {
      add(
        'E_FILE_HASH',
        `${file} is ${bytes.length} bytes and hashes to ${sha256Hex(bytes)}, but the build recorded ${entry.bytes} bytes and ` +
          `${entry.sha256}: the file changed after the build. Run: ${BUILD_COMMAND}`,
      );
    }
  }
  for (const file of files.keys()) {
    if (file === BUILD_INFO_FILE || listed.has(file)) continue;
    add(
      'E_FILE_UNLISTED',
      `${file} is in the payload but ${BUILD_INFO_FILE} does not list it: the build did not write it. ` +
        'Delete it by hand; the build never removes a file it did not write',
    );
  }

  // The one hash that stands for the whole extension.
  const adapterHash = sha256Hex(canonicalJson(info.files));
  if (info.adapterHash !== adapterHash) {
    add(
      'E_ADAPTER_HASH',
      `${BUILD_INFO_FILE} says adapterHash ${quote(info.adapterHash)} but its own file list hashes to ${adapterHash}`,
    );
  }

  // The hashes a person compares with the journal are read from this record,
  // so they must be the ones this folder was checked against.
  const recorded = isRecord(info.bootstrap) ? info.bootstrap : {};
  const build = isRecord(bootstrap) && isRecord(bootstrap.build) ? bootstrap.build : {};
  for (const key of ['coreHash', 'rulesHash']) {
    if (recorded[key] !== build[key]) {
      add(
        'E_BUILD_INFO_BOOTSTRAP',
        `${BUILD_INFO_FILE} records ${key} ${quote(recorded[key])} but the bootstrap file says ${quote(build[key])}: ` +
          `the folder is stale. Run: ${BUILD_COMMAND}`,
      );
    }
  }
  // The record's list of user scripts must agree with its own file list. A
  // file changed after the build is already reported above, once.
  const listedScripts = new Map();
  for (const [file, entry] of listed) {
    const match = USERSCRIPT_FILE.exec(file);
    if (match !== null) listedScripts.set(match[1], entry.sha256);
  }
  const listedIds = [...listedScripts.keys()];
  // A list keeps the bootstrap file's order and the file list is in path
  // order, so the two are compared as sets.
  const compareScripts = (name, list) => {
    const entries = Array.isArray(list) ? list : [];
    const ids = entries.map((script) => (isRecord(script) ? script.id : null));
    if (!Array.isArray(list) || !sameJson([...ids].sort(), [...listedIds].sort())) {
      add('E_BUILD_INFO_BOOTSTRAP', `${BUILD_INFO_FILE} ${name} records the user scripts ${quote(ids)} but lists the files of ${quote(listedIds)}`);
      return;
    }
    for (const script of entries) {
      if (script.hash !== listedScripts.get(script.id)) {
        add(
          'E_BUILD_INFO_BOOTSTRAP',
          `${BUILD_INFO_FILE} ${name} records user script ${quote(script.id)} as ${quote(script.hash)} but lists its file as ${listedScripts.get(script.id)}`,
        );
      }
    }
  };
  compareScripts('bootstrap.userscripts', recorded.userscripts);
  // The build also lists the packaged user scripts at the top level, each
  // with the hash it reports in its events. Where that list is present it
  // names the same files.
  if (Object.hasOwn(info, 'userscripts')) compareScripts('userscripts', info.userscripts);
  // And where the bootstrap file pins that event hash, the record a person
  // reads it from must show the same value.
  const pinnedEvents = new Map(
    (isRecord(bootstrap) && Array.isArray(bootstrap.userscripts) ? bootstrap.userscripts : [])
      .filter((script) => isRecord(script) && Object.hasOwn(script, 'eventHash'))
      .map((script) => [script.id, script.eventHash]),
  );
  for (const script of Array.isArray(info.userscripts) ? info.userscripts.filter(isRecord) : []) {
    if (pinnedEvents.has(script.id) && script.eventHash !== pinnedEvents.get(script.id)) {
      add(
        'E_BUILD_INFO_BOOTSTRAP',
        `${BUILD_INFO_FILE} userscripts records the event hash of ${quote(script.id)} as ${quote(script.eventHash)} but the bootstrap file ` +
          `pins eventHash ${quote(pinnedEvents.get(script.id))}: the folder is stale. Run: ${BUILD_COMMAND}`,
      );
    }
  }

  // The build records how the folder was asked for. A record written before
  // it did carries no options, and then only the summary's note can say that
  // a listed user script was left out.
  const noUserscripts = isRecord(info.options) ? info.options.noUserscripts : undefined;
  if (noUserscripts === true && listedIds.length > 0) {
    add(
      'E_BUILD_INFO_BOOTSTRAP',
      `${BUILD_INFO_FILE} says the folder was built with --no-userscripts but lists the user-script files of ${quote(listedIds)}`,
    );
  }
  if (noUserscripts === false) {
    // Built with user scripts on, the folder holds every user script the
    // bootstrap file listed then. One it lists now and the folder lacks means
    // the bootstrap file was assembled again afterwards, for example after
    // an assemble --no-userscripts. Neither hash in the journal shows that.
    const pinned = isRecord(bootstrap) && Array.isArray(bootstrap.userscripts) ? bootstrap.userscripts.filter(isRecord) : [];
    const left = pinned.map((script) => script.id).filter((id) => !listedScripts.has(id));
    if (left.length > 0) {
      add(
        'E_USERSCRIPTS_STALE',
        `the folder was built with user scripts on, and it does not hold ${left.join(', ')}, which the bootstrap file lists now: ` +
          `the bootstrap file was assembled again after the build. Run: ${BUILD_COMMAND}`,
      );
    }
  }
  return findings;
}

// --- check 5: keys Safari 27 rejects or ignores ----------------------------------

// A dotted version as numbers, or null when the text is not one.
function parseVersion(text) {
  if (typeof text !== 'string' || !/^[0-9]+(?:\.[0-9]+){0,3}$/.test(text)) return null;
  return text.split('.').map(Number);
}

function compareVersions(left, right) {
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

// Splits a host-naming token into its scheme and port. The host itself is the
// hosts check's business.
function patternParts(token) {
  const match = /^(\*|[A-Za-z][A-Za-z0-9+.-]*):\/\/([^/]*)/.exec(token);
  if (match === null) return null;
  const authority = match[2].slice(match[2].lastIndexOf('@') + 1);
  // An IPv6 literal carries colons inside its brackets.
  const afterHost = authority.startsWith('[') ? authority.slice(authority.indexOf(']') + 1) : authority;
  const colon = afterHost.lastIndexOf(':');
  return { scheme: match[1].toLowerCase(), port: colon === -1 ? null : afterHost.slice(colon + 1) };
}

// The host-naming tokens that sit where a manifest holds match patterns.
function collectMatchPatterns(manifest) {
  return collectUrlTokens(manifest).filter(({ where }) => MATCH_PATTERN_PATH.test(where));
}

function namesServiceWorker(preferred) {
  return preferred === 'service_worker' || (Array.isArray(preferred) && preferred.includes('service_worker'));
}

// Each rule states one fact from the D-005 result, section 3, and returns a
// message per place the manifest breaks it. Safari ignores most keys it does
// not support, so an ignored key is refused too: it would make the manifest
// say one thing and Safari do another.
//
// These are the known cases, not every key Safari ignores. A key outside the
// build's closed set is refused by the manifest check whatever Safari does
// with it.
export const SAFARI_RULES = Object.freeze([
  {
    id: 'manifest-version',
    source: 'D-005 section 3: host_permissions is "Supported since 15.4 in Manifest V3"',
    test(manifest) {
      return manifest.manifest_version === 3
        ? []
        : [`manifest_version is ${quote(manifest.manifest_version)}; Safari reads host_permissions in Manifest V3 only`];
    },
  },
  {
    id: 'update-url',
    source: 'D-005 section 3: update_url is "Not supported"',
    test(manifest) {
      return Object.hasOwn(manifest, 'update_url') ? ['update_url is present; Safari does not support it'] : [];
    },
  },
  {
    id: 'content-script-globs',
    source: 'D-005 section 3: content_scripts[].include_globs and exclude_globs are unsupported',
    test(manifest) {
      const messages = [];
      contentScriptEntries(manifest).forEach((entry, index) => {
        for (const key of ['include_globs', 'exclude_globs']) {
          if (isRecord(entry) && Object.hasOwn(entry, key)) {
            messages.push(`content_scripts[${index}].${key} is present; Safari does not support it`);
          }
        }
      });
      return messages;
    },
  },
  {
    id: 'pattern-port',
    source: 'D-005 section 3: "No port is allowed in patterns." returns InvalidHost',
    test(manifest) {
      return collectMatchPatterns(manifest)
        .filter(({ token }) => patternParts(token)?.port != null)
        .map(({ where, token }) => `${where} holds ${quote(token)}; Safari refuses a port in a match pattern`);
    },
  },
  {
    id: 'pattern-scheme',
    source:
      'D-005 section 3: host_permissions takes "Schemes http and https only"; "Safari ignores file URL schemes in manifest permissions."',
    test(manifest) {
      const messages = [];
      for (const { where, token } of collectMatchPatterns(manifest)) {
        const scheme = patternParts(token)?.scheme;
        // A "*" scheme and <all_urls> are wildcards; the hosts check refuses them.
        if (scheme === undefined || scheme === '*' || scheme === 'http' || scheme === 'https') continue;
        messages.push(
          scheme === 'file'
            ? `${where} holds ${quote(token)}; Safari ignores the file scheme in manifest permissions`
            : `${where} holds ${quote(token)}; Safari takes the schemes http and https only`,
        );
      }
      return messages;
    },
  },
  {
    id: 'background-persistent',
    source: 'D-005 section 3: a Manifest V3 background "must be nonpersistent or a service worker"',
    test(manifest) {
      return isRecord(manifest.background) && manifest.background.persistent === true
        ? ['background.persistent is true; Safari requires a nonpersistent background or a service worker in Manifest V3']
        : [];
    },
  },
  {
    id: 'background-ambiguous',
    source:
      'D-005 section 3: "when both are specified, Safari uses background.scripts (or background.page) unless preferred_environment is set to service_worker"',
    test(manifest) {
      const background = manifest.background;
      if (!isRecord(background) || !Object.hasOwn(background, 'service_worker')) return [];
      const other = ['scripts', 'page'].filter((key) => Object.hasOwn(background, key));
      if (other.length === 0 || namesServiceWorker(background.preferred_environment)) return [];
      return [
        `background holds service_worker and ${other.join(' and ')}; Safari would ignore the service worker and run background.${other[0]}`,
      ];
    },
  },
  {
    id: 'browser-specific-settings',
    source:
      'D-005 section 3: browser_specific_settings.safari supports strict_min_version and strict_max_version; gecko is not supported',
    test(manifest) {
      if (!Object.hasOwn(manifest, 'browser_specific_settings')) return [];
      const settings = manifest.browser_specific_settings;
      if (!isRecord(settings)) return ['browser_specific_settings must be an object'];
      const messages = [];
      for (const key of Object.keys(settings)) {
        if (key !== 'safari') messages.push(`browser_specific_settings.${key} is present; Safari reads only browser_specific_settings.safari`);
      }
      if (Object.hasOwn(settings, 'safari')) {
        if (!isRecord(settings.safari)) return [...messages, 'browser_specific_settings.safari must be an object'];
        for (const key of Object.keys(settings.safari)) {
          if (key !== 'strict_min_version' && key !== 'strict_max_version') {
            messages.push(
              `browser_specific_settings.safari.${key} is present; Safari supports strict_min_version and strict_max_version only`,
            );
          }
        }
      }
      return messages;
    },
  },
  {
    id: 'safari-version-range',
    source: `D-005: the installed Safari is ${SAFARI_TARGET_VERSION}, and section 3 says Safari honours strict_min_version and strict_max_version`,
    test(manifest) {
      const safari = isRecord(manifest.browser_specific_settings) ? manifest.browser_specific_settings.safari : undefined;
      if (!isRecord(safari)) return [];
      const target = parseVersion(SAFARI_TARGET_VERSION);
      const messages = [];
      for (const [key, excludes] of [
        ['strict_min_version', (version) => compareVersions(version, target) > 0],
        ['strict_max_version', (version) => compareVersions(version, target) < 0],
      ]) {
        if (!Object.hasOwn(safari, key)) continue;
        const version = parseVersion(safari[key]);
        if (version === null) {
          messages.push(`browser_specific_settings.safari.${key} is ${quote(safari[key])}, which is not a dotted version number`);
        } else if (excludes(version)) {
          messages.push(
            `browser_specific_settings.safari.${key} is ${quote(safari[key])}, which excludes the installed Safari ${SAFARI_TARGET_VERSION}`,
          );
        }
      }
      return messages;
    },
  },
]);

export function checkSafariKeys(manifest) {
  const findings = [];
  for (const rule of SAFARI_RULES) {
    for (const message of rule.test(manifest)) {
      findings.push(finding('safari-keys', `E_SAFARI_${rule.id.toUpperCase().replaceAll('-', '_')}`, `${message} (${rule.source})`));
    }
  }
  return findings;
}

// --- which folder the caller meant to build ------------------------------------------

// `expected` is "packaged", "none", or undefined. `userscripts` is every user
// script the bootstrap file lists, as [{ id, packaged }].
export function checkUserscriptExpectation({ expected, userscripts, files }) {
  const findings = [];
  const add = (code, message) => findings.push(finding('hashes', code, message));
  if (expected === 'packaged') {
    const left = userscripts.filter((script) => !script.packaged).map((script) => script.id);
    if (left.length > 0) {
      add(
        'E_USERSCRIPTS_NOT_PACKAGED',
        `the folder was to package every user script, but it does not hold ${left.join(', ')}, which the bootstrap file lists. Run: ${BUILD_COMMAND}`,
      );
    }
  } else if (expected === 'none') {
    const present = [...files.keys()].filter((file) => file.startsWith('userscripts/')).sort();
    if (present.length > 0) {
      add(
        'E_USERSCRIPTS_PACKAGED',
        `the folder was to package no user script, but it holds ${present.join(', ')}. Run: ${BUILD_COMMAND} --no-userscripts`,
      );
    }
  }
  return findings;
}

// --- reading the inputs and running the checks ---------------------------------------

// Every regular file under the folder, and the name of anything that is
// neither a regular file nor a directory. A symbolic link is never followed.
async function readPayload(distDir) {
  const files = new Map();
  const others = [];
  let entries;
  try {
    entries = await readdir(distDir, { recursive: true, withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw error;
  }
  for (const entry of entries) {
    const absolute = path.join(entry.parentPath, entry.name);
    const relative = path.relative(distDir, absolute).split(path.sep).join('/');
    if (entry.isFile()) files.set(relative, await readFile(absolute));
    else if (!entry.isDirectory()) others.push(relative);
  }
  return { files, others: others.sort() };
}

async function readJsonInput(file, what, remedy, add) {
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
    add('E_INPUT_MISSING', `${what} is missing: ${file}. Run: ${remedy}`);
    return undefined;
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    add('E_INPUT_JSON', `${what} is not valid JSON (${file}): ${error.message}`);
    return undefined;
  }
}

// Every *.rules.json file of the rules directory, in name order by code
// unit, which is the order scripts/assemble.mjs reads them in.
async function readRulePacks(dir, add) {
  let names;
  try {
    names = await readdir(dir);
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
    add('E_INPUT_MISSING', `the rule packs are missing: ${dir}. Run: restore rules/`);
    return undefined;
  }
  const packs = [];
  for (const name of names.filter((entry) => entry.endsWith(RULES_SUFFIX)).sort()) {
    const data = await readJsonInput(path.join(dir, name), `the rule pack ${name}`, ASSEMBLE_COMMAND, add);
    if (data !== undefined) packs.push({ name, data });
  }
  return packs;
}

// Runs every check. Returns { ok, findings, facts }; facts describe what was
// checked, for the summary a passing run prints.
export async function checkSafariPayload(options = {}) {
  const dist = path.resolve(options.dist ?? DEFAULTS.dist);
  const bootstrapFile = path.resolve(options.bootstrap ?? DEFAULTS.bootstrap);
  const allowlistFile = path.resolve(options.allowlist ?? DEFAULTS.allowlist);
  const rulesDir = path.resolve(options.rules ?? DEFAULTS.rules);
  const expected = options.userscripts;
  if (expected !== undefined && !USERSCRIPT_EXPECTATIONS.includes(expected)) {
    throw new RangeError(`userscripts must be one of ${USERSCRIPT_EXPECTATIONS.join(', ')}`);
  }
  const findings = [];
  const add = (code, message) => findings.push(finding('inputs', code, message));

  const payload = await readPayload(dist);
  const files = payload?.files;
  let manifest;
  let manifestText;
  if (files === undefined || !files.has(MANIFEST_FILE)) {
    add('E_NOT_BUILT', `${dist} holds no ${MANIFEST_FILE}: the Safari extension has not been built. Run: ${BUILD_COMMAND}`);
  } else {
    manifestText = files.get(MANIFEST_FILE).toString('utf8');
    try {
      manifest = JSON.parse(manifestText);
    } catch (error) {
      add('E_INPUT_JSON', `${MANIFEST_FILE} is not valid JSON: ${error.message}`);
    }
    if (manifest !== undefined && !isRecord(manifest)) {
      add('E_INPUT_JSON', `${MANIFEST_FILE} must hold an object`);
      manifest = undefined;
    }
  }
  const bootstrap = await readJsonInput(bootstrapFile, 'the bootstrap file', ASSEMBLE_COMMAND, add);
  const allowlist = await readJsonInput(allowlistFile, 'the origin allowlist', 'restore rules/allowlist.json', add);
  const packs = await readRulePacks(rulesDir, add);
  if (findings.length > 0) return { ok: false, findings, facts: { dist } };

  const scripts = isRecord(bootstrap) && Array.isArray(bootstrap.userscripts) ? bootstrap.userscripts.filter(isRecord) : [];
  const userscripts = scripts.map((script) => ({
    id: script.id,
    hash: script.hash,
    packaged: files.has(`userscripts/${script.id}.iife.js`),
  }));
  findings.push(
    ...checkHosts({ manifest, allowlist, bootstrap }),
    ...checkManifest({ manifest, text: manifestText }),
    ...checkHashes({ manifest, files, bootstrap }),
    ...checkRuleSources({ bootstrap, packs, where: displayPath(rulesDir) }),
    ...checkUserscriptExpectation({ expected, userscripts, files }),
    ...checkFiles({ files, bootstrap, others: payload.others }),
    ...checkSafariKeys(manifest),
  );
  const derived = derivePatterns(allowlist);
  const record = readBuildInfo(files);
  const facts = {
    dist,
    patterns: derived.patterns,
    origins: derived.origins,
    coreHash: bootstrap?.build?.coreHash,
    rulesHash: bootstrap?.build?.rulesHash,
    ruleCount: Array.isArray(bootstrap?.bundle?.rules) ? bootstrap.bundle.rules.length : 0,
    rulePacks: packs.map((pack) => pack.name),
    userscripts,
    fileCount: record.info?.files.length ?? 0,
    adapterHash: record.info?.adapterHash,
    safariRules: SAFARI_RULES.length,
  };
  return { ok: findings.length === 0, findings, facts };
}

// --- command line ------------------------------------------------------------------

const USAGE =
  'usage: node browser-adapters/safari/check.mjs [--dist <dir>] [--bootstrap <file>] [--allowlist <file>] [--rules <dir>] ' +
  `[--userscripts ${USERSCRIPT_EXPECTATIONS.join('|')}]`;

function displayPath(file) {
  const relative = path.relative(process.cwd(), file);
  return relative === '' || relative.startsWith('..') || path.isAbsolute(relative) ? file : relative;
}

// One line that says which of the three folders this is.
function userscriptsLine(scripts) {
  const packaged = scripts.filter((script) => script.packaged);
  if (packaged.length > 0) return packaged.map((script) => `${script.id} ${script.hash}`).join(' ');
  return scripts.length > 0 ? '(none packaged)' : '(none packaged: the bootstrap file lists no user script)';
}

export function renderReport(result) {
  const where = displayPath(result.facts.dist);
  if (!result.ok) {
    return [
      ...result.findings.map((entry) => `check-safari: FAIL [${entry.check}] ${entry.code}: ${entry.message}`),
      `check-safari: ${result.findings.length} finding(s) in ${where}. Do not load this folder in Safari.`,
      '',
    ].join('\n');
  }
  const facts = result.facts;
  const left = facts.userscripts.filter((script) => !script.packaged);
  return [
    `check-safari: OK: ${where}`,
    `  hosts        ${facts.patterns.join(' ')}`,
    `  origins      ${facts.origins.join(' ')}`,
    `  core         ${FIXER_FILE} ${facts.coreHash}`,
    `  rules        ${facts.ruleCount}, rulesHash ${facts.rulesHash}`,
    `  rule packs   ${facts.rulePacks.join(' ')}: the bootstrap file is current with them`,
    `  userscripts  ${userscriptsLine(facts.userscripts)}`,
    ...(left.length > 0
      ? [`  note         not packaged, although the bootstrap file lists them: ${left.map((script) => script.id).join(' ')}`]
      : []),
    `  files        ${facts.fileCount} listed in ${BUILD_INFO_FILE}, each present and unchanged, and nothing else; adapterHash ${facts.adapterHash}`,
    `  manifest     only the keys the build emits; permissions ${quote(PERMISSIONS)}; policy sources 'self' and 'none' only`,
    `  safari keys  none of the ${facts.safariRules} known cases that Safari ${SAFARI_TARGET_VERSION} rejects or ignores (D-005 result, section 3)`,
    '',
  ].join('\n');
}

async function main(argv) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      options: {
        dist: { type: 'string' },
        bootstrap: { type: 'string' },
        allowlist: { type: 'string' },
        rules: { type: 'string' },
        userscripts: { type: 'string' },
        help: { type: 'boolean', short: 'h', default: false },
      },
    }));
  } catch (error) {
    process.stderr.write(`${error.message}\n${USAGE}\n`);
    return 64;
  }
  if (values.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  if (values.userscripts !== undefined && !USERSCRIPT_EXPECTATIONS.includes(values.userscripts)) {
    process.stderr.write(`--userscripts must be ${USERSCRIPT_EXPECTATIONS.join(' or ')}\n${USAGE}\n`);
    return 64;
  }
  const result = await checkSafariPayload(values);
  (result.ok ? process.stdout : process.stderr).write(renderReport(result));
  return result.ok ? 0 : 1;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
