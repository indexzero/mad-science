import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  EXCEPTIONS, PRODUCT_ROOTS, RULES, SKIPPED, STATIC_CHECKERS, TREE_RULES, commentOnlyLines, isCheckerPath,
  isHostPatternFile, isProductOnly, isTestPath, isTextSource, listFiles, scanFile, scanText, walkTree,
} from '../check-forbidden.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(here, '../check-forbidden.mjs');
const REPO = path.resolve(here, '../..');
const PLANTED = path.join(here, 'fixtures/forbidden/planted');
const CLEAN = path.join(here, 'fixtures/forbidden/clean');

// Every violation each planted tree must report, as file:line. A planted
// tree holds violations of its own rule only, so any other rule firing on
// it, or any line missing, fails the test.
//
// Planted dependency manifests are named planted-package.json and
// planted-pnpm-lock.yaml so that no dependency scanner mistakes them for this
// repository's real dependencies. The rules do not look at the file name;
// the scanText tests below use the real names.
const EXPECTED = {
  'WK-PAGE-WORLD': [
    'app/Sources/Kit/PageWorldInjector.swift:9',
    'app/Sources/Kit/PageWorldInjector.swift:13',
    'app/Tests/PageWorldTests.swift:6',
  ],
  'WK-IMPLICIT-PAGE-WORLD': [
    'app/Sources/Kit/ImplicitWorld.swift:7',
    'app/Sources/Kit/ImplicitWorld.swift:11',
    'app/Sources/Kit/ImplicitWorld.swift:12',
  ],
  'EXT-MAIN-WORLD': [
    'browser-adapters/webext/manifest.template.json:9',
    'core/src/inject.ts:2',
  ],
  'SAFARI-DO-JAVASCRIPT': [
    'probe/Sources/Kit/TabTitle.swift:6',
    'probe/Tests/TabTitleTests.swift:5',
    'scripts/poke.sh:2',
  ],
  'UA-OVERRIDE': [
    'app/Sources/Kit/SafariLookalike.swift:5',
    'app/Sources/Kit/SafariLookalike.swift:6',
    'app/Tests/UserAgentTests.swift:12',
    'scripts/launch-chrome.sh:2',
  ],
  'NET-URLPROTOCOL': [
    'app/Sources/Kit/Interceptor.swift:3',
    'app/Sources/Kit/Interceptor.swift:8',
  ],
  'NET-PROXY': [
    'app/Sources/Kit/ProxySetup.swift:7',
    'browser-adapters/webext/manifest.template.json:5',
    'scripts/launch.sh:2',
    'scripts/launch.sh:3',
  ],
  'NET-CONTENT-RULES': ['app/Sources/Kit/Blocker.swift:3'],
  'EXT-NET-INTERCEPT': [
    'browser-adapters/webext/manifest.template.json:5',
    'browser-adapters/webext/service-worker.js:1',
  ],
  'NET-FETCH-EVENT': ['browser-adapters/webext/service-worker.js:1'],
  'NET-WRAP-FETCH': ['core/src/wrap.ts:1', 'core/src/wrap.ts:2'],
  'NET-WRAP-XHR': ['core/src/xhr.ts:1', 'core/src/xhr.ts:2'],
  'DRV-CDP': [
    'browser-adapters/webext/manifest.template.json:5',
    'browser-adapters/webext/service-worker.js:1',
    'scripts/launch-chrome.sh:2',
  ],
  'DRV-SAFARIDRIVER': ['scripts/enable.sh:2'],
  'DRV-WEBDRIVER': [
    'browser-adapters/planted-package.json:5',
    'browser-adapters/tests/drive.mjs:1',
  ],
  'DRV-PUPPETEER': [
    'browser-adapters/planted-package.json:5',
    'browser-adapters/tests/launch.mjs:1',
  ],
  'DRV-PLAYWRIGHT': [
    'browser-adapters/planted-pnpm-lock.yaml:5',
    'browser-adapters/tests/launch.mjs:1',
  ],
  'JS-EVAL': ['core/src/run.ts:2', 'userscripts/run.js:1', 'userscripts/run.js:2'],
  'JS-NEW-FUNCTION': ['core/src/compile.ts:2'],
  'JS-REMOTE-CODE': ['fixtures/pages/remote.html:5', 'userscripts/remote.js:1'],
  'HOST-WILDCARD': [
    'browser-adapters/webext/manifest.template.json:5',
    'browser-adapters/webext/manifest.template.json:7',
    'rules/allowlist.json:1',
    'rules/live.rules.json:6',
  ],
  'HTTP-IMPERSONATION': ['scripts/fetch-page.sh:2', 'scripts/planted-package.json:5'],
};

function run(...args) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
}

/** Parses `file:line: RULE-ID: reason` lines from the checker's output. */
function parseHits(stdout) {
  const hits = [];
  for (const line of stdout.split('\n')) {
    const match = /^(\S.*?):(\d+): ([A-Z][A-Z-]+): (.+)$/.exec(line);
    if (match) hits.push({ where: `${match[1]}:${match[2]}`, rule: match[3], reason: match[4] });
  }
  return hits;
}

const rulesOf = (hits) => [...new Set(hits.map((hit) => hit.rule))].sort();

// --- the rule table ------------------------------------------------------------

test('every rule has a unique ID and a one-line reason', () => {
  const ids = RULES.map((rule) => rule.id);
  assert.equal(new Set(ids).size, ids.length, 'rule IDs must be unique');
  for (const rule of RULES) {
    assert.match(rule.id, /^[A-Z]+(?:-[A-Z]+)+$/);
    assert.equal(typeof rule.reason, 'string');
    assert.ok(rule.reason.length > 20, `${rule.id} needs a real reason`);
    assert.equal(rule.reason.includes('\n'), false, `${rule.id} reason must be one line`);
    for (const pattern of [...(rule.anywhere ?? []), ...(rule.product ?? [])]) {
      assert.equal(pattern.global || pattern.sticky, false, `${rule.id} patterns must be stateless`);
    }
  }
});

test('every rule has a planted fixture, and every planted directory names a rule', () => {
  const directories = readdirSync(PLANTED, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  assert.deepEqual(directories, RULES.map((rule) => rule.id).sort());
  assert.deepEqual(Object.keys(EXPECTED).sort(), directories);
});

for (const rule of RULES) {
  test(`${rule.id} fails on its planted fixture, with file:line and its reason`, () => {
    const result = run('--root', path.join(PLANTED, rule.id));
    assert.equal(result.status, 1, result.stdout + result.stderr);
    const hits = parseHits(result.stdout);
    assert.deepEqual(rulesOf(hits), [rule.id], 'only this rule may fire on its planted tree');
    assert.deepEqual(hits.map((hit) => hit.where).sort(), [...EXPECTED[rule.id]].sort());
    for (const hit of hits) assert.equal(hit.reason, rule.reason);
    assert.match(result.stdout, new RegExp(`check-forbidden: FAIL: ${hits.length} violation\\(s\\)`));
  });
}

// --- clean trees ---------------------------------------------------------------

test('the near-miss tree passes: calls, reads, look-alikes, comments, and test data', () => {
  const result = run('--root', CLEAN);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /check-forbidden: OK: \d+ file\(s\) checked against \d+ rules, no violation/);
});

