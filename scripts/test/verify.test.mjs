// scripts/verify.sh, run unchanged inside a sandbox whose slow tools are
// stubs. These tests check the verifier's own behaviour: which steps run, in
// what order, what a failure or a missing script does to the result, and
// that nothing is ever reported as passed without having run.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { makeSandbox } from './support/sandbox.mjs';

const sandboxes = [];
function sandbox(options) {
  const made = makeSandbox(options);
  sandboxes.push(made);
  return made;
}
test.after(() => {
  for (const made of sandboxes) made.cleanup();
});

/** Parses the summary table into [{ number, name, status, log }]. */
function parseSummary(text) {
  const [header, ...rows] = text.trimEnd().split('\n');
  assert.match(header, /^STEP\s+STATUS\s+LOG$/);
  return rows.map((row) => {
    const match = /^(\d\d) (\S+)\s+(PASS|FAIL|SKIPPED)\s+(\S+)$/.exec(row);
    assert.ok(match, `unexpected summary row: ${row}`);
    return { number: match[1], name: match[2], status: match[3], log: match[4] };
  });
}

const statusOf = (rows) => Object.fromEntries(rows.map((row) => [row.name, row.status]));

const STATIC_STEPS = [
  'core-install', 'core-test', 'core-build', 'core-portability',
  'fixtures-test', 'scripts-test', 'assemble',
  'adapters-install', 'adapters-build-chrome', 'adapters-build-safari', 'adapters-test',
  'adapters-safari-test', 'adapters-safari-check',
  'check-forbidden',
  'xcodegen', 'swift-tests-hostless', 'xcodebuild-test',
];
const ADAPTER_STEPS = STATIC_STEPS.filter((name) => name.startsWith('adapters-'));

const ALL_ADAPTERS = {
  adapters: { 'build:chrome': 'true', 'build:safari': 'true', test: 'true' },
  files: {
    'browser-adapters/safari/check.mjs': "console.log('stub safari check passed');\n",
    'browser-adapters/safari/test/check.test.mjs': "import test from 'node:test';\ntest('safari sample', () => {});\n",
  },
};

test('--static runs every step in order, passes, and shows missing adapter steps as SKIPPED', () => {
  const box = sandbox();
  const result = box.run('verify.sh', ['--static']);
  assert.equal(result.status, 0, result.stdout + result.stderr);

  const summary = box.read('var/verify/summary.txt');
  const rows = parseSummary(summary);
  assert.deepEqual(rows.map((row) => row.name), STATIC_STEPS);
  assert.deepEqual(rows.map((row) => row.number), STATIC_STEPS.map((_, index) => String(index + 1).padStart(2, '0')));

  const status = statusOf(rows);
  for (const name of STATIC_STEPS) {
    assert.equal(status[name], ADAPTER_STEPS.includes(name) ? 'SKIPPED' : 'PASS', name);
  }

  // The printed table is the file, byte for byte.
  assert.ok(result.stdout.includes(summary), 'the summary table must be printed as written');
  assert.match(result.stdout, /11 passed, 0 failed, 6 skipped\./);
  assert.match(result.stdout, /6 step\(s\) were SKIPPED: they did not run and are not verified\./);
  assert.match(result.stdout, /Static verification passed\. Live checks were not part of this run\./);
  assert.match(result.stdout, /INFO {2}live permission preflight skipped by --static/);

  // Every row names a log that exists, and a skipped step's log says why.
  for (const row of rows) {
    assert.equal(row.log, `var/verify/${row.number}-${row.name}.log`);
    assert.ok(box.exists(row.log), row.log);
  }
  assert.match(box.read('var/verify/08-adapters-install.log'), /SKIPPED: browser-adapters\/package\.json does not exist/);
  assert.match(box.read('var/verify/01-core-install.log'), /^\$ pnpm --dir core install --frozen-lockfile\n/);

  // The real commands, in the required order. --static never runs preflight.
  assert.deepEqual(box.calls(), [
    'pnpm --dir core install --frozen-lockfile',
    'pnpm --dir core test',
    'pnpm --dir core run build',
    'pnpm --dir core run check',
    'assemble',
    'check-forbidden',
    'xcodegen generate',
    "xcodebuild -project A11yHarness.xcodeproj -scheme A11yHarness -configuration Debug -destination platform=macOS -derivedDataPath var/DerivedData test",
  ]);
  // The two node:test suites ran for real.
  assert.match(box.read('var/verify/05-fixtures-test.log'), /^\$ node --test fixtures\/\n[\s\S]*ℹ pass 1\n/);
  assert.match(box.read('var/verify/06-scripts-test.log'), /^\$ node --test scripts\/test\/\n[\s\S]*ℹ pass 1\n/);
  assert.match(box.read('var/verify/16-swift-tests-hostless.log'), /check-test-host: OK/);
});

