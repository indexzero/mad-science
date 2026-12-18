// Tests for the recorded-evidence check. Everything is built in a temporary
// directory; nothing is read from this repository's var/.

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { ACTION_CLASSES, CHANNELS, problemsFor } from '../subject-evidence.mjs';

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../subject-evidence.mjs');
const ORIGIN = 'https://sportsbook.example';

function build(browser, change = (manifest) => manifest, files = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'subject-evidence-'));
  const directory = path.join(root, 'var/live/demo', browser);
  mkdirSync(directory, { recursive: true });
  const capture = { origin: ORIGIN, signedOut: 'signed-out', tree: { role: 'AXWebArea' } };
  const all = { 'before.json': capture, 'after.json': capture, 'slip.json': capture, 'judged.json': { classes: {} }, ...files };
  for (const [name, content] of Object.entries(all)) {
    if (content !== null) writeFileSync(path.join(directory, name), typeof content === 'string' ? content : JSON.stringify(content));
  }
  const manifest = change({
    browser, bundleID: `com.example.${browser}`, origin: ORIGIN, path: '/',
    before: 'before.json', after: 'after.json', populatedSlip: 'slip.json', judged: 'judged.json',
    handshake: { present: true, current: true },
    actions: ACTION_CLASSES.flatMap((actionClass) => CHANNELS.map((channel) => ({ actionClass, channel, outcome: 'effect-observed' }))),
  });
  if (manifest !== null) writeFileSync(path.join(directory, 'evidence.json'), JSON.stringify(manifest));
  return root;
}

test('complete evidence has no problems', () => {
  assert.deepEqual(problemsFor(build('safari'), 'demo', 'safari'), []);
});

test('a missing manifest is the one problem reported', () => {
  const problems = problemsFor(build('chrome', () => null), 'demo', 'chrome');
  assert.equal(problems.length, 1);
  assert.match(problems[0], /no manifest/);
});

test('each missing or wrong piece is named', () => {
  const cases = [
    [(m) => ({ ...m, browser: 'chrome' }), /says browser "chrome"/],
    [(m) => ({ ...m, origin: 'https://*.example' }), /not one exact https origin/],
    [(m) => ({ ...m, after: 'missing.json' }), /after file is missing/],
    [(m) => ({ ...m, before: '../chrome/before.json' }), /outside/],
    [(m) => ({ ...m, handshake: { present: true, current: false } }), /no current extension handshake/],
    [(m) => ({ ...m, actions: m.actions.slice(1) }), /add-selection through ax-press: 0 rows/],
    [(m) => ({ ...m, actions: m.actions.map((row, index) => (index === 1 ? { ...row, outcome: 'no-effect' } : row)) }), /add-selection: the channels disagree/],
    [(m) => ({ ...m, actions: [...m.actions, { actionClass: 'place-bet', channel: 'pointer', outcome: 'x' }] }), /not one of the allowed/],
  ];
  for (const [change, pattern] of cases) {
    const problems = problemsFor(build('safari', change), 'demo', 'safari');
    assert.ok(problems.some((problem) => pattern.test(problem)), `${pattern}: ${problems.join(' | ')}`);
  }
});

test('a capture taken signed in, or on another origin, is a problem', () => {
  const signedIn = build('safari', (m) => m, { 'slip.json': { origin: ORIGIN, signedOut: 'ambiguous' } });
  assert.ok(problemsFor(signedIn, 'demo', 'safari').some((problem) => /populatedSlip was not captured signed out/.test(problem)));
  const elsewhere = build('safari', (m) => m, { 'after.json': { origin: 'https://www.example', signedOut: 'signed-out' } });
  assert.ok(problemsFor(elsewhere, 'demo', 'safari').some((problem) => /after was captured on https:\/\/www.example/.test(problem)));
});

test('a class the page does not offer is complete when all three channels say so', () => {
  const root = build('chrome', (m) => ({
    ...m, actions: m.actions.map((row) => (row.actionClass === 'switch-tab' ? { ...row, outcome: 'not-offered' } : row)),
  }));
  assert.deepEqual(problemsFor(root, 'demo', 'chrome'), []);
});

test('the command fails when one browser is incomplete and says which', () => {
  const root = build('safari');
  const result = spawnSync(process.execPath, [SCRIPT, '--root', root, '--subject', 'demo'], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /PASS {2}safari/);
  assert.match(result.stdout, /FAIL {2}chrome/);
  assert.equal(spawnSync(process.execPath, [SCRIPT, '--nope'], { encoding: 'utf8' }).status, 64);
  // Both complete: exit 0.
  const both = build('safari');
  const chromeRoot = build('chrome');
  execFileSync('cp', ['-R', path.join(chromeRoot, 'var/live/demo/chrome'), path.join(both, 'var/live/demo/chrome')]);
  assert.equal(spawnSync(process.execPath, [SCRIPT, '--root', both, '--subject', 'demo'], { encoding: 'utf8' }).status, 0);
});
