// The action popup: its markup is checked as written, and its behaviour is
// checked by loading the built page in jsdom beside the built service worker,
// both on the same stand-in storage.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { before, describe, test } from 'node:test';

import { JSDOM, VirtualConsole, requestInterceptor } from 'jsdom';

import { build } from '../build.mjs';
import { EXTENSION_ID, STATE_KEY, makeSessionStorage, startWorker, strict } from './helpers/extension-mocks.mjs';
import { ADAPTERS_DIR, LOOPBACK_ORIGIN, readJson, scratch, standInRule, writeSyntheticInputs } from './helpers/inputs.mjs';

const WEBEXT = path.join(ADAPTERS_DIR, 'webext');
// A stand-in for the extension's own origin. Nothing resolves it: every
// request the page makes is answered from the built directory on disk.
const EXTENSION_ORIGIN = 'https://extension.invalid';
const LIVE_ORIGIN = 'https://sportsbook.example';
const HASH = 'b'.repeat(64);

const root = await scratch('diagnostics');
const built = {};
let workerCode = '';

before(async () => {
  // The extension under test declares the one rule the sample events name.
  const withScripts = await writeSyntheticInputs(path.join(root, 'with-scripts'), {
    origins: [LOOPBACK_ORIGIN, LIVE_ORIGIN],
    rules: [standInRule('fixture-odds-cell')],
    scripts: [
      { id: 'fixture-focus', origin: LOOPBACK_ORIGIN, pathname: '/promo-overlay.html', runAt: 'document_idle' },
      { id: 'close-promo', origin: LIVE_ORIGIN, pathname: '/event/*', runAt: 'document_end' },
    ],
  });
  for (const target of ['chrome', 'safari']) {
    const out = path.join(withScripts.dir, target);
    await build({ target, bootstrap: withScripts.bootstrapFile, coreDist: withScripts.coreDist, out });
    built[target] = {
      dir: out,
      bootstrap: withScripts.bootstrap,
      eventHashes: withScripts.eventHashes,
      manifest: await readJson(path.join(out, 'manifest.json')),
    };
  }
  const bare = await writeSyntheticInputs(path.join(root, 'bare'));
  const out = path.join(bare.dir, 'chrome');
  await build({ target: 'chrome', bootstrap: bare.bootstrapFile, coreDist: bare.coreDist, out });
  built.bare = { dir: out, bootstrap: bare.bootstrap, manifest: await readJson(path.join(out, 'manifest.json')) };
  workerCode = await readFile(path.join(built.chrome.dir, 'service-worker.js'), 'utf8');

  // The same extension as it was before a rule was revised: the build a
  // browser still has loaded after the directory was rebuilt.
  const earlier = await writeSyntheticInputs(path.join(root, 'earlier'), {
    origins: [LOOPBACK_ORIGIN, LIVE_ORIGIN],
    rules: [{ ...standInRule('fixture-odds-cell'), expectedMatches: 2 }],
  });
  const earlierOut = path.join(earlier.dir, 'chrome');
  await build({ target: 'chrome', bootstrap: earlier.bootstrapFile, coreDist: earlier.coreDist, out: earlierOut });
  built.earlier = {
    bootstrap: earlier.bootstrap,
    workerCode: await readFile(path.join(earlierOut, 'service-worker.js'), 'utf8'),
  };
});

async function until(condition, what, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return;
    await delay(10);
  }
  assert.fail(`timed out waiting for ${what}`);
}

