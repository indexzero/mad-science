import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { findTestHosts } from '../lib/check-test-host.mjs';
import { findPackageScript } from '../lib/package-script.mjs';
import { countNodeTests, countXCTests } from '../lib/test-count.mjs';
import { HOSTED_PROJECT, HOSTLESS_PROJECT } from './support/sandbox.mjs';

const lib = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../lib');
const scratch = mkdtempSync(path.join(os.tmpdir(), 'a11y-lib-'));
test.after(() => rmSync(scratch, { recursive: true, force: true }));

function file(name, content) {
  const target = path.join(scratch, name);
  writeFileSync(target, content);
  return target;
}

const node = (script, ...args) => spawnSync(process.execPath, [path.join(lib, script), ...args], { encoding: 'utf8' });

// --- check-test-host -------------------------------------------------------------

test('findTestHosts finds nothing in a hostless project', () => {
  assert.deepEqual(findTestHosts(HOSTLESS_PROJECT), []);
  // BUNDLE_LOADER = "$(TEST_HOST)" is not a definition of TEST_HOST.
  assert.ok(HOSTLESS_PROJECT.includes('BUNDLE_LOADER = "$(TEST_HOST)";'));
});

test('findTestHosts reports every non-empty TEST_HOST with its line', () => {
  const hosts = findTestHosts(HOSTED_PROJECT);
  assert.equal(hosts.length, 1);
  assert.equal(hosts[0].value, '$(BUILT_PRODUCTS_DIR)/A11yHarness.app/Contents/MacOS/A11yHarness');
  assert.equal(HOSTED_PROJECT.split('\n')[hosts[0].line - 1].includes('TEST_HOST = "$(BUILT_PRODUCTS_DIR)'), true);
});

test('findTestHosts reads quoted, unquoted, and conditional settings, and ignores empty ones', () => {
  assert.deepEqual(findTestHosts('\t\t\t\tTEST_HOST = "";\n'), []);
  assert.deepEqual(findTestHosts('\t\t\t\tTEST_HOST = "   ";\n'), []);
  assert.deepEqual(findTestHosts('\t\t\t\tTEST_HOST = A11yHarness;\n'), [{ line: 1, value: 'A11yHarness' }]);
  assert.deepEqual(
    findTestHosts('x\n\t\t\t\t"TEST_HOST[sdk=macosx*]" = "$(BUILT_PRODUCTS_DIR)/App.app/Contents/MacOS/App";\n'),
    [{ line: 2, value: '$(BUILT_PRODUCTS_DIR)/App.app/Contents/MacOS/App' }]);
  assert.deepEqual(findTestHosts('\t\t\t\tUI_TEST_HOST_NAME = App;\n'), []);
  assert.deepEqual(findTestHosts('\t\t\t\tBUNDLE_LOADER = "$(TEST_HOST)";\n'), []);
});

test('check-test-host exits 0 for a hostless project and 1 for a hosted one', () => {
  const hostless = node('check-test-host.mjs', file('hostless.pbxproj', HOSTLESS_PROJECT));
  assert.equal(hostless.status, 0, hostless.stderr);
  assert.match(hostless.stdout, /check-test-host: OK/);

  const hostedFile = file('hosted.pbxproj', HOSTED_PROJECT);
  const hosted = node('check-test-host.mjs', hostedFile);
  assert.equal(hosted.status, 1);
  assert.match(hosted.stderr, new RegExp(`hosted\\.pbxproj:\\d+: TEST_HOST = \\$\\(BUILT_PRODUCTS_DIR\\)`));
  assert.match(hosted.stderr, /the unit tests must stay hostless/);
});

test('check-test-host fails when the project is missing or is not a project file', () => {
  const missing = node('check-test-host.mjs', path.join(scratch, 'absent.pbxproj'));
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /cannot read/);

  // An empty or truncated file must not pass as "no test host found".
  const empty = node('check-test-host.mjs', file('empty.pbxproj', ''));
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /is not an Xcode project file/);

  assert.equal(node('check-test-host.mjs', 'a', 'b').status, 64);
});

// --- package-script ---------------------------------------------------------------

test('findPackageScript returns the first candidate the package defines', () => {
  const manifest = file('package.json', JSON.stringify({
    scripts: { 'build:chrome': 'node build.mjs --target chrome', test: 'node --test', blank: '  ' },
  }));
  assert.equal(findPackageScript(manifest, ['build:chrome']), 'build:chrome');
  assert.equal(findPackageScript(manifest, ['check:safari', 'test']), 'test');
  assert.equal(findPackageScript(manifest, ['build:safari']), null);
  assert.equal(findPackageScript(manifest, ['blank']), null, 'an empty script does not count');
  // An inherited property name is not a script.
  assert.equal(findPackageScript(manifest, ['toString', 'constructor']), null);
});

test('findPackageScript returns null for a missing, malformed, or script-less package', () => {
  assert.equal(findPackageScript(path.join(scratch, 'absent.json'), ['test']), null);
  assert.equal(findPackageScript(file('broken.json', '{ "scripts": '), ['test']), null);
  assert.equal(findPackageScript(file('none.json', '{ "name": "x" }'), ['test']), null);
  assert.equal(findPackageScript(file('array.json', '{ "scripts": ["test"] }'), ['0', 'test']), null);
  assert.equal(findPackageScript(file('null.json', 'null'), ['test']), null);
});

