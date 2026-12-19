// Tests for the live run's control flow, with a scripted stand-in for the
// probe. No browser, no site, no input: what is checked is which probe
// commands the runner asks for, in what order, and when it stops.

import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { ACTION_CLASSES, CHANNELS, reasonOf, runLive } from '../live-subject.mjs';
import { problemsFor } from '../subject-evidence.mjs';

const ORIGIN = 'https://sportsbook.example';
const POLICY = { origin: ORIGIN, paths: ['/'], classes: { 'add-selection': ['odds-button'], 'remove-selection': ['odds-button'] } };
const INPUT = new Set(['arm', 'press', 'click', 'tab-to', 'key', 'type']);

// A probe that answers from a table and records every call.
function harness(overrides = {}) {
  const calls = [];
  const page = { ok: true, live: true, origin: ORIGIN, path: '/', condition: { kind: 'clear' }, signedOut: 'signed-out', truncated: false };
  const answers = {
    judge: { ok: true, classes: { 'add-selection': { decisions: { allow: 120 } } } },
    locate: { ok: true, element: { role: 'AXCheckBox', checked: '0' } },
    arm: { ok: true, armed: true },
    press: { ok: true, performed: true, policySHA256: 'a'.repeat(64) },
    click: { ok: true, performed: true },
    'tab-to': { ok: true, reached: true, tabs: 14 },
    key: { ok: true, performed: true },
    disarm: { ok: true, disarmed: true, actionsTaken: 8 },
    ...overrides,
  };
  const probe = async (command, argv) => {
    calls.push([command, ...argv]);
    const answer = answers[command];
    return typeof answer === 'function' ? answer(argv, calls) : answer;
  };
  const capture = async (name) => {
    calls.push(['observe', name]);
    const answer = overrides.observe ?? page;
    return { ...(typeof answer === 'function' ? answer(name) : answer), out: `/tmp/${name}` };
  };
  const options = {
    browser: 'chrome', bundleID: 'com.google.Chrome', origin: ORIGIN, pagePath: '/', policy: POLICY,
    target: ['--bundle', 'com.google.Chrome', '--origin', ORIGIN, '--pid', '4242'],
    probe, capture, sleep: async () => {}, before: '01-home.json', handshake: { present: true, current: true },
  };
  return { calls, options, sent: () => calls.filter(([command]) => INPUT.has(command)).map(([command]) => command) };
}

test('a clean run adds and removes once per channel, captures the slip once, and disarms', async () => {
  const { calls, options, sent } = harness();
  const result = await runLive(options);
  assert.equal(result.complete, true);
  assert.deepEqual(sent(), ['arm', 'press', 'press', 'click', 'click', 'tab-to', 'key', 'tab-to', 'key']);
  assert.deepEqual(calls.filter(([command]) => command === 'observe').map(([, name]) => name), ['after.json', 'populated-slip.json']);
  assert.equal(calls.at(-1)[0], 'disarm');
  assert.deepEqual(calls.at(-1).slice(1), ['--bundle', 'com.google.Chrome', '--origin', ORIGIN, '--pid', '4242']);
  // Every input names the declared page, the declared class, and one of the two allowed action classes.
  for (const call of calls.filter(([command]) => ['press', 'click', 'key', 'tab-to'].includes(command))) {
    assert.deepEqual(call.slice(call.indexOf('--expect-path'), call.indexOf('--expect-path') + 2), ['--expect-path', '/']);
    assert.deepEqual(call.slice(call.indexOf('--dom-class'), call.indexOf('--dom-class') + 4), ['--dom-class', 'odds-button', '--index', '0']);
    if (call[0] !== 'tab-to') assert.ok(['add-selection', 'remove-selection'].includes(call[call.indexOf('--action-class') + 1]));
  }
  // No flag that could replace the reviewed policy, the parity record, or the run state.
  assert.ok(!calls.flat().some((word) => ['--subject-policy', '--parity', '--state-dir', '--text', '--include-values'].includes(word)));
  // The record: both classes on all three channels, everything else not offered.
  const rows = result.manifest.actions;
  assert.equal(rows.length, ACTION_CLASSES.length * CHANNELS.length);
  assert.ok(rows.filter((row) => ['add-selection', 'remove-selection'].includes(row.actionClass)).every((row) => row.outcome === 'effect-observed'));
  assert.ok(rows.filter((row) => !['add-selection', 'remove-selection'].includes(row.actionClass)).every((row) => row.outcome === 'not-offered'));
});

test('the record a clean run writes is one the evidence check accepts', async () => {
  const { options } = harness();
  const result = await runLive({ ...options, browser: 'safari', bundleID: 'com.apple.Safari', before: 'before.json' });
  const root = mkdtempSync(path.join(os.tmpdir(), 'live-subject-'));
  const directory = path.join(root, 'var/live/demo/safari');
  mkdirSync(directory, { recursive: true });
  const capture = JSON.stringify({ origin: ORIGIN, signedOut: 'signed-out', tree: {} });
  for (const name of ['before.json', 'after.json', 'populated-slip.json']) writeFileSync(path.join(directory, name), capture);
  writeFileSync(path.join(directory, 'judged.json'), '{}');
  writeFileSync(path.join(directory, 'evidence.json'), JSON.stringify(result.manifest));
  assert.deepEqual(problemsFor(root, 'demo', 'safari'), []);
});

