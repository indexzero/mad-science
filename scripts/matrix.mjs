#!/usr/bin/env node
// Fixture action-parity matrix for one installed browser.
//
// For every actionable fixture it runs fresh-load trials through three
// channels (AXPress, a trusted pointer click, and keyboard navigation plus
// Space and Return) and checks the declared effect against the fixture
// server's journal and the page's status region. Results for each browser
// are written separately and are never pooled.
//
// Usage:
//   node scripts/matrix.mjs --browser chrome|safari|shell [--variant native|barrier|repaired]
//                           [--channels ax-press,pointer,keyboard] [--fixtures a,b]
//
// `--channels capture` loads each page and saves its tree. `--channels checks`
// runs the accessibility-tree checks in scripts/lib/ax-checks.mjs instead of
// the action trials: names, states, error association, modal focus, live
// regions, and pages that must stay unchanged. `--channels guards` checks
// that the probe refuses to act when the target is not what was declared:
// another page, another origin, the browser not in front, the emergency
// stop set, or a control it never presses.
//
// Loopback fixtures only. This script never opens a non-loopback URL.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { pageFor, scenariosFor } from './lib/ax-checks.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PROBE = join(ROOT, 'var/DerivedData/Build/Products/Debug/A11yProbe');
// Rules pin port 41731, so a repaired run must use it. Native and barrier
// runs need no rule to match, so they use a private port and their own
// in-process server, and cannot collide with anything else on this machine.
const RULE_PORT = 41731;
const PRIVATE_PORT = 41741;
const CHROME_APP = 'Google Chrome';
// The one dedicated profile, shared with browser-adapters/chrome/launch.sh, so
// the extension a person loads there once is the one a repaired run meets.
const CHROME_PROFILE = join(ROOT, 'var/profiles/chrome');
// Chrome's complete accessibility mode from the first frame, so every
// capture sees the tree a screen-reader user's Chrome would build.
const CHROME_FLAGS = ['--profile-directory=Default', '--no-first-run', '--no-default-browser-check', '--force-renderer-accessibility=complete'];
// The WKWebView development shell, built by the Xcode project.
const SHELL_APP = join(ROOT, 'var/DerivedData/Build/Products/Debug/A11yHarness.app');
const SHELL_BUNDLE = 'com.indexzero.madscience.a11y-harness';

// Engine differences that have been measured, written up with their user
// impact in docs/divergences.md, and are therefore not failures of the
// harness. Each names one browser, one page variant, one fixture, one
// channel, and the exact outcome. Anything else that fails, fails.
const KNOWN_DIVERGENCES = [
  {
    id: 'D1', browser: 'safari', variant: 'native', fixture: 'fixture-market-disclosure',
    channel: 'ax-press', outcome: 'no-ax-press-action',
  },
  // The development shell is WebKit too and shows the same thing.
  {
    id: 'D1', browser: 'shell', variant: 'native', fixture: 'fixture-market-disclosure',
    channel: 'ax-press', outcome: 'no-ax-press-action',
  },
];

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i].startsWith('--') || argv[i + 1] === undefined) throw new Error(`bad argument ${argv[i]}`);
    out[argv[i].slice(2)] = argv[i + 1];
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const browser = args.browser;
if (!['chrome', 'safari', 'shell'].includes(browser)) {
  console.error('usage: matrix.mjs --browser chrome|safari|shell [--variant native|barrier|repaired] [--channels ...] [--fixtures ...]');
  process.exit(64);
}
const variant = args.variant ?? 'native';
if (!['native', 'barrier', 'repaired'].includes(variant)) throw new Error(`unknown variant ${variant}`);
// `--channels capture` loads each page and saves its tree, and sends no input.
const channels = (args.channels ?? 'ax-press,pointer,keyboard').split(',');
const captureOnly = channels.length === 1 && channels[0] === 'capture';
const checksOnly = channels.length === 1 && channels[0] === 'checks';
const guardsOnly = channels.length === 1 && channels[0] === 'guards';
const onlyFixtures = args.fixtures ? new Set(args.fixtures.split(',')) : null;
const bundleID = browser === 'chrome' ? 'com.google.Chrome' : browser === 'safari' ? 'com.apple.Safari' : SHELL_BUNDLE;
const PORT = args.port ? Number(args.port) : variant === 'repaired' ? RULE_PORT : PRIVATE_PORT;
const ORIGIN = `http://127.0.0.1:${PORT}`;
// A second loopback origin, used only to show that a page on an origin the
// run did not name is refused.
const OTHER_ORIGIN = `http://127.0.0.1:${PORT + 1}`;

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// With the screen locked no application opens a window and no browser shows
// its page to the accessibility API, so every trial would fail for a reason
// that hides this one. The run stops here; nothing tries to get past a lock.
if (/"IOConsoleLocked" = Yes/.test(spawnSync('ioreg', ['-n', 'Root', '-d1'], { encoding: 'utf8' }).stdout ?? '')) {
  console.error('matrix: the screen is locked. Nothing can be measured in a browser until it is unlocked (docs/HUMAN_TODO.md).');
  process.exit(3);
}

