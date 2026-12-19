#!/usr/bin/env node
// One deliberate run on a live subject's signed-out page, in one browser.
//
//   node scripts/live-subject.mjs --browser chrome|safari [--subject draftkings] [--dry-run]
//
// This is the only script in the repository that sends input to a live
// site, and it sends very little: on one declared control it adds a
// selection and removes it again, once through each channel (AXPress, the
// pointer, the keyboard). It captures the page before it starts and the slip
// while it holds the one selection. Then it stops.
//
// It decides nothing about what is allowed. Every input goes through the
// probe, which reads the site's reviewed policy file, the fixture parity
// record, and the run state from fixed places and refuses anything else:
// a page not verified signed out, a control the policy does not declare, a
// challenge, a gate, a pop-up nobody has reviewed, a page that moved. The
// first refusal or stop ends the run. Nothing here retries, works around a
// refusal, or presses anything a refusal named.
//
// It never runs as part of scripts/verify.sh. A person, or the supervisor
// inside the agreed scope, starts it on purpose; scripts/subject-evidence.mjs
// only checks afterwards that the record it wrote is complete.
//
// `--dry-run` does the read-only part (open, observe, judge, locate) and
// prints what it would do. It sends no input and arms nothing.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SUBJECTS = { draftkings: 'sportsbook.draftkings.com' };
export const BUNDLES = { chrome: 'com.google.Chrome', safari: 'com.apple.Safari' };
export const CHANNELS = ['ax-press', 'pointer', 'keyboard'];
export const ACTION_CLASSES = ['add-selection', 'remove-selection', 'toggle-section', 'switch-tab', 'enter-stake'];

// Why a probe call did not go through, in one word the record can hold.
export function reasonOf(result) {
  if (result.ok === true) {
    if (result.performed === false) return `not-performed:${result.reason ?? 'unknown'}`;
    if (result.reached === false) return 'not-reached-by-tab';
    return null;
  }
  const detail = result.pinFailure ?? result.refusal ?? result.errorKind ?? 'failed';
  return result.errorKind === 'stopped' || result.errorKind === 'page-condition' ? `stopped:${detail}` : `refused:${detail}`;
}

