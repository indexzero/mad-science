import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { AssembleError, assembleBootstrap, carriesOwnDigest, parseExactOrigin } from '../lib/assemble-bootstrap.mjs';
import { canonicalJson } from '../lib/canonical-json.mjs';
import { coreValidators } from '../lib/core-validators.mjs';
import { sha256Hex } from '../lib/hash.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(here, '../assemble.mjs');
const FIXTURE = path.join(here, 'fixtures/assemble/ok');
// Laid over FIXTURE: one site script, its built file, and the build.json the
// core build writes when that script exists.
const SITE_OVERLAY = path.join(here, 'fixtures/assemble/site-script');
const SITE_FILE = '127.0.0.1%3a41731%2fodds-cell.html.js';
const SITE_ID = 'site-127.0.0.1-3a41731-2fodds-cell.html';
const GOLDEN = path.join(here, 'fixtures/assemble/expected.bootstrap.json');
const OUTPUT = 'core/dist/bootstrap.json';

// The rules hash of the fixture bundle, computed once with an independent
// implementation (Python json.dumps with sort_keys and compact separators,
// hashed as UTF-8). It pins the canonical form, not just self-consistency.
const FIXTURE_RULES_HASH = 'a782fce8aed6e1cab7e55001d32c274e8f8267886a2ed48b6ee6259fd7d632ba';

const trees = [];

/** A private, writable copy of the fixture tree. */
function makeTree() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'a11y-assemble-'));
  cpSync(FIXTURE, root, { recursive: true });
  trees.push(root);
  return root;
}

/** The fixture tree with the site script built into it. */
function makeSiteTree() {
  const root = makeTree();
  cpSync(SITE_OVERLAY, root, { recursive: true, force: true });
  return root;
}

test.after(() => {
  for (const root of trees) rmSync(root, { recursive: true, force: true });
});

function run(root, ...extra) {
  return spawnSync(process.execPath, [CLI, '--root', root, ...extra], { encoding: 'utf8' });
}

function readJson(root, relative) {
  return JSON.parse(readFileSync(path.join(root, relative), 'utf8'));
}

function writeJson(root, relative, value) {
  writeFileSync(path.join(root, relative), `${JSON.stringify(value, null, 2)}\n`);
}

function edit(root, relative, change) {
  const value = readJson(root, relative);
  const replaced = change(value);
  writeJson(root, relative, replaced === undefined ? value : replaced);
}

/** Asserts a failed run: status 1, the named code, and no output file. */
function assertRefused(root, code, ...extra) {
  const result = run(root, ...extra);
  assert.equal(result.status, 1, `expected exit 1, got ${result.status}: ${result.stderr}`);
  assert.match(result.stderr, new RegExp(`assemble: ${code}: `));
  assert.match(result.stderr, /nothing was written/);
  assert.equal(result.stdout, '');
  assert.equal(existsSync(path.join(root, OUTPUT)), false, 'bootstrap.json must not be written');
  const leftovers = readdirSync(path.join(root, 'core/dist')).filter((name) => name.includes('.tmp'));
  assert.deepEqual(leftovers, [], 'no temporary file may be left behind');
  return result;
}

// --- success ---------------------------------------------------------------

test('assemble writes the shared bootstrap format from the fixture inputs', () => {
  const root = makeTree();
  const result = run(root);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /assemble: wrote core\/dist\/bootstrap\.json/);

  const text = readFileSync(path.join(root, OUTPUT), 'utf8');
  assert.equal(text, readFileSync(GOLDEN, 'utf8'), 'output must equal the golden file byte for byte');

  const bootstrap = JSON.parse(text);
  assert.deepEqual(Object.keys(bootstrap), ['version', 'bundle', 'allowlist', 'build', 'userscripts']);
  assert.equal(bootstrap.version, 1);
  assert.deepEqual(Object.keys(bootstrap.bundle), ['version', 'rules']);
  assert.equal(bootstrap.bundle.version, 1);
  assert.deepEqual(bootstrap.allowlist, {
    version: 1,
    origins: ['http://127.0.0.1:41731', 'https://sportsbook.example'],
  });
  assert.deepEqual(Object.keys(bootstrap.build), ['coreHash', 'rulesHash']);
});

test('assemble takes rule files in name order and rules in file order', () => {
  const root = makeTree();
  assert.equal(run(root).status, 0);
  const ids = readJson(root, OUTPUT).bundle.rules.map((rule) => rule.id);
  assert.deepEqual(ids, ['demo-odds-cell', 'demo-stake-field', 'demo-live-slip-tab']);

  // A file whose name sorts first contributes its rules first.
  const second = makeTree();
  writeJson(second, 'rules/0-first.rules.json', {
    version: 1,
    rules: [{
      id: 'demo-first',
      scope: { scheme: 'http', host: '127.0.0.1', port: 41731, path: '/x.html', frame: 'top' },
      selector: '#x',
      expectedMatches: 1,
      patch: { role: 'button' },
    }],
  });
  assert.equal(run(second).status, 0);
  assert.deepEqual(
    readJson(second, OUTPUT).bundle.rules.map((rule) => rule.id),
    ['demo-first', 'demo-odds-cell', 'demo-stake-field', 'demo-live-slip-tab']);
});

test('assemble copies every rule unchanged', () => {
  const root = makeTree();
  assert.equal(run(root).status, 0);
  const expected = [
    ...readJson(root, 'rules/a-fixtures.rules.json').rules,
    ...readJson(root, 'rules/b-live.rules.json').rules,
  ];
  assert.deepEqual(readJson(root, OUTPUT).bundle.rules, expected);
});

test('coreHash is the SHA-256 of the core bytes and equals build.json', () => {
  const root = makeTree();
  assert.equal(run(root).status, 0);
  const bootstrap = readJson(root, OUTPUT);
  const coreBytes = readFileSync(path.join(root, 'core/dist/fixer.iife.js'));
  assert.equal(bootstrap.build.coreHash, sha256Hex(coreBytes));
  assert.equal(bootstrap.build.coreHash, readJson(root, 'core/dist/build.json').coreHash);
});

test('rulesHash is the SHA-256 of the canonical JSON of the bundle', () => {
  const root = makeTree();
  assert.equal(run(root).status, 0);
  const bootstrap = readJson(root, OUTPUT);
  assert.equal(bootstrap.build.rulesHash, sha256Hex(canonicalJson(bootstrap.bundle)));
  assert.equal(bootstrap.build.rulesHash, FIXTURE_RULES_HASH);
});