test('the real tree is clean', () => {
  const result = run();
  assert.equal(result.status, 0, `the repository holds a forbidden mechanism:\n${result.stdout}${result.stderr}`);
  assert.match(result.stdout, /check-forbidden: OK: /);
});

// --- what is skipped -------------------------------------------------------------

test('the real walk skips exactly the documented paths and reads the product', () => {
  const files = listFiles(REPO);
  const under = (prefix) => files.filter((file) => file === prefix || file.startsWith(`${prefix}/`));
  for (const skipped of ['var', 'stage', 'hack', 'docs', '.git']) {
    assert.deepEqual(under(skipped), [], `${skipped} must be skipped`);
  }
  assert.equal(files.some((file) => file.split('/').includes('node_modules')), false);
  // Generated output is skipped where this repository generates it, and
  // nowhere else: a directory that is merely called dist is read.
  assert.deepEqual(under('core/dist'), []);
  assert.deepEqual(under('browser-adapters/dist'), []);
  assert.ok(files.includes('scripts/test/fixtures/assemble/ok/core/dist/fixer.iife.js'));
  assert.equal(files.some((file) => file.includes('.xcodeproj/')), false);
  assert.equal(files.some((file) => file.endsWith('.md')), false);
  assert.equal(files.includes('scripts/check-forbidden.mjs'), false);
  assert.equal(files.includes('scripts/test/check-forbidden.test.mjs'), false);
  assert.deepEqual(under('scripts/test/fixtures/forbidden/planted'), []);

  // Product code and configuration are read.
  for (const expected of [
    'project.yml',
    'scripts/verify.sh',
    'scripts/run.sh',
    'scripts/assemble.mjs',
    'app/Sources/Kit/WebViewFactory.swift',
    'app/Tests/A11yHarnessTests.swift',
  ]) {
    assert.ok(files.includes(expected), `${expected} must be checked`);
  }
  // The near-miss tree is ordinary checked content.
  assert.ok(under('scripts/test/fixtures/forbidden/clean').length > 0);
});

test('a violation is reported outside a skipped path and ignored inside one', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'a11y-forbidden-'));
  try {
    const violation = "import puppeteer from 'puppeteer';\n";
    const skipped = [
      'var/x.mjs', 'stage/1/x.mjs', 'hack/x.mjs', 'docs/x.mjs', '.git/x.mjs',
      'pkg/node_modules/x/index.mjs', 'core/dist/x.mjs', 'App.xcodeproj/x.mjs', 'README.md',
      'scripts/check-forbidden.mjs', 'scripts/test/check-forbidden.test.mjs',
      'scripts/test/fixtures/forbidden/planted/X/x.mjs',
    ];
    for (const relative of skipped) {
      mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
      writeFileSync(path.join(root, relative), violation);
    }
    assert.equal(run('--root', root).status, 0, 'skipped paths must not be read');

    // The same text one level away from a root-anchored skip is read.
    const read = ['core/var/x.mjs', 'core/docs/x.mjs', 'scripts/other.mjs', 'scripts/test/fixtures/forbidden/clean/x.mjs'];
    for (const relative of read) {
      mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
      writeFileSync(path.join(root, relative), violation);
    }
    const result = run('--root', root);
    assert.equal(result.status, 1);
    assert.deepEqual(parseHits(result.stdout).map((hit) => hit.where).sort(), read.map((file) => `${file}:1`).sort());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the skip list names every path the task allows and gives each a reason', () => {
  assert.deepEqual(Object.keys(SKIPPED.directoryNames).sort(), ['.git', 'node_modules']);
  assert.deepEqual(Object.keys(SKIPPED.rootPaths).sort(), [
    'browser-adapters/dist', 'core/dist', 'docs', 'hack', 'scripts/check-forbidden.mjs',
    'scripts/test/check-forbidden.test.mjs', 'scripts/test/fixtures/forbidden/planted', 'stage', 'var',
  ]);
  assert.deepEqual(Object.keys(SKIPPED.directorySuffixes), ['.xcodeproj']);
  assert.deepEqual(Object.keys(SKIPPED.fileSuffixes), ['.md']);
  for (const group of Object.values(SKIPPED)) {
    for (const reason of Object.values(group)) assert.ok(reason.length > 10);
  }
});

// --- reading a file ---------------------------------------------------------------

const idsIn = (relative, text) => [...new Set(scanText(relative, text).map((hit) => hit.rule))].sort();

test('a comment-only line is not code; code after a comment on the same line is', () => {
  assert.deepEqual(idsIn('core/src/a.ts', '// never eval(source)\n'), []);
  assert.deepEqual(idsIn('core/src/a.ts', '/* never eval(source) */\n'), []);
  assert.deepEqual(idsIn('core/src/a.ts', '/**\n * never eval(source)\n */\n'), []);
  assert.deepEqual(idsIn('scripts/a.sh', '# never safaridriver --enable\n'), []);
  assert.deepEqual(idsIn('fixtures/pages/a.html', '<!-- <script src="https://cdn.example/x.js"></script> -->\n'), []);

  assert.deepEqual(idsIn('core/src/a.ts', 'const x = eval(source); // sorry\n'), ['JS-EVAL']);
  assert.deepEqual(idsIn('core/src/a.ts', '/* fine */ eval(source);\n'), ['JS-EVAL']);
  assert.deepEqual(idsIn('core/src/a.ts', ' */ eval(source);\n'), ['JS-EVAL']);
  assert.deepEqual(idsIn('scripts/a.sh', 'safaridriver --enable # needed\n'), ['DRV-SAFARIDRIVER']);
  // JSON has no comments, so nothing in it is exempt.
  assert.deepEqual(idsIn('browser-adapters/webext/manifest.json', '// "permissions": ["debugger"]\n'), ['DRV-CDP']);
});

