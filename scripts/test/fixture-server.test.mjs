// scripts/fixture-server.sh, run unchanged inside a sandbox against a stub
// server that has the same command line and health contract as the real one.
// Each sandbox uses its own free port, so these tests never touch a fixture
// server that is really running on 41731.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';

import { freePort, isAlive, makeSandbox } from './support/sandbox.mjs';

const cleanups = [];
test.after(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
});

async function sandbox(options = {}) {
  const port = await freePort();
  const box = makeSandbox({ ...options, port });
  cleanups.push(() => box.cleanup());
  return { box, port };
}

async function health(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/__health`, { signal: AbortSignal.timeout(2000) });
    return await response.json();
  } catch {
    return null;
  }
}

function recorded(box) {
  const [pid, started] = box.read('var/fixture-server/server.pid').split('\n');
  return { pid: Number(pid), started };
}

async function waitUntilDead(pid) {
  for (let attempt = 0; attempt < 50 && isAlive(pid); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return !isAlive(pid);
}

/** A long-lived process that is not the fixture server. */
function bystander() {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore' });
  cleanups.push(() => child.kill('SIGKILL'));
  return child;
}

test('status reports stopped, with exit 3, before anything is started', async () => {
  const { box } = await sandbox();
  const result = box.run('fixture-server.sh', ['status']);
  assert.equal(result.status, 3);
  assert.match(result.stdout, /fixture-server: stopped/);
});

test('start launches the server in the background, records its PID, and waits for /__health', async () => {
  const { box, port } = await sandbox();
  const result = box.run('fixture-server.sh', ['start']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, new RegExp(`fixture-server: started \\(pid \\d+\\) at http://127\\.0\\.0\\.1:${port}/`));

  // The script has returned and the server is already answering.
  assert.deepEqual(await health(port), { ok: true, port, fixtures: [] });

  const { pid, started } = recorded(box);
  assert.ok(isAlive(pid));
  assert.match(started, /\d{4}$/, 'the pidfile records the process start time');
  const log = box.read('var/fixture-server/server.log');
  assert.match(log, new RegExp(`starting node ${box.root}/fixtures/server/server\\.mjs --port ${port}`));
  assert.match(log, /stub fixture server on/);

  const status = box.run('fixture-server.sh', ['status']);
  assert.equal(status.status, 0);
  assert.match(status.stdout, new RegExp(`fixture-server: running \\(pid ${pid}\\)`));
});

test('start is idempotent: a second start keeps the same process', async () => {
  const { box, port } = await sandbox();
  assert.equal(box.run('fixture-server.sh', ['start']).status, 0);
  const first = recorded(box);
  const again = box.run('fixture-server.sh', ['start']);
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.match(again.stdout, new RegExp(`fixture-server: already running \\(pid ${first.pid}\\)`));
  assert.deepEqual(recorded(box), first);
  assert.ok(isAlive(first.pid));
  assert.equal((await health(port)).ok, true);
});

test('stop ends the recorded server, removes the pidfile, and is idempotent', async () => {
  const { box, port } = await sandbox();
  assert.equal(box.run('fixture-server.sh', ['start']).status, 0);
  const { pid } = recorded(box);

  const stop = box.run('fixture-server.sh', ['stop']);
  assert.equal(stop.status, 0, stop.stdout + stop.stderr);
  assert.match(stop.stdout, new RegExp(`fixture-server: stopped \\(pid ${pid}\\)`));
  assert.equal(isAlive(pid), false);
  assert.equal(box.exists('var/fixture-server/server.pid'), false);
  assert.equal(await health(port), null);

  const again = box.run('fixture-server.sh', ['stop']);
  assert.equal(again.status, 0);
  assert.match(again.stdout, /not running \(no recorded pid\)/);
  assert.equal(box.run('fixture-server.sh', ['status']).status, 3);

  // And it starts again cleanly afterwards.
  assert.equal(box.run('fixture-server.sh', ['start']).status, 0);
  assert.notEqual(recorded(box).pid, pid);
});

test('stop never signals a recorded PID that is some other process', async () => {
  const { box } = await sandbox();
  const other = bystander();
  box.write('var/fixture-server/server.pid', `${other.pid}\nMon Jan  1 00:00:00 2024\n`);

  const stop = box.run('fixture-server.sh', ['stop']);
  assert.equal(stop.status, 0);
  assert.match(stop.stdout, new RegExp(`pid ${other.pid} is no longer the fixture server; not signalling it`));
  assert.ok(isAlive(other.pid), 'the unrelated process must survive');
  assert.equal(box.exists('var/fixture-server/server.pid'), false);
});