test('rulesHash ignores key order and spacing in a rules file, and tracks content', () => {
  const root = makeTree();
  // Rewrite one file compactly with every object's keys reversed.
  const reverseKeys = (value) => {
    if (Array.isArray(value)) return value.map(reverseKeys);
    if (value === null || typeof value !== 'object') return value;
    return Object.fromEntries(Object.keys(value).reverse().map((key) => [key, reverseKeys(value[key])]));
  };
  const file = path.join(root, 'rules/a-fixtures.rules.json');
  writeFileSync(file, JSON.stringify(reverseKeys(JSON.parse(readFileSync(file, 'utf8')))));
  assert.equal(run(root).status, 0);
  assert.equal(readJson(root, OUTPUT).build.rulesHash, FIXTURE_RULES_HASH);

  edit(root, 'rules/a-fixtures.rules.json', (data) => {
    data.rules[0].patch['aria-label'] = 'Home win, 2.20';
  });
  assert.equal(run(root).status, 0);
  assert.notEqual(readJson(root, OUTPUT).build.rulesHash, FIXTURE_RULES_HASH);
});

test('only enabled user scripts appear, with the hash of their built file', () => {
  const root = makeTree();
  assert.equal(run(root).status, 0);
  const scripts = readJson(root, OUTPUT).userscripts;
  assert.equal(scripts.length, 1);
  assert.deepEqual(Object.keys(scripts[0]), ['id', 'hash', 'eventHash', 'runAt', 'scope']);
  assert.deepEqual(scripts[0], {
    id: 'demo-focus',
    hash: sha256Hex(readFileSync(path.join(root, 'core/dist/userscripts/demo-focus.iife.js'))),
    // The fixture's built file is stamped as the core build stamps one: it
    // carries the digest build.json records, which is what its events report.
    eventHash: readJson(root, 'core/dist/build.json').userscripts[0].hash,
    runAt: 'document_idle',
    scope: { origin: 'http://127.0.0.1:41731', pathname: '/promo-overlay.html', frame: 'top' },
  });
});

// --- --no-userscripts --------------------------------------------------------

test('--no-userscripts gives an empty userscripts array and changes nothing else', () => {
  const root = makeTree();
  assert.equal(run(root).status, 0);
  const withScripts = readJson(root, OUTPUT);
  const result = run(root, '--no-userscripts');
  assert.equal(result.status, 0, result.stderr);
  const without = readJson(root, OUTPUT);
  assert.deepEqual(without.userscripts, []);
  assert.deepEqual({ ...without, userscripts: null }, { ...withScripts, userscripts: null });
});

test('--no-userscripts does not need the registry or any built user script', () => {
  const root = makeTree();
  rmSync(path.join(root, 'userscripts'), { recursive: true });
  rmSync(path.join(root, 'core/dist/userscripts'), { recursive: true });
  const result = run(root, '--no-userscripts');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readJson(root, OUTPUT).userscripts, []);
  // Without the flag the missing registry is an error, not an empty list.
  rmSync(path.join(root, OUTPUT));
  assertRefused(root, 'E_MISSING_INPUT');
});

// --- determinism -------------------------------------------------------------

test('assemble is deterministic: two runs and two trees give identical bytes', () => {
  const first = makeTree();
  assert.equal(run(first).status, 0);
  const once = readFileSync(path.join(first, OUTPUT));
  assert.equal(run(first).status, 0);
  const twice = readFileSync(path.join(first, OUTPUT));
  assert.ok(once.equals(twice), 'a second run over the same tree must not change a byte');

  const second = makeTree();
  assert.equal(run(second).status, 0);
  assert.ok(once.equals(readFileSync(path.join(second, OUTPUT))), 'a different root must give the same bytes');
  assert.equal(once.toString('utf8').includes(first), false, 'the output must not embed the root path');
  assert.equal(once.at(-1), 0x0a, 'the file ends with one newline');
});

// --- failures ----------------------------------------------------------------

test('fails when the core file hash differs from build.json', () => {
  const root = makeTree();
  writeFileSync(path.join(root, 'core/dist/fixer.iife.js'), '(() => { /* edited after the build */ })();\n');
  const result = assertRefused(root, 'E_CORE_HASH');
  assert.match(result.stderr, /core\/dist\/fixer\.iife\.js/);
});

test('fails when build.json records a different core hash', () => {
  const root = makeTree();
  edit(root, 'core/dist/build.json', (build) => {
    build.coreHash = '0'.repeat(64);
  });
  assertRefused(root, 'E_CORE_HASH');
});

test('fails when a rule ID is duplicated across files', () => {
  const root = makeTree();
  edit(root, 'rules/b-live.rules.json', (data) => {
    data.rules[0].id = 'demo-odds-cell';
  });
  const result = assertRefused(root, 'E_DUPLICATE_RULE');
  assert.match(result.stderr, /"demo-odds-cell"/);
  assert.match(result.stderr, /a-fixtures\.rules\.json/);
  assert.match(result.stderr, /b-live\.rules\.json/);
});

test('fails when a rule ID is duplicated inside one file', () => {
  const root = makeTree();
  edit(root, 'rules/a-fixtures.rules.json', (data) => {
    data.rules[1].id = data.rules[0].id;
  });
  assertRefused(root, 'E_DUPLICATE_RULE');
});

test('fails when a rules file is not valid JSON', () => {
  const root = makeTree();
  writeFileSync(path.join(root, 'rules/a-fixtures.rules.json'), '{ "version": 1, "rules": [ }');
  const result = assertRefused(root, 'E_RULES_SHAPE');
  assert.match(result.stderr, /rules\/a-fixtures\.rules\.json is not valid JSON/);
});

const badRulesShapes = {
  'a top-level array': () => [],
  'a missing rules array': () => ({ version: 1 }),
  'rules that is an object': () => ({ version: 1, rules: {} }),
  'a wrong version': (data) => ({ ...data, version: 2 }),
  'a missing version': (data) => ({ rules: data.rules }),
  'an unknown top-level key': (data) => ({ ...data, extra: true }),
  'a rule that is not an object': () => ({ version: 1, rules: ['demo-odds-cell'] }),
  'a rule with no id': (data) => ({ version: 1, rules: [{ ...data.rules[0], id: undefined }] }),
  'a rule with an empty id': (data) => ({ version: 1, rules: [{ ...data.rules[0], id: '' }] }),
  'a rule with a numeric id': (data) => ({ version: 1, rules: [{ ...data.rules[0], id: 7 }] }),
};
for (const [name, change] of Object.entries(badRulesShapes)) {
  test(`fails when a rules file has ${name}`, () => {
    const root = makeTree();
    edit(root, 'rules/a-fixtures.rules.json', change);
    assertRefused(root, 'E_RULES_SHAPE');
  });
}