test('test code may name a forbidden thing as data but may not use it', () => {
  // Named as data in a test: allowed.
  assert.deepEqual(idsIn('fixtures/server/test/server.test.mjs', "const event = { adapter: 'webdriver' };\n"), []);
  assert.deepEqual(idsIn('core/test/schema.test.ts', "const banned = ['eval(', 'new Function('];\n"), []);
  assert.deepEqual(idsIn('core/test/schema.test.ts', "const rule = { host: '*.sportsbook.example' };\n"), []);
  assert.deepEqual(idsIn('core/test/support/dom.ts', 'window.fetch = async () => new Response();\n'), []);
  assert.deepEqual(idsIn('app/Tests/ShellTests.swift', 'XCTAssertNil(configuration.applicationNameForUserAgent)\n'), []);
  assert.deepEqual(idsIn('app/Tests/ShellTests.swift', 'XCTAssertNotEqual(world, WKContentWorld.page)\n'), []);

  // The same names in product code: refused.
  assert.deepEqual(idsIn('fixtures/server/server.mjs', "const event = { adapter: 'webdriver' };\n"), ['DRV-WEBDRIVER']);
  assert.deepEqual(idsIn('core/src/schema.ts', "const banned = ['eval(', 'new Function('];\n"), ['JS-EVAL', 'JS-NEW-FUNCTION']);
  assert.deepEqual(idsIn('core/src/net.ts', 'window.fetch = async () => new Response();\n'), ['NET-WRAP-FETCH']);
  assert.deepEqual(idsIn('app/Sources/Kit/Shell.swift', 'let name = configuration.applicationNameForUserAgent\n'), ['UA-OVERRIDE']);
  assert.deepEqual(idsIn('app/Sources/Kit/Shell.swift', 'let page = WKContentWorld.page\n'), ['WK-PAGE-WORLD']);

  // Used in a test: refused there too.
  assert.deepEqual(idsIn('core/test/e2e.test.ts', "import { chromium } from 'playwright';\n"), ['DRV-PLAYWRIGHT']);
  assert.deepEqual(idsIn('core/test/e2e.test.ts', "const puppeteer = require('puppeteer-core');\n"), ['DRV-PUPPETEER']);
  assert.deepEqual(idsIn('core/test/e2e.test.ts', "const driver = await import('selenium-webdriver');\n"), ['DRV-WEBDRIVER']);
  assert.deepEqual(idsIn('core/test/e2e.test.ts', "spawn('/usr/bin/safaridriver', ['-p', '4444']);\n"), ['DRV-SAFARIDRIVER']);
  assert.deepEqual(idsIn('core/test/e2e.test.ts', 'chrome.debugger.sendCommand(target, "Runtime.enable");\n'), ['DRV-CDP']);
  assert.deepEqual(idsIn('app/Tests/ShellTests.swift', 'webView.customUserAgent = "Safari"\n'), ['UA-OVERRIDE']);
  assert.deepEqual(idsIn('app/Tests/ShellTests.swift', 'final class Stub: URLProtocol {}\n'), ['NET-URLPROTOCOL']);
  assert.deepEqual(idsIn('app/Tests/ShellTests.swift', 'controller.add(handler, contentWorld: .page, name: "fixer")\n'), ['WK-PAGE-WORLD']);
  assert.deepEqual(idsIn('core/test/e2e.test.ts', "import { gotScraping } from 'got-scraping';\n"), ['HTTP-IMPERSONATION']);
});

test('isTestPath recognises test directories and test file names only', () => {
  for (const file of [
    'core/test/schema.test.ts', 'core/test/support/dom.ts', 'fixtures/server/test-support/mini-dom.mjs',
    'app/Tests/A11yHarnessTests.swift', 'probe/Tests/LivePolicyTests.swift', 'pkg/__tests__/a.js',
    'pkg/tests/a.py', 'pkg/a.test.mjs', 'pkg/a.spec.tsx', 'pkg/Tests/ThingTests.swift', 'pkg/Tests/Support/Stub.swift',
  ]) {
    assert.equal(isTestPath(file), true, file);
  }
  for (const file of [
    'core/src/core.ts', 'scripts/verify.sh', 'fixtures/pages/odds-cell.html', 'fixtures/server/server.mjs',
    'app/Sources/Kit/FixerHost.swift', 'core/src/latest.ts', 'core/src/contest/a.ts', 'core/src/testing.ts',
  ]) {
    assert.equal(isTestPath(file), false, file);
  }
});

test('a file is not test code because of its name or a directory name inside shipped source', () => {
  // A Swift file is test code only under a Tests directory.
  for (const file of [
    'app/Sources/Kit/HitTest.swift', 'app/Sources/Kit/LatencyTests.swift', 'pkg/ThingTests.swift',
    'pkg/ThingTest.swift', 'pkg/test/Thing.swift', 'app/Sources/Tests/Thing.swift',
  ]) {
    assert.equal(isTestPath(file), false, file);
  }
  // Nothing under a product root is test code, whatever it is called.
  assert.deepEqual([...PRODUCT_ROOTS], ['app/Sources/', 'probe/Sources/', 'core/src/', 'browser-adapters/webext/', 'fixtures/pages/']);
  for (const file of [
    'browser-adapters/webext/tests/patterns.js', 'browser-adapters/webext/test-support/inject.js',
    'browser-adapters/webext/content.test.js', 'core/src/test/double.ts', 'core/src/scope.spec.ts',
    'fixtures/pages/test/odds.js', 'probe/Sources/Kit/__tests__/a.js',
  ]) {
    assert.equal(isTestPath(file), false, file);
  }

  // So the product rules stay on for them.
  assert.deepEqual(idsIn('browser-adapters/webext/tests/patterns.js', 'export const matches = ["*://*/*"];\n'), ['HOST-WILDCARD']);
  assert.deepEqual(
    idsIn('browser-adapters/webext/test-support/inject.js', 'chrome.scripting.executeScript({ target, world: "MAIN", func });\n'),
    ['EXT-MAIN-WORLD']);
  assert.deepEqual(idsIn('core/src/test/double.ts', 'window.fetch = async () => new Response();\n'), ['NET-WRAP-FETCH']);
  assert.deepEqual(
    idsIn('app/Sources/Kit/HitTest.swift', 'import WebKit\nlet ua = webView.customUserAgent\n'),
    ['UA-OVERRIDE']);
  assert.deepEqual(idsIn('app/Sources/Kit/HitTest.swift', 'config.applicationNameForUserAgent.map { print($0) }\n'), ['UA-OVERRIDE']);
});

