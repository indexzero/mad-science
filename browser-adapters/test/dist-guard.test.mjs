// The suites that check browser-adapters/dist/<target> first put the directory
// through two comparisons. This file tests both, on copies.
//
//   The guard (loadDist) compares the directory, byte for byte, with a fresh
//   build from core/dist/bootstrap.json and core/dist. It catches a missing,
//   edited, or out-of-date directory. It cannot see a bootstrap file that is
//   itself older than the sources, because the fresh build reads that same
//   file.
//
//   The source comparison (ruleDifferences, userScriptDifferences) compares
//   what the directory packages with rules/*.rules.json and userscripts/ as
//   they are now. It catches what the guard cannot.
//
// Neither rebuilds core/, so a core/dist older than core/src is outside both.

import assert from 'node:assert/strict';
import { appendFile, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, test } from 'node:test';

import { build, canonicalJson, sha256Hex } from '../build.mjs';
import {
  loadDist,
  parseBootstrapScript,
  parseDiagnosticsScript,
  ruleDifferences,
  userScriptCoverage,
  userScriptDifferences,
} from './helpers/dist.mjs';
import { readJson, realBootstrapFile, scratch } from './helpers/inputs.mjs';

const root = await scratch('dist-guard');
let serial = 0;

// A current build of the real inputs, in a private dist root.
async function freshDistRoot(options = {}) {
  serial += 1;
  const distRoot = path.join(root, `dist-${serial}`);
  const { file } = await realBootstrapFile();
  await build({ target: 'chrome', bootstrap: file, out: path.join(distRoot, 'chrome'), ...options });
  return distRoot;
}

const load = (distRoot) => loadDist('chrome', path.join(root, `scratch-${serial}`), { distRoot });

// A copy of the assembled bootstrap file with `edit` applied, as an earlier
// or a different assembly would have left it. The rules hash is kept true to
// the edited rule data, as assemble keeps it.
async function assembledWith(edit) {
  serial += 1;
  const { file } = await realBootstrapFile();
  const bootstrap = await readJson(file);
  edit(bootstrap);
  bootstrap.build.rulesHash = sha256Hex(canonicalJson(bootstrap.bundle));
  const edited = path.join(root, `bootstrap-${serial}.json`);
  await writeFile(edited, `${JSON.stringify(bootstrap, null, 2)}\n`);
  return edited;
}

// Builds from the given bootstrap file into a private dist root and reads the
// result the way loadDist presents it, without the guard.
async function builtFrom(bootstrapFile, options = {}) {
  serial += 1;
  const distRoot = path.join(root, `dist-${serial}`);
  const dir = path.join(distRoot, 'chrome');
  await build({ target: 'chrome', bootstrap: bootstrapFile, out: dir, ...options });
  const info = await readJson(path.join(dir, 'build-info.json'));
  return {
    distRoot,
    dir,
    info,
    noUserscripts: info.options.noUserscripts === true,
    bootstrap: parseBootstrapScript(await readFile(path.join(dir, 'bootstrap.generated.js'), 'utf8')),
    diagnostics: parseDiagnosticsScript(await readFile(path.join(dir, 'diagnostics-data.generated.js'), 'utf8')),
  };
}

