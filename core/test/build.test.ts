import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';

import { JSDOM } from 'jsdom';

import { ALLOWLIST, BUILD, ORIGIN, oddsRule, sleep } from './support/dom.ts';
import { BOOTSTRAP_KEY, installHost, received } from './support/hosts.ts';

const coreRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const buildScript = join(coreRoot, 'build.mjs');
const SITE = 'https://whatslip.com';
const temporary: string[] = [];

after(() => {
  for (const directory of temporary) rmSync(directory, { recursive: true, force: true });
});

function scratch(): string {
  const directory = mkdtempSync(join(tmpdir(), 'a11y-build-'));
  temporary.push(directory);
  return directory;
}

function sha256(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function canonical(input: unknown): string {
  if (Array.isArray(input)) return `[${input.map(canonical).join(',')}]`;
  if (input !== null && typeof input === 'object') {
    const record = input as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(input);
}

const SCRIPT_SOURCE = [
  "import { describe } from './lib/describe.js';",
  'export default function run({ document, window, report, signal }) {',
  "  document.documentElement.setAttribute('lang', describe(window.location.pathname));",
  "  report({ kind: 'applied', matchCount: 1, attrs: ['tabindex'] });",
  "  signal.addEventListener('abort', () => document.documentElement.removeAttribute('lang'));",
  '}',
  '',
].join('\n');

const RULES = { version: 1, rules: [oddsRule({ expect: { axRole: 'AXButton', axName: 'Home win, 2.10' } })] };
const REGISTRY = {
  version: 1,
  scripts: [
    {
      id: 'fixture-promo-focus',
      enabled: true,
      scope: { origin: ORIGIN, pathname: '/promo-overlay.html', frame: 'top' },
      file: 'fixture-promo-focus.js',
      runAt: 'document_idle',
    },
    {
      id: 'switched-off',
      enabled: false,
      scope: { origin: ORIGIN, pathname: '/*', frame: 'top' },
      file: 'switched-off.js',
      runAt: 'document_start',
    },
  ],
};

type Inputs = { root: string; rules: string; allowlist: string; scripts: string; out: string };

// A complete set of build inputs in a scratch directory.
function inputs(options: { allowlist?: unknown; rules?: unknown; registry?: unknown; files?: Record<string, string> } = {}): Inputs {
  const root = scratch();
  const scripts = join(root, 'userscripts');
  mkdirSync(join(scripts, 'lib'), { recursive: true });
  const rules = join(root, 'rules.json');
  const allowlist = join(root, 'allowlist.json');
  writeFileSync(rules, JSON.stringify(options.rules ?? RULES, null, 2));
  writeFileSync(allowlist, JSON.stringify(options.allowlist ?? { version: 1, origins: [...ALLOWLIST.origins, SITE] }));
  if (options.registry !== null) {
    writeFileSync(join(scripts, 'userscripts.json'), JSON.stringify(options.registry ?? REGISTRY));
  }
  writeFileSync(join(scripts, 'lib', 'describe.js'), "export function describe(path) { return path.length > 1 ? 'en' : 'en-US'; }\n");
  const files = options.files ?? {
    'fixture-promo-focus.js': SCRIPT_SOURCE,
    'switched-off.js': 'export default function run() {}\n',
    'whatslip.com%2fevents%2f*.js': "export default function run({ document }) { document.title = 'site script ran'; }\n",
  };
  for (const [name, source] of Object.entries(files)) writeFileSync(join(scripts, name), source);
  return { root, rules, allowlist, scripts, out: join(root, 'out') };
}

function runBuild(args: string[], script = buildScript) {
  return spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
}

function build(input: Inputs, extra: string[] = [], out = input.out) {
  return runBuild(['--rules', input.rules, '--allowlist', input.allowlist, '--userscripts', input.scripts, '--outdir', out, ...extra]);
}

function listing(directory: string): string[] {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(directory.length + 1))
    .sort();
}

test('build: emits the core, one bundle per enabled user script, and build.json', () => {
  const input = inputs();
  const result = build(input);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(listing(input.out), [
    'build.json',
    'fixer.iife.js',
    'userscripts/fixture-promo-focus.iife.js',
    'userscripts/site-whatslip.com-2fevents-2f-.iife.js',
  ]);

  const manifest = JSON.parse(readFileSync(join(input.out, 'build.json'), 'utf8'));
  assert.deepEqual(Object.keys(manifest), ['coreHash', 'rulesHash', 'userscripts', 'esbuild']);
  assert.equal(manifest.coreHash, sha256(readFileSync(join(input.out, 'fixer.iife.js'))));
  assert.equal(manifest.rulesHash, sha256(canonical(RULES)));
  assert.equal(manifest.esbuild, '0.28.2');
  assert.deepEqual(
    manifest.userscripts.map((entry: Record<string, unknown>) => ({ ...entry, hash: typeof entry.hash })),
    [
      {
        id: 'fixture-promo-focus',
        hash: 'string',
        scope: { origin: ORIGIN, pathname: '/promo-overlay.html', frame: 'top' },
        runAt: 'document_idle',
      },
      {
        id: 'site-whatslip.com-2fevents-2f-',
        hash: 'string',
        scope: { origin: SITE, pathname: '/events/*', frame: 'top' },
        runAt: 'document_idle',
      },
    ],
  );
  assert.match(result.stdout, /core: .*fixer\.iife\.js, \d+ bytes, coreHash [0-9a-f]{64}/);
  assert.match(result.stdout, /rules: .*rules\.json, 1 valid, rulesHash [0-9a-f]{64}/);
  assert.match(result.stdout, /userscript: fixture-promo-focus \(registry, fixture-promo-focus\.js\)/);
  assert.match(result.stdout, /userscript: site-whatslip\.com-2fevents-2f- \(site, whatslip\.com%2fevents%2f\*\.js\) -> https:\/\/whatslip\.com\/events\/\*/);
});

test('build: rulesHash ignores key order and whitespace in the rules file', () => {
  const first = inputs();
  assert.equal(build(first).status, 0);
  const [rule] = RULES.rules;
  const reordered = { rules: [Object.fromEntries(Object.entries(rule).reverse())], version: 1 };
  const second = inputs({ rules: reordered });
  writeFileSync(second.rules, JSON.stringify(reordered));
  assert.equal(build(second).status, 0);
  const hash = (input: Inputs): string => JSON.parse(readFileSync(join(input.out, 'build.json'), 'utf8')).rulesHash;
  assert.equal(hash(second), hash(first));
});

test('build: every output is a classic script with no imports and no exports', () => {
  const input = inputs();
  assert.equal(build(input).status, 0);
  for (const file of listing(input.out).filter((name) => name.endsWith('.js'))) {
    const code = readFileSync(join(input.out, file), 'utf8');
    // A classic script that contained import or export would not compile.
    assert.doesNotThrow(() => new Script(code, { filename: file }), file);
    assert.match(code, /^\(\(\) => \{\n/, `${file} is one immediately invoked function`);
    assert.match(code, /\}\)\(\);\n$/, file);
    assert.doesNotMatch(code, /^\s*(?:import|export)\s/m, file);
    assert.doesNotMatch(code, /\brequire\(|\bimport\(/, file);
    assert.ok(/^[\x00-\x7f]*$/.test(code), `${file} is ASCII`);
  }
  // The core names no origin of its own: only the two XML namespaces it
  // compares against and the loopback journal address.
  const core = readFileSync(join(input.out, 'fixer.iife.js'), 'utf8');
  const named = new Set(core.match(/https?:\/\/[A-Za-z0-9.-]+/g));
  assert.deepEqual([...named].sort(), ['http://127.0.0.1', 'http://www.w3.org']);
});

test('build: two runs give identical bytes', () => {
  const input = inputs();
  const second = join(input.root, 'again');
  assert.equal(build(input).status, 0);
  assert.equal(build(input, [], second).status, 0);
  assert.equal(build(input).status, 0, 'and building over an existing output works');
  const files = listing(input.out);
  assert.deepEqual(listing(second), files);
  assert.equal(files.length, 4);
  for (const file of files) {
    assert.ok(readFileSync(join(input.out, file)).equals(readFileSync(join(second, file))), `${file} differs between runs`);
  }
});

test('build: a user-script hash is the digest of its bundle with the hash zeroed', () => {
  const input = inputs();
  assert.equal(build(input).status, 0);
  const manifest = JSON.parse(readFileSync(join(input.out, 'build.json'), 'utf8'));
  for (const { id, hash } of manifest.userscripts) {
    const text = readFileSync(join(input.out, 'userscripts', `${id}.iife.js`), 'utf8');
    assert.match(hash, /^[0-9a-f]{64}$/);
    assert.equal(text.split(hash).length, 2, `${id} carries its hash exactly once`);
    assert.equal(sha256(text.replace(hash, '0'.repeat(64))), hash, id);
  }
  const [first, second] = manifest.userscripts;
  assert.notEqual(first.hash, second.hash);
});

test('build: --no-userscripts emits none, site scripts included, and clears old ones', () => {
  const input = inputs();
  assert.equal(build(input).status, 0);
  assert.equal(listing(input.out).length, 4);
  const coreBefore = readFileSync(join(input.out, 'fixer.iife.js'));
  const result = build(input, ['--no-userscripts']);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(listing(input.out), ['build.json', 'fixer.iife.js']);
  assert.equal(existsSync(join(input.out, 'userscripts')), false);
  assert.deepEqual(JSON.parse(readFileSync(join(input.out, 'build.json'), 'utf8')).userscripts, []);
  assert.match(result.stdout, /userscripts: none \(--no-userscripts\)/);
  assert.ok(readFileSync(join(input.out, 'fixer.iife.js')).equals(coreBefore), 'the core does not depend on user scripts');

  // With the flag, even a directory that would fail validation is not read.
  const broken = inputs({ files: { 'not-allowlisted.example.js': 'export default function run() {}\n' }, registry: null });
  assert.equal(build(broken).status, 1);
  assert.equal(build(broken, ['--no-userscripts']).status, 0);
});

test('build: site scripts need no registry', () => {
  const input = inputs({
    registry: null,
    files: {
      'whatslip.com.js': 'export default function run() {}\n',
      '127.0.0.1%3a41731%2fpromo-overlay.html.js': 'export default function run() {}\n',
    },
  });
  const result = build(input);
  assert.equal(result.status, 0, result.stderr);
  const manifest = JSON.parse(readFileSync(join(input.out, 'build.json'), 'utf8'));
  assert.deepEqual(
    manifest.userscripts.map((entry: Record<string, unknown>) => [entry.id, entry.scope, entry.runAt]),
    [
      ['site-127.0.0.1-3a41731-2fpromo-overlay.html', { origin: ORIGIN, pathname: '/promo-overlay.html', frame: 'top' }, 'document_idle'],
      ['site-whatslip.com', { origin: SITE, pathname: '/*', frame: 'top' }, 'document_idle'],
    ],
  );
});

test('build: a site script off the allowlist fails the build and names the origin to add', () => {
  const input = inputs({ allowlist: ALLOWLIST });
  const allowlistBefore = readFileSync(input.allowlist, 'utf8');
  const result = build(input);
  assert.equal(result.status, 1);
  assert.match(
    result.stderr,
    /site script "whatslip\.com%2fevents%2f\*\.js": origin https:\/\/whatslip\.com is not on the allowlist; to enable this script add "https:\/\/whatslip\.com" to rules\/allowlist\.json/,
  );
  assert.match(result.stderr, /nothing was written/);
  assert.deepEqual(listing(input.out), [], 'nothing is written');
  assert.equal(readFileSync(input.allowlist, 'utf8'), allowlistBefore, 'the allowlist is never edited');
});

test('build: a malformed site-script name fails the build and names the file', () => {
  const cases: [string, RegExp][] = [
    ['*.whatslip.com.js', /site script "\*\.whatslip\.com\.js": the host must not contain "\*"/],
    ['whatslip.com%2f..%2fadmin.js', /site script "whatslip\.com%2f\.\.%2fadmin\.js": the pathname must not contain a "\.\." segment/],
    ['helper.js', /site script "helper\.js": origin https:\/\/helper is not on the allowlist/],
  ];
  for (const [file, why] of cases) {
    const input = inputs({ registry: null, files: { [file]: 'export default function run() {}\n' } });
    const result = build(input);
    assert.equal(result.status, 1, file);
    assert.match(result.stderr, why);
    assert.deepEqual(listing(input.out), []);
  }
});

test('build: an invalid rule, allowlist, or registry fails the build and writes nothing', () => {
  const cases: [string, Parameters<typeof inputs>[0], RegExp][] = [
    ['a bad rule', { rules: { version: 1, rules: [oddsRule({ patch: { role: 'tab' } })] } }, /rule "fixture-odds-cell": patch\.role is not an allowed role/],
    ['a rule file of the wrong shape', { rules: { version: 1, rules: {}, extra: 1 } }, /bundle has unknown key "extra"/],
    ['a wildcard allowlist', { allowlist: { version: 1, origins: ['https://*.example'] } }, /allowlist\.origins\[0\]/],
    [
      'a registry entry with a missing file',
      { registry: { version: 1, scripts: [{ ...REGISTRY.scripts[0], file: 'absent.js' }] }, files: {} },
      /registry script "fixture-promo-focus": script\.file "absent\.js" does not exist/,
    ],
  ];
  for (const [label, options, why] of cases) {
    const input = inputs(options);
    const result = build(input);
    assert.equal(result.status, 1, label);
    assert.match(result.stderr, why, label);
    assert.deepEqual(listing(input.out), [], label);
  }
});

test('build: a user script may import only local files in its own directory', () => {
  const sources: [string, string, RegExp][] = [
    ['a package', "import { JSDOM } from 'jsdom';\nexport default function run() { return JSDOM; }\n", /only relative local imports/],
    ['a remote module', "import helper from 'https://cdn.example/helper.js';\nexport default function run() { helper(); }\n", /only relative local imports/],
    ['a file outside the directory', "import '../rules.json';\nexport default function run() {}\n", /resolves outside/],
    ['no default export', 'export function run() {}\n', /No matching export|default/],
  ];
  for (const [label, source, why] of sources) {
    const input = inputs({ files: { 'fixture-promo-focus.js': source, 'switched-off.js': 'export default function run() {}\n' } });
    const result = build(input);
    assert.equal(result.status, 1, label);
    assert.match(result.stderr, /user script "fixture-promo-focus\.js"/, label);
    assert.match(result.stderr, why, label);
    assert.deepEqual(listing(input.out), [], label);
  }
});

// N4. The import check read the path as written, so a link inside the
// directory that pointed out of it was bundled.
test('build: a link inside the user-scripts directory that points outside it is refused', () => {
  const outside = join(scratch(), 'secret.js');
  writeFileSync(outside, "export const describe = () => 'SECRET-FROM-OUTSIDE';\n");

  // A helper that is a link to a file outside the directory.
  const helper = inputs();
  rmSync(join(helper.scripts, 'lib', 'describe.js'));
  symlinkSync(outside, join(helper.scripts, 'lib', 'describe.js'));
  const helperResult = build(helper);
  assert.equal(helperResult.status, 1);
  assert.match(helperResult.stderr, /user script "fixture-promo-focus\.js"/);
  assert.match(helperResult.stderr, /is a link to .*secret\.js, outside .*a bundled file must be inside it/);
  assert.deepEqual(listing(helper.out), [], 'nothing is written');

  // A registry script that is itself such a link.
  const direct = inputs();
  rmSync(join(direct.scripts, 'fixture-promo-focus.js'));
  symlinkSync(outside, join(direct.scripts, 'fixture-promo-focus.js'));
  const directResult = build(direct);
  assert.equal(directResult.status, 1);
  assert.deepEqual(listing(direct.out), []);

  // A link that stays inside the directory is still a local file.
  const inside = inputs();
  writeFileSync(join(inside.scripts, 'lib', 'real.js'), "export function describe() { return 'en'; }\n");
  rmSync(join(inside.scripts, 'lib', 'describe.js'));
  symlinkSync(join(inside.scripts, 'lib', 'real.js'), join(inside.scripts, 'lib', 'describe.js'));
  const insideResult = build(inside);
  assert.equal(insideResult.status, 0, insideResult.stderr);
  assert.ok(!readFileSync(join(inside.out, 'userscripts', 'fixture-promo-focus.iife.js'), 'utf8').includes('SECRET'));
});

// N4. A file the build left out was left out without a word.
test('build: every script-like file it does not use is named, with the reason', () => {
  const input = inputs();
  const outside = join(scratch(), 'elsewhere.js');
  writeFileSync(outside, 'export default function run() {}\n');
  symlinkSync(outside, join(input.scripts, 'whatslip.com%2flinked.js'));
  writeFileSync(join(input.scripts, 'whatslip.com%2fmodule.mjs'), 'export default function run() {}\n');
  writeFileSync(join(input.scripts, '.whatslip.com.js'), 'export default function run() {}\n');
  writeFileSync(join(input.scripts, 'notes.md'), 'not a script\n');
  mkdirSync(join(input.scripts, 'vendor.js'));
  // D-011 N4: these were skipped without a word.
  writeFileSync(join(input.scripts, 'whatslip.com%2fa.jsx'), 'export default function run() {}\n');
  writeFileSync(join(input.scripts, 'whatslip.com%2fold.js.bak'), 'export default function run() {}\n');
  mkdirSync(join(input.scripts, 'whatslip.com%2fdir.js'));
  mkdirSync(join(input.scripts, 'sub', 'deeper'), { recursive: true });
  writeFileSync(join(input.scripts, 'sub', 'whatslip.com%2fdeep.js'), 'export default function run() {}\n');
  writeFileSync(join(input.scripts, 'sub', 'deeper', 'helper.ts'), 'export {};\n');
  // What scripts import and their tests are not scripts, and are not named.
  mkdirSync(join(input.scripts, 'lib'), { recursive: true });
  mkdirSync(join(input.scripts, 'test'), { recursive: true });
  writeFileSync(join(input.scripts, 'lib', 'helper.js'), 'export const x = 1;\n');
  writeFileSync(join(input.scripts, 'test', 'helper.test.mjs'), 'export {};\n');

  const result = build(input);
  assert.equal(result.status, 0, result.stderr);
  const skipped = result.stdout.split('\n').filter((line) => line.startsWith('userscripts: skipped'));
  const SUBDIRECTORY = 'it is in a subdirectory, and only files at the top level are built';
  assert.deepEqual(skipped, [
    'userscripts: skipped ".whatslip.com.js": its name starts with a dot',
    `userscripts: skipped "sub/deeper/helper.ts": ${SUBDIRECTORY}`,
    `userscripts: skipped "sub/whatslip.com%2fdeep.js": ${SUBDIRECTORY}`,
    'userscripts: skipped "vendor.js": it is a directory, and a script is one file',
    'userscripts: skipped "whatslip.com%2fa.jsx": a site script must end with ".js", and no registry entry names this file',
    'userscripts: skipped "whatslip.com%2fdir.js": it is a directory, and a script is one file',
    'userscripts: skipped "whatslip.com%2flinked.js": it is a symbolic link, and a link is never followed',
    'userscripts: skipped "whatslip.com%2fmodule.mjs": a site script must end with ".js", and no registry entry names this file',
    'userscripts: skipped "whatslip.com%2fold.js.bak": a site script must end with ".js", and no registry entry names this file',
  ]);
  // None of them was built, and the scripts that are used are not listed.
  assert.deepEqual(listing(join(input.out, 'userscripts')), [
    'fixture-promo-focus.iife.js',
    'site-whatslip.com-2fevents-2f-.iife.js',
  ]);

  // With nothing left out, nothing is said.
  const clean = build(inputs());
  assert.equal(clean.status, 0);
  assert.equal(clean.stdout.includes('skipped'), false);
});

// N4. Two spellings of one scope used to build as two scripts on one page.
test('build: site-script names that are a second spelling of a scope fail the build', () => {
  const script = 'export default function run() {}\n';
  const cases: [string, Record<string, string>, RegExp][] = [
    ['an encoded host letter', { '%77hatslip.com.js': script }, /site script "%77hatslip\.com\.js": the host may use "%" only as %3a/],
    ['an encoded *', { 'whatslip.com%2f%2a.js': script }, /site script "whatslip\.com%2f%2a\.js": a "\*" is written as it is/],
    ['a trailing encoded space', { 'whatslip.com%2fadmin%20.js': script }, /site script "whatslip\.com%2fadmin%20\.js": the pathname may use "%" only/],
    [
      'two names for one scope',
      { 'whatslip.com.js': script, 'whatslip.com%2f*.js': script },
      /site script "whatslip\.com\.js": its scope https:\/\/whatslip\.com\/\* is already the scope of site script "whatslip\.com%2f\*\.js"/,
    ],
  ];
  for (const [label, files, why] of cases) {
    const input = inputs({ registry: null, files });
    const result = build(input);
    assert.equal(result.status, 1, label);
    assert.match(result.stderr, why, label);
    assert.deepEqual(listing(input.out), [], label);
  }
  // D-011 N4: upper case is a second spelling too, and so is a site script
  // for the scope of a registry script.
  const more: [string, Record<string, string>, unknown, RegExp][] = [
    ['an upper-case host', { 'WhatSlip.com.js': script }, null, /site script "WhatSlip\.com\.js": the host is written in lower case/],
    ['an upper-case escape', { 'whatslip.com%2Fb.js': script }, null, /site script "whatslip\.com%2Fb\.js": an escape is written in lower case/],
    [
      'a site script for the scope of a registry script',
      {
        'fixture-promo-focus.js': SCRIPT_SOURCE,
        'switched-off.js': script,
        '127.0.0.1%3a41731%2fpromo-overlay.html.js': script,
      },
      undefined,
      /site script "127\.0\.0\.1%3a41731%2fpromo-overlay\.html\.js": its scope http:\/\/127\.0\.0\.1:41731\/promo-overlay\.html is already the scope of registry script "fixture-promo-focus"/,
    ],
  ];
  for (const [label, files, registry, why] of more) {
    const input = inputs({ registry, files });
    const result = build(input);
    assert.equal(result.status, 1, label);
    assert.match(result.stderr, why, label);
    assert.deepEqual(listing(input.out), [], label);
  }
});

// N3. With no allowlist a loopback rule used to validate; now no rule does.
test('build: a rule for a loopback origin that is not on the allowlist fails the build', () => {
  const offList = inputs({ allowlist: { version: 1, origins: [SITE] }, registry: null, files: {} });
  const result = build(offList);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /rule "fixture-odds-cell": scope origin is not on the allowlist/);
  assert.deepEqual(listing(offList.out), []);
});

test('build: an input named on the command line must exist; a bad flag is an error', () => {
  const input = inputs();
  const missing = runBuild(['--rules', join(input.root, 'nope.json'), '--outdir', input.out]);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /rules file .*nope\.json does not exist/);
  assert.equal(runBuild(['--userscripts', join(input.root, 'nope'), '--outdir', input.out]).status, 1);
  assert.equal(runBuild(['--allowlist', join(input.root, 'nope.json'), '--outdir', input.out]).status, 1);
  assert.equal(runBuild(['--rules']).status, 1);
  assert.equal(runBuild(['--watch']).status, 1);
  assert.deepEqual(listing(input.out), []);
});

test('build: with no default inputs it builds the core alone and says so', () => {
  // A copy of the core in a directory that has no ../rules and no ../userscripts.
  const root = scratch();
  const copy = join(root, 'core');
  mkdirSync(copy);
  cpSync(join(coreRoot, 'src'), join(copy, 'src'), { recursive: true });
  cpSync(buildScript, join(copy, 'build.mjs'));
  symlinkSync(join(coreRoot, 'node_modules'), join(copy, 'node_modules'), 'dir');

  const result = runBuild([], join(copy, 'build.mjs'));
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /rules: none found; built the core alone/);
  assert.match(result.stdout, /allowlist: none found; no rule and no user script can validate without one/);
  assert.match(result.stdout, /userscripts: no directory found; none built/);
  assert.deepEqual(listing(join(copy, 'dist')), ['build.json', 'fixer.iife.js']);
  const manifest = JSON.parse(readFileSync(join(copy, 'dist', 'build.json'), 'utf8'));
  assert.equal(manifest.rulesHash, null);
  assert.deepEqual(manifest.userscripts, []);

  // The core bundle does not depend on where it was built or on its inputs.
  const input = inputs();
  assert.equal(build(input).status, 0);
  assert.equal(manifest.coreHash, JSON.parse(readFileSync(join(input.out, 'build.json'), 'utf8')).coreHash);
});