test('fails when no rules file exists', () => {
  const root = makeTree();
  rmSync(path.join(root, 'rules/a-fixtures.rules.json'));
  rmSync(path.join(root, 'rules/b-live.rules.json'));
  assertRefused(root, 'E_NO_RULES');
});

test('fails when the allowlist is not valid JSON', () => {
  const root = makeTree();
  writeFileSync(path.join(root, 'rules/allowlist.json'), 'origins: http://127.0.0.1:41731');
  const result = assertRefused(root, 'E_ALLOWLIST_SHAPE');
  assert.match(result.stderr, /rules\/allowlist\.json is not valid JSON/);
});

const badAllowlists = {
  'a top-level array': ['http://127.0.0.1:41731'],
  'a missing origins array': { version: 1 },
  'origins that is a string': { version: 1, origins: 'http://127.0.0.1:41731' },
  'a wrong version': { version: 2, origins: [] },
  'an unknown key': { version: 1, origins: [], hosts: [] },
  'an origin that is not a string': { version: 1, origins: [41731] },
  'an origin with a path': { version: 1, origins: ['https://sportsbook.example/event'] },
  'an origin with a trailing slash': { version: 1, origins: ['https://sportsbook.example/'] },
  'an origin with user-info': { version: 1, origins: ['https://user@sportsbook.example'] },
  'a wildcard origin': { version: 1, origins: ['https://*.sportsbook.example'] },
  'a bare wildcard': { version: 1, origins: ['*'] },
  'a host with no scheme': { version: 1, origins: ['sportsbook.example'] },
  'a non-http scheme': { version: 1, origins: ['file:///tmp'] },
  'an upper-case host': { version: 1, origins: ['https://Sportsbook.example'] },
  'a spelled-out default port': { version: 1, origins: ['https://sportsbook.example:443'] },
  'plain http off the loopback host': { version: 1, origins: ['http://sportsbook.example'] },
  'the same origin twice': { version: 1, origins: ['http://127.0.0.1:41731', 'http://127.0.0.1:41731'] },
};
for (const [name, value] of Object.entries(badAllowlists)) {
  test(`fails when the allowlist has ${name}`, () => {
    const root = makeTree();
    writeJson(root, 'rules/allowlist.json', value);
    assertRefused(root, 'E_ALLOWLIST_SHAPE');
  });
}

test('fails when the allowlist is missing', () => {
  const root = makeTree();
  rmSync(path.join(root, 'rules/allowlist.json'));
  assertRefused(root, 'E_MISSING_INPUT');
});

test('fails when an enabled user script has no built file', () => {
  const root = makeTree();
  rmSync(path.join(root, 'core/dist/userscripts/demo-focus.iife.js'));
  const result = assertRefused(root, 'E_USERSCRIPT_NOT_BUILT');
  assert.match(result.stderr, /"demo-focus"/);
});

test('fails when a newly enabled user script was never built', () => {
  const root = makeTree();
  edit(root, 'userscripts/userscripts.json', (registry) => {
    registry.scripts[1].enabled = true;
  });
  const result = assertRefused(root, 'E_USERSCRIPT_NOT_BUILT');
  assert.match(result.stderr, /"demo-off"/);
});

test('a disabled user script needs no built file', () => {
  const root = makeTree();
  assert.equal(existsSync(path.join(root, 'core/dist/userscripts/demo-off.iife.js')), false);
  assert.equal(run(root).status, 0);
});

test('fails when a built user script differs from the hash build.json records', () => {
  const root = makeTree();
  writeFileSync(path.join(root, 'core/dist/userscripts/demo-focus.iife.js'), '(() => { /* tampered */ })();\n');
  assertRefused(root, 'E_USERSCRIPT_HASH');
});

test('fails when a built user script is not recorded in build.json', () => {
  const root = makeTree();
  edit(root, 'core/dist/build.json', (build) => {
    build.userscripts = [];
  });
  assertRefused(root, 'E_USERSCRIPT_HASH');
});

// The core build cannot write a file's own SHA-256 into that file. It hashes
// each user-script bundle with 64 zeros where the digest goes, then stamps
// the digest in, and records that digest in build.json.
function stampedScript(body = 'void 0;') {
  const placeholder = '0'.repeat(64);
  const unstamped = `(() => { const definition = { id: "demo-focus", hash: "${placeholder}" }; ${body} })();\n`;
  const digest = sha256Hex(unstamped);
  return { digest, text: unstamped.replace(placeholder, digest) };
}

test('accepts a user script stamped with its own digest, and still publishes the file hash', () => {
  const root = makeTree();
  const { digest, text } = stampedScript();
  writeFileSync(path.join(root, 'core/dist/userscripts/demo-focus.iife.js'), text);
  edit(root, 'core/dist/build.json', (build) => {
    // The real build.json also carries scope and runAt beside id and hash.
    build.userscripts = [{
      id: 'demo-focus',
      hash: digest,
      scope: { origin: 'http://127.0.0.1:41731', pathname: '/promo-overlay.html', frame: 'top' },
      runAt: 'document_idle',
    }];
  });
  const result = run(root);
  assert.equal(result.status, 0, result.stderr);
  const [script] = readJson(root, OUTPUT).userscripts;
  // Hosts compare this value with the SHA-256 of the file they load.
  assert.equal(script.hash, sha256Hex(text));
  assert.notEqual(script.hash, digest);
});

// One user script used to have two hashes in two files: build.json and the
// `userscript-ran` event carried the digest the script embeds, bootstrap.json
// the SHA-256 of the file. A host that read only the shared bootstrap could
// not match an event to a script.
test('publishes the digest a stamped script reports in its events as eventHash, beside the file hash', () => {
  const root = makeTree();
  const { digest, text } = stampedScript();
  writeFileSync(path.join(root, 'core/dist/userscripts/demo-focus.iife.js'), text);
  edit(root, 'core/dist/build.json', (build) => {
    build.userscripts = [{
      id: 'demo-focus',
      hash: digest,
      scope: { origin: 'http://127.0.0.1:41731', pathname: '/promo-overlay.html', frame: 'top' },
      runAt: 'document_idle',
    }];
  });
  const result = run(root);
  assert.equal(result.status, 0, result.stderr);
  const [script] = readJson(root, OUTPUT).userscripts;
  assert.equal(script.eventHash, digest, 'the value the event carries, as build.json records it');
  assert.equal(script.hash, sha256Hex(text), 'the value that pins the file');
  assert.notEqual(script.eventHash, script.hash);
  // The digest is not taken on trust: it is the one the file carries of itself.
  assert.equal(carriesOwnDigest(Buffer.from(text, 'utf8'), script.eventHash), true);
  assert.equal(text.split(script.eventHash).length, 2);
});