test('another static checker may name what it refuses, but may not use it', () => {
  // The checkers are listed by exact path, each with a reason, and each exists.
  assert.deepEqual(Object.keys(STATIC_CHECKERS).sort(), [
    'browser-adapters/safari/check.mjs', 'core/scripts/check-portability.mjs', 'scripts/lib/check-test-host.mjs',
  ]);
  for (const [file, reason] of Object.entries(STATIC_CHECKERS)) {
    assert.equal(isCheckerPath(file), true, file);
    assert.ok(reason.length > 10, file);
    assert.ok(existsSync(path.join(REPO, file)), `${file} is listed as a checker but does not exist`);
  }
  // A file is not a checker because it is called check-something.
  for (const file of [
    'core/src/checkout.ts', 'core/src/checker.ts', 'browser-adapters/build.mjs', 'scripts/recheck.mjs',
    'scripts/check-forbidden.sh', 'core/src/check/core.ts',
    'browser-adapters/chrome/check-origin.mjs', 'browser-adapters/check-manifest.mjs',
    'browser-adapters/webext/check.js', 'browser-adapters/webext/check-debug.js', 'tools/check_manifest.js',
    'tools/check.ts', 'elsewhere/core/scripts/check-portability.mjs', 'check.mjs',
  ]) {
    assert.equal(isCheckerPath(file), false, file);
  }
  assert.deepEqual(idsIn('browser-adapters/chrome/check-origin.mjs', 'export const run = (code) => eval(code);\n'), ['JS-EVAL']);
  assert.deepEqual(idsIn('browser-adapters/webext/check.js', 'export const f = new Function("return 1");\n'), ['JS-NEW-FUNCTION']);
  assert.deepEqual(idsIn('browser-adapters/check-manifest.mjs', 'export const matches = ["<all_urls>"];\n'), ['HOST-WILDCARD']);
  assert.deepEqual(
    idsIn('browser-adapters/webext/check-debug.js', 'const d = chrome.debugger; const attach = d.attach;\n'),
    ['DRV-CDP']);

  const checker = 'browser-adapters/safari/check.mjs';
  assert.deepEqual(idsIn(checker, "const refusedPermissions = ['debugger', 'webRequest', 'proxy'];\n"), []);
  assert.deepEqual(idsIn(checker, "if (pattern === '<all_urls>' || pattern.startsWith('*://')) fail(pattern);\n"), []);
  assert.deepEqual(idsIn(checker, "const refused = [/\\beval\\s*\\(/, 'new Function(', 'puppeteer'];\n"), []);
  // The same lines in the generator the checker guards are refused.
  assert.deepEqual(idsIn('browser-adapters/build.mjs', "const permissions = ['debugger'];\n"), ['DRV-CDP']);
  assert.deepEqual(idsIn('browser-adapters/build.mjs', "const matches = ['<all_urls>'];\n"), ['HOST-WILDCARD']);
  // A checker that uses a forbidden mechanism is refused like anything else.
  assert.deepEqual(idsIn(checker, "import puppeteer from 'puppeteer';\n"), ['DRV-PUPPETEER']);
  assert.deepEqual(idsIn(checker, "spawnSync('safaridriver', ['--enable']);\n"), ['DRV-SAFARIDRIVER']);
  assert.deepEqual(idsIn(checker, "self.addEventListener('fetch', handler);\n"), ['NET-FETCH-EVENT']);
});

test('wildcard hosts are refused in manifests, generators, rules, and the allowlist', () => {
  for (const file of [
    'rules/fixtures.rules.json', 'rules/allowlist.json', 'userscripts/userscripts.json',
    'browser-adapters/webext/manifest.template.json', 'browser-adapters/build.mjs', 'app/manifest.json',
  ]) {
    assert.equal(isHostPatternFile(file), true, file);
  }
  assert.equal(isHostPatternFile('browser-adapters/test/manifest.test.mjs'), false);
  assert.equal(isHostPatternFile('core/src/scope.ts'), false);

  const manifest = 'browser-adapters/webext/manifest.template.json';
  for (const pattern of [
    '<all_urls>', '*://*/*', '*://sportsbook.example/*', 'https://*/*', 'https://*.sportsbook.example/*',
    'https://sportsbook.*/*', 'http://127.0.0.1:*/*', 'http://*:41731/*',
  ]) {
    assert.deepEqual(idsIn(manifest, `  "matches": ["${pattern}"]\n`), ['HOST-WILDCARD'], pattern);
  }
  // A path wildcard after an exact host is the narrowest pattern there is.
  for (const pattern of ['http://127.0.0.1/*', 'http://localhost/*', 'https://sportsbook.example/*', 'https://sportsbook.example/event/*']) {
    assert.deepEqual(idsIn(manifest, `  "matches": ["${pattern}"]\n`), [], pattern);
  }
  assert.deepEqual(idsIn('rules/live.rules.json', '  "scope": { "scheme": "https", "host": "*" }\n'), ['HOST-WILDCARD']);
  assert.deepEqual(idsIn('rules/live.rules.json', '  "scope": { "scheme": "https", "host": "*.example" }\n'), ['HOST-WILDCARD']);
  assert.deepEqual(idsIn('rules/allowlist.json', '{ "version": 1, "origins": ["*"] }\n'), ['HOST-WILDCARD']);
  assert.deepEqual(idsIn('rules/live.rules.json', '  "scope": { "host": "sportsbook.example", "pathname": "/event/*" }\n'), []);
  assert.deepEqual(idsIn('browser-adapters/build.mjs', "const hosts = { origin: '*.sportsbook.example' };\n"), ['HOST-WILDCARD']);
});

test('fetch and XMLHttpRequest may be called and named, never wrapped or assigned', () => {
  const file = 'fixtures/pages/sportsbook.js';
  for (const line of [
    "fetch('/api/slip/add', { method: 'POST' });",
    "const response = await fetch(url);",
    "if (entry.initiatorType === 'fetch') count += 1;",
    "const supported = typeof window.fetch === 'function';",
    'const request = new XMLHttpRequest();',
    "const kinds = ['fetch', 'xmlhttprequest'];",
    'items.map((fetch) => fetch.id);',
  ]) {
    assert.deepEqual(idsIn(file, `${line}\n`), [], line);
  }
  for (const line of [
    'window.fetch = wrapped;',
    'globalThis.fetch = wrapped;',
    "self['fetch'] = wrapped;",
    'fetch = wrapped;',
    'const fetch = wrapped;',
    'const original = fetch;',
    'const original = globalThis.fetch;',
    'const bound = fetch.bind(window);',
    "Object.defineProperty(window, 'fetch', { value: wrapped });",
    'window.fetch = new Proxy(window.fetch, handler);',
  ]) {
    assert.deepEqual(idsIn(file, `${line}\n`), ['NET-WRAP-FETCH'], line);
  }
  for (const line of [
    'window.XMLHttpRequest = Wrapped;',
    "window['XMLHttpRequest'] = Wrapped;",
    'XMLHttpRequest.prototype.send = patched;',
    'class Wrapped extends XMLHttpRequest {}',
    'const Original = window.XMLHttpRequest;',
    "Object.defineProperty(window, 'XMLHttpRequest', { value: Wrapped });",
  ]) {
    assert.deepEqual(idsIn(file, `${line}\n`), ['NET-WRAP-XHR'], line);
  }
});

test('eval and the Function constructor are refused in every spelling, and look-alikes pass', () => {
  const file = 'core/src/core.ts';
  for (const line of ['eval(text);', 'window.eval(text);', '(0, eval)(text);', "globalThis['eval'](text);", 'setTimeout("tick()", 5);']) {
    assert.deepEqual(idsIn(file, `${line}\n`), ['JS-EVAL'], line);
  }
  for (const line of ['new Function(text);', 'const f = Function("return 1");', 'new Function;']) {
    assert.deepEqual(idsIn(file, `${line}\n`), ['JS-NEW-FUNCTION'], line);
  }
  for (const line of [
    'evaluate(rule);', 'const evaluation = reevaluate(scope);', "typeof handler === 'function';",
    'function run() {}', 'setTimeout(() => tick(), 5);', 'retrieval(text);',
  ]) {
    assert.deepEqual(idsIn(file, `${line}\n`), [], line);
  }
});

