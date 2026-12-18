// Tests for browser-adapters/safari/build.sh.
//
// The script is syntax-checked and read as text, and it is run only as a copy
// inside a scratch tree under the system temporary directory. The script finds
// the repository from its own location, so a copy can reach nothing in the
// real one: it builds into the scratch tree, with stand-ins for assemble.mjs,
// build.mjs, and check.mjs that record how they were called. The Safari it
// reads is a stand-in Info.plist. No test starts Safari or any other
// application.
//
// The lines planted into the script's text below are read by
// helpers/shell.mjs as strings. They are never written to a file and never
// run.

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { cleanScratch, scratch } from './helpers/payload.mjs';
import { commandText, readShell } from './helpers/shell.mjs';

const SCRIPT = fileURLToPath(new URL('../build.sh', import.meta.url));
const NODE_DIR = path.dirname(process.execPath);
const EXTENSION_NAME = 'Stand-in Fixer (development)';

after(cleanScratch);

function bash(args, options) {
  return new Promise((resolve) => {
    execFile('/bin/bash', args, options, (error, stdout, stderr) => {
      resolve({ code: error === null ? 0 : error.code, stdout, stderr });
    });
  });
}

// Runs a copy of the script with exactly the environment given.
const run = (file, args = [], env = {}) => bash([file, ...args], { env });

