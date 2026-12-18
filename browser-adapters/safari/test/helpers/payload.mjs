// Small stand-in inputs for the Safari static check, authored here so the
// check can be exercised on allowlists and manifests that must never appear
// in the repository's real rule data.
//
// Nothing in this file imports check.mjs: the expected hashes are computed
// from text written out by hand, so the check is never asked to agree with
// itself.

import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const LOOPBACK = 'http://127.0.0.1:41731';
export const LOOPBACK_PATTERN = 'http://127.0.0.1/*';
export const SITE = 'https://sportsbook.example';
export const SITE_PATTERN = 'https://sportsbook.example/*';
export const SCRIPT_FILE = 'userscripts/promo-focus.iife.js';

export function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

// The stand-in rule bundle, and its canonical JSON written by hand: keys
// sorted at every level, no whitespace.
export const BUNDLE = Object.freeze({
  version: 1,
  rules: [
    {
      selector: '#synthetic',
      id: 'synthetic-rule',
      scope: { scheme: 'http', port: 41731, host: '127.0.0.1', path: '/synthetic.html', frame: 'top' },
      expectedMatches: 1,
    },
  ],
});
export const BUNDLE_CANONICAL =
  '{"rules":[{"expectedMatches":1,"id":"synthetic-rule",' +
  '"scope":{"frame":"top","host":"127.0.0.1","path":"/synthetic.html","port":41731,"scheme":"http"},' +
  '"selector":"#synthetic"}],"version":1}';

const FIXER_BYTES = Buffer.from('(() => { /* stand-in core bundle */ })();\n', 'utf8');
const SCRIPT_BYTES = Buffer.from('(() => { /* stand-in user script */ })();\n', 'utf8');

export function renderPackagedBootstrap(value) {
  return Buffer.from(`globalThis.__A11Y_FIXER_BOOTSTRAP__ = ${JSON.stringify(value, null, 2)};\n`, 'utf8');
}

// A complete, correct set of inputs: the allowlist, the bootstrap file, the
// manifest, and the payload's files. Each call returns fresh objects, so a
// test may change anything.
//
//   origins   the allowlist; default is the loopback fixture origin alone
//   patterns  the match patterns those origins derive
export function validInputs(options = {}) {
  const origins = options.origins ?? [LOOPBACK];
  const patterns = options.patterns ?? [LOOPBACK_PATTERN];
  const bundle = structuredClone(BUNDLE);
  const bootstrap = {
    version: 1,
    bundle,
    allowlist: { version: 1, origins: [...origins] },
    build: { coreHash: sha256(FIXER_BYTES), rulesHash: sha256(BUNDLE_CANONICAL) },
    userscripts: [
      {
        id: 'promo-focus',
        hash: sha256(SCRIPT_BYTES),
        runAt: 'document_idle',
        scope: { origin: origins[0], pathname: '/promo-overlay.html', frame: 'top' },
      },
    ],
  };
  const manifest = {
    manifest_version: 3,
    name: 'Synthetic fixer (development)',
    version: '0.0.1',
    description: 'Stand-in manifest for the Safari static check.',
    permissions: ['storage'],
    host_permissions: [...patterns],
    background: { service_worker: 'service-worker.js' },
    action: { default_title: 'Synthetic diagnostics', default_popup: 'diagnostics.html' },
    content_security_policy: { extension_pages: "default-src 'none'; script-src 'self'; style-src 'self'" },
    content_scripts: [
      { matches: [...patterns], js: ['bootstrap.generated.js', 'fixer.iife.js'], run_at: 'document_start', all_frames: true },
      { matches: [patterns[0]], js: [SCRIPT_FILE], run_at: 'document_idle', all_frames: false },
    ],
    browser_specific_settings: { safari: { strict_min_version: '16.4' } },
  };
  const packaged = {
    adapter: 'webextension',
    bundle: structuredClone(bundle),
    allowlist: structuredClone(bootstrap.allowlist),
    build: structuredClone(bootstrap.build),
  };
  const files = new Map([
    ['bootstrap.generated.js', renderPackagedBootstrap(packaged)],
    ['fixer.iife.js', Buffer.from(FIXER_BYTES)],
    [SCRIPT_FILE, Buffer.from(SCRIPT_BYTES)],
    ['service-worker.js', Buffer.from('/* stand-in worker */\n', 'utf8')],
    ['diagnostics.html', Buffer.from('<!doctype html><title>Stand-in</title>\n', 'utf8')],
  ]);
  // The rule packs the bootstrap file was assembled from: one file here.
  const rulePacks = { 'synthetic.rules.json': { version: 1, rules: structuredClone(bundle.rules) } };
  return { allowlist: { version: 1, origins: [...origins] }, bootstrap, manifest, packaged, files, rulePacks };
}

// The rule packs as the check takes them: [{ name, data }].
export function packsOf(inputs) {
  return Object.entries(inputs.rulePacks).map(([name, data]) => ({ name, data }));
}

const scriptId = (entry) => entry.path.slice('userscripts/'.length, -'.iife.js'.length);

// The canonical JSON of a build-info file list, written out by hand: the
// entries in order, each with its keys in the order bytes, path, sha256.
function listingCanonical(listing) {
  const entries = listing.map((entry) => `{"bytes":${entry.bytes},"path":${JSON.stringify(entry.path)},"sha256":"${entry.sha256}"}`);
  return `[${entries.join(',')}]`;
}

