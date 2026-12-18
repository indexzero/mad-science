// A throwaway copy of the repository skeleton for testing the shell scripts.
//
// The real scripts/verify.sh, scripts/run.sh, scripts/fixture-server.sh, and
// scripts/lib/ are copied in unchanged. Everything they call that is slow,
// needs the network, or would show UI is replaced by a stub on PATH that
// records its arguments: pnpm, xcodegen, xcodebuild, and open. Nothing here
// builds the real project or launches any application.

import { spawnSync } from 'node:child_process';
import {
  chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export const HOSTLESS_PROJECT = [
  '// !$*UTF8*$!',
  '{',
  '\tobjects = {',
  '\t\tAAAA = {',
  '\t\t\tisa = PBXProject;',
  '\t\t};',
  '\t\tBBBB = {',
  '\t\t\tisa = XCBuildConfiguration;',
  '\t\t\tbuildSettings = {',
  '\t\t\t\tBUNDLE_LOADER = "$(TEST_HOST)";',
  '\t\t\t\tPRODUCT_NAME = A11yHarnessTests;',
  '\t\t\t};',
  '\t\t};',
  '\t};',
  '}',
  '',
].join('\n');

export const HOSTED_PROJECT = HOSTLESS_PROJECT.replace(
  '\t\t\t\tBUNDLE_LOADER = "$(TEST_HOST)";',
  '\t\t\t\tBUNDLE_LOADER = "$(TEST_HOST)";\n'
  + '\t\t\t\tTEST_HOST = "$(BUILT_PRODUCTS_DIR)/A11yHarness.app/Contents/MacOS/A11yHarness";');

// Each stub appends one line to $STUB_LOG. It fails when that line matches
// the extended regular expression in $STUB_FAIL, and hangs (for
// $STUB_HANG_SECONDS, default 300) when it matches $STUB_HANG.
const STUB_PREAMBLE = `#!/bin/bash
line="$(basename "$0") $*"
printf '%s\\n' "$line" >>"$STUB_LOG"
if [ -n "\${STUB_HANG:-}" ] && [[ "$line" =~ $STUB_HANG ]]; then
  printf 'stub: hanging: %s\\n' "$line"
  sleep "\${STUB_HANG_SECONDS:-300}"
fi
if [ -n "\${STUB_FAIL:-}" ] && [[ "$line" =~ $STUB_FAIL ]]; then
  printf 'stub: forced failure of: %s\\n' "$line" >&2
  exit 7
fi
printf 'stub ran: %s\\n' "$line"
`;

const STUBS = {
  // A test command reports the way node:test does: $STUB_TEST_COUNT tests,
  // default 3. Setting it to "none" prints no summary at all.
  pnpm: `${STUB_PREAMBLE}
case "$line" in
  *' test')
    if [ "\${STUB_TEST_COUNT:-3}" != none ]; then
      printf 'ℹ tests %s\\nℹ pass %s\\nℹ fail 0\\n' "\${STUB_TEST_COUNT:-3}" "\${STUB_TEST_COUNT:-3}"
    fi
    ;;
esac
`,
  open: STUB_PREAMBLE,
  xcodegen: `${STUB_PREAMBLE}
mkdir -p A11yHarness.xcodeproj
cp "$STUB_PROJECT" A11yHarness.xcodeproj/project.pbxproj
`,
  xcodebuild: `${STUB_PREAMBLE}
derived=""
action=""
while [ $# -gt 0 ]; do
  case "$1" in
    -derivedDataPath) derived="$2"; shift ;;
    build|test) action="$1" ;;
  esac
  shift
done
if [ "$action" = build ] && [ -n "$derived" ]; then
  mkdir -p "$derived/Build/Products/Debug/A11yHarness.app"
fi
# A test run reports one bundle the way XCTest does: $STUB_XCTEST_COUNT
# tests, default 2. Setting it to "none" reports no bundle at all.
if [ "$action" = test ] && [ "\${STUB_XCTEST_COUNT:-2}" != none ]; then
  printf "Test Suite 'A11yHarnessTests.xctest' passed at 2026-01-01 00:00:00.000.\\n"
  printf '\\t Executed %s tests, with 0 failures (0 unexpected) in 0.001 (0.001) seconds\\n' "\${STUB_XCTEST_COUNT:-2}"
  printf '** TEST SUCCEEDED **\\n'
fi
`,
};

// Stand-ins for the Node entry points the scripts call.
const NODE_STUB = (name) => `import { appendFileSync } from 'node:fs';
const line = [${JSON.stringify(name)}, ...process.argv.slice(2)].join(' ');
appendFileSync(process.env.STUB_LOG, line + '\\n');
if (process.env.STUB_FAIL && new RegExp(process.env.STUB_FAIL).test(line)) {
  console.error('stub: forced failure of: ' + line);
  process.exit(7);
}
console.log('stub ran: ' + line);
`;

const PASSING_TEST = `import test from 'node:test';
test('sandbox sample passes', () => {});
`;

// A minimal fixture server: the same command line and health contract as
// fixtures/server/server.mjs, and nothing else.
const STUB_SERVER = `import http from 'node:http';
const port = Number(process.argv[process.argv.indexOf('--port') + 1]);
const server = http.createServer((request, response) => {
  if (request.url === '/__health') {
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ ok: true, port, fixtures: [] }));
    return;
  }
  response.statusCode = 404;
  response.end();
});
server.listen({ port, host: '127.0.0.1', exclusive: true }, () => console.log('stub fixture server on ' + port));
process.once('SIGTERM', () => server.close(() => process.exit(0)));
`;

/** A TCP port that was free a moment ago. */
export function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen({ port: 0, host: '127.0.0.1' }, () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

export function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Builds a sandbox tree.
 *   adapters: null for no browser-adapters/, or the `scripts` object of its
 *             package.json
 *   files:    extra files as { 'relative/path': 'content' }
 */
export function makeSandbox({ adapters = null, files = {}, port = 0 } = {}) {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'a11y-sandbox-')));
  const write = (relative, content, mode) => {
    const target = path.join(root, relative);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
    if (mode) chmodSync(target, mode);
  };

  for (const script of ['verify.sh', 'run.sh', 'fixture-server.sh']) {
    cpSync(path.join(SCRIPTS, script), path.join(root, 'scripts', script));
    chmodSync(path.join(root, 'scripts', script), 0o755);
  }
  cpSync(path.join(SCRIPTS, 'lib'), path.join(root, 'scripts/lib'), { recursive: true });

  for (const [name, body] of Object.entries(STUBS)) write(`bin/${name}`, body, 0o755);
  write('scripts/assemble.mjs', NODE_STUB('assemble'));
  write('scripts/check-forbidden.mjs', NODE_STUB('check-forbidden'));
  write('scripts/preflight.sh', '#!/bin/bash\nprintf \'preflight\\n\' >>"$STUB_LOG"\n'
    + 'if [ -n "${STUB_FAIL:-}" ] && [[ "preflight" =~ $STUB_FAIL ]]; then echo "stub preflight failed" >&2; exit 1; fi\n'
    + 'echo "stub preflight passed"\n', 0o755);
  write('scripts/test/sample.test.mjs', PASSING_TEST);
  write('fixtures/sample.test.mjs', PASSING_TEST);
  write('fixtures/server/server.mjs', STUB_SERVER);
  write('core/package.json', '{ "name": "sandbox-core", "private": true }\n');
  write('project.yml', 'name: A11yHarness\n');
  write('hostless.pbxproj', HOSTLESS_PROJECT);
  write('hosted.pbxproj', HOSTED_PROJECT);
  if (adapters !== null) {
    write('browser-adapters/package.json', `${JSON.stringify({ name: 'sandbox-adapters', private: true, scripts: adapters }, null, 2)}\n`);
  }
  for (const [relative, content] of Object.entries(files)) {
    write(relative, content, relative.endsWith('.sh') ? 0o755 : undefined);
  }

  const stubLog = path.join(root, 'stub.log');
  writeFileSync(stubLog, '');

  const baseEnv = { ...process.env };
  // A nested `node --test` must report like a top-level one.
  delete baseEnv.NODE_TEST_CONTEXT;
  delete baseEnv.A11Y_DERIVED_DATA;
  Object.assign(baseEnv, {
    PATH: `${path.join(root, 'bin')}:${process.env.PATH}`,
    STUB_LOG: stubLog,
    STUB_PROJECT: path.join(root, 'hostless.pbxproj'),
    A11Y_FIXTURE_PORT: String(port),
    A11Y_FIXTURE_START_TIMEOUT: '10',
  });
  delete baseEnv.STUB_FAIL;

  return {
    root,
    write,
    /** Runs a script from scripts/ inside the sandbox. */
    run(script, args = [], env = {}) {
      return spawnSync(path.join(root, 'scripts', script), args, {
        cwd: root,
        env: { ...baseEnv, ...env },
        encoding: 'utf8',
        timeout: 120_000,
      });
    },
    /** The stub log as lines, oldest first. */
    calls() {
      return readFileSync(stubLog, 'utf8').split('\n').filter((line) => line !== '');
    },
    clearCalls() {
      writeFileSync(stubLog, '');
    },
    read(relative) {
      return readFileSync(path.join(root, relative), 'utf8');
    },
    exists(relative) {
      return existsSync(path.join(root, relative));
    },
    /** Stops anything the sandbox started and removes it. */
    cleanup() {
      spawnSync(path.join(root, 'scripts/fixture-server.sh'), ['stop'], { cwd: root, env: baseEnv, encoding: 'utf8' });
      rmSync(root, { recursive: true, force: true });
    },
  };
}