// A stand-in Safari bundle: an Info.plist with a version, and nothing to run.
async function fakeSafari(dir, version) {
  const app = path.join(dir, `Safari ${version ?? 'no version'}.app`);
  await mkdir(path.join(app, 'Contents'), { recursive: true });
  const entry = version === null ? '' : `<key>CFBundleShortVersionString</key><string>${version}</string>`;
  await writeFile(
    path.join(app, 'Contents', 'Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleName</key><string>Safari</string>${entry}</dict></plist>\n`,
  );
  return app;
}

// A stand-in for assemble.mjs, build.mjs, or check.mjs. It appends its
// arguments to calls.log and exits with the status named in the file
// <name>.exit, or 0.
function standIn(name, extra = '') {
  return [
    "import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';",
    "import path from 'node:path';",
    "const root = process.cwd();",
    `appendFileSync(path.join(root, 'calls.log'), ${JSON.stringify(`${name} `)} + JSON.stringify(process.argv.slice(2)) + '\\n');`,
    `const status = path.join(root, ${JSON.stringify(`${name}.exit`)});`,
    'const code = existsSync(status) ? Number(readFileSync(status, "utf8")) : 0;',
    `if (code === 0) { ${extra} }`,
    `console.log(${JSON.stringify(`stand-in ${name} ran`)});`,
    'process.exitCode = code;',
    '',
  ].join('\n');
}

const WRITE_MANIFEST = [
  "const out = path.join(root, 'browser-adapters', 'dist', 'safari');",
  'mkdirSync(out, { recursive: true });',
  `writeFileSync(path.join(out, 'manifest.json'), JSON.stringify({ name: ${JSON.stringify(EXTENSION_NAME)} }));`,
].join(' ');

const WRITE_BOOTSTRAP = [
  "mkdirSync(path.join(root, 'core', 'dist'), { recursive: true });",
  "writeFileSync(path.join(root, 'core', 'dist', 'bootstrap.json'), '{}\\n');",
].join(' ');

const ASSEMBLE = 'assemble []';
const BUILD = 'build ["--target","safari"]';
const CHECK = 'check ["--userscripts","packaged"]';
const BUILD_OFF = 'build ["--target","safari","--no-userscripts"]';
const CHECK_OFF = 'check ["--userscripts","none"]';
const STALE =
  'An older folder may remain at browser-adapters/dist/safari. It is not this build: do not load it, and do not reload it in Safari.';

// A scratch tree shaped like the repository, holding a copy of build.sh.
//   deps    whether the build's dependencies look installed
//   inputs  which core/dist inputs exist
async function scratchTree(name, options = {}) {
  const root = await scratch(name);
  const safariDir = path.join(root, 'browser-adapters', 'safari');
  await mkdir(safariDir, { recursive: true });
  await mkdir(path.join(root, 'scripts'), { recursive: true });
  const script = path.join(safariDir, 'build.sh');
  await copyFile(SCRIPT, script);
  await chmod(script, 0o755);
  await writeFile(path.join(root, 'scripts', 'assemble.mjs'), standIn('assemble', WRITE_BOOTSTRAP));
  await writeFile(path.join(root, 'browser-adapters', 'build.mjs'), standIn('build', WRITE_MANIFEST));
  await writeFile(path.join(safariDir, 'check.mjs'), standIn('check'));
  if (options.deps !== false) {
    await mkdir(path.join(root, 'browser-adapters', 'node_modules', 'esbuild'), { recursive: true });
  }
  for (const input of options.inputs ?? ['fixer.iife.js', 'build.json']) {
    await mkdir(path.join(root, 'core', 'dist'), { recursive: true });
    await writeFile(path.join(root, 'core', 'dist', input), '{}\n');
  }
  const safari = await fakeSafari(root, options.safari === undefined ? '27.2' : options.safari);
  const env = { PATH: `${NODE_DIR}:/usr/bin:/bin`, A11Y_SAFARI_APP: safari };
  return { root, script, safari, env };
}

async function calls(root) {
  try {
    return (await readFile(path.join(root, 'calls.log'), 'utf8')).trim().split('\n');
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

// --- the script as text --------------------------------------------------------------

// Every word build.sh may hold in a command position. The first group cannot
// run a program or assign a variable; the second can, so each use of one is
// pinned below, argument for argument.
const INERT_WORDS = ['if', 'then', 'else', 'fi', 'do', 'done', 'case', 'esac', '{', '}', '[', 'shift', 'exit', 'pwd', 'printf', 'die'];
const PINNED = {
  node: [
    `node -p 'process.versions.node.split(".")[0]'`,
    'node scripts/assemble.mjs',
    'node browser-adapters/build.mjs "$@"',
    'node browser-adapters/safari/check.mjs --userscripts "$userscripts"',
    `node -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).name' "$payload/manifest.json"`,
  ],
  '"$plutil"': ['"$plutil" -extract CFBundleShortVersionString raw -o - "$safari_plist"'],
  '/bin/cat': ['/bin/cat'],
  // Looks a name up. With any other option, or none, it would run the name.
  command: ['command -v node'],
  // The second and third decide what "$@" is when the build runs.
  set: ['set -euo pipefail', 'set -- --target safari', 'set -- "$@" --no-userscripts'],
  cd: ['cd "$here"', 'cd "$here/../.."', 'cd "$repo_root"'],
  unset: ['unset CDPATH'],
  local: ['local status="$1"'],
  // A for loop assigns its variable.
  for: ['for argument in "$@"', 'for input in core/dist/fixer.iife.js core/dist/build.json'],
};
// Every variable the script assigns. PATH, IFS, and the variables node reads
// are not among them, and neither is anything exported.
const VARIABLES = [
  'here', 'repo_root', 'usage', 'userscripts', 'minimum_node', 'payload', 'node_major', 'safari_app', 'safari_plist', 'plutil',
  'safari_version', 'safari_major', 'safari_rest', 'safari_minor', 'stale', 'userscripts_note', 'extension_name',
];
// Output goes to the terminal or nowhere; the only input is the steps.
const REDIRECTS = ['>/dev/null', '>&1', '>&2', '<<EOF'];

// Reads a script and asserts it is closed: nothing sits in a command position
// but the words above, and each word that can run a program or assign a
// variable is used exactly as listed. Returns what was read.
function assertClosed(source) {
  const read = readShell(source);
  for (const command of read.commands) {
    assert.ok(
      INERT_WORDS.includes(command.word) || Object.hasOwn(PINNED, command.word),
      `build.sh may not run "${command.word}": ${commandText(command)}`,
    );
  }
  for (const [word, expected] of Object.entries(PINNED)) {
    const used = read.commands.filter((command) => command.word === word).map(commandText);
    assert.deepEqual(used, expected, `every use of ${word}, in order`);
  }
  // printf -v assigns a variable, which would get around the list below.
  for (const command of read.commands) {
    if (command.word === 'printf') assert.match(command.args[0], /^'/, `printf takes its format first: ${commandText(command)}`);
  }
  assert.deepEqual(read.functions, ['die'], 'the functions the script defines');
  assert.deepEqual([...new Set(read.assignments)].sort(), [...VARIABLES].sort(), 'the variables the script assigns');
  assert.equal(read.assignments.filter((name) => name === 'plutil').length, 1, 'plutil is assigned once');
  for (const redirect of read.redirects) assert.ok(REDIRECTS.includes(redirect), `build.sh may not redirect with ${redirect}`);
  assert.deepEqual(read.heredocs.map((doc) => doc.delimiter), ['EOF'], 'the steps are the one here-document');
  return read;
}

// One line added to the script after the line that holds `anchor`.
const below = (anchor, line) => (source) => {
  const lines = source.split('\n');
  const index = lines.findIndex((entry) => entry.includes(anchor));
  assert.ok(index >= 0, `the script holds: ${anchor}`);
  lines.splice(index + 1, 0, line);
  return lines.join('\n');
};
// One piece of the script replaced by another.
const swap = (from, to) => (source) => {
  assert.equal(source.split(from).length, 2, `the script holds exactly once: ${from}`);
  return source.replace(from, () => to);
};
const HERE = 'cd "$repo_root"';

// Each plant is a change to the text of build.sh that must not pass, with
// the reason it is refused. Nothing here is written to a file or run.
const PLANTS = [
  ['an application launcher by absolute path', below(HERE, '/usr/bin/open -g -a Safari'), /may not run "\/usr\/bin\/open"/],
  ['an application launcher by bare name', below(HERE, 'open -g -a Safari'), /may not run "open"/],
  ['a signal to a process', below(HERE, 'kill -TERM 12345'), /may not run "kill"/],
  ['a prompt', below(HERE, 'read -r answer'), /may not run "read"/],
  ['a delete outside the payload', below(HERE, 'rm -r "$repo_root/../elsewhere"'), /may not run "rm"/],
  ['another interpreter', below(HERE, '/usr/bin/python3 -c pass'), /may not run "\/usr\/bin\/python3"/],
  ['AppleScript', below(HERE, '/usr/bin/osascript -e "tell application \\"Safari\\" to activate"'), /may not run "\/usr\/bin\/osascript"/],
  ['a download', below(HERE, 'curl -fsSL https://example.invalid/x'), /may not run "curl"/],
  ['a launcher after ||', swap('  || die 1 "the extension build failed. $stale"', '  || /usr/bin/open -a Safari || die 1 "the extension build failed. $stale"'), /may not run "\/usr\/bin\/open"/],
  ['a launcher after &&', below(HERE, '[ -n "$usage" ] && /usr/bin/open -a Safari'), /may not run "\/usr\/bin\/open"/],
  ['a launcher after a semicolon', swap('      userscripts=none\n', '      userscripts=none; /usr/bin/open -a Safari\n'), /may not run "\/usr\/bin\/open"/],
  ['a launcher in a one-line case arm', swap('  *) here="." ;;', '  *) here="."; /usr/bin/open -a Safari ;;'), /may not run "\/usr\/bin\/open"/],
  ['a launcher inside a command substitution', below(HERE, 'opened="$(/usr/bin/open -a Safari)"'), /may not run "\/usr\/bin\/open"/],
  ['a launcher inside a substitution inside a message', swap('"the extension build failed. $stale"', '"the extension build failed. $(/usr/bin/open -a Safari) $stale"'), /may not run "\/usr\/bin\/open"/],
  ['a launcher inside an expansion default', below(HERE, 'opened="${unset_name:-$(/usr/bin/open -a Safari)}"'), /may not run "\/usr\/bin\/open"/],
  ['a launcher in a subshell', below(HERE, '( /usr/bin/open -a Safari )'), /may not run "\/usr\/bin\/open"/],
  ['a launcher in the background', below(HERE, '/usr/bin/open -a Safari &'), /may not run "\/usr\/bin\/open"/],
  ['a launcher as an if condition', below(HERE, 'if /usr/bin/open -a Safari; then exit 0; fi'), /may not run "\/usr\/bin\/open"/],
  ['a launcher behind an environment assignment', below(HERE, 'LANG=C /usr/bin/open -a Safari'), /may not run "\/usr\/bin\/open"/],
  ['a launcher in backticks', below(HERE, 'opened=`/usr/bin/open -a Safari`'), /backtick substitution is not read/],
  ['a launcher inside the printed steps', swap('Built the Safari development extension', 'Built $(/usr/bin/open -a Safari) the Safari development extension'), /command substitution inside the here-document EOF/],
  ['a launcher through the command builtin', below(HERE, 'command /usr/bin/open -a Safari'), /every use of command/],
  ['a launcher through exec', below(HERE, 'exec /usr/bin/open -a Safari'), /may not run "exec"/],
  ['a launcher through eval', below(HERE, 'eval "$usage"'), /may not run "eval"/],
  ['a launcher through a trap', below(HERE, "trap '/usr/bin/open -a Safari' EXIT"), /may not run "trap"/],
  ['a pipe into a shell', below(HERE, "printf '%s\\n' 'open -a Safari' | /bin/sh"), /may not run "\/bin\/sh"/],
  ['another script sourced', below(HERE, '. "$repo_root/scripts/other.sh"'), /may not run "\."/],
  ['a second node program', below(HERE, "node -e 'process.exit(0)'"), /every use of node/],
  ['an extra argument to the build', swap('node browser-adapters/build.mjs "$@"', 'node browser-adapters/build.mjs "$@" --out "$HOME/elsewhere"'), /every use of node/],
  ['an extra argument to the build through set', below(HERE, 'set -- "$@" --out /tmp/elsewhere'), /every use of set/],
  ['a second use of the Safari bundle', below(HERE, '"$plutil" -convert xml1 "$safari_plist"'), /every use of "\$plutil"/],
  ['a file written by redirection', below(HERE, 'printf \'x\' >"$repo_root/README.md"'), /may not redirect with >"\$repo_root\/README\.md"/],
  ['a file appended to', below(HERE, 'printf \'x\' >>"$HOME/.zshrc"'), /may not redirect with >>"\$HOME\/\.zshrc"/],
  ['a file read into the steps', swap('/bin/cat <<EOF', '/bin/cat "$HOME/.ssh/config" <<EOF'), /every use of \/bin\/cat/],
  ['node redefined as a function', below(HERE, 'node() { /usr/bin/open -a Safari; }'), /may not run "\/usr\/bin\/open"/],
  ['a function that does nothing yet', below(HERE, 'later() { exit 0; }'), /the functions the script defines/],
  ['plutil pointed at another program', below(HERE, 'plutil=/usr/bin/open'), /plutil is assigned once/],
  ['plutil assigned by printf', below(HERE, "printf -v plutil '%s' /usr/bin/open"), /printf takes its format first/],
  ['plutil assigned by a loop', below(HERE, 'for plutil in /usr/bin/open; do shift; done'), /every use of for/],
  ['a search path of its own', below(HERE, 'PATH="/tmp/bin:$PATH"'), /the variables the script assigns/],
  ['a preload for node', below(HERE, 'NODE_OPTIONS=--require=/tmp/preload.js'), /the variables the script assigns/],
  ['a variable exported', below(HERE, 'export NODE_OPTIONS'), /may not run "export"/],
  ['a change of directory', below(HERE, 'cd /tmp'), /every use of cd/],
];

describe('build.sh, as written', () => {
  let script = '';
  let code = '';
  let steps = '';

  before(async () => {
    script = await readFile(SCRIPT, 'utf8');
    const lines = script.split('\n');
    const open = lines.indexOf('/bin/cat <<EOF');
    const close = lines.indexOf('EOF');
    assert.ok(open > 0 && close > open, 'the steps are one here-document');
    steps = lines.slice(open + 1, close).join('\n');
    // The script with its comments and the text of the steps taken out.
    code = [...lines.slice(0, open + 1), ...lines.slice(close + 1)]
      .filter((line) => !line.trim().startsWith('#'))
      .join('\n');
  });

  test('passes a shell syntax check', async () => {
    // bash -n parses the script and executes none of it.
    const result = await bash(['-n', SCRIPT], { env: { PATH: '/usr/bin:/bin' } });
    assert.equal(result.code, 0, result.stderr);
    assert.match(script, /^#!\/bin\/bash\n/);
    assert.match(script, /^set -euo pipefail$/m);
  });

  test('names no application launcher, no settings tool, and no Xcode tool, even in a message', () => {
    const forbidden = [
      /(?:^|[\s;&|(])open\s/m,
      /\bosascript\b/,
      /\bautomator\b/,
      /\bxcrun\b/,
      /\bxcodebuild\b/,
      /\bsafari-web-extension-(?:converter|packager)\b/,
      /\bcodesign\b/,
      /\bdefaults\b/,
      /\bpluginkit\b/,
      /\btccutil\b/,
      /\blaunchctl\b/,
      /\bkillall\b|\bpkill\b/,
      /Contents\/MacOS/,
      /\bcurl\b|\bwget\b/,
      // pnpm is named in messages as the command to run. It is never run.
      /^\s*pnpm\b/m,
    ];
    for (const pattern of forbidden) assert.doesNotMatch(code, pattern);
  });

  test('runs node, plutil, and cat, each exactly as listed, and nothing else', () => {
    const read = assertClosed(script);
    // The here-document the reader found is the text the other tests read.
    assert.equal(read.heredocs[0].body, steps);
    assert.equal(read.heredocs[0].expands, true);
    // The Safari bundle is used once: to read a version with plutil, which
    // is named by absolute path.
    assert.equal(code.match(/"\$plutil"/g).length, 2, 'plutil is tested for, then run once');
    assert.match(code, /^plutil=\/usr\/bin\/plutil$/m);
    assert.match(code, /^safari_plist="\$safari_app\/Contents\/Info\.plist"$/m);
  });

  for (const [name, plant, reason] of PLANTS) {
    test(`would not pass with ${name}`, () => {
      const planted = plant(script);
      assert.notEqual(planted, script);
      assert.throws(() => assertClosed(planted), reason);
    });
  }

  test('the reader finds a command wherever the shell would run one', () => {
    const read = readShell(
      [
        '# a comment with $(not a command) in it',
        'first one "two words" \'three $(still text)\' >/dev/null 2>&1 \\',
        '  || second',
        'name="$(third "$(fourth)")" fifth sixth',
        'case "$x" in',
        '  a|b) seventh ;;',
        '  *)',
        '    eighth',
        '    ;;',
        'esac',
        'if ninth; then tenth; else eleventh; fi',
        'twelfth | thirteenth && { fourteenth; }',
        'fn() { fifteenth; }',
        'cat <<END',
        'text that is not a command',
        'END',
        'last',
        '',
      ].join('\n'),
    );
    assert.deepEqual(
      read.commands.map((command) => command.word).filter((word) => !['if', 'then', 'else', 'fi', 'case', 'esac', '{', '}'].includes(word)),
      ['first', 'second', 'third', 'fourth', 'fifth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh', 'twelfth', 'thirteenth', 'fourteenth', 'fifteenth', 'cat', 'last'],
    );
    assert.deepEqual(read.commands[0].args, ['one', '"two words"', "'three $(still text)'"]);
    assert.deepEqual(read.assignments, ['name']);
    assert.deepEqual(read.functions, ['fn']);
    assert.deepEqual(read.redirects, ['>/dev/null', '>&1', '<<END']);
    assert.deepEqual(read.heredocs, [{ delimiter: 'END', expands: true, body: 'text that is not a command' }]);
  });

  test('the reader refuses what it cannot read, instead of skipping it', () => {
    for (const [source, reason] of [
      ['x=`date`\n', /backtick/],
      ['echo "a `date` b"\n', /backtick/],
      ['x=$((1 + 1))\n', /arithmetic/],
      ['diff <(one) <(two)\n', /process substitution/],
      ['cat <<<"text"\n', /here-string/],
      ["printf $'a\\tb'\n", /ANSI-C/],
      ['one &>file\n', /"&>" redirection/],
      ['cat <<EOF\n$(date)\nEOF\n', /command substitution inside the here-document/],
      ['cat <<EOF\nnever closed\n', /never ends/],
      ['echo "never closed\n', /never closes/],
      ['x="$(one\n', /never closes/],
      ['one )\n', /nothing to close/],
    ]) {
      assert.throws(() => readShell(source), reason, source);
    }
    // A quoted delimiter stops the shell from expanding the body.
    assert.equal(readShell("cat <<'EOF'\n$(date)\nEOF\n").heredocs[0].expands, false);
  });

  test('checks tools and inputs first, then assembles, builds, checks, and prints the steps', () => {
    const order = [
      'command -v node',
      '[ -f "$safari_plist" ]',
      'browser-adapters/node_modules/esbuild',
      'for input in core/dist/fixer.iife.js core/dist/build.json',
      'node scripts/assemble.mjs',
      'node browser-adapters/build.mjs "$@"',
      'node browser-adapters/safari/check.mjs --userscripts "$userscripts"',
      '/bin/cat <<EOF',
    ];
    const positions = order.map((text) => code.indexOf(text));
    for (const [index, position] of positions.entries()) assert.ok(position > 0, `${order[index]} is in the script`);
    assert.deepEqual([...positions].sort((a, b) => a - b), positions);
  });

  test('the printed steps name the exact Safari controls from the D-005 result', () => {
    for (const label of [
      'Safari > Settings > Advanced',
      '"Show features for web developers"',
      'Safari > Settings > Developer, click "Add Temporary Extension…"',
      'Authenticate at the unsigned-extension prompt (password or Touch ID)',
      'click "Select"',
      'choose "Always Allow on This Website"',
      'Never choose "Always Allow on Every Website…"',
      'Safari > Settings > Extensions',
      'click\n"Reload"',
      'when it quits, and after 24 hours',
      'curl -s http://127.0.0.1:41731/__journal',
      'browser-adapters/safari/README.md',
    ]) {
      assert.ok(steps.includes(label), `the steps say: ${label}`);
    }
    assert.match(steps, /Nothing\nwas started, added, enabled, or granted\. Every step below is your own click\./);
    assert.match(steps, /before the harness starts any accessibility activity/);
  });

  test('the printed steps say what to run first after a change to the core or a user script', () => {
    assert.match(steps, /After a change: if it was under core\/ or userscripts\/, first run\npnpm --dir core run build\. Then run this script again; it assembles the rule\ndata itself\./);
  });
});

describe('build.sh, run as a copy in a scratch tree', () => {
  test('assembles, builds, checks, and prints the folder and the steps', async () => {
    const tree = await scratchTree('run-ok');
    const result = await run(tree.script, [], tree.env);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.deepEqual(await calls(tree.root), [ASSEMBLE, BUILD, CHECK]);
    const out = result.stdout;
    const positions = ['stand-in assemble ran', 'stand-in build ran', 'stand-in check ran', 'Built the Safari development extension'].map((text) =>
      out.indexOf(text),
    );
    assert.ok(positions.every((position) => position >= 0), out);
    assert.deepEqual([...positions].sort((a, b) => a - b), positions);
    assert.match(out, /\n {2}\/.*\/browser-adapters\/dist\/safari\n/);
    assert.ok(out.includes(`with "${EXTENSION_NAME}" in the Temporary list`));
    assert.ok(out.includes(`Safari 27.2 at ${tree.safari} was read for its version only.`));
    assert.ok(out.includes('click "Add Temporary Extension…"'));
    assert.ok(out.includes('User scripts are packaged; the "userscripts" line above names them. For\ndeclarative-rule evidence, build with --no-userscripts instead.'));
  });

  test('assembles the bootstrap file itself, so one left by an earlier assemble is never what gets built', async () => {
    // What scripts/run.sh --no-userscripts, or a rule edit with no assemble,
    // leaves behind: a bootstrap file that is not the current one.
    const tree = await scratchTree('run-stale-bootstrap');
    const bootstrap = path.join(tree.root, 'core', 'dist', 'bootstrap.json');
    await writeFile(bootstrap, '{ "left": "by an earlier assemble" }\n');
    const result = await run(tree.script, [], tree.env);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(await readFile(bootstrap, 'utf8'), '{}\n', 'the stand-in assemble wrote it again before the build ran');
    assert.deepEqual(await calls(tree.root), [ASSEMBLE, BUILD, CHECK]);
  });

  test('needs no bootstrap file to start: assembling it is the first step', async () => {
    const tree = await scratchTree('run-no-bootstrap');
    await assert.rejects(readFile(path.join(tree.root, 'core', 'dist', 'bootstrap.json')), { code: 'ENOENT' });
    const result = await run(tree.script, [], tree.env);
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(await calls(tree.root), [ASSEMBLE, BUILD, CHECK]);
  });

  test('--no-userscripts builds a folder with no user script, checks for that, and says so', async () => {
    const tree = await scratchTree('run-no-userscripts');
    const result = await run(tree.script, ['--no-userscripts'], tree.env);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stderr, '');
    // The bootstrap file is assembled whole, for all three hosts; only this
    // folder leaves the user scripts out.
    assert.deepEqual(await calls(tree.root), [ASSEMBLE, BUILD_OFF, CHECK_OFF]);
    assert.ok(result.stdout.includes('Built with --no-userscripts: this folder packages no user script. It is the\nfolder for declarative-rule evidence.'));
    assert.equal(result.stdout.includes('User scripts are packaged'), false);
    assert.ok(result.stdout.includes('click "Add Temporary Extension…"'));
  });

  test('a build with user scripts after one without packages them again', async () => {
    const tree = await scratchTree('run-off-then-on');
    assert.equal((await run(tree.script, ['--no-userscripts'], tree.env)).code, 0);
    const result = await run(tree.script, [], tree.env);
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(await calls(tree.root), [ASSEMBLE, BUILD_OFF, CHECK_OFF, ASSEMBLE, BUILD, CHECK]);
    assert.ok(result.stdout.includes('User scripts are packaged'));
  });

  test('stops before the build when assemble refuses the rule data, and says the old folder is stale', async () => {
    const tree = await scratchTree('run-assemble-fails');
    // A folder from an earlier run, which still loads in Safari.
    const old = path.join(tree.root, 'browser-adapters', 'dist', 'safari');
    await mkdir(old, { recursive: true });
    await writeFile(path.join(old, 'manifest.json'), '{ "name": "from an earlier build" }\n');
    await writeFile(path.join(tree.root, 'assemble.exit'), '1');
    const result = await run(tree.script, [], tree.env);
    assert.equal(result.code, 1);
    assert.equal(
      result.stderr,
      `build-safari: core/dist/bootstrap.json was not assembled; the reason is above. Nothing was built. ${STALE}\n`,
    );
    assert.deepEqual(await calls(tree.root), [ASSEMBLE]);
    assert.equal(result.stdout.includes('Add Temporary Extension'), false);
    assert.equal(result.stdout.includes('Built the Safari development extension'), false);
    // The message is true: the earlier folder is still there, untouched.
    assert.equal(await readFile(path.join(old, 'manifest.json'), 'utf8'), '{ "name": "from an earlier build" }\n');
  });

  test('prints an absolute folder that exists and holds the manifest', async () => {
    const tree = await scratchTree('run-folder');
    const result = await run(tree.script, [], tree.env);
    const folder = /\n {2}(\/.*\/browser-adapters\/dist\/safari)\n/.exec(result.stdout)[1];
    assert.equal(JSON.parse(await readFile(path.join(folder, 'manifest.json'), 'utf8')).name, EXTENSION_NAME);
  });

  test('is idempotent: a second run does the same and prints the same', async () => {
    const tree = await scratchTree('run-twice');
    const first = await run(tree.script, [], tree.env);
    const second = await run(tree.script, [], tree.env);
    assert.equal(first.code, 0, first.stderr);
    assert.equal(second.code, 0, second.stderr);
    assert.equal(second.stdout, first.stdout);
    assert.deepEqual(await calls(tree.root), [ASSEMBLE, BUILD, CHECK, ASSEMBLE, BUILD, CHECK]);
  });

  test('works from any working directory, and when called by a relative path', async () => {
    const tree = await scratchTree('run-cwd');
    const result = await new Promise((resolve) => {
      execFile('/bin/bash', ['build.sh'], { env: tree.env, cwd: path.dirname(tree.script) }, (error, stdout, stderr) => {
        resolve({ code: error === null ? 0 : error.code, stdout, stderr });
      });
    });
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(await calls(tree.root), [ASSEMBLE, BUILD, CHECK]);
  });

  test('stops with no steps when the build fails, and does not say there is no folder', async () => {
    const tree = await scratchTree('run-build-fails');
    const old = path.join(tree.root, 'browser-adapters', 'dist', 'safari');
    await mkdir(old, { recursive: true });
    await writeFile(path.join(old, 'manifest.json'), '{ "name": "from an earlier build" }\n');
    await writeFile(path.join(tree.root, 'build.exit'), '1');
    const result = await run(tree.script, [], tree.env);
    assert.equal(result.code, 1);
    assert.equal(result.stderr, `build-safari: the extension build failed. ${STALE}\n`);
    assert.doesNotMatch(result.stderr, /There is no folder to load/);
    assert.deepEqual(await calls(tree.root), [ASSEMBLE, BUILD]);
    assert.equal(result.stdout.includes('Add Temporary Extension'), false);
    assert.equal(await readFile(path.join(old, 'manifest.json'), 'utf8'), '{ "name": "from an earlier build" }\n');
  });

  test('stops with no steps when the static check fails', async () => {
    const tree = await scratchTree('run-check-fails');
    await writeFile(path.join(tree.root, 'check.exit'), '1');
    const result = await run(tree.script, [], tree.env);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /^build-safari: the built folder failed its static check\. Do not load browser-adapters\/dist\/safari in Safari\.$/m);
    assert.deepEqual(await calls(tree.root), [ASSEMBLE, BUILD, CHECK]);
    assert.equal(result.stdout.includes('Add Temporary Extension'), false);
  });

  test('fails with a clear message when node is missing, before anything runs', async () => {
    const tree = await scratchTree('no-node');
    const empty = path.join(tree.root, 'empty-path');
    await mkdir(empty);
    const result = await run(tree.script, [], { ...tree.env, PATH: empty });
    assert.equal(result.code, 69);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^build-safari: node is not on PATH\. Install Node 26 or later, then run this again\.$/m);
    assert.deepEqual(await calls(tree.root), []);
  });

  test('fails with a clear message when node is too old', async () => {
    const tree = await scratchTree('old-node');
    const bin = path.join(tree.root, 'old-node-bin');
    await mkdir(bin);
    // A stand-in "node" that answers the version question as Node 20 would.
    await writeFile(path.join(bin, 'node'), '#!/bin/bash\nprintf \'20\\n\'\n');
    await chmod(path.join(bin, 'node'), 0o755);
    const result = await run(tree.script, [], { ...tree.env, PATH: `${bin}:/usr/bin:/bin` });
    assert.equal(result.code, 69);
    assert.match(result.stderr, /^build-safari: node 20 is too old\. The extension build needs Node 26 or later\.$/m);
    assert.deepEqual(await calls(tree.root), []);
  });

  test('fails with a clear message when Safari is not installed', async () => {
    const tree = await scratchTree('no-safari');
    const missing = path.join(tree.root, 'Missing.app');
    const result = await run(tree.script, [], { ...tree.env, A11Y_SAFARI_APP: missing });
    assert.equal(result.code, 69);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, `build-safari: Safari is not installed at ${missing}.\n`);
    assert.deepEqual(await calls(tree.root), []);
  });

  for (const version of ['18.3', '18.0.1', '17.6', '16.4']) {
    test(`refuses Safari ${version}, which cannot add a temporary extension from a folder`, async () => {
      const tree = await scratchTree(`safari-${version}`, { safari: version });
      const result = await run(tree.script, [], tree.env);
      assert.equal(result.code, 69);
      assert.ok(result.stderr.includes(`Safari ${version} at ${tree.safari} cannot add a temporary extension from a folder.`));
      assert.match(result.stderr, /That needs Safari 18\.4 or later\./);
      assert.deepEqual(await calls(tree.root), []);
    });
  }

  for (const version of ['18.4', '18.10', '19.0', '26.2', '27', '27.2.1']) {
    test(`accepts Safari ${version}`, async () => {
      const tree = await scratchTree(`safari-ok-${version}`, { safari: version });
      const result = await run(tree.script, [], tree.env);
      assert.equal(result.code, 0, result.stderr);
      assert.ok(result.stdout.includes(`Safari ${version} at `));
    });
  }

  for (const [name, version] of [['no version', null], ['a version that is not a number', 'seventeen']]) {
    test(`fails with a clear message when Safari reports ${name}`, async () => {
      const tree = await scratchTree('safari-unreadable', { safari: version });
      const result = await run(tree.script, [], tree.env);
      assert.equal(result.code, 69);
      assert.match(result.stderr, /^build-safari: .*(?:cannot be read from|reports a version this script cannot read)/m);
      assert.deepEqual(await calls(tree.root), []);
    });
  }

  test('fails with the install command when the build dependencies are missing', async () => {
    const tree = await scratchTree('no-deps', { deps: false });
    const result = await run(tree.script, [], tree.env);
    assert.equal(result.code, 69);
    assert.equal(
      result.stderr,
      'build-safari: the build dependencies are not installed. Run: pnpm --dir browser-adapters install --frozen-lockfile\n',
    );
    assert.deepEqual(await calls(tree.root), []);
  });

  // The core build writes both. Without either, assemble has nothing to pin.
  for (const [missing, present] of [
    ['core/dist/fixer.iife.js', ['build.json', 'bootstrap.json']],
    ['core/dist/build.json', ['fixer.iife.js', 'bootstrap.json']],
  ]) {
    test(`fails with the command to run when ${missing} is missing`, async () => {
      const tree = await scratchTree('no-input', { inputs: present });
      const result = await run(tree.script, [], tree.env);
      assert.equal(result.code, 66);
      assert.equal(
        result.stderr,
        `build-safari: ${missing} is missing. Run: pnpm --dir core install --frozen-lockfile && pnpm --dir core run build\n`,
      );
      assert.deepEqual(await calls(tree.root), []);
    });
  }

  test('takes --no-userscripts and --help: anything else is a usage error', async () => {
    const tree = await scratchTree('usage');
    const usage = 'usage: browser-adapters/safari/build.sh [--no-userscripts]\n';
    for (const args of [['--wrapper'], ['--target', 'safari'], ['dist'], [''], ['--no-userscripts', '--wrapper'], ['--no-userscript'], ['--userscripts', 'none']]) {
      const result = await run(tree.script, args, tree.env);
      assert.equal(result.code, 64, JSON.stringify(args));
      assert.equal(result.stderr, usage);
      assert.equal(result.stdout, '');
    }
    for (const args of [['--help'], ['-h'], ['--no-userscripts', '--help']]) {
      const help = await run(tree.script, args, tree.env);
      assert.equal(help.code, 0, JSON.stringify(args));
      assert.equal(help.stdout, usage);
    }
    assert.deepEqual(await calls(tree.root), []);
  });
});
