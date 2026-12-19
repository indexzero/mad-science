#!/usr/bin/env node
// Runs the core's tests: node --test over every test/*.test.ts file.
//
//   node scripts/run-tests.mjs [--root <dir>] [-- <arguments for node --test>]
//
// `node --test "<glob>"` exits 0 and reports `tests 0` when its glob matches
// no file, so a renamed directory or a mistyped pattern would pass by testing
// nothing. This lists the files itself, fails when there are none, and hands
// the names to the runner. Should the runner still report `tests 0`, that is
// a failure too.
//
// Exit status: the runner's own, or 1 when nothing was tested, 2 on a bad
// argument.

import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const TEST_SUFFIX = '.test.ts';

// The test files directly under <root>/test, sorted. A missing directory
// holds none.
export function listTests(root) {
  let names;
  try {
    names = readdirSync(join(root, 'test'), { withFileTypes: true });
  } catch {
    return [];
  }
  return names
    .filter((entry) => entry.isFile() && entry.name.endsWith(TEST_SUFFIX))
    .map((entry) => join('test', entry.name))
    .sort();
}

// The count of the runner's last `tests N` summary line, or null if it
// printed none. Both of its reporters write one: "ℹ tests N" and "# tests N".
export function testsReported(output) {
  const found = [...output.matchAll(/^(?:ℹ|#) tests (\d+)\s*$/gm)];
  return found.length === 0 ? null : Number(found[found.length - 1][1]);
}

function main(argv) {
  let root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  let extra = [];
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--') {
      extra = argv.slice(index + 1);
      break;
    }
    if (argv[index] === '--root' && argv[index + 1] !== undefined) {
      root = resolve(argv[index + 1]);
      index += 1;
    } else {
      console.error(`run-tests: unknown argument ${argv[index]}`);
      return Promise.resolve(2);
    }
  }

  const files = listTests(root);
  if (files.length === 0) {
    console.error(`run-tests: no test/*${TEST_SUFFIX} file under ${root}; nothing was tested, so nothing passed`);
    return Promise.resolve(1);
  }

  return new Promise((done) => {
    const child = spawn(process.execPath, ['--test', ...extra, ...files], {
      cwd: root,
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    // Only the end of the output holds the summary.
    let tail = '';
    child.stdout.on('data', (chunk) => {
      process.stdout.write(chunk);
      tail = `${tail}${chunk.toString('utf8')}`.slice(-4096);
    });
    child.on('error', (error) => {
      console.error(`run-tests: the test runner did not start: ${error.message}`);
      done(1);
    });
    child.on('close', (code, signal) => {
      if (signal !== null) {
        console.error(`run-tests: the test runner was stopped by ${signal}`);
        done(1);
      } else if (code === 0 && testsReported(tail) === 0) {
        console.error(`run-tests: ${files.length} test file(s) ran and reported no test; nothing was tested`);
        done(1);
      } else {
        done(code ?? 1);
      }
    });
  });
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
