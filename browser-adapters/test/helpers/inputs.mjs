// Shared inputs for the test suite.
//
// Two kinds of input are used. Synthetic inputs are small stand-ins written
// under test/tmp so the build logic can be exercised on allowlists that must
// never appear in the repository's real rule data. Real inputs are the
// repository's own core build, rules, and fixtures.

import { createHash } from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The core decides which user scripts a directory enables.
import { collectUserScripts } from '../../../core/src/schema.ts';
import { canonicalJson } from '../../build.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export const ADAPTERS_DIR = path.resolve(HERE, '..', '..');
export const REPO_ROOT = path.resolve(ADAPTERS_DIR, '..');
export const TMP_ROOT = path.join(ADAPTERS_DIR, 'test', 'tmp');
export const BUILD_SCRIPT = path.join(ADAPTERS_DIR, 'build.mjs');
export const DIST_ROOT = path.join(ADAPTERS_DIR, 'dist');
export const CORE_DIST = path.join(REPO_ROOT, 'core', 'dist');
export const FIXTURE_PAGES = path.join(REPO_ROOT, 'fixtures', 'pages');
export const RULES_DIR = path.join(REPO_ROOT, 'rules');
export const USERSCRIPTS_DIR = path.join(REPO_ROOT, 'userscripts');
export const TARGET_NAMES = ['chrome', 'safari'];

export const LOOPBACK_ORIGIN = 'http://127.0.0.1:41731';

export function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

const scratchDirs = new Set();

// A fresh, empty scratch directory under test/tmp that no other process
// shares. The name is unique per call, so two runs of the suite in one
// checkout (a verifier and a person, or two workers) never delete or write
// each other's files.
//
// Every directory made here is removed when the process ends. That is an exit
// handler and not an `after` hook, because a hook registered from inside a
// `before` hook or a test fires when that hook or test ends, not when the
// file does.
export async function scratch(name) {
  await mkdir(TMP_ROOT, { recursive: true });
  const dir = await mkdtemp(path.join(TMP_ROOT, `${name}-`));
  if (scratchDirs.size === 0) {
    process.once('exit', () => {
      for (const made of scratchDirs) rmSync(made, { recursive: true, force: true });
    });
  }
  scratchDirs.add(dir);
  return dir;
}

export async function readJson(file) {
  return JSON.parse(await readFile(file, 'utf8'));
}

// Every file under a directory, as sorted relative POSIX paths.
export async function listFiles(dir) {
  const found = [];
  async function walk(current, prefix) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isDirectory()) await walk(path.join(current, entry.name), relative);
      else found.push(relative);
    }
  }
  await walk(dir, '');
  return found.sort();
}

export async function readTree(dir) {
  const tree = new Map();
  for (const file of await listFiles(dir)) tree.set(file, await readFile(path.join(dir, file)));
  return tree;
}

const STAND_IN_RULE = {
  id: 'synthetic-rule',
  scope: { scheme: 'http', host: '127.0.0.1', port: 41731, path: '/synthetic.html', frame: 'top' },
  selector: '#synthetic',
  expectedMatches: 1,
  patch: { role: 'button', 'aria-label': 'Synthetic', tabindex: '0', keyboardActivation: true },
};

// A stand-in rule with the given ID, for tests that need the build to declare
// particular rule IDs.
export function standInRule(id) {
  return { ...structuredClone(STAND_IN_RULE), id };
}

const HASH_PLACEHOLDER = '0'.repeat(64);

// Stamps a stand-in user script the way the core build stamps a real one: the
// text is hashed while 64 zeros stand where the digest goes, and the digest
// is then written over them. The script reports that digest in its events.
export function stampUserScript(id) {
  const unstamped = `(() => { /* stand-in user script ${id}, reporting hash ${HASH_PLACEHOLDER} */ })();\n`;
  const eventHash = sha256(Buffer.from(unstamped, 'utf8'));
  return { eventHash, bytes: Buffer.from(unstamped.replace(HASH_PLACEHOLDER, eventHash), 'utf8') };
}