test('fails when a stamped user script was edited after the build', () => {
  const root = makeTree();
  const { digest, text } = stampedScript();
  writeFileSync(path.join(root, 'core/dist/userscripts/demo-focus.iife.js'), text.replace('void 0;', 'void 1;'));
  edit(root, 'core/dist/build.json', (build) => {
    build.userscripts = [{ id: 'demo-focus', hash: digest }];
  });
  assertRefused(root, 'E_USERSCRIPT_HASH');
});

// D-011 N5. A file edited after the build, with build.json set to its new
// SHA-256, used to assemble with that SHA-256 as eventHash: a value the
// script never reports.
test('fails when build.json records the SHA-256 of a file that carries no digest of its own', () => {
  const root = makeTree();
  const { text } = stampedScript();
  const edited = Buffer.from(text.replace('void 0;', 'void 1;'), 'utf8');
  writeFileSync(path.join(root, 'core/dist/userscripts/demo-focus.iife.js'), edited);
  edit(root, 'core/dist/build.json', (build) => {
    build.userscripts[0].hash = sha256Hex(edited);
  });
  assertRefused(root, 'E_USERSCRIPT_HASH');
  // The same for a file that never carried one.
  const plain = makeTree();
  const bytes = Buffer.from('(() => { void 0; })();\n', 'utf8');
  writeFileSync(path.join(plain, 'core/dist/userscripts/demo-focus.iife.js'), bytes);
  edit(plain, 'core/dist/build.json', (build) => {
    build.userscripts[0].hash = sha256Hex(bytes);
  });
  assertRefused(plain, 'E_USERSCRIPT_HASH');
});

test('fails when a user script only mentions the recorded digest', () => {
  const root = makeTree();
  const { digest } = stampedScript();
  writeFileSync(path.join(root, 'core/dist/userscripts/demo-focus.iife.js'), `(() => { const hash = "${digest}"; })();\n`);
  edit(root, 'core/dist/build.json', (build) => {
    build.userscripts = [{ id: 'demo-focus', hash: digest }];
  });
  assertRefused(root, 'E_USERSCRIPT_HASH');
});

test('carriesOwnDigest accepts exactly the stamped bundle', () => {
  const { digest, text } = stampedScript();
  assert.equal(carriesOwnDigest(Buffer.from(text), digest), true);
  // One changed byte, a second copy of the digest, another digest, or no digest at all.
  assert.equal(carriesOwnDigest(Buffer.from(text.replace('void 0;', 'void 1;')), digest), false);
  assert.equal(carriesOwnDigest(Buffer.from(`${text}// ${digest}\n`), digest), false);
  assert.equal(carriesOwnDigest(Buffer.from(text), 'f'.repeat(64)), false);
  assert.equal(carriesOwnDigest(Buffer.from('(() => {})();\n'), digest), false);
  assert.equal(carriesOwnDigest(Buffer.from(text), 'not-a-digest'), false);
});

test("fails when a rule's https scope is not on the allowlist", () => {
  const root = makeTree();
  writeJson(root, 'rules/allowlist.json', { version: 1, origins: ['http://127.0.0.1:41731'] });
  // The disabled script names the removed origin too, so leave user scripts
  // out to prove the rule alone is refused.
  const result = assertRefused(root, 'E_ORIGIN_NOT_ALLOWLISTED', '--no-userscripts');
  assert.match(result.stderr, /demo-live-slip-tab/);
  assert.match(result.stderr, /https:\/\/sportsbook\.example/);
});

test("fails when a rule's https scope differs from the allowlist only by port", () => {
  const root = makeTree();
  edit(root, 'rules/b-live.rules.json', (data) => {
    data.rules[0].scope.port = 8443;
  });
  const result = assertRefused(root, 'E_ORIGIN_NOT_ALLOWLISTED');
  assert.match(result.stderr, /https:\/\/sportsbook\.example:8443/);
});

test("fails when a rule's https host only looks like an allowlisted host", () => {
  for (const host of ['sportsbook.example.evil.test', 'evil-sportsbook.example', 'www.sportsbook.example']) {
    const root = makeTree();
    edit(root, 'rules/b-live.rules.json', (data) => {
      data.rules[0].scope.host = host;
    });
    assertRefused(root, 'E_ORIGIN_NOT_ALLOWLISTED');
  }
});

test('an explicit default https port still matches the allowlisted origin', () => {
  const root = makeTree();
  edit(root, 'rules/b-live.rules.json', (data) => {
    data.rules[0].scope.port = 443;
  });
  assert.equal(run(root).status, 0);
});

test("fails when a rule's frame origin is not on the allowlist", () => {
  const root = makeTree();
  edit(root, 'rules/a-fixtures.rules.json', (data) => {
    data.rules[0].scope.frame = { origin: 'https://frames.example' };
  });
  assertRefused(root, 'E_ORIGIN_NOT_ALLOWLISTED');
});

const badScopes = {
  'a wildcard host': (scope) => ({ ...scope, host: '*.sportsbook.example' }),
  'a bare wildcard host': (scope) => ({ ...scope, host: '*' }),
  'an empty host': (scope) => ({ ...scope, host: '' }),
  'user-info in the host': (scope) => ({ ...scope, host: 'user@sportsbook.example' }),
  'a path in the host': (scope) => ({ ...scope, host: 'sportsbook.example/event' }),
  'an upper-case host': (scope) => ({ ...scope, host: 'Sportsbook.Example' }),
  'an unknown scheme': (scope) => ({ ...scope, scheme: 'file' }),
  'a port that is not a number': (scope) => ({ ...scope, port: '443' }),
  'no scope at all': () => undefined,
};
for (const [name, change] of Object.entries(badScopes)) {
  test(`fails when a rule scope has ${name}`, () => {
    const root = makeTree();
    edit(root, 'rules/b-live.rules.json', (data) => {
      data.rules[0].scope = change(data.rules[0].scope);
    });
    assertRefused(root, 'E_RULE_SCOPE');
  });
}

test('fails when an http rule scope is off the loopback host or has no port', () => {
  const offLoopback = makeTree();
  edit(offLoopback, 'rules/a-fixtures.rules.json', (data) => {
    data.rules[0].scope.host = '127.0.0.1.evil.test';
  });
  assertRefused(offLoopback, 'E_RULE_SCOPE');

  const noPort = makeTree();
  edit(noPort, 'rules/a-fixtures.rules.json', (data) => {
    delete data.rules[0].scope.port;
  });
  assertRefused(noPort, 'E_RULE_SCOPE');
});