// Events captured inside a jsdom realm, copied into plain objects of this one.
function plain(captured: Parameters<typeof received>[0]): any[] {
  return JSON.parse(JSON.stringify(received(captured)));
}

function load(url: string, body: string): JSDOM {
  return new JSDOM(`<!doctype html><html><head><title>t</title></head><body>${body}</body></html>`, {
    url,
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
}

test('build: the built core runs as a classic script and repairs the page', async () => {
  const input = inputs();
  assert.equal(build(input).status, 0);
  const code = readFileSync(join(input.out, 'fixer.iife.js'), 'utf8');

  for (const adapter of ['wkwebview', 'webextension'] as const) {
    const dom = load(`${ORIGIN}/odds-cell.html?token=abc`, '<div data-testid="odds-home">2.10</div>');
    const win: any = dom.window;
    const captured = installHost(win, adapter, { namespace: 'chrome' });
    let clicks = 0;
    const cell = dom.window.document.querySelector('[data-testid="odds-home"]') as HTMLElement;
    cell.addEventListener('click', () => {
      clicks += 1;
    });
    const globalsBefore = Object.getOwnPropertyNames(win).sort();
    win[BOOTSTRAP_KEY] = { adapter, bundle: RULES, allowlist: ALLOWLIST, build: BUILD };

    assert.equal(win.eval(code), undefined, 'the bundle evaluates to nothing');
    await sleep(60);

    assert.equal(cell.getAttribute('role'), 'button');
    assert.equal(cell.getAttribute('aria-label'), 'Home win, 2.10');
    assert.equal(cell.getAttribute('tabindex'), '0');
    cell.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    assert.equal(clicks, 0, 'the key is decided after it has been dispatched');
    cell.dispatchEvent(new win.KeyboardEvent('keyup', { key: 'Enter', bubbles: true, cancelable: true }));
    assert.equal(clicks, 0, 'and decided after its keyup has been dispatched, too');
    await sleep(20);
    assert.equal(clicks, 1);
    assert.deepEqual(Object.getOwnPropertyNames(win).sort(), globalsBefore, 'the bundle leaves no global behind');
    assert.deepEqual(
      plain(captured).map((event) => [event.kind, event.path, event.ruleId]),
      [
        ['ready', '/odds-cell.html', undefined],
        ['applied', '/odds-cell.html', 'fixture-odds-cell'],
      ],
    );
    assert.deepEqual(plain(captured)[0].build, BUILD);

    // Evaluating the bundle again, with no bootstrap, does nothing.
    const count = plain(captured).length;
    win.eval(code);
    await sleep(20);
    assert.equal(plain(captured).length, count);
  }
});

test('build: the built core never throws into the page', () => {
  const input = inputs();
  assert.equal(build(input).status, 0);
  const code = readFileSync(join(input.out, 'fixer.iife.js'), 'utf8');
  for (const bootstrap of [undefined, null, 'x', {}, { adapter: 'wkwebview' }, { adapter: 'webextension', bundle: 7 }]) {
    const dom = load(`${ORIGIN}/odds-cell.html`, '<div data-testid="odds-home">2.10</div>');
    const win: any = dom.window;
    const before = dom.window.document.documentElement.outerHTML;
    if (bootstrap !== undefined) win[BOOTSTRAP_KEY] = bootstrap;
    assert.doesNotThrow(() => win.eval(code), JSON.stringify(bootstrap));
    assert.equal(dom.window.document.documentElement.outerHTML, before);
    assert.equal(BOOTSTRAP_KEY in win, false);
  }
});

test('build: a built user script runs behind the gate and reports its build hash', async () => {
  const input = inputs();
  assert.equal(build(input).status, 0);
  const manifest = JSON.parse(readFileSync(join(input.out, 'build.json'), 'utf8'));
  const [registered, site] = manifest.userscripts;
  const registeredCode = readFileSync(join(input.out, 'userscripts', `${registered.id}.iife.js`), 'utf8');
  const siteCode = readFileSync(join(input.out, 'userscripts', `${site.id}.iife.js`), 'utf8');

  for (const adapter of ['wkwebview', 'webextension'] as const) {
    const dom = load(`${ORIGIN}/promo-overlay.html?offer=1`, '<main></main>');
    const win: any = dom.window;
    const captured = installHost(win, adapter);
    win.eval(registeredCode);
    await sleep(320);
    assert.equal(dom.window.document.documentElement.getAttribute('lang'), 'en', 'the script and its local import ran');
    assert.deepEqual(
      plain(captured).map(({ t, ...rest }) => rest),
      [
        { v: 1, kind: 'userscript-ran', origin: ORIGIN, path: '/promo-overlay.html', scriptId: registered.id, hash: registered.hash },
        {
          v: 1,
          kind: 'applied',
          origin: ORIGIN,
          path: '/promo-overlay.html',
          matchCount: 1,
          attrs: ['tabindex'],
          scriptId: registered.id,
          hash: registered.hash,
        },
      ],
    );

    win.history.pushState({}, '', '/odds-cell.html');
    win.dispatchEvent(new win.PopStateEvent('popstate'));
    assert.equal(dom.window.document.documentElement.getAttribute('lang'), null, 'the script saw its signal abort');
    assert.deepEqual(plain(captured).map((event) => event.kind), ['userscript-ran', 'applied', 'scope-left']);
    if (adapter === 'webextension') {
      assert.deepEqual([...new Set(captured.beacons.map((beacon) => beacon.url))], [`${ORIGIN}/__journal/fixer`]);
    }
  }

  // Out of scope, the same bundle does nothing at all.
  const elsewhere = load(`${ORIGIN}/odds-cell.html`, '<main></main>');
  const elsewhereCaptured = installHost(elsewhere.window, 'wkwebview');
  (elsewhere.window as any).eval(registeredCode);
  await sleep(320);
  assert.deepEqual(elsewhereCaptured.posted, []);
  assert.equal(elsewhere.window.document.documentElement.getAttribute('lang'), null);

  // With no host to report to, it does not run.
  const hostless = load(`${ORIGIN}/promo-overlay.html`, '<main></main>');
  (hostless.window as any).eval(registeredCode);
  await sleep(320);
  assert.equal(hostless.window.document.documentElement.getAttribute('lang'), null);

  // The site script follows its file-name scope.
  const runs: [string, boolean][] = [
    [`${SITE}/events/42`, true],
    [`${SITE}/events/`, true],
    [`${SITE}/promo`, false],
    ['https://whatslip.com.evil.example/events/42', false],
    ['https://other.example/events/42', false],
    ['http://whatslip.com/events/42', false],
  ];
  for (const [url, expected] of runs) {
    const dom = load(url, '<main></main>');
    const captured = installHost(dom.window, 'webextension');
    (dom.window as any).eval(siteCode);
    await sleep(320);
    assert.equal(dom.window.document.title === 'site script ran', expected, url);
    assert.deepEqual(
      plain(captured).map((event) => [event.kind, event.scriptId, event.hash]),
      expected ? [['userscript-ran', site.id, site.hash]] : [],
      url,
    );
    assert.deepEqual(captured.beacons, [], 'an https page never gets a beacon');
  }
});