// Opens the built popup. `granted` answers permissions.contains per pattern.
async function openPopup(extension, { storage = makeSessionStorage(), namespace = 'chrome', granted = () => true, manifest } = {}) {
  const requests = [];
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (error) => errors.push(String(error?.message ?? error)));

  const serve = requestInterceptor(async (request) => {
    const url = new URL(request.url);
    requests.push(url.href);
    if (url.origin !== EXTENSION_ORIGIN) return new Response('', { status: 404 });
    const file = path.join(extension.dir, url.pathname);
    const type = file.endsWith('.css') ? 'text/css' : 'text/javascript';
    try {
      return new Response(await readFile(file), { headers: { 'Content-Type': type } });
    } catch {
      return new Response('', { status: 404 });
    }
  });

  const api = strict(namespace, {
    runtime: strict(`${namespace}.runtime`, {
      id: EXTENSION_ID,
      getManifest: () => structuredClone(manifest ?? extension.manifest),
    }),
    permissions: strict(`${namespace}.permissions`, {
      contains: async ({ origins }) => granted(origins[0]),
    }),
    storage: strict(`${namespace}.storage`, { session: storage.area, onChanged: storage.onChanged }),
  });

  const dom = new JSDOM(await readFile(path.join(extension.dir, 'diagnostics.html'), 'utf8'), {
    url: `${EXTENSION_ORIGIN}/diagnostics.html`,
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    resources: { interceptors: [serve] },
    virtualConsole,
    beforeParse(window) {
      window[namespace] = api;
    },
  });
  const { window } = dom;
  const { document } = window;
  if (document.readyState !== 'complete') {
    await new Promise((resolve) => window.addEventListener('load', resolve, { once: true }));
  }
  const text = (id) => document.getElementById(id).textContent;
  const rows = (id) =>
    [...document.querySelectorAll(`#${id} tr`)].map((row) => [...row.children].map((cell) => cell.textContent));
  await until(() => text('status') !== '', 'the first render');
  return { window, document, storage, requests, errors, text, rows, close: () => window.close() };
}

function applied(index) {
  return {
    v: 1, kind: 'applied', t: index, origin: LOOPBACK_ORIGIN, path: '/odds-cell.html',
    ruleId: 'fixture-odds-cell', matchCount: 1, attrs: ['role', 'aria-label', 'tabindex'],
  };
}

function ready(build) {
  return {
    v: 1, kind: 'ready', t: 1, origin: LOOPBACK_ORIGIN, path: '/odds-cell.html', adapter: 'webextension',
    browser: { product: 'Chrome', version: '159.0.8154.112', engine: 'Blink' }, build,
  };
}

async function record(storage, events) {
  const worker = startWorker(workerCode, { storage });
  for (const event of events) {
    const result = await worker.deliver({ type: 'fixer-event', event });
    assert.equal(result.response.ok, true);
  }
}

