// scripts/lib/with-timeout.mjs: the watchdog every verifier and run step goes
// through. These tests run it for real against short-lived shell commands.

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { TIMED_OUT, runWithTimeout } from '../lib/with-timeout.mjs';

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../lib/with-timeout.mjs');

function run(args, options = {}) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', timeout: 60_000, ...options });
}

/** PIDs of `sleep <seconds>` processes. Each test uses its own duration. */
function sleepers(seconds) {
  const found = spawnSync('pgrep', ['-f', `^sleep ${seconds}$`], { encoding: 'utf8' }).stdout.trim();
  return found === '' ? [] : found.split('\n').map(Number);
}

function reap(seconds) {
  for (const pid of sleepers(seconds)) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Already gone.
    }
  }
}

test('the command exit status and its output pass through, in the order written', () => {
  const ok = run(['30', '--', 'sh', '-c', 'echo one; echo two >&2; echo three']);
  assert.equal(ok.status, 0, ok.stderr);
  // Standard error is joined to standard output, as the step logs need it.
  assert.equal(ok.stdout, 'one\ntwo\nthree\n');
  assert.equal(ok.stderr, '');

  const failed = run(['30', '--', 'sh', '-c', 'echo before; exit 3']);
  assert.equal(failed.status, 3);
  assert.equal(failed.stdout, 'before\n');
});

test('arguments reach the command unchanged', () => {
  const result = run(['30', '--', 'printf', '%s|', 'a b', '--flag', '', '$HOME', '-- x']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'a b|--flag||$HOME|-- x|');
});

test('the command gets no standard input', () => {
  // `cat` would wait on a terminal or an open pipe; here it sees end of file.
  const result = run(['30', '--', 'sh', '-c', 'cat; echo done'], { input: 'never read\n' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'done\n');
});

test('--stdin inherit hands the caller standard input to the command', () => {
  const result = run(['--stdin', 'inherit', '30', '--', 'sh', '-c', 'read answer; echo "got $answer"'], { input: 'y\n' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'got y\n');
});

test('a command that outlives the limit is stopped with everything it started, and the status is 124', () => {
  const started = Date.now();
  const result = run(['1', '--', 'sh', '-c', 'echo started; sleep 51731.1 & sleep 51731.1; echo never']);
  const elapsed = Date.now() - started;
  assert.equal(result.status, TIMED_OUT);
  assert.equal(result.status, 124);
  assert.equal(result.stdout, 'started\n');
  assert.match(result.stderr, /with-timeout: timed out after 1s: sh -c /);
  assert.ok(elapsed >= 900 && elapsed < 20_000, `took ${elapsed} ms`);
  try {
    assert.deepEqual(sleepers('51731.1'), [], 'neither the command nor its child may survive');
  } finally {
    reap('51731.1');
  }
});

test('an interrupt of a shell script stops the step, everything it started, and the script', async () => {
  // A script with two steps and no errexit, like verify.sh, in a process
  // group of its own. The first step interrupts that whole group, which is
  // what Ctrl-C does. The command runs in another group, so only the
  // watchdog can pass the interrupt on to it.
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'a11y-with-timeout-'));
  const started = path.join(scratch, 'started');
  const second = path.join(scratch, 'second');
  const script = [
    `node ${JSON.stringify(CLI)} 30 -- sh -c "touch ${started}; kill -INT -$$; sleep 51731.6" | cat`,
    `touch ${second}`,
  ].join('\n');
  const child = spawn('/bin/bash', ['-c', script], { detached: true, stdio: 'ignore' });
  try {
    const [code, signal] = await new Promise((resolve) => child.once('close', (...args) => resolve(args)));
    assert.equal(existsSync(started), true, 'the first step must have run');
    assert.equal(existsSync(second), false, 'the script must not go on to its next step');
    assert.ok(signal === 'SIGINT' || code === 130, `bash ended with code ${code}, signal ${signal}`);
    assert.deepEqual(sleepers('51731.6'), [], 'the interrupted command must not be left running');
  } finally {
    reap('51731.6');
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('a command that ignores SIGTERM is killed after the grace', async () => {
  const chunks = [];
  const output = new (await import('node:stream')).Writable({
    write(chunk, encoding, callback) {
      chunks.push(chunk);
      callback();
    },
  });
  const notices = [];
  const notice = { write: (text) => notices.push(text) };
  const started = Date.now();
  const result = await runWithTimeout({
    command: 'sh',
    args: ['-c', 'trap "" TERM; echo stubborn; sleep 51731.2'],
    seconds: 0.5,
    killGraceMs: 300,
    drainGraceMs: 200,
    output,
    notice,
  });
  try {
    assert.deepEqual(result, { status: 124, timedOut: true, signalled: null });
    assert.equal(Buffer.concat(chunks).toString('utf8'), 'stubborn\n');
    assert.equal(notices.length, 1);
    assert.ok(Date.now() - started < 10_000);
    assert.deepEqual(sleepers('51731.2'), []);
  } finally {
    reap('51731.2');
  }
});

test('it returns when the command exits, even if something it started still holds the output open', () => {
  // The background sleep inherits the pipe. A plain `cmd | tee` would wait
  // for it; the watchdog stops reading after a short grace.
  const started = Date.now();
  const result = run(['30', '--', 'sh', '-c', 'sleep 51731.3 & echo finished']);
  const elapsed = Date.now() - started;
  try {
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, 'finished\n');
    assert.ok(elapsed < 15_000, `took ${elapsed} ms`);
    // The command was not timed out, so what it left running is left alone.
    assert.equal(sleepers('51731.3').length, 1);
  } finally {
    reap('51731.3');
  }
});

test('a signal sent to the watchdog reaches the command', async () => {
  const child = spawn(process.execPath, [CLI, '30', '--', 'sh', '-c', 'echo ready; sleep 51731.4'], { stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    await new Promise((resolve) => child.stdout.once('data', resolve));
    child.kill('SIGTERM');
    const [code, signal] = await new Promise((resolve) => child.once('exit', (...args) => resolve(args)));
    // The watchdog ends by the signal it was sent, as the command alone would
    // have, so an interrupted shell script stops instead of running on.
    assert.equal(signal, 'SIGTERM');
    assert.equal(code, null);
    assert.deepEqual(sleepers('51731.4'), [], 'the command must not be left running in its own process group');
  } finally {
    child.kill('SIGKILL');
    reap('51731.4');
  }
});

test('a command that cannot be started is status 127', () => {
  const result = run(['30', '--', 'a11y-harness-no-such-command']);
  assert.equal(result.status, 127);
  assert.match(result.stdout + result.stderr, /a11y-harness-no-such-command/);
});

test('a command killed by a signal is status 128 plus the signal number', () => {
  const result = run(['30', '--', 'sh', '-c', 'kill -KILL $$']);
  assert.equal(result.status, 128 + 9);
});

test('a missing or malformed limit, separator, or command is usage error 64 and runs nothing', () => {
  for (const args of [
    [], ['30'], ['30', '--'], ['30', '--', ''], ['30', 'echo', 'hi'], ['0', '--', 'echo', 'hi'],
    ['-1', '--', 'echo', 'hi'], ['soon', '--', 'echo', 'hi'], ['1e3', '--', 'echo', 'hi'],
    ['--stdin', 'open', '30', '--', 'echo', 'hi'], ['--stdin', '30', '--', 'echo', 'hi'],
  ]) {
    const result = run(args);
    assert.equal(result.status, 64, args.join(' '));
    assert.match(result.stderr, /usage: node scripts\/lib\/with-timeout\.mjs/);
    assert.equal(result.stdout, '');
  }
});
