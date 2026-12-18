#!/usr/bin/env node
// Checks that the live subject's recorded evidence exists, browser by
// browser. It reads files under var/live/ and contacts nothing.
//
//   node scripts/subject-evidence.mjs [--root <dir>] [--subject draftkings]
//
// The evidence itself is produced by deliberate live runs and is never
// regenerated here: a verifier that touched a live site every time it ran
// would not be "a few actions at an ordinary pace". What must exist for
// each of Safari and Chrome, kept apart and never pooled:
//
//   var/live/<subject>/<browser>/evidence.json    the manifest, below
//   and every file the manifest names, inside that browser's own directory
//
// The manifest:
//   browser, bundleID, origin, path
//   before        a read-only capture of the signed-out page with the fixer off
//   after         a capture of the same page with the extension's repair applied
//   populatedSlip a capture of the slip holding one selection
//   judged        the policy's reading of `before` (A11yProbe judge)
//   handshake     the extension's ready event for this origin
//   actions       one row per allowed action class and channel:
//                 { actionClass, channel, outcome }
//
// Within a browser, the three channels must agree for every action class
// the page offers: add-selection, remove-selection, toggle-section,
// switch-tab, enter-stake. A class the signed-out page does not offer is
// recorded as "not-offered" on all three channels, with nothing pressed.

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const BROWSERS = ['safari', 'chrome'];
export const ACTION_CLASSES = ['add-selection', 'remove-selection', 'toggle-section', 'switch-tab', 'enter-stake'];
export const CHANNELS = ['ax-press', 'pointer', 'keyboard'];
const CAPTURES = ['before', 'after', 'populatedSlip', 'judged'];

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

// Returns the problems for one browser; an empty list means its evidence is complete.
export function problemsFor(root, subject, browser) {
  const directory = path.join(root, 'var/live', subject, browser);
  const manifestFile = path.join(directory, 'evidence.json');
  if (!existsSync(manifestFile)) return [`no manifest: ${path.relative(root, manifestFile)}`];
  const manifest = readJson(manifestFile);
  if (manifest === null || typeof manifest !== 'object') return [`${path.relative(root, manifestFile)} is not a JSON object`];

  const problems = [];
  if (manifest.browser !== browser) problems.push(`the manifest says browser ${JSON.stringify(manifest.browser)}, expected ${browser}`);
  for (const key of ['bundleID', 'origin', 'path']) {
    if (typeof manifest[key] !== 'string' || manifest[key] === '') problems.push(`the manifest has no ${key}`);
  }
  if (typeof manifest.origin === 'string' && !/^https:\/\/[a-z0-9.-]+$/.test(manifest.origin)) {
    problems.push(`origin ${manifest.origin} is not one exact https origin`);
  }

  for (const key of CAPTURES) {
    const named = manifest[key];
    if (typeof named !== 'string' || named === '') {
      problems.push(`the manifest names no ${key} file`);
      continue;
    }
    const file = path.resolve(directory, named);
    // One browser's evidence never points into another's directory.
    if (!file.startsWith(directory + path.sep)) problems.push(`${key} (${named}) is outside ${path.relative(root, directory)}`);
    else if (!existsSync(file)) problems.push(`${key} file is missing: ${path.relative(root, file)}`);
    else if (readJson(file) === null) problems.push(`${key} file is not JSON: ${path.relative(root, file)}`);
    else if (key !== 'judged') {
      const capture = readJson(file);
      if (capture.origin !== manifest.origin) problems.push(`${key} was captured on ${capture.origin}, not ${manifest.origin}`);
      if (capture.signedOut !== 'signed-out') problems.push(`${key} was not captured signed out (${capture.signedOut})`);
    }
  }

  const handshake = manifest.handshake;
  if (!handshake || handshake.present !== true || handshake.current !== true) {
    problems.push('no current extension handshake is recorded for this origin');
  }

  const actions = Array.isArray(manifest.actions) ? manifest.actions : [];
  for (const actionClass of ACTION_CLASSES) {
    const outcomes = new Map();
    for (const channel of CHANNELS) {
      const rows = actions.filter((row) => row?.actionClass === actionClass && row?.channel === channel);
      if (rows.length !== 1) {
        problems.push(`${actionClass} through ${channel}: ${rows.length} rows, expected exactly one`);
        continue;
      }
      if (typeof rows[0].outcome !== 'string' || rows[0].outcome === '') problems.push(`${actionClass} through ${channel} has no outcome`);
      else outcomes.set(channel, rows[0].outcome);
    }
    if (outcomes.size === CHANNELS.length && new Set(outcomes.values()).size !== 1) {
      problems.push(`${actionClass}: the channels disagree (${CHANNELS.map((channel) => `${channel}: ${outcomes.get(channel)}`).join(', ')})`);
    }
  }
  if (actions.some((row) => !ACTION_CLASSES.includes(row?.actionClass) || !CHANNELS.includes(row?.channel))) {
    problems.push('the manifest lists an action class or channel that is not one of the allowed ones');
  }
  return problems;
}

function main(argv) {
  let root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  let subject = 'draftkings';
  for (let i = 0; i < argv.length; i += 2) {
    if (argv[i] === '--root' && argv[i + 1]) root = path.resolve(argv[i + 1]);
    else if (argv[i] === '--subject' && /^[a-z0-9-]+$/.test(argv[i + 1] ?? '')) subject = argv[i + 1];
    else {
      console.error('usage: node scripts/subject-evidence.mjs [--root <dir>] [--subject <name>]');
      return 64;
    }
  }
  let failed = 0;
  for (const browser of BROWSERS) {
    const problems = problemsFor(root, subject, browser);
    if (problems.length === 0) {
      console.log(`PASS  ${browser}: the recorded evidence for ${subject} is complete`);
    } else {
      failed += 1;
      console.log(`FAIL  ${browser}: ${problems.length} problem(s) with the recorded evidence for ${subject}`);
      for (const problem of problems) console.log(`      ${problem}`);
    }
  }
  console.log(failed === 0 ? '\nSubject evidence is complete for both browsers.' : '\nSubject evidence is incomplete. Nothing here contacts the site; the evidence comes from deliberate live runs.');
  return failed === 0 ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