test("fails when a user script's origin is not on the allowlist", () => {
  const root = makeTree();
  edit(root, 'userscripts/userscripts.json', (registry) => {
    registry.scripts[0].scope.origin = 'https://elsewhere.example';
  });
  const result = assertRefused(root, 'E_ORIGIN_NOT_ALLOWLISTED');
  assert.match(result.stderr, /"demo-focus"/);
});

test("fails when a disabled user script's origin is not on the allowlist", () => {
  const root = makeTree();
  edit(root, 'userscripts/userscripts.json', (registry) => {
    registry.scripts[1].scope.origin = 'https://elsewhere.example';
  });
  const result = assertRefused(root, 'E_ORIGIN_NOT_ALLOWLISTED');
  assert.match(result.stderr, /"demo-off"/);
});

test("fails when a user script's origin is a wildcard or only a prefix of an allowlisted origin", () => {
  for (const origin of ['https://*.sportsbook.example', 'http://127.0.0.1', 'http://127.0.0.1:41731/', '*']) {
    const root = makeTree();
    edit(root, 'userscripts/userscripts.json', (registry) => {
      registry.scripts[0].scope.origin = origin;
    });
    assertRefused(root, 'E_ORIGIN_NOT_ALLOWLISTED');
  }
});

const badRegistries = {
  'a top-level array': () => [],
  'a wrong version': (registry) => ({ ...registry, version: 3 }),
  'scripts that is not an array': () => ({ version: 1, scripts: {} }),
  'an unknown top-level key': (registry) => ({ ...registry, remote: 'https://cdn.example/s.js' }),
  'an unknown script key': (registry) => {
    registry.scripts[0].url = 'https://cdn.example/s.js';
  },
  'an id that is a path': (registry) => {
    registry.scripts[0].id = '../demo-focus';
  },
  'a duplicate id': (registry) => {
    registry.scripts[1].id = 'demo-focus';
  },
  'enabled that is not a boolean': (registry) => {
    registry.scripts[0].enabled = 'yes';
  },
  'an unknown runAt': (registry) => {
    registry.scripts[0].runAt = 'document_body';
  },
  'a pathname with no leading slash': (registry) => {
    registry.scripts[0].scope.pathname = 'promo-overlay.html';
  },
  'an unknown frame policy': (registry) => {
    registry.scripts[0].scope.frame = 'all';
  },
  'no file': (registry) => {
    delete registry.scripts[0].file;
  },
};
for (const [name, change] of Object.entries(badRegistries)) {
  test(`fails when the user-script registry has ${name}`, () => {
    const root = makeTree();
    edit(root, 'userscripts/userscripts.json', change);
    assertRefused(root, 'E_REGISTRY_SHAPE');
  });
}

test('fails when build.json is missing or malformed', () => {
  const missing = makeTree();
  rmSync(path.join(missing, 'core/dist/build.json'));
  assertRefused(missing, 'E_MISSING_INPUT');

  const malformed = makeTree();
  writeJson(malformed, 'core/dist/build.json', { coreHash: 'not-a-hash' });
  assertRefused(malformed, 'E_BUILD_SHAPE');
});

test('fails when the core file is missing', () => {
  const root = makeTree();
  rmSync(path.join(root, 'core/dist/fixer.iife.js'));
  assertRefused(root, 'E_MISSING_INPUT');
});

test('a failed run leaves an earlier bootstrap.json untouched', () => {
  const root = makeTree();
  assert.equal(run(root).status, 0);
  const before = readFileSync(path.join(root, OUTPUT));
  edit(root, 'rules/b-live.rules.json', (data) => {
    data.rules[0].id = 'demo-odds-cell';
  });
  const result = run(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /E_DUPLICATE_RULE/);
  assert.ok(before.equals(readFileSync(path.join(root, OUTPUT))), 'the earlier file must be unchanged');
});

// --- site scripts: every script the core build produced reaches the output ------

test('a site script the core build recorded is carried into the output', () => {
  const root = makeSiteTree();
  const result = run(root);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, new RegExp(`userscripts: demo-focus, ${SITE_ID.replaceAll('.', '\\.')}`));

  const scripts = readJson(root, OUTPUT).userscripts;
  // Nothing build.json records may be missing from the output.
  assert.deepEqual(
    scripts.map((script) => script.id),
    readJson(root, 'core/dist/build.json').userscripts.map((record) => record.id));
  assert.deepEqual(scripts[1], {
    id: SITE_ID,
    hash: sha256Hex(readFileSync(path.join(root, `core/dist/userscripts/${SITE_ID}.iife.js`))),
    eventHash: readJson(root, 'core/dist/build.json').userscripts[1].hash,
    runAt: 'document_idle',
    scope: { origin: 'http://127.0.0.1:41731', pathname: '/odds-cell.html', frame: 'top' },
  });
  // The registry entry is untouched by the site script beside it.
  assert.equal(scripts[0].id, 'demo-focus');
  assert.equal(scripts.length, 2);
});

test('a site script takes its scope from its file name, as the core derives it', () => {
  const root = makeSiteTree();
  // A second site script for the allowlisted https origin, every path.
  writeFileSync(path.join(root, 'userscripts/sportsbook.example.js'), 'export default function run() {}\n');
  // Stamped as the core build stamps every bundle.
  const { digest, text: built } = stampedScript('void 2;');
  writeFileSync(path.join(root, 'core/dist/userscripts/site-sportsbook.example.iife.js'), built);
  edit(root, 'core/dist/build.json', (build) => {
    build.userscripts.push({
      id: 'site-sportsbook.example',
      hash: digest,
      scope: { origin: 'https://sportsbook.example', pathname: '/*', frame: 'top' },
      runAt: 'document_idle',
    });
  });
  const result = run(root);
  assert.equal(result.status, 0, result.stderr);
  const scripts = readJson(root, OUTPUT).userscripts;
  assert.deepEqual(scripts.map((script) => script.id), ['demo-focus', SITE_ID, 'site-sportsbook.example']);
  assert.deepEqual(scripts[2].scope, { origin: 'https://sportsbook.example', pathname: '/*', frame: 'top' });
});

test('the output with a site script is deterministic and --no-userscripts still empties it', () => {
  const first = makeSiteTree();
  const second = makeSiteTree();
  assert.equal(run(first).status, 0);
  assert.equal(run(second).status, 0);
  assert.ok(readFileSync(path.join(first, OUTPUT)).equals(readFileSync(path.join(second, OUTPUT))));

  const result = run(first, '--no-userscripts');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readJson(first, OUTPUT).userscripts, []);
});

