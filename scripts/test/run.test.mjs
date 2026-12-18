// scripts/run.sh, run unchanged inside a sandbox. pnpm, xcodegen, xcodebuild,
// and `open` are stubs that only record their arguments, so these tests
// prove what would be launched without building or launching anything.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

import { freePort, makeSandbox } from './support/sandbox.mjs';

const sandboxes = [];
test.after(() => {
  for (const box of sandboxes) box.cleanup();
});

async function sandbox(options = {}) {
  const port = await freePort();
  const box = makeSandbox({ ...options, port });
  sandboxes.push(box);
  return { box, port };
}

const BUILD = 'xcodebuild -project A11yHarness.xcodeproj -scheme A11yHarness -configuration Debug -destination platform=macOS';
const openCalls = (box) => box.calls().filter((line) => line.startsWith('open '));

test('--no-launch runs every build step in order, starts the fixture server, and never opens the app', async () => {
  const { box, port } = await sandbox();
  const result = box.run('run.sh', ['--no-launch']);
  assert.equal(result.status, 0, result.stdout + result.stderr);

  assert.deepEqual(box.calls(), [
    'pnpm --dir core install --frozen-lockfile',
    'pnpm --dir core run build',
    'assemble',
    'xcodegen generate',
    `${BUILD} -derivedDataPath var/DerivedData build`,
  ]);
  assert.deepEqual(openCalls(box), [], '--no-launch must stop before open');

  // Each of the seven steps announces itself, in order.
  const announced = [...result.stdout.matchAll(/^==> \[(\d)\/7\] (.+)$/gm)].map((match) => `${match[1]} ${match[2]}`);
  assert.equal(announced.length, 7);
  assert.match(announced[0], /^1 Install the core's pinned dependencies/);
  assert.match(announced[1], /^2 Build the fixer core/);
  assert.match(announced[2], /^3 Assemble core\/dist\/bootstrap\.json/);
  assert.match(announced[3], /^4 Generate the Xcode project/);
  assert.match(announced[4], /^5 Build scheme A11yHarness into var\/DerivedData/);
  assert.match(announced[5], /^6 Start the fixture server/);
  assert.match(announced[6], /^7 Launch the shell in the background/);

  // It says exactly what it would have run, and that it did not.
  const app = `${box.root}/var/DerivedData/Build/Products/Debug/A11yHarness.app`;
  assert.ok(result.stdout.includes(`open -g -n ${app} --args --root ${box.root} --url http://127.0.0.1:${port}/`));
  assert.match(result.stdout, /Not launched: --no-launch\./);

  // The fixture server was started before the launch step and is left running.
  const status = box.run('fixture-server.sh', ['status']);
  assert.equal(status.status, 0, status.stdout);
});

test('without --no-launch the app is opened in the background with --root and the default url', async () => {
  const { box, port } = await sandbox();
  const result = box.run('run.sh', []);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const app = `${box.root}/var/DerivedData/Build/Products/Debug/A11yHarness.app`;
  assert.deepEqual(openCalls(box), [`open -g -n ${app} --args --root ${box.root} --url http://127.0.0.1:${port}/`]);
  // The launch is the last thing that happens.
  assert.ok(box.calls().at(-1).startsWith('open -g -n '));
  assert.match(result.stdout, /Launched\./);
});

test('the default url is the fixture server on port 41731', async () => {
  const { box } = await sandbox();
  // The first step fails on purpose, so this test never reaches the server
  // step and never touches port 41731.
  const result = box.run('run.sh', ['--no-launch'], { A11Y_FIXTURE_PORT: '', STUB_FAIL: '^pnpm' });
  assert.notEqual(result.status, 0);
  assert.match(result.stdout, /^run\.sh: url {2}http:\/\/127\.0\.0\.1:41731\/$/m);
  assert.deepEqual(box.calls(), ['pnpm --dir core install --frozen-lockfile']);
});

test('a url and --no-userscripts are passed to assemble and to the app', async () => {
  const { box } = await sandbox();
  const url = 'http://127.0.0.1:41731/odds-cell.html';
  const result = box.run('run.sh', ['--no-userscripts', url]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(box.calls().includes('assemble --no-userscripts'));
  assert.equal(box.calls().includes('assemble'), false);
  const app = `${box.root}/var/DerivedData/Build/Products/Debug/A11yHarness.app`;
  assert.deepEqual(openCalls(box), [`open -g -n ${app} --args --root ${box.root} --url ${url} --no-userscripts`]);
});

test('arguments are accepted in any order', async () => {
  const { box } = await sandbox();
  const url = 'http://127.0.0.1:41731/slip-tabs.html';
  const result = box.run('run.sh', [url, '--no-launch', '--no-userscripts']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(box.calls().includes('assemble --no-userscripts'));
  assert.deepEqual(openCalls(box), []);
  assert.ok(result.stdout.includes(`--url ${url} --no-userscripts`));
});

test('A11Y_DERIVED_DATA moves the build and the app path', async () => {
  const { box } = await sandbox();
  const result = box.run('run.sh', [], { A11Y_DERIVED_DATA: 'var/DerivedData-run' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(box.calls().includes(`${BUILD} -derivedDataPath var/DerivedData-run build`));
  assert.ok(openCalls(box)[0].startsWith(`open -g -n ${box.root}/var/DerivedData-run/Build/Products/Debug/A11yHarness.app --args`));
  assert.equal(box.exists('var/DerivedData'), false);
});

test('a failing step stops the run before the fixture server and the launch', async () => {
  for (const forced of ['^pnpm --dir core run build$', '^assemble', '^xcodegen', '^xcodebuild']) {
    const { box } = await sandbox();
    const result = box.run('run.sh', [], { STUB_FAIL: forced });
    assert.notEqual(result.status, 0, forced);
    assert.deepEqual(openCalls(box), [], `${forced}: the app must not be opened after a failure`);
    assert.equal(box.run('fixture-server.sh', ['status']).status, 3, `${forced}: the fixture server must not be started`);
    // Nothing after the failed command ran.
    assert.match(box.calls().at(-1), new RegExp(forced));
  }
});

test('a build that reports success but produced no app is an error', async () => {
  const { box } = await sandbox({
    files: { 'bin/xcodebuild': '#!/bin/bash\nprintf \'xcodebuild %s\\n\' "$*" >>"$STUB_LOG"\nexit 0\n' },
  });
  const result = box.run('run.sh', []);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /the build finished but .*A11yHarness\.app does not exist/);
  assert.deepEqual(openCalls(box), []);
});

test('a failing xcodebuild shows the end of its log', async () => {
  const { box } = await sandbox();
  const result = box.run('run.sh', [], { STUB_FAIL: '^xcodebuild' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /run\.sh: failed: xcodebuild /);
  assert.match(result.stderr, /last lines of var\/run\/xcodebuild-build\.log/);
  assert.match(result.stderr, /stub: forced failure/);
});

test('an unknown option, a second url, or a non-http url is usage error 64 and runs nothing', async () => {
  const { box } = await sandbox();
  for (const args of [
    ['--launch'], ['-x'], ['--help'],
    ['http://127.0.0.1:41731/', 'http://127.0.0.1:41731/odds-cell.html'],
    ['file:///etc/hosts'], ['javascript:alert(1)'], ['127.0.0.1:41731'],
  ]) {
    const result = box.run('run.sh', args);
    assert.equal(result.status, 64, args.join(' '));
  }
  assert.deepEqual(box.calls(), []);
});

// --- time limits -------------------------------------------------------------------

test('a build step that hangs is stopped: the run fails with 124 and never reaches the launch', async () => {
  for (const [hang, quiet] of [['^pnpm --dir core run build$', false], ['^xcodebuild', true]]) {
    const { box } = await sandbox();
    const started = Date.now();
    const result = box.run('run.sh', [], { STUB_HANG: hang, STUB_HANG_SECONDS: '61731.5', A11Y_STEP_TIMEOUT: '1' });
    const elapsed = Date.now() - started;
    assert.equal(result.status, 124, `${hang}: ${result.stdout}${result.stderr}`);
    assert.ok(elapsed < 30_000, `${hang}: took ${elapsed} ms`);
    assert.match(result.stderr, /with-timeout: timed out after 1s: /, hang);
    if (quiet) {
      assert.match(result.stderr, /run\.sh: failed: xcodebuild /);
      assert.match(result.stderr, /run\.sh: the step ran out of time \(A11Y_STEP_TIMEOUT=1 seconds\) and was stopped/);
    }
    // Nothing after the hung step ran, and nothing it started is left.
    assert.match(box.calls().at(-1), new RegExp(hang));
    assert.deepEqual(openCalls(box), [], `${hang}: the app must not be opened`);
    assert.equal(box.run('fixture-server.sh', ['status']).status, 3, `${hang}: the fixture server must not be started`);
    assert.equal(spawnSync('pgrep', ['-f', '^sleep 61731.5$'], { encoding: 'utf8' }).stdout.trim(), '', hang);
  }
});

test('a limit that is not a whole number of seconds above zero is usage error 64 and runs nothing', async () => {
  const { box } = await sandbox();
  for (const value of ['0', 'soon', '-3', '2.5']) {
    const result = box.run('run.sh', ['--no-launch'], { A11Y_STEP_TIMEOUT: value });
    assert.equal(result.status, 64, value);
    assert.match(result.stderr, /A11Y_STEP_TIMEOUT must be a whole number of seconds greater than zero/);
  }
  assert.deepEqual(box.calls(), []);
});

test('the build steps get no standard input', async () => {
  // A step that tried to read an answer would see end of file, not wait.
  const reader = '#!/bin/bash\nprintf \'pnpm %s\\n\' "$*" >>"$STUB_LOG"\nif read -r -t 5 answer; then echo "read: $answer"; exit 9; fi\necho "stdin is closed"\n';
  const { box } = await sandbox({ files: { 'bin/pnpm': reader } });
  const result = box.run('run.sh', ['--no-launch']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /stdin is closed/);
});