// The run itself, over a `probe(command, argv)` function and a few small
// effects, so that it can be tested without a browser.
//
// Returns { complete, stoppedAt, manifest, log }. `manifest` is what
// evidence.json holds when the run is complete.
export async function runLive({ browser, bundleID, origin, pagePath, policy, target, probe, capture, sleep, dryRun = false, before, handshake }) {
  const log = [];
  const note = (step, detail) => log.push({ step, ...detail });
  const stop = (stoppedAt, detail = {}) => {
    note('stopped', { at: stoppedAt, ...detail });
    return { complete: false, stoppedAt, manifest: null, log };
  };

  // 1. Read only. The page must be the declared one, clear, and signed out.
  const seen = await capture('after.json');
  note('observe', { ok: seen.ok === true, live: seen.live, path: seen.path, condition: seen.condition?.kind, signedOut: seen.signedOut, truncated: seen.truncated });
  if (seen.ok !== true) return stop('observe', { reason: reasonOf(seen) });
  if (seen.live !== true || seen.origin !== origin || seen.path !== pagePath) return stop('observe', { reason: 'not-the-declared-page' });
  if (seen.condition?.kind !== 'clear') return stop('observe', { reason: `page-condition:${seen.condition?.kind}` });
  if (seen.signedOut !== 'signed-out') return stop('observe', { reason: `not-signed-out:${seen.signedOut}` });

  // 2. What the policy allows on that capture. Counts only.
  const judged = await probe('judge', ['--capture', seen.out]);
  const allowed = (name) => judged.classes?.[name]?.decisions?.allow ?? 0;
  note('judge', { ok: judged.ok === true, addSelection: allowed('add-selection') });
  if (judged.ok !== true) return stop('judge', { reason: reasonOf(judged) });
  const declared = (policy.classes?.['add-selection'] ?? [])[0];
  if (!declared || allowed('add-selection') < 1) return stop('judge', { reason: 'no-control-allowed-for-add-selection' });

  // One control, by the class the policy declares, first on the page.
  const element = ['--dom-class', declared, '--index', '0'];
  const onPage = ['--expect-path', pagePath];
  const located = await probe('locate', [...target, ...element]);
  note('locate', { ok: located.ok === true, role: located.element?.role, checked: located.element?.checked });
  if (located.ok !== true) return stop('locate', { reason: reasonOf(located) });
  if (located.element?.checked !== '0') return stop('locate', { reason: 'control-is-not-an-unpressed-toggle' });

  const plan = CHANNELS.map((channel) => ({ channel, steps: ['add-selection', 'remove-selection'] }));
  if (dryRun) {
    note('dry-run', { wouldArm: true, control: { domClass: declared, index: 0 }, plan });
    return { complete: false, stoppedAt: 'dry-run', manifest: null, log };
  }

  // 3. The one deliberate step that brings the browser forward.
  const armed = await probe('arm', [...target, '--no-wait']);
  note('arm', { ok: armed.ok === true });
  if (armed.ok !== true) return stop('arm', { reason: reasonOf(armed) });

  const outcomes = new Map();
  let slipCaptured = null;
  let failure = null;
  try {
    for (const channel of CHANNELS) {
      for (const actionClass of ['add-selection', 'remove-selection']) {
        let result;
        if (channel === 'ax-press') {
          result = await probe('press', [...target, ...element, '--action-class', actionClass, ...onPage]);
        } else if (channel === 'pointer') {
          result = await probe('click', [...target, ...element, '--action-class', actionClass, ...onPage]);
        } else {
          const reach = await probe('tab-to', [...target, ...element, '--max', '60', ...onPage]);
          result = reasonOf(reach) === null
            ? await probe('key', [...target, ...element, '--action-class', actionClass, '--key', 'return', ...onPage])
            : reach;
        }
        const reason = reasonOf(result);
        note('action', { channel, actionClass, outcome: reason ?? 'effect-observed', policySHA256: result.policySHA256 ?? null });
        outcomes.set(`${actionClass}|${channel}`, reason ?? 'effect-observed');
        if (reason !== null) {
          failure = { channel, actionClass, reason };
          break;
        }
        if (actionClass === 'add-selection' && slipCaptured === null) {
          // The slip holding exactly one selection, captured read-only.
          await sleep(1200);
          const slip = await capture('populated-slip.json');
          note('capture-slip', { ok: slip.ok === true, signedOut: slip.signedOut, condition: slip.condition?.kind });
          if (slip.ok !== true) {
            failure = { channel, actionClass: 'capture-slip', reason: reasonOf(slip) };
            break;
          }
          slipCaptured = slip.out;
        }
        await sleep(1600);
      }
      if (failure) break;
    }
  } finally {
    const pid = target.includes('--pid') ? ['--pid', target[target.indexOf('--pid') + 1]] : [];
    const released = await probe('disarm', ['--bundle', bundleID, '--origin', origin, ...pid]);
    note('disarm', { ok: released.ok === true, actionsTaken: released.actionsTaken ?? null });
  }
  if (failure) return stop('action', failure);

  // 4. The record. A class the policy does not declare was not offered to
  //    the probe at all: nothing was pressed for it, on any channel.
  const actions = [];
  for (const actionClass of ACTION_CLASSES) {
    for (const channel of CHANNELS) {
      const outcome = outcomes.get(`${actionClass}|${channel}`)
        ?? ((policy.classes?.[actionClass] ?? []).length === 0 ? 'not-offered' : 'not-run');
      actions.push({ actionClass, channel, outcome });
    }
  }
  const manifest = {
    browser, bundleID, origin, path: pagePath,
    before, after: 'after.json', populatedSlip: 'populated-slip.json', judged: 'judged.json',
    handshake,
    actions,
  };
  return { complete: true, stoppedAt: null, manifest, judged, log };
}

// MARK: command line

function fail(message, code = 1) {
  console.error(`live-subject: ${message}`);
  process.exit(code);
}