describe('the guard in front of the dist suites', () => {
  test('accepts a current build', async () => {
    const ext = await load(await freshDistRoot());
    assert.equal(ext.target, 'chrome');
    assert.ok(ext.files.includes('manifest.json'));
    assert.equal(ext.bootstrap.adapter, 'webextension');
    assert.equal(ext.noUserscripts, false);
  });

  test('accepts a current build made with --no-userscripts, because the directory records the flag', async () => {
    const ext = await load(await freshDistRoot({ noUserscripts: true }));
    assert.deepEqual(ext.info.bootstrap.userscripts, []);
    assert.deepEqual(ext.info.options, { noUserscripts: true });
    assert.equal(ext.noUserscripts, true);
    assert.equal(ext.manifest.content_scripts.length, 1);
  });

  // An empty list alone is not a --no-userscripts build. This directory was
  // built, with no flag, from a bootstrap file that held no user script: what
  // a build made before a script was enabled, or after an assembly with user
  // scripts off, leaves behind. Against an assembly that now holds a script
  // it is out of date.
  test('rejects a directory that packages no user script and does not record --no-userscripts', async (t) => {
    const assembled = await readJson((await realBootstrapFile()).file);
    if (assembled.userscripts.length === 0) {
      t.skip('the assembled bootstrap file holds no user script, so there is nothing for the directory to be missing');
      return;
    }
    const earlier = await builtFrom(await assembledWith((bootstrap) => {
      bootstrap.userscripts = [];
    }));
    assert.deepEqual(earlier.info.userscripts, []);
    assert.deepEqual(earlier.info.options, { noUserscripts: false });
    await assert.rejects(
      load(earlier.distRoot),
      /stale or was edited: .*manifest\.json.* differ from a fresh build of the assembled inputs .*Run: node browser-adapters\/build\.mjs --target chrome( --bootstrap \S+)?$/,
    );
  });

  test('rejects a directory that was never built, naming the command', async () => {
    await assert.rejects(load(path.join(root, 'absent')), /has not been built\. Run: node browser-adapters\/build\.mjs --target chrome/);
  });

  test('rejects an edited core bundle', async () => {
    const distRoot = await freshDistRoot();
    await appendFile(path.join(distRoot, 'chrome', 'fixer.iife.js'), '/* edited */\n');
    await assert.rejects(load(distRoot), /stale or was edited: fixer\.iife\.js differ/);
  });

  test('rejects a widened manifest', async () => {
    const distRoot = await freshDistRoot();
    const file = path.join(distRoot, 'chrome', 'manifest.json');
    const manifest = JSON.parse(await readFile(file, 'utf8'));
    manifest.host_permissions.push('https://elsewhere.example/*');
    await writeFile(file, `${JSON.stringify(manifest, null, 2)}\n`);
    await assert.rejects(load(distRoot), /stale or was edited: manifest\.json differ/);
  });

  test('rejects a file the build did not emit', async () => {
    const distRoot = await freshDistRoot();
    await writeFile(path.join(distRoot, 'chrome', 'extra.js'), 'globalThis.extra = true;\n');
    await assert.rejects(load(distRoot), /stale or was edited: extra\.js differ/);
  });

  test('rejects a missing file', async () => {
    const distRoot = await freshDistRoot();
    await rm(path.join(distRoot, 'chrome', 'service-worker.js'));
    await assert.rejects(load(distRoot), /stale or was edited: service-worker\.js differ/);
  });

  test('names --no-userscripts in the command when that is how the directory was built', async () => {
    const distRoot = await freshDistRoot({ noUserscripts: true });
    await appendFile(path.join(distRoot, 'chrome', 'diagnostics.js'), '/* edited */\n');
    await assert.rejects(load(distRoot), /Run: node browser-adapters\/build\.mjs --target chrome --no-userscripts( --bootstrap \S+)?$/);
  });
});