describe('the markup as written', () => {
  let document;
  let html = '';

  before(async () => {
    html = await readFile(path.join(WEBEXT, 'diagnostics.html'), 'utf8');
    document = new JSDOM(html).window.document;
  });

  test('declares its language and a title', () => {
    assert.equal(document.documentElement.getAttribute('lang'), 'en');
    assert.ok(document.title.trim().length > 0);
    assert.match(html, /^<!doctype html>/i);
  });

  test('has real headings in order: one h1, then h2 sections', () => {
    const headings = [...document.querySelectorAll('h1, h2, h3, h4, h5, h6')];
    assert.deepEqual(headings.map((heading) => heading.localName), ['h1', 'h2', 'h2', 'h2', 'h2']);
    assert.deepEqual(headings.map((heading) => heading.textContent), [
      'A11y Harness Fixer diagnostics', 'Build', 'Hosts', 'User scripts', 'Events',
    ]);
    assert.equal(document.querySelector('[role="heading"], [aria-level]'), null, 'no heading is faked with ARIA');
  });

  test('keeps all content in one main landmark', () => {
    assert.equal(document.querySelectorAll('main').length, 1);
    for (const child of document.body.children) {
      assert.ok(['main', 'script'].includes(child.localName), `<${child.localName}> sits outside main`);
    }
  });

  test('every table has a caption and scoped headers, and none is used for layout', () => {
    const tables = [...document.querySelectorAll('table')];
    assert.equal(tables.length, 5);
    for (const table of tables) {
      const caption = table.querySelector(':scope > caption');
      assert.ok(caption, 'a table has no caption');
      assert.equal(table.firstElementChild, caption, 'the caption is the first child of its table');
      assert.ok(caption.textContent.trim().length > 0);
      const headers = [...table.querySelectorAll('th')];
      assert.ok(headers.length > 0, `the table "${caption.textContent}" has no header cell`);
      for (const header of headers) {
        const expected = header.closest('thead') ? 'col' : 'row';
        assert.equal(header.getAttribute('scope'), expected, `a header in "${caption.textContent}" lacks scope="${expected}"`);
      }
      assert.equal(table.querySelector('table, [colspan], [rowspan]'), null);
      assert.equal(table.hasAttribute('role'), false);
    }
  });

  test('has a polite status region that is in the page from the start, and empty', () => {
    const status = document.getElementById('status');
    assert.equal(status.getAttribute('role'), 'status');
    assert.equal(status.textContent, '');
    assert.equal(status.hasAttribute('aria-live'), false, 'role="status" is already polite');
    assert.equal(document.querySelectorAll('[role="status"], [role="alert"], [aria-live]').length, 1);
    assert.equal(document.querySelector('[role="alert"], [aria-live="assertive"], dialog, [role="dialog"]'), null);
  });

  test('is keyboard operable: its only controls are native buttons in document order', () => {
    const focusable = [...document.querySelectorAll('a[href], button, input, select, textarea, summary, [tabindex], [contenteditable]')];
    assert.deepEqual(focusable.map((element) => `${element.localName}#${element.id}`), ['button#refresh', 'button#clear']);
    for (const button of focusable) {
      assert.equal(button.getAttribute('type'), 'button');
      assert.ok(button.textContent.trim().length > 0, 'a button has no accessible name');
      assert.equal(button.hasAttribute('disabled'), false);
      assert.equal(button.hasAttribute('role'), false);
      assert.equal(button.hasAttribute('aria-label'), false, 'the visible text is the name');
    }
    assert.equal(document.querySelector('[tabindex]'), null, 'no tabindex: the natural order stands');
    assert.equal(document.querySelector('[autofocus]'), null, 'the popup never takes focus for itself');
    assert.equal(document.querySelector('[aria-hidden]'), null);
  });

  test('has no inline script, inline handler, or inline style', () => {
    for (const script of document.querySelectorAll('script')) {
      assert.ok(script.getAttribute('src'));
      assert.equal(script.textContent, '');
    }
    assert.deepEqual(
      [...document.querySelectorAll('script')].map((script) => script.getAttribute('src')),
      ['diagnostics-data.generated.js', 'diagnostics.js'],
    );
    for (const element of document.querySelectorAll('*')) {
      for (const attribute of element.attributes) {
        assert.equal(/^on/i.test(attribute.name), false, `inline handler ${attribute.name}`);
        assert.notEqual(attribute.name, 'style');
      }
    }
    assert.equal(document.querySelector('style'), null);
  });

  test('the script acts on click only, writes text only, and keeps focus rings', async () => {
    const script = await readFile(path.join(WEBEXT, 'diagnostics.js'), 'utf8');
    const listened = [...script.matchAll(/addEventListener\('([a-z]+)'/g)].map((match) => match[1]);
    assert.deepEqual(listened, ['click', 'click'], 'buttons are wired with click, which a keyboard activates too');
    for (const banned of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write', '.focus(', 'autofocus', 'alert(', 'confirm(']) {
      assert.equal(script.includes(banned), false, `diagnostics.js uses ${banned}`);
    }
    const css = await readFile(path.join(WEBEXT, 'diagnostics.css'), 'utf8');
    assert.equal(/outline\s*:\s*(none|0)/.test(css), false, 'the stylesheet removes a focus indicator');
    assert.match(css, /color-scheme:\s*light dark/);
    assert.equal(/#[0-9a-f]{3,8}\b|rgb\(|hsl\(/i.test(css), false, 'colours come from the system, so contrast follows it');
  });
});

describe('the popup, rendered', () => {
  test('shows the effective host list with the access the browser reports', async () => {
    const popup = await openPopup(built.chrome, { granted: (pattern) => pattern === 'http://127.0.0.1/*' });
    assert.deepEqual(popup.rows('hosts'), [
      [LOOPBACK_ORIGIN, 'http://127.0.0.1/*', 'Granted'],
      [LIVE_ORIGIN, 'https://sportsbook.example/*', 'Not granted. Allow this site in the extension settings of the browser.'],
    ]);
    for (const header of popup.document.querySelectorAll('#hosts th')) assert.equal(header.getAttribute('scope'), 'row');
    assert.equal(popup.document.getElementById('hosts-warning').hidden, true);
    assert.deepEqual(popup.errors, []);
    popup.close();
  });

  test('warns when the loaded manifest grants different hosts than this build', async () => {
    const stale = structuredClone(built.chrome.manifest);
    stale.host_permissions = ['http://127.0.0.1/*'];
    const popup = await openPopup(built.chrome, { manifest: stale });
    const warning = popup.document.getElementById('hosts-warning');
    assert.equal(warning.hidden, false);
    assert.match(warning.textContent, /differs from this build\. Reload the extension\./);
    popup.close();
  });

  test('shows the rule count and the core and rules hashes', async () => {
    for (const target of ['chrome', 'safari']) {
      const popup = await openPopup(built[target]);
      assert.equal(popup.text('build-target'), `${target} (webextension)`);
      assert.equal(popup.text('build-version'), 'A11y Harness Fixer (development) 0.1.0');
      assert.equal(popup.text('build-rule-count'), '1 rule');
      assert.equal(popup.text('build-core-hash'), built[target].bootstrap.build.coreHash);
      assert.equal(popup.text('build-rules-hash'), built[target].bootstrap.build.rulesHash);
      assert.equal(popup.text('build-handshake'), 'No page has reported ready in this browser session.');
      popup.close();
    }
  });

  test('lists the active user scripts with the hash of each file and the hash its events carry', async () => {
    const popup = await openPopup(built.chrome);
    const [first, second] = built.chrome.bootstrap.userscripts;
    const eventHashes = built.chrome.eventHashes;
    assert.deepEqual(popup.rows('userscripts'), [
      ['fixture-focus', 'document_idle', LOOPBACK_ORIGIN, '/promo-overlay.html', first.hash, eventHashes['fixture-focus']],
      ['close-promo', 'document_end', LIVE_ORIGIN, '/event/*', second.hash, eventHashes['close-promo']],
    ]);
    assert.deepEqual(
      [...popup.document.querySelectorAll('#userscripts-table thead th')].map((header) => header.textContent),
      ['ID', 'Runs at', 'Origin', 'Pathname', 'File SHA-256', 'Hash in events'],
    );
    assert.equal(popup.document.getElementById('userscripts-table').hidden, false);
    assert.equal(popup.document.getElementById('userscripts-empty').hidden, true);
    popup.close();
  });

  test('a userscript-ran event shows the hash the table lists for that script', async () => {
    const storage = makeSessionStorage();
    const hash = built.chrome.eventHashes['fixture-focus'];
    await record(storage, [
      { v: 1, kind: 'userscript-ran', t: 2, origin: LOOPBACK_ORIGIN, path: '/promo-overlay.html', scriptId: 'fixture-focus', hash },
    ]);
    const popup = await openPopup(built.chrome, { storage });
    const [event] = popup.rows('events');
    assert.deepEqual(event.slice(1, 3), ['userscript-ran', 'fixture-focus']);
    assert.equal(event[5], `hash ${hash}`);
    const listed = popup.rows('userscripts').find((row) => row[0] === 'fixture-focus');
    assert.equal(listed[5], hash, 'the event and the table can be joined on this value');
    assert.notEqual(listed[4], hash);
    popup.close();
  });

  test('says so when no user script is packaged', async () => {
    const popup = await openPopup(built.bare);
    assert.equal(popup.document.getElementById('userscripts-table').hidden, true);
    assert.equal(popup.document.getElementById('userscripts-empty').hidden, false);
    assert.deepEqual(popup.rows('hosts').map((row) => row[0]), [LOOPBACK_ORIGIN]);
    popup.close();
  });

  test('says "Not known" for a user script whose file carries no hash of its own', async () => {
    const inputs = await writeSyntheticInputs(path.join(root, 'unstamped'), {
      scripts: [{ id: 'unstamped-script', origin: LOOPBACK_ORIGIN, pathname: '/promo-overlay.html' }],
      stamped: false,
    });
    const out = path.join(inputs.dir, 'chrome');
    await build({ target: 'chrome', bootstrap: inputs.bootstrapFile, coreDist: inputs.coreDist, out });
    const popup = await openPopup({ dir: out, manifest: await readJson(path.join(out, 'manifest.json')) });
    assert.deepEqual(popup.rows('userscripts'), [
      ['unstamped-script', 'document_idle', LOOPBACK_ORIGIN, '/promo-overlay.html', inputs.bootstrap.userscripts[0].hash, 'Not known'],
    ]);
    assert.deepEqual(popup.errors, []);
    popup.close();
  });

  test('with nothing recorded it says so in place of two empty tables', async () => {
    const popup = await openPopup(built.chrome);
    assert.equal(popup.text('status'), 'Showing 0 events.');
    assert.equal(popup.document.getElementById('events-empty').hidden, false);
    assert.equal(popup.document.getElementById('counts-table').hidden, true);
    assert.equal(popup.document.getElementById('events-table').hidden, true);
    popup.close();
  });

  test('with only malformed messages it shows the dropped count and a row of zeros per kind', async () => {
    const storage = makeSessionStorage();
    const worker = startWorker(workerCode, { storage });
    await worker.deliver({ type: 'fixer-event', event: { ...applied(1), pageText: 'Home win' } });
    const popup = await openPopup(built.chrome, { storage });
    assert.equal(
      popup.text('counts-caption'),
      'Events by kind in this browser session: 0 accepted, 1 dropped as malformed or not declared by this build',
    );
    assert.equal(popup.document.getElementById('counts-table').hidden, false);
    assert.equal(popup.document.getElementById('events-empty').hidden, true);
    assert.equal(popup.document.getElementById('events-table').hidden, true);
    assert.ok(popup.rows('counts').length >= 9);
    assert.ok(popup.rows('counts').every((row) => row[1] === '0'));
    assert.equal(popup.document.body.textContent.includes('Home win'), false);
    popup.close();
  });

  for (const namespace of ['chrome', 'browser']) {
    test(`shows what the service worker recorded, newest first (${namespace})`, async () => {
      const storage = makeSessionStorage();
      const build = built.chrome.bootstrap.build;
      await record(storage, [ready(build), applied(2), applied(3)]);
      const popup = await openPopup(built.chrome, { storage, namespace });

      assert.equal(popup.text('status'), 'Showing 3 events.');
      assert.equal(popup.text('events-caption'), 'Recent events, newest first: 3 of 3 recorded');
      assert.equal(
        popup.text('counts-caption'),
        'Events by kind in this browser session: 3 accepted, 0 dropped as malformed or not declared by this build',
      );
      const events = popup.rows('events');
      assert.deepEqual(events.map((row) => row.slice(0, 5)), [
        ['3', 'applied', 'fixture-odds-cell', LOOPBACK_ORIGIN, '/odds-cell.html'],
        ['2', 'applied', 'fixture-odds-cell', LOOPBACK_ORIGIN, '/odds-cell.html'],
        ['1', 'ready', '', LOOPBACK_ORIGIN, '/odds-cell.html'],
      ]);
      assert.equal(events[0][5], 'matches 1; attributes role, aria-label, tabindex');
      assert.equal(events[2][5], 'adapter webextension; browser Chrome 159.0.8154.112 (Blink)');
      for (const header of popup.document.querySelectorAll('#events th, #counts th')) {
        assert.equal(header.getAttribute('scope'), 'row');
      }
      const counts = Object.fromEntries(popup.rows('counts'));
      assert.equal(counts.ready, '1');
      assert.equal(counts.applied, '2');
      assert.equal(counts.drift, '0');
      assert.equal(popup.text('build-handshake'), `Matches this build (${LOOPBACK_ORIGIN}/odds-cell.html).`);
      assert.equal(popup.document.getElementById('events-table').hidden, false);
      assert.deepEqual(popup.errors, []);
      popup.close();
    });
  }

  // After a rebuild the browser keeps the worker and the content scripts it
  // loaded, while the popup's files are read from the rebuilt directory. The
  // loaded worker stores the `ready` its own core sent, and the rebuilt popup
  // compares it with the rebuilt hashes.
  test('flags a page that ran a different build than the one packaged', async () => {
    const storage = makeSessionStorage();
    const earlier = built.earlier.bootstrap.build;
    assert.notEqual(earlier.rulesHash, built.chrome.bootstrap.build.rulesHash);
    const loaded = startWorker(built.earlier.workerCode, { storage });
    assert.deepEqual((await loaded.deliver({ type: 'fixer-event', event: ready(earlier) })).response, { ok: true });
    const popup = await openPopup(built.chrome, { storage });
    assert.equal(
      popup.text('build-handshake'),
      `Differs from this build (${LOOPBACK_ORIGIN}/odds-cell.html). Reload the extension, then reload the page.`,
    );
    popup.close();
  });

  test('a ready event that names another build is not recorded by this build\'s own worker', async () => {
    const storage = makeSessionStorage();
    const worker = startWorker(workerCode, { storage });
    for (const build of [built.earlier.bootstrap.build, { coreHash: HASH, rulesHash: built.chrome.bootstrap.build.rulesHash }]) {
      assert.deepEqual((await worker.deliver({ type: 'fixer-event', event: ready(build) })).response, { ok: false });
    }
    const popup = await openPopup(built.chrome, { storage });
    assert.equal(popup.text('build-handshake'), 'No page has reported ready in this browser session.');
    assert.equal(
      popup.text('counts-caption'),
      'Events by kind in this browser session: 0 accepted, 2 dropped as malformed or not declared by this build',
    );
    assert.equal(popup.document.body.textContent.includes(HASH), false);
    popup.close();
  });

  test('new events post one polite notice and leave the tables alone until Refresh', async () => {
    const storage = makeSessionStorage();
    await record(storage, [applied(1)]);
    const popup = await openPopup(built.chrome, { storage });
    assert.equal(popup.rows('events').length, 1);

    await record(storage, [applied(2), applied(3)]);
    await until(() => popup.text('status') === 'New events were recorded. Activate Refresh to show them.', 'the notice');
    assert.equal(popup.rows('events').length, 1, 'the table is not redrawn under the reader');

    popup.document.getElementById('refresh').click();
    await until(() => popup.text('status') === 'Showing 3 events.', 'the refreshed view');
    assert.equal(popup.rows('events').length, 3);
    popup.close();
  });

  test('Clear removes the record and says so', async () => {
    const storage = makeSessionStorage();
    await record(storage, [applied(1), applied(2)]);
    const popup = await openPopup(built.chrome, { storage });
    const clear = popup.document.getElementById('clear');
    clear.focus();
    assert.equal(popup.document.activeElement, clear, 'the button takes keyboard focus');
    clear.click();
    await until(() => popup.text('status') === 'Recorded events cleared.', 'the cleared view');
    assert.equal(storage.data.has(STATE_KEY), false);
    assert.equal(popup.document.getElementById('events-table').hidden, true);
    assert.equal(popup.document.getElementById('counts-table').hidden, true);
    assert.equal(popup.document.getElementById('events-empty').hidden, false);
    assert.equal(popup.rows('events').length, 0);
    assert.equal(popup.document.activeElement, clear, 'focus stays where the person left it');
    // Clearing is not news: no "new events" notice follows it.
    await delay(1200);
    assert.equal(popup.text('status'), 'Recorded events cleared.');
    popup.close();
  });

  test('a storage failure is reported in the status region, not thrown', async () => {
    const storage = makeSessionStorage();
    storage.fail(true);
    const popup = await openPopup(built.chrome, { storage });
    assert.equal(popup.text('status'), 'Diagnostics could not be read from the extension.');
    assert.deepEqual(popup.errors, []);
    popup.close();
  });

  test('stored text is shown as text, never parsed as markup', async () => {
    const storage = makeSessionStorage();
    const hostile = '<img src=x onerror=globalThis.pwned=1><script>globalThis.pwned=1</script>';
    // Written straight into storage, around the service worker's validation.
    storage.data.set(STATE_KEY, {
      version: 1, total: 1, dropped: 0, counts: { [hostile]: 1 },
      events: [{ v: 1, kind: hostile, t: 0, origin: hostile, path: hostile, ruleId: hostile, reason: hostile }],
    });
    const popup = await openPopup(built.chrome, { storage });
    assert.equal(popup.document.querySelectorAll('img').length, 0);
    assert.equal(popup.document.querySelectorAll('script').length, 2);
    assert.equal(popup.window.pwned, undefined);
    assert.equal(popup.rows('events')[0][1], hostile);
    popup.close();
  });

  test('loads only its own packaged files and makes no other request', async () => {
    const storage = makeSessionStorage();
    await record(storage, [applied(1)]);
    const popup = await openPopup(built.chrome, { storage });
    popup.document.getElementById('refresh').click();
    await until(() => popup.text('status') === 'Showing 1 event.', 'the refreshed view');
    assert.deepEqual(popup.requests.sort(), [
      `${EXTENSION_ORIGIN}/diagnostics-data.generated.js`,
      `${EXTENSION_ORIGIN}/diagnostics.css`,
      `${EXTENSION_ORIGIN}/diagnostics.js`,
    ]);
    popup.close();
  });
});
