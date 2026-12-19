// Adapter conformance, run against the built extensions themselves:
// browser-adapters/dist/chrome and browser-adapters/dist/safari.
//
// Each fixture page is loaded in jsdom four times with the content scripts
// the manifest declares, in manifest order: once with chrome.runtime, once
// with browser.runtime, once as the WKWebView host (the same fixer.iife.js
// bytes, the same rule data, webkit.messageHandlers.fixer in place of the
// extension runtime), and once with no content script at all as a baseline.
// The three hosts must report the same events and leave the same DOM.

import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { before, describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { JSDOM } from 'jsdom';

import { sanitizeEvent } from '../../core/src/events.ts';
import { loadDist, userScriptCoverage } from './helpers/dist.mjs';
import { makeSessionStorage, startWorker } from './helpers/extension-mocks.mjs';
import { FIXTURE_PAGES, LOOPBACK_ORIGIN, REPO_ROOT, TARGET_NAMES, readSources, scratch, sha256 } from './helpers/inputs.mjs';
import { contentScriptsFor, runPage } from './helpers/pages.mjs';

const scratchDir = await scratch('conformance');
const pages = existsSync(FIXTURE_PAGES)
  ? readdirSync(FIXTURE_PAGES).filter((name) => name.endsWith('.html')).sort()
  : [];

const NO_SCRIPTS = { document_start: [], document_end: [], document_idle: [] };
const JOURNAL = `${LOOPBACK_ORIGIN}/__journal/fixer`;

// What two hosts must agree on: everything in an event except its timestamp
// and, on `ready`, the fields that name the host itself.
function comparable(event) {
  const { t, adapter, browser, ...rest } = event;
  return rest;
}

const describeEvent = (event) => [event.kind, event.ruleId ?? event.scriptId, event.reason].filter(Boolean).join(':');

test('there are fixture pages to check', () => {
  assert.ok(pages.length >= 11, `expected the fixture catalog under fixtures/pages, found ${pages.length} pages`);
  assert.ok(pages.includes('unmatched.html'));
});

for (const target of TARGET_NAMES) {
  describe(`dist/${target}`, () => {
    let ext;
    const runs = new Map();

    before(async () => {
      ext = await loadDist(target, scratchDir);
      const fixerBytes = await readFile(path.join(ext.dir, 'fixer.iife.js'));
      assert.equal(sha256(fixerBytes), ext.info.bootstrap.coreHash, 'the reference host runs the same core bytes');
      // The WKWebView host's bootstrap: the extension's own data, with only
      // the adapter name changed.
      const reference = {
        name: 'bootstrap.wkwebview.js',
        code: `globalThis.__A11Y_FIXER_BOOTSTRAP__ = ${JSON.stringify({ ...ext.bootstrap, adapter: 'wkwebview' })};\n`,
      };

      await Promise.all(
        pages.map(async (page) => {
          const pathname = `/${page}`;
          const scripts = await contentScriptsFor(ext.dir, ext.manifest, `${LOOPBACK_ORIGIN}${pathname}`);
          assert.deepEqual(
            scripts.document_start.slice(0, 2).map((script) => script.name),
            ['bootstrap.generated.js', 'fixer.iife.js'],
            'the bootstrap runs before the core, both at document_start',
          );
          const wkScripts = {
            ...scripts,
            document_start: scripts.document_start.map((script) =>
              script.name === 'bootstrap.generated.js' ? reference : script,
            ),
          };
          const common = { pagesDir: FIXTURE_PAGES, origin: LOOPBACK_ORIGIN, pathname };
          const [chrome, browser, wkwebview, baseline] = await Promise.all([
            runPage({ ...common, host: 'chrome', scripts }),
            runPage({ ...common, host: 'browser', scripts }),
            runPage({ ...common, host: 'webkit', scripts: wkScripts }),
            runPage({ ...common, host: 'none', scripts: NO_SCRIPTS }),
          ]);
          runs.set(page, { chrome, browser, wkwebview, baseline });
        }),
      );
    });

    for (const page of pages) {
      test(`${page}: chrome.runtime, browser.runtime, and the wkwebview host agree`, () => {
        const { chrome, browser, wkwebview, baseline } = runs.get(page);

        // Every message is exactly the envelope, around an event the core's
        // sanitizer returns unchanged.
        for (const run of [chrome, browser]) {
          for (const message of run.events) {
            assert.deepEqual(Object.keys(message).sort(), ['event', 'type']);
            assert.equal(message.type, 'fixer-event');
            assert.deepEqual(sanitizeEvent(message.event), message.event);
          }
        }
        const viaChrome = chrome.events.map((message) => message.event);
        const viaBrowser = browser.events.map((message) => message.event);
        const viaWebkit = wkwebview.events;
        for (const event of viaWebkit) assert.deepEqual(sanitizeEvent(event), event);

        // One `ready`, first, naming the adapter and the build that ran.
        for (const [events, adapter] of [[viaChrome, 'webextension'], [viaBrowser, 'webextension'], [viaWebkit, 'wkwebview']]) {
          assert.equal(events.filter((event) => event.kind === 'ready').length, 1, `${adapter}: exactly one ready event`);
          assert.equal(events[0].kind, 'ready');
          assert.equal(events[0].adapter, adapter);
          assert.deepEqual(events[0].build, {
            coreHash: ext.info.bootstrap.coreHash,
            rulesHash: ext.info.bootstrap.rulesHash,
          });
          // `path` is a declared value. An event of a rule or a user script
          // names that rule's or script's own path. An event of the document
          // (`ready`) names the page only when a rule is scoped to exactly it.
          const ruled = ext.bootstrap.bundle.rules.some((rule) => rule.scope.path === `/${page}`);
          for (const event of events) {
            assert.equal(event.origin, LOOPBACK_ORIGIN);
            const own = event.ruleId !== undefined || event.scriptId !== undefined;
            assert.equal(event.path, own || ruled ? `/${page}` : '/', `${event.kind} on ${page}`);
          }
        }

        // The reported event kinds match, host by host and in order.
        const kinds = viaWebkit.map(describeEvent);
        assert.deepEqual(viaChrome.map(describeEvent), kinds, 'chrome.runtime reports what the wkwebview host reports');
        assert.deepEqual(viaBrowser.map(describeEvent), kinds, 'browser.runtime reports what the wkwebview host reports');
        assert.deepEqual(viaChrome.map(comparable), viaWebkit.map(comparable));
        assert.deepEqual(viaBrowser.map(comparable), viaWebkit.map(comparable));

        // The resulting DOM matches, attribute for attribute.
        assert.equal(chrome.html, wkwebview.html, 'chrome.runtime leaves the DOM the wkwebview host leaves');
        assert.equal(browser.html, wkwebview.html, 'browser.runtime leaves the DOM the wkwebview host leaves');
        assert.equal(chrome.activeElement, wkwebview.activeElement);
        assert.equal(browser.activeElement, wkwebview.activeElement);

        // The loopback journal copy goes to the page's own origin and nowhere
        // else; the wkwebview host sends none.
        for (const run of [chrome, browser]) {
          assert.equal(run.beacons.length, run.events.length);
          for (const beacon of run.beacons) assert.deepEqual(beacon, { url: JOURNAL, type: 'application/json' });
        }
        assert.deepEqual(wkwebview.beacons, []);

        // The extension adds no error and no request to the page, and the
        // bootstrap global is gone once the core has read it.
        for (const run of [chrome, browser, wkwebview]) {
          assert.deepEqual(run.errors, baseline.errors);
          assert.deepEqual(run.requests, baseline.requests);
          assert.equal(run.hasBootstrapGlobal, false);
        }
        for (const request of baseline.requests) assert.equal(new URL(request).origin, LOOPBACK_ORIGIN);
      });

      test(`${page}: the DOM holds exactly what the rules for this page declare`, () => {
        const { chrome, baseline } = runs.get(page);
        const rules = ext.bootstrap.bundle.rules.filter((rule) => rule.scope.path === `/${page}`);
        const events = chrome.events.map((message) => message.event);
        const document = new JSDOM(chrome.html).window.document;
        const before = new JSDOM(baseline.html).window.document;

        // A user script scoped to exactly this page, when no rule is.
        const scripts = ext.diagnostics.userscripts.filter(
          (script) => script.scope.origin === LOOPBACK_ORIGIN && script.scope.pathname === `/${page}`,
        );
        if (rules.length === 0 && scripts.length > 0) {
          // Everything after `ready` is attributed to one of those scripts.
          assert.equal(events[0].kind, 'ready');
          assert.ok(events.length > 1, 'the user script reported something');
          for (const event of events.slice(1)) {
            assert.ok(scripts.some((script) => script.id === event.scriptId), `${event.kind} names a script scoped to this page`);
            assert.equal(event.ruleId, undefined, 'no rule reported on a page no rule targets');
          }
          assert.ok(events.some((event) => event.kind === 'userscript-ran'));
          // The only difference from the untouched page is `aria-label`, and
          // each one still contains the text the control shows.
          const after = [...document.querySelectorAll('*')];
          const original = [...before.querySelectorAll('*')];
          assert.equal(after.length, original.length, 'no element was added or removed');
          let labelled = 0;
          after.forEach((element, index) => {
            const was = original[index];
            assert.equal(element.tagName, was.tagName);
            const names = new Set([...element.getAttributeNames(), ...was.getAttributeNames()]);
            for (const name of names) {
              if (name === 'aria-label' && !was.hasAttribute(name)) {
                labelled += 1;
                const label = element.getAttribute(name);
                // Compared without spaces: two inline elements have none
                // between them in textContent, and a name puts one there.
                const squeeze = (text) => text.replace(/\s+/g, '');
                const shown = squeeze(element.textContent);
                assert.ok(shown.length > 0 && squeeze(label).includes(shown), `${label} contains the visible text ${shown}`);
                assert.ok(squeeze(label).length > shown.length, `${label} says more than the price`);
                continue;
              }
              assert.equal(element.getAttribute(name), was.getAttribute(name), `${element.tagName} ${name} is unchanged`);
            }
          });
          assert.ok(labelled > 0, 'the user script named at least one control');
          const labels = after.filter((element, index) => element.hasAttribute('aria-label') && !original[index].hasAttribute('aria-label'))
            .map((element) => element.getAttribute('aria-label'));
          assert.equal(new Set(labels).size, labels.length, 'every name it wrote is distinct');
          return;
        }

        if (rules.length === 0) {
          assert.deepEqual(events.map((event) => event.kind), ['ready'], 'a page no rule targets reports ready and nothing else');
          assert.equal(chrome.html, baseline.html, 'a page no rule targets is left byte-identical');
          return;
        }

        for (const rule of rules) {
          const mine = events.filter((event) => event.ruleId === rule.id);
          assert.ok(mine.length > 0, `rule ${rule.id} reported nothing`);
          const last = mine.at(-1);
          const patched = [...document.querySelectorAll(rule.selector)];
          const original = [...before.querySelectorAll(rule.selector)];
          const names = Object.keys(rule.patch).filter((name) => name !== 'keyboardActivation');

          if (last.kind === 'applied') {
            assert.equal(patched.length, rule.expectedMatches);
            assert.deepEqual([...last.attrs].sort(), [...names].sort(), `${rule.id} reports the attribute names it set`);
            for (const element of patched) {
              for (const name of names) {
                const declared = rule.patch[name];
                if (typeof declared === 'string') {
                  assert.equal(element.getAttribute(name), declared, `${rule.id} sets ${name}`);
                } else {
                  // A state attribute is bound to the page, so its value is
                  // true or false, never a literal from the rule.
                  assert.match(element.getAttribute(name) ?? '', /^(true|false)$/, `${rule.id} binds ${name}`);
                }
              }
            }
          } else {
            // Skipped, drifted, or reverted: the rule left nothing behind.
            assert.ok(['skipped', 'drift', 'reverted'].includes(last.kind), `${rule.id} ended as ${last.kind}`);
            patched.forEach((element, index) => {
              for (const name of names) {
                assert.equal(
                  element.getAttribute(name),
                  original[index]?.getAttribute(name) ?? null,
                  `${rule.id} must not leave ${name} behind after ${last.kind}`,
                );
              }
            });
          }
        }
      });
    }

    test('the fixtures exercise every outcome through this extension', () => {
      const seen = new Set();
      for (const { chrome } of runs.values()) for (const message of chrome.events) seen.add(message.event.kind);
      for (const kind of ['ready', 'applied', 'skipped', 'drift', 'reverted']) {
        assert.ok(seen.has(kind), `no fixture produced a "${kind}" event`);
      }
    });

    // The handshake a person confirms after loading the extension: the content
    // script's journal copy of `ready` shows up in the fixture server. The
    // browser is not run here, so the events this extension reported are
    // posted to a fixture server on a free loopback port, the way sendBeacon
    // posts them to the page's own origin.
    test('the fixture server journals every event this extension reports, starting with ready', async () => {
      const { createFixtureServer } = await import(pathToFileURL(path.join(REPO_ROOT, 'fixtures', 'server', 'server.mjs')).href);
      const fixture = await createFixtureServer({ port: 0 });
      try {
        assert.equal(new URL(fixture.url).hostname, '127.0.0.1');
        const reported = [];
        for (const { chrome } of runs.values()) for (const message of chrome.events) reported.push(message.event);
        for (const event of reported) {
          const response = await fetch(new URL('/__journal/fixer', fixture.url), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(event),
          });
          assert.equal(response.status, 200, `the journal refused a ${event.kind} event: ${await response.text()}`);
        }
        const journal = await (await fetch(new URL('/__journal', fixture.url))).json();
        assert.deepEqual(journal.entries.map((entry) => entry.kind), reported.map(() => 'fixer'));
        assert.deepEqual(journal.entries.map((entry) => entry.event), reported);
        const handshakes = journal.entries.filter((entry) => entry.event.kind === 'ready');
        assert.equal(handshakes.length, pages.length, 'one ready event per fixture page');
        for (const entry of handshakes) {
          assert.equal(entry.event.adapter, 'webextension');
          assert.deepEqual(entry.event.build, {
            coreHash: ext.info.bootstrap.coreHash,
            rulesHash: ext.info.bootstrap.rulesHash,
          });
        }
      } finally {
        await fixture.close();
      }
    });

    // The extension's own worker must hear what the extension's own content
    // scripts say. The worker accepts only the names its build declares, so
    // this fails if the build left a rule ID, a hash, or a browser label out
    // of the vocabulary it generated.
    test('the service worker of this extension stores every event its content scripts report', async () => {
      const storage = makeSessionStorage();
      const worker = startWorker(await readFile(path.join(ext.dir, 'service-worker.js'), 'utf8'), { storage });
      let sent = 0;
      const kinds = new Set();
      for (const [page, run] of runs) {
        for (const message of [...run.chrome.events, ...run.browser.events]) {
          const result = await worker.deliver(message);
          assert.deepEqual(
            result.response,
            { ok: true },
            `the worker dropped a ${message.event.kind} event from ${page}: ${JSON.stringify(message.event)}`,
          );
          sent += 1;
          kinds.add(message.event.kind);
        }
      }
      assert.ok(sent >= pages.length * 2, 'every page reported at least ready, through both namespaces');
      const state = storage.state();
      assert.equal(state.total, sent);
      assert.equal(state.dropped, 0);
      for (const kind of kinds) assert.ok(state.counts[kind] > 0, `no ${kind} event was counted`);
    });

    test('each packaged user script runs on the pages in its scope, in every host, and nowhere else', async (t) => {
      // What the build records, what the popup shows, and the manifest agree.
      const packaged = ext.diagnostics.userscripts;
      assert.deepEqual(
        packaged.map(({ id, hash, eventHash }) => ({ id, hash, eventHash })),
        ext.info.userscripts,
      );
      assert.deepEqual(packaged.map((script) => script.id), ext.info.bootstrap.userscripts.map((script) => script.id));
      assert.equal(ext.manifest.content_scripts.length, 1 + packaged.length);

      // An extension that packages no user script exercises none. That is a
      // skip with its reason, never a pass, and it is a failure when nothing
      // accounts for the scripts being absent.
      const coverage = userScriptCoverage(ext, await readSources());
      if (coverage.fail !== undefined) assert.fail(coverage.fail);
      if (coverage.skip !== undefined) {
        t.skip(coverage.skip);
        return;
      }

      const scoped = packaged.map((script) => {
        const inScope = new URLPattern({ pathname: script.scope.pathname });
        return {
          script,
          expected: pages.filter((page) => script.scope.origin === LOOPBACK_ORIGIN && inScope.test({ pathname: `/${page}` })),
        };
      });
      if (scoped.every(({ expected }) => expected.length === 0)) {
        t.skip('no packaged user script has a fixture page in its scope');
        return;
      }

      let exercised = 0;
      for (const { script, expected } of scoped) {
        const declared = ext.manifest.content_scripts.find((entry) => entry.js.includes(`userscripts/${script.id}.iife.js`));
        assert.ok(declared, `the manifest declares ${script.id}`);
        assert.match(script.eventHash, /^[0-9a-f]{64}$/);
        for (const host of ['chrome', 'browser', 'wkwebview']) {
          const ranOn = [];
          for (const [page, run] of runs) {
            const events = run[host].events.map((message) => message.event ?? message);
            const mine = events.filter((event) => event.kind === 'userscript-ran' && event.scriptId === script.id);
            assert.ok(mine.length <= 1, `${script.id} ran more than once on ${page} (${host})`);
            if (mine.length === 1) {
              ranOn.push(page);
              // The hash in the event is the one the build recorded for this
              // script and checked against the packaged file, so an event
              // and an artifact that lists the script can be joined on it.
              assert.equal(
                mine[0].hash,
                script.eventHash,
                `${script.id} on ${page} (${host}) reports a hash the build did not record for it`,
              );
              exercised += 1;
            }
          }
          assert.deepEqual(ranOn.sort(), expected, `${script.id} via ${host}`);
        }
      }
      assert.ok(exercised >= 3, 'a user script ran through chrome.runtime, browser.runtime, and the wkwebview host');
    });
  });
}