test('package-script prints the name and exits 0, or exits 1 with no output', () => {
  const manifest = file('cli.json', JSON.stringify({ scripts: { test: 'node --test' } }));
  const found = node('package-script.mjs', manifest, 'check', 'test');
  assert.equal(found.status, 0);
  assert.equal(found.stdout, 'test\n');

  const absent = node('package-script.mjs', manifest, 'build:safari');
  assert.equal(absent.status, 1);
  assert.equal(absent.stdout, '');

  assert.equal(node('package-script.mjs', manifest).status, 64);
  assert.equal(node('package-script.mjs').status, 64);
});

// --- test-count --------------------------------------------------------------------

const NODE_SUMMARY = (tests) => `✔ sample (0.4ms)\nℹ tests ${tests}\nℹ suites 0\nℹ pass ${tests}\nℹ fail 0\n`;
const XCTEST_BUNDLE = (name, tests) => [
  `Test Suite '${name}.xctest' started at 2026-12-18 15:50:21.271.`,
  "Test Suite 'SampleTests' passed at 2026-12-18 15:50:21.300.",
  `\t Executed ${tests} tests, with 0 failures (0 unexpected) in 0.010 (0.013) seconds`,
  `Test Suite '${name}.xctest' passed at 2026-12-18 15:50:21.314.`,
  `\t Executed ${tests} tests, with 0 failures (0 unexpected) in 0.036 (0.043) seconds`,
  "Test Suite 'All tests' passed at 2026-12-18 15:50:21.315.",
  `\t Executed ${tests} tests, with 0 failures (0 unexpected) in 0.036 (0.044) seconds`,
  '',
].join('\n');

test('countNodeTests needs a summary, and every summary must report a test', () => {
  assert.deepEqual(countNodeTests(NODE_SUMMARY(263)), { ok: true, total: 263, runs: [263], reason: '' });
  // The TAP reporter writes the same line with a hash.
  assert.equal(countNodeTests('ok 1 - sample\n# tests 4\n# pass 4\n').total, 4);
  assert.equal(countNodeTests(`${NODE_SUMMARY(3)}${NODE_SUMMARY(2)}`).total, 5);

  const zero = countNodeTests(NODE_SUMMARY(0));
  assert.equal(zero.ok, false);
  assert.match(zero.reason, /reported 0 tests/);
  // One empty run is not hidden by another that ran tests.
  assert.equal(countNodeTests(`${NODE_SUMMARY(0)}${NODE_SUMMARY(12)}`).ok, false);

  const none = countNodeTests('stub ran: pnpm --dir core test\n');
  assert.equal(none.ok, false);
  assert.match(none.reason, /no node:test summary/);
  // Only the summary line counts, not a line that merely mentions it.
  assert.equal(countNodeTests('the log said "ℹ tests 12" earlier\n  ℹ tests 9 in prose\n').ok, false);
  assert.equal(countNodeTests('').ok, false);
});

test('countXCTests needs a finished bundle, and every bundle must have run a test', () => {
  const two = countXCTests(`${XCTEST_BUNDLE('A11yHarnessTests', 27)}${XCTEST_BUNDLE('A11yProbeTests', 44)}** TEST SUCCEEDED **\n`);
  assert.equal(two.ok, true);
  assert.equal(two.total, 71);
  assert.deepEqual(two.bundles, [{ name: 'A11yHarnessTests.xctest', tests: 27 }, { name: 'A11yProbeTests.xctest', tests: 44 }]);

  const empty = countXCTests(`${XCTEST_BUNDLE('A11yHarnessTests', 27)}${XCTEST_BUNDLE('A11yProbeTests', 0)}`);
  assert.equal(empty.ok, false);
  assert.match(empty.reason, /A11yProbeTests\.xctest executed 0 tests/);

  const none = countXCTests('** TEST SUCCEEDED **\n');
  assert.equal(none.ok, false);
  assert.match(none.reason, /no finished test bundle/);
  // A bundle line with no total after it proves nothing.
  assert.equal(countXCTests("Test Suite 'A11yHarnessTests.xctest' passed at 2026-12-18 15:50:21.314.\n").ok, false);
});

test('test-count exits 0 only when the log proves tests ran', () => {
  const good = node('test-count.mjs', 'node', file('node-good.log', NODE_SUMMARY(5)));
  assert.equal(good.status, 0, good.stderr);
  assert.match(good.stdout, /test-count: OK: 5 test\(s\) ran \(1 test run\(s\)\)/);

  const zero = node('test-count.mjs', 'node', file('node-zero.log', NODE_SUMMARY(0)));
  assert.equal(zero.status, 1);
  assert.match(zero.stderr, /test-count: FAIL: a test run reported 0 tests/);

  const bundles = node('test-count.mjs', 'xctest', file('xctest.log', XCTEST_BUNDLE('A11yHarnessTests', 27)));
  assert.equal(bundles.status, 0, bundles.stderr);
  assert.match(bundles.stdout, /test-count: OK: 27 test\(s\) ran \(A11yHarnessTests\.xctest 27\)/);
  // The two kinds of log are not interchangeable.
  assert.equal(node('test-count.mjs', 'xctest', file('node-as-xctest.log', NODE_SUMMARY(5))).status, 1);
  assert.equal(node('test-count.mjs', 'node', file('xctest-as-node.log', XCTEST_BUNDLE('A11yHarnessTests', 27))).status, 1);

  const missing = node('test-count.mjs', 'node', path.join(scratch, 'absent.log'));
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /cannot read/);
  for (const args of [[], ['node'], ['swift', 'x.log'], ['node', 'a.log', 'b.log']]) {
    assert.equal(node('test-count.mjs', ...args).status, 64, args.join(' '));
  }
});
