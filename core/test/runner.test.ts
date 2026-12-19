import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { listTests, testsReported } from '../scripts/run-tests.mjs';

// N5. `node --test "test/*.test.ts"` exits 0 with `tests 0` when its glob
// matches no file. The package's test script is this runner instead.

const coreRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const runner = join(coreRoot, 'scripts', 'run-tests.mjs');

// A test runner started from inside a test reports to its parent in a private
// format. These runs stand alone, as `pnpm test` does, so the marker that says
// otherwise is taken out of their environment.
const standalone = { ...process.env };
delete standalone.NODE_TEST_CONTEXT;

// The runner's output is captured, never inherited: a `tests 0` line printed
// into this suite's own log would read as a run that tested nothing.
function run(root: string, extra: string[] = []) {
  return spawnSync(process.execPath, [runner, '--root', root, ...extra], { encoding: 'utf8', env: standalone });
}

function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'a11y-runner-'));
  mkdirSync(join(root, 'test'));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
  return root;
}

const PASSING = "import { test } from 'node:test';\ntest('one', () => {});\n";

test('runner: pnpm test runs the runner, not a bare glob', () => {
  const manifest = JSON.parse(readFileSync(join(coreRoot, 'package.json'), 'utf8'));
  assert.equal(manifest.scripts.test, 'node scripts/run-tests.mjs');
  assert.ok(listTests(coreRoot).length >= 12, 'it finds the core’s own test files');
  assert.ok(listTests(coreRoot).includes(join('test', 'runner.test.ts')));
});

test('runner: with no test file it fails, where the bare glob passed', () => {
  for (const root of [tree({}), tree({ 'test/helper.ts': 'export const x = 1;\n', 'test/core.test.js.bak': '' })]) {
    try {
      const result = run(root);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /run-tests: no test\/\*\.test\.ts file under .*nothing was tested, so nothing passed/);
      assert.equal(result.stdout, '', 'the test runner was never started');
      // The command this replaces, in the same directory: it passes.
      const bare = spawnSync(process.execPath, ['--test', 'test/*.test.ts'], { cwd: root, encoding: 'utf8', env: standalone });
      assert.equal(bare.status, 0, 'the bare glob exits 0 on nothing');
      assert.equal(testsReported(bare.stdout), 0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
  // A directory with no test/ at all.
  const bare = mkdtempSync(join(tmpdir(), 'a11y-runner-bare-'));
  try {
    assert.equal(run(bare).status, 1);
  } finally {
    rmSync(bare, { recursive: true, force: true });
  }
});

test('runner: it runs every test file and returns the runner’s own verdict', () => {
  const passing = tree({ 'test/a.test.ts': PASSING, 'test/b.test.ts': PASSING });
  const failing = tree({
    'test/a.test.ts': PASSING,
    'test/b.test.ts': "import { test } from 'node:test';\ntest('bad', () => { throw new Error('no'); });\n",
  });
  try {
    const good = run(passing);
    assert.equal(good.status, 0, good.stderr);
    assert.equal(testsReported(good.stdout), 2);
    const bad = run(failing);
    assert.equal(bad.status, 1);
    assert.equal(testsReported(bad.stdout), 2);
    // Arguments after "--" go to node --test.
    const only = run(failing, ['--', '--test-name-pattern=one']);
    assert.equal(only.status, 0, 'the failing test was filtered out');
  } finally {
    rmSync(passing, { recursive: true, force: true });
    rmSync(failing, { recursive: true, force: true });
  }
});

test('runner: a bad argument is an error', () => {
  const result = spawnSync(process.execPath, [runner, '--everything'], { encoding: 'utf8' });
  assert.equal(result.status, 2);
  assert.equal(testsReported('ℹ tests 12\n'), 12);
  assert.equal(testsReported('# tests 0\n'), 0);
  assert.equal(testsReported('no summary'), null);
});
