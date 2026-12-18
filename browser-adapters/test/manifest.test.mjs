// The manifest is generated from the allowlist and nothing else. These tests
// drive the build with small synthetic inputs, so allowlists that must never
// be in the repository can still be tried.

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, test } from 'node:test';
import { promisify } from 'node:util';

import {
  BuildError,
  MANIFEST_KEYS,
  TARGETS,
  build,
  buildManifest,
  deriveMatchPatterns,
  loadManifestTemplate,
  originToMatchPattern,
} from '../build.mjs';
import {
  ADAPTERS_DIR,
  BUILD_SCRIPT,
  LOOPBACK_ORIGIN,
  TARGET_NAMES,
  listFiles,
  readJson,
  scratch,
  sha256,
  writeSyntheticInputs,
} from './helpers/inputs.mjs';

const run = promisify(execFile);
const root = await scratch('manifest');
let serial = 0;

// Builds one target from synthetic inputs into its own directory.
async function buildWith(target, options = {}, buildOptions = {}) {
  serial += 1;
  const inputs = await writeSyntheticInputs(path.join(root, `case-${serial}`), options);
  const out = path.join(inputs.dir, 'out', target);
  const result = await build({
    target,
    bootstrap: inputs.bootstrapFile,
    coreDist: inputs.coreDist,
    out,
    ...buildOptions,
  });
  return { ...result, inputs, out };
}

async function assertBuildFails(options, pattern) {
  serial += 1;
  const inputs = await writeSyntheticInputs(path.join(root, `case-${serial}`), options);
  for (const target of TARGET_NAMES) {
    const out = path.join(inputs.dir, 'out', target);
    await assert.rejects(
      build({ target, bootstrap: inputs.bootstrapFile, coreDist: inputs.coreDist, out }),
      (error) => {
        assert.ok(error instanceof BuildError, `expected a BuildError, got ${error}`);
        assert.match(error.message, pattern);
        return true;
      },
    );
    assert.equal(existsSync(out), false, 'a failed build writes nothing');
  }
}

const FORBIDDEN_MANIFEST_KEYS = [
  'optional_host_permissions',
  'optional_permissions',
  'externally_connectable',
  'web_accessible_resources',
  'icons',
  'declarative_net_request',
  'devtools_page',
  'sandbox',
  'update_url',
  'key',
  'chrome_url_overrides',
  'commands',
  'options_ui',
  'side_panel',
  'oauth2',
];

