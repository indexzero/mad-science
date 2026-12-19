// Unit tests for the Safari static check, browser-adapters/safari/check.mjs.
//
// Every test starts from a small, correct set of stand-in inputs written in
// helpers/payload.mjs, changes one thing, and names the finding that must
// result. Each of the five checks has passing cases and failing cases. The
// last suite runs the real extension build into a scratch directory and
// checks its output, so the check and the build cannot drift apart unseen.
//
// Nothing here starts a browser, and nothing is written into the repository.

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { appendFile, mkdir, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  MANIFEST_KEYS as BUILD_MANIFEST_KEYS,
  assertLeastPrivilege,
  build,
  canonicalJson as buildCanonicalJson,
  deriveMatchPatterns,
} from '../../build.mjs';
import {
  ASSEMBLE_COMMAND,
  BUILD_COMMAND,
  MANIFEST_KEYS,
  SAFARI_RULES,
  SAFARI_TARGET_VERSION,
  canonicalJson,
  checkFiles,
  checkHashes,
  checkHosts,
  checkManifest,
  checkRuleSources,
  checkSafariKeys,
  checkSafariPayload,
  checkUserscriptExpectation,
  collectUrlTokens,
  derivePatterns,
  digestCarried,
  findUnrepresentable,
  originToPattern,
  parsePackagedBootstrap,
  renderReport,
  sha256Hex,
} from '../check.mjs';
import {
  BUNDLE,
  BUNDLE_CANONICAL,
  LOOPBACK,
  LOOPBACK_PATTERN,
  SCRIPT_FILE,
  SITE,
  SITE_PATTERN,
  cleanScratch,
  packsOf,
  renderJsonFile,
  renderPackagedBootstrap,
  rewriteBuildInfo,
  scratch,
  sealPayload,
  sha256,
  twoHostInputs,
  validInputs,
  withoutUserscript,
  writeCoreDist,
  writeInputs,
} from './helpers/payload.mjs';

const CHECK = fileURLToPath(new URL('../check.mjs', import.meta.url));

after(cleanScratch);

function expectFinding(findings, check, code, message) {
  const hit = findings.find((entry) => entry.code === code);
  assert.ok(hit, `expected ${code}, got ${JSON.stringify(findings, null, 2)}`);
  assert.equal(hit.check, check, `${code} belongs to the ${check} check`);
  assert.equal(typeof hit.message, 'string');
  if (message !== undefined) assert.match(hit.message, message);
}

// Every check, on the inputs as the build would have left them on disk.
function runAll(inputs) {
  const files = sealPayload(inputs);
  return [
    ...checkHosts(inputs),
    ...checkManifest({ manifest: inputs.manifest, text: files.get('manifest.json').toString('utf8') }),
    ...checkHashes(inputs),
    ...checkRuleSources({ bootstrap: inputs.bootstrap, packs: packsOf(inputs) }),
    ...checkFiles({ files, bootstrap: inputs.bootstrap }),
    ...checkSafariKeys(inputs.manifest),
  ];
}

// The arguments that point the command line at inputs written by writeInputs.
function cliArgs(paths) {
  return ['--dist', paths.dist, '--bootstrap', paths.bootstrap, '--allowlist', paths.allowlist, '--rules', paths.rules];
}

function rewritePackaged(inputs, change) {
  const packaged = structuredClone(inputs.packaged);
  change(packaged);
  inputs.files.set('bootstrap.generated.js', renderPackagedBootstrap(packaged));
}

function runCli(args, options = {}) {
  return new Promise((resolve) => {
    execFile(process.execPath, [CHECK, ...args], options, (error, stdout, stderr) => {
      resolve({ code: error === null ? 0 : error.code, stdout, stderr });
    });
  });
}

// --- a correct payload -------------------------------------------------------------

describe('a correct payload', () => {
  test('passes every check', () => {
    const inputs = validInputs();
    const files = sealPayload(inputs);
    assert.deepEqual(checkHosts(inputs), []);
    assert.deepEqual(checkManifest({ manifest: inputs.manifest, text: files.get('manifest.json').toString('utf8') }), []);
    assert.deepEqual(checkHashes(inputs), []);
    assert.deepEqual(checkRuleSources({ bootstrap: inputs.bootstrap, packs: packsOf(inputs) }), []);
    assert.deepEqual(checkFiles({ files, bootstrap: inputs.bootstrap }), []);
    assert.deepEqual(checkSafariKeys(inputs.manifest), []);
  });

  test('passes with two allowlisted hosts, in either order', () => {
    const inputs = twoHostInputs();
    assert.deepEqual(runAll(inputs), []);
    inputs.manifest.host_permissions.reverse();
    inputs.manifest.content_scripts[0].matches.reverse();
    assert.deepEqual(runAll(inputs), []);
  });

  test('two ports on one loopback host derive one pattern', () => {
    const inputs = validInputs({ origins: [LOOPBACK, 'http://127.0.0.1:41732'], patterns: [LOOPBACK_PATTERN] });
    assert.deepEqual(derivePatterns(inputs.allowlist).patterns, [LOOPBACK_PATTERN]);
    assert.deepEqual(runAll(inputs), []);
  });

  test('passes when the bootstrap file lists a user script that was not packaged', () => {
    assert.deepEqual(runAll(withoutUserscript(validInputs())), []);
  });

  test('passes a user script scoped to the second of two allowlisted ports on one host', () => {
    const inputs = validInputs({ origins: [LOOPBACK, 'http://127.0.0.1:41732'], patterns: [LOOPBACK_PATTERN] });
    inputs.bootstrap.userscripts[0].scope.origin = 'http://127.0.0.1:41732';
    assert.deepEqual(runAll(inputs), []);
  });
});

// --- check 1: hosts ----------------------------------------------------------------

describe('check 1: the manifest host list equals the allowlist-derived set', () => {
  const failures = [
    {
      name: 'an extra host in host_permissions',
      change: (i) => i.manifest.host_permissions.push('https://elsewhere.example/*'),
      code: 'E_HOSTS_EXTRA',
      message: /manifest\.host_permissions holds "https:\/\/elsewhere\.example\/\*"/,
    },
    {
      name: '<all_urls> in host_permissions',
      change: (i) => { i.manifest.host_permissions = ['<all_urls>']; },
      code: 'E_HOSTS_EXTRA',
      message: /<all_urls>/,
    },
    {
      name: 'a wildcard scheme and host',
      change: (i) => i.manifest.host_permissions.push('*://*/*'),
      code: 'E_HOSTS_EXTRA',
    },
    {
      name: 'a wildcard subdomain of an allowlisted host',
      from: twoHostInputs,
      change: (i) => { i.manifest.host_permissions[1] = 'https://*.sportsbook.example/*'; },
      code: 'E_HOSTS_EXTRA',
    },
    {
      name: 'a pattern that pins the port',
      change: (i) => { i.manifest.host_permissions = ['http://127.0.0.1:41731/*']; },
      code: 'E_HOSTS_EXTRA',
    },
    {
      name: 'a narrower pattern in place of the derived one',
      change: (i) => { i.manifest.host_permissions = ['http://127.0.0.1/odds-cell.html']; },
      code: 'E_HOSTS_MISSING',
      message: /is missing "http:\/\/127\.0\.0\.1\/\*"/,
    },
    {
      name: 'localhost in place of 127.0.0.1',
      change: (i) => { i.manifest.host_permissions = ['http://localhost/*']; },
      code: 'E_HOSTS_EXTRA',
    },
    {
      name: 'https in place of http',
      change: (i) => { i.manifest.host_permissions = ['https://127.0.0.1/*']; },
      code: 'E_HOSTS_EXTRA',
    },
    {
      name: 'a lookalike host that starts with the allowlisted one',
      change: (i) => i.manifest.host_permissions.push('http://127.0.0.1.evil.example/*'),
      code: 'E_HOSTS_EXTRA',
    },
    {
      name: 'the same pattern twice',
      change: (i) => i.manifest.host_permissions.push(LOOPBACK_PATTERN),
      code: 'E_HOSTS_DUPLICATE',
    },
    {
      name: 'no host_permissions key',
      change: (i) => { delete i.manifest.host_permissions; },
      code: 'E_HOSTS_SHAPE',
    },
    {
      name: 'host_permissions that is not an array',
      change: (i) => { i.manifest.host_permissions = LOOPBACK_PATTERN; },
      code: 'E_HOSTS_SHAPE',
    },
    {
      name: 'an empty host_permissions',
      change: (i) => { i.manifest.host_permissions = []; },
      code: 'E_HOSTS_MISSING',
    },
    {
      name: 'one of two allowlisted hosts missing from host_permissions',
      from: twoHostInputs,
      change: (i) => { i.manifest.host_permissions = [LOOPBACK_PATTERN]; },
      code: 'E_HOSTS_MISSING',
      message: /sportsbook\.example/,
    },
    {
      name: 'a host the allowlist no longer holds',
      from: twoHostInputs,
      change: (i) => {
        i.allowlist.origins = [LOOPBACK];
        i.bootstrap.allowlist.origins = [LOOPBACK];
      },
      code: 'E_HOSTS_EXTRA',
      message: /sportsbook\.example/,
    },
    {
      name: 'an extra host in the matches of the core',
      change: (i) => i.manifest.content_scripts[0].matches.push('https://elsewhere.example/*'),
      code: 'E_MATCHES_EXTRA',
      message: /content_scripts\[0\]\.matches/,
    },
    {
      name: '<all_urls> as the matches of the core',
      change: (i) => { i.manifest.content_scripts[0].matches = ['<all_urls>']; },
      code: 'E_MATCHES_EXTRA',
    },
    {
      name: 'the core offered only one of two allowlisted hosts',
      from: twoHostInputs,
      change: (i) => { i.manifest.content_scripts[0].matches = [LOOPBACK_PATTERN]; },
      code: 'E_FIXER_MATCHES',
      message: /is missing "https:\/\/sportsbook\.example\/\*"/,
    },
    {
      name: 'no content script that loads the core',
      change: (i) => i.manifest.content_scripts.shift(),
      code: 'E_FIXER_MATCHES',
      message: /found 0/,
    },
    {
      name: 'no content_scripts key',
      change: (i) => { delete i.manifest.content_scripts; },
      code: 'E_MATCHES_SHAPE',
    },
    {
      name: 'a user script matched on a host off the allowlist',
      change: (i) => { i.manifest.content_scripts[1].matches = ['https://elsewhere.example/*']; },
      code: 'E_USERSCRIPT_MATCHES',
    },
    {
      name: 'a user script offered every allowlisted host, not only the one in its scope',
      from: twoHostInputs,
      change: (i) => { i.manifest.content_scripts[1].matches = [LOOPBACK_PATTERN, SITE_PATTERN]; },
      code: 'E_USERSCRIPT_MATCHES',
      message: /sportsbook\.example/,
    },
    {
      name: 'a user script matched on the other allowlisted host',
      from: twoHostInputs,
      change: (i) => { i.manifest.content_scripts[1].matches = [SITE_PATTERN]; },
      code: 'E_USERSCRIPT_MATCHES',
    },
    {
      name: 'a user script with no matches',
      change: (i) => { i.manifest.content_scripts[1].matches = []; },
      code: 'E_USERSCRIPT_MATCHES',
    },
    {
      name: 'a user script whose scope origin is off the allowlist',
      change: (i) => { i.bootstrap.userscripts[0].scope.origin = 'https://elsewhere.example'; },
      code: 'E_USERSCRIPT_MATCHES',
      message: /scope origin of user script "promo-focus" is not on the allowlist/,
    },
    {
      // The host is allowlisted and so the derived pattern is an expected
      // one; only the exact origin tells the two ports apart.
      name: 'a user script scoped to another port of an allowlisted host',
      change: (i) => { i.bootstrap.userscripts[0].scope.origin = 'http://127.0.0.1:9999'; },
      code: 'E_USERSCRIPT_MATCHES',
      message: /is not on the allowlist: "http:\/\/127\.0\.0\.1:9999" is not one of \["http:\/\/127\.0\.0\.1:41731"\]/,
    },
    {
      name: 'a user script scoped to the default port of an allowlisted https host that is listed on another port',
      from: () => validInputs({ origins: ['https://sportsbook.example:8443'], patterns: [SITE_PATTERN] }),
      change: (i) => { i.bootstrap.userscripts[0].scope.origin = SITE; },
      code: 'E_USERSCRIPT_MATCHES',
      message: /is not on the allowlist/,
    },
    {
      name: 'a user script with no scope',
      change: (i) => { delete i.bootstrap.userscripts[0].scope; },
      code: 'E_USERSCRIPT_MATCHES',
      message: /is not on the allowlist: undefined is not one of/,
    },
    {
      name: 'an unexplained content script on a host off the allowlist',
      change: (i) => i.manifest.content_scripts.push({ matches: ['https://elsewhere.example/*'], js: ['extra.js'] }),
      code: 'E_MATCHES_EXTRA',
      message: /content_scripts\[2\]\.matches/,
    },
    {
      name: 'an unexplained content script with no matches',
      change: (i) => i.manifest.content_scripts.push({ js: ['extra.js'] }),
      code: 'E_MATCHES_SHAPE',
    },
    {
      name: 'optional_host_permissions',
      change: (i) => { i.manifest.optional_host_permissions = ['https://elsewhere.example/*']; },
      code: 'E_HOST_ELSEWHERE',
      message: /manifest\.optional_host_permissions\[0\]/,
    },
    {
      name: 'optional_host_permissions, even for an allowlisted host',
      change: (i) => { i.manifest.optional_host_permissions = [LOOPBACK_PATTERN]; },
      code: 'E_HOST_ELSEWHERE',
    },
    {
      name: 'a host pattern in permissions',
      change: (i) => i.manifest.permissions.push('https://elsewhere.example/*'),
      code: 'E_HOST_ELSEWHERE',
      message: /manifest\.permissions\[1\]/,
    },
    {
      name: '<all_urls> in permissions',
      change: (i) => i.manifest.permissions.push('<all_urls>'),
      code: 'E_HOST_ELSEWHERE',
    },
    {
      name: 'externally_connectable',
      change: (i) => { i.manifest.externally_connectable = { matches: ['https://elsewhere.example/*'] }; },
      code: 'E_HOST_ELSEWHERE',
    },
    {
      name: 'web_accessible_resources open to every host',
      change: (i) => { i.manifest.web_accessible_resources = [{ resources: ['fixer.iife.js'], matches: ['<all_urls>'] }]; },
      code: 'E_HOST_ELSEWHERE',
    },
    {
      name: 'exclude_matches',
      change: (i) => { i.manifest.content_scripts[0].exclude_matches = ['http://127.0.0.1/private/*']; },
      code: 'E_HOST_ELSEWHERE',
    },
    {
      name: 'a content security policy that names a remote host',
      change: (i) => { i.manifest.content_security_policy.extension_pages += '; connect-src https://collector.example'; },
      code: 'E_HOST_ELSEWHERE',
      message: /content_security_policy\.extension_pages names "https:\/\/collector\.example"/,
    },
    {
      name: 'a homepage URL',
      change: (i) => { i.manifest.homepage_url = 'https://elsewhere.example/'; },
      code: 'E_HOST_ELSEWHERE',
    },
    {
      name: 'the activeTab permission',
      change: (i) => i.manifest.permissions.push('activeTab'),
      code: 'E_HOSTS_ACTIVETAB',
    },
    {
      name: 'activeTab as an optional permission',
      change: (i) => { i.manifest.optional_permissions = ['activeTab']; },
      code: 'E_HOSTS_ACTIVETAB',
    },
    {
      name: 'a bootstrap file assembled from a wider allowlist',
      change: (i) => i.bootstrap.allowlist.origins.push(SITE),
      code: 'E_BOOTSTRAP_ALLOWLIST',
      message: /Run: node scripts\/assemble\.mjs/,
    },
    {
      name: 'a bootstrap file with no allowlist',
      change: (i) => { delete i.bootstrap.allowlist; },
      code: 'E_BOOTSTRAP_ALLOWLIST',
    },
  ];

  for (const failure of failures) {
    test(`fails on ${failure.name}`, () => {
      const inputs = (failure.from ?? validInputs)();
      failure.change(inputs);
      expectFinding(checkHosts(inputs), 'hosts', failure.code, failure.message);
    });
  }

  test('an allowlist origin added without a rebuild fails as a missing host', () => {
    const inputs = validInputs();
    inputs.allowlist.origins.push(SITE);
    inputs.bootstrap.allowlist.origins.push(SITE);
    const findings = checkHosts(inputs);
    expectFinding(findings, 'hosts', 'E_HOSTS_MISSING', /sportsbook\.example/);
    expectFinding(findings, 'hosts', 'E_FIXER_MATCHES', /sportsbook\.example/);
  });

  const badAllowlists = [
    ['a wildcard subdomain', { version: 1, origins: ['https://*.sportsbook.example'] }, 'E_ALLOWLIST_ORIGIN', /wildcard/],
    ['a bare wildcard', { version: 1, origins: ['*'] }, 'E_ALLOWLIST_ORIGIN', /wildcard/],
    ['an origin with a path', { version: 1, origins: ['https://sportsbook.example/event'] }, 'E_ALLOWLIST_ORIGIN', /exact origin/],
    ['an origin with a trailing slash', { version: 1, origins: ['http://127.0.0.1:41731/'] }, 'E_ALLOWLIST_ORIGIN', /exact origin/],
    ['http off the loopback host', { version: 1, origins: ['http://sportsbook.example:8080'] }, 'E_ALLOWLIST_ORIGIN', /off the loopback host/],
    ['an http origin without a port', { version: 1, origins: ['http://127.0.0.1'] }, 'E_ALLOWLIST_ORIGIN', /explicit port/],
    ['a default port written out', { version: 1, origins: ['https://sportsbook.example:443'] }, 'E_ALLOWLIST_ORIGIN', /exact origin/],
    ['user-info', { version: 1, origins: ['https://owner@sportsbook.example'] }, 'E_ALLOWLIST_ORIGIN', /exact origin/],
    ['an upper-case host', { version: 1, origins: ['https://Sportsbook.example'] }, 'E_ALLOWLIST_ORIGIN', /exact origin/],
    ['an IP literal over https', { version: 1, origins: ['https://192.0.2.10'] }, 'E_ALLOWLIST_ORIGIN', /IP literal/],
    ['a file URL', { version: 1, origins: ['file:///tmp/page.html'] }, 'E_ALLOWLIST_ORIGIN', /not an http or https origin/],
    ['an entry that is not a string', { version: 1, origins: [41731] }, 'E_ALLOWLIST_ORIGIN', /not a non-empty string/],
    ['the same origin twice', { version: 1, origins: [LOOPBACK, LOOPBACK] }, 'E_ALLOWLIST_ORIGIN', /listed twice/],
    ['an unknown key', { version: 1, origins: [LOOPBACK], hosts: ['*'] }, 'E_ALLOWLIST_SHAPE', /unknown key "hosts"/],
    ['another version', { version: 2, origins: [LOOPBACK] }, 'E_ALLOWLIST_SHAPE', /version must be 1/],
    ['no origins', { version: 1, origins: [] }, 'E_ALLOWLIST_SHAPE', /non-empty array/],
    ['a list in place of an object', [LOOPBACK], 'E_ALLOWLIST_SHAPE', /must be an object/],
  ];

  for (const [name, allowlist, code, message] of badAllowlists) {
    test(`fails on an allowlist with ${name}, and derives nothing from it`, () => {
      const inputs = validInputs();
      inputs.allowlist = allowlist;
      expectFinding(checkHosts(inputs), 'hosts', code, message);
      assert.deepEqual(derivePatterns(allowlist).patterns, []);
    });
  }

  test('finds a host named anywhere in a manifest, with its JSON path', () => {
    const manifest = {
      a: ['plain text', 'see https://one.example/x and *://two.example/*'],
      b: { c: '<all_urls>', d: 7, e: null, f: "script-src 'self'; connect-src wss://three.example" },
    };
    assert.deepEqual(collectUrlTokens(manifest), [
      { where: 'manifest.a[1]', token: 'https://one.example/x' },
      { where: 'manifest.a[1]', token: '*://two.example/*' },
      { where: 'manifest.b.c', token: '<all_urls>' },
      { where: 'manifest.b.f', token: 'wss://three.example' },
    ]);
  });
});

