// Scratch directories are private to one process. Two runs of this suite in
// one checkout (a verifier and a person, or two workers) must not delete or
// overwrite each other's files, and a run must leave nothing behind.

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { TMP_ROOT, scratch } from './helpers/inputs.mjs';

const run = promisify(execFile);
const INPUTS = fileURLToPath(new URL('./helpers/inputs.mjs', import.meta.url));

const root = await scratch('scratch');

// A stand-in for one test file of another run. It takes a scratch directory
// under the name "shared", writes a file there, and reports whether the file
// is still its own after the other process has taken a directory under the
// same name. The two processes are ordered by marker files, not by timing.
//   argv: <role> <marker-dir> [fail]
const PROBE = `
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { scratch } from ${JSON.stringify(pathToFileURL(INPUTS).href)};

const [role, markers, outcome] = process.argv.slice(2);
async function until(file) {
  for (let waited = 0; !existsSync(file); waited += 10) {
    if (waited > 10000) throw new Error('timed out waiting for ' + file);
    await delay(10);
  }
}
if (role === 'second') await until(path.join(markers, 'first-wrote'));
const dir = await scratch('shared');
const mine = path.join(dir, 'mine.txt');
await writeFile(mine, role);
await writeFile(path.join(markers, role + '-wrote'), '');
if (role === 'first') await until(path.join(markers, 'second-wrote'));
const kept = existsSync(mine) && (await readFile(mine, 'utf8')) === role;
process.stdout.write(JSON.stringify({ dir, kept }) + '\\n');
if (outcome === 'fail') process.exitCode = 1;
`;

const PROBE_FILE = path.join(root, 'probe.mjs');
await writeFile(PROBE_FILE, PROBE);

async function probe(role, markers, outcome = 'pass') {
  try {
    const { stdout } = await run(process.execPath, [PROBE_FILE, role, markers, outcome]);
    return { code: 0, ...JSON.parse(stdout) };
  } catch (error) {
    return { code: error.code, ...JSON.parse(error.stdout) };
  }
}

test('two calls with one name give two directories, and the first keeps its files', async () => {
  const first = await scratch('same-name');
  await writeFile(path.join(first, 'kept.txt'), 'first');
  const second = await scratch('same-name');
  assert.notEqual(first, second);
  assert.equal(await readFile(path.join(first, 'kept.txt'), 'utf8'), 'first');
  assert.deepEqual(await readdir(second), []);
  for (const dir of [first, second]) {
    assert.equal(path.dirname(dir), TMP_ROOT);
    assert.match(path.basename(dir), /^same-name-[A-Za-z0-9]{6}$/);
  }
});

test('two processes that take the same scratch name at the same time do not disturb each other', async () => {
  const markers = await scratch('markers');
  const [first, second] = await Promise.all([probe('first', markers), probe('second', markers)]);
  assert.equal(first.code, 0);
  assert.equal(second.code, 0);
  assert.notEqual(first.dir, second.dir, 'each process has a directory of its own');
  assert.equal(first.kept, true, 'the second process deleted or overwrote the first process\'s file');
  assert.equal(second.kept, true);
});

test('a scratch directory is removed when its process ends, whether its tests passed or failed', async () => {
  for (const outcome of ['pass', 'fail']) {
    const markers = await scratch('markers');
    const [first, second] = await Promise.all([probe('first', markers, outcome), probe('second', markers, outcome)]);
    assert.equal(first.code, outcome === 'fail' ? 1 : 0);
    for (const { dir } of [first, second]) {
      assert.equal(path.dirname(dir), TMP_ROOT);
      assert.equal(existsSync(dir), false, `${path.basename(dir)} was left behind after a ${outcome}ing process`);
    }
  }
  assert.ok(existsSync(root), 'this file\'s own scratch directory lives until this process ends');
});
