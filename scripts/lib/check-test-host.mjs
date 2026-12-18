#!/usr/bin/env node
// Fails when the generated Xcode project gives any target a test host.
//
//   node scripts/lib/check-test-host.mjs [<project.pbxproj>]
//
// The unit tests link the Kit libraries directly. A non-empty TEST_HOST
// would make `xcodebuild test` launch the app to host them, which the static
// verifier must never do. `BUNDLE_LOADER = "$(TEST_HOST)"` is fine: it
// expands to nothing while TEST_HOST is undefined.
//
// Exit status: 0 hostless, 1 a test host is defined or the project cannot be
// read, 64 usage error.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Every non-empty TEST_HOST setting in a project.pbxproj, as { line, value }. */
export function findTestHosts(projectText) {
  const found = [];
  const lines = projectText.split(/\r?\n/);
  lines.forEach((text, index) => {
    // Plain and conditional forms: TEST_HOST = ...; "TEST_HOST[sdk=macosx*]" = ...;
    const match = /^\s*"?TEST_HOST(?:\[[^\]]*\])?"?\s*=\s*(.*?);\s*$/.exec(text);
    if (!match) return;
    const value = match[1].trim().replace(/^"(.*)"$/s, '$1').trim();
    if (value !== '') found.push({ line: index + 1, value });
  });
  return found;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length > 1) {
    console.error('usage: node scripts/lib/check-test-host.mjs [<project.pbxproj>]');
    process.exit(64);
  }
  const file = args[0] ?? 'A11yHarness.xcodeproj/project.pbxproj';
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    console.error(`check-test-host: cannot read ${file}: ${error.message}`);
    process.exit(1);
  }
  if (!/\bisa = PBXProject;/.test(text)) {
    console.error(`check-test-host: ${file} is not an Xcode project file`);
    process.exit(1);
  }
  const hosts = findTestHosts(text);
  if (hosts.length > 0) {
    for (const host of hosts) console.error(`${file}:${host.line}: TEST_HOST = ${host.value}`);
    console.error('check-test-host: FAIL: the unit tests must stay hostless; remove TEST_HOST from project.yml');
    process.exit(1);
  }
  console.log(`check-test-host: OK: ${file} defines no test host`);
}
