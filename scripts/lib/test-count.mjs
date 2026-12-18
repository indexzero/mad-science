#!/usr/bin/env node
// Says whether a test step's log proves that tests ran.
//
//   node scripts/lib/test-count.mjs node|xctest <log>
//
// A test command can exit 0 without running a test: `node --test "<glob>"`
// does when the glob matches no file, and a test bundle with no test passes.
// Exit status 0 alone is therefore not evidence. This reads the runner's own
// summary from the step's log.
//
//   node    every `tests N` summary line of node:test (spec or TAP reporter)
//           must report at least one test, and there must be at least one
//   xctest  every test bundle xcodebuild reports (`Test Suite 'X.xctest'`)
//           must have executed at least one test, and there must be at least
//           one bundle
//
// Exit status: 0 tests ran, 1 the log does not prove it, 64 usage error.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** node:test summaries in a log, as { ok, total, runs, reason }. */
export function countNodeTests(text) {
  const runs = [...text.matchAll(/^(?:ℹ|#) tests (\d+)\s*$/gm)].map((match) => Number(match[1]));
  const total = runs.reduce((sum, count) => sum + count, 0);
  if (runs.length === 0) {
    return { ok: false, total, runs, reason: 'the log holds no node:test summary ("tests N"), so nothing shows that a test ran' };
  }
  if (runs.includes(0)) {
    return { ok: false, total, runs, reason: 'a test run reported 0 tests: its pattern matched no test' };
  }
  return { ok: true, total, runs, reason: '' };
}

/** XCTest bundles in an xcodebuild log, as { ok, total, bundles, reason }. */
export function countXCTests(text) {
  const bundles = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((line, index) => {
    const finished = /^Test Suite '(.+\.xctest)' (?:passed|failed) at /.exec(line);
    if (!finished) return;
    // The bundle's own total is the line that follows it.
    const executed = /^\s*Executed (\d+) tests?, with /.exec(lines[index + 1] ?? '');
    bundles.push({ name: finished[1], tests: executed ? Number(executed[1]) : 0 });
  });
  const total = bundles.reduce((sum, bundle) => sum + bundle.tests, 0);
  if (bundles.length === 0) {
    return { ok: false, total, bundles, reason: 'the log reports no finished test bundle ("Test Suite \'X.xctest\'"), so nothing shows that a test ran' };
  }
  const empty = bundles.filter((bundle) => bundle.tests === 0);
  if (empty.length > 0) {
    return { ok: false, total, bundles, reason: `${empty.map((bundle) => bundle.name).join(', ')} executed 0 tests` };
  }
  return { ok: true, total, bundles, reason: '' };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [kind, file, ...rest] = process.argv.slice(2);
  if ((kind !== 'node' && kind !== 'xctest') || !file || rest.length > 0) {
    console.error('usage: node scripts/lib/test-count.mjs node|xctest <log>');
    process.exit(64);
  }
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    console.error(`test-count: cannot read ${file}: ${error.message}`);
    process.exit(1);
  }
  const result = kind === 'node' ? countNodeTests(text) : countXCTests(text);
  if (!result.ok) {
    console.error(`test-count: FAIL: ${result.reason}`);
    process.exit(1);
  }
  const parts = kind === 'node'
    ? `${result.runs.length} test run(s)`
    : result.bundles.map((bundle) => `${bundle.name} ${bundle.tests}`).join(', ');
  console.log(`test-count: OK: ${result.total} test(s) ran (${parts})`);
}
