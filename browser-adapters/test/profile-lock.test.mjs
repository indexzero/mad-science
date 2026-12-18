// chrome/profile-lock.sh decides whether a running Chrome holds the dedicated
// profile. It reads one symbolic link and asks ps about one PID, so it is run
// here for real, against a scratch directory and stand-in processes. No
// browser is started: the "Chrome" below is this Node binary under another
// argv[0], idling until the test ends it.

import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readlink, rm, symlink } from 'node:fs/promises';
import { hostname } from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { promisify } from 'node:util';

import { ADAPTERS_DIR, scratch } from './helpers/inputs.mjs';

const run = promisify(execFile);
const HELPER = path.join(ADAPTERS_DIR, 'chrome', 'profile-lock.sh');

const root = await scratch('profile-lock');
// Both paths hold a space, as the real ones do.
const profile = path.join(root, 'var profiles', 'chrome');
const chrome = path.join(root, 'Stand In.app', 'Contents', 'MacOS', 'Google Chrome');
const lock = path.join(profile, 'SingletonLock');
await mkdir(profile, { recursive: true });

const children = [];
after(() => {
  for (const child of children) child.kill('SIGKILL');
});

// An idle process whose command line reads `<binary> ... <args>`.
function idle(binary, args) {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', '--', ...args], {
    argv0: binary,
    stdio: 'ignore',
  });
  children.push(child);
  return child.pid;
}

async function commandLine(pid) {
  const { stdout } = await run('/bin/ps', ['-ww', '-p', String(pid), '-o', 'command=']);
  return stdout.trimEnd();
}

// A PID that belonged to a process which has already ended.
async function endedPid() {
  const child = spawn(process.execPath, ['-e', '']);
  await new Promise((resolve) => child.once('exit', resolve));
  return child.pid;
}

async function pointLockAt(target) {
  await rm(lock, { force: true });
  if (target !== null) await symlink(target, lock);
}

async function check(args = [profile, chrome]) {
  try {
    const { stdout, stderr } = await run('/bin/bash', [HELPER, ...args]);
    return { code: 0, stdout, stderr };
  } catch (error) {
    return { code: error.code, stdout: error.stdout, stderr: error.stderr };
  }
}