describe('the patterns this check derives agree with the build', () => {
  const origins = [
    'http://127.0.0.1:41731',
    'http://localhost:8080',
    'https://sportsbook.example',
    'https://sportsbook.example:8443',
    'https://www.sportsbook.example',
    'https://xn--bcher-kva.example',
    'http://127.0.0.1',
    'http://127.0.0.1:80',
    'http://127.0.0.1:0',
    'http://127.0.0.1:041731',
    'http://127.0.0.1:65536',
    'http://sportsbook.example:8080',
    'https://sportsbook.example:443',
    'https://sportsbook.example:0',
    'https://sportsbook.example/',
    'https://sportsbook.example?next=1',
    'https://sportsbook.example#slip',
    'https://Sportsbook.example',
    'https://*.sportsbook.example',
    'https://192.0.2.10',
    'https://[::1]',
    'https://owner@sportsbook.example',
    'https://sports_book.example',
    'https://-sportsbook.example',
    'https://sportsbook.example.',
    'ftp://sportsbook.example',
    'sportsbook.example',
    '',
  ];

  for (const origin of origins) {
    test(`origin ${JSON.stringify(origin)}`, () => {
      let fromBuild = null;
      try {
        fromBuild = deriveMatchPatterns([origin]);
      } catch {
        fromBuild = null;
      }
      const mine = originToPattern(origin);
      assert.equal(mine.ok, fromBuild !== null, mine.ok ? 'the build refuses this origin' : `the build accepts this origin: ${mine.reason}`);
      if (mine.ok) assert.deepEqual([mine.pattern], fromBuild);
    });
  }

  test('a whole allowlist gives the same sorted, de-duplicated set', () => {
    const list = ['https://www.sportsbook.example', 'http://127.0.0.1:41732', 'https://sportsbook.example:8443', LOOPBACK];
    const derived = derivePatterns({ version: 1, origins: list });
    assert.deepEqual(derived.findings, []);
    assert.deepEqual(derived.patterns, deriveMatchPatterns(list));
    assert.deepEqual(derived.patterns, [LOOPBACK_PATTERN, SITE_PATTERN, 'https://www.sportsbook.example/*']);
  });

  test('no derived pattern ever carries a port or a wildcard host', () => {
    for (const origin of origins) {
      const result = originToPattern(origin);
      if (result.ok) assert.match(result.pattern, /^https?:\/\/[a-z0-9.-]+\/\*$/);
    }
  });
});

// --- check 2: the manifest is closed ---------------------------------------------------

