// Tests for the parts of scripts/live.sh that run nothing: its step list and
// its argument handling. The steps themselves need real browsers.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const run = (...argv) => spawnSync('/bin/bash', [path.join(ROOT, 'scripts/live.sh'), ...argv], { encoding: 'utf8', cwd: ROOT });

test('--list names every step and runs nothing', () => {
  const result = run('--list');
  assert.equal(result.status, 0);
  const names = result.stdout.trim().split('\n');
  assert.equal(new Set(names).size, names.length, 'step names are unique');
  // Each browser has its own steps; none is shared.
  for (const kind of ['native', 'checks-native', 'guards', 'repaired', 'checks-repaired']) {
    assert.ok(names.includes(`chrome-${kind}`), `chrome-${kind}`);
    assert.ok(names.includes(`safari-${kind}`), `safari-${kind}`);
  }
  assert.ok(names.includes('shell-audit') && names.includes('shell-repaired') && names.includes('subject-evidence'));
  assert.equal(names.at(-1), 'subject-evidence', 'the recorded-evidence check runs last');
});

test('an unknown step, a missing value, or an unknown flag is a usage error', () => {
  assert.equal(run('--only', 'chrome-native,nope').status, 64);
  assert.equal(run('--only').status, 64);
  assert.equal(run('--everything').status, 64);
});

test('every step runs a script that exists, and only loopback fixture runs or file checks', () => {
  const source = readFileSync(path.join(ROOT, 'scripts/live.sh'), 'utf8');
  const commands = [...source.matchAll(/^ {2}"[a-z-]+\|[^|]+\|(.+)"$/gm)].map((match) => match[1]);
  assert.ok(commands.length >= 15);
  for (const command of commands) {
    const [program, script] = command.split(' ');
    assert.equal(program, 'node');
    assert.ok(existsSync(path.join(ROOT, script)), `${script} exists`);
    assert.ok(['scripts/matrix.mjs', 'scripts/shell-audit.mjs', 'scripts/subject-evidence.mjs'].includes(script), script);
    assert.ok(!/https?:/.test(command), 'no step names a URL');
  }
});