describe('profile-lock.sh', () => {
  test('with no lock the profile is free, and nothing is printed', async () => {
    await pointLockAt(null);
    assert.deepEqual(await check(), { code: 0, stdout: '', stderr: '' });
  });

  test('a lock that names a Chrome running on this profile is held: exit 75 and its PID', async () => {
    const pid = idle(chrome, [`--user-data-dir=${profile}`, '--profile-directory=Default', '--no-first-run']);
    assert.match(await commandLine(pid), /Google Chrome .* --user-data-dir=.*var profiles\/chrome --profile-directory=Default/);
    await pointLockAt(`${hostname()}-${pid}`);
    assert.deepEqual(await check(), { code: 75, stdout: `${pid}\n`, stderr: '' });
  });

  test('the switch may be the last thing on the command line', async () => {
    const pid = idle(chrome, [`--user-data-dir=${profile}`]);
    await pointLockAt(`${hostname()}-${pid}`);
    assert.deepEqual(await check(), { code: 75, stdout: `${pid}\n`, stderr: '' });
  });

  // The review's case: Chrome crashed, the link stayed, and the PID was
  // reused. The live process here is this test runner.
  test('a lock that names a live process which is not Chrome is stale: exit 0 and the file is named', async () => {
    await pointLockAt(`${hostname()}-${process.pid}`);
    const result = await check();
    assert.equal(result.code, 0);
    assert.equal(result.stdout, '', 'no PID is offered as the holder');
    assert.equal(
      result.stderr,
      `Ignoring a stale profile lock: ${lock} names ${hostname()}-${process.pid}, and PID ${process.pid} ` +
        'is not Google Chrome running on this profile. The file is left as it is.\n',
    );
  });

  test('a lock that names a PID no process has is stale', async () => {
    const pid = await endedPid();
    await pointLockAt(`${hostname()}-${pid}`);
    const result = await check();
    assert.equal(result.code, 0);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, new RegExp(`^Ignoring a stale profile lock: .*SingletonLock names .*-${pid}, and PID ${pid} is not Google Chrome`));
  });

  const elsewhere = [
    ['a Chrome on another profile', () => [chrome, [`--user-data-dir=${path.join(root, 'another profile')}`]]],
    ['a Chrome on a profile whose path starts with this one', () => [chrome, [`--user-data-dir=${profile}-backup`, '--no-first-run']]],
    ['a Chrome on a directory inside this profile', () => [chrome, [`--user-data-dir=${profile}/Default`]]],
    ['another program given this profile', () => [path.join(root, 'bin', 'not-chrome'), [`--user-data-dir=${profile}`]]],
    ['a program whose path only starts with the Chrome path', () => [`${chrome} Helper`, [`--user-data-dir=${profile}`]]],
    ['a Chrome that only mentions the profile inside another switch', () => [chrome, [`--note=--user-data-dir=${profile}`]]],
  ];
  for (const [name, make] of elsewhere) {
    test(`${name} does not hold this profile`, async () => {
      const [binary, args] = make();
      const pid = idle(binary, args);
      assert.ok((await commandLine(pid)).startsWith(binary), 'the stand-in process is running');
      await pointLockAt(`${hostname()}-${pid}`);
      const result = await check();
      assert.equal(result.code, 0);
      assert.equal(result.stdout, '');
      assert.match(result.stderr, /^Ignoring a stale profile lock: /);
    });
  }

  test('a link that names no PID at all is reported and ignored', async () => {
    for (const target of ['not-a-lock', 'host-12x', `${hostname()}-`]) {
      await pointLockAt(target);
      const result = await check();
      assert.equal(result.code, 0, target);
      assert.equal(result.stdout, '', target);
      assert.equal(
        result.stderr,
        `Ignoring a profile lock that names no process: ${lock} points at ${target}. The file is left as it is.\n`,
      );
    }
  });

  test('it never removes or rewrites the link', async () => {
    const target = `${hostname()}-${process.pid}`;
    await pointLockAt(target);
    await check();
    assert.equal(await readlink(lock), target);
    const pid = idle(chrome, [`--user-data-dir=${profile}`]);
    await pointLockAt(`${hostname()}-${pid}`);
    await check();
    assert.equal(await readlink(lock), `${hostname()}-${pid}`);
    assert.ok((await commandLine(pid)).length > 0, 'the holder was not signalled');
  });

  test('a missing profile directory is a free profile', async () => {
    assert.deepEqual(await check([path.join(root, 'absent'), chrome]), { code: 0, stdout: '', stderr: '' });
    assert.equal(existsSync(path.join(root, 'absent')), false, 'the helper creates nothing');
  });

  test('a malformed command line is a usage error', async () => {
    for (const args of [[], [profile], [profile, chrome, 'extra'], ['', chrome], [profile, '']]) {
      const result = await check(args);
      assert.equal(result.code, 64);
      assert.equal(result.stdout, '');
      assert.match(result.stderr, /^usage: /);
    }
  });

  test('it only reads: no signal, no removal, no launch', async () => {
    await run('/bin/bash', ['-n', HELPER]);
    const script = await readFile(HELPER, 'utf8');
    assert.match(script, /^#!\/bin\/bash\n/);
    assert.match(script, /^set -euo pipefail$/m);
    const code = script.split('\n').filter((line) => !line.trimStart().startsWith('#')).join('\n');
    for (const banned of ['kill', 'rm ', 'unlink', 'ln ', 'mv ', 'open ', 'osascript', 'curl', 'eval ', 'exec ', 'sudo', '>>', ' > ']) {
      assert.equal(code.includes(banned), false, `profile-lock.sh uses ${banned.trim()}`);
    }
    // The binary's path is compared with ps output and never run.
    for (const line of code.split('\n')) {
      assert.equal(/^\s*"?\$\{?chrome\b/.test(line), false, `profile-lock.sh runs the browser binary: ${line.trim()}`);
    }
    const commands = [...code.matchAll(/\$\(([a-z]+) /g)].map((match) => match[1]);
    assert.deepEqual(commands, ['readlink', 'ps', 'ps'], 'the only programs it runs are readlink and ps');
  });
});
