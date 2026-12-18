// Access to the built extensions a person actually loads:
// browser-adapters/dist/chrome and browser-adapters/dist/safari.
//
// Tests that check those directories never write into them. They first
// compare the directory, byte for byte, with a fresh build of the same target
// from the assembled inputs: core/dist/bootstrap.json, the core build beside
// it, and the sources in webext/. A missing, edited, or out-of-date directory
// is a failure with the command that fixes it, not something a test repairs.
//
// That comparison cannot see past the assembled inputs. Whether
// core/dist/bootstrap.json still matches rules/ and userscripts/ is checked
// separately, in allowlist.test.mjs, against those source files. Nothing here
// rebuilds core/, so a core/dist older than core/src or than a user script's
// source is not detected by this suite: scripts/verify.sh rebuilds the whole
// chain, and chrome/README.md gives the same chain to run by hand.

import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { build } from '../../build.mjs';
import { CORE_DIST, DIST_ROOT, REPO_ROOT, readJson, readTree, realBootstrapFile } from './inputs.mjs';

const BOOTSTRAP_STATEMENT = /^globalThis\.__A11Y_FIXER_BOOTSTRAP__ = (\{[\s\S]*\});\n$/;
const DIAGNOSTICS_STATEMENT = /^globalThis\.__A11Y_FIXER_DIAGNOSTICS__ = (\{[\s\S]*\});\n$/;

// Reads the data back out of an emitted bootstrap.generated.js.
export function parseBootstrapScript(text) {
  const statement = BOOTSTRAP_STATEMENT.exec(text);
  if (statement === null) throw new Error('bootstrap.generated.js is not one assignment of a JSON object');
  return JSON.parse(statement[1]);
}

// Reads the data back out of an emitted diagnostics-data.generated.js.
export function parseDiagnosticsScript(text) {
  const statement = DIAGNOSTICS_STATEMENT.exec(text);
  if (statement === null) throw new Error('diagnostics-data.generated.js is not one assignment of a JSON object');
  return JSON.parse(statement[1]);
}

const sameJson = (left, right) => isDeepStrictEqual(left, right);

const REMEDY = 'Reassemble and rebuild: node scripts/assemble.mjs, then node browser-adapters/build.mjs --target <target>.';

// The two functions below compare what a built extension packages with what
// the source files declare (readSources in inputs.mjs). Each returns one line
// per difference; an empty list means no difference.
//
// This is the check a fresh build cannot make: the build's only source of
// rule data is the assembled bootstrap file, so an extension built from a
// bootstrap file that is older than rules/ or userscripts/ is internally
// consistent and still out of date.

// The rule data an extension runs against rules/*.rules.json.
export function ruleDifferences(ext, sources) {
  const differences = [];
  const remedy = REMEDY;

  const packagedRules = ext.bootstrap.bundle.rules;
  const sourceRules = sources.bundle.rules;
  const idOf = (rule) => (typeof rule?.id === 'string' ? rule.id : '(no id)');
  const packagedIds = packagedRules.map(idOf);
  const sourceIds = sourceRules.map(idOf);
  for (const id of sourceIds.filter((entry) => !packagedIds.includes(entry))) {
    differences.push(`rule "${id}" is in rules/ but not in the extension. ${remedy}`);
  }
  for (const id of packagedIds.filter((entry) => !sourceIds.includes(entry))) {
    differences.push(`rule "${id}" is in the extension but no longer in rules/. ${remedy}`);
  }
  for (const rule of sourceRules) {
    const packaged = packagedRules.find((entry) => idOf(entry) === idOf(rule));
    if (packaged !== undefined && !sameJson(packaged, rule)) {
      differences.push(`rule "${idOf(rule)}" differs between rules/ and the extension. ${remedy}`);
    }
  }
  if (differences.length === 0 && !sameJson(ext.bootstrap.bundle, sources.bundle)) {
    differences.push(`the rules are packaged in a different order than rules/ gives them. ${remedy}`);
  }
  return differences;
}

// The user scripts an extension packages against the ones userscripts/
// enables: the same IDs, each with the same scope and runAt. A directory
// that records it was built with --no-userscripts left them out on purpose
// and has nothing to compare; an empty list with no such record is a
// difference.
export function userScriptDifferences(ext, sources) {
  const differences = [];
  const remedy = REMEDY;
  const packagedScripts = ext.diagnostics.userscripts.map(({ id, scope, runAt }) => ({ id, scope, runAt }));
  if (ext.noUserscripts) {
    if (packagedScripts.length > 0) {
      differences.push('the extension records --no-userscripts and still packages a user script');
    }
    return differences;
  }
  const scriptRemedy =
    `${remedy} To leave user scripts out on purpose, build with --no-userscripts, which the build records.`;
  for (const script of sources.userscripts) {
    const packaged = packagedScripts.find((entry) => entry.id === script.id);
    if (packaged === undefined) {
      differences.push(`user script "${script.id}" is enabled in userscripts/ but not in the extension. ${scriptRemedy}`);
    } else if (!sameJson(packaged, script)) {
      differences.push(
        `user script "${script.id}" has scope or runAt ${JSON.stringify(packaged)} in the extension ` +
          `and ${JSON.stringify(script)} in userscripts/. ${remedy}`,
      );
    }
  }
  for (const script of packagedScripts) {
    if (!sources.userscripts.some((entry) => entry.id === script.id)) {
      differences.push(`user script "${script.id}" is in the extension but not enabled in userscripts/. ${remedy}`);
    }
  }
  return differences;
}