test('fails when build.json records a user script that nothing enables any more', () => {
  // The site script's source was removed after the core build.
  const removed = makeSiteTree();
  rmSync(path.join(removed, 'userscripts', SITE_FILE));
  const result = assertRefused(removed, 'E_USERSCRIPT_STALE');
  assert.match(result.stderr, new RegExp(`records user script "${SITE_ID.replaceAll('.', '\\.')}"`));
  assert.match(result.stderr, /would omit a built script/);
  assert.match(result.stderr, /rebuild core\//);

  // A registry entry was switched off after the core build.
  const disabled = makeTree();
  edit(disabled, 'userscripts/userscripts.json', (registry) => {
    registry.scripts[0].enabled = false;
  });
  const second = assertRefused(disabled, 'E_USERSCRIPT_STALE');
  assert.match(second.stderr, /records user script "demo-focus"/);
});

test('fails when core/dist/userscripts holds a built script the output would omit', () => {
  const root = makeTree();
  // A built file with no build.json record and no source: left by an older build.
  writeFileSync(path.join(root, `core/dist/userscripts/${SITE_ID}.iife.js`), '(() => {})();\n');
  const result = assertRefused(root, 'E_USERSCRIPT_STALE');
  assert.match(result.stderr, new RegExp(`core/dist/userscripts/${SITE_ID.replaceAll('.', '\\.')}\\.iife\\.js`));
  assert.match(result.stderr, /would omit it/);
});

test('fails when a site script was added after the core build', () => {
  const root = makeTree();
  writeFileSync(path.join(root, 'userscripts', SITE_FILE), 'export default function run() {}\n');
  const result = assertRefused(root, 'E_USERSCRIPT_NOT_BUILT');
  assert.match(result.stderr, new RegExp(SITE_ID.replaceAll('.', '\\.')));
  assert.match(result.stderr, /rebuild core\//);
});

test("fails when a site script's origin is not on the allowlist", () => {
  const root = makeTree();
  writeFileSync(path.join(root, 'userscripts/elsewhere.example.js'), 'export default function run() {}\n');
  const result = assertRefused(root, 'E_ORIGIN_NOT_ALLOWLISTED');
  assert.match(result.stderr, /site script "elsewhere\.example\.js"/);
  assert.match(result.stderr, /https:\/\/elsewhere\.example is not on the allowlist/);
});

test('fails when a site script file name is not one exact host and path', () => {
  const names = [
    '%2a.sportsbook.example.js', // a wildcard host
    'user%40sportsbook.example.js', // user-info
    'sportsbook.example%2f..%2fadmin.js', // a dot segment
    'SITE-demo.js', // not a host this allowlist holds; reported, never guessed
  ];
  for (const name of names) {
    const root = makeTree();
    writeFileSync(path.join(root, 'userscripts', name), 'export default function run() {}\n');
    const result = run(root);
    assert.equal(result.status, 1, `${name}: ${result.stderr}`);
    assert.match(result.stderr, /assemble: (E_SITE_SCRIPT|E_ORIGIN_NOT_ALLOWLISTED): /, name);
    assert.match(result.stderr, /site script/);
    assert.equal(existsSync(path.join(root, OUTPUT)), false);
  }
  const wildcard = makeTree();
  writeFileSync(path.join(wildcard, 'userscripts/%2a.sportsbook.example.js'), 'export default function run() {}\n');
  assertRefused(wildcard, 'E_SITE_SCRIPT');
});

// --- a registry edited after the core build ---------------------------------------

test('fails when the registry scope or runAt differs from what the core build compiled in', () => {
  const pathname = makeTree();
  edit(pathname, 'userscripts/userscripts.json', (registry) => {
    registry.scripts[0].scope.pathname = '/*';
  });
  const first = assertRefused(pathname, 'E_USERSCRIPT_STALE');
  assert.match(first.stderr, /"demo-focus"/);
  assert.match(first.stderr, /"pathname":"\/\*"/);
  assert.match(first.stderr, /was built as document_idle at .*"pathname":"\/promo-overlay\.html"/);
  assert.match(first.stderr, /rebuild core\//);

  const runAt = makeTree();
  edit(runAt, 'userscripts/userscripts.json', (registry) => {
    registry.scripts[0].runAt = 'document_start';
  });
  assertRefused(runAt, 'E_USERSCRIPT_STALE');

  const origin = makeTree();
  edit(origin, 'userscripts/userscripts.json', (registry) => {
    registry.scripts[0].scope.origin = 'https://sportsbook.example';
  });
  assertRefused(origin, 'E_USERSCRIPT_STALE');
});

test('fails when build.json does not say what scope and runAt a script was built with', () => {
  const root = makeTree();
  edit(root, 'core/dist/build.json', (build) => {
    build.userscripts = [{ id: 'demo-focus', hash: build.userscripts[0].hash }];
  });
  const result = assertRefused(root, 'E_BUILD_SHAPE');
  assert.match(result.stderr, /"demo-focus" without the scope and runAt/);
});

test('fails when build.json records a script twice or lists the scripts in another order', () => {
  const twice = makeTree();
  edit(twice, 'core/dist/build.json', (build) => {
    build.userscripts.push(build.userscripts[0]);
  });
  assertRefused(twice, 'E_BUILD_SHAPE');

  const reordered = makeSiteTree();
  edit(reordered, 'core/dist/build.json', (build) => {
    build.userscripts.reverse();
  });
  const result = assertRefused(reordered, 'E_USERSCRIPT_STALE');
  assert.match(result.stderr, /orders them/);
});

test('fails when the registry names a source file that does not exist', () => {
  const root = makeTree();
  rmSync(path.join(root, 'userscripts/demo-off.js'));
  const result = assertRefused(root, 'E_REGISTRY_SHAPE');
  assert.match(result.stderr, /"demo-off"/);
  assert.match(result.stderr, /does not exist/);
});

test('fails when the registry file holds null instead of an object', () => {
  const root = makeTree();
  writeFileSync(path.join(root, 'userscripts/userscripts.json'), 'null\n');
  assertRefused(root, 'E_REGISTRY_SHAPE');
});

// --- the core loader is the judge of every pack, allowlist entry, and scope --------

const { validateAllowlist, validateBundle } = coreValidators();
const FIXTURE_ORIGINS = ['http://127.0.0.1:41731', 'https://sportsbook.example'];

test('what assemble writes is accepted whole by the core loader', () => {
  const root = makeSiteTree();
  assert.equal(run(root).status, 0);
  const bootstrap = readJson(root, OUTPUT);
  const allowlist = validateAllowlist(bootstrap.allowlist);
  assert.equal(allowlist.ok, true, allowlist.errors.join('; '));
  assert.deepEqual(allowlist.origins, bootstrap.allowlist.origins);
  const bundle = validateBundle(bootstrap.bundle, allowlist.origins);
  assert.deepEqual(bundle.errors, []);
  assert.deepEqual(bundle.invalid, []);
  assert.equal(bundle.rules.length, bootstrap.bundle.rules.length);
});

// Rules the core refuses in the page with `invalid-rule`. In a second pack no
// other static step reads them, so assemble must refuse them itself.
const rulesTheCoreRefuses = {
  'a patch that sets style': (rule) => {
    rule.patch = { ...rule.patch, style: 'display:none' };
  },
  'a role outside the allowed list': (rule) => {
    rule.patch = { ...rule.patch, role: 'tab' };
  },
  'an unknown top-level key': (rule) => {
    rule.onclick = 'alert(1)';
  },
  'override with no review note': (rule) => {
    rule.override = true;
  },
  'expectedMatches 0': (rule) => {
    rule.expectedMatches = 0;
  },
  'a literal aria-pressed': (rule) => {
    rule.patch = { ...rule.patch, 'aria-pressed': 'true' };
  },
  'a name on an element left without a role': (rule) => {
    rule.patch = { 'aria-label': 'Home win, 2.10' };
  },
  'an expectation the patch contradicts': (rule) => {
    rule.expect = { axRole: 'AXLink' };
  },
  'an id with a space': (rule) => {
    rule.id = 'planted rule';
  },
};
for (const [name, mutate] of Object.entries(rulesTheCoreRefuses)) {
  test(`fails when a second rule pack holds a rule with ${name}`, () => {
    const root = makeTree();
    const rule = structuredClone(readJson(root, 'rules/a-fixtures.rules.json').rules[0]);
    rule.id = 'planted-rule';
    mutate(rule);
    // Precondition: this is a rule the core loader itself refuses.
    const judged = validateBundle({ version: 1, rules: [rule] }, FIXTURE_ORIGINS);
    assert.equal(judged.rules.length, 0, 'the planted rule must be one the core refuses');

    writeJson(root, 'rules/planted.rules.json', { version: 1, rules: [rule] });
    const result = assertRefused(root, 'E_RULE_INVALID');
    assert.match(result.stderr, /rules\/planted\.rules\.json rule "planted[- ]rule"/);
    // The reason printed is the core's own.
    assert.ok(result.stderr.includes(judged.invalid[0].errors[0]), result.stderr);
  });
}

test('names every invalid rule of a pack, not only the first', () => {
  const root = makeTree();
  const base = readJson(root, 'rules/a-fixtures.rules.json').rules[0];
  writeJson(root, 'rules/planted.rules.json', {
    version: 1,
    rules: [
      { ...base, id: 'planted-one', expectedMatches: 0 },
      { ...base, id: 'planted-two', patch: { ...base.patch, role: 'tab' } },
    ],
  });
  const result = assertRefused(root, 'E_RULE_INVALID');
  assert.match(result.stderr, /"planted-one"/);
  assert.match(result.stderr, /1 more invalid rule\(s\) in this file: "planted-two"/);
});

// Scopes the core's scope compiler refuses.
const scopesTheCoreRefuses = {
  'frame "all"': (scope) => ({ ...scope, frame: 'all' }),
  'no frame': ({ frame, ...scope }) => scope,
  'a frame array': (scope) => ({ ...scope, frame: ['https://sportsbook.example'] }),
  'a frame object with an extra key': (scope) => ({ ...scope, frame: { origin: 'https://sportsbook.example', allFrames: true } }),
  'both path and pathname': (scope) => ({ ...scope, pathname: '/*' }),
  'neither path nor pathname': ({ path: exact, ...scope }) => scope,
  'a pathname with a regular-expression group': ({ path: exact, ...scope }) => ({ ...scope, pathname: '/(.*)' }),
  'a pathname with "*" in the middle': ({ path: exact, ...scope }) => ({ ...scope, pathname: '/*/slip' }),
  'a path with a query': (scope) => ({ ...scope, path: '/odds-cell.html?tab=1' }),
  'an unknown scope key': (scope) => ({ ...scope, allFrames: true }),
  'an IP shorthand host': (scope) => ({ ...scope, host: '127.1' }),
  'a port of 0': (scope) => ({ ...scope, port: 0 }),
};
for (const [name, change] of Object.entries(scopesTheCoreRefuses)) {
  test(`fails when a rule scope has ${name}`, () => {
    const root = makeTree();
    const rule = structuredClone(readJson(root, 'rules/a-fixtures.rules.json').rules[0]);
    rule.id = 'planted-scope';
    rule.scope = change(rule.scope);
    const judged = validateBundle({ version: 1, rules: [rule] }, FIXTURE_ORIGINS);
    assert.equal(judged.rules.length, 0, 'the planted scope must be one the core refuses');

    writeJson(root, 'rules/planted.rules.json', { version: 1, rules: [rule] });
    const result = assertRefused(root, 'E_RULE_SCOPE');
    assert.match(result.stderr, /rules\/planted\.rules\.json rule "planted-scope"/);
  });
}

// One hostile or malformed entry beside the fixture origin. Assemble must
// accept exactly the entries the core accepts and that are already written in
// the core's canonical form; it may never be the more lenient of the two.
const allowlistEntries = [
  'https://sportsbook.example:8443', 'https://xn--drftkings-q9a.com', 'https://draftkings.com.evil.example',
  'http://localhost:41731', 'https://com',
  // Refused by the core.
  'https://draftkings.com.', 'http://127.0.0.1', 'https://[::1]', 'https://127.0.0.1', 'https://127.0.0.1:41731',
  'https://draftkings.com:0', 'https://draftkings.com:65536', 'https://a..b', 'https://-a.example',
  'https://*.draftkings.com', 'https://draftkings.com/', 'https://user@draftkings.com', 'https://DRAFTKINGS.com',
  'https://drаftkings.com', 'http://evil.example:41731', 'http://localhost.evil.example:41731',
  'http://127.0.0.1:041731', 'http://127.1:41731', 'http://0x7f.0.0.1:41731', 'http://2130706433:41731',
  'http://127.0.0.2:41731', 'http://0.0.0.0:41731', 'http://[::1]:41731', 'http://127.0.0.1:41731 ',
  ' http://127.0.0.1:41731', 'http://127.0.0.1:41731?x', 'http://127.0.0.1:41731#x',
  'http://127.0.0.1:41731\\@evil.example', 'https://draftkings.com%2eevil.example', 'ws://127.0.0.1:41731',
  'file:///etc', 'null', '', '*', '<all_urls>',
  // Accepted by the core, which rewrites them; refused here as not canonical.
  'https://draftkings.com:443', 'http://127.0.0.1:80',
];

test('assemble accepts an allowlist entry only when the core accepts it in canonical form', () => {
  const lenient = [];
  const outcomes = new Map();
  for (const entry of allowlistEntries) {
    const root = makeTree();
    const allowlist = { version: 1, origins: [...FIXTURE_ORIGINS, entry] };
    writeJson(root, 'rules/allowlist.json', allowlist);
    const result = run(root);
    const core = validateAllowlist(allowlist);
    const canonical = core.ok && core.origins[2] === entry;
    outcomes.set(entry, result.status === 0);
    if (result.status === 0 && !core.ok) lenient.push(entry);
    assert.equal(result.status === 0, canonical, `${JSON.stringify(entry)}: assemble ${result.status}, core ok ${core.ok}`);
    if (result.status !== 0) {
      assert.match(result.stderr, /assemble: E_ALLOWLIST_SHAPE: /, entry);
      assert.equal(existsSync(path.join(root, OUTPUT)), false, entry);
    }
  }
  assert.deepEqual(lenient, [], 'assemble accepted an entry the core refuses');
  // The table is not vacuous: it holds accepted and refused entries.
  assert.equal(outcomes.get('https://sportsbook.example:8443'), true);
  assert.equal(outcomes.get('https://draftkings.com.'), false);
  assert.equal([...outcomes.values()].filter(Boolean).length, 5);
});

test('a wildcard host is refused however the JSON spells it', () => {
  // No text match on the file can see this one; the parsed value can.
  const allowlist = makeTree();
  writeFileSync(
    path.join(allowlist, 'rules/allowlist.json'),
    '{ "version": 1, "origins": ["http://127.0.0.1:41731", "https://sportsbook.example", "https://\\u002a.draftkings.com"] }\n');
  assert.equal(readFileSync(path.join(allowlist, 'rules/allowlist.json'), 'utf8').includes('*'), false);
  const first = assertRefused(allowlist, 'E_ALLOWLIST_SHAPE');
  assert.match(first.stderr, /wildcard/);

  const rules = makeTree();
  const text = readFileSync(path.join(rules, 'rules/b-live.rules.json'), 'utf8');
  writeFileSync(path.join(rules, 'rules/b-live.rules.json'), text.replace('"host": "sportsbook.example"', '"host": "\\u002a.sportsbook.example"'));
  assert.equal(readFileSync(path.join(rules, 'rules/b-live.rules.json'), 'utf8').includes('*.sportsbook'), false);
  const second = assertRefused(rules, 'E_RULE_SCOPE');
  assert.match(second.stderr, /wildcard/);
});

test('a non-canonical allowlist entry is refused with the spelling to use', () => {
  const root = makeTree();
  writeJson(root, 'rules/allowlist.json', { version: 1, origins: [...FIXTURE_ORIGINS, 'https://draftkings.com:443'] });
  const result = assertRefused(root, 'E_ALLOWLIST_SHAPE');
  assert.match(result.stderr, /write it as "https:\/\/draftkings\.com"/);
});

test('assemble refuses to run when the core validators cannot be loaded', () => {
  // The script and its library, copied to a place with no core/ beside them.
  const home = mkdtempSync(path.join(os.tmpdir(), 'a11y-assemble-nocore-'));
  trees.push(home);
  cpSync(path.resolve(here, '../assemble.mjs'), path.join(home, 'scripts/assemble.mjs'), { recursive: true });
  cpSync(path.resolve(here, '../lib'), path.join(home, 'scripts/lib'), { recursive: true });
  const root = makeTree();
  const result = spawnSync(process.execPath, [path.join(home, 'scripts/assemble.mjs'), '--root', root], { encoding: 'utf8' });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /assemble: E_CORE_VALIDATORS: /);
  assert.match(result.stderr, /nothing was written/);
  assert.equal(existsSync(path.join(root, OUTPUT)), false);
});

// --- command line ------------------------------------------------------------

test('an unknown argument is a usage error and writes nothing', () => {
  const root = makeTree();
  for (const extra of [['--userscripts'], ['extra'], ['--root']]) {
    const result = spawnSync(process.execPath, [CLI, '--root', root, ...extra], { encoding: 'utf8' });
    assert.equal(result.status, 64, `${extra.join(' ')}: ${result.stderr}`);
    assert.match(result.stderr, /usage: node scripts\/assemble\.mjs/);
    assert.equal(existsSync(path.join(root, OUTPUT)), false);
  }
});

// --- library -----------------------------------------------------------------

test('assembleBootstrap returns the document without writing it', () => {
  const root = makeTree();
  const { bootstrap, text, ruleFiles } = assembleBootstrap({ root });
  assert.deepEqual(ruleFiles, ['a-fixtures.rules.json', 'b-live.rules.json']);
  assert.equal(text, readFileSync(GOLDEN, 'utf8'));
  assert.equal(bootstrap.build.rulesHash, FIXTURE_RULES_HASH);
  assert.equal(existsSync(path.join(root, OUTPUT)), false);
  assert.throws(
    () => assembleBootstrap({ root: path.join(root, 'nowhere') }),
    (error) => error instanceof AssembleError && error.code === 'E_MISSING_INPUT');
});

test('parseExactOrigin accepts exact origins only', () => {
  for (const origin of ['http://127.0.0.1:41731', 'https://sportsbook.example', 'https://sportsbook.example:8443']) {
    assert.ok(parseExactOrigin(origin), origin);
  }
  for (const value of [
    '', '*', 'https://*', 'https://*.sportsbook.example', 'https://sportsbook.example/',
    'https://sportsbook.example/path', 'https://sportsbook.example?x=1', 'https://sportsbook.example#f',
    'https://u:p@sportsbook.example', 'HTTPS://sportsbook.example', 'https://sportsbook.example:443',
    'sportsbook.example', 'ftp://sportsbook.example', null, 41731,
    // Entries a URL-parser check let through and the core refuses.
    'https://sportsbook.example.', 'http://127.0.0.1', 'https://[::1]', 'https://127.0.0.1',
    'https://sportsbook.example:0', 'https://a..b', 'https://-a.example', 'http://127.0.0.1:80',
  ]) {
    assert.equal(parseExactOrigin(value), null, String(value));
  }
  // The answer is the core's parsed origin, not a second parser's.
  assert.deepEqual(parseExactOrigin('https://sportsbook.example:8443'), coreValidators().parseOrigin('https://sportsbook.example:8443').origin);
});