test('a WebKit call must name its content world', () => {
  const file = 'app/Sources/Kit/WebViewFactory.swift';
  const header = 'import WebKit\n';
  const ok = [
    'let s = WKUserScript(source: a, injectionTime: .atDocumentStart, forMainFrameOnly: false, in: world)',
    'let s = WKUserScript(\n    source: a,\n    injectionTime: .atDocumentStart,\n    forMainFrameOnly: false,\n    in: world)',
    'controller.add(handler, contentWorld: world, name: "fixer")',
    'webView.evaluateJavaScript("1", in: nil, in: world) { _ in }',
    'try await webView.callAsyncJavaScript("return 1", arguments: [:], in: nil, contentWorld: world)',
    'let s = WKUserScript(source: "a(\\"b\\")", injectionTime: .atDocumentEnd, forMainFrameOnly: true, in: world)',
    'items.add(item)',
  ];
  for (const code of ok) assert.deepEqual(idsIn(file, `${header}${code}\n`), [], code);

  const bad = [
    'let s = WKUserScript(source: a, injectionTime: .atDocumentStart, forMainFrameOnly: false)',
    'let s = WKUserScript(\n    source: a,\n    injectionTime: .atDocumentStart,\n    forMainFrameOnly: false)',
    'controller.add(handler, name: "fixer")',
    'webView.evaluateJavaScript("document.title")',
    'webView.evaluateJavaScript("document.title", completionHandler: nil)',
    'controller.addScriptMessageHandler(handler, name: "fixer")',
    'let s = WKUserScript(source: "(in: world)", injectionTime: .atDocumentEnd, forMainFrameOnly: true)',
  ];
  for (const code of bad) assert.deepEqual(idsIn(file, `${header}${code}\n`), ['WK-IMPLICIT-PAGE-WORLD'], code);

  // The reported line is where the call starts.
  const hits = scanText(file, `${header}\nlet s = WKUserScript(\n    source: a,\n    forMainFrameOnly: false)\n`);
  assert.deepEqual(hits.map((hit) => hit.line), [3]);
});

test('page-world, user-agent, proxy, and interception spellings are refused', () => {
  const swift = 'app/Sources/Kit/WebViewFactory.swift';
  const header = 'import WebKit\n';
  for (const code of [
    'controller.add(handler, contentWorld: .page, name: "fixer")',
    'let world: WKContentWorld = .page',
    'let world = WKContentWorld.page',
    'install(script, .page)',
  ]) {
    assert.deepEqual(idsIn(swift, `${header}${code}\n`), ['WK-PAGE-WORLD'], code);
  }
  assert.deepEqual(idsIn(swift, `${header}Text("x").accessibilityIdentifier("shell.page")\n`), []);
  assert.deepEqual(idsIn(swift, `${header}let next = model.page(after: current)\n`), []);

  assert.deepEqual(idsIn(swift, 'webView.setValue("Safari", forKey: "customUserAgent")\n'), ['UA-OVERRIDE']);
  assert.deepEqual(idsIn('scripts/open-chrome.sh', 'open -a "Google Chrome" --args --user-agent=Safari\n'), ['UA-OVERRIDE']);
  assert.deepEqual(idsIn('core/src/a.ts', "Object.defineProperty(navigator, 'userAgent', { get: () => 'Safari' });\n"), ['UA-OVERRIDE']);
  assert.deepEqual(idsIn('scripts/get.mjs', "const headers = { 'User-Agent': 'Mozilla/5.0 Safari' };\n"), ['UA-OVERRIDE']);
  assert.deepEqual(idsIn('core/src/a.ts', 'const agent = String(scope.navigator.userAgent);\n'), []);

  assert.deepEqual(idsIn(swift, 'configuration.connectionProxyDictionary = [:]\n'), ['NET-PROXY']);
  assert.deepEqual(idsIn('scripts/a.sh', 'networksetup -setwebproxy Wi-Fi 127.0.0.1 8080\n'), ['NET-PROXY']);
  assert.deepEqual(idsIn('scripts/a.sh', 'https_proxy=http://127.0.0.1:8080 curl -s http://127.0.0.1:41731/\n'), ['NET-PROXY']);
  assert.deepEqual(idsIn('browser-adapters/webext/service-worker.js', 'chrome.proxy.settings.set({ value: config });\n'), ['NET-PROXY']);
  assert.deepEqual(idsIn('core/src/a.ts', 'const view = new Proxy(target, handler);\n'), []);
  assert.deepEqual(idsIn('core/pnpm-lock.yaml', '  https-proxy-agent@7.0.6:\n'), []);

  assert.deepEqual(idsIn('browser-adapters/webext/manifest.template.json', '  "permissions": ["webRequestBlocking"]\n'), ['EXT-NET-INTERCEPT']);
  assert.deepEqual(idsIn('browser-adapters/webext/service-worker.js', 'self.onfetch = handle;\n'), ['NET-FETCH-EVENT']);
  assert.deepEqual(idsIn('browser-adapters/webext/content.js', "chrome.scripting.executeScript({ world: 'MAIN', func });\n"), ['EXT-MAIN-WORLD']);
  assert.deepEqual(idsIn('scripts/a.sh', 'open -a "Google Chrome" --args --remote-debugging-pipe\n'), ['DRV-CDP']);
  assert.deepEqual(idsIn('scripts/a.sh', 'chromedriver --port=9515\n'), ['DRV-WEBDRIVER']);
  assert.deepEqual(idsIn('scripts/requirements.txt', 'curl_cffi==0.7.0\n'), ['HTTP-IMPERSONATION']);
  assert.deepEqual(idsIn('scripts/package.json', '    "puppeteer-extra-plugin-stealth": "2.11.2"\n'), ['DRV-PUPPETEER', 'HTTP-IMPERSONATION']);

  // Dependency manifests and lockfiles under their real names.
  assert.deepEqual(idsIn('browser-adapters/package.json', '    "puppeteer": "24.0.0"\n'), ['DRV-PUPPETEER']);
  assert.deepEqual(idsIn('browser-adapters/package.json', '    "selenium-webdriver": "4.0.0"\n'), ['DRV-WEBDRIVER']);
  assert.deepEqual(idsIn('browser-adapters/package.json', '    "got-scraping": "4.0.0"\n'), ['HTTP-IMPERSONATION']);
  assert.deepEqual(idsIn('browser-adapters/pnpm-lock.yaml', '  playwright@1.50.0:\n'), ['DRV-PLAYWRIGHT']);
  assert.deepEqual(idsIn('browser-adapters/pnpm-lock.yaml', '  playwright-core@1.50.0:\n'), ['DRV-PLAYWRIGHT']);
  assert.deepEqual(idsIn('core/pnpm-lock.yaml', '  jsdom@31.0.1:\n'), []);
});