test('--static runs each adapter step that exists', () => {
  const box = sandbox(ALL_ADAPTERS);
  const result = box.run('verify.sh', ['--static']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const status = statusOf(parseSummary(box.read('var/verify/summary.txt')));
  for (const name of STATIC_STEPS) assert.equal(status[name], 'PASS', name);
  assert.match(result.stdout, /17 passed, 0 failed, 0 skipped\./);
  assert.doesNotMatch(result.stdout, /SKIPPED: they did not run/);

  const calls = box.calls();
  const adapterCalls = calls.filter((line) => line.includes('browser-adapters'));
  assert.deepEqual(adapterCalls, [
    'pnpm --dir browser-adapters install --frozen-lockfile',
    'pnpm --dir browser-adapters run build:chrome',
    'pnpm --dir browser-adapters run build:safari',
    'pnpm --dir browser-adapters run test',
  ]);
  // Adapters are built after assemble and before the forbidden-pattern check.
  assert.ok(calls.indexOf('assemble') < calls.indexOf('pnpm --dir browser-adapters install --frozen-lockfile'));
  assert.ok(calls.indexOf('pnpm --dir browser-adapters run test') < calls.indexOf('check-forbidden'));
  assert.match(box.read('var/verify/12-adapters-safari-test.log'), /ℹ pass 1\n/);
  assert.match(box.read('var/verify/13-adapters-safari-check.log'), /stub safari check passed/);
});

test('--static skips only the adapter scripts that are missing', () => {
  const box = sandbox({ adapters: { 'build:chrome': 'true', test: 'true' } });
  const result = box.run('verify.sh', ['--static']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const status = statusOf(parseSummary(box.read('var/verify/summary.txt')));
  assert.equal(status['adapters-install'], 'PASS');
  assert.equal(status['adapters-build-chrome'], 'PASS');
  assert.equal(status['adapters-build-safari'], 'SKIPPED');
  assert.equal(status['adapters-test'], 'PASS');
  assert.equal(status['adapters-safari-test'], 'SKIPPED');
  assert.equal(status['adapters-safari-check'], 'SKIPPED');
  assert.match(box.read('var/verify/10-adapters-build-safari.log'), /SKIPPED: browser-adapters\/package\.json defines no "build:safari" script/);
  assert.equal(box.calls().some((line) => line.includes('build:safari')), false);
});

test('a Safari check declared as a package script is run through pnpm', () => {
  const box = sandbox({ adapters: { 'check:safari': 'true' } });
  const result = box.run('verify.sh', ['--static']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(box.calls().includes('pnpm --dir browser-adapters run check:safari'));
  assert.equal(statusOf(parseSummary(box.read('var/verify/summary.txt')))['adapters-safari-check'], 'PASS');
});

test('a failing step fails the run, and every later step still runs', () => {
  const box = sandbox(ALL_ADAPTERS);
  const result = box.run('verify.sh', ['--static'], { STUB_FAIL: '^pnpm --dir core test$' });
  assert.equal(result.status, 1, result.stdout + result.stderr);

  const rows = parseSummary(box.read('var/verify/summary.txt'));
  assert.deepEqual(rows.map((row) => row.name), STATIC_STEPS);
  const status = statusOf(rows);
  for (const name of STATIC_STEPS) assert.equal(status[name], name === 'core-test' ? 'FAIL' : 'PASS', name);

  assert.match(result.stdout, /16 passed, 1 failed, 0 skipped\./);
  assert.match(result.stdout, /Verification FAILED\./);
  assert.doesNotMatch(result.stdout, /Static verification passed/);
  assert.match(box.read('var/verify/02-core-test.log'), /stub: forced failure[\s\S]*FAILED \(exit 7\)/);
  // The last step ran even though the second one failed.
  assert.ok(box.calls().at(-1).startsWith('xcodebuild '));
});

test('several failures are all reported', () => {
  const box = sandbox();
  const result = box.run('verify.sh', ['--static'], { STUB_FAIL: '^(assemble|check-forbidden|xcodebuild .*)$' });
  assert.equal(result.status, 1);
  const status = statusOf(parseSummary(box.read('var/verify/summary.txt')));
  assert.equal(status.assemble, 'FAIL');
  assert.equal(status['check-forbidden'], 'FAIL');
  assert.equal(status['xcodebuild-test'], 'FAIL');
  assert.equal(status['core-build'], 'PASS');
  assert.match(result.stdout, /8 passed, 3 failed, 6 skipped\./);
});

test('a failing adapter step fails the run; it is not downgraded to SKIPPED', () => {
  const box = sandbox(ALL_ADAPTERS);
  const result = box.run('verify.sh', ['--static'], { STUB_FAIL: 'build:safari' });
  assert.equal(result.status, 1);
  assert.equal(statusOf(parseSummary(box.read('var/verify/summary.txt')))['adapters-build-safari'], 'FAIL');
});

test('a test host in the generated project fails the hostless step', () => {
  const box = sandbox();
  const result = box.run('verify.sh', ['--static'], { STUB_PROJECT: `${box.root}/hosted.pbxproj` });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  const status = statusOf(parseSummary(box.read('var/verify/summary.txt')));
  assert.equal(status['swift-tests-hostless'], 'FAIL');
  assert.equal(status.xcodegen, 'PASS');
  assert.notEqual(status['xcodebuild-test'], 'PASS', 'tests that did not run are never reported as passed');
  assert.match(box.read('var/verify/16-swift-tests-hostless.log'), /TEST_HOST = \$\(BUILT_PRODUCTS_DIR\)\/A11yHarness\.app/);
});

test('a required suite with no test file fails instead of passing with zero tests', () => {
  const box = sandbox();
  assert.equal(box.run('verify.sh', ['--static']).status, 0);
  // Remove the only fixtures test and run again.
  rmSync(path.join(box.root, 'fixtures/sample.test.mjs'));
  const second = box.run('verify.sh', ['--static']);
  assert.equal(second.status, 1);
  assert.equal(statusOf(parseSummary(box.read('var/verify/summary.txt')))['fixtures-test'], 'FAIL');
  assert.match(box.read('var/verify/05-fixtures-test.log'), /FAIL: no \*\.test\.\* file under fixtures\//);
});

test('A11Y_DERIVED_DATA is used for the xcodebuild call, with var/DerivedData as the default', () => {
  const box = sandbox();
  assert.equal(box.run('verify.sh', ['--static']).status, 0);
  assert.ok(box.calls().at(-1).includes('-derivedDataPath var/DerivedData test'));

  box.clearCalls();
  assert.equal(box.run('verify.sh', ['--static'], { A11Y_DERIVED_DATA: 'var/DerivedData-verify' }).status, 0);
  const xcodebuildCalls = box.calls().filter((line) => line.startsWith('xcodebuild '));
  assert.equal(xcodebuildCalls.length, 1);
  assert.ok(xcodebuildCalls[0].includes('-derivedDataPath var/DerivedData-verify test'));
  assert.equal(xcodebuildCalls[0].includes('var/DerivedData '), false);
});

test('each run starts from clean logs', () => {
  const box = sandbox(ALL_ADAPTERS);
  assert.equal(box.run('verify.sh', ['--static']).status, 0);
  assert.ok(box.exists('var/verify/13-adapters-safari-check.log'));
  box.write('var/verify/99-stale.log', 'left over from an older verifier\n');
  assert.equal(box.run('verify.sh', ['--static']).status, 0);
  assert.equal(box.exists('var/verify/99-stale.log'), false);
});

test('anything but --static or no argument is usage error 64 and runs nothing', () => {
  const box = sandbox();
  for (const args of [['--bogus'], ['--static', 'extra'], ['static'], ['--help'], ['']]) {
    const result = box.run('verify.sh', args);
    assert.equal(result.status, 64, args.join(' '));
    assert.match(result.stderr, /usage: .*verify\.sh \[--static\]/);
    assert.equal(result.stdout, '');
  }
  assert.deepEqual(box.calls(), []);
  assert.equal(box.exists('var/verify/summary.txt'), false);
});

test('the full run without scripts/live.sh runs preflight and the static steps, then fails: live is not implemented', () => {
  const box = sandbox(ALL_ADAPTERS);
  const result = box.run('verify.sh', []);
  assert.notEqual(result.status, 0, 'a run whose live checks did not run must not exit 0');
  assert.equal(result.status, 1);

  const rows = parseSummary(box.read('var/verify/summary.txt'));
  assert.deepEqual(rows.map((row) => row.name), ['preflight', ...STATIC_STEPS, 'live']);
  assert.equal(rows[0].number, '00');
  assert.equal(rows.at(-1).number, '18');
  const status = statusOf(rows);
  assert.equal(status.preflight, 'PASS');
  for (const name of STATIC_STEPS) assert.equal(status[name], 'PASS', name);
  assert.equal(status.live, 'FAIL', 'a live step that did not run is never PASS');

  assert.match(result.stdout, /Live verification is not implemented yet: scripts\/live\.sh does not exist\. No live check ran, and none is reported as passed\./);
  assert.match(result.stdout, /Verification FAILED\./);
  assert.doesNotMatch(result.stdout, /Verification passed\./);
  assert.match(box.read('var/verify/18-live.log'), /live verification is not implemented yet/);
  assert.equal(box.calls()[0], 'preflight');
  assert.doesNotMatch(result.stdout, /skipped by --static/);
});

test('the full run with a passing scripts/live.sh passes and runs it last', () => {
  const box = sandbox({
    ...ALL_ADAPTERS,
    files: { ...ALL_ADAPTERS.files, 'scripts/live.sh': '#!/bin/bash\nprintf \'live\\n\' >>"$STUB_LOG"\necho "stub live passed"\n' },
  });
  const result = box.run('verify.sh', []);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const rows = parseSummary(box.read('var/verify/summary.txt'));
  assert.equal(rows.at(-1).name, 'live');
  assert.equal(rows.at(-1).status, 'PASS');
  assert.match(result.stdout, /Verification passed\./);
  assert.equal(box.calls()[0], 'preflight');
  assert.equal(box.calls().at(-1), 'live');
  assert.match(box.read('var/verify/18-live.log'), /stub live passed/);
});

test('the full run with a failing scripts/live.sh fails', () => {
  // Every earlier step runs and passes, so live verification does start.
  const box = sandbox({
    ...ALL_ADAPTERS,
    files: { ...ALL_ADAPTERS.files, 'scripts/live.sh': '#!/bin/bash\necho "stub live failed" >&2\nexit 3\n' },
  });
  const result = box.run('verify.sh', []);
  assert.equal(result.status, 1);
  const rows = parseSummary(box.read('var/verify/summary.txt'));
  assert.equal(rows.at(-1).name, 'live');
  assert.equal(rows.at(-1).status, 'FAIL');
  for (const row of rows.slice(0, -1)) assert.equal(row.status, 'PASS', row.name);
  assert.match(box.read('var/verify/18-live.log'), /stub live failed[\s\S]*FAILED \(exit 3\)/);
  assert.doesNotMatch(result.stdout, /Verification passed\./);
});

test('the full run does not start live verification after an earlier failure, and does not call it passed', () => {
  const live = '#!/bin/bash\nprintf \'live\\n\' >>"$STUB_LOG"\n';
  for (const forced of ['^preflight$', '^check-forbidden$']) {
    const box = sandbox({ files: { 'scripts/live.sh': live } });
    const result = box.run('verify.sh', [], { STUB_FAIL: forced });
    assert.equal(result.status, 1, forced);
    const rows = parseSummary(box.read('var/verify/summary.txt'));
    assert.equal(rows.at(-1).name, 'live');
    assert.equal(rows.at(-1).status, 'SKIPPED');
    assert.equal(box.calls().includes('live'), false, 'live.sh must not run after a failure');
    assert.match(result.stdout, /Live verification did not run, and no live check is reported as passed\./);
    assert.match(result.stdout, /Verification FAILED\./);
    // The static steps still ran after a failed preflight.
    assert.ok(box.calls().some((line) => line.startsWith('xcodebuild ')));
  }
});

// --- a required check that did not run is never a pass -----------------------------

const PASSING_LIVE = '#!/bin/bash\nprintf \'live\\n\' >>"$STUB_LOG"\necho "stub live passed"\n';

test('the full run fails when a step was skipped, and does not start live verification', () => {
  // The package defines "test" only: both builds and both Safari steps are missing.
  const box = sandbox({ adapters: { test: 'true' }, files: { 'scripts/live.sh': PASSING_LIVE } });
  const result = box.run('verify.sh', []);
  assert.equal(result.status, 1, result.stdout + result.stderr);

  const rows = parseSummary(box.read('var/verify/summary.txt'));
  const status = statusOf(rows);
  for (const name of ['adapters-build-chrome', 'adapters-build-safari', 'adapters-safari-test', 'adapters-safari-check']) {
    assert.equal(status[name], 'SKIPPED', name);
  }
  assert.equal(status['adapters-test'], 'PASS');
  // Nothing failed; the run fails because steps did not run.
  assert.equal(rows.filter((row) => row.status === 'FAIL').length, 0);
  assert.equal(status.live, 'SKIPPED');
  assert.equal(box.calls().includes('live'), false, 'live.sh must not run when earlier steps did not run');

  assert.match(result.stdout, /14 passed, 0 failed, 5 skipped\./);
  assert.match(result.stdout, /Verification FAILED: 5 step\(s\) did not run\. The full run passes only when every step ran and passed\./);
  assert.match(result.stdout, /Live verification did not run, and no live check is reported as passed\./);
  assert.doesNotMatch(result.stdout, /Verification passed\./);
  assert.match(box.read('var/verify/18-live.log'), /SKIPPED: not run: 0 earlier step\(s\) failed and 4 did not run/);
});

test('the full run fails with no browser-adapters at all, even when live.sh would pass', () => {
  const box = sandbox({ files: { 'scripts/live.sh': PASSING_LIVE } });
  const result = box.run('verify.sh', []);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /Verification FAILED: 7 step\(s\) did not run\./);
  assert.equal(box.calls().includes('live'), false);
  // The same tree passes --static, where a skipped step is allowed and visible.
  const quiet = box.run('verify.sh', ['--static']);
  assert.equal(quiet.status, 0, quiet.stdout + quiet.stderr);
  assert.match(quiet.stdout, /6 step\(s\) were SKIPPED: they did not run and are not verified\./);
});

test('a test step that ran zero tests fails, whatever its exit status', () => {
  const box = sandbox(ALL_ADAPTERS);
  const result = box.run('verify.sh', ['--static'], { STUB_TEST_COUNT: '0' });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  const status = statusOf(parseSummary(box.read('var/verify/summary.txt')));
  assert.equal(status['core-test'], 'FAIL');
  assert.equal(status['adapters-test'], 'FAIL');
  // Steps that are not test steps, and suites that did run tests, still pass.
  assert.equal(status['core-build'], 'PASS');
  assert.equal(status['fixtures-test'], 'PASS');
  assert.equal(status['scripts-test'], 'PASS');
  assert.equal(status['adapters-safari-test'], 'PASS');
  assert.match(box.read('var/verify/02-core-test.log'), /ℹ tests 0\n[\s\S]*test-count: FAIL: a test run reported 0 tests[\s\S]*FAILED \(exit 1\)/);
  assert.match(box.read('var/verify/11-adapters-test.log'), /test-count: FAIL: a test run reported 0 tests/);
  assert.match(result.stdout, /Verification FAILED\./);
});

test('a real node --test whose pattern matches no file fails the step', () => {
  // The package scripts as core/ and browser-adapters/ define them, run by the
  // real node. Node exits 0 when the pattern matches nothing.
  const passThrough = [
    '#!/bin/bash',
    'printf \'pnpm %s\\n\' "$*" >>"$STUB_LOG"',
    'case "$*" in',
    '  *" test") cd "$2" && exec node --test "test/*.test.mjs" ;;',
    'esac',
    'echo "stub ran: pnpm $*"',
    '',
  ].join('\n');
  const box = sandbox({ ...ALL_ADAPTERS, files: { ...ALL_ADAPTERS.files, 'bin/pnpm': passThrough } });
  box.write('bin/pnpm', passThrough, 0o755);
  // core/test holds a test, but not where the pattern looks.
  box.write('core/test/unit/moved.test.mjs', "import test from 'node:test';\ntest('moved', () => {});\n");
  box.write('browser-adapters/test/ok.test.mjs', "import test from 'node:test';\ntest('adapters sample', () => {});\n");

  const result = box.run('verify.sh', ['--static']);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  const status = statusOf(parseSummary(box.read('var/verify/summary.txt')));
  assert.equal(status['core-test'], 'FAIL', 'tests moved out of the pattern must not read as a pass');
  assert.equal(status['adapters-test'], 'PASS');
  const coreLog = box.read('var/verify/02-core-test.log');
  assert.match(coreLog, /^ℹ tests 0$/m);
  assert.match(coreLog, /test-count: FAIL: a test run reported 0 tests/);
  assert.match(box.read('var/verify/11-adapters-test.log'), /test-count: OK: 1 test\(s\) ran/);
});

test('a test step whose log shows no test summary fails', () => {
  const box = sandbox(ALL_ADAPTERS);
  const result = box.run('verify.sh', ['--static'], { STUB_TEST_COUNT: 'none' });
  assert.equal(result.status, 1);
  const status = statusOf(parseSummary(box.read('var/verify/summary.txt')));
  assert.equal(status['core-test'], 'FAIL');
  assert.match(box.read('var/verify/02-core-test.log'), /test-count: FAIL: the log holds no node:test summary/);
});

test('xcodebuild test fails when a test bundle ran no test or none is reported', () => {
  for (const [count, reason] of [['0', /A11yHarnessTests\.xctest executed 0 tests/], ['none', /reports no finished test bundle/]]) {
    const box = sandbox();
    const result = box.run('verify.sh', ['--static'], { STUB_XCTEST_COUNT: count });
    assert.equal(result.status, 1, count);
    assert.equal(statusOf(parseSummary(box.read('var/verify/summary.txt')))['xcodebuild-test'], 'FAIL', count);
    assert.match(box.read('var/verify/17-xcodebuild-test.log'), reason);
  }
});

test('a passing test step records how many tests ran', () => {
  const box = sandbox(ALL_ADAPTERS);
  assert.equal(box.run('verify.sh', ['--static']).status, 0);
  assert.match(box.read('var/verify/02-core-test.log'), /test-count: OK: 3 test\(s\) ran \(1 test run\(s\)\)\n$/);
  assert.match(box.read('var/verify/05-fixtures-test.log'), /test-count: OK: 1 test\(s\) ran/);
  assert.match(box.read('var/verify/06-scripts-test.log'), /test-count: OK: 1 test\(s\) ran/);
  assert.match(box.read('var/verify/11-adapters-test.log'), /test-count: OK: 3 test\(s\) ran/);
  assert.match(box.read('var/verify/12-adapters-safari-test.log'), /test-count: OK: 1 test\(s\) ran/);
  assert.match(box.read('var/verify/17-xcodebuild-test.log'), /test-count: OK: 2 test\(s\) ran \(A11yHarnessTests\.xctest 2\)/);
  // A step that is not a test step owes no such proof.
  assert.doesNotMatch(box.read('var/verify/03-core-build.log'), /test-count/);
});

// --- the hostless guard prevents, not only reports -------------------------------------

test('xcodebuild test does not run when the generated project has a test host', () => {
  const box = sandbox(ALL_ADAPTERS);
  const result = box.run('verify.sh', ['--static'], { STUB_PROJECT: `${box.root}/hosted.pbxproj` });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  const status = statusOf(parseSummary(box.read('var/verify/summary.txt')));
  assert.equal(status['swift-tests-hostless'], 'FAIL');
  assert.equal(status['xcodebuild-test'], 'SKIPPED');
  assert.deepEqual(box.calls().filter((line) => line.startsWith('xcodebuild')), [], 'xcodebuild must not be called at all');
  assert.match(box.read('var/verify/17-xcodebuild-test.log'), /SKIPPED: not run: the unit tests are not proven hostless/);
  assert.match(result.stdout, /Verification FAILED\./);
});

test('xcodebuild test does not run when the project cannot be checked for a test host', () => {
  // xcodegen fails and leaves no project: nothing proves the tests hostless.
  const box = sandbox();
  const result = box.run('verify.sh', ['--static'], { STUB_FAIL: '^xcodegen' });
  assert.equal(result.status, 1);
  const status = statusOf(parseSummary(box.read('var/verify/summary.txt')));
  assert.equal(status.xcodegen, 'FAIL');
  assert.equal(status['swift-tests-hostless'], 'FAIL');
  assert.equal(status['xcodebuild-test'], 'SKIPPED');
  assert.deepEqual(box.calls().filter((line) => line.startsWith('xcodebuild')), []);
});

// --- time limits --------------------------------------------------------------------------

/** True when a `sleep <seconds>` process exists. */
function sleeping(seconds) {
  return spawnSync('pgrep', ['-f', `^sleep ${seconds}$`], { encoding: 'utf8' }).stdout.trim() !== '';
}

test('a step that hangs is stopped, reported as FAIL, and the run goes on', () => {
  const box = sandbox(ALL_ADAPTERS);
  const started = Date.now();
  const result = box.run('verify.sh', ['--static'], {
    STUB_HANG: '^pnpm --dir core run build$',
    STUB_HANG_SECONDS: '41731.25',
    A11Y_STEP_TIMEOUT: '1',
  });
  const elapsed = Date.now() - started;
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.ok(elapsed < 60_000, `the run took ${elapsed} ms`);

  const rows = parseSummary(box.read('var/verify/summary.txt'));
  assert.deepEqual(rows.map((row) => row.name), STATIC_STEPS);
  const status = statusOf(rows);
  for (const name of STATIC_STEPS) assert.equal(status[name], name === 'core-build' ? 'FAIL' : 'PASS', name);
  const log = box.read('var/verify/03-core-build.log');
  assert.match(log, /stub: hanging: pnpm --dir core run build/);
  assert.match(log, /with-timeout: timed out after 1s: pnpm --dir core run build/);
  assert.match(log, /<== \[03\] core-build TIMED OUT after 1 seconds/);
  assert.match(log, /<== \[03\] core-build FAILED \(exit 124\)/);
  // The steps after it ran, and nothing the stopped step started is left.
  assert.ok(box.calls().at(-1).startsWith('xcodebuild '));
  assert.equal(sleeping('41731.25'), false, 'the hung command must not outlive its step');
});

test('the live step has its own limit', () => {
  const live = '#!/bin/bash\nprintf \'live\\n\' >>"$STUB_LOG"\necho "stub live waiting"\nexec sleep 41731.5\n';
  const box = sandbox({ ...ALL_ADAPTERS, files: { ...ALL_ADAPTERS.files, 'scripts/live.sh': live } });
  const result = box.run('verify.sh', [], { A11Y_LIVE_TIMEOUT: '1' });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  const rows = parseSummary(box.read('var/verify/summary.txt'));
  assert.equal(rows.at(-1).name, 'live');
  assert.equal(rows.at(-1).status, 'FAIL');
  assert.match(box.read('var/verify/18-live.log'), /<== \[18\] live TIMED OUT after 1 seconds/);
  // Every static step kept the default limit and passed.
  for (const row of rows.slice(0, -1)) assert.equal(row.status, 'PASS', row.name);
  assert.equal(sleeping('41731.5'), false);
});

test('a limit that is not a whole number of seconds above zero is usage error 64 and runs nothing', () => {
  const box = sandbox();
  for (const env of [
    { A11Y_STEP_TIMEOUT: '0' }, { A11Y_STEP_TIMEOUT: 'soon' }, { A11Y_STEP_TIMEOUT: '-5' }, { A11Y_STEP_TIMEOUT: '1.5' },
    { A11Y_LIVE_TIMEOUT: '0' }, { A11Y_LIVE_TIMEOUT: '10m' },
  ]) {
    const result = box.run('verify.sh', ['--static'], env);
    assert.equal(result.status, 64, JSON.stringify(env));
    assert.match(result.stderr, /must be a whole number of seconds greater than zero/);
    assert.equal(result.stdout, '');
  }
  assert.deepEqual(box.calls(), []);
  assert.equal(box.exists('var/verify/summary.txt'), false);
});