// The review's case: a rule was revised in rules/ and only the adapter build
// was run again. The directory is a faithful build of the old assembly, so
// the guard accepts it.
//
// These tests are about the comparison itself, so they do not depend on the
// working tree being in step. The sources are taken to be what the assembled
// bootstrap file holds, and the stale side is made here: a bootstrap file
// that differs from those sources the way an out-of-date one does.
// allowlist.test.mjs is where the real directories meet the real source files.
describe('the comparison with rules/ and userscripts/', () => {
  const scriptEntry = (id) => ({
    id,
    scope: { origin: 'http://127.0.0.1:41731', pathname: `/${id}.html`, frame: 'top' },
    runAt: 'document_idle',
  });

  // Source files that say exactly what the assembled bootstrap file says.
  async function readSources() {
    const assembled = await readJson((await realBootstrapFile()).file);
    return {
      bundle: assembled.bundle,
      allowlist: assembled.allowlist,
      userscripts: assembled.userscripts.map(({ id, scope, runAt }) => ({ id, scope, runAt })),
    };
  }

  test('a build of an assembly that matches the sources has no difference from them', async () => {
    const sources = await readSources();
    const current = await builtFrom((await realBootstrapFile()).file);
    assert.deepEqual(ruleDifferences(current, sources), []);
    assert.deepEqual(userScriptDifferences(current, sources), []);
  });

  test('a rule revised after the assembly is reported by its ID', async () => {
    const sources = await readSources();
    const revised = sources.bundle.rules.find((rule) => typeof rule.patch?.['aria-label'] === 'string');
    assert.ok(revised, 'the rule packs hold a rule with an accessible name');
    const stale = await builtFrom(await assembledWith((bootstrap) => {
      bootstrap.bundle.rules.find((rule) => rule.id === revised.id).patch['aria-label'] = 'The name before it was revised';
    }));
    // A faithful build of that assembly: its own hashes agree with each other.
    assert.equal(stale.info.bootstrap.rulesHash, sha256Hex(canonicalJson(stale.bootstrap.bundle)));
    assert.notEqual(stale.info.bootstrap.rulesHash, sha256Hex(canonicalJson(sources.bundle)));
    const differences = ruleDifferences(stale, sources);
    assert.equal(differences.length, 1);
    assert.match(differences[0], new RegExp(`^rule "${revised.id}" differs between rules/ and the extension\\. Reassemble and rebuild: node scripts/assemble\\.mjs`));
  });

  test('a rule removed from rules/, a rule added to it, and a changed order are each reported', async () => {
    const sources = await readSources();
    const [first] = sources.bundle.rules;
    const extra = { ...structuredClone(first), id: 'left-over-from-an-earlier-pack' };

    const withRemoved = await builtFrom(await assembledWith((bootstrap) => {
      bootstrap.bundle.rules.push(extra);
    }));
    assert.deepEqual(ruleDifferences(withRemoved, sources).map((line) => line.split('. ')[0]), [
      'rule "left-over-from-an-earlier-pack" is in the extension but no longer in rules/',
    ]);

    const withoutNew = await builtFrom(await assembledWith((bootstrap) => {
      bootstrap.bundle.rules.shift();
    }));
    assert.deepEqual(ruleDifferences(withoutNew, sources).map((line) => line.split('. ')[0]), [
      `rule "${first.id}" is in rules/ but not in the extension`,
    ]);

    if (sources.bundle.rules.length > 1) {
      const reordered = await builtFrom(await assembledWith((bootstrap) => {
        bootstrap.bundle.rules.reverse();
      }));
      assert.deepEqual(ruleDifferences(reordered, sources).map((line) => line.split('. ')[0]), [
        'the rules are packaged in a different order than rules/ gives them',
      ]);
    }
  });

  test('user scripts are compared by ID, scope, and runAt', async () => {
    const current = await builtFrom((await realBootstrapFile()).file);
    const packaged = current.diagnostics.userscripts.map(({ id, scope, runAt }) => ({ id, scope, runAt }));
    const sources = { ...(await readSources()), userscripts: packaged };
    assert.deepEqual(userScriptDifferences(current, sources), []);

    const enabledLater = { ...sources, userscripts: [...packaged, scriptEntry('enabled-after-the-assembly')] };
    assert.deepEqual(userScriptDifferences(current, enabledLater).map((line) => line.split('. ')[0]), [
      'user script "enabled-after-the-assembly" is enabled in userscripts/ but not in the extension',
    ]);

    for (const script of packaged) {
      const disabledLater = { ...sources, userscripts: packaged.filter((entry) => entry.id !== script.id) };
      assert.deepEqual(userScriptDifferences(current, disabledLater).map((line) => line.split('. ')[0]), [
        `user script "${script.id}" is in the extension but not enabled in userscripts/`,
      ]);
      const rescoped = {
        ...sources,
        userscripts: packaged.map((entry) =>
          entry.id === script.id ? { ...entry, scope: { ...entry.scope, pathname: '/*' }, runAt: 'document_start' } : entry,
        ),
      };
      const [difference, ...rest] = userScriptDifferences(current, rescoped);
      assert.deepEqual(rest, []);
      assert.match(difference, new RegExp(`^user script "${script.id}" has scope or runAt `));
    }
  });

  // The other state the review reproduced: the bootstrap file was assembled
  // with user scripts off (scripts/run.sh --no-userscripts leaves it so) and
  // the adapter build was then run with no flag.
  test('an extension that packages no user script is a difference unless the build records --no-userscripts', async () => {
    const sources = { ...(await readSources()), userscripts: [scriptEntry('enabled-in-the-registry')] };
    const assembledOff = await assembledWith((bootstrap) => {
      bootstrap.userscripts = [];
    });

    const unexplained = await builtFrom(assembledOff);
    assert.deepEqual(unexplained.info.options, { noUserscripts: false });
    assert.deepEqual(userScriptDifferences(unexplained, sources).map((line) => line.split('. ')[0]), [
      'user script "enabled-in-the-registry" is enabled in userscripts/ but not in the extension',
    ]);
    assert.match(userScriptDifferences(unexplained, sources)[0], /To leave user scripts out on purpose, build with --no-userscripts/);

    const onPurpose = await builtFrom(assembledOff, { noUserscripts: true });
    assert.deepEqual(onPurpose.info.options, { noUserscripts: true });
    assert.deepEqual(userScriptDifferences(onPurpose, sources), []);

    const fromFullAssembly = await builtFrom((await realBootstrapFile()).file, { noUserscripts: true });
    assert.deepEqual(userScriptDifferences(fromFullAssembly, sources), []);
  });

  // A test that loops over the packaged user scripts checks nothing when
  // there are none. It must then be skipped with its reason, or failed.
  test('with no packaged user script, a user-script test is told to skip or to fail, never to run', async () => {
    const enabled = { ...(await readSources()), userscripts: [scriptEntry('enabled-in-the-registry')] };
    const noneEnabled = { ...enabled, userscripts: [] };
    const assembledOff = await assembledWith((bootstrap) => {
      bootstrap.userscripts = [];
    });

    const onPurpose = await builtFrom(assembledOff, { noUserscripts: true });
    assert.deepEqual(userScriptCoverage(onPurpose, enabled), { skip: 'built with --no-userscripts' });
    assert.deepEqual(userScriptCoverage(onPurpose, noneEnabled), { skip: 'built with --no-userscripts' });

    const unexplained = await builtFrom(assembledOff);
    assert.deepEqual(userScriptCoverage(unexplained, noneEnabled), { skip: 'no user script is enabled in userscripts/' });
    const verdict = userScriptCoverage(unexplained, enabled);
    assert.deepEqual(Object.keys(verdict), ['fail']);
    assert.match(verdict.fail, /^the extension packages no user script, but userscripts\/ enables enabled-in-the-registry and the build does not record --no-userscripts\./);
  });

  test('with a packaged user script, a user-script test is given the scripts to run', async (t) => {
    const current = await builtFrom((await realBootstrapFile()).file);
    if (current.diagnostics.userscripts.length === 0) {
      t.skip('the assembled bootstrap file holds no user script');
      return;
    }
    const verdict = userScriptCoverage(current, await readSources());
    assert.deepEqual(Object.keys(verdict), ['run']);
    assert.deepEqual(verdict.run, current.diagnostics.userscripts);
  });
});