// --- uses inside test code --------------------------------------------------------

test('test code may not use a debugging, driver, or user-agent mechanism', () => {
  const uses = [
    ['scripts/test/e2e.test.mjs', "spawn(chrome, ['--remote-debugging-port=9222', '--user-data-dir=' + dir]);", 'DRV-CDP'],
    ['scripts/test/e2e.test.mjs', 'const args = ["--remote-debugging-pipe"];', 'DRV-CDP'],
    ['scripts/test/e2e.test.mjs', 'const args = [`--remote-debugging-address=${host}`];', 'DRV-CDP'],
    ['browser-adapters/test/cdp.test.mjs', 'const ws = new WebSocket(JSON.parse(body).webSocketDebuggerUrl);', 'DRV-CDP'],
    ['browser-adapters/test/cdp.test.mjs', "const address = target['webSocketDebuggerUrl'];", 'DRV-CDP'],
    ['scripts/test/safari.test.mjs', "execSync('safaridriver --enable');", 'DRV-SAFARIDRIVER'],
    ['scripts/test/safari.test.mjs', "execSync('/usr/bin/safaridriver -p 4444 &');", 'DRV-SAFARIDRIVER'],
    ['browser-adapters/test/launch.test.mjs', "spawn(chrome, ['--user-agent=Mozilla/5.0 (X11; Linux x86_64)']);", 'UA-OVERRIDE'],
    ['app/Tests/LoaderTests.swift', 'request.setValue("Mozilla/5.0", forHTTPHeaderField: "User-Agent")', 'UA-OVERRIDE'],
    ['fixtures/server/test/client.test.mjs', "headers['User-Agent'] = 'Mozilla/5.0';", 'UA-OVERRIDE'],
    ['fixtures/server/test/client.test.mjs', "request.headers.set('user-agent', 'Mozilla/5.0');", 'UA-OVERRIDE'],
    ['scripts/test/poke.test.mjs', "execSync(`osascript -e 'tell application \"Safari\" to do JavaScript \"1\" in document 1'`);", 'SAFARI-DO-JAVASCRIPT'],
  ];
  for (const [file, line, rule] of uses) {
    assert.equal(isTestPath(file), true, file);
    assert.deepEqual(idsIn(file, `${line}\n`), [rule], line);
  }

  // Naming the same things as data stays allowed in a test.
  const mentions = [
    "const banned = ['--load-extension', '--remote-debugging', '--user-agent', '--headless'];",
    "assert.doesNotMatch(script, /--remote-debugging-(?:port|pipe)/);",
    "['a URL followed by a switch', 'http://127.0.0.1:41731/ --remote-debugging-port=9222', /whitespace/],",
    "assert.equal(Object.hasOwn(target, 'webSocketDebuggerUrl'), false);",
    "const refused = ['webSocketDebuggerUrl', 'DevToolsActivePort'];",
    "assert.equal(request.headers['user-agent'], undefined);",
    "const sent = { 'user-agent': 'x' };",
    "assert.doesNotMatch(script, /safaridriver/);",
  ];
  for (const line of mentions) assert.deepEqual(idsIn('browser-adapters/test/launch-origin.test.mjs', `${line}\n`), [], line);
});

test('the rules that look at product code only are exactly the ones named', () => {
  // In test code these cannot be told from data a test plants to prove a
  // refusal, and the task scopes eval and the Function constructor to product
  // code. Making another rule product-only has to be done here on purpose.
  assert.deepEqual(RULES.filter(isProductOnly).map((rule) => rule.id).sort(), [
    'EXT-MAIN-WORLD', 'EXT-NET-INTERCEPT', 'HOST-WILDCARD', 'JS-EVAL', 'JS-NEW-FUNCTION', 'JS-REMOTE-CODE',
    'NET-WRAP-FETCH', 'NET-WRAP-XHR',
  ]);
  // A product-only rule is still on in every product file, checkers aside.
  assert.deepEqual(idsIn('scripts/lib/helper.mjs', 'export const run = (code) => eval(code);\n'), ['JS-EVAL']);
  assert.deepEqual(idsIn('scripts/test/support/run.mjs', 'export const run = (code) => eval(code);\n'), []);
});

// --- spellings ------------------------------------------------------------------------

test('a user-agent request header is refused however it is set', () => {
  const swift = 'app/Sources/Kit/Loader.swift';
  assert.deepEqual(idsIn(swift, 'request.setValue("Mozilla/5.0 (Windows NT 10.0)", forHTTPHeaderField: "User-Agent")\n'), ['UA-OVERRIDE']);
  assert.deepEqual(idsIn(swift, 'request.addValue(agent, forHTTPHeaderField: "user-agent")\n'), ['UA-OVERRIDE']);
  const script = 'browser-adapters/webext/net.js';
  assert.deepEqual(idsIn(script, "headers['User-Agent'] = 'Mozilla/5.0';\n"), ['UA-OVERRIDE']);
  assert.deepEqual(idsIn(script, "headers.set('User-Agent', 'Mozilla/5.0');\n"), ['UA-OVERRIDE']);
  assert.deepEqual(idsIn(script, 'headers.append("user-agent", agent);\n'), ['UA-OVERRIDE']);
  assert.deepEqual(idsIn(script, "xhr.setRequestHeader('User-Agent', agent);\n"), ['UA-OVERRIDE']);
  assert.deepEqual(idsIn('scripts/get.sh', "curl -s -H 'User-Agent: Mozilla/5.0' http://127.0.0.1:41731/\n"), ['UA-OVERRIDE']);
  // Other headers, and reading the header, are not this.
  assert.deepEqual(idsIn(swift, 'request.setValue("application/json", forHTTPHeaderField: "Accept")\n'), []);
  assert.deepEqual(idsIn(script, "headers.set('Accept', 'application/json');\n"), []);
  assert.deepEqual(idsIn('fixtures/server/server.mjs', "const agent = request.headers['x-request-id'];\n"), []);
});

