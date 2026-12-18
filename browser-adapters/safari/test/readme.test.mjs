// Tests for browser-adapters/safari/README.md.
//
// The README is what a person follows at the browser. Each test pins one
// statement that a review found false, overstated, or missing, so the text
// cannot drift back. The claims the README makes about this directory are
// checked against the files here, not only read.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { describe, test } from 'node:test';

import { SAFARI_RULES } from '../check.mjs';

const read = (name) => readFile(new URL(`../${name}`, import.meta.url), 'utf8');
const readme = await read('README.md');

// The text of one "## " section, heading excluded.
function section(title) {
  const start = readme.indexOf(`\n## ${title}\n`);
  assert.ok(start >= 0, `the README has a section "${title}"`);
  const from = start + title.length + 5;
  const end = readme.indexOf('\n## ', from);
  return readme.slice(from, end === -1 ? readme.length : end);
}

// Prose with its line breaks taken out, so a sentence can be matched whole.
const flat = (text) => text.replace(/\s+/g, ' ');

describe('the Safari README', () => {
  test('opens with YAML frontmatter, above the title', () => {
    assert.match(readme, /^---\n(?:.*\n)+?---\n\n# Loading the fixer in Safari\n/);
    assert.doesNotMatch(readme.split('\n# ')[0], /^\*\*[A-Za-z ]+:\*\*/m);
  });

  test('says that enabling the extension is the person’s click, and that no script does it', () => {
    const intro = flat(readme.slice(readme.indexOf('# Loading the fixer in Safari'), readme.indexOf('## How it is loaded')));
    assert.ok(intro.includes('Enabling this extension is a deliberate click by the person at the browser.'));
    assert.ok(intro.includes('No script in this repository adds or enables the extension, grants it a site, or answers a Safari prompt for you.'));
  });

  test('does not say that no script in the repository starts Safari, and names the two that do', () => {
    const text = flat(readme);
    assert.doesNotMatch(text, /Nothing in this repository automates/);
    assert.doesNotMatch(text, /No script starts Safari/);
    assert.doesNotMatch(text, /Nothing in this repository answers/);
    assert.ok(text.includes('Nothing under `browser-adapters/safari/` starts Safari or any other application.'));
    assert.ok(text.includes('Two scripts elsewhere in the repository do start Safari'));
    assert.ok(text.includes('`scripts/matrix.mjs` opens fixture pages in Safari for a fixture run.'));
    assert.ok(text.includes('`scripts/permissions.sh --grant` starts Safari in the background so macOS can ask for the Automation grant.'));
  });

  test('what it says of this directory is true of the check: it can start nothing', async () => {
    // build.sh is held to a closed list of programs in build-script.test.mjs.
    // The check is the other file here that runs: it may read files and
    // nothing else.
    const check = await read('check.mjs');
    const imported = [...check.matchAll(/^import .* from '([^']+)';$/gm)].map((match) => match[1]).sort();
    assert.deepEqual(imported, ['node:crypto', 'node:fs/promises', 'node:path', 'node:url', 'node:util']);
    assert.doesNotMatch(check, /\bimport\s*\(/);
    assert.doesNotMatch(check, /\brequire\s*\(/);
    assert.deepEqual(check.match(/^import \{ ([^}]+) \} from 'node:fs\/promises';$/m)[1].split(', ').sort(), ['readFile', 'readdir']);
  });

  test('gives the command that builds the folder with user scripts off, and how to tell which folder was built', () => {
    const build = section('Build');
    assert.ok(build.includes('\n./browser-adapters/safari/build.sh --no-userscripts\n'));
    assert.ok(flat(build).includes('Declarative-rule evidence is collected with user scripts off'));
    assert.ok(flat(build).includes('The `userscripts` line of the check output says which folder you built'));
    for (const line of ['`userscripts  (none packaged)`', '`userscripts  (none packaged: the bootstrap file lists no user script)`']) {
      assert.ok(build.includes(line), line);
    }
  });

  test('the reload steps name the core build first, then the script that assembles and builds', () => {
    const reload = section('Reload after a rebuild');
    const coreBuild = reload.indexOf('pnpm --dir core run build');
    const safariBuild = reload.indexOf('./browser-adapters/safari/build.sh');
    const reloadClick = reload.indexOf('click **Reload**');
    assert.ok(coreBuild >= 0 && safariBuild > coreBuild && reloadClick > safariBuild, 'core build, then build.sh, then Reload');
    assert.ok(flat(reload).includes('It runs `node scripts/assemble.mjs` itself'));
    assert.ok(flat(reload).includes('If it exits with anything but 0, stop: the folder in Safari is the old one.'));
  });

  test('says what build.sh runs, in the order build.sh runs it', async () => {
    const build = section('Build');
    const order = ['node scripts/assemble.mjs', 'node browser-adapters/build.mjs --target safari', 'node browser-adapters/safari/check.mjs'];
    const positions = order.map((text) => build.indexOf(text));
    assert.ok(positions.every((position) => position >= 0), 'each step is named');
    assert.deepEqual([...positions].sort((a, b) => a - b), positions);
    const script = await read('build.sh');
    const inScript = ['node scripts/assemble.mjs \\', 'node browser-adapters/build.mjs "$@" \\', 'node browser-adapters/safari/check.mjs --userscripts'].map((text) =>
      script.indexOf(`\n${text}`),
    );
    assert.ok(inScript.every((position) => position >= 0), 'each step is in build.sh');
    assert.deepEqual([...inScript].sort((a, b) => a - b), inScript);
  });

  test('does not say a failed build leaves no folder', () => {
    const build = flat(section('Build'));
    assert.ok(build.includes('A folder from an earlier run may still be there: do not load it, and do not reload it in Safari'));
  });

  test('describes the five checks, and does not claim the Safari cases are complete', () => {
    const check = section('The static check');
    for (const name of ['hosts', 'manifest', 'hashes', 'files', 'safari-keys']) {
      assert.match(check, new RegExp(`^\\| \`${name}\` \\| `, 'm'), `a table row for ${name}`);
    }
    assert.equal(SAFARI_RULES.length, 9, 'the README says nine; change both together');
    assert.ok(flat(check).includes('the manifest holds none of the nine known cases of something Safari 27 rejects or silently ignores'));
    assert.doesNotMatch(flat(readme), /holds nothing Safari 27 rejects/);
    assert.ok(flat(check).includes('They are not every key Safari ignores.'));
  });

  test('does not say that no other manifest key names a host', () => {
    const text = flat(readme);
    assert.doesNotMatch(text, /no other manifest key names a host/);
    assert.ok(text.includes('no other manifest key holds a URL or a match pattern'));
    assert.ok(text.includes("names no source but `'self'` and `'none'`"));
  });

  test('says what the static check does not prove', () => {
    const check = flat(section('The static check'));
    assert.ok(check.includes('A folder whose files and record were both rewritten to agree passes the `files` check.'));
    assert.ok(check.includes('Whether the core was rebuilt after `core/` or `userscripts/` changed is not compared'));
  });
});