describe('host permissions and matches come from the allowlist', () => {
  for (const target of TARGET_NAMES) {
    test(`${target}: one loopback origin gives exactly one portless pattern`, async () => {
      const { manifest, out } = await buildWith(target);
      const onDisk = await readJson(path.join(out, 'manifest.json'));
      assert.deepEqual(onDisk, manifest);
      assert.deepEqual(onDisk.host_permissions, ['http://127.0.0.1/*']);
      assert.deepEqual(onDisk.content_scripts[0].matches, ['http://127.0.0.1/*']);
      assert.deepEqual(onDisk.host_permissions, deriveMatchPatterns([LOOPBACK_ORIGIN]));
    });

    test(`${target}: adding an https origin adds exactly one pattern`, async () => {
      const before = (await buildWith(target)).manifest;
      const after = (await buildWith(target, { origins: [LOOPBACK_ORIGIN, 'https://sportsbook.example'] })).manifest;
      for (const read of [(m) => m.host_permissions, (m) => m.content_scripts[0].matches]) {
        const added = read(after).filter((pattern) => !read(before).includes(pattern));
        const removed = read(before).filter((pattern) => !read(after).includes(pattern));
        assert.deepEqual(added, ['https://sportsbook.example/*']);
        assert.deepEqual(removed, []);
        assert.equal(read(after).length, read(before).length + 1);
      }
      assert.deepEqual(after.host_permissions, ['http://127.0.0.1/*', 'https://sportsbook.example/*']);
    });

    test(`${target}: permissions is exactly ["storage"]`, async () => {
      const { manifest } = await buildWith(target, { origins: [LOOPBACK_ORIGIN, 'https://sportsbook.example'] });
      assert.deepEqual(manifest.permissions, ['storage']);
    });

    test(`${target}: no forbidden key, no wildcard, no icon`, async () => {
      const { manifest, out } = await buildWith(target, {
        origins: [LOOPBACK_ORIGIN, 'https://sportsbook.example'],
        scripts: [{ id: 'one', origin: 'https://sportsbook.example' }],
      });
      for (const key of Object.keys(manifest)) assert.ok(MANIFEST_KEYS.includes(key), `unexpected manifest key ${key}`);
      for (const key of FORBIDDEN_MANIFEST_KEYS) assert.equal(Object.hasOwn(manifest, key), false, `${key} is present`);
      assert.equal(manifest.manifest_version, 3);
      assert.deepEqual(Object.keys(manifest.action).sort(), ['default_popup', 'default_title']);

      const patterns = [...manifest.host_permissions, ...manifest.content_scripts.flatMap((entry) => entry.matches)];
      for (const pattern of patterns) {
        assert.match(pattern, /^https?:\/\/[a-z0-9.-]+\/\*$/, `${pattern} is not scheme://exact-host/*`);
        assert.equal(pattern.split('/*')[0].includes('*'), false, `${pattern} has a wildcard scheme or host`);
        assert.equal(/:\d+\//.test(pattern), false, `${pattern} carries a port`);
      }
      const text = await readFile(path.join(out, 'manifest.json'), 'utf8');
      for (const banned of ['<all_urls>', '*://', '://*', 'file://', 'ftp://', '"world"', 'match_origin_as_fallback', 'match_about_blank', 'include_globs']) {
        assert.equal(text.includes(banned), false, `the manifest holds ${banned}`);
      }
      assert.equal(/icon/i.test(text), false, 'the manifest holds an icon key');
    });
  }

  test('pattern derivation table', () => {
    assert.equal(originToMatchPattern('http://127.0.0.1:41731'), 'http://127.0.0.1/*');
    assert.equal(originToMatchPattern('http://localhost:41731'), 'http://localhost/*');
    assert.equal(originToMatchPattern('https://sportsbook.example'), 'https://sportsbook.example/*');
    assert.equal(originToMatchPattern('https://sportsbook.example:8443'), 'https://sportsbook.example/*');
    assert.equal(originToMatchPattern('https://xn--bcher-kva.example'), 'https://xn--bcher-kva.example/*');
    // Two loopback ports are one pattern; the core tells the ports apart.
    assert.deepEqual(deriveMatchPatterns(['http://127.0.0.1:41731', 'http://127.0.0.1:41732']), ['http://127.0.0.1/*']);
    // The manifest does not depend on the order of the allowlist.
    assert.deepEqual(
      deriveMatchPatterns(['https://b.example', 'http://127.0.0.1:41731', 'https://a.example']),
      deriveMatchPatterns(['http://127.0.0.1:41731', 'https://a.example', 'https://b.example']),
    );
  });
});

describe('an allowlist that is not a list of exact origins fails the build', () => {
  const cases = [
    ['a wildcard subdomain', 'https://*.example.com', /wildcard/],
    ['a wildcard host', 'https://*', /wildcard/],
    ['a wildcard scheme', '*://example.com', /wildcard/],
    ['a wildcard port', 'http://127.0.0.1:*', /wildcard/],
    ['all URLs', '<all_urls>', /not an exact origin/],
    ['a non-loopback http origin', 'http://example.com:8080', /not an exact origin/],
    ['a LAN http origin', 'http://192.168.1.20:41731', /not an exact origin/],
    ['a loopback lookalike', 'http://127.0.0.1.example.com:41731', /not an exact origin/],
    ['an http origin without a port', 'http://127.0.0.1', /not an exact origin/],
    ['an origin with a path', 'https://example.com/app', /not an exact origin/],
    ['an origin with a trailing slash', 'https://example.com/', /not an exact origin/],
    ['an origin with a query', 'https://example.com?next=1', /not an exact origin/],
    ['an origin with a fragment', 'https://example.com#top', /not an exact origin/],
    ['an origin with a user name', 'https://owner@example.com', /not an exact origin/],
    ['an origin with a user name and password', 'https://owner:secret@example.com', /not an exact origin/],
    ['a loopback origin with user-info', 'http://owner@127.0.0.1:41731', /not an exact origin/],
    ['an upper-case host', 'https://Example.com', /not an exact origin/],
    ['an https IP literal', 'https://203.0.113.7', /not an exact origin/],
    ['an IPv6 literal', 'http://[::1]:41731', /not an exact origin/],
    ['a default port written out', 'https://example.com:443', /not canonical/],
    ['a file URL', 'file:///etc/hosts', /not an exact origin/],
    ['a non-string', 41731, /not an exact origin/],
  ];
  for (const [name, origin, pattern] of cases) {
    test(name, async () => {
      await assertBuildFails({ origins: [LOOPBACK_ORIGIN, origin] }, pattern);
    });
  }

  test('an empty allowlist', async () => {
    await assertBuildFails({ origins: [] }, /non-empty/);
  });

  test('a repeated origin', async () => {
    await assertBuildFails({ origins: [LOOPBACK_ORIGIN, LOOPBACK_ORIGIN] }, /repeats/);
  });
});

describe('content scripts', () => {
  for (const target of TARGET_NAMES) {
    test(`${target}: the fixer entry is bootstrap then core, at document_start, in all frames, in the isolated world`, async () => {
      const { manifest, out } = await buildWith(target);
      assert.deepEqual(manifest.content_scripts, [
        {
          matches: ['http://127.0.0.1/*'],
          js: ['bootstrap.generated.js', 'fixer.iife.js'],
          run_at: 'document_start',
          all_frames: true,
        },
      ]);
      // No "world" key: ISOLATED is the default in both browsers.
      assert.equal(JSON.stringify(manifest).includes('world'), false);
      for (const file of manifest.content_scripts[0].js) assert.ok(existsSync(path.join(out, file)));
    });

    test(`${target}: one further entry per enabled user script, scoped to its own origin`, async () => {
      const { manifest, out, inputs } = await buildWith(target, {
        origins: [LOOPBACK_ORIGIN, 'https://sportsbook.example'],
        scripts: [
          { id: 'close-promo', origin: 'https://sportsbook.example', runAt: 'document_end' },
          { id: 'fixture-focus', origin: LOOPBACK_ORIGIN, runAt: 'document_idle' },
          { id: 'early', origin: LOOPBACK_ORIGIN, runAt: 'document_start' },
        ],
      });
      assert.equal(manifest.content_scripts.length, 4);
      assert.deepEqual(manifest.content_scripts.slice(1), [
        { matches: ['https://sportsbook.example/*'], js: ['userscripts/close-promo.iife.js'], run_at: 'document_end', all_frames: false },
        { matches: ['http://127.0.0.1/*'], js: ['userscripts/fixture-focus.iife.js'], run_at: 'document_idle', all_frames: false },
        { matches: ['http://127.0.0.1/*'], js: ['userscripts/early.iife.js'], run_at: 'document_start', all_frames: false },
      ]);
      for (const script of inputs.bootstrap.userscripts) {
        const emitted = await readFile(path.join(out, 'userscripts', `${script.id}.iife.js`));
        const source = await readFile(path.join(inputs.coreDist, 'userscripts', `${script.id}.iife.js`));
        assert.ok(emitted.equals(source), `${script.id} is copied byte for byte`);
      }
    });

    test(`${target}: --no-userscripts packages none`, async () => {
      const { manifest, out, buildInfo } = await buildWith(
        target,
        { scripts: [{ id: 'fixture-focus', origin: LOOPBACK_ORIGIN }] },
        { noUserscripts: true },
      );
      assert.equal(manifest.content_scripts.length, 1);
      assert.deepEqual(buildInfo.bootstrap.userscripts, []);
      assert.deepEqual(buildInfo.userscripts, []);
      // The build records that the scripts were left out on purpose, so an
      // empty list can be told apart from a bootstrap file that held none.
      assert.deepEqual(buildInfo.options, { noUserscripts: true });
      assert.equal((await listFiles(out)).some((file) => file.startsWith('userscripts/')), false);
      assert.match(await readFile(path.join(out, 'diagnostics-data.generated.js'), 'utf8'), /"userscripts": \[\]/);
    });

    test(`${target}: a bootstrap file with no user script is not recorded as --no-userscripts`, async () => {
      const { buildInfo } = await buildWith(target, {});
      assert.deepEqual(buildInfo.userscripts, []);
      assert.deepEqual(buildInfo.options, { noUserscripts: false });
    });
  }

  test('a user script whose origin is off the allowlist fails the build', async () => {
    await assertBuildFails({ scripts: [{ id: 'stray', origin: 'https://elsewhere.example' }] }, /not on the allowlist/);
  });

  test('a user script scoped to a child frame fails the build', async () => {
    await assertBuildFails(
      { scripts: [{ id: 'framed', origin: LOOPBACK_ORIGIN, frame: { origin: LOOPBACK_ORIGIN } }] },
      /scope\.frame must be "top"/,
    );
  });

  test('a user-script ID that is not one plain file name fails the build', async () => {
    for (const id of ['../escape', 'a/b', '.hidden', '..', '', 'white space', 'Upper', 'a\\b', `a${'b'.repeat(128)}`]) {
      await assertBuildFails({ scripts: [{ id, origin: LOOPBACK_ORIGIN }] }, /\.id must be one plain file-name segment/);
    }
  });

  test('a site-script ID, which is derived from a host name and has dots, builds', async () => {
    // The core names a site script "site-<file name>", for example
    // "site-127.0.0.1-3a41731-2fodds-cell.html".
    for (const id of ['site-127.0.0.1-3a41731-2fodds-cell.html', 'site-sportsbook.example.com', 'a.b_c-d']) {
      for (const target of TARGET_NAMES) {
        const built = await buildWith(target, { scripts: [{ id, origin: LOOPBACK_ORIGIN }] });
        const manifest = JSON.parse(await readFile(path.join(built.out, 'manifest.json'), 'utf8'));
        const file = `userscripts/${id}.iife.js`;
        assert.ok(manifest.content_scripts.some((entry) => entry.js.includes(file)), `${target} ${id}`);
        assert.ok(existsSync(path.join(built.out, file)), `${target} ${file}`);
      }
    }
  });

  test('an unknown run_at fails the build', async () => {
    await assertBuildFails({ scripts: [{ id: 'late', origin: LOOPBACK_ORIGIN, runAt: 'document_body' }] }, /runAt must be one of/);
  });
});

describe('the bootstrap content script', () => {
  test('is one statement that assigns the bootstrap object', async () => {
    const { out, inputs } = await buildWith('chrome', { origins: [LOOPBACK_ORIGIN, 'https://sportsbook.example'] });
    const text = await readFile(path.join(out, 'bootstrap.generated.js'), 'utf8');
    const statement = /^globalThis\.__A11Y_FIXER_BOOTSTRAP__ = (\{[\s\S]*\});\n$/.exec(text);
    assert.notEqual(statement, null, 'the file is exactly one assignment statement');
    // The right-hand side is plain JSON, so it holds data and no code.
    assert.deepEqual(JSON.parse(statement[1]), {
      adapter: 'webextension',
      bundle: inputs.bootstrap.bundle,
      allowlist: inputs.bootstrap.allowlist,
      build: inputs.bootstrap.build,
    });
  });

  test('line and paragraph separators in rule data are written as escapes', async () => {
    const rule = {
      id: 'separators',
      scope: { scheme: 'http', host: '127.0.0.1', port: 41731, path: '/synthetic.html', frame: 'top' },
      selector: '#synthetic',
      expectedMatches: 1,
      patch: { role: 'button', 'aria-label': 'Line\u2028and\u2029paragraph' },
    };
    const { out } = await buildWith('chrome', { rules: [rule] });
    const text = await readFile(path.join(out, 'bootstrap.generated.js'), 'utf8');
    assert.equal(/[\u2028\u2029]/.test(text), false);
    const statement = /^globalThis\.__A11Y_FIXER_BOOTSTRAP__ = (\{[\s\S]*\});\n$/.exec(text);
    assert.equal(JSON.parse(statement[1]).bundle.rules[0].patch['aria-label'], 'Line\u2028and\u2029paragraph');
  });

  test('a "__proto__" key in rule data fails the build', async () => {
    const rule = JSON.parse('{"id":"proto","patch":{"__proto__":{"role":"button"}}}');
    await assertBuildFails({ rules: [rule] }, /__proto__/);
  });
});

describe('the bootstrap file format is closed', () => {
  async function failsWithEdit(edit, pattern) {
    serial += 1;
    const inputs = await writeSyntheticInputs(path.join(root, `case-${serial}`));
    const bootstrap = structuredClone(inputs.bootstrap);
    edit(bootstrap);
    await writeFile(inputs.bootstrapFile, JSON.stringify(bootstrap));
    const out = path.join(inputs.dir, 'out');
    await assert.rejects(
      build({ target: 'chrome', bootstrap: inputs.bootstrapFile, coreDist: inputs.coreDist, out }),
      (error) => error instanceof BuildError && pattern.test(error.message),
    );
    assert.equal(existsSync(out), false);
  }

  test('an unknown top-level key', () => failsWithEdit((b) => { b.remote = 'https://cdn.example/rules.json'; }, /unknown key "remote"/));
  test('an unknown allowlist key', () => failsWithEdit((b) => { b.allowlist.patterns = ['<all_urls>']; }, /unknown key "patterns"/));
  test('a missing build block', () => failsWithEdit((b) => { delete b.build; }, /missing "build"/));
  test('a wrong version', () => failsWithEdit((b) => { b.version = 2; }, /bootstrap\.version must be 1/));
  test('a malformed hash', () => failsWithEdit((b) => { b.build.coreHash = 'abc'; }, /coreHash must be 64 lowercase hex/));
  test('rules that are not an array', () => failsWithEdit((b) => { b.bundle.rules = {}; }, /rules must be an array/));
});

describe('the template and the target table', () => {
  test('the hand-written template carries no host, no content script, and no icon', async () => {
    const template = await loadManifestTemplate();
    assert.deepEqual(template.host_permissions, []);
    assert.deepEqual(template.content_scripts, []);
    assert.deepEqual(template.background, {});
    assert.deepEqual(template.permissions, ['storage']);
    assert.equal(template.manifest_version, 3);
    assert.equal(/icon/i.test(JSON.stringify(template)), false);
  });

  test('a template that names a host is refused', async () => {
    const template = await loadManifestTemplate();
    const { bootstrap } = await writeSyntheticInputs(path.join(root, 'template-host'));
    for (const edit of [
      (t) => { t.host_permissions = ['<all_urls>']; },
      (t) => { t.content_scripts = [{ matches: ['<all_urls>'], js: ['x.js'] }]; },
      (t) => { t.optional_host_permissions = ['https://*/*']; },
      (t) => { t.externally_connectable = { matches: ['https://example.com/*'] }; },
      (t) => { t.permissions = ['storage', 'tabs']; },
      (t) => { t.content_security_policy.extension_pages = "script-src 'self' https://cdn.example; object-src 'self'"; },
      (t) => { t.content_security_policy.extension_pages = "default-src 'none'; script-src 'self' 'unsafe-eval'"; },
    ]) {
      const edited = structuredClone(template);
      edit(edited);
      assert.throws(() => buildManifest({ target: 'chrome', bootstrap, userscripts: [], template: edited }), BuildError);
    }
  });

  test('targets differ only by the keys in the target table', async () => {
    assert.deepEqual(Object.keys(TARGETS).sort(), ['chrome', 'safari']);
    const options = { origins: [LOOPBACK_ORIGIN, 'https://sportsbook.example'], scripts: [{ id: 'one', origin: LOOPBACK_ORIGIN }] };
    const chrome = (await buildWith('chrome', options)).manifest;
    const safari = (await buildWith('safari', options)).manifest;

    assert.deepEqual(chrome.background, { service_worker: 'service-worker.js' });
    assert.deepEqual(safari.background, { service_worker: 'service-worker.js' });
    // Chrome warns on browser_specific_settings, so only Safari carries it.
    assert.equal(Object.hasOwn(chrome, 'browser_specific_settings'), false);
    assert.deepEqual(safari.browser_specific_settings, { safari: { strict_min_version: '16.4' } });

    const shared = structuredClone(safari);
    delete shared.browser_specific_settings;
    assert.deepEqual(shared, chrome);
  });

  test('every file the manifest names is emitted', async () => {
    for (const target of TARGET_NAMES) {
      const { manifest, out } = await buildWith(target, { scripts: [{ id: 'one', origin: LOOPBACK_ORIGIN }] });
      const named = [
        manifest.background.service_worker,
        manifest.action.default_popup,
        ...manifest.content_scripts.flatMap((entry) => entry.js),
      ];
      for (const file of named) assert.ok(existsSync(path.join(out, file)), `${file} is missing from ${target}`);
    }
  });
});

describe('build-info.json', () => {
  test('lists every emitted file with its SHA-256, the target, and the bootstrap hashes', async () => {
    for (const target of TARGET_NAMES) {
      const { out, inputs } = await buildWith(target, { scripts: [{ id: 'one', origin: LOOPBACK_ORIGIN }] });
      const info = await readJson(path.join(out, 'build-info.json'));
      assert.equal(info.target, target);
      assert.equal(info.adapter, 'webextension');
      assert.deepEqual(info.bootstrap, {
        coreHash: inputs.bootstrap.build.coreHash,
        rulesHash: inputs.bootstrap.build.rulesHash,
        userscripts: [{ id: 'one', hash: inputs.bootstrap.userscripts[0].hash }],
      });
      // The active user scripts, each with the hash of its file and the hash
      // its events carry. The two differ: a file cannot hold its own SHA-256.
      assert.deepEqual(info.userscripts, [
        { id: 'one', hash: inputs.bootstrap.userscripts[0].hash, eventHash: inputs.eventHashes.one },
      ]);
      assert.notEqual(info.userscripts[0].hash, info.userscripts[0].eventHash);
      assert.deepEqual(info.options, { noUserscripts: false });
      assert.deepEqual(info.origins, [LOOPBACK_ORIGIN]);
      assert.deepEqual(info.matchPatterns, ['http://127.0.0.1/*']);

      const onDisk = (await listFiles(out)).filter((file) => file !== 'build-info.json');
      assert.deepEqual(info.files.map((file) => file.path), onDisk);
      for (const file of info.files) {
        const bytes = await readFile(path.join(out, file.path));
        assert.equal(file.sha256, sha256(bytes), `${file.path} hash`);
        assert.equal(file.bytes, bytes.length, `${file.path} size`);
      }
      assert.match(info.adapterHash, /^[0-9a-f]{64}$/);
      assert.equal(JSON.stringify(info).includes(ADAPTERS_DIR), false, 'no absolute path is recorded');
    }
  });
});

describe('the output directory', () => {
  test('a rebuild removes files the new build no longer emits', async () => {
    const inputs = await writeSyntheticInputs(path.join(root, 'rebuild'), { scripts: [{ id: 'one', origin: LOOPBACK_ORIGIN }] });
    const out = path.join(inputs.dir, 'out');
    const options = { target: 'chrome', bootstrap: inputs.bootstrapFile, coreDist: inputs.coreDist, out };
    await build(options);
    assert.ok(existsSync(path.join(out, 'userscripts', 'one.iife.js')));
    await build({ ...options, noUserscripts: true });
    assert.equal(existsSync(path.join(out, 'userscripts')), false);
    const info = await readJson(path.join(out, 'build-info.json'));
    assert.deepEqual((await listFiles(out)).filter((file) => file !== 'build-info.json'), info.files.map((file) => file.path));
  });

  test('a rebuild clears a partial write left by a build that was killed', async () => {
    const inputs = await writeSyntheticInputs(path.join(root, 'partial'), { scripts: [{ id: 'one', origin: LOOPBACK_ORIGIN }] });
    const out = path.join(inputs.dir, 'out');
    const options = { target: 'chrome', bootstrap: inputs.bootstrapFile, coreDist: inputs.coreDist, out };
    await build(options);
    // No process has this PID, so nothing is still writing these.
    await writeFile(path.join(out, 'fixer.iife.js.partial-2147483646'), 'half a file');
    await writeFile(path.join(out, 'userscripts', 'one.iife.js.partial-2147483646'), 'half a file');
    await build(options);
    const info = await readJson(path.join(out, 'build-info.json'));
    assert.deepEqual((await listFiles(out)).filter((file) => file !== 'build-info.json'), info.files.map((file) => file.path));
  });

  test('a directory this build did not produce is refused and left alone', async () => {
    const inputs = await writeSyntheticInputs(path.join(root, 'foreign'));
    const out = path.join(inputs.dir, 'out');
    await mkdir(out, { recursive: true });
    await writeFile(path.join(out, 'notes.txt'), 'not ours\n');
    await assert.rejects(
      build({ target: 'chrome', bootstrap: inputs.bootstrapFile, coreDist: inputs.coreDist, out }),
      /refusing to write/,
    );
    assert.deepEqual(await listFiles(out), ['notes.txt']);
  });
});

describe('command line', () => {
  test('builds with every documented option', async () => {
    const inputs = await writeSyntheticInputs(path.join(root, 'cli'), { scripts: [{ id: 'one', origin: LOOPBACK_ORIGIN }] });
    const out = path.join(inputs.dir, 'out');
    const { stdout } = await run(process.execPath, [
      BUILD_SCRIPT, '--target', 'safari', '--bootstrap', inputs.bootstrapFile,
      '--core-dist', inputs.coreDist, '--out', out, '--no-userscripts',
    ]);
    assert.match(stdout, /built safari/);
    assert.match(stdout, /^ {2}userscripts \(off: --no-userscripts\)$/m);
    const manifest = await readJson(path.join(out, 'manifest.json'));
    assert.equal(manifest.content_scripts.length, 1);
    assert.ok(Object.hasOwn(manifest, 'browser_specific_settings'));
  });

  test('the summary names the packaged user scripts, or says that the bootstrap file held none', async () => {
    const withScript = await writeSyntheticInputs(path.join(root, 'cli-scripts'), { scripts: [{ id: 'one', origin: LOOPBACK_ORIGIN }] });
    const bare = await writeSyntheticInputs(path.join(root, 'cli-bare'));
    for (const [inputs, line] of [[withScript, /^ {2}userscripts one$/m], [bare, /^ {2}userscripts \(none\)$/m]]) {
      const { stdout } = await run(process.execPath, [
        BUILD_SCRIPT, '--target', 'chrome', '--bootstrap', inputs.bootstrapFile,
        '--core-dist', inputs.coreDist, '--out', path.join(inputs.dir, 'out'),
      ]);
      assert.match(stdout, line);
    }
  });

  test('--bootstrap defaults to bootstrap.json inside --core-dist', async () => {
    const inputs = await writeSyntheticInputs(path.join(root, 'cli-default'));
    await writeFile(path.join(inputs.coreDist, 'bootstrap.json'), await readFile(inputs.bootstrapFile));
    const out = path.join(inputs.dir, 'out');
    await run(process.execPath, [BUILD_SCRIPT, '--target', 'chrome', '--core-dist', inputs.coreDist, '--out', out]);
    assert.ok(existsSync(path.join(out, 'manifest.json')));
  });

  async function exitCode(args) {
    try {
      await run(process.execPath, [BUILD_SCRIPT, ...args]);
      return { code: 0, stderr: '' };
    } catch (error) {
      return { code: error.code, stderr: error.stderr };
    }
  }

  test('an unknown target, a missing target, and an unknown option are usage errors', async () => {
    for (const args of [['--target', 'firefox'], [], ['--target', 'chrome', '--load-extension']]) {
      const result = await exitCode(args);
      assert.equal(result.code, 64, `args ${JSON.stringify(args)}`);
      assert.match(result.stderr, /usage:/);
    }
  });

  test('a missing bootstrap file fails with exit 1 and writes nothing', async () => {
    const out = path.join(root, 'cli-missing', 'out');
    const result = await exitCode(['--target', 'chrome', '--bootstrap', path.join(root, 'absent.json'), '--out', out]);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /build failed: the bootstrap file is missing/);
    assert.equal(existsSync(out), false);
  });
});