// Writes a stand-in core build and a bootstrap file that pins it, in the
// shared bootstrap format. `scripts` are user scripts to package:
// [{ id, origin, pathname?, runAt?, frame? }]. The stand-in core build has a
// build.json, as the real one does, recording the hash each user script
// reports in its events; those hashes are returned as `eventHashes`, by ID.
//
// Two options make a core build that is not what the real one writes:
//   stamped: false      the user scripts carry no digest of their own
//   buildRecord: false  there is no build.json
//
// One option makes the bootstrap file what scripts/assemble.mjs writes today:
//   pinEventHash: true  each user-script entry also carries `eventHash`, the
//                       digest the script reports in its events (for a
//                       script that carries none, the SHA-256 of its file)
export async function writeSyntheticInputs(dir, options = {}) {
  const origins = options.origins ?? [LOOPBACK_ORIGIN];
  const scripts = options.scripts ?? [];
  const coreDist = path.join(dir, 'core-dist');
  await mkdir(path.join(coreDist, 'userscripts'), { recursive: true });

  const fixer = Buffer.from('(() => { /* stand-in core bundle */ })();\n', 'utf8');
  await writeFile(path.join(coreDist, 'fixer.iife.js'), fixer);

  const userscripts = [];
  const recorded = [];
  const eventHashes = {};
  for (const script of scripts) {
    const { eventHash, bytes } =
      options.stamped === false
        ? { eventHash: null, bytes: Buffer.from(`(() => { /* stand-in user script ${script.id}, with no hash */ })();\n`, 'utf8') }
        : stampUserScript(script.id);
    if (!script.id.includes('/') && !script.id.includes('\\')) {
      await writeFile(path.join(coreDist, 'userscripts', `${script.id}.iife.js`), bytes);
    }
    const entry = {
      id: script.id,
      hash: sha256(bytes),
      ...(options.pinEventHash === true ? { eventHash: eventHash ?? sha256(bytes) } : {}),
      runAt: script.runAt ?? 'document_idle',
      scope: {
        origin: script.origin ?? origins[0],
        pathname: script.pathname ?? '/synthetic.html',
        frame: script.frame ?? 'top',
      },
    };
    userscripts.push(entry);
    recorded.push({ id: entry.id, hash: eventHash, scope: entry.scope, runAt: entry.runAt });
    eventHashes[script.id] = eventHash;
  }

  const bundle = { version: 1, rules: options.rules ?? [STAND_IN_RULE] };
  const bootstrap = {
    version: 1,
    bundle,
    allowlist: { version: 1, origins },
    build: { coreHash: sha256(fixer), rulesHash: sha256(canonicalJson(bundle)) },
    userscripts,
  };
  const bootstrapFile = path.join(dir, 'bootstrap.json');
  await writeFile(bootstrapFile, `${JSON.stringify(bootstrap, null, 2)}\n`);
  const buildRecordFile = path.join(coreDist, 'build.json');
  if (options.buildRecord !== false && options.stamped !== false) {
    await writeFile(
      buildRecordFile,
      `${JSON.stringify({ ...bootstrap.build, userscripts: recorded, esbuild: 'stand-in' }, null, 2)}\n`,
    );
  }
  return { dir, coreDist, bootstrapFile, buildRecordFile, bootstrap, eventHashes };
}

// What the repository's own source files declare, read straight from rules/
// and userscripts/ and from nothing that was built:
//   bundle       every rule from every rules/*.rules.json, files in name
//                order and rules in file order, as the shared format has it
//   allowlist    rules/allowlist.json
//   userscripts  the enabled user scripts as { id, scope, runAt }, resolved
//                by the core's own collectUserScripts, so a site script named
//                by its file counts exactly as the core build counts it
export async function readSources() {
  const ruleFiles = (await readdir(RULES_DIR)).filter((name) => name.endsWith('.rules.json')).sort();
  const rules = [];
  for (const name of ruleFiles) rules.push(...(await readJson(path.join(RULES_DIR, name))).rules);
  const bundle = { version: 1, rules };
  const allowlist = await readJson(path.join(RULES_DIR, 'allowlist.json'));

  const files = existsSync(USERSCRIPTS_DIR)
    ? (await readdir(USERSCRIPTS_DIR, { withFileTypes: true }))
        .filter((entry) => entry.isFile())
        .map((entry) => entry.name)
        .sort()
    : [];
  const registry = files.includes('userscripts.json') ? await readJson(path.join(USERSCRIPTS_DIR, 'userscripts.json')) : null;
  const collected = collectUserScripts({ registry, files, allowlist: allowlist.origins });
  if (!collected.ok) throw new Error(`userscripts/ does not load: ${collected.errors.join('; ')}`);
  const userscripts = collected.scripts
    .filter((script) => script.enabled)
    .map((script) => ({ id: script.id, scope: script.scope, runAt: script.runAt }));
  return { bundle, allowlist, userscripts, ruleFiles };
}

// The bootstrap file for the repository's real rule data. scripts/assemble.mjs
// writes core/dist/bootstrap.json; when it is there it is used untouched.
// When it is not, an equivalent file is written under test/tmp from the same
// sources, following the shared format: every rule from every
// rules/*.rules.json (files in name order, rules in file order), the origins
// of rules/allowlist.json, the hash of the core bundle, the hash of the
// canonical bundle JSON, and the enabled user scripts with the hashes of their
// built files.
export async function realBootstrapFile() {
  const assembled = path.join(CORE_DIST, 'bootstrap.json');
  if (existsSync(assembled)) return { file: assembled, synthesized: false };

  const sources = await readSources();
  const { bundle, allowlist } = sources;
  const userscripts = [];
  for (const script of sources.userscripts) {
    const bytes = await readFile(path.join(CORE_DIST, 'userscripts', `${script.id}.iife.js`));
    userscripts.push({ id: script.id, hash: sha256(bytes), runAt: script.runAt, scope: script.scope });
  }

  const bootstrap = {
    version: 1,
    bundle,
    allowlist: { version: 1, origins: allowlist.origins },
    build: {
      coreHash: sha256(await readFile(path.join(CORE_DIST, 'fixer.iife.js'))),
      rulesHash: sha256(canonicalJson(bundle)),
    },
    userscripts,
  };
  // Test files run in parallel processes and may all arrive here. The content
  // is the same for each, and the rename makes every reader see a whole file.
  await mkdir(TMP_ROOT, { recursive: true });
  const file = path.join(TMP_ROOT, 'bootstrap.json');
  const partial = `${file}.${process.pid}.partial`;
  await writeFile(partial, `${JSON.stringify(bootstrap, null, 2)}\n`);
  await rename(partial, file);
  return { file, synthesized: true };
}