test('stop never signals the right program with the wrong start time, so a reused PID is safe', async () => {
  const { box, port } = await sandbox();
  assert.equal(box.run('fixture-server.sh', ['start']).status, 0);
  const { pid } = recorded(box);
  cleanups.push(async () => {
    if (isAlive(pid)) process.kill(pid, 'SIGTERM');
    await waitUntilDead(pid);
  });

  // Same PID and same command line, but not the process this script started.
  box.write('var/fixture-server/server.pid', `${pid}\nMon Jan  1 00:00:00 2024\n`);
  const stop = box.run('fixture-server.sh', ['stop']);
  assert.equal(stop.status, 0);
  assert.match(stop.stdout, /not signalling it/);
  assert.ok(isAlive(pid), 'a process the script cannot prove it started must survive');
  assert.equal((await health(port)).ok, true);

  // With no record left, the running server is reported but never adopted.
  const status = box.run('fixture-server.sh', ['status']);
  assert.equal(status.status, 0);
  assert.match(status.stdout, new RegExp(`running at .* \\(pid ${pid}, not started by this script\\)`));
  const start = box.run('fixture-server.sh', ['start']);
  assert.equal(start.status, 0);
  assert.match(start.stdout, /not started by this script; left as it is/);
  assert.equal(box.exists('var/fixture-server/server.pid'), false, 'an unmanaged server is not adopted');
  const secondStop = box.run('fixture-server.sh', ['stop']);
  assert.equal(secondStop.status, 0);
  assert.match(secondStop.stdout, new RegExp(`pid ${pid} listens on .*; this script did not start it and will not stop it`));
  assert.ok(isAlive(pid));
});

test('start replaces a stale pidfile whose process is gone', async () => {
  const { box, port } = await sandbox();
  const gone = bystander();
  gone.kill('SIGKILL');
  await waitUntilDead(gone.pid);
  box.write('var/fixture-server/server.pid', `${gone.pid}\nMon Jan  1 00:00:00 2024\n`);

  assert.equal(box.run('fixture-server.sh', ['status']).status, 3);
  const start = box.run('fixture-server.sh', ['start']);
  assert.equal(start.status, 0, start.stdout + start.stderr);
  assert.match(start.stdout, /removing a stale pidfile/);
  assert.notEqual(recorded(box).pid, gone.pid);
  assert.equal((await health(port)).ok, true);
});

test('start refuses a port held by something that is not this fixture server', async () => {
  const { box, port } = await sandbox();
  const foreign = http.createServer((request, response) => response.end('not the fixture server'));
  await new Promise((resolve) => foreign.listen({ port, host: '127.0.0.1' }, resolve));
  cleanups.push(() => new Promise((resolve) => foreign.close(resolve)));

  const start = box.run('fixture-server.sh', ['start']);
  assert.equal(start.status, 1);
  assert.match(start.stderr, new RegExp(`127\\.0\\.0\\.1:${port} is in use by pid ${process.pid}, which is not this fixture server`));
  assert.equal(box.exists('var/fixture-server/server.pid'), false);
  assert.equal(box.run('fixture-server.sh', ['status']).status, 3);
});

test('start fails, shows the log, and leaves no pidfile when the server exits at once', async () => {
  const { box } = await sandbox({
    files: { 'fixtures/server/server.mjs': "console.error('stub server: cannot start');\nprocess.exit(1);\n" },
  });
  const start = box.run('fixture-server.sh', ['start']);
  assert.equal(start.status, 1);
  assert.match(start.stderr, /the server exited before it answered/);
  assert.match(start.stderr, /stub server: cannot start/);
  assert.equal(box.exists('var/fixture-server/server.pid'), false);
});

test('start fails clearly when the server script is missing', async () => {
  const { box } = await sandbox();
  const { rmSync } = await import('node:fs');
  rmSync(path.join(box.root, 'fixtures/server/server.mjs'));
  const start = box.run('fixture-server.sh', ['start']);
  assert.equal(start.status, 1);
  assert.match(start.stderr, /fixtures\/server\/server\.mjs is missing/);
});

test('any other argument is usage error 64', async () => {
  const { box } = await sandbox();
  for (const args of [[], ['restart'], ['start', 'stop'], ['--help']]) {
    const result = box.run('fixture-server.sh', args);
    assert.equal(result.status, 64, args.join(' '));
    assert.match(result.stderr, /usage: .*fixture-server\.sh start\|stop\|status/);
  }
  assert.equal(box.exists('var/fixture-server/server.pid'), false);
});