// What a test of packaged user scripts may do with a built extension. Exactly
// one key is set:
//   run   the packaged scripts: there is something to exercise
//   skip  why there is nothing to exercise, when that is legitimate: the
//         directory records --no-userscripts, or userscripts/ enables none
//   fail  why there is nothing to exercise when nothing accounts for it:
//         userscripts/ enables a script, the build was not told to leave it
//         out, and the extension packages none
// A test that loops over zero scripts would pass having checked nothing, so
// the caller skips or fails on this answer and never passes on it.
export function userScriptCoverage(ext, sources) {
  const packaged = ext.diagnostics.userscripts;
  if (packaged.length > 0) return { run: packaged };
  if (ext.noUserscripts) return { skip: 'built with --no-userscripts' };
  if (sources.userscripts.length === 0) return { skip: 'no user script is enabled in userscripts/' };
  return {
    fail:
      `the extension packages no user script, but userscripts/ enables ${sources.userscripts.map((script) => script.id).join(', ')} ` +
      'and the build does not record --no-userscripts. The bootstrap file was assembled with user scripts off, or before ' +
      `they were enabled. ${REMEDY} To leave user scripts out on purpose, build with --no-userscripts.`,
  };
}

// Loads dist/<target> after comparing it with a fresh build of the assembled
// inputs. `scratchDir` is a directory the calling test file owns; the
// comparison build goes there. `distRoot` exists so the guard itself can be
// tested on a copy.
//
// Besides the files it read, the result carries:
//   noUserscripts  true when the directory records that it was built with
//                  --no-userscripts
//   assembled      the bootstrap file the comparison build was made from
export async function loadDist(target, scratchDir, { distRoot = DIST_ROOT } = {}) {
  const dir = path.join(distRoot, target);
  const rebuild = `node browser-adapters/build.mjs --target ${target}`;
  if (!existsSync(path.join(dir, 'build-info.json'))) {
    throw new Error(`browser-adapters/dist/${target} has not been built. Run: ${rebuild}`);
  }
  if (!existsSync(path.join(CORE_DIST, 'fixer.iife.js'))) {
    throw new Error('core/dist/fixer.iife.js is missing. Build core/ first: pnpm --dir core run build');
  }
  const info = await readJson(path.join(dir, 'build-info.json'));
  const real = await realBootstrapFile();

  // A build made with --no-userscripts is a legitimate dist, and it says so
  // in build-info.json. It is compared with a fresh build made the same way.
  // The flag is read, never guessed from an empty list: a directory built
  // before a user script was enabled has an empty list too, and is stale.
  const noUserscripts = info.options?.noUserscripts === true;
  const fresh = path.join(scratchDir, `fresh-${target}`);
  await build({ target, bootstrap: real.file, out: fresh, noUserscripts });

  const built = await readTree(dir);
  const expected = await readTree(fresh);
  const names = [...new Set([...built.keys(), ...expected.keys()])].sort();
  const differing = names.filter(
    (name) => !built.has(name) || !expected.has(name) || !built.get(name).equals(expected.get(name)),
  );
  if (differing.length > 0) {
    throw new Error(
      `browser-adapters/dist/${target} is stale or was edited: ${differing.join(', ')} ` +
        `differ from a fresh build of the assembled inputs (${path.relative(REPO_ROOT, real.file)}, core/dist, ` +
        `browser-adapters/webext). Run: ${rebuild}` +
        (noUserscripts ? ' --no-userscripts' : '') +
        (real.synthesized ? ` --bootstrap ${path.relative(process.cwd(), real.file)}` : ''),
    );
  }

  return {
    target,
    dir,
    info,
    manifest: await readJson(path.join(dir, 'manifest.json')),
    bootstrap: parseBootstrapScript(await readFile(path.join(dir, 'bootstrap.generated.js'), 'utf8')),
    diagnostics: parseDiagnosticsScript(await readFile(path.join(dir, 'diagnostics-data.generated.js'), 'utf8')),
    files: [...built.keys()],
    bootstrapSynthesized: real.synthesized,
    noUserscripts,
    assembled: await readJson(real.file),
  };
}