test('AppleScript do JavaScript is refused in every file, with one reviewed exception', () => {
  assert.deepEqual(
    idsIn('scripts/poke.sh', "osascript -e 'tell application \"Safari\" to do JavaScript \"document.title\" in document 1'\n"),
    ['SAFARI-DO-JAVASCRIPT']);
  assert.deepEqual(idsIn('probe/Sources/Kit/Tab.swift', '  do JavaScript "document.title" in current tab of front window\n'), ['SAFARI-DO-JAVASCRIPT']);
  assert.deepEqual(idsIn('scripts/a.sh', '# never: do JavaScript\n'), []);

  // The exception is one exact line in one file.
  assert.equal(EXCEPTIONS.length, 1);
  const [entry] = EXCEPTIONS;
  assert.equal(entry.rule, 'SAFARI-DO-JAVASCRIPT');
  assert.ok(entry.reason.length > 20);
  const excused = scanFile(entry.file, `let source = """\n  ${entry.line}\n"""\n`);
  assert.deepEqual(excused.hits, []);
  assert.deepEqual(excused.excepted.map((hit) => `${hit.file}:${hit.line}: ${hit.rule}`), [`${entry.file}:2: ${entry.rule}`]);
  // The same line in another file, or another line in that file, is refused.
  assert.deepEqual(idsIn('probe/Sources/CLI/Other.swift', `  ${entry.line}\n`), [entry.rule]);
  assert.deepEqual(idsIn(entry.file, '  do JavaScript "document.title" in current tab of front window\n'), [entry.rule]);
  assert.deepEqual(idsIn(entry.file, `  ${entry.line}; do JavaScript "document.cookie" in document 1\n`), [entry.rule]);
  // An exception excuses its own rule only.
  assert.deepEqual(idsIn(entry.file, 'webView.customUserAgent = "Safari"\n'), ['UA-OVERRIDE']);
});

