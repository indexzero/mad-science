#!/usr/bin/env node
// Accessibility audit of the development shell's own controls.
//
// Launches the shell in the background on a local fixture page, captures its
// whole window through the macOS accessibility API, and checks that every
// control the shell offers has a role, a name, an enabled state, and an
// accessibility action. It sends no input and takes no focus.
//
// Usage: node scripts/shell-audit.mjs

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PROBE = join(ROOT, 'var/DerivedData/Build/Products/Debug/A11yProbe');
const APP = join(ROOT, 'var/DerivedData/Build/Products/Debug/A11yHarness.app');
const BUNDLE = 'com.indexzero.madscience.a11y-harness';
const PORT = 41745;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const OUT = join(ROOT, 'var/g1');

// What the shell promises: these controls, by accessible name.
const EXPECTED = [
  { name: 'Back', roles: ['AXButton'], needsPress: true },
  { name: 'Forward', roles: ['AXButton'], needsPress: true },
  { name: 'Reload', roles: ['AXButton'], needsPress: true },
  { name: 'Address', roles: ['AXTextField'], needsPress: false },
  { name: 'Go', roles: ['AXButton'], needsPress: true },
  { name: 'Diagnostics', roles: ['AXDisclosureTriangle', 'AXButton'], needsPress: true },
];

// Every shell control must also be reachable without a pointer: a menu item
// with a key equivalent.
const EXPECTED_MENU = [
  { title: 'Open Address', shortcut: 'cmd+L' },
  { title: 'Back', shortcut: 'cmd+[' },
  { title: 'Forward', shortcut: 'cmd+]' },
  { title: 'Reload', shortcut: 'cmd+R' },
];

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const run = (command, argv) => spawnSync(command, argv, { encoding: 'utf8', timeout: 60_000, cwd: ROOT });
const probe = (command, argv) => {
  const result = run(PROBE, [command, ...argv]);
  try {
    return JSON.parse(result.stdout.trim().split('\n').pop());
  } catch {
    return { ok: false, error: result.stderr.slice(0, 200) };
  }
};

if (!existsSync(APP)) {
  console.error(`the shell is not built: ${APP}`);
  process.exit(1);
}
mkdirSync(OUT, { recursive: true });

const { createFixtureServer } = await import(join(ROOT, 'fixtures/server/server.mjs'));
const server = await createFixtureServer({ port: PORT });
const url = `${ORIGIN}/odds-cell.native.html?audit=1`;
run('open', ['-g', '-n', APP, '--args', '--root', ROOT, '--url', url, '--no-userscripts']);

let pid = null;
for (let i = 0; i < 60 && !pid; i += 1) {
  const listing = run('pgrep', ['-f', '--', 'A11yHarness.app/Contents/MacOS/A11yHarness.*audit=1']).stdout.trim().split('\n').filter(Boolean);
  if (listing.length > 0) pid = Number(listing[0]);
  else await sleep(150);
}

let report = { ok: false, error: 'the shell did not start' };
try {
  if (pid) {
    const capture = join(OUT, 'shell-window.json');
    let seen = null;
    for (let i = 0; i < 30; i += 1) {
      seen = probe('observe', ['--bundle', BUNDLE, '--pid', String(pid), '--origin', ORIGIN, '--scope', 'window', '--out', capture, '--max-depth', '40']);
      if (seen.ok) break;
      await sleep(400);
    }
    if (!seen?.ok) {
      report = { ok: false, error: `could not capture the shell window: ${seen?.error}` };
    } else {
      const document = JSON.parse(readFileSync(capture, 'utf8'));
      // The shell's own controls are everything outside the web area.
      const chrome = [];
      (function walk(node) {
        if (node.role === 'AXWebArea') return;
        chrome.push(node);
        (node.children ?? []).forEach(walk);
      })(document.tree);
      const nameOf = (node) => node.label || node.title || '';
      const checks = EXPECTED.map((expected) => {
        const matches = chrome.filter((node) => nameOf(node) === expected.name && expected.roles.includes(node.role));
        const node = matches[0];
        const problems = [];
        if (matches.length === 0) problems.push('not found');
        if (matches.length > 1) problems.push(`${matches.length} controls share this name and role`);
        if (node) {
          if (node.enabled === undefined) problems.push('no enabled state');
          if (expected.needsPress && !(node.actions ?? []).includes('AXPress')) problems.push('no AXPress action');
        }
        return {
          control: expected.name, role: node?.role ?? null, enabled: node?.enabled ?? null,
          actions: node?.actions ?? [], pass: problems.length === 0, problems,
        };
      });
      // Anything pressable or editable in the shell's own UI must be named.
      const interactive = chrome.filter((node) => ['AXButton', 'AXTextField', 'AXDisclosureTriangle', 'AXCheckBox', 'AXPopUpButton'].includes(node.role));
      const windowControls = new Set(['AXCloseButton', 'AXMinimizeButton', 'AXZoomButton', 'AXFullScreenButton']);
      const unnamed = interactive.filter((node) => nameOf(node) === '' && !windowControls.has(node.subrole ?? ''));
      const menuCapture = join(OUT, 'shell-menubar.json');
      const menuSeen = probe('observe', ['--bundle', BUNDLE, '--pid', String(pid), '--origin', ORIGIN, '--scope', 'menubar', '--out', menuCapture, '--max-depth', '8']);
      const menuItems = [];
      if (menuSeen.ok) {
        (function walk(node) {
          if (node.role === 'AXMenuItem') menuItems.push({ title: node.title || node.label || '', shortcut: node.shortcut ?? null });
          (node.children ?? []).forEach(walk);
        })(JSON.parse(readFileSync(menuCapture, 'utf8')).tree);
      }
      const menuChecks = EXPECTED_MENU.map((expected) => {
        const item = menuItems.find((candidate) => candidate.title === expected.title);
        const found = item?.shortcut ?? null;
        return { item: expected.title, expected: expected.shortcut, found, pass: (found ?? '').toLowerCase() === expected.shortcut.toLowerCase() };
      });
      report = {
        ok: checks.every((check) => check.pass) && unnamed.length === 0 && menuChecks.every((check) => check.pass),
        menuChecks,
        capturedAt: document.capturedAt,
        environment: document.environment,
        webAreaPresent: document.tree && JSON.stringify(document.tree).includes('"AXWebArea"'),
        checks,
        unnamedInteractiveControls: unnamed.map((node) => ({ role: node.role, subrole: node.subrole ?? null })),
        capture,
      };
    }
  }
} finally {
  if (pid) {
    try { process.kill(pid, 'SIGTERM'); } catch { /* already gone */ }
  }
  server.close();
}

writeFileSync(join(OUT, 'shell-audit.json'), JSON.stringify(report, null, 2));
for (const check of report.checks ?? []) {
  console.log(`${check.pass ? 'PASS' : 'FAIL'}  ${check.control.padEnd(12)} ${String(check.role).padEnd(22)} enabled=${check.enabled} ${check.problems.join('; ')}`);
}
for (const check of report.menuChecks ?? []) {
  console.log(`${check.pass ? 'PASS' : 'FAIL'}  menu ${check.item.padEnd(14)} key equivalent ${check.found ?? 'none'} (expected ${check.expected})`);
}
if (report.unnamedInteractiveControls?.length) console.log(`FAIL  ${report.unnamedInteractiveControls.length} unnamed interactive control(s): ${JSON.stringify(report.unnamedInteractiveControls)}`);
console.log(report.ok ? '\nShell accessibility audit passed.' : `\nShell accessibility audit failed${report.error ? `: ${report.error}` : '.'}`);
process.exit(report.ok ? 0 : 1);