describe('check 2: the manifest holds only what the build emits', () => {
  const POLICY = "default-src 'none'; script-src 'self'; style-src 'self'";
  const setPolicy = (value) => (m) => { m.content_security_policy.extension_pages = value; };

  const failures = [
    {
      name: 'permissions beyond storage',
      change: (m) => m.permissions.push('scripting', 'declarativeNetRequest', 'cookies', 'tabs', 'webNavigation', 'nativeMessaging'),
      code: 'E_PERMISSIONS',
      message: /manifest\.permissions is \["storage","scripting",.*\]; it must be exactly \["storage"\]/,
    },
    { name: 'one more permission', change: (m) => m.permissions.push('tabs'), code: 'E_PERMISSIONS' },
    { name: 'another permission in place of storage', change: (m) => { m.permissions = ['cookies']; }, code: 'E_PERMISSIONS' },
    { name: 'storage listed twice', change: (m) => m.permissions.push('storage'), code: 'E_PERMISSIONS' },
    { name: 'no permissions key', change: (m) => { delete m.permissions; }, code: 'E_PERMISSIONS', message: /is undefined/ },
    { name: 'permissions that is not an array', change: (m) => { m.permissions = 'storage'; }, code: 'E_PERMISSIONS' },
    {
      name: 'the core declared for the MAIN world',
      change: (m) => { m.content_scripts[0].world = 'MAIN'; },
      code: 'E_CONTENT_SCRIPT_KEY',
      message: /manifest\.content_scripts\[0\]\.world is present; a content script may hold only matches, js, run_at, all_frames/,
    },
    {
      name: 'a user script declared for the MAIN world',
      change: (m) => { m.content_scripts[1].world = 'MAIN'; },
      code: 'E_CONTENT_SCRIPT_KEY',
      message: /content_scripts\[1\]\.world/,
    },
    {
      name: 'a world key even when it names the isolated world',
      change: (m) => { m.content_scripts[0].world = 'ISOLATED'; },
      code: 'E_CONTENT_SCRIPT_KEY',
    },
    {
      name: 'match_about_blank',
      change: (m) => { m.content_scripts[0].match_about_blank = true; },
      code: 'E_CONTENT_SCRIPT_KEY',
      message: /match_about_blank/,
    },
    {
      name: 'match_origin_as_fallback',
      change: (m) => { m.content_scripts[0].match_origin_as_fallback = true; },
      code: 'E_CONTENT_SCRIPT_KEY',
      message: /match_origin_as_fallback/,
    },
    {
      name: 'exclude_matches',
      change: (m) => { m.content_scripts[0].exclude_matches = ['http://127.0.0.1/private/*']; },
      code: 'E_CONTENT_SCRIPT_KEY',
    },
    {
      name: 'a user script offered every frame',
      change: (m) => { m.content_scripts[1].all_frames = true; },
      code: 'E_CONTENT_SCRIPT_FRAMES',
      message: /content_scripts\[1\]\.all_frames is true; a user-script entry must say false/,
    },
    {
      name: 'a user script with no all_frames key',
      change: (m) => { delete m.content_scripts[1].all_frames; },
      code: 'E_CONTENT_SCRIPT_FRAMES',
    },
    {
      name: 'the core kept out of child frames',
      change: (m) => { m.content_scripts[0].all_frames = false; },
      code: 'E_CONTENT_SCRIPT_FRAMES',
      message: /content_scripts\[0\]\.all_frames is false; the core entry must say true/,
    },
    {
      name: 'a background that runs another file',
      change: (m) => { m.background.service_worker = 'other.js'; },
      code: 'E_BACKGROUND',
      message: /manifest\.background is \{"service_worker":"other\.js"\}; it must be exactly \{"service_worker":"service-worker\.js"\}/,
    },
    { name: 'a module service worker', change: (m) => { m.background.type = 'module'; }, code: 'E_BACKGROUND' },
    { name: 'background scripts', change: (m) => { m.background = { scripts: ['service-worker.js'] }; }, code: 'E_BACKGROUND' },
    { name: 'a background page', change: (m) => { m.background = { page: 'diagnostics.html' }; }, code: 'E_BACKGROUND' },
    { name: 'no background key', change: (m) => { delete m.background; }, code: 'E_BACKGROUND' },
    {
      name: 'a policy that allows any source',
      change: setPolicy("default-src *; script-src 'self'"),
      code: 'E_CSP_SOURCE',
      message: /extension_pages: default-src names \*; a source may be only 'self' or 'none'/,
    },
    {
      name: 'a policy that allows evaluated script',
      change: setPolicy(`${POLICY.replace("script-src 'self'", "script-src 'self' 'unsafe-eval'")}`),
      code: 'E_CSP_SOURCE',
      message: /script-src names 'unsafe-eval'/,
    },
    {
      name: 'a policy source that names a host with no scheme',
      change: setPolicy(`${POLICY}; connect-src collector.example`),
      code: 'E_CSP_SOURCE',
      message: /connect-src names collector\.example/,
    },
    {
      name: 'a policy source that is a bare scheme',
      change: setPolicy(`${POLICY}; img-src https:`),
      code: 'E_CSP_SOURCE',
      message: /img-src names https:/,
    },
    { name: 'a policy source that is a data scheme', change: setPolicy(`${POLICY}; img-src data:`), code: 'E_CSP_SOURCE' },
    { name: 'a policy with inline script', change: setPolicy(POLICY.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")), code: 'E_CSP_SOURCE' },
    { name: 'a policy with a WebAssembly allowance', change: setPolicy(POLICY.replace("script-src 'self'", "script-src 'self' 'wasm-unsafe-eval'")), code: 'E_CSP_SOURCE' },
    { name: 'a policy that reports to a path', change: setPolicy(`${POLICY}; report-uri /csp`), code: 'E_CSP_SOURCE' },
    {
      name: 'a policy that does not start from none',
      change: setPolicy("default-src 'self'; script-src 'self'"),
      code: 'E_CSP',
      message: /must hold the directive default-src 'none'/,
    },
    { name: 'a policy with no default-src', change: setPolicy("script-src 'self'"), code: 'E_CSP', message: /default-src 'none'/ },
    {
      name: 'a default-src that names none and self together',
      change: setPolicy("default-src 'none' 'self'; script-src 'self'"),
      code: 'E_CSP',
    },
    {
      // A browser keeps the first directive of a name; the second is ignored.
      name: 'a directive written twice',
      change: setPolicy("default-src 'self'; script-src 'self'; default-src 'none'"),
      code: 'E_CSP',
      message: /holds the directive default-src more than once/,
    },
    {
      name: 'a directive written twice in another case',
      change: setPolicy("Default-Src 'self'; default-src 'none'"),
      code: 'E_CSP',
      message: /more than once/,
    },
    {
      // A no-break space is not policy white space, so this is one unknown
      // directive name and the policy has no default-src at all.
      name: 'a default-src joined to its source by a no-break space',
      change: setPolicy("default-src\u00a0'none'; script-src 'self'"),
      code: 'E_CSP',
      message: /must hold the directive default-src 'none'/,
    },
    {
      name: 'two policies in one string',
      change: setPolicy("default-src 'none', script-src *"),
      code: 'E_CSP_SOURCE',
    },
    { name: 'an empty policy', change: setPolicy(''), code: 'E_CSP' },
    {
      name: 'no content security policy',
      change: (m) => { delete m.content_security_policy; },
      code: 'E_CSP',
      message: /manifest\.content_security_policy is undefined; it must hold exactly one string, extension_pages/,
    },
    { name: 'a policy written as a string', change: (m) => { m.content_security_policy = POLICY; }, code: 'E_CSP' },
    {
      name: 'a sandbox policy beside extension_pages',
      change: (m) => { m.content_security_policy.sandbox = "sandbox allow-scripts; script-src 'self'"; },
      code: 'E_CSP',
    },
    {
      name: 'a declarative net request rule set',
      change: (m) => { m.declarative_net_request = { rule_resources: [{ id: 'all', enabled: true, path: 'rules.json' }] }; },
      code: 'E_MANIFEST_KEY',
      message: /manifest\.declarative_net_request is present; the build emits only manifest_version, name, /,
    },
    {
      name: 'externally_connectable open to every extension',
      change: (m) => { m.externally_connectable = { ids: ['*'] }; },
      code: 'E_MANIFEST_KEY',
    },
    { name: 'optional_permissions', change: (m) => { m.optional_permissions = ['tabs']; }, code: 'E_MANIFEST_KEY' },
    { name: 'optional_host_permissions', change: (m) => { m.optional_host_permissions = [LOOPBACK_PATTERN]; }, code: 'E_MANIFEST_KEY' },
    {
      name: 'web_accessible_resources',
      change: (m) => { m.web_accessible_resources = [{ resources: ['fixer.iife.js'], matches: [LOOPBACK_PATTERN] }]; },
      code: 'E_MANIFEST_KEY',
    },
    { name: 'a side panel, which Safari ignores', change: (m) => { m.side_panel = { default_path: 'diagnostics.html' }; }, code: 'E_MANIFEST_KEY' },
    { name: 'minimum_chrome_version, which Safari ignores', change: (m) => { m.minimum_chrome_version = '120'; }, code: 'E_MANIFEST_KEY' },
    { name: 'incognito, which Safari ignores', change: (m) => { m.incognito = 'split'; }, code: 'E_MANIFEST_KEY' },
    { name: 'key, which Safari ignores', change: (m) => { m.key = 'AAAA'; }, code: 'E_MANIFEST_KEY' },
    { name: 'devtools_page', change: (m) => { m.devtools_page = 'diagnostics.html'; }, code: 'E_MANIFEST_KEY' },
    { name: 'an options page', change: (m) => { m.options_ui = { page: 'diagnostics.html' }; }, code: 'E_MANIFEST_KEY' },
    { name: 'a key from Manifest V2', change: (m) => { m.browser_action = { default_popup: 'diagnostics.html' }; }, code: 'E_MANIFEST_KEY' },
    {
      name: 'an action key the build does not emit',
      change: (m) => { m.action.default_icon = 'icon.png'; },
      code: 'E_ACTION',
      message: /manifest\.action\.default_icon is present/,
    },
    { name: 'an action that is not an object', change: (m) => { m.action = 'diagnostics.html'; }, code: 'E_ACTION' },
    { name: 'an action popup that is not a string', change: (m) => { m.action.default_popup = ['diagnostics.html']; }, code: 'E_ACTION' },
  ];

  for (const failure of failures) {
    test(`fails on ${failure.name}`, () => {
      const { manifest } = validInputs();
      failure.change(manifest);
      expectFinding(checkManifest({ manifest }), 'manifest', failure.code, failure.message);
    });
  }

  const accepted = [
    ['the policy the build writes', setPolicy("default-src 'none'; script-src 'self'; style-src 'self'; base-uri 'none'; form-action 'none'")],
    ['a policy with a trailing semicolon and extra spaces', setPolicy("default-src 'none' ;  script-src   'self';")],
    ['a manifest with no action', (m) => { delete m.action; }],
    ['a manifest with no browser_specific_settings', (m) => { delete m.browser_specific_settings; }],
  ];

  for (const [name, change] of accepted) {
    test(`accepts ${name}`, () => {
      const { manifest } = validInputs();
      change(manifest);
      assert.deepEqual(checkManifest({ manifest }), []);
    });
  }

  const badForms = [
    ['one key written twice', (text) => text.replace('"permissions": [', '"permissions": ["storage", "tabs"],\n  "permissions": [')],
    ['a nested key written twice', (text) => text.replace('"service_worker": "service-worker.js"', '"service_worker": "other.js",\n    "service_worker": "service-worker.js"')],
    ['four-space indentation', (text) => `${JSON.stringify(JSON.parse(text), null, 4)}\n`],
    ['one line', (text) => `${JSON.stringify(JSON.parse(text))}\n`],
    ['no final newline', (text) => text.trimEnd()],
    ['a byte order mark', (text) => `\ufeff${text}`],
    ['a number written another way', (text) => text.replace('"manifest_version": 3', '"manifest_version": 3.0')],
  ];

  for (const [name, change] of badForms) {
    test(`fails on a manifest file with ${name}`, () => {
      const inputs = validInputs();
      const text = sealPayload(inputs).get('manifest.json').toString('utf8');
      const planted = change(text);
      assert.notEqual(planted, text);
      // What this check would read is still the correct manifest, or close to
      // it: only the form of the file gives the plant away.
      const manifest = JSON.parse(planted.replace(/^\ufeff/, ''));
      expectFinding(checkManifest({ manifest, text: planted }), 'manifest', 'E_MANIFEST_FORM', /each key once/);
    });
  }

  test('accepts the manifest file as the build writes it, and checks the form only when given the text', () => {
    const inputs = validInputs();
    const text = sealPayload(inputs).get('manifest.json').toString('utf8');
    assert.deepEqual(checkManifest({ manifest: inputs.manifest, text }), []);
    assert.deepEqual(checkManifest({ manifest: inputs.manifest }), []);
  });

  test('its closed key set is the set the build may emit', () => {
    assert.deepEqual([...MANIFEST_KEYS].sort(), [...BUILD_MANIFEST_KEYS].sort());
  });

  test('refuses everything the gate in the build refuses', () => {
    // The build runs assertLeastPrivilege on every manifest before it writes.
    // Whatever that gate refuses must be a finding here too, in the hosts
    // check or in this one.
    const changes = [
      (m) => m.permissions.push('tabs'),
      (m) => { m.permissions = []; },
      (m) => { m.declarative_net_request = {}; },
      (m) => { m.manifest_version = 2; },
      (m) => m.host_permissions.push('https://elsewhere.example/*'),
      (m) => { m.content_scripts[0].world = 'MAIN'; },
      (m) => { m.content_scripts[1].matches = []; },
      (m) => { m.content_scripts[1].matches = ['https://elsewhere.example/*']; },
      (m) => { m.content_scripts[0].matches = []; },
      (m) => { delete m.content_security_policy; },
      (m) => { m.content_security_policy.sandbox = 'sandbox'; },
      setPolicy("script-src 'self'"),
      setPolicy("default-src 'none'; script-src 'self' 'unsafe-eval'"),
      setPolicy("default-src 'none'; connect-src collector.example"),
      setPolicy("default-src 'none'; img-src https:"),
    ];
    for (const [index, change] of changes.entries()) {
      const inputs = validInputs();
      change(inputs.manifest);
      assert.throws(() => assertLeastPrivilege(inputs.manifest, [LOOPBACK_PATTERN]), undefined, `change ${index}: the build refuses it`);
      const findings = [...checkHosts(inputs), ...checkManifest({ manifest: inputs.manifest }), ...checkSafariKeys(inputs.manifest)];
      assert.notDeepEqual(findings, [], `change ${index}: the check refuses it`);
    }
    const inputs = validInputs();
    assert.doesNotThrow(() => assertLeastPrivilege(inputs.manifest, [LOOPBACK_PATTERN]));
  });
});

// --- check 3: hashes -----------------------------------------------------------------

describe('check 3: the core, the user scripts, and the rule data match the bootstrap hashes', () => {
  const edited = (bytes) => Buffer.concat([bytes, Buffer.from('/* edited */\n', 'utf8')]);

  const failures = [
    {
      name: 'an edited core bundle',
      change: (i) => i.files.set('fixer.iife.js', edited(i.files.get('fixer.iife.js'))),
      code: 'E_CORE_HASH',
      message: /fixer\.iife\.js hashes to [0-9a-f]{64} but the bootstrap file pins coreHash [0-9a-f]{64}/,
    },
    {
      name: 'a missing core bundle',
      change: (i) => i.files.delete('fixer.iife.js'),
      code: 'E_CORE_MISSING',
    },
    {
      name: 'a bootstrap file that pins another core',
      change: (i) => { i.bootstrap.build.coreHash = 'b'.repeat(64); },
      code: 'E_CORE_HASH',
    },
    {
      name: 'an edited user script',
      change: (i) => i.files.set(SCRIPT_FILE, edited(i.files.get(SCRIPT_FILE))),
      code: 'E_USERSCRIPT_HASH',
      message: /userscripts\/promo-focus\.iife\.js hashes to/,
    },
    {
      name: 'a bootstrap file that pins another user-script hash',
      change: (i) => { i.bootstrap.userscripts[0].hash = 'c'.repeat(64); },
      code: 'E_USERSCRIPT_HASH',
    },
    {
      name: 'a user script the bootstrap file does not list',
      change: (i) => i.files.set('userscripts/extra.iife.js', Buffer.from('(() => {})();\n')),
      code: 'E_USERSCRIPT_UNKNOWN',
      message: /userscripts\/extra\.iife\.js/,
    },
    {
      name: 'a user script left in the payload after it was switched off',
      change: (i) => {
        i.bootstrap.userscripts = [];
        i.manifest.content_scripts.pop();
      },
      code: 'E_USERSCRIPT_UNKNOWN',
    },
    {
      name: 'a file nested under userscripts/',
      change: (i) => i.files.set('userscripts/deep/promo-focus.iife.js', i.files.get(SCRIPT_FILE)),
      code: 'E_USERSCRIPT_UNKNOWN',
    },
    {
      name: 'a manifest that loads a user script missing from the payload',
      change: (i) => i.files.delete(SCRIPT_FILE),
      code: 'E_USERSCRIPT_MISSING',
    },
    {
      name: 'a content script that loads a file no hash pins',
      change: (i) => i.manifest.content_scripts.push({ matches: [LOOPBACK_PATTERN], js: ['extra.js'], run_at: 'document_idle' }),
      code: 'E_SCRIPT_UNPINNED',
      message: /content_scripts\[2\]\.js is \["extra\.js"\]/,
    },
    {
      name: 'a user-script entry that loads a second file',
      change: (i) => i.manifest.content_scripts[1].js.push('extra.js'),
      code: 'E_SCRIPT_UNPINNED',
    },
    {
      name: 'a style sheet injected by a content script',
      change: (i) => { i.manifest.content_scripts[0].css = ['page.css']; },
      code: 'E_SCRIPT_UNPINNED',
      message: /content_scripts\[0\]\.css/,
    },
    {
      name: 'an extra file beside the core',
      change: (i) => i.manifest.content_scripts[0].js.push('extra.js'),
      code: 'E_FIXER_ENTRY',
    },
    {
      name: 'the core listed before the bootstrap',
      change: (i) => i.manifest.content_scripts[0].js.reverse(),
      code: 'E_FIXER_ENTRY',
      message: /the bootstrap first/,
    },
    {
      name: 'the core without the bootstrap',
      change: (i) => { i.manifest.content_scripts[0].js = ['fixer.iife.js']; },
      code: 'E_FIXER_ENTRY',
    },
    {
      name: 'the core running later than document_start',
      change: (i) => { i.manifest.content_scripts[0].run_at = 'document_idle'; },
      code: 'E_FIXER_ENTRY',
      message: /run_at must be "document_start"/,
    },
    {
      name: 'two content scripts that load the core',
      change: (i) => i.manifest.content_scripts.push(structuredClone(i.manifest.content_scripts[0])),
      code: 'E_FIXER_ENTRY',
      message: /found 2/,
    },
    {
      name: 'no content script that loads the core',
      change: (i) => i.manifest.content_scripts.shift(),
      code: 'E_FIXER_ENTRY',
      message: /found 0/,
    },
    {
      name: 'a user script at a different run_at than the bootstrap file says',
      change: (i) => { i.manifest.content_scripts[1].run_at = 'document_start'; },
      code: 'E_USERSCRIPT_RUN_AT',
    },
    {
      name: 'one user script loaded by two content scripts',
      change: (i) => i.manifest.content_scripts.push(structuredClone(i.manifest.content_scripts[1])),
      code: 'E_CONTENT_SCRIPTS',
      message: /more than one content script/,
    },
    {
      name: 'no content_scripts key',
      change: (i) => { delete i.manifest.content_scripts; },
      code: 'E_CONTENT_SCRIPTS',
    },
    {
      name: 'a js value that is not an array',
      change: (i) => { i.manifest.content_scripts[1].js = SCRIPT_FILE; },
      code: 'E_CONTENT_SCRIPTS',
    },
    {
      name: 'stale rule data in the payload',
      change: (i) => rewritePackaged(i, (packaged) => { packaged.bundle.rules[0].selector = '#other'; }),
      code: 'E_RULES_HASH',
      message: /the bootstrap file pins rulesHash/,
    },
    {
      name: 'a rule added to the payload',
      change: (i) => rewritePackaged(i, (packaged) => packaged.bundle.rules.push({ id: 'late-rule' })),
      code: 'E_RULES_HASH',
    },
    {
      name: 'a payload built from another core',
      change: (i) => rewritePackaged(i, (packaged) => { packaged.build.coreHash = 'a'.repeat(64); }),
      code: 'E_PACKAGED_BUILD',
      message: new RegExp(`the folder is stale\\. Run: ${BUILD_COMMAND.replaceAll('.', '\\.')}`),
    },
    {
      name: 'a wider allowlist in the payload',
      change: (i) => rewritePackaged(i, (packaged) => packaged.allowlist.origins.push(SITE)),
      code: 'E_PACKAGED_ALLOWLIST',
    },
    {
      name: 'code after the packaged data',
      change: (i) => i.files.set(
        'bootstrap.generated.js',
        Buffer.concat([i.files.get('bootstrap.generated.js'), Buffer.from('globalThis.extra = 1;\n')]),
      ),
      code: 'E_PACKAGED_BOOTSTRAP',
      message: /plain JSON data/,
    },
    {
      name: 'an expression in place of the packaged data',
      change: (i) => i.files.set('bootstrap.generated.js', Buffer.from('globalThis.__A11Y_FIXER_BOOTSTRAP__ = (() => ({}))();\n')),
      code: 'E_PACKAGED_BOOTSTRAP',
    },
    {
      name: 'a packaged bootstrap assigned to another global',
      change: (i) => i.files.set('bootstrap.generated.js', Buffer.from('globalThis.other = {};\n')),
      code: 'E_PACKAGED_BOOTSTRAP',
      message: /single assignment statement/,
    },
    {
      // Still one statement to a script engine, but not the bytes the build
      // writes: the statement must end ";" and one newline.
      name: 'a packaged bootstrap that does not end as the build ends it',
      change: (i) => {
        const text = i.files.get('bootstrap.generated.js').toString('utf8');
        assert.ok(text.endsWith('};\n'));
        i.files.set('bootstrap.generated.js', Buffer.from(`${text.slice(0, -2)}\n\n`, 'utf8'));
      },
      code: 'E_PACKAGED_BOOTSTRAP',
      message: /single assignment statement/,
    },
    {
      name: 'a missing packaged bootstrap',
      change: (i) => i.files.delete('bootstrap.generated.js'),
      code: 'E_PACKAGED_BOOTSTRAP',
      message: /missing/,
    },
    {
      name: 'an extra key in the packaged bootstrap',
      change: (i) => rewritePackaged(i, (packaged) => { packaged.extra = true; }),
      code: 'E_PACKAGED_BOOTSTRAP',
    },
    {
      name: 'a packaged bootstrap for another adapter',
      change: (i) => rewritePackaged(i, (packaged) => { packaged.adapter = 'wkwebview'; }),
      code: 'E_PACKAGED_BOOTSTRAP',
      message: /"wkwebview"/,
    },
    {
      name: 'a bootstrap file whose rulesHash does not match its own bundle',
      change: (i) => i.bootstrap.bundle.rules.push({ id: 'late-rule' }),
      code: 'E_BOOTSTRAP_RULES_HASH',
      message: /Run: node scripts\/assemble\.mjs/,
    },
    {
      name: 'a core hash that is not a SHA-256',
      change: (i) => { i.bootstrap.build.coreHash = 'abc123'; },
      code: 'E_BOOTSTRAP_SHAPE',
    },
    {
      name: 'an upper-case hash',
      change: (i) => { i.bootstrap.build.rulesHash = i.bootstrap.build.rulesHash.toUpperCase(); },
      code: 'E_BOOTSTRAP_SHAPE',
    },
    {
      name: 'a user-script ID that leaves its directory',
      change: (i) => { i.bootstrap.userscripts[0].id = '../fixer'; },
      code: 'E_BOOTSTRAP_SHAPE',
      message: /plain file-name segment/,
    },
    {
      name: 'a repeated user-script ID',
      change: (i) => i.bootstrap.userscripts.push(structuredClone(i.bootstrap.userscripts[0])),
      code: 'E_BOOTSTRAP_SHAPE',
    },
    {
      name: 'an unknown runAt',
      change: (i) => { i.bootstrap.userscripts[0].runAt = 'document_body'; },
      code: 'E_BOOTSTRAP_SHAPE',
    },
    {
      name: 'a bootstrap file that is not an object',
      change: (i) => { i.bootstrap = []; },
      code: 'E_BOOTSTRAP_SHAPE',
    },
  ];

  for (const failure of failures) {
    test(`fails on ${failure.name}`, () => {
      const inputs = validInputs();
      failure.change(inputs);
      expectFinding(checkHashes(inputs), 'hashes', failure.code, failure.message);
    });
  }

  test('the stand-in hashes are what the shared format defines, computed by hand', () => {
    const inputs = validInputs();
    assert.equal(inputs.bootstrap.build.rulesHash, sha256(BUNDLE_CANONICAL));
    assert.equal(inputs.bootstrap.build.coreHash, sha256(inputs.files.get('fixer.iife.js')));
    assert.equal(sha256Hex(inputs.files.get('fixer.iife.js')), sha256(inputs.files.get('fixer.iife.js')));
  });

  test('canonical JSON sorts keys at every level, keeps array order, and writes no whitespace', () => {
    assert.equal(canonicalJson(BUNDLE), BUNDLE_CANONICAL);
    assert.equal(canonicalJson({ b: [3, { z: null, a: true }], a: 'x y', 10: 1, 9: 2 }), '{"10":1,"9":2,"a":"x y","b":[3,{"a":true,"z":null}]}');
    assert.throws(() => canonicalJson({ a: undefined }), TypeError);
    assert.throws(() => canonicalJson([Number.NaN]), TypeError);
  });

  test('canonical JSON agrees with the build on awkward values', () => {
    const values = [
      BUNDLE,
      { 'é': 'café', ' ': ' ', 'a"b': 'c\\d', nested: [[], {}, [{}]], number: -0.5, big: 1e21, zero: 0 },
      { __proto__: null, b: 1, a: 2 },
      JSON.parse('{"__proto__": {"x": 1}, "a": [1, 2, 3]}'),
      [],
      'text',
      null,
    ];
    for (const value of values) assert.equal(canonicalJson(value), buildCanonicalJson(value));
  });

  test('the packaged bootstrap is read as data and never run', () => {
    const inputs = validInputs();
    const parsed = parsePackagedBootstrap(inputs.files.get('bootstrap.generated.js').toString('utf8'));
    assert.equal(parsed.ok, true);
    assert.deepEqual(parsed.value, inputs.packaged);
    globalThis.__checkRan = false;
    const hostile = parsePackagedBootstrap('globalThis.__A11Y_FIXER_BOOTSTRAP__ = (globalThis.__checkRan = true, {});\n');
    assert.equal(hostile.ok, false);
    assert.equal(globalThis.__checkRan, false);
    delete globalThis.__checkRan;
  });

  // JSON.parse reads a number too large for a double as Infinity, which the
  // canonical JSON cannot write. That is a finding, never an exception.
  const OVERFLOW = JSON.parse('1e999');

  test('a number JSON cannot represent in the bootstrap file is a finding, wherever it sits', () => {
    assert.equal(OVERFLOW, Number.POSITIVE_INFINITY);
    const places = [
      [(i) => { i.bootstrap.bundle.rules[0].expectedMatches = OVERFLOW; }, /^bootstrap\.bundle\.rules\[0\]\.expectedMatches holds a value JSON cannot represent/],
      [(i) => { i.bootstrap.bundle.version = -OVERFLOW; }, /^bootstrap\.bundle\.version holds/],
      [(i) => { i.bootstrap.allowlist.origins.push(OVERFLOW); }, /^bootstrap\.allowlist\.origins\[1\] holds/],
      [(i) => { i.bootstrap.build.extra = OVERFLOW; }, /^bootstrap\.build\.extra holds/],
      [(i) => { i.bootstrap.userscripts[0].scope.pathname = OVERFLOW; }, /^bootstrap\.userscripts\[0\]\.scope\.pathname holds/],
      [(i) => { i.bootstrap.version = OVERFLOW; }, /^bootstrap\.version holds/],
    ];
    for (const [change, message] of places) {
      const inputs = validInputs();
      change(inputs);
      let findings;
      assert.doesNotThrow(() => { findings = runAll(inputs); });
      expectFinding(findings, 'hashes', 'E_BOOTSTRAP_SHAPE', message);
    }
  });

  test('a number JSON cannot represent in the packaged bootstrap is a finding', () => {
    const inputs = validInputs();
    const text = inputs.files.get('bootstrap.generated.js').toString('utf8');
    const planted = text.replace('"expectedMatches": 1', '"expectedMatches": 1e999');
    assert.notEqual(planted, text);
    inputs.files.set('bootstrap.generated.js', Buffer.from(planted, 'utf8'));
    let findings;
    assert.doesNotThrow(() => { findings = checkHashes(inputs); });
    expectFinding(findings, 'hashes', 'E_PACKAGED_BOOTSTRAP', /^bootstrap\.generated\.js\.bundle\.rules\[0\]\.expectedMatches holds a value JSON cannot represent/);
    assert.equal(findings.length, 1);
  });

  test('a number JSON cannot represent in the manifest or the allowlist is a finding', () => {
    const changes = [
      (i) => { i.manifest.content_scripts[0].js.push(OVERFLOW); },
      (i) => { i.manifest.permissions.push(OVERFLOW); },
      (i) => { i.manifest.background.service_worker = OVERFLOW; },
      (i) => { i.manifest.manifest_version = OVERFLOW; },
      (i) => { i.allowlist.origins.push(OVERFLOW); },
      (i) => { i.allowlist.version = OVERFLOW; },
      (i) => { i.rulePacks['synthetic.rules.json'].rules[0].expectedMatches = OVERFLOW; },
    ];
    for (const [index, change] of changes.entries()) {
      const inputs = validInputs();
      change(inputs);
      let findings;
      assert.doesNotThrow(() => { findings = runAll(inputs); }, `change ${index}`);
      assert.notDeepEqual(findings, [], `change ${index}`);
    }
  });

  test('finds the first value JSON cannot represent, by its path', () => {
    assert.equal(findUnrepresentable({ a: [1, 'x', null, true, { b: 0.5 }] }, 'doc'), null);
    assert.equal(findUnrepresentable({ a: [1, { b: OVERFLOW }] }, 'doc'), 'doc.a[1].b');
    assert.equal(findUnrepresentable([Number.NaN], 'doc'), 'doc[0]');
    assert.equal(findUnrepresentable({ a: undefined }, 'doc'), 'doc.a');
    assert.equal(findUnrepresentable(undefined, 'doc'), 'doc');
  });
});

// One user script used to have two hashes in two files: the event carried the
// digest the script embeds, and the shared bootstrap file only the SHA-256 of
// the file. The bootstrap file now pins both, and this check holds the event
// hash to the packaged bytes.
describe('check 3, continued: the event hash the bootstrap file pins for a user script', () => {
  // A stand-in script stamped the way the core build stamps a real one,
  // worked out here by hand: hashed with 64 zeros where the digest goes.
  const ZEROS = '0'.repeat(64);
  const UNSTAMPED = `(() => { /* stand-in user script, reporting hash ${ZEROS} */ })();\n`;
  const DIGEST = sha256(Buffer.from(UNSTAMPED, 'utf8'));
  const STAMPED = Buffer.from(UNSTAMPED.replace(ZEROS, DIGEST), 'utf8');

  // Inputs whose packaged user script is the stamped one, with the bootstrap
  // file pinning `eventHash` and the build's record showing it.
  const stamped = (eventHash = DIGEST) => {
    const inputs = validInputs();
    inputs.files.set(SCRIPT_FILE, STAMPED);
    inputs.bootstrap.userscripts[0].hash = sha256(STAMPED);
    inputs.bootstrap.userscripts[0].eventHash = eventHash;
    return inputs;
  };
  const sealedWith = (inputs, eventHash) =>
    rewriteBuildInfo(sealPayload(inputs), (info) => {
      info.userscripts[0].eventHash = eventHash;
    });

  test('digestCarried finds the digest a stamped file holds of itself, and nothing in a plain file', () => {
    assert.notEqual(DIGEST, sha256(STAMPED), 'the event hash is not the SHA-256 of the file');
    assert.equal(digestCarried(STAMPED), DIGEST);
    assert.equal(digestCarried(Buffer.from('(() => { /* stand-in user script */ })();\n')), null);
    assert.equal(digestCarried(Buffer.from(`const hash = "${DIGEST}";\n`)), null, 'a file that only mentions a digest');
    assert.equal(digestCarried(Buffer.concat([STAMPED, Buffer.from('// edited\n')])), null, 'an edited bundle');
    assert.equal(digestCarried(Buffer.concat([STAMPED, Buffer.from(`// ${DIGEST}\n`)])), null, 'the digest twice');
  });

  test('passes when the pinned event hash is the digest the packaged file carries', () => {
    const inputs = stamped();
    assert.deepEqual(checkHashes(inputs), []);
    assert.deepEqual(checkFiles({ files: sealedWith(inputs, DIGEST), bootstrap: inputs.bootstrap }), []);
  });


  test('a bootstrap file written before the key existed is still read', () => {
    const inputs = validInputs();
    assert.equal(Object.hasOwn(inputs.bootstrap.userscripts[0], 'eventHash'), false);
    assert.deepEqual(runAll(inputs), []);
  });

  const failures = [
    {
      name: 'the SHA-256 of a stamped file pinned as its event hash',
      inputs: () => stamped(sha256(STAMPED)),
      message: new RegExp(`^the bootstrap file pins eventHash ${sha256(STAMPED)} for userscripts/promo-focus\\.iife\\.js, but the file carries the digest ${DIGEST}`),
    },
    {
      name: 'another digest pinned as the event hash',
      inputs: () => stamped('c'.repeat(64)),
      message: /but the file carries the digest [0-9a-f]{64}: an event from this script would not match the bootstrap file/,
    },
    {
      name: 'a digest pinned for a file that carries none',
      inputs: () => {
        const inputs = validInputs();
        inputs.bootstrap.userscripts[0].eventHash = DIGEST;
        return inputs;
      },
      message: /but the file carries no digest of its own, so it reports none/,
    },
    // D-011 N5. A file edited after the build, with every record updated to
    // its new SHA-256, used to pass: that is a value no event carries.
    {
      name: 'the SHA-256 of a file that carries no digest pinned as its event hash',
      inputs: () => {
        const inputs = validInputs();
        inputs.bootstrap.userscripts[0].eventHash = inputs.bootstrap.userscripts[0].hash;
        return inputs;
      },
      message: /^the bootstrap file pins eventHash [0-9a-f]{64} for userscripts\/promo-focus\.iife\.js, but the file carries no digest of its own, so it reports none/,
    },
    {
      name: 'a stamped file edited after the build, with its new SHA-256 pinned as both hashes',
      inputs: () => {
        const inputs = stamped();
        const edited = Buffer.concat([STAMPED, Buffer.from('// edited after the build\n')]);
        inputs.files.set(SCRIPT_FILE, edited);
        inputs.bootstrap.userscripts[0].hash = sha256(edited);
        inputs.bootstrap.userscripts[0].eventHash = sha256(edited);
        return inputs;
      },
      message: /but the file carries no digest of its own, so it reports none/,
    },
  ];
  for (const failure of failures) {
    test(`fails on ${failure.name}`, () => {
      const findings = checkHashes(failure.inputs());
      expectFinding(findings, 'hashes', 'E_USERSCRIPT_EVENT_HASH', failure.message);
      assert.ok(findings.find((entry) => entry.code === 'E_USERSCRIPT_EVENT_HASH').message.includes(ASSEMBLE_COMMAND));
    });
  }

  test('an eventHash that is not a SHA-256 is a shape finding', () => {
    for (const value of ['abc', 'C'.repeat(64), 42, null, '']) {
      const findings = checkHashes(stamped(value));
      expectFinding(findings, 'hashes', 'E_BOOTSTRAP_SHAPE', /^bootstrap\.userscripts\[0\]\.eventHash must be 64 lowercase hex characters \(SHA-256\)/);
    }
  });

  test('the record a person reads the event hash from must show the pinned value', () => {
    const inputs = stamped();
    for (const shown of [null, sha256(STAMPED), 'c'.repeat(64)]) {
      const findings = checkFiles({ files: sealedWith(inputs, shown), bootstrap: inputs.bootstrap });
      expectFinding(
        findings,
        'files',
        'E_BUILD_INFO_BOOTSTRAP',
        new RegExp(`build-info\\.json userscripts records the event hash of "promo-focus" as .* but the bootstrap file pins eventHash "${DIGEST}"`),
      );
    }
  });
});

describe('check 3, continued: the bootstrap file is current with the rule packs', () => {
  test('passes when the packs hold the rules of the bootstrap file, by a hash computed by hand', () => {
    const inputs = validInputs();
    assert.equal(inputs.bootstrap.build.rulesHash, sha256(BUNDLE_CANONICAL));
    assert.deepEqual(checkRuleSources({ bootstrap: inputs.bootstrap, packs: packsOf(inputs) }), []);
  });

  const stale = [
    ['a rule edited in its pack', (packs) => { packs[0].data.rules[0].selector = '#edited'; }],
    ['a rule removed from its pack', (packs) => { packs[0].data.rules.pop(); }],
    ['a rule added to its pack', (packs) => { packs[0].data.rules.push({ id: 'late-rule', selector: '#late' }); }],
    ['a second pack', (packs) => { packs.push({ name: 'zz.rules.json', data: { version: 1, rules: [{ id: 'late-rule' }] } }); }],
    ['an accessible name changed in a rule', (packs) => { packs[0].data.rules[0].patch = { 'aria-label': 'Edited' }; }],
  ];

  for (const [name, change] of stale) {
    test(`fails on ${name} that the bootstrap file does not carry`, () => {
      const inputs = validInputs();
      const packs = packsOf(inputs);
      change(packs);
      const findings = checkRuleSources({ bootstrap: inputs.bootstrap, packs });
      assert.equal(findings.length, 1);
      expectFinding(findings, 'hashes', 'E_RULES_STALE', /hash to [0-9a-f]{64} but the bootstrap file pins rulesHash [0-9a-f]{64}: .*Run: node scripts\/assemble\.mjs$/);
      assert.ok(findings[0].message.endsWith(`Run: ${ASSEMBLE_COMMAND}`));
    });
  }

  test('reads the packs in name order and the rules in file order, as the shared format says', () => {
    const first = { id: 'a-rule', selector: '#a' };
    const second = { id: 'b-rule', selector: '#b' };
    const third = { id: 'c-rule', selector: '#c' };
    // Written by hand: the bundle of [first, second, third], keys sorted.
    const canonical =
      '{"rules":[{"id":"a-rule","selector":"#a"},{"id":"b-rule","selector":"#b"},{"id":"c-rule","selector":"#c"}],"version":1}';
    const bootstrap = { build: { rulesHash: sha256(canonical) } };
    const inOrder = [
      { name: 'a.rules.json', data: { version: 1, rules: [first, second] } },
      { name: 'b.rules.json', data: { version: 1, rules: [third] } },
    ];
    assert.deepEqual(checkRuleSources({ bootstrap, packs: inOrder }), []);
    // The order the caller hands them over in does not matter; the names do.
    assert.deepEqual(checkRuleSources({ bootstrap, packs: [...inOrder].reverse() }), []);
    const renamed = [
      { name: 'z.rules.json', data: { version: 1, rules: [first, second] } },
      { name: 'b.rules.json', data: { version: 1, rules: [third] } },
    ];
    expectFinding(checkRuleSources({ bootstrap, packs: renamed }), 'hashes', 'E_RULES_STALE', /\(b\.rules\.json, z\.rules\.json\)/);
    const swapped = [{ name: 'a.rules.json', data: { version: 1, rules: [second, first, third] } }];
    expectFinding(checkRuleSources({ bootstrap, packs: swapped }), 'hashes', 'E_RULES_STALE');
  });

  test('a key order or white space change in a pack is not a difference', () => {
    const inputs = validInputs();
    const rule = inputs.rulePacks['synthetic.rules.json'].rules[0];
    const reordered = Object.fromEntries(Object.entries(rule).reverse());
    assert.notDeepEqual(Object.keys(reordered), Object.keys(rule));
    const packs = [{ name: 'synthetic.rules.json', data: { rules: [reordered], version: 1 } }];
    assert.deepEqual(checkRuleSources({ bootstrap: inputs.bootstrap, packs }), []);
  });

  test('fails when there is no pack, or a pack is not one', () => {
    const inputs = validInputs();
    expectFinding(checkRuleSources({ bootstrap: inputs.bootstrap, packs: [] }), 'hashes', 'E_RULES_SOURCE', /holds no \*\.rules\.json file/);
    for (const data of [[], null, { version: 1 }, { version: 1, rules: {} }, 'rules']) {
      const findings = checkRuleSources({ bootstrap: inputs.bootstrap, packs: [{ name: 'odd.rules.json', data }] });
      expectFinding(findings, 'hashes', 'E_RULES_SOURCE', /^odd\.rules\.json must be an object with a rules array/);
    }
  });

  test('leaves a bootstrap file with no rules hash to the hashes check', () => {
    const inputs = validInputs();
    assert.deepEqual(checkRuleSources({ bootstrap: [], packs: packsOf(inputs) }), []);
    expectFinding(checkHashes({ ...inputs, bootstrap: [] }), 'hashes', 'E_BOOTSTRAP_SHAPE');
  });
});

describe('which folder the caller meant to build', () => {
  const listed = (inputs) => inputs.bootstrap.userscripts.map((script) => ({ id: script.id, packaged: inputs.files.has(SCRIPT_FILE) }));

  test('with no expectation, a folder with user scripts and one without both pass', () => {
    const on = validInputs();
    const off = withoutUserscript(validInputs());
    assert.deepEqual(checkUserscriptExpectation({ expected: undefined, userscripts: listed(on), files: on.files }), []);
    assert.deepEqual(checkUserscriptExpectation({ expected: undefined, userscripts: listed(off), files: off.files }), []);
  });

  test('"packaged" fails on a folder built with user scripts off', () => {
    const on = validInputs();
    assert.deepEqual(checkUserscriptExpectation({ expected: 'packaged', userscripts: listed(on), files: on.files }), []);
    const off = withoutUserscript(validInputs());
    const findings = checkUserscriptExpectation({ expected: 'packaged', userscripts: listed(off), files: off.files });
    expectFinding(findings, 'hashes', 'E_USERSCRIPTS_NOT_PACKAGED', /does not hold promo-focus, which the bootstrap file lists\. Run: \.\/browser-adapters\/safari\/build\.sh$/);
  });

  test('"none" fails on a folder that packages a user script', () => {
    const off = withoutUserscript(validInputs());
    assert.deepEqual(checkUserscriptExpectation({ expected: 'none', userscripts: listed(off), files: off.files }), []);
    const on = validInputs();
    const findings = checkUserscriptExpectation({ expected: 'none', userscripts: listed(on), files: on.files });
    expectFinding(findings, 'hashes', 'E_USERSCRIPTS_PACKAGED', /holds userscripts\/promo-focus\.iife\.js\. Run: \.\/browser-adapters\/safari\/build\.sh --no-userscripts$/);
  });

  test('"packaged" passes when the bootstrap file lists no user script at all', () => {
    const inputs = withoutUserscript(validInputs());
    assert.deepEqual(checkUserscriptExpectation({ expected: 'packaged', userscripts: [], files: inputs.files }), []);
  });
});

// --- check 4: files ---------------------------------------------------------------------

describe('check 4: the folder holds the files the build recorded, and nothing else', () => {
  const sealed = (change) => {
    const inputs = validInputs();
    const files = sealPayload(inputs);
    change?.(files, inputs);
    return { files, bootstrap: inputs.bootstrap };
  };
  const edited = (bytes) => Buffer.concat([bytes, Buffer.from('/* edited */\n', 'utf8')]);

  test('passes a sealed payload, with user scripts and without', () => {
    assert.deepEqual(checkFiles(sealed()), []);
    const off = withoutUserscript(validInputs());
    assert.deepEqual(checkFiles({ files: sealPayload(off), bootstrap: off.bootstrap }), []);
  });

  const failures = [
    {
      name: 'a service worker replaced after the build',
      change: (files) => files.set('service-worker.js', Buffer.from('/* another worker */\n')),
      code: 'E_FILE_HASH',
      message: /^service-worker\.js is 21 bytes and hashes to [0-9a-f]{64}, but the build recorded 22 bytes and [0-9a-f]{64}: the file changed after the build/,
    },
    {
      name: 'a diagnostics page replaced after the build',
      change: (files) => files.set('diagnostics.html', edited(files.get('diagnostics.html'))),
      code: 'E_FILE_HASH',
      message: /^diagnostics\.html is /,
    },
    {
      name: 'a file changed without changing its length',
      change: (files) => files.set('service-worker.js', Buffer.from('/* stand-in w0rker */\n')),
      code: 'E_FILE_HASH',
      message: /^service-worker\.js is 22 bytes .* recorded 22 bytes/,
    },
    {
      // The hash is right and the length is not: the record does not
      // describe this file, whichever of the two is wrong.
      name: 'a record with the wrong length for a file',
      change: (files) => rewriteBuildInfo(files, (info) => { info.files[0].bytes += 1; }),
      code: 'E_FILE_HASH',
      message: /^bootstrap\.generated\.js is \d+ bytes and hashes to ([0-9a-f]{64}), but the build recorded \d+ bytes and \1: /,
    },
    {
      name: 'a manifest edited after the build',
      change: (files) => {
        const manifest = JSON.parse(files.get('manifest.json').toString('utf8'));
        manifest.permissions.push('tabs');
        files.set('manifest.json', renderJsonFile(manifest));
      },
      code: 'E_FILE_HASH',
      message: /^manifest\.json is /,
    },
    {
      name: 'the packaged rule data edited after the build',
      change: (files) => files.set('bootstrap.generated.js', edited(files.get('bootstrap.generated.js'))),
      code: 'E_FILE_HASH',
    },
    {
      name: 'a file the build did not write',
      change: (files) => files.set('other.js', Buffer.from('/* not from the build */\n')),
      code: 'E_FILE_UNLISTED',
      message: /^other\.js is in the payload but build-info\.json does not list it: the build did not write it\. Delete it by hand/,
    },
    {
      name: 'a file the build did not write, in a subfolder',
      change: (files) => files.set('_metadata/verified_contents.json', Buffer.from('{}\n')),
      code: 'E_FILE_UNLISTED',
      message: /^_metadata\/verified_contents\.json/,
    },
    {
      name: 'Finder metadata left in the folder',
      change: (files) => files.set('.DS_Store', Buffer.from([0, 0, 0, 1])),
      code: 'E_FILE_UNLISTED',
      message: /^\.DS_Store is in the payload/,
    },
    {
      name: 'a partial file left by an interrupted build',
      change: (files) => files.set('fixer.iife.js.partial-4242', Buffer.from('(() => {')),
      code: 'E_FILE_UNLISTED',
    },
    {
      name: 'a recorded file that is gone',
      change: (files) => files.delete('diagnostics.html'),
      code: 'E_FILE_MISSING',
      message: /^diagnostics\.html is listed in build-info\.json but is missing from the payload/,
    },
    {
      name: 'no record at all',
      change: (files) => files.delete('build-info.json'),
      code: 'E_BUILD_INFO_MISSING',
      message: /Run: \.\/browser-adapters\/safari\/build\.sh$/,
    },
    {
      name: 'a record that is not JSON',
      change: (files) => files.set('build-info.json', Buffer.from('{ "version": 1,\n')),
      code: 'E_BUILD_INFO_SHAPE',
      message: /not valid JSON/,
    },
    {
      name: 'a record that is not an object',
      change: (files) => files.set('build-info.json', Buffer.from('[]\n')),
      code: 'E_BUILD_INFO_SHAPE',
    },
    {
      name: 'a record with no file list',
      change: (files) => rewriteBuildInfo(files, (info) => { delete info.files; }),
      code: 'E_BUILD_INFO_SHAPE',
      message: /must hold a files array/,
    },
    {
      name: 'a record that lists a path outside the folder',
      change: (files) => rewriteBuildInfo(files, (info) => { info.files[0].path = '../elsewhere.js'; }),
      code: 'E_BUILD_INFO_SHAPE',
      message: /files\[0\]\.path must be a relative path inside the folder/,
    },
    {
      name: 'a record that lists an absolute path',
      change: (files) => rewriteBuildInfo(files, (info) => { info.files[0].path = '/etc/hosts'; }),
      code: 'E_BUILD_INFO_SHAPE',
    },
    {
      name: 'a record that lists itself',
      change: (files) => rewriteBuildInfo(files, (info) => info.files.push({ path: 'build-info.json', sha256: 'a'.repeat(64), bytes: 1 })),
      code: 'E_BUILD_INFO_SHAPE',
    },
    {
      name: 'a record that lists one file twice',
      change: (files) => rewriteBuildInfo(files, (info) => info.files.push(structuredClone(info.files[0]))),
      code: 'E_BUILD_INFO_SHAPE',
      message: /repeats/,
    },
    {
      name: 'a record with a hash that is not a SHA-256',
      change: (files) => rewriteBuildInfo(files, (info) => { info.files[0].sha256 = 'abc123'; }),
      code: 'E_BUILD_INFO_SHAPE',
    },
    {
      name: 'a record with a length that is not a number',
      change: (files) => rewriteBuildInfo(files, (info) => { info.files[0].bytes = '10'; }),
      code: 'E_BUILD_INFO_SHAPE',
    },
    {
      name: 'a record whose adapter hash was changed',
      change: (files) => rewriteBuildInfo(files, (info) => { info.adapterHash = '0'.repeat(64); }),
      code: 'E_ADAPTER_HASH',
      message: /says adapterHash "0{64}" but its own file list hashes to [0-9a-f]{64}/,
    },
    {
      name: 'a record with no adapter hash',
      change: (files) => rewriteBuildInfo(files, (info) => { delete info.adapterHash; }),
      code: 'E_ADAPTER_HASH',
    },
    {
      // The file list is rewritten to match the replaced file, and the one
      // hash over the list is left as the build wrote it.
      name: 'a file replaced and its entry in the record rewritten to match',
      change: (files) => {
        const bytes = Buffer.from('/* another worker */\n');
        files.set('service-worker.js', bytes);
        rewriteBuildInfo(files, (info) => {
          const entry = info.files.find((item) => item.path === 'service-worker.js');
          entry.sha256 = sha256(bytes);
          entry.bytes = bytes.length;
        });
      },
      code: 'E_ADAPTER_HASH',
    },
    {
      name: 'a record whose core hash was changed',
      change: (files) => rewriteBuildInfo(files, (info) => { info.bootstrap.coreHash = 'f'.repeat(64); }),
      code: 'E_BUILD_INFO_BOOTSTRAP',
      message: /records coreHash "f{64}" but the bootstrap file says "[0-9a-f]{64}": the folder is stale/,
    },
    {
      name: 'a record whose rules hash was changed',
      change: (files) => rewriteBuildInfo(files, (info) => { info.bootstrap.rulesHash = 'f'.repeat(64); }),
      code: 'E_BUILD_INFO_BOOTSTRAP',
      message: /records rulesHash/,
    },
    {
      name: 'a record with no bootstrap hashes',
      change: (files) => rewriteBuildInfo(files, (info) => { delete info.bootstrap; }),
      code: 'E_BUILD_INFO_BOOTSTRAP',
    },
    {
      name: 'a record that leaves out a packaged user script',
      change: (files) => rewriteBuildInfo(files, (info) => { info.bootstrap.userscripts = []; }),
      code: 'E_BUILD_INFO_BOOTSTRAP',
      message: /records the user scripts \[\] but lists the files of \["promo-focus"\]/,
    },
    {
      name: 'a record that names a user script it does not list',
      change: (files) => rewriteBuildInfo(files, (info) => info.bootstrap.userscripts.push({ id: 'other', hash: 'a'.repeat(64) })),
      code: 'E_BUILD_INFO_BOOTSTRAP',
    },
    {
      name: 'a record with another hash for a user script',
      change: (files) => rewriteBuildInfo(files, (info) => { info.bootstrap.userscripts[0].hash = 'a'.repeat(64); }),
      code: 'E_BUILD_INFO_BOOTSTRAP',
      message: /bootstrap\.userscripts records user script "promo-focus" as "a{64}" but lists its file as [0-9a-f]{64}/,
    },
    {
      name: 'a record whose top-level list of user scripts has another hash',
      change: (files) => rewriteBuildInfo(files, (info) => { info.userscripts[0].hash = 'a'.repeat(64); }),
      code: 'E_BUILD_INFO_BOOTSTRAP',
      message: /build-info\.json userscripts records user script "promo-focus" as "a{64}"/,
    },
    {
      name: 'a record whose top-level list of user scripts leaves one out',
      change: (files) => rewriteBuildInfo(files, (info) => { info.userscripts = []; }),
      code: 'E_BUILD_INFO_BOOTSTRAP',
      message: /build-info\.json userscripts records the user scripts \[\] but lists the files of \["promo-focus"\]/,
    },
    {
      name: 'a record whose top-level list of user scripts is not a list',
      change: (files) => rewriteBuildInfo(files, (info) => { info.userscripts = null; }),
      code: 'E_BUILD_INFO_BOOTSTRAP',
    },
    {
      name: 'a record that says --no-userscripts and lists a user script',
      change: (files) => rewriteBuildInfo(files, (info) => { info.options.noUserscripts = true; }),
      code: 'E_BUILD_INFO_BOOTSTRAP',
      message: /says the folder was built with --no-userscripts but lists the user-script files of \["promo-focus"\]/,
    },
    {
      name: 'a record written for Chrome',
      change: (files) => rewriteBuildInfo(files, (info) => { info.target = 'chrome'; }),
      code: 'E_BUILD_INFO_TARGET',
      message: /target "chrome"/,
    },
    {
      name: 'a record from another generator',
      change: (files) => rewriteBuildInfo(files, (info) => { info.generator = 'by hand'; }),
      code: 'E_BUILD_INFO_TARGET',
    },
    {
      name: 'a record that holds a number JSON cannot represent',
      change: (files) => files.set('build-info.json', Buffer.from(files.get('build-info.json').toString('utf8').replace('"version": 1', '"version": 1e999'))),
      code: 'E_BUILD_INFO_SHAPE',
      message: /^build-info\.json\.version holds a value JSON cannot represent/,
    },
  ];

  for (const failure of failures) {
    test(`fails on ${failure.name}`, () => {
      const inputs = sealed(failure.change);
      let findings;
      assert.doesNotThrow(() => { findings = checkFiles(inputs); });
      expectFinding(findings, 'files', failure.code, failure.message);
    });
  }

  test('a folder left stale by a new bootstrap file fails on the record alone', () => {
    const inputs = sealed();
    inputs.bootstrap.build.rulesHash = 'e'.repeat(64);
    const findings = checkFiles(inputs);
    assert.deepEqual(findings.map((entry) => entry.code), ['E_BUILD_INFO_BOOTSTRAP']);
    assert.match(findings[0].message, /the folder is stale\. Run: \.\/browser-adapters\/safari\/build\.sh$/);
  });

  test('a folder built with user scripts on that lacks one the bootstrap file now lists is stale', () => {
    // What is left when the bootstrap file was assembled with no user script,
    // the folder was built from it, and the bootstrap file was then assembled
    // again with them: both hashes still match, and the folder has no script.
    const inputs = withoutUserscript(validInputs());
    inputs.noUserscripts = false;
    const findings = checkFiles({ files: sealPayload(inputs), bootstrap: inputs.bootstrap });
    assert.deepEqual(findings.map((entry) => `${entry.check} ${entry.code}`), ['files E_USERSCRIPTS_STALE']);
    assert.match(findings[0].message, /does not hold promo-focus, which the bootstrap file lists now: .*Run: \.\/browser-adapters\/safari\/build\.sh$/);
    // Built that way on purpose, the same folder passes.
    assert.deepEqual(runAll(withoutUserscript(validInputs())), []);
    // And so does a folder with user scripts on when the bootstrap file lists none.
    const none = withoutUserscript(validInputs());
    none.noUserscripts = false;
    none.bootstrap.userscripts = [];
    assert.deepEqual(runAll(none), []);
  });

  test('a record written before the build recorded its options still passes, with or without user scripts', () => {
    for (const inputs of [validInputs(), withoutUserscript(validInputs())]) {
      const files = rewriteBuildInfo(sealPayload(inputs), (info) => {
        delete info.options;
        delete info.userscripts;
      });
      assert.deepEqual(checkFiles({ files, bootstrap: inputs.bootstrap }), []);
    }
  });

  test('reports anything that is not a regular file', () => {
    const inputs = sealed();
    const findings = checkFiles({ ...inputs, others: ['link.js', 'userscripts/pipe'] });
    assert.deepEqual(findings.map((entry) => entry.code), ['E_FILE_KIND', 'E_FILE_KIND']);
    assert.match(findings[1].message, /^userscripts\/pipe is a symbolic link or a special file/);
  });

  test('the stand-in record is the one the build writes, with its hash computed by hand', async () => {
    // The real build, on stand-in inputs: its record must pass, and the
    // helper that seals a stand-in payload must compute the same adapterHash.
    const dir = await scratch('files-real');
    const core = await writeCoreDist(dir);
    const out = path.join(dir, 'dist', 'safari');
    await mkdir(path.dirname(out), { recursive: true });
    await build({ target: 'safari', bootstrap: core.bootstrap, coreDist: core.coreDist, out });
    const files = new Map();
    for (const entry of await readdir(out, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const absolute = path.join(entry.parentPath, entry.name);
      files.set(path.relative(out, absolute).split(path.sep).join('/'), await readFile(absolute));
    }
    assert.ok(files.has('service-worker.js') && files.has(SCRIPT_FILE) && files.has('build-info.json'));
    assert.deepEqual(checkFiles({ files, bootstrap: core.inputs.bootstrap }), []);
    const built = JSON.parse(files.get('build-info.json').toString('utf8'));
    const resealed = JSON.parse(sealPayload({ files, bootstrap: core.inputs.bootstrap }).get('build-info.json').toString('utf8'));
    assert.equal(resealed.adapterHash, built.adapterHash);
    assert.deepEqual(resealed.files, built.files);
    for (const key of ['generator', 'target', 'adapter']) assert.equal(resealed[key], built[key]);
    for (const key of ['coreHash', 'rulesHash']) assert.equal(resealed.bootstrap[key], built.bootstrap[key]);
    // The two fields the stale-folder finding rests on, as the build writes them.
    assert.deepEqual(built.options, { noUserscripts: false });
    assert.deepEqual(built.userscripts.map((script) => ({ id: script.id, hash: script.hash })), resealed.bootstrap.userscripts);
    assert.deepEqual(
      resealed.bootstrap.userscripts,
      built.bootstrap.userscripts.map((script) => ({ id: script.id, hash: script.hash })),
    );
  });
});

// --- check 5: keys Safari rejects or ignores ------------------------------------------

describe(`check 5: none of the known keys Safari ${SAFARI_TARGET_VERSION} rejects or ignores`, () => {
  const failures = [
    {
      rule: 'manifest-version',
      name: 'Manifest V2',
      change: (m) => { m.manifest_version = 2; },
      message: /manifest_version is 2/,
    },
    {
      rule: 'update-url',
      name: 'update_url',
      change: (m) => { m.update_url = 'updates.xml'; },
      message: /update_url is present/,
    },
    {
      rule: 'content-script-globs',
      name: 'include_globs',
      change: (m) => { m.content_scripts[0].include_globs = ['*odds*']; },
      message: /content_scripts\[0\]\.include_globs/,
    },
    {
      rule: 'content-script-globs',
      name: 'exclude_globs',
      change: (m) => { m.content_scripts[1].exclude_globs = ['*private*']; },
      message: /content_scripts\[1\]\.exclude_globs/,
    },
    {
      rule: 'pattern-port',
      name: 'a port in host_permissions',
      change: (m) => { m.host_permissions = ['http://127.0.0.1:41731/*']; },
      message: /manifest\.host_permissions\[0\] holds "http:\/\/127\.0\.0\.1:41731\/\*"; Safari refuses a port/,
    },
    {
      rule: 'pattern-port',
      name: 'a port in a content script match',
      change: (m) => { m.content_scripts[1].matches = ['http://127.0.0.1:41731/*']; },
      message: /content_scripts\[1\]\.matches\[0\]/,
    },
    {
      rule: 'pattern-port',
      name: 'a port after an IPv6 literal',
      change: (m) => { m.host_permissions.push('http://[::1]:8080/*'); },
      message: /\[::1\]:8080/,
    },
    {
      rule: 'pattern-scheme',
      name: 'a file pattern',
      change: (m) => { m.host_permissions.push('file:///*'); },
      message: /Safari ignores the file scheme/,
    },
    {
      rule: 'pattern-scheme',
      name: 'a scheme other than http and https',
      change: (m) => { m.host_permissions.push('ftp://sportsbook.example/*'); },
      message: /http and https only/,
    },
    {
      rule: 'background-persistent',
      name: 'a persistent background',
      change: (m) => { m.background = { scripts: ['background.js'], persistent: true }; },
      message: /background\.persistent is true/,
    },
    {
      rule: 'background-ambiguous',
      name: 'a service worker beside background.scripts',
      change: (m) => { m.background.scripts = ['background.js']; },
      message: /run background\.scripts/,
    },
    {
      rule: 'background-ambiguous',
      name: 'a service worker beside background.page',
      change: (m) => { m.background.page = 'background.html'; },
      message: /run background\.page/,
    },
    {
      rule: 'browser-specific-settings',
      name: 'gecko settings',
      change: (m) => { m.browser_specific_settings.gecko = { id: 'fixer@a11y-harness.example' }; },
      message: /browser_specific_settings\.gecko/,
    },
    {
      rule: 'browser-specific-settings',
      name: 'an unsupported Safari setting',
      change: (m) => { m.browser_specific_settings.safari.id = 'fixer'; },
      message: /browser_specific_settings\.safari\.id/,
    },
    {
      rule: 'browser-specific-settings',
      name: 'Safari settings that are not an object',
      change: (m) => { m.browser_specific_settings.safari = '16.4'; },
      message: /must be an object/,
    },
    {
      rule: 'safari-version-range',
      name: 'a minimum version above the installed Safari',
      change: (m) => { m.browser_specific_settings.safari.strict_min_version = '28.0'; },
      message: /strict_min_version is "28\.0", which excludes the installed Safari 27\.2/,
    },
    {
      rule: 'safari-version-range',
      name: 'a minimum version one minor release above the installed Safari',
      change: (m) => { m.browser_specific_settings.safari.strict_min_version = '27.3'; },
      message: /excludes the installed Safari/,
    },
    {
      rule: 'safari-version-range',
      name: 'a maximum version below the installed Safari',
      change: (m) => { m.browser_specific_settings.safari.strict_max_version = '26.4'; },
      message: /strict_max_version is "26\.4", which excludes/,
    },
    {
      rule: 'safari-version-range',
      name: 'a version that is not a number',
      change: (m) => { m.browser_specific_settings.safari.strict_min_version = 'latest'; },
      message: /not a dotted version number/,
    },
  ];

  for (const failure of failures) {
    test(`fails on ${failure.name}`, () => {
      const { manifest } = validInputs();
      failure.change(manifest);
      const code = `E_SAFARI_${failure.rule.toUpperCase().replaceAll('-', '_')}`;
      expectFinding(checkSafariKeys(manifest), 'safari-keys', code, failure.message);
    });
  }

  test('every rule has a failing case above and cites the D-005 result', () => {
    const covered = [...new Set(failures.map((failure) => failure.rule))].sort();
    assert.deepEqual(covered, SAFARI_RULES.map((rule) => rule.id).sort());
    for (const rule of SAFARI_RULES) {
      assert.match(rule.source, /^D-005/, `${rule.id} names its source`);
      assert.equal(typeof rule.test, 'function');
    }
    assert.equal(new Set(SAFARI_RULES.map((rule) => rule.id)).size, SAFARI_RULES.length);
  });

  test('a finding carries the fact it rests on', () => {
    const { manifest } = validInputs();
    manifest.update_url = 'updates.xml';
    const [hit] = checkSafariKeys(manifest);
    assert.match(hit.message, /\(D-005 section 3: update_url is "Not supported"\)$/);
  });

  const accepted = [
    ['the keys D-005 lists as supported', (m) => {
      Object.assign(m.content_scripts[0], { world: 'ISOLATED', match_about_blank: true, match_origin_as_fallback: true });
    }],
    ['no browser_specific_settings at all', (m) => { delete m.browser_specific_settings; }],
    ['a minimum version equal to the installed Safari', (m) => { m.browser_specific_settings.safari.strict_min_version = '27.2'; }],
    ['a maximum version equal to the installed Safari', (m) => { m.browser_specific_settings.safari.strict_max_version = '27.2'; }],
    ['a maximum version above the installed Safari', (m) => { m.browser_specific_settings.safari.strict_max_version = '27.2.1'; }],
    ['a nonpersistent background script alone', (m) => { m.background = { scripts: ['background.js'], persistent: false }; }],
    ['both backgrounds with the service worker preferred', (m) => {
      Object.assign(m.background, { scripts: ['background.js'], preferred_environment: ['service_worker'] });
    }],
    ['an IPv6 literal with no port', (m) => { m.host_permissions.push('http://[::1]/*'); }],
  ];

  for (const [name, change] of accepted) {
    test(`accepts ${name}`, () => {
      const { manifest } = validInputs();
      change(manifest);
      assert.deepEqual(checkSafariKeys(manifest), []);
    });
  }

  test('reads a port or a scheme only where the manifest holds match patterns', () => {
    const inputs = validInputs();
    inputs.manifest.content_security_policy.extension_pages += '; connect-src http://127.0.0.1:41731 ftp://files.example';
    inputs.manifest.homepage_url = 'file:///tmp/notes.html';
    assert.deepEqual(checkSafariKeys(inputs.manifest), []);
    // Those hosts are still refused, by the hosts check.
    assert.equal(checkHosts(inputs).filter((entry) => entry.code === 'E_HOST_ELSEWHERE').length, 3);
  });

  const patternPlaces = [
    ['optional_host_permissions', (m) => { m.optional_host_permissions = ['http://127.0.0.1:41731/*']; }],
    ['permissions', (m) => { m.permissions.push('http://127.0.0.1:41731/*'); }],
    ['optional_permissions', (m) => { m.optional_permissions = ['http://127.0.0.1:41731/*']; }],
    ['exclude_matches', (m) => { m.content_scripts[0].exclude_matches = ['http://127.0.0.1:41731/private/*']; }],
    ['web_accessible_resources', (m) => { m.web_accessible_resources = [{ resources: ['fixer.iife.js'], matches: ['http://127.0.0.1:41731/*'] }]; }],
    ['externally_connectable', (m) => { m.externally_connectable = { matches: ['http://127.0.0.1:41731/*'] }; }],
  ];

  for (const [place, change] of patternPlaces) {
    test(`finds a port in a pattern under ${place}`, () => {
      const { manifest } = validInputs();
      change(manifest);
      expectFinding(checkSafariKeys(manifest), 'safari-keys', 'E_SAFARI_PATTERN_PORT', /41731/);
    });
  }

  test('leaves wildcard hosts to the hosts check', () => {
    const inputs = validInputs();
    inputs.manifest.host_permissions = ['*://*/*', '<all_urls>'];
    assert.deepEqual(checkSafariKeys(inputs.manifest), []);
    expectFinding(checkHosts(inputs), 'hosts', 'E_HOSTS_EXTRA');
  });
});

// --- the payload on disk, and the command line -----------------------------------------

describe('checkSafariPayload reads a payload from disk', () => {
  test('passes a correct payload and reports what it checked', async () => {
    const inputs = validInputs();
    const paths = await writeInputs(await scratch('disk-ok'), inputs);
    const result = await checkSafariPayload(paths);
    assert.deepEqual(result.findings, []);
    assert.equal(result.ok, true);
    assert.deepEqual(result.facts.patterns, [LOOPBACK_PATTERN]);
    assert.deepEqual(result.facts.origins, [LOOPBACK]);
    assert.equal(result.facts.coreHash, inputs.bootstrap.build.coreHash);
    assert.equal(result.facts.rulesHash, inputs.bootstrap.build.rulesHash);
    assert.equal(result.facts.ruleCount, 1);
    assert.deepEqual(result.facts.userscripts, [{ id: 'promo-focus', hash: inputs.bootstrap.userscripts[0].hash, packaged: true }]);
    assert.equal(result.facts.safariRules, SAFARI_RULES.length);
  });

  test('passes a payload built without user scripts, and says so', async () => {
    const paths = await writeInputs(await scratch('disk-no-userscripts'), withoutUserscript(validInputs()));
    const result = await checkSafariPayload(paths);
    assert.equal(result.ok, true);
    assert.equal(result.facts.userscripts[0].packaged, false);
    const report = renderReport(result);
    assert.match(report, /userscripts {2}\(none packaged\)/);
    assert.match(report, /not packaged, although the bootstrap file lists them: promo-focus/);
  });

  test('fails on a directory that was never built, naming the command', async () => {
    const dir = await scratch('disk-absent');
    const paths = await writeInputs(dir, validInputs());
    const result = await checkSafariPayload({ ...paths, dist: path.join(dir, 'absent') });
    assert.equal(result.ok, false);
    expectFinding(result.findings, 'inputs', 'E_NOT_BUILT', /has not been built\. Run: \.\/browser-adapters\/safari\/build\.sh/);
  });

  test('fails on a directory with no manifest', async () => {
    const inputs = validInputs();
    delete inputs.manifest;
    const result = await checkSafariPayload(await writeInputs(await scratch('disk-no-manifest'), inputs));
    expectFinding(result.findings, 'inputs', 'E_NOT_BUILT');
  });

  test('fails on a manifest that is not JSON, and on one that is not an object', async () => {
    const paths = await writeInputs(await scratch('disk-bad-manifest'), validInputs());
    await writeFile(path.join(paths.dist, 'manifest.json'), '{ "manifest_version": 3,\n');
    expectFinding((await checkSafariPayload(paths)).findings, 'inputs', 'E_INPUT_JSON', /manifest\.json is not valid JSON/);
    await writeFile(path.join(paths.dist, 'manifest.json'), '[]\n');
    expectFinding((await checkSafariPayload(paths)).findings, 'inputs', 'E_INPUT_JSON', /must hold an object/);
  });

  test('fails when the bootstrap file or the allowlist is missing', async () => {
    const paths = await writeInputs(await scratch('disk-missing-inputs'), validInputs());
    await rm(paths.bootstrap);
    expectFinding((await checkSafariPayload(paths)).findings, 'inputs', 'E_INPUT_MISSING', /the bootstrap file is missing: .*Run: node scripts\/assemble\.mjs/);
    await rm(paths.allowlist);
    const findings = (await checkSafariPayload(paths)).findings;
    assert.equal(findings.filter((entry) => entry.code === 'E_INPUT_MISSING').length, 2);
  });

  test('reads the files as they are on disk, not as the manifest describes them', async () => {
    const paths = await writeInputs(await scratch('disk-edited'), validInputs());
    await appendFile(path.join(paths.dist, 'fixer.iife.js'), '/* edited */\n');
    await appendFile(path.join(paths.dist, SCRIPT_FILE), '/* edited */\n');
    const result = await checkSafariPayload(paths);
    // Each edited file is reported twice, and by nothing else: it no longer
    // matches the bootstrap hash, and it no longer matches the build's record.
    assert.deepEqual(result.findings.map((entry) => `${entry.check} ${entry.code}`), [
      'hashes E_CORE_HASH',
      'hashes E_USERSCRIPT_HASH',
      'files E_FILE_HASH',
      'files E_FILE_HASH',
    ]);
    assert.match(result.findings[2].message, /^fixer\.iife\.js is \d+ bytes/);
    assert.match(result.findings[3].message, /^userscripts\/promo-focus\.iife\.js is \d+ bytes/);
  });

  test('reports every check at once', async () => {
    const inputs = validInputs();
    inputs.manifest.host_permissions.push('https://elsewhere.example/*');
    inputs.manifest.update_url = 'updates.xml';
    inputs.files.set('fixer.iife.js', Buffer.from('(() => { /* another core */ })();\n'));
    const paths = await writeInputs(await scratch('disk-every'), inputs);
    await writeFile(path.join(paths.dist, 'left-behind.js'), '/* not written by the build */\n');
    const result = await checkSafariPayload(paths);
    assert.deepEqual(result.findings.map((entry) => `${entry.check} ${entry.code}`), [
      'hosts E_HOSTS_EXTRA',
      'manifest E_MANIFEST_KEY',
      'hashes E_CORE_HASH',
      'files E_FILE_UNLISTED',
      'safari-keys E_SAFARI_UPDATE_URL',
    ]);
  });

  test('fails when the rule packs are missing, and when one is not JSON', async () => {
    const paths = await writeInputs(await scratch('disk-rule-packs'), validInputs());
    await writeFile(path.join(paths.rules, 'broken.rules.json'), '{ "version": 1,\n');
    expectFinding((await checkSafariPayload(paths)).findings, 'inputs', 'E_INPUT_JSON', /the rule pack broken\.rules\.json is not valid JSON/);
    await rm(paths.rules, { recursive: true });
    expectFinding((await checkSafariPayload(paths)).findings, 'inputs', 'E_INPUT_MISSING', /the rule packs are missing: /);
  });

  test('fails when a rule pack changed and the bootstrap file was not assembled again', async () => {
    const inputs = validInputs();
    const paths = await writeInputs(await scratch('disk-stale-rules'), inputs);
    assert.equal((await checkSafariPayload(paths)).ok, true);
    inputs.rulePacks['synthetic.rules.json'].rules[0].selector = '#edited';
    await writeFile(path.join(paths.rules, 'synthetic.rules.json'), renderJsonFile(inputs.rulePacks['synthetic.rules.json']));
    const result = await checkSafariPayload(paths);
    assert.deepEqual(result.findings.map((entry) => `${entry.check} ${entry.code}`), ['hashes E_RULES_STALE']);
    assert.match(result.findings[0].message, /Run: node scripts\/assemble\.mjs$/);
  });

  test('reads only *.rules.json as a rule pack, so the allowlist beside them is not one', async () => {
    const paths = await writeInputs(await scratch('disk-rules-dir'), validInputs());
    await writeFile(path.join(paths.rules, 'allowlist.json'), '{ "version": 1, "origins": ["http://127.0.0.1:41731"] }\n');
    await writeFile(path.join(paths.rules, 'notes.json'), '{ "rules": [{ "id": "not-a-pack" }] }\n');
    const result = await checkSafariPayload(paths);
    assert.deepEqual(result.findings, []);
    assert.deepEqual(result.facts.rulePacks, ['synthetic.rules.json']);
  });

  test('fails on a folder that holds a symbolic link, and never reads through it', async () => {
    const dir = await scratch('disk-symlink');
    const paths = await writeInputs(dir, validInputs());
    const fixer = path.join(paths.dist, 'fixer.iife.js');
    const elsewhere = path.join(dir, 'elsewhere.js');
    // The same bytes, outside the folder: only the kind of entry differs.
    await rename(fixer, elsewhere);
    await symlink(elsewhere, fixer);
    const result = await checkSafariPayload(paths);
    assert.deepEqual(result.findings.map((entry) => `${entry.check} ${entry.code}`), [
      'hashes E_CORE_MISSING',
      'files E_FILE_KIND',
      'files E_FILE_MISSING',
    ]);
    expectFinding(result.findings, 'files', 'E_FILE_KIND', /^fixer\.iife\.js is a symbolic link or a special file/);
  });

  test('fails on a manifest that writes one key twice, whichever value a reader keeps', async () => {
    const paths = await writeInputs(await scratch('disk-repeated-key'), validInputs());
    const file = path.join(paths.dist, 'manifest.json');
    const text = await readFile(file, 'utf8');
    const planted = text.replace('"host_permissions": [', '"host_permissions": ["<all_urls>"],\n  "host_permissions": [');
    assert.notEqual(planted, text);
    // JSON.parse keeps the last of the two, which is the allowlisted list.
    assert.deepEqual(JSON.parse(planted).host_permissions, [LOOPBACK_PATTERN]);
    await writeFile(file, planted);
    const result = await checkSafariPayload(paths);
    assert.deepEqual(result.findings.map((entry) => `${entry.check} ${entry.code}`), ['manifest E_MANIFEST_FORM', 'files E_FILE_HASH']);
    assert.match(result.findings[0].message, /each key once/);
  });
});

describe('command line', () => {
  test('exits 0 and prints a summary for a correct payload', async () => {
    const paths = await writeInputs(await scratch('cli-ok'), validInputs());
    const result = await runCli(cliArgs(paths));
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.match(result.stdout, /^check-safari: OK: /);
    assert.match(result.stdout, /^ {2}hosts {8}http:\/\/127\.0\.0\.1\/\*$/m);
    assert.match(result.stdout, /^ {2}origins {6}http:\/\/127\.0\.0\.1:41731$/m);
    assert.match(result.stdout, /^ {2}core {9}fixer\.iife\.js [0-9a-f]{64}$/m);
    assert.match(result.stdout, /^ {2}userscripts {2}promo-focus [0-9a-f]{64}$/m);
    assert.match(result.stdout, /^ {2}rule packs {3}synthetic\.rules\.json: the bootstrap file is current with them$/m);
    assert.match(result.stdout, /^ {2}files {8}6 listed in build-info\.json, each present and unchanged, and nothing else; adapterHash [0-9a-f]{64}$/m);
    assert.match(result.stdout, /^ {2}manifest {5}only the keys the build emits; permissions \["storage"\]; policy sources 'self' and 'none' only$/m);
  });

  test('says how many known Safari cases it holds, and does not claim to know them all', async () => {
    const paths = await writeInputs(await scratch('cli-wording'), validInputs());
    const result = await runCli(cliArgs(paths));
    assert.equal(result.code, 0, result.stderr);
    const line = result.stdout.split('\n').find((entry) => entry.startsWith('  safari keys'));
    assert.equal(
      line,
      `  safari keys  none of the ${SAFARI_RULES.length} known cases that Safari ${SAFARI_TARGET_VERSION} rejects or ignores (D-005 result, section 3)`,
    );
    assert.doesNotMatch(result.stdout, /nothing Safari/);
  });

  test('a manifest with keys Safari ignores, outside the known cases, does not pass', async () => {
    const inputs = validInputs();
    Object.assign(inputs.manifest, { side_panel: { default_path: 'diagnostics.html' }, minimum_chrome_version: '120', incognito: 'split', key: 'AAAA' });
    const paths = await writeInputs(await scratch('cli-ignored-keys'), inputs);
    const result = await runCli(cliArgs(paths));
    assert.equal(result.code, 1);
    assert.equal(result.stdout, '');
    for (const key of ['side_panel', 'minimum_chrome_version', 'incognito', 'key']) {
      assert.ok(result.stderr.includes(`check-safari: FAIL [manifest] E_MANIFEST_KEY: manifest.${key} is present`), key);
    }
  });

  for (const [where, plant] of [
    ['the bootstrap file', async (paths) => {
      const text = await readFile(paths.bootstrap, 'utf8');
      await writeFile(paths.bootstrap, text.replace('"expectedMatches": 1', '"expectedMatches": 1e999'));
      return /^check-safari: FAIL \[hashes\] E_BOOTSTRAP_SHAPE: bootstrap\.bundle\.rules\[0\]\.expectedMatches holds a value JSON cannot represent/m;
    }],
    ['the packaged bootstrap', async (paths) => {
      const file = path.join(paths.dist, 'bootstrap.generated.js');
      const text = await readFile(file, 'utf8');
      await writeFile(file, text.replace('"expectedMatches": 1', '"expectedMatches": 1e999'));
      return /^check-safari: FAIL \[hashes\] E_PACKAGED_BOOTSTRAP: bootstrap\.generated\.js\.bundle\.rules\[0\]\.expectedMatches holds a value JSON cannot represent/m;
    }],
    ['a rule pack', async (paths) => {
      const file = path.join(paths.rules, 'synthetic.rules.json');
      const text = await readFile(file, 'utf8');
      await writeFile(file, text.replace('"expectedMatches": 1', '"expectedMatches": 1e999'));
      return /^check-safari: FAIL \[hashes\] E_RULES_SOURCE: synthetic\.rules\.json\.rules\[0\]\.expectedMatches holds a value JSON cannot represent/m;
    }],
    ['the manifest', async (paths) => {
      const file = path.join(paths.dist, 'manifest.json');
      const text = await readFile(file, 'utf8');
      await writeFile(file, text.replace('"manifest_version": 3', '"manifest_version": 1e999'));
      return /^check-safari: FAIL \[manifest\] E_MANIFEST_FORM: /m;
    }],
    ['the build record', async (paths) => {
      const file = path.join(paths.dist, 'build-info.json');
      const text = await readFile(file, 'utf8');
      await writeFile(file, text.replace('"version": 1', '"version": 1e999'));
      return /^check-safari: FAIL \[files\] E_BUILD_INFO_SHAPE: build-info\.json\.version holds a value JSON cannot represent/m;
    }],
  ]) {
    test(`a number JSON cannot represent in ${where} ends in a finding, not a stack trace`, async () => {
      const paths = await writeInputs(await scratch('cli-overflow'), validInputs());
      const expected = await plant(paths);
      const result = await runCli(cliArgs(paths));
      assert.equal(result.code, 1);
      assert.equal(result.stdout, '');
      assert.match(result.stderr, expected);
      assert.match(result.stderr, /^check-safari: \d+ finding\(s\) in .*\. Do not load this folder in Safari\.$/m);
      assert.doesNotMatch(result.stderr, /TypeError|^\s+at /m);
    });
  }

  test('--userscripts none fails on a folder that packages a user script', async () => {
    const paths = await writeInputs(await scratch('cli-expect-none'), validInputs());
    const result = await runCli([...cliArgs(paths), '--userscripts', 'none']);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /^check-safari: FAIL \[hashes\] E_USERSCRIPTS_PACKAGED: /m);
    assert.match(result.stderr, /^check-safari: 1 finding\(s\) in /m);
    assert.equal((await runCli([...cliArgs(paths), '--userscripts', 'packaged'])).code, 0);
  });

  test('--userscripts packaged fails on a folder built with user scripts off', async () => {
    const paths = await writeInputs(await scratch('cli-expect-packaged'), withoutUserscript(validInputs()));
    const result = await runCli([...cliArgs(paths), '--userscripts', 'packaged']);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /^check-safari: FAIL \[hashes\] E_USERSCRIPTS_NOT_PACKAGED: /m);
    const off = await runCli([...cliArgs(paths), '--userscripts', 'none']);
    assert.equal(off.code, 0, off.stderr);
    assert.match(off.stdout, /^ {2}userscripts {2}\(none packaged\)$/m);
    assert.match(off.stdout, /^ {2}note {9}not packaged, although the bootstrap file lists them: promo-focus$/m);
  });

  test('says so when the bootstrap file itself lists no user script', async () => {
    const inputs = withoutUserscript(validInputs());
    inputs.bootstrap.userscripts = [];
    const paths = await writeInputs(await scratch('cli-no-scripts-listed'), inputs);
    const result = await runCli(cliArgs(paths));
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /^ {2}userscripts {2}\(none packaged: the bootstrap file lists no user script\)$/m);
    assert.doesNotMatch(result.stdout, /^ {2}note/m);
  });

  test('exits 64 on a --userscripts value it does not know', async () => {
    for (const value of ['on', 'off', 'all', '']) {
      const result = await runCli(['--userscripts', value]);
      assert.equal(result.code, 64, value);
      assert.match(result.stderr, /^--userscripts must be packaged or none$/m);
    }
  });

  test('without --rules it reads the rule packs of this repository, as it does the allowlist', async () => {
    // The stand-in bootstrap file was not assembled from the repository's
    // rule packs, so leaving --rules out must not pass by reading nothing.
    const paths = await writeInputs(await scratch('cli-default-rules'), validInputs());
    const result = await runCli(['--dist', paths.dist, '--bootstrap', paths.bootstrap, '--allowlist', paths.allowlist]);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /^check-safari: FAIL \[(?:hashes|inputs)\] E_(?:RULES_STALE|RULES_SOURCE|INPUT_MISSING): /m);
  });

  test('exits 1 and names each failing check on stderr', async () => {
    const inputs = validInputs();
    inputs.manifest.host_permissions = ['http://127.0.0.1:41731/*'];
    inputs.files.set(SCRIPT_FILE, Buffer.from('(() => { /* another script */ })();\n'));
    const paths = await writeInputs(await scratch('cli-fail'), inputs);
    const result = await runCli(cliArgs(paths));
    assert.equal(result.code, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^check-safari: FAIL \[hosts\] E_HOSTS_EXTRA: /m);
    assert.match(result.stderr, /^check-safari: FAIL \[hosts\] E_HOSTS_MISSING: /m);
    assert.match(result.stderr, /^check-safari: FAIL \[hashes\] E_USERSCRIPT_HASH: /m);
    assert.match(result.stderr, /^check-safari: FAIL \[safari-keys\] E_SAFARI_PATTERN_PORT: /m);
    assert.match(result.stderr, /^check-safari: 4 finding\(s\) in .*\. Do not load this folder in Safari\.$/m);
  });

  test('exits 1 for a payload that was never built', async () => {
    const dir = await scratch('cli-absent');
    const paths = await writeInputs(dir, validInputs());
    const result = await runCli(cliArgs({ ...paths, dist: path.join(dir, 'absent') }));
    assert.equal(result.code, 1);
    assert.match(result.stderr, /FAIL \[inputs\] E_NOT_BUILT: .*Run: \.\/browser-adapters\/safari\/build\.sh/);
  });

  test('exits 64 on an unknown option or a stray argument', async () => {
    for (const args of [['--target', 'safari'], ['browser-adapters/dist/safari'], ['--dist']]) {
      const result = await runCli(args);
      assert.equal(result.code, 64, args.join(' '));
      assert.match(result.stderr, /usage: node browser-adapters\/safari\/check\.mjs/);
    }
  });

  test('--help prints the usage and exits 0', async () => {
    const result = await runCli(['--help']);
    assert.equal(result.code, 0);
    assert.match(result.stdout, /^usage: node browser-adapters\/safari\/check\.mjs/);
  });

  test('does not depend on the working directory', async () => {
    const dir = await scratch('cli-cwd');
    const paths = await writeInputs(dir, validInputs());
    const result = await runCli(['--dist', 'dist', '--bootstrap', 'bootstrap.json', '--allowlist', 'allowlist.json', '--rules', 'rules'], { cwd: dir });
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /^check-safari: OK: dist$/m);
    assert.ok(paths.dist.endsWith('dist'));
  });
});