test('the run names each reviewed exception it applied', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'a11y-forbidden-'));
  try {
    const [entry] = EXCEPTIONS;
    mkdirSync(path.dirname(path.join(root, entry.file)), { recursive: true });
    writeFileSync(path.join(root, entry.file), `let source = """\n  ${entry.line}\n"""\n`);
    const result = run('--root', root);
    assert.equal(result.status, 0, result.stdout);
    assert.ok(result.stdout.includes(`check-forbidden: reviewed exception: ${entry.file}:2: ${entry.rule}`), result.stdout);
    assert.match(result.stdout, /no violation, 1 reviewed exception\(s\)/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('an inline handler or a javascript: URL written from the isolated world is refused', () => {
  const content = 'browser-adapters/webext/content.js';
  assert.deepEqual(idsIn(content, "document.documentElement.setAttribute('onclick', 'window.__x = 1');\n"), ['EXT-MAIN-WORLD']);
  assert.deepEqual(idsIn('core/src/core.ts', 'element.setAttribute("onkeydown", handler);\n'), ['EXT-MAIN-WORLD']);
  assert.deepEqual(idsIn(content, "location.href = 'javascript:void(window.__x = 1)';\n"), ['EXT-MAIN-WORLD']);
  assert.deepEqual(idsIn('userscripts/close-promo.js', "link.href = `javascript:close()`;\n"), ['EXT-MAIN-WORLD']);
  // Ordinary attribute writes, and a page's own inline code, are not this.
  assert.deepEqual(idsIn('core/src/core.ts', "element.setAttribute('aria-label', label);\n"), []);
  assert.deepEqual(idsIn('userscripts/close-promo.js', "page.setAttribute('inert', '');\n"), []);
  assert.deepEqual(idsIn('core/src/core.ts', "const once = { capture: true, once: true };\n"), []);
  assert.deepEqual(idsIn('fixtures/pages/sportsbook.js', "cell.setAttribute('onclick', 'add()');\n"), []);
});

test('a file-scheme pattern with a wildcard is refused as a host pattern', () => {
  const manifest = 'browser-adapters/webext/manifest.json';
  assert.deepEqual(idsIn(manifest, '{ "host_permissions": ["file:///*"] }\n'), ['HOST-WILDCARD']);
  assert.deepEqual(idsIn(manifest, '{ "host_permissions": ["file://*/*"] }\n'), ['HOST-WILDCARD']);
  assert.deepEqual(idsIn('browser-adapters/build.mjs', "const patterns = ['FILE:///Users/*'];\n"), ['HOST-WILDCARD']);
  assert.deepEqual(idsIn('browser-adapters/build.mjs', "if (url.protocol === 'file:') fail('file scheme');\n"), []);
});

test('a line that starts with "*" is a comment only inside a block comment', () => {
  const file = 'browser-adapters/webext/content.js';
  // A continuation line of an expression is code.
  assert.deepEqual(idsIn(file, 'const y = 2\n  * eval(code);\n'), ['JS-EVAL']);
  assert.deepEqual(scanText(file, 'const y = 2\n  * eval(code);\n').map((hit) => hit.line), [2]);
  assert.deepEqual(idsIn(file, 'run();\n* eval(code);\n'), ['JS-EVAL']);
  // Inside a block comment that opened at the start of a line it is a comment.
  assert.deepEqual(idsIn(file, '/**\n * never eval(source)\n */\nrun();\n'), []);
  assert.deepEqual(idsIn(file, '/*\n * never eval(source)\n */ eval(code);\n'), ['JS-EVAL']);
  // After the block closes, a starred line is code again.
  assert.deepEqual(idsIn(file, '/**\n * note\n */\nconst y = 2\n  * eval(code);\n'), ['JS-EVAL']);
  // Prose in a block comment without the leading star is checked: when in doubt, a line is code.
  assert.deepEqual(idsIn(file, '/*\n   never eval(source)\n*/\n'), ['JS-EVAL']);
  // A block comment that opens after code is not followed.
  assert.deepEqual(idsIn(file, 'run(); /* a note\n * eval(source)\n */\n'), ['JS-EVAL']);

  assert.deepEqual(commentOnlyLines(['/**', ' * a', ' */', 'x', ' * b'], 'slash'), [true, true, true, false, false]);
  assert.deepEqual(commentOnlyLines(['/* a */', '/* a */ x', '// c', ' */ x'], 'slash'), [true, false, true, false]);
  assert.deepEqual(commentOnlyLines(['# a', 'x # b'], 'hash'), [true, false]);
  assert.deepEqual(commentOnlyLines(['* a', '// b'], 'none'), [false, false]);
});

// --- files the walk used to drop -----------------------------------------------------------

/** Writes a scratch tree, runs the checker on it, and removes it. */
function withTree(build, check) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'a11y-forbidden-'));
  try {
    const write = (relative, content) => {
      mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
      writeFileSync(path.join(root, relative), content);
    };
    build({ root, write });
    check(run('--root', root), root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('a source file with a NUL byte is reported, named, and still checked', () => {
  withTree(({ write }) => {
    write('README.txt', 'scratch\n');
    write('browser-adapters/webext/content.js', 'const pad = "\u0000";\nconst run = (code) => eval(code);\n');
  }, (result) => {
    assert.equal(result.status, 1, result.stdout);
    const hits = parseHits(result.stdout);
    assert.deepEqual(hits.map((hit) => `${hit.where} ${hit.rule}`).sort(), [
      'browser-adapters/webext/content.js:1 TREE-UNREADABLE-SOURCE',
      'browser-adapters/webext/content.js:2 JS-EVAL',
    ]);
    assert.doesNotMatch(result.stdout, /binary file\(s\) not read/);
  });
  for (const name of ['a.js', 'a.mjs', 'a.ts', 'a.json', 'a.swift', 'a.sh', 'a.html', 'a.yml', 'Info.plist', 'a.h']) {
    assert.equal(isTextSource(name), true, name);
  }
  for (const name of ['default.profraw', 'shot.png', 'icon.icns', 'archive.zip', 'Makefile']) {
    assert.equal(isTextSource(name), false, name);
  }
});

test('a binary file that is not source is not read, and is named', () => {
  withTree(({ write }) => {
    write('scripts/ok.mjs', 'export const one = 1;\n');
    write('assets/shot.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x00, 0x00, 0x0d]));
    write('default.profraw', Buffer.from([0x81, 0x00, 0x00, 0x00]));
  }, (result) => {
    assert.equal(result.status, 0, result.stdout);
    assert.ok(result.stdout.includes('check-forbidden: not read (binary): assets/shot.png'), result.stdout);
    assert.ok(result.stdout.includes('check-forbidden: not read (binary): default.profraw'), result.stdout);
    assert.match(result.stdout, /check-forbidden: OK: 1 file\(s\) checked against \d+ rules, no violation, 2 binary file\(s\) not read/);
  });
});

test('a symbolic link to a file is read through, and one that cannot be is a violation', () => {
  withTree(({ root, write }) => {
    // The target lives under a skipped path, so only the link can reveal it.
    write('var/real-content.js', 'const run = (code) => eval(code);\n');
    write('var/tree/inner.js', 'export const one = 1;\n');
    mkdirSync(path.join(root, 'browser-adapters/chrome'), { recursive: true });
    symlinkSync('../../var/real-content.js', path.join(root, 'browser-adapters/chrome/content.js'));
    symlinkSync('../../var/tree', path.join(root, 'browser-adapters/chrome/vendor'));
    symlinkSync('../../var/missing.js', path.join(root, 'browser-adapters/chrome/gone.js'));
    // A link at a skipped path is skipped like the directory it stands for.
    symlinkSync('var', path.join(root, 'stage'));
  }, (result, root) => {
    assert.equal(result.status, 1, result.stdout);
    const hits = parseHits(result.stdout);
    assert.deepEqual(hits.map((hit) => `${hit.where} ${hit.rule}`).sort(), [
      'browser-adapters/chrome/content.js:1 JS-EVAL',
      'browser-adapters/chrome/gone.js:1 TREE-SYMLINK',
      'browser-adapters/chrome/vendor:1 TREE-SYMLINK',
    ]);
    assert.match(result.stdout, /symbolic link: it points at a directory/);
    assert.match(result.stdout, /symbolic link: it points at nothing that can be read/);
    const walked = walkTree(root);
    assert.deepEqual(walked.files, ['browser-adapters/chrome/content.js']);
    assert.deepEqual(walked.unfollowed.map((link) => link.relative), ['browser-adapters/chrome/gone.js', 'browser-adapters/chrome/vendor']);
  });
});

test('a directory called dist is read unless it is generated output of this repository', () => {
  withTree(({ write }) => {
    write('browser-adapters/webext/dist/manifest.json', '{ "host_permissions": ["<all_urls>"] }\n');
    write('core/src/dist/patch.ts', 'window.fetch = wrapped;\n');
    write('scripts/dist/run.mjs', "import puppeteer from 'puppeteer';\n");
    // The two generated directories stay skipped.
    write('core/dist/fixer.iife.js', 'window.fetch = wrapped;\n');
    write('browser-adapters/dist/chrome/manifest.json', '{ "host_permissions": ["<all_urls>"] }\n');
  }, (result) => {
    assert.equal(result.status, 1, result.stdout);
    assert.deepEqual(parseHits(result.stdout).map((hit) => `${hit.where} ${hit.rule}`).sort(), [
      'browser-adapters/webext/dist/manifest.json:1 HOST-WILDCARD',
      'core/src/dist/patch.ts:1 NET-WRAP-FETCH',
      'scripts/dist/run.mjs:1 DRV-PUPPETEER',
    ]);
  });
});

test('nothing in the reviewed scratch tree is passed over in silence', () => {
  // The tree that used to report "OK: 1 file(s) checked ... 1 binary file(s) not read".
  withTree(({ root, write }) => {
    write('README.txt', 'scratch tree\n');
    write('browser-adapters/webext/content.js', 'const pad = "\u0000";\nconst run = (code) => eval(code);\n');
    write('var/real-content.js', 'const run = (code) => eval(code);\n');
    mkdirSync(path.join(root, 'browser-adapters/chrome'), { recursive: true });
    symlinkSync('../../var/real-content.js', path.join(root, 'browser-adapters/chrome/content.js'));
    write('browser-adapters/webext/dist/manifest.json', '{ "host_permissions": ["<all_urls>"] }\n');
    write('core/src/dist/patch.ts', 'window.fetch = wrapped;\n');
  }, (result) => {
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stdout, /check-forbidden: FAIL: 5 violation\(s\) in 4 file\(s\) \(5 file\(s\) checked/);
  });
});

// --- command line -----------------------------------------------------------------

test('--list-rules prints every rule ID with its reason, and the skipped paths', () => {
  const result = run('--list-rules');
  assert.equal(result.status, 0);
  for (const rule of [...RULES, ...TREE_RULES]) assert.ok(result.stdout.includes(`${rule.id}\t${rule.reason}`), rule.id);
  for (const skipped of [
    'var', 'node_modules/', 'core/dist', 'browser-adapters/dist', '.git/', 'stage', 'hack', 'docs',
    'scripts/check-forbidden.mjs',
  ]) {
    assert.ok(result.stdout.includes(skipped), skipped);
  }
  // What narrows or widens a rule is printed too: nothing is exempt in silence.
  for (const root of PRODUCT_ROOTS) assert.ok(result.stdout.includes(`  ${root}`), root);
  for (const file of Object.keys(STATIC_CHECKERS)) assert.ok(result.stdout.includes(`  ${file}\t`), file);
  for (const entry of EXCEPTIONS) assert.ok(result.stdout.includes(`  ${entry.file}\t${entry.rule}\t${entry.line}\t`), entry.file);
  for (const rule of RULES) {
    assert.equal(result.stdout.includes(`${rule.id}\t${rule.reason}\t(product code only)`), isProductOnly(rule), rule.id);
  }
});

test('an unknown argument is a usage error', () => {
  for (const args of [['--bogus'], ['extra'], ['--root']]) {
    const result = run(...args);
    assert.equal(result.status, 64, args.join(' '));
    assert.match(result.stderr, /usage: node scripts\/check-forbidden\.mjs/);
  }
});

test('an unreadable root fails instead of passing', () => {
  const result = run('--root', path.join(os.tmpdir(), 'a11y-forbidden-does-not-exist'));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /cannot read/);
});