test('a page that is not clear, not signed out, or not the declared page stops before anything is armed', async () => {
  const pages = [
    [{ ok: true, live: true, origin: ORIGIN, path: '/', condition: { kind: 'challenge' }, signedOut: 'signed-out' }, /page-condition:challenge/],
    [{ ok: true, live: true, origin: ORIGIN, path: '/', condition: { kind: 'undeclared-dialog' }, signedOut: 'signed-out' }, /page-condition:undeclared-dialog/],
    [{ ok: true, live: true, origin: ORIGIN, path: '/', condition: { kind: 'clear' }, signedOut: 'ambiguous' }, /not-signed-out:ambiguous/],
    [{ ok: true, live: true, origin: ORIGIN, path: '/mybets', condition: { kind: 'clear' }, signedOut: 'signed-out' }, /not-the-declared-page/],
    [{ ok: true, live: false, origin: 'http://127.0.0.1:41731', path: '/', condition: { kind: 'clear' }, signedOut: 'signed-out' }, /not-the-declared-page/],
    [{ ok: false, errorKind: 'refused', refusal: 'not-signed-out' }, /refused:not-signed-out/],
  ];
  for (const [observe, pattern] of pages) {
    const { options, sent } = harness({ observe });
    const result = await runLive(options);
    assert.equal(result.complete, false);
    assert.equal(result.stoppedAt, 'observe');
    assert.match(result.log.at(-1).reason, pattern);
    assert.deepEqual(sent(), [], 'no input and no arm');
    assert.equal(result.manifest, null);
  }
});

test('nothing allowed, or a control that is not an unpressed toggle, stops before anything is armed', async () => {
  const none = harness({ judge: { ok: true, classes: { 'add-selection': { decisions: { 'class-not-declared': 800 } } } } });
  assert.equal((await runLive(none.options)).stoppedAt, 'judge');
  assert.deepEqual(none.sent(), []);
  const pressed = harness({ locate: { ok: true, element: { role: 'AXCheckBox', checked: '1' } } });
  assert.equal((await runLive(pressed.options)).stoppedAt, 'locate');
  assert.deepEqual(pressed.sent(), []);
});

test('the first refusal ends the run: no retry, no other channel, and the browser is released', async () => {
  const { calls, options, sent } = harness({ click: { ok: false, errorKind: 'target-invalid', pinFailure: 'pointer-not-on-target' } });
  const result = await runLive(options);
  assert.equal(result.complete, false);
  assert.equal(result.stoppedAt, 'action');
  assert.deepEqual(result.log.at(-1), { step: 'stopped', at: 'action', channel: 'pointer', actionClass: 'add-selection', reason: 'refused:pointer-not-on-target' });
  assert.deepEqual(sent(), ['arm', 'press', 'press', 'click'], 'one click was refused and nothing followed it');
  assert.equal(calls.at(-1)[0], 'disarm');
  assert.equal(result.manifest, null, 'an incomplete run writes no evidence record');
});

test('an action with no visible effect, and a control Tab cannot reach, each end the run', async () => {
  const noEffect = harness({ press: { ok: false, errorKind: 'stopped', error: 'input was sent, but the control did not change' } });
  const first = await runLive(noEffect.options);
  assert.equal(first.log.at(-1).reason, 'stopped:stopped');
  assert.deepEqual(noEffect.sent(), ['arm', 'press']);
  const unreachable = harness({ 'tab-to': { ok: true, reached: false, tabs: 60 } });
  const second = await runLive(unreachable.options);
  assert.equal(second.log.at(-1).reason, 'not-reached-by-tab');
  assert.deepEqual(unreachable.sent(), ['arm', 'press', 'press', 'click', 'click', 'tab-to'], 'no key was sent to a control that never took focus');
});

test('a slip that cannot be captured after the first add ends the run', async () => {
  let observed = 0;
  const { options, sent } = harness({
    observe: () => {
      observed += 1;
      return observed === 1
        ? { ok: true, live: true, origin: ORIGIN, path: '/', condition: { kind: 'clear' }, signedOut: 'signed-out' }
        : { ok: false, errorKind: 'refused', refusal: 'not-signed-out' };
    },
  });
  const result = await runLive(options);
  assert.equal(result.stoppedAt, 'action');
  assert.equal(result.log.at(-1).actionClass, 'capture-slip');
  assert.deepEqual(sent(), ['arm', 'press']);
});

test('a dry run reads and plans and sends nothing', async () => {
  const { calls, options, sent } = harness();
  const result = await runLive({ ...options, dryRun: true });
  assert.equal(result.stoppedAt, 'dry-run');
  assert.deepEqual(sent(), []);
  assert.deepEqual(calls.map(([command]) => command), ['observe', 'judge', 'locate']);
  assert.equal(result.log.at(-1).plan.length, 3);
});

test('a failed call is named by its most specific reason', () => {
  assert.equal(reasonOf({ ok: true, performed: true }), null);
  assert.equal(reasonOf({ ok: true, performed: false, reason: 'no-ax-press-action' }), 'not-performed:no-ax-press-action');
  assert.equal(reasonOf({ ok: false, errorKind: 'refused', refusal: 'refused-control' }), 'refused:refused-control');
  assert.equal(reasonOf({ ok: false, errorKind: 'target-invalid', pinFailure: 'off-path' }), 'refused:off-path');
  assert.equal(reasonOf({ ok: false, errorKind: 'page-condition' }), 'stopped:page-condition');
  assert.equal(reasonOf({ ok: false }), 'refused:failed');
});