function run(command, argv, options = {}) {
  const result = spawnSync(command, argv, { encoding: 'utf8', timeout: 60_000, ...options });
  return { code: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function probe(command, argv) {
  const result = run(PROBE, [command, ...argv], { cwd: ROOT });
  try {
    return JSON.parse(result.stdout.trim().split('\n').pop());
  } catch {
    return { ok: false, error: `probe produced no JSON (exit ${result.code}): ${result.stderr.slice(0, 200)}` };
  }
}

// MARK: fixture server

// One request per connection, and one retry. A pooled keep-alive socket can
// be closed by the server in the seconds between two probe calls.
async function request(path, init = {}) {
  const options = { ...init, headers: { connection: 'close', ...(init.headers ?? {}) } };
  try {
    return await fetch(`${ORIGIN}${path}`, options);
  } catch {
    await sleep(200);
    return await fetch(`${ORIGIN}${path}`, options);
  }
}

async function health() {
  try {
    const response = await request('/__health');
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
}

let ownServer = null;
async function ensureServer() {
  if (await health()) {
    if (PORT !== RULE_PORT) throw new Error(`port ${PORT} is already in use; pass --port`);
    return 'reused the fixture server already running on the rule port';
  }
  const { createFixtureServer } = await import(join(ROOT, 'fixtures/server/server.mjs'));
  ownServer = await createFixtureServer({ port: PORT });
  if (!(await health())) throw new Error('the fixture server did not start');
  return 'started an in-process fixture server';
}

async function journal() {
  const response = await request('/__journal');
  return (await response.json()).entries ?? [];
}

async function resetJournal() {
  await request('/__journal/reset', { method: 'POST' });
}

// MARK: browser control (navigation only; never a page action)

let armed = false;
let chromePID = null;
let shellPID = null;
let trialCounter = 0;

// The shell is one window and one tab, so a fresh load is a fresh launch.
async function relaunchShell(url) {
  if (shellPID) {
    if (armed) probe('disarm', ['--bundle', bundleID, '--pid', String(shellPID)]);
    try { process.kill(shellPID, 'SIGTERM'); } catch { /* already gone */ }
    for (let i = 0; i < 40 && run('ps', ['-p', String(shellPID)]).code === 0; i += 1) await sleep(100);
    shellPID = null;
  }
  if (!existsSync(SHELL_APP)) throw new Error(`the shell is not built: ${SHELL_APP}`);
  const extra = variant === 'repaired' ? [] : ['--no-userscripts'];
  run('open', ['-g', '-n', SHELL_APP, '--args', '--root', ROOT, '--url', url, ...extra]);
  for (let i = 0; i < 60 && !shellPID; i += 1) {
    const listing = run('pgrep', ['-f', '--', `A11yHarness.app/Contents/MacOS/A11yHarness.*${url.replace(/[.?]/g, '\\$&')}`]).stdout.trim().split('\n').filter(Boolean);
    if (listing.length > 0) shellPID = Number(listing[0]);
    else await sleep(150);
  }
  if (!shellPID) throw new Error('the shell did not start');
  armed = false;
}

function chromeMainPIDs() {
  return run('pgrep', ['-f', '--', `--user-data-dir=${CHROME_PROFILE}`]).stdout.trim().split('\n').filter(Boolean)
    .filter((pid) => !run('ps', ['-o', 'command=', '-p', pid]).stdout.includes('--type='));
}

function chromeBrowserPID() {
  const listing = run('pgrep', ['-f', '--', `--user-data-dir=${CHROME_PROFILE}`]).stdout.trim().split('\n').filter(Boolean);
  for (const pid of listing) {
    const commandLine = run('ps', ['-o', 'command=', '-p', pid]).stdout;
    if (commandLine.includes(CHROME_APP) && !commandLine.includes('--type=')) return Number(pid);
  }
  return null;
}

async function openFresh(path, origin = ORIGIN) {
  trialCounter += 1;
  if (!path.startsWith('/')) throw new Error('path must be absolute');
  if (origin !== ORIGIN && origin !== OTHER_ORIGIN) throw new Error('loopback fixture origins only');
  const url = `${origin}${path}?trial=${trialCounter}`;
  if (browser === 'shell') {
    await relaunchShell(url);
  } else if (browser === 'chrome') {
    mkdirSync(CHROME_PROFILE, { recursive: true });
    run('open', ['-g', '-n', '-a', CHROME_APP, '--args', `--user-data-dir=${CHROME_PROFILE}`, ...CHROME_FLAGS, url]);
    for (let i = 0; i < 40 && !chromePID; i += 1) {
      chromePID = chromeBrowserPID();
      if (!chromePID) await sleep(250);
    }
    if (!chromePID) throw new Error('the dedicated Chrome instance did not start');
  } else {
    // Reuse one Safari tab that already shows the fixture origin; open a new
    // one only the first time. Setting a tab's URL is navigation, the same
    // as typing an address.
    const script = `
      tell application "Safari"
        repeat with w in windows
          repeat with t in tabs of w
            if (URL of t) starts with "${ORIGIN}/" or (URL of t) starts with "${OTHER_ORIGIN}/" then
              set URL of t to "${url}"
              set current tab of w to t
              return "reused"
            end if
          end repeat
        end repeat
      end tell
      return "none"`;
    const reused = run('osascript', ['-e', script]).stdout.trim();
    if (reused !== 'reused') run('open', ['-g', '-a', 'Safari', url]);
  }
  return url;
}

function target() {
  const base = ['--bundle', bundleID, '--origin', ORIGIN];
  if (browser === 'chrome') return [...base, '--pid', String(chromePID)];
  if (browser === 'shell') return [...base, '--pid', String(shellPID)];
  return base;
}

async function waitForElement(domID, timeoutMs = 12_000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = probe('locate', [...target(), '--dom-id', domID]);
    if (last.ok) return last;
    await sleep(350);
  }
  return last ?? { ok: false, error: 'timed out' };
}

// Waits for this trial's own load, identified by its trial marker, so a
// page left over from the previous trial is never mistaken for a fresh one.
async function waitForPath(path, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const seen = probe('observe', target());
    if (seen.ok && seen.path === path && seen.query === `trial=${trialCounter}`) return seen;
    await sleep(350);
  }
  return null;
}

function statusText() {
  const located = probe('locate', [...target(), '--dom-id', 'status']);
  return located.ok ? located.element.text : null;
}

// The rule's own declared DOM assertion, read through the accessibility
// tree. "not-exposed" means the browser gives that element no node of its
// own (an inline element, or content made inert by a modal dialog).
function domAssertion(rule) {
  const declared = rule.expect?.dom;
  const id = declared && /^#([\w-]+)$/.exec(declared.selector)?.[1];
  if (!id) return 'not-declared';
  const located = probe('locate', [...target(), '--dom-id', id]);
  if (!located.ok) return 'not-exposed';
  return located.element.text.includes(declared.textIncludes) ? 'pass' : 'fail';
}

// A probe call can land in the instant a browser is swapping tabs. Retry a
// target error once; anything else is a real answer.
async function act(command, argv) {
  let result = probe(command, argv);
  if (!result.ok && result.errorKind === 'target') {
    await sleep(1200);
    result = probe(command, argv);
    if (result.ok) result.retried = true;
  }
  return result;
}

// MARK: accessibility-tree checks

// What a scenario may do: read the tree, and act on one element by DOM id.
// Every action goes through the probe and its policy, like a trial does.
function checkContext(page, allRules) {
  const onPage = ['--expect-path', page];
  const outcome = (result) => ({ ok: result.ok === true && result.performed !== false && result.reached !== false, error: result.error ?? (result.reached === false ? 'not reachable by Tab' : result.performed === false ? 'no press action' : '') });
  let captures = 0;
  return {
    variant,
    browser,
    sleep,
    ruleName: (id) => allRules.find((rule) => rule.id === id)?.expect?.axName ?? null,
    async capture() {
      captures += 1;
      const file = join(ROOT, `var/matrix/${browser}/checks/${variant}${page.replace(/\.html$/, '')}-${captures}.json`);
      mkdirSync(dirname(file), { recursive: true });
      const seen = probe('observe', [...target(), '--out', file]);
      return seen.ok ? JSON.parse(readFileSync(file, 'utf8')).tree : null;
    },
    async press(id, actionClass) {
      return outcome(await act('press', [...target(), '--dom-id', id, '--action-class', actionClass, ...onPage]));
    },
    async click(id, actionClass) {
      // The shell hosts its web view inside a SwiftUI container, and the
      // accessibility hit test at a point stops at that container, so the
      // probe rightly refuses a pointer click there. The shell's checks act
      // through AXPress; the pointer is measured in Safari and Chrome.
      if (browser === 'shell') {
        return outcome(await act('press', [...target(), '--dom-id', id, '--action-class', actionClass, ...onPage]));
      }
      const arming = ensureArmed();
      if (!arming.ok) return { ok: false, error: arming.error };
      return outcome(await act('click', [...target(), '--dom-id', id, '--action-class', actionClass, ...onPage]));
    },
    async tabTo(id) {
      const arming = ensureArmed();
      if (!arming.ok) return { ok: false, error: arming.error };
      let reach = probe('tab-to', [...target(), '--dom-id', id, '--max', '25', ...onPage]);
      if (reach.ok && !reach.reached && browser !== 'chrome') {
        reach = probe('tab-to', [...target(), '--dom-id', id, '--max', '25', '--option-tab', ...onPage]);
      }
      return outcome(reach);
    },
    async type(id, digits) {
      return outcome(probe('type', [...target(), '--dom-id', id, '--text', digits, ...onPage]));
    },
    async key(id, actionClass, name) {
      return outcome(probe('key', [...target(), '--dom-id', id, '--action-class', actionClass, '--key', name, ...onPage]));
    },
  };
}

async function runChecks(allRules) {
  const results = [];
  for (const scenario of scenariosFor(variant, onlyFixtures)) {
    const page = pageFor(scenario, variant);
    if (!existsSync(join(ROOT, 'fixtures/pages', page.slice(1)))) continue;
    await openFresh(page);
    let checks;
    if (!(await waitForPath(page))) {
      checks = [{ check: 'the page loaded', pass: false, detail: 'page-did-not-load' }];
    } else {
      await sleep(500);
      try {
        checks = await scenario.run(checkContext(page, allRules));
      } catch (error) {
        checks = [{ check: 'the scenario ran', pass: false, detail: String(error?.message ?? error) }];
      }
    }
    for (const item of checks) {
      results.push({ fixture: scenario.fixture, page, about: scenario.about, ...item });
      console.log(`${item.pass ? 'PASS' : 'FAIL'}  ${browser.padEnd(6)} ${variant.padEnd(8)} ${scenario.fixture.padEnd(18)} ${item.check}${item.pass || !item.detail ? '' : `  (${item.detail})`}`);
    }
  }
  return results;
}

// MARK: extension handshake

// A repaired run in Safari or Chrome needs the fixer extension loaded and
// allowed on the fixture origin. Loading it is a person's click, so the run
// checks for it and never assumes it: the extension's content script posts
// each event to the page's own loopback journal, and a `ready` event there
// is the handshake. The build it names must be the one on disk.
async function fixerHandshake() {
  await resetJournal();
  await openFresh('/odds-cell.html');
  await waitForPath('/odds-cell.html');
  let ready = null;
  for (let i = 0; i < 24 && !ready; i += 1) {
    ready = (await journal()).find((entry) => entry.kind === 'fixer' && entry.event?.kind === 'ready') ?? null;
    if (!ready) await sleep(250);
  }
  const expected = JSON.parse(readFileSync(join(ROOT, 'core/dist/bootstrap.json'), 'utf8')).build;
  const result = {
    browser, origin: ORIGIN, checkedAt: new Date().toISOString(),
    present: ready !== null,
    adapter: ready?.event.adapter ?? null,
    build: ready?.event.build ?? null,
    expectedBuild: expected,
    current: ready !== null && ready.event.build?.coreHash === expected.coreHash && ready.event.build?.rulesHash === expected.rulesHash,
  };
  mkdirSync(join(ROOT, `var/matrix/${browser}`), { recursive: true });
  writeFileSync(join(ROOT, `var/matrix/${browser}/handshake.json`), JSON.stringify(result, null, 2));
  return result;
}

// MARK: target guards

// Each guard sets up one way the target can be wrong, asks the probe to act,
// and passes only if the probe refuses for the expected reason and the
// fixture server's journal shows that nothing happened.
async function runGuards() {
  const pageA = variant === 'native' ? '/odds-cell.native.html' : '/odds-cell.html';
  // Another page of the same origin that has a control with the same DOM id.
  const pageB = '/author-correct.html';
  const promo = variant === 'native' ? '/promo-overlay.native.html' : '/promo-overlay.html';
  const control = ['--dom-id', 'odds-home', '--action-class', 'add-selection', '--expect-path', pageA];
  const stopFile = join(ROOT, 'var/probe-state/STOP');
  const calls = async () => (await journal()).filter((entry) => entry.kind === 'api').length;
  const results = [];

  async function expectRefusal(guard, command, argv, wanted) {
    const result = probe(command, [...target(), ...argv]);
    const got = { ok: result.ok === true, errorKind: result.errorKind ?? null, pinFailure: result.pinFailure ?? null, refusal: result.refusal ?? null };
    const reason = got.pinFailure ?? got.refusal ?? got.errorKind;
    const apiCalls = await calls();
    const pass = !got.ok && wanted.includes(reason) && apiCalls === 0;
    results.push({ guard, command, wanted, got, reason, apiCalls, pass });
    console.log(`${pass ? 'PASS' : 'FAIL'}  ${browser.padEnd(6)} ${guard.padEnd(44)} ${command.padEnd(6)} refused: ${reason ?? 'no'}${apiCalls ? `  (${apiCalls} API call(s) happened)` : ''}`);
  }

  // 0. The control case: the declared page, in front, is acted on once.
  await resetJournal();
  await openFresh(pageA);
  await waitForPath(pageA);
  await waitForElement('odds-home');
  ensureArmed();
  const acted = await act('click', [...target(), ...control]);
  await sleep(700);
  const baseline = await calls();
  results.push({ guard: 'the declared page, in front', command: 'click', wanted: ['performed'], got: { ok: acted.ok === true }, apiCalls: baseline, pass: acted.ok === true && baseline === 1 });
  console.log(`${acted.ok && baseline === 1 ? 'PASS' : 'FAIL'}  ${browser.padEnd(6)} ${'the declared page, in front'.padEnd(44)} click  performed, ${baseline} API call(s)${acted.ok ? '' : `  (${acted.error})`}`);

  // 1. Another page of the same origin is showing: a new tab in Chrome, a
  //    navigation in Safari, a relaunch in the shell.
  await resetJournal();
  await openFresh(pageB);
  await waitForPath(pageB);
  await waitForElement('odds-home');
  ensureArmed();
  for (const command of ['press', 'click']) await expectRefusal('another page of the same origin is showing', command, control, ['off-path']);
  await expectRefusal('another page of the same origin is showing', 'key', [...control, '--key', 'return'], ['off-path']);

  // 2. No declared page at all on a fixture is allowed; a wrong action class
  //    and a missing one are not.
  await expectRefusal('no action class is declared', 'press', ['--dom-id', 'odds-home', '--expect-path', pageB], ['no-action-class', 'usage']);

  // 3. A control the probe never presses, under any class.
  await resetJournal();
  await openFresh(promo);
  await waitForPath(promo);
  await waitForElement('promo-claim');
  await sleep(600);
  for (const actionClass of ['dismiss-overlay', 'add-selection', 'toggle-section']) {
    await expectRefusal(`the claim control, as ${actionClass}`, 'press',
      ['--dom-id', 'promo-claim', '--action-class', actionClass, '--expect-path', promo], ['refused-control', 'acceptStyleControl', 'accept-style-control']);
  }

  // 4. The emergency stop is set.
  await resetJournal();
  await openFresh(pageA);
  await waitForPath(pageA);
  await waitForElement('odds-home');
  ensureArmed();
  mkdirSync(dirname(stopFile), { recursive: true });
  writeFileSync(stopFile, 'set by the guard check\n');
  try {
    for (const command of ['press', 'click']) await expectRefusal('the emergency stop is set', command, control, ['stopped']);
  } finally {
    rmSync(stopFile, { force: true });
  }

  // 5. The browser is not in front: input would go wherever focus is.
  if (armed) {
    const pid = browser === 'chrome' ? chromePID : browser === 'shell' ? shellPID : null;
    probe('disarm', pid ? ['--bundle', bundleID, '--pid', String(pid)] : ['--bundle', bundleID]);
    armed = false;
    await sleep(900);
  }
  await expectRefusal('the browser is not in front', 'click', control, ['not-frontmost', 'window-not-focused']);
  await expectRefusal('the browser is not in front', 'key', [...control, '--key', 'return'], ['not-frontmost', 'window-not-focused']);

  // 6. A page on an origin the run did not name.
  const { createFixtureServer } = await import(join(ROOT, 'fixtures/server/server.mjs'));
  const other = await createFixtureServer({ port: PORT + 1 });
  try {
    await openFresh(pageA, OTHER_ORIGIN);
    await sleep(browser === 'shell' ? 3500 : 3000);
    if (browser !== 'shell') ensureArmed();
    for (const command of ['press', 'click']) {
      await expectRefusal('a page on another origin is showing', command, control, ['off-origin', 'no-web-area', 'target', 'window-gone']);
    }
    const elsewhere = await (await fetch(`${OTHER_ORIGIN}/__journal`, { headers: { connection: 'close' } })).json();
    const strayCalls = (elsewhere.entries ?? []).filter((entry) => entry.kind === 'api').length;
    results.push({ guard: 'a page on another origin is showing', command: 'journal', wanted: ['no API call on the other origin'], apiCalls: strayCalls, pass: strayCalls === 0 });
    console.log(`${strayCalls === 0 ? 'PASS' : 'FAIL'}  ${browser.padEnd(6)} ${'a page on another origin is showing'.padEnd(44)} the other origin's journal shows ${strayCalls} API call(s)`);
    // Bring the tab back so cleanup finds it.
    await openFresh(pageA);
    await waitForPath(pageA);
  } finally {
    other.close();
  }
  return results;
}

function cleanup() {
  if (browser === 'shell' && shellPID) {
    try { process.kill(shellPID, 'SIGTERM'); } catch { /* already gone */ }
  }
  if (browser === 'chrome' && chromePID) {
    // The dedicated instance is ours; confirm it before ending it.
    const commandLine = run('ps', ['-o', 'command=', '-p', String(chromePID)]).stdout;
    if (commandLine.includes(`--user-data-dir=${CHROME_PROFILE}`)) process.kill(chromePID, 'SIGTERM');
  }
  if (browser === 'safari') {
    probe('disarm', ['--bundle', bundleID]);
    run('osascript', ['-e', `
      tell application "Safari"
        repeat with w in windows
          set doomed to {}
          repeat with t in tabs of w
            if (URL of t) starts with "${ORIGIN}/" or (URL of t) starts with "${OTHER_ORIGIN}/" then set end of doomed to t
          end repeat
          repeat with t in doomed
            close t
          end repeat
        end repeat
      end tell`]);
  }
  if (ownServer) ownServer.close();
}

// MARK: the matrix

function pagePath(rule) {
  const base = rule.scope.path;
  return variant === 'native' ? base.replace(/\.html$/, '.native.html') : base;
}

function domIDFor(rule) {
  const byTestID = /\[data-testid=['"]([^'"]+)['"]\]/.exec(rule.selector);
  if (byTestID) return byTestID[1];
  const byID = /^#([\w-]+)$/.exec(rule.selector);
  return byID ? byID[1] : null;
}

function ensureArmed() {
  if (armed) return { ok: true };
  let result = probe('arm', [...target(), '--no-wait']);
  if (!result.ok) {
    // Say what the browser looked like, by structure only, then try once more.
    const seen = probe('targets', browser === 'chrome' ? ['--bundle', bundleID, '--pid', String(chromePID)] : ['--bundle', bundleID, '--pid', '0']);
    console.log(`     arm failed: ${result.error}; instance: ${JSON.stringify(seen.instances ?? seen.error)}`);
    result = probe('arm', [...target(), '--no-wait']);
  }
  armed = result.ok === true;
  return result;
}

async function trial(rule, channel) {
  const domID = domIDFor(rule);
  const actionClass = rule.live.actionClass;
  const expectedAPI = rule.expect?.resources?.[0]?.path ?? null;
  const row = { fixture: rule.id, page: pagePath(rule), channel, actionClass, domID };

  await resetJournal();
  await openFresh(pagePath(rule));
  if (!(await waitForPath(pagePath(rule)))) return { ...row, pass: false, outcome: 'page-did-not-load' };
  const ready = await waitForElement(domID);
  if (ready.ok && channel === 'capture') {
    await sleep(600);
    const file = join(ROOT, `var/matrix/${browser}/captures/${variant}/${pagePath(rule).slice(1).replace(/\.html$/, '')}.json`);
    mkdirSync(dirname(file), { recursive: true });
    const seen = probe('observe', [...target(), '--out', file]);
    return { ...row, pass: seen.ok === true, outcome: seen.ok ? 'captured' : 'capture-failed', capture: file, nodes: seen.nodes };
  }
  if (!ready.ok) {
    const seen = probe('targets', ['--bundle', bundleID, '--pid', String(browser === 'chrome' ? chromePID : 0)]);
    console.log(`     not exposed: pid ${chromePID}; main pids now: ${chromeMainPIDs().join(',')}; instance: ${JSON.stringify(seen.instances ?? seen.error)}`);
    return { ...row, pass: false, outcome: 'element-not-exposed', detail: ready.error };
  }
  row.exposed = { role: ready.element.role, subrole: ready.element.subrole ?? null, named: ready.element.name !== '', actions: ready.element.actions };
  const before = statusText();

  // Every input is declared for one page. If the browser is showing another
  // page by the time the input would be sent, the probe refuses.
  const onPage = ['--expect-path', pagePath(rule)];
  const element = ['--dom-id', domID, '--action-class', actionClass, ...onPage];
  let action;
  if (channel === 'ax-press') {
    action = await act('press', [...target(), ...element]);
    if (action.ok && action.performed === false) return { ...row, pass: false, outcome: 'no-ax-press-action' };
  } else if (channel === 'pointer') {
    const arming = ensureArmed();
    if (!arming.ok) return { ...row, pass: false, outcome: 'could-not-arm', detail: arming.error };
    action = await act('click', [...target(), ...element]);
  } else {
    const arming = ensureArmed();
    if (!arming.ok) return { ...row, pass: false, outcome: 'could-not-arm', detail: arming.error };
    let reach = probe('tab-to', [...target(), '--dom-id', domID, '--max', '25', ...onPage]);
    row.tab = { reached: reach.reached === true, tabs: reach.tabs ?? null, optionTab: false, leftDocument: reach.leftDocument ?? null };
    if (reach.ok && !reach.reached && browser === 'safari') {
      // Safari moves Tab focus to every control only with Option held,
      // unless its "Press Tab to highlight each item" setting is on.
      await openFresh(pagePath(rule));
      await waitForElement(domID);
      reach = probe('tab-to', [...target(), '--dom-id', domID, '--max', '25', '--option-tab', ...onPage]);
      row.tab = { reached: reach.reached === true, tabs: reach.tabs ?? null, optionTab: true, leftDocument: reach.leftDocument ?? null };
    }
    if (!reach.ok) return { ...row, pass: false, outcome: 'tab-failed', detail: reach.error };
    if (!reach.reached) return { ...row, pass: false, outcome: 'not-reachable-by-keyboard' };
    action = await act('key', [...target(), ...element, '--key', channel === 'keyboard-return' ? 'return' : 'space']);
  }
  if (!action.ok) return { ...row, pass: false, outcome: action.errorKind ?? 'action-failed', detail: action.error };

  await sleep(700);
  const entries = await journal();
  const apiCalls = entries.filter((entry) => entry.kind === 'api' && entry.path === expectedAPI).length;
  const after = statusText();
  const assertion = domAssertion(rule);
  const statusChanged = after !== null && before !== after;
  // The declared assertion decides. Where the browser gives its element no
  // node, the page's status region changing stands in for it.
  const domOK = assertion === 'pass' || ((assertion === 'not-exposed' || assertion === 'not-declared') && statusChanged);
  row.effect = { api: expectedAPI, apiCalls, domAssertion: assertion, statusChanged };
  if (action.retried) row.retried = true;
  // Which accessibility action carried the trial. Safari operates a native
  // disclosure through its expanded state, not through a press.
  if (action.channel && action.channel !== channel) row.axChannel = action.channel;
  row.pass = (expectedAPI ? apiCalls === 1 : true) && domOK;
  row.outcome = row.pass ? 'effect-observed' : apiCalls > 1 ? 'effect-duplicated' : 'no-effect';
  return row;
}

// A fixture repaired by a site script has no rule to take its trial from, so
// its trial is declared here in the same shape: the page, the control, the
// action class, and the effect that must be observed.
const SCRIPT_FIXTURES = [
  {
    id: 'fixture-odds-grid',
    scope: { path: '/odds-grid.html' },
    selector: '#cell-0',
    live: { actionClass: 'add-selection' },
    expect: {
      resources: [{ path: '/api/slip/add' }],
      dom: { selector: '#slip-count', textIncludes: '1' },
    },
  },
];

const started = new Date().toISOString();
const serverNote = await ensureServer();
const fixtureRules = JSON.parse(readFileSync(join(ROOT, 'rules/fixtures.rules.json'), 'utf8')).rules;
const rules = [...fixtureRules, ...SCRIPT_FIXTURES]
  .filter((rule) => rule.live?.actionClass && rule.live.actionClass !== 'enter-stake')
  .filter((rule) => !onlyFixtures || onlyFixtures.has(rule.id))
  // A fixture with no native page of its own is not part of the native run.
  .filter((rule) => variant !== 'native' || existsSync(join(ROOT, 'fixtures/pages', pagePath(rule).slice(1))));

const expanded = channels.flatMap((channel) => (channel === 'keyboard' ? ['keyboard-space', 'keyboard-return'] : [channel]));
const seenPages = new Set();
const rows = [];
let environment = null;
let aborted = false;
try {
  // Warm up: a fresh profile takes a while to show its first page.
  await openFresh('/');
  if (!(await waitForPath('/', 45_000))) throw new Error(`${browser} did not show the fixture index`);
  // Keep the window in front for the whole run. Measured: Chrome does not
  // reliably attach a new tab's tree, or finish rendering, in a window that
  // is hidden or covered. disarm gives focus back at the end. Safari builds
  // its tree in the background, so a capture-only run there takes no focus.
  // The shell relaunches for every trial, so it is armed per trial instead.
  if (browser === 'chrome' || (browser === 'safari' && !captureOnly)) {
    const arming = ensureArmed();
    if (!arming.ok) throw new Error(`could not bring ${browser} forward: ${arming.error}`);
  }

  if (variant === 'repaired' && browser !== 'shell') {
    const handshake = await fixerHandshake();
    if (!handshake.present) {
      throw new Error(`the fixer extension is not active in ${browser} on ${ORIGIN}: no ready event reached the journal. `
        + 'Loading it is a deliberate click; the steps are in docs/HUMAN_TODO.md');
    }
    if (!handshake.current) {
      throw new Error(`the fixer extension in ${browser} was built from other inputs than core/dist holds now `
        + `(it reports core ${String(handshake.build?.coreHash).slice(0, 12)}, expected ${handshake.expectedBuild.coreHash.slice(0, 12)}). `
        + 'Rebuild it and reload it in the browser; the steps are in docs/HUMAN_TODO.md');
    }
    console.log(`handshake: the fixer extension is active in ${browser}, build ${handshake.build.coreHash.slice(0, 12)}`);
  }
  if (checksOnly) {
    const checks = await runChecks(fixtureRules);
    const capture = join(ROOT, `var/matrix/${browser}/last-capture.json`);
    const seen = probe('observe', [...target(), '--out', capture]);
    const completedAt = new Date().toISOString();
    const report = {
      browser, bundleID, variant, started, completed: completedAt, origin: ORIGIN, serverNote,
      chromeFlags: browser === 'chrome' ? CHROME_FLAGS : null,
      environment: seen.ok ? JSON.parse(readFileSync(capture, 'utf8')).environment : null,
      passed: checks.length > 0 && checks.every((item) => item.pass),
      total: checks.length, failed: checks.filter((item) => !item.pass).length, checks,
    };
    const directory = join(ROOT, `var/matrix/${browser}`);
    const file = join(directory, `checks-${variant}-${completedAt.replace(/[:.]/g, '-')}.json`);
    writeFileSync(file, JSON.stringify(report, null, 2));
    writeFileSync(join(directory, `checks-${variant}-latest.json`), JSON.stringify(report, null, 2));
    console.log(`\n${browser} ${variant}: ${report.total - report.failed}/${report.total} accessibility-tree checks passed. Report: ${file}`);
    process.exitCode = report.passed ? 0 : 1;
  }
  if (guardsOnly) {
    const guards = await runGuards();
    const completedAt = new Date().toISOString();
    const report = {
      browser, bundleID, variant, started, completed: completedAt, origin: ORIGIN, otherOrigin: OTHER_ORIGIN, serverNote,
      passed: guards.length > 0 && guards.every((item) => item.pass),
      total: guards.length, failed: guards.filter((item) => !item.pass).length, guards,
    };
    const directory = join(ROOT, `var/matrix/${browser}`);
    const file = join(directory, `guards-${completedAt.replace(/[:.]/g, '-')}.json`);
    writeFileSync(file, JSON.stringify(report, null, 2));
    writeFileSync(join(directory, 'guards-latest.json'), JSON.stringify(report, null, 2));
    console.log(`\n${browser}: ${report.total - report.failed}/${report.total} target guards held. Report: ${file}`);
    process.exitCode = report.passed ? 0 : 1;
  }
  for (const rule of checksOnly || guardsOnly ? [] : rules) {
    if (captureOnly) {
      if (seenPages.has(pagePath(rule))) continue;
      seenPages.add(pagePath(rule));
    }
    for (const channel of expanded) {
      const row = await trial(rule, channel);
      const known = KNOWN_DIVERGENCES.find((d) => d.browser === browser && d.variant === variant
        && d.fixture === row.fixture && d.channel === row.channel && d.outcome === row.outcome);
      if (!row.pass && known) row.divergence = known.id;
      rows.push(row);
      const mark = row.pass ? 'PASS' : row.divergence ? `DIVG ${row.divergence}`.slice(0, 4) : 'FAIL';
      const why = row.pass || !row.detail ? '' : `  (${row.detail})`;
      console.log(`${mark}  ${browser.padEnd(6)} ${variant.padEnd(8)} ${rule.id.padEnd(30)} ${channel.padEnd(15)} ${row.outcome}${why}`);
    }
  }
  const capture = join(ROOT, `var/matrix/${browser}/last-capture.json`);
  mkdirSync(dirname(capture), { recursive: true });
  const seen = probe('observe', [...target(), '--out', capture]);
  if (seen.ok) environment = JSON.parse(readFileSync(capture, 'utf8')).environment;
} catch (error) {
  // A run that could not start or finish says why in one line and reports
  // nothing as passed.
  console.error(`matrix: ${error?.message ?? error}`);
  aborted = true;
} finally {
  if (armed) {
    const pid = browser === 'chrome' ? chromePID : browser === 'shell' ? shellPID : null;
    probe('disarm', pid ? ['--bundle', bundleID, '--pid', String(pid)] : ['--bundle', bundleID]);
  }
  cleanup();
}
// A checks run has written its own report. It says nothing about action
// parity, so it leaves the trial report and parity.json alone.
if (aborted) process.exit(3);
if (checksOnly || guardsOnly) process.exit(process.exitCode ?? 1);

const byFixture = {};
for (const row of rows) (byFixture[row.fixture] ??= []).push(row);
const parity = Object.entries(byFixture).map(([fixture, list]) => ({
  fixture,
  channels: Object.fromEntries(list.map((row) => [row.channel, row.outcome])),
  allEquivalent: list.every((row) => row.pass),
  divergences: list.filter((row) => row.divergence).map((row) => `${row.channel}:${row.divergence}`),
}));
// Every trial produced its declared effect, apart from rows that are a
// recorded engine divergence. Those are listed, never hidden.
const allRowsOk = !captureOnly && rows.length > 0 && rows.every((row) => row.pass || row.divergence);
// A full run covers every fixture through all four channels. Only a full
// run says anything about parity.
const fullRun = !onlyFixtures && expanded.length === 4;
const passed = allRowsOk && fullRun;

const completed = new Date().toISOString();
const directory = join(ROOT, `var/matrix/${browser}`);
mkdirSync(directory, { recursive: true });
const report = {
  browser, bundleID, variant, started, completed, origin: ORIGIN, serverNote,
  chromeFlags: browser === 'chrome' ? CHROME_FLAGS : null,
  environment, channels: expanded, rows, parity, passed, allRowsOk, fullRun,
  divergences: rows.filter((row) => row.divergence).map((row) => ({ id: row.divergence, fixture: row.fixture, channel: row.channel, outcome: row.outcome })),
};
const kind = captureOnly ? `${variant}-captures` : variant;
const file = join(directory, `${kind}-${completed.replace(/[:.]/g, '-')}.json`);
writeFileSync(file, JSON.stringify(report, null, 2));
writeFileSync(join(directory, `${kind}-latest.json`), JSON.stringify(report, null, 2));
if (variant !== 'barrier' && !captureOnly && fullRun) {
  // The probe requires this file before any input on a live subject in this
  // browser. Only a full run writes it, pass or fail: a run narrowed to some
  // fixtures or some channels neither grants parity nor takes it away.
  // Version 2 (scripts/lib/parity.mjs): the channels and fixtures that ran
  // and the report's hash, so the probe can check the whole run.
  const { parityRecord, repositoryPath } = await import('./lib/parity.mjs');
  writeFileSync(join(directory, 'parity.json'), JSON.stringify(parityRecord({
    bundleID, variant, passed, completedAt: completed, channels: expanded,
    fixtures: rows.map((row) => row.fixture), report: repositoryPath(ROOT, file), reportBytes: readFileSync(file),
  }), null, 2));
}
const divergent = rows.filter((row) => row.divergence).length;
console.log(`\n${browser} ${variant}: ${rows.filter((row) => row.pass).length}/${rows.length} trials produced the declared effect`
  + (divergent ? `, ${divergent} recorded engine divergence(s)` : '') + `. Report: ${file}`);
process.exit(allRowsOk || variant === 'barrier' || (captureOnly && rows.every((row) => row.pass)) ? 0 : 1);