async function main(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--dry-run') args.dryRun = true;
    else if (argv[i].startsWith('--') && argv[i + 1] !== undefined) { args[argv[i].slice(2)] = argv[i + 1]; i += 1; }
    else fail('usage: node scripts/live-subject.mjs --browser chrome|safari [--subject draftkings] [--dry-run]', 64);
  }
  const browser = args.browser;
  const subject = args.subject ?? 'draftkings';
  if (!BUNDLES[browser] || !SUBJECTS[subject]) fail('usage: node scripts/live-subject.mjs --browser chrome|safari [--subject draftkings] [--dry-run]', 64);

  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const PROBE = path.join(ROOT, 'var/DerivedData/Build/Products/Debug/A11yProbe');
  const bundleID = BUNDLES[browser];
  const host = SUBJECTS[subject];
  const directory = path.join(ROOT, 'var/live', subject, browser);
  const run = (command, list, options = {}) => spawnSync(command, list, { encoding: 'utf8', timeout: 90_000, cwd: ROOT, ...options });
  const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

  if (/"IOConsoleLocked" = Yes/.test(run('ioreg', ['-n', 'Root', '-d1']).stdout ?? '')) fail('the screen is locked (docs/HUMAN_TODO.md)');
  if (!existsSync(PROBE)) fail(`the probe is not built: ${PROBE}`);
  const policyFile = path.join(ROOT, 'rules/subjects', `${host}.policy.json`);
  if (!existsSync(policyFile)) fail(`no reviewed policy for ${host}`);
  const policy = JSON.parse(readFileSync(policyFile, 'utf8'));
  const origin = policy.origin;
  const pagePath = policy.paths[0];

  // Evidence that must already exist: parity for this browser, the
  // extension's handshake, and a capture taken before any repair.
  const read = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null);
  const parity = read(path.join(ROOT, `var/matrix/${browser}/parity.json`));
  if (!parity || parity.version !== 2 || parity.passed !== true) fail(`no passing fixture parity record for ${browser}: run node scripts/matrix.mjs --browser ${browser} --variant native`);
  const handshake = read(path.join(ROOT, `var/matrix/${browser}/handshake.json`));
  if (!handshake || handshake.present !== true || handshake.current !== true) fail(`the fixer extension has no current handshake in ${browser} (docs/HUMAN_TODO.md)`);
  mkdirSync(directory, { recursive: true });
  const before = readdirSync(directory).filter((name) => /^\d\d-.*\.json$/.test(name)).sort().pop();
  if (!before) fail(`no read-only capture of the page exists yet under var/live/${subject}/${browser}/`);

  // The browser and the page. Opening the address is navigation, the same
  // as typing it.
  const url = `${origin}${pagePath}`;
  let target = ['--bundle', bundleID, '--origin', origin];
  if (browser === 'chrome') {
    const profile = path.join(ROOT, 'var/profiles/chrome');
    const pidOf = () => run('pgrep', ['-f', '--', `--user-data-dir=${profile}`]).stdout.trim().split('\n').filter(Boolean)
      .find((pid) => !run('ps', ['-o', 'command=', '-p', pid]).stdout.includes('--type=')) ?? null;
    if (!pidOf()) {
      run('open', ['-g', '-n', '-a', 'Google Chrome', '--args', `--user-data-dir=${profile}`, '--profile-directory=Default',
        '--no-first-run', '--no-default-browser-check', '--force-renderer-accessibility=complete', url]);
      for (let i = 0; i < 40 && !pidOf(); i += 1) await sleep(250);
    }
    if (!pidOf()) fail('the dedicated Chrome instance did not start');
    target = [...target, '--pid', pidOf()];
  }
  const probe = async (command, list) => {
    const result = run(PROBE, [command, ...list]);
    try {
      return JSON.parse(result.stdout.trim().split('\n').pop());
    } catch {
      return { ok: false, errorKind: 'failed', error: `probe produced no JSON (exit ${result.status})` };
    }
  };
  let showing = await probe('observe', target);
  if (showing.ok !== true) {
    if (browser === 'safari') run('open', ['-g', '-a', 'Safari', url]);
    else run('open', ['-g', '-n', '-a', 'Google Chrome', '--args', `--user-data-dir=${path.join(ROOT, 'var/profiles/chrome')}`, '--profile-directory=Default', url]);
    for (let i = 0; i < 30 && showing.ok !== true; i += 1) {
      await sleep(1000);
      showing = await probe('observe', target);
    }
  }
  if (showing.ok !== true) fail(`${browser} does not show ${origin}: ${showing.error ?? 'unknown'}`);

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const capture = async (name) => {
    const out = path.join(directory, name);
    const seen = await probe('observe', [...target, '--out', out]);
    return { ...seen, out };
  };
  const result = await runLive({
    browser, bundleID, origin, pagePath, policy, target, probe, capture, sleep, dryRun: args.dryRun === true, before,
    handshake: { present: handshake.present, current: handshake.current, checkedAt: handshake.checkedAt, build: handshake.build },
  });

  // A run log, with outcomes and counts only, whatever happened.
  writeFileSync(path.join(directory, `run-${stamp}.json`), JSON.stringify({ browser, origin, path: pagePath, dryRun: args.dryRun === true, ...result, manifest: undefined, judged: undefined }, null, 2));
  for (const entry of result.log) console.log(JSON.stringify(entry));
  if (result.complete) {
    writeFileSync(path.join(directory, 'judged.json'), JSON.stringify(result.judged, null, 2));
    writeFileSync(path.join(directory, 'evidence.json'), JSON.stringify(result.manifest, null, 2));
    console.log(`\n${browser}: the run is complete. Record: var/live/${subject}/${browser}/evidence.json`);
    process.exit(0);
  }
  console.log(`\n${browser}: the run ${result.stoppedAt === 'dry-run' ? 'was a dry run; nothing was sent' : `stopped at ${result.stoppedAt}; no evidence record was written`}.`);
  process.exit(result.stoppedAt === 'dry-run' ? 0 : 2);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main(process.argv.slice(2));
}