// What the build records about a payload in build-info.json: every file but
// the record itself in path order, the one hash that stands for them all,
// the bootstrap hashes the payload was built from, the packaged user
// scripts, and whether the folder was asked for with --no-userscripts.
export function buildInfoFor(files, bootstrap, options = {}) {
  const listing = [...files.keys()]
    .filter((file) => file !== 'build-info.json')
    .sort()
    .map((file) => ({ path: file, sha256: sha256(files.get(file)), bytes: files.get(file).length }));
  const scripts = listing.filter((entry) => /^userscripts\/[^/]+\.iife\.js$/.test(entry.path));
  return {
    version: 1,
    generator: 'a11y-harness/browser-adapters/build.mjs',
    target: 'safari',
    adapter: 'webextension',
    adapterHash: sha256(listingCanonical(listing)),
    bootstrap: {
      coreHash: bootstrap?.build?.coreHash,
      rulesHash: bootstrap?.build?.rulesHash,
      userscripts: scripts.map((entry) => ({ id: scriptId(entry), hash: entry.sha256 })),
    },
    // The stand-in scripts carry no digest of their own, so the build would
    // record no event hash for them.
    userscripts: scripts.map((entry) => ({ id: scriptId(entry), hash: entry.sha256, eventHash: null })),
    options: { noUserscripts: options.noUserscripts === true },
    files: listing,
  };
}

export function renderJsonFile(value) {
  return Buffer.from(`${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

// The payload as the build leaves it on disk: the files, the manifest in the
// form the build writes it, and the build's own record of them all. Anything
// a test changed in the inputs beforehand is recorded as built that way;
// anything it changes in the returned map afterwards is a change the record
// does not know about.
export function sealPayload(inputs) {
  const files = new Map(inputs.files);
  if (inputs.manifest !== undefined) files.set('manifest.json', renderJsonFile(inputs.manifest));
  files.delete('build-info.json');
  files.set('build-info.json', renderJsonFile(buildInfoFor(files, inputs.bootstrap, { noUserscripts: inputs.noUserscripts })));
  return files;
}

// Changes the build's record inside a sealed payload.
export function rewriteBuildInfo(files, change) {
  const info = JSON.parse(files.get('build-info.json').toString('utf8'));
  change(info);
  files.set('build-info.json', renderJsonFile(info));
  return files;
}

export function twoHostInputs() {
  return validInputs({ origins: [LOOPBACK, SITE], patterns: [LOOPBACK_PATTERN, SITE_PATTERN] });
}

// The same inputs without the user script: what a --no-userscripts build of
// a bootstrap file that still lists the script looks like.
export function withoutUserscript(inputs) {
  inputs.manifest.content_scripts = inputs.manifest.content_scripts.filter((entry) => !entry.js.includes(SCRIPT_FILE));
  inputs.files.delete(SCRIPT_FILE);
  // The build records that it was asked to leave them out.
  inputs.noUserscripts = true;
  return inputs;
}

let scratchRoot;

// A fresh directory under the system temporary directory. Nothing is ever
// written into the repository.
export async function scratch(name) {
  scratchRoot ??= await mkdtemp(path.join(os.tmpdir(), 'a11y-safari-check-'));
  return mkdtemp(path.join(scratchRoot, `${name}-`));
}

// Removes every directory scratch() made in this process.
export async function cleanScratch() {
  if (scratchRoot !== undefined) await rm(scratchRoot, { recursive: true, force: true });
  scratchRoot = undefined;
}

async function writeRulePacks(dir, rulePacks) {
  const rules = path.join(dir, 'rules');
  await mkdir(rules, { recursive: true });
  for (const [name, pack] of Object.entries(rulePacks)) {
    await writeFile(path.join(rules, name), `${JSON.stringify(pack, null, 2)}\n`);
  }
  return rules;
}

// Writes inputs to disk the way the check's command line reads them:
// <dir>/dist (the sealed payload), <dir>/bootstrap.json,
// <dir>/allowlist.json, and <dir>/rules (the rule packs).
export async function writeInputs(dir, inputs) {
  const dist = path.join(dir, 'dist');
  await mkdir(dist, { recursive: true });
  for (const [relative, bytes] of sealPayload(inputs)) {
    const file = path.join(dist, relative);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, bytes);
  }
  const bootstrap = path.join(dir, 'bootstrap.json');
  const allowlist = path.join(dir, 'allowlist.json');
  await writeFile(bootstrap, `${JSON.stringify(inputs.bootstrap, null, 2)}\n`);
  await writeFile(allowlist, `${JSON.stringify(inputs.allowlist)}\n`);
  const rules = await writeRulePacks(dir, inputs.rulePacks);
  return { dist, bootstrap, allowlist, rules };
}

// A stand-in core build, the bootstrap file that pins it in the shared
// bootstrap format, and the rule packs behind it, for running the real
// extension build into a scratch directory.
export async function writeCoreDist(dir, options = {}) {
  const inputs = validInputs(options);
  const coreDist = path.join(dir, 'core-dist');
  await mkdir(path.join(coreDist, 'userscripts'), { recursive: true });
  await writeFile(path.join(coreDist, 'fixer.iife.js'), FIXER_BYTES);
  await writeFile(path.join(coreDist, 'userscripts', 'promo-focus.iife.js'), SCRIPT_BYTES);
  const bootstrap = path.join(dir, 'bootstrap.json');
  const allowlist = path.join(dir, 'allowlist.json');
  await writeFile(bootstrap, `${JSON.stringify(inputs.bootstrap, null, 2)}\n`);
  await writeFile(allowlist, `${JSON.stringify(inputs.allowlist)}\n`);
  const rules = await writeRulePacks(dir, inputs.rulePacks);
  return { coreDist, bootstrap, allowlist, rules, inputs };
}
