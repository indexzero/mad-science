// The static checks that both built extensions equal the repository's source
// files: browser-adapters/dist/chrome and browser-adapters/dist/safari against
// rules/allowlist.json, rules/*.rules.json, and userscripts/.
//
// If a manifest and the allowlist differ, this fails. If the rule data an
// extension runs is not the rule data in rules/, or the user scripts it
// packages are not the ones userscripts/ enables, this fails too. That last
// pair catches an extension built from a core/dist/bootstrap.json that was
// assembled before the sources were last edited, which a rebuild from that
// same file cannot show.

import assert from 'node:assert/strict';
import { before, describe, test } from 'node:test';

import { canonicalJson, deriveMatchPatterns, originToMatchPattern } from '../build.mjs';
import { loadDist, ruleDifferences, userScriptDifferences } from './helpers/dist.mjs';
import { TARGET_NAMES, readSources, scratch, sha256 } from './helpers/inputs.mjs';

const scratchDir = await scratch('allowlist');

// What rules/ and userscripts/ declare now, and the two built directories.
let sources;
let allowlist;
let expected;
const built = {};

before(async () => {
  sources = await readSources();
  allowlist = sources.allowlist;
  expected = deriveMatchPatterns(allowlist.origins);
  for (const target of TARGET_NAMES) built[target] = await loadDist(target, scratchDir);
});

describe('built manifests against rules/allowlist.json', () => {
  test('the allowlist holds the loopback fixture origin', () => {
    assert.equal(allowlist.version, 1);
    assert.ok(allowlist.origins.includes('http://127.0.0.1:41731'));
    assert.ok(expected.includes('http://127.0.0.1/*'));
  });

  for (const target of TARGET_NAMES) {
    test(`${target}: host_permissions equal the allowlist-derived patterns exactly`, () => {
      assert.deepEqual(built[target].manifest.host_permissions, expected);
    });

    test(`${target}: the fixer's matches equal the allowlist-derived patterns exactly`, () => {
      assert.deepEqual(built[target].manifest.content_scripts[0].matches, expected);
    });

    test(`${target}: every other content script matches one allowlisted origin's pattern`, () => {
      const allowed = new Set(allowlist.origins.map(originToMatchPattern));
      for (const entry of built[target].manifest.content_scripts.slice(1)) {
        assert.equal(entry.matches.length, 1);
        assert.ok(allowed.has(entry.matches[0]), `${entry.js[0]} matches ${entry.matches[0]}`);
        assert.equal(entry.all_frames, false);
      }
    });

    test(`${target}: the rule data the extension runs carries the same allowlist`, () => {
      assert.deepEqual(built[target].bootstrap.allowlist, { version: 1, origins: allowlist.origins });
      assert.deepEqual(built[target].info.origins, allowlist.origins);
      assert.deepEqual(built[target].info.matchPatterns, expected);
      assert.equal(built[target].bootstrap.adapter, 'webextension');
    });

    test(`${target}: permissions is exactly ["storage"] and nothing optional is declared`, () => {
      const manifest = built[target].manifest;
      assert.deepEqual(manifest.permissions, ['storage']);
      for (const key of ['optional_permissions', 'optional_host_permissions', 'externally_connectable']) {
        assert.equal(Object.hasOwn(manifest, key), false, `${key} is present`);
      }
    });
  }

  test('Chrome and Safari are granted the same hosts and run the same rule data and core', () => {
    const { chrome, safari } = built;
    assert.deepEqual(chrome.manifest.host_permissions, safari.manifest.host_permissions);
    assert.deepEqual(chrome.manifest.content_scripts, safari.manifest.content_scripts);
    assert.deepEqual(chrome.bootstrap, safari.bootstrap);
    assert.deepEqual(chrome.info.bootstrap, safari.info.bootstrap);
    assert.deepEqual(chrome.info.userscripts, safari.info.userscripts);
    const hash = (ext, file) => ext.info.files.find((entry) => entry.path === file).sha256;
    for (const file of ['bootstrap.generated.js', 'fixer.iife.js', 'service-worker.js']) {
      assert.equal(hash(chrome, file), hash(safari, file), `${file} differs between the two extensions`);
    }
  });
});

describe('built extensions against rules/*.rules.json and userscripts/', () => {
  test('rules/ holds at least one rule pack with rules in it', () => {
    assert.ok(sources.ruleFiles.length >= 1);
    assert.ok(sources.bundle.rules.length >= 1);
  });

  for (const target of TARGET_NAMES) {
    test(`${target}: the rule data the extension runs is the rule data in rules/ now`, () => {
      const ext = built[target];
      assert.deepEqual(ruleDifferences(ext, sources), []);
      assert.deepEqual(ext.bootstrap.bundle, sources.bundle);
      assert.equal(ext.info.bootstrap.rulesHash, sha256(canonicalJson(sources.bundle)));
      assert.equal(ext.info.ruleCount, sources.bundle.rules.length);
    });

    test(`${target}: the user scripts the extension packages are the ones userscripts/ enables now`, (t) => {
      const ext = built[target];
      assert.deepEqual(
        ext.info.userscripts.map((script) => script.id),
        ext.diagnostics.userscripts.map((script) => script.id),
      );
      assert.deepEqual(userScriptDifferences(ext, sources), []);
      if (ext.noUserscripts) {
        // Counted as skipped, not as passed: no user script was compared.
        t.skip('built with --no-userscripts: the enabled user scripts were left out on purpose');
        return;
      }
      const byId = (left, right) => left.id.localeCompare(right.id);
      assert.deepEqual(
        ext.diagnostics.userscripts.map(({ id, scope, runAt }) => ({ id, scope, runAt })).sort(byId),
        [...sources.userscripts].sort(byId),
      );
    });
  }
});
