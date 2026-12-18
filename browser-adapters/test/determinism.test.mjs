// Two builds over the same inputs write the same bytes: no clock, no random
// value, no absolute path, and no dependence on the working directory.

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { promisify } from 'node:util';

import { build } from '../build.mjs';
import {
  BUILD_SCRIPT,
  CORE_DIST,
  LOOPBACK_ORIGIN,
  REPO_ROOT,
  TARGET_NAMES,
  readTree,
  realBootstrapFile,
  scratch,
  writeSyntheticInputs,
} from './helpers/inputs.mjs';

const run = promisify(execFile);
const root = await scratch('determinism');

function assertSameTree(left, right, label) {
  assert.deepEqual([...left.keys()], [...right.keys()], `${label}: same file list`);
  for (const [file, bytes] of left) {
    assert.ok(bytes.equals(right.get(file)), `${label}: ${file} differs between two builds`);
  }
}

describe('determinism', () => {
  for (const target of TARGET_NAMES) {
    test(`${target}: two builds into two directories are byte-identical`, async () => {
      const inputs = await writeSyntheticInputs(path.join(root, `two-dirs-${target}`), {
        origins: [LOOPBACK_ORIGIN, 'https://sportsbook.example'],
        scripts: [{ id: 'one', origin: LOOPBACK_ORIGIN }, { id: 'two', origin: 'https://sportsbook.example' }],
      });
      const options = { target, bootstrap: inputs.bootstrapFile, coreDist: inputs.coreDist };
      const first = path.join(inputs.dir, 'first');
      const second = path.join(inputs.dir, 'second');
      await build({ ...options, out: first });
      await build({ ...options, out: second });
      const tree = await readTree(first);
      assert.ok(tree.size >= 10, 'the build emitted a whole extension');
      assertSameTree(tree, await readTree(second), target);
    });

    test(`${target}: rebuilding in place changes no byte`, async () => {
      const inputs = await writeSyntheticInputs(path.join(root, `in-place-${target}`), {
        scripts: [{ id: 'one', origin: LOOPBACK_ORIGIN }],
      });
      const options = { target, bootstrap: inputs.bootstrapFile, coreDist: inputs.coreDist, out: path.join(inputs.dir, 'out') };
      await build(options);
      const before = await readTree(options.out);
      await build(options);
      assertSameTree(before, await readTree(options.out), target);
    });

    test(`${target}: the command line gives the same bytes from any working directory`, async () => {
      const inputs = await writeSyntheticInputs(path.join(root, `cwd-${target}`), {
        scripts: [{ id: 'one', origin: LOOPBACK_ORIGIN }],
      });
      const trees = [];
      for (const [name, cwd] of [['from-repo', REPO_ROOT], ['from-tmp', tmpdir()]]) {
        const out = path.join(inputs.dir, name);
        await run(
          process.execPath,
          [BUILD_SCRIPT, '--target', target, '--bootstrap', inputs.bootstrapFile, '--core-dist', inputs.coreDist, '--out', out],
          { cwd },
        );
        trees.push(await readTree(out));
      }
      assertSameTree(trees[0], trees[1], target);
    });

    test(`${target}: the repository's real inputs build to the same bytes twice`, async () => {
      assert.ok(existsSync(path.join(CORE_DIST, 'fixer.iife.js')), 'core/dist/fixer.iife.js is missing; build core/ first');
      const { file } = await realBootstrapFile();
      const first = path.join(root, `real-${target}-first`);
      const second = path.join(root, `real-${target}-second`);
      await build({ target, bootstrap: file, out: first });
      await build({ target, bootstrap: file, out: second });
      assertSameTree(await readTree(first), await readTree(second), target);
    });
  }

  test('the two targets share every byte except the files that name the target', async () => {
    const inputs = await writeSyntheticInputs(path.join(root, 'targets'), {
      scripts: [{ id: 'one', origin: LOOPBACK_ORIGIN }],
    });
    const options = { bootstrap: inputs.bootstrapFile, coreDist: inputs.coreDist };
    await build({ ...options, target: 'chrome', out: path.join(inputs.dir, 'chrome') });
    await build({ ...options, target: 'safari', out: path.join(inputs.dir, 'safari') });
    const chrome = await readTree(path.join(inputs.dir, 'chrome'));
    const safari = await readTree(path.join(inputs.dir, 'safari'));
    assert.deepEqual([...chrome.keys()], [...safari.keys()]);
    const differing = [...chrome.keys()].filter((file) => !chrome.get(file).equals(safari.get(file)));
    assert.deepEqual(differing, ['build-info.json', 'diagnostics-data.generated.js', 'manifest.json']);
  });
});