// --- the real build ----------------------------------------------------------------------

describe('the output of the real extension build', () => {
  async function realBuild(name, options = {}, buildOptions = {}) {
    const dir = await scratch(name);
    const core = await writeCoreDist(dir, options);
    const out = path.join(dir, 'dist', 'safari');
    await mkdir(path.dirname(out), { recursive: true });
    await build({ target: 'safari', bootstrap: core.bootstrap, coreDist: core.coreDist, out, ...buildOptions });
    return { dist: out, bootstrap: core.bootstrap, allowlist: core.allowlist, rules: core.rules };
  }

  test('passes for the Safari target', async () => {
    const paths = await realBuild('real-safari');
    const result = await checkSafariPayload(paths);
    assert.deepEqual(result.findings, []);
    assert.equal(result.facts.userscripts[0].packaged, true);
    const manifest = JSON.parse(await readFile(path.join(paths.dist, 'manifest.json'), 'utf8'));
    assert.deepEqual(manifest.host_permissions, [LOOPBACK_PATTERN]);
    assert.deepEqual(Object.keys(manifest.browser_specific_settings), ['safari']);
  });

  test('passes for two allowlisted hosts', async () => {
    const paths = await realBuild('real-two-hosts', { origins: [LOOPBACK, SITE], patterns: [LOOPBACK_PATTERN, SITE_PATTERN] });
    const result = await checkSafariPayload(paths);
    assert.deepEqual(result.findings, []);
    assert.deepEqual(result.facts.patterns, [LOOPBACK_PATTERN, SITE_PATTERN]);
  });

  test('passes for a build with user scripts off', async () => {
    const paths = await realBuild('real-no-userscripts', {}, { noUserscripts: true });
    const result = await checkSafariPayload(paths);
    assert.deepEqual(result.findings, []);
    assert.equal(result.facts.userscripts[0].packaged, false);
  });

  test('fails once the built core is edited', async () => {
    const paths = await realBuild('real-edited-core');
    await appendFile(path.join(paths.dist, 'fixer.iife.js'), '/* edited */\n');
    expectFinding((await checkSafariPayload(paths)).findings, 'hashes', 'E_CORE_HASH');
  });

  test('fails once the built manifest is widened', async () => {
    const paths = await realBuild('real-widened');
    const file = path.join(paths.dist, 'manifest.json');
    const manifest = JSON.parse(await readFile(file, 'utf8'));
    manifest.host_permissions.push('https://elsewhere.example/*');
    manifest.content_scripts[0].matches.push('https://elsewhere.example/*');
    await writeFile(file, `${JSON.stringify(manifest, null, 2)}\n`);
    const findings = (await checkSafariPayload(paths)).findings;
    expectFinding(findings, 'hosts', 'E_HOSTS_EXTRA');
    expectFinding(findings, 'hosts', 'E_MATCHES_EXTRA');
  });

  const plants = [
    ['the core is declared for the MAIN world', 'manifest', 'E_CONTENT_SCRIPT_KEY', async (dist) => {
      const file = path.join(dist, 'manifest.json');
      const manifest = JSON.parse(await readFile(file, 'utf8'));
      manifest.content_scripts[0].world = 'MAIN';
      await writeFile(file, renderJsonFile(manifest));
    }],
    ['permissions are added', 'manifest', 'E_PERMISSIONS', async (dist) => {
      const file = path.join(dist, 'manifest.json');
      const manifest = JSON.parse(await readFile(file, 'utf8'));
      manifest.permissions.push('scripting', 'declarativeNetRequest', 'cookies', 'tabs', 'webNavigation', 'nativeMessaging');
      await writeFile(file, renderJsonFile(manifest));
    }],
    ['the policy is widened', 'manifest', 'E_CSP_SOURCE', async (dist) => {
      const file = path.join(dist, 'manifest.json');
      const manifest = JSON.parse(await readFile(file, 'utf8'));
      manifest.content_security_policy.extension_pages = "default-src *; script-src 'self' 'unsafe-eval' collector.example https:";
      await writeFile(file, renderJsonFile(manifest));
    }],
    ['the policy is removed', 'manifest', 'E_CSP', async (dist) => {
      const file = path.join(dist, 'manifest.json');
      const manifest = JSON.parse(await readFile(file, 'utf8'));
      delete manifest.content_security_policy;
      await writeFile(file, renderJsonFile(manifest));
    }],
    ['the background points at another file', 'manifest', 'E_BACKGROUND', async (dist) => {
      await writeFile(path.join(dist, 'other.js'), '/* another worker */\n');
      const file = path.join(dist, 'manifest.json');
      const manifest = JSON.parse(await readFile(file, 'utf8'));
      manifest.background.service_worker = 'other.js';
      await writeFile(file, renderJsonFile(manifest));
    }],
    ['the service worker is replaced', 'files', 'E_FILE_HASH', (dist) => writeFile(path.join(dist, 'service-worker.js'), '/* another worker */\n')],
    ['the diagnostics script is replaced', 'files', 'E_FILE_HASH', (dist) => writeFile(path.join(dist, 'diagnostics.js'), '/* another page script */\n')],
    ['a file is added', 'files', 'E_FILE_UNLISTED', (dist) => writeFile(path.join(dist, 'other.js'), '/* not from the build */\n')],
    ['the build record is deleted', 'files', 'E_BUILD_INFO_MISSING', (dist) => rm(path.join(dist, 'build-info.json'))],
    ['the hashes in the build record are changed', 'files', 'E_ADAPTER_HASH', async (dist) => {
      const file = path.join(dist, 'build-info.json');
      const info = JSON.parse(await readFile(file, 'utf8'));
      info.bootstrap.coreHash = 'f'.repeat(64);
      info.adapterHash = '0'.repeat(64);
      await writeFile(file, renderJsonFile(info));
    }],
  ];

  for (const [name, check, code, plant] of plants) {
    test(`fails once ${name}`, async () => {
      const paths = await realBuild('real-plant');
      assert.deepEqual((await checkSafariPayload(paths)).findings, []);
      await plant(paths.dist);
      expectFinding((await checkSafariPayload(paths)).findings, check, code);
    });
  }

  test('holds the user-script expectation against the real build, both ways', async () => {
    const on = await realBuild('real-expect-on');
    assert.deepEqual((await checkSafariPayload({ ...on, userscripts: 'packaged' })).findings, []);
    expectFinding((await checkSafariPayload({ ...on, userscripts: 'none' })).findings, 'hashes', 'E_USERSCRIPTS_PACKAGED');
    const off = await realBuild('real-expect-off', {}, { noUserscripts: true });
    assert.deepEqual((await checkSafariPayload({ ...off, userscripts: 'none' })).findings, []);
    expectFinding((await checkSafariPayload({ ...off, userscripts: 'packaged' })).findings, 'hashes', 'E_USERSCRIPTS_NOT_PACKAGED');
    await assert.rejects(checkSafariPayload({ ...on, userscripts: 'sometimes' }), RangeError);
  });

  test('fails when the folder was built from a bootstrap file with no user script and the file is assembled again with them', async () => {
    const dir = await scratch('real-reassembled');
    const core = await writeCoreDist(dir);
    const out = path.join(dir, 'dist', 'safari');
    await mkdir(path.dirname(out), { recursive: true });
    const paths = { dist: out, bootstrap: core.bootstrap, allowlist: core.allowlist, rules: core.rules };
    // The bootstrap file as assemble --no-userscripts writes it.
    const whole = JSON.parse(await readFile(core.bootstrap, 'utf8'));
    await writeFile(core.bootstrap, renderJsonFile({ ...whole, userscripts: [] }));
    await build({ target: 'safari', bootstrap: core.bootstrap, coreDist: core.coreDist, out });
    const built = await checkSafariPayload(paths);
    assert.deepEqual(built.findings, []);
    assert.match(renderReport(built), /userscripts {2}\(none packaged: the bootstrap file lists no user script\)/);
    // Assembled again with the user script. Neither hash changed.
    await writeFile(core.bootstrap, renderJsonFile(whole));
    const findings = (await checkSafariPayload(paths)).findings;
    assert.deepEqual(findings.map((entry) => `${entry.check} ${entry.code}`), ['files E_USERSCRIPTS_STALE']);
    // The build this check is run after puts it right.
    await build({ target: 'safari', bootstrap: core.bootstrap, coreDist: core.coreDist, out });
    assert.deepEqual((await checkSafariPayload({ ...paths, userscripts: 'packaged' })).findings, []);
  });

  test('a rebuild from the same inputs still passes: the check accepts what a second build leaves', async () => {
    const dir = await scratch('real-rebuild');
    const core = await writeCoreDist(dir);
    const out = path.join(dir, 'dist', 'safari');
    await mkdir(path.dirname(out), { recursive: true });
    const paths = { dist: out, bootstrap: core.bootstrap, allowlist: core.allowlist, rules: core.rules };
    await build({ target: 'safari', bootstrap: core.bootstrap, coreDist: core.coreDist, out });
    await build({ target: 'safari', bootstrap: core.bootstrap, coreDist: core.coreDist, out, noUserscripts: true });
    const off = await checkSafariPayload({ ...paths, userscripts: 'none' });
    assert.deepEqual(off.findings, []);
    await build({ target: 'safari', bootstrap: core.bootstrap, coreDist: core.coreDist, out });
    assert.deepEqual((await checkSafariPayload({ ...paths, userscripts: 'packaged' })).findings, []);
  });

  test('fails when the bootstrap file moves on and the folder is not rebuilt', async () => {
    const paths = await realBuild('real-stale');
    const bootstrap = JSON.parse(await readFile(paths.bootstrap, 'utf8'));
    bootstrap.bundle.rules.push({ id: 'late-rule', selector: '#late' });
    bootstrap.build.rulesHash = sha256(buildCanonicalJson(bootstrap.bundle));
    await writeFile(paths.bootstrap, `${JSON.stringify(bootstrap, null, 2)}\n`);
    const findings = (await checkSafariPayload(paths)).findings;
    expectFinding(findings, 'hashes', 'E_PACKAGED_BUILD', /the folder is stale/);
    expectFinding(findings, 'hashes', 'E_RULES_HASH');
  });
});
