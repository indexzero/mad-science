// The service worker as built: the bundled file is evaluated in a fresh
// context with stand-in extension APIs, the way a browser starts it.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { before, describe, test } from 'node:test';

import { parseUserAgent } from '../../core/src/adapters/webextension.ts';
import { EVENT_KINDS, sanitizeEvent } from '../../core/src/events.ts';
import { BROWSER_LABELS, VOCABULARY_MODULE, build, eventVocabulary } from '../build.mjs';
import { EXTENSION_ID, STATE_KEY, makeSessionStorage, startWorker } from './helpers/extension-mocks.mjs';
import { ADAPTERS_DIR, LOOPBACK_ORIGIN, scratch, standInRule, writeSyntheticInputs } from './helpers/inputs.mjs';

const MAX_EVENTS = 200;
// A well-formed SHA-256 that this build does not hold.
const FOREIGN_HASH = 'a'.repeat(64);
const LIVE_ORIGIN = 'https://sportsbook.example';
// The rule IDs and the user script the extension under test is built with.
// An event may name these and no others.
const RULE_IDS = ['fixture-odds-cell', 'fixture-promo-dialog', 'fixture-author-correct', 'fixture-drift', 'broken-rule'];
const SCRIPT_ID = 'fixture-promo-focus';

let code = '';
// The same inputs built with --no-userscripts.
let codeWithoutScripts = '';
let inputs;
// The two build hashes, and the hash the user script reports in its events.
let BUILD;
let SCRIPT_HASH;

before(async () => {
  const root = await scratch('service-worker');
  inputs = await writeSyntheticInputs(root, {
    origins: [LOOPBACK_ORIGIN, LIVE_ORIGIN],
    rules: RULE_IDS.map(standInRule),
    scripts: [{ id: SCRIPT_ID, origin: LOOPBACK_ORIGIN, pathname: '/promo-overlay.html' }],
  });
  BUILD = inputs.bootstrap.build;
  SCRIPT_HASH = inputs.eventHashes[SCRIPT_ID];
  const options = { target: 'chrome', bootstrap: inputs.bootstrapFile, coreDist: inputs.coreDist };
  await build({ ...options, out: path.join(root, 'out') });
  code = await readFile(path.join(root, 'out', 'service-worker.js'), 'utf8');
  await build({ ...options, out: path.join(root, 'out-no-userscripts'), noUserscripts: true });
  codeWithoutScripts = await readFile(path.join(root, 'out-no-userscripts', 'service-worker.js'), 'utf8');
});

function applied(index = 1) {
  return {
    v: 1,
    kind: 'applied',
    t: index + 0.5,
    origin: LOOPBACK_ORIGIN,
    path: '/odds-cell.html',
    ruleId: 'fixture-odds-cell',
    matchCount: index,
    attrs: ['role', 'aria-label', 'tabindex'],
  };
}

// One well-formed event of every kind the core defines.
function eventOfKind(kind) {
  const base = { v: 1, kind, t: 10.25, origin: LOOPBACK_ORIGIN, path: '/promo-overlay.html' };
  const extra = {
    ready: {
      adapter: 'webextension',
      browser: { product: 'Chrome', version: '159.0.8154.112', engine: 'Blink' },
      build: { ...BUILD },
    },
    applied: { ruleId: 'fixture-promo-dialog', matchCount: 1, attrs: ['role', 'aria-labelledby'] },
    skipped: { ruleId: 'fixture-author-correct', matchCount: 1, reason: 'author-semantics' },
    drift: { ruleId: 'fixture-drift', matchCount: 2, reason: 'count-mismatch' },
    reverted: { ruleId: 'fixture-drift', matchCount: 2, reason: 'count-mismatch' },
    'invalid-rule': { ruleId: 'broken-rule', reason: 'schema' },
    resource: { resource: { origin: LOOPBACK_ORIGIN, pathname: '/api/slip/add', initiatorType: 'fetch' } },
    'userscript-ran': { scriptId: SCRIPT_ID, hash: SCRIPT_HASH },
    'scope-left': { scriptId: SCRIPT_ID },
  };
  assert.ok(Object.hasOwn(extra, kind), `this test has no sample for the event kind "${kind}"`);
  return { ...base, ...extra[kind] };
}

const envelope = (event) => ({ type: 'fixer-event', event });

describe('accepted events', () => {
  test('the samples used here are events the core sanitizer returns unchanged', () => {
    assert.deepEqual(sanitizeEvent(applied()), applied());
    for (const kind of EVENT_KINDS) assert.deepEqual(sanitizeEvent(eventOfKind(kind)), eventOfKind(kind));
  });

  for (const namespaces of [['chrome'], ['browser'], ['browser', 'chrome']]) {
    test(`one event of every kind is stored and counted (${namespaces.join(' and ')})`, async () => {
      const storage = makeSessionStorage();
      const worker = startWorker(code, { storage, namespaces });
      // Where both namespaces exist the worker registers on `browser` only.
      assert.equal(worker.listeners.browser.length + worker.listeners.chrome.length, 1);
      if (namespaces.includes('browser')) assert.equal(worker.listeners.browser.length, 1);

      for (const kind of EVENT_KINDS) {
        const result = await worker.deliver(envelope(eventOfKind(kind)));
        assert.deepEqual(result, { returned: true, response: { ok: true } });
      }
      const state = storage.state();
      assert.deepEqual(state.events, EVENT_KINDS.map(eventOfKind));
      assert.deepEqual(state.counts, Object.fromEntries(EVENT_KINDS.map((kind) => [kind, 1])));
      assert.equal(state.total, EVENT_KINDS.length);
      assert.equal(state.dropped, 0);
      assert.deepEqual([...storage.data.keys()], [STATE_KEY]);
    });
  }
});

describe('dropped events', () => {
  const SECRET = 'token=SECRET-VALUE';
  const cases = [
    ['an unknown key', { ...applied(), innerText: `Home win ${SECRET}` }],
    ['an unknown key inside a nested object', { ...eventOfKind('resource'), resource: { ...eventOfKind('resource').resource, body: SECRET } }],
    ['an oversized string', { ...applied(), ruleId: `r${'x'.repeat(256)}` }],
    ['an oversized path', { ...applied(), path: `/${'p'.repeat(300)}` }],
    ['a query string in its path', { ...applied(), path: `/odds-cell.html?${SECRET}` }],
    ['a fragment in its path', { ...applied(), path: `/odds-cell.html#${SECRET}` }],
    ['a query string in a resource pathname', { ...eventOfKind('resource'), resource: { origin: LOOPBACK_ORIGIN, pathname: `/api/slip/add?${SECRET}`, initiatorType: 'fetch' } }],
    ['an unknown event kind', { ...applied(), kind: 'clicked' }],
    ['an unknown reason', { ...eventOfKind('skipped'), reason: `visible text ${SECRET}` }],
    ['an attribute name outside the allowed set', { ...applied(), attrs: ['role', 'style'] }],
    ['an attribute value in place of a name', { ...applied(), attrs: [`aria-label=${SECRET}`] }],
    ['more attribute names than the cap', { ...applied(), attrs: Array.from({ length: 17 }, () => 'role') }],
    ['an origin that carries user-info', { ...applied(), origin: 'http://owner:SECRET-VALUE@127.0.0.1:41731' }],
    ['a wrong schema version', { ...applied(), v: 2 }],
    ['a missing timestamp', (({ t, ...rest }) => rest)(applied())],
    ['a non-integer match count', { ...applied(), matchCount: 1.5 }],
    ['a string in place of an event', `applied ${SECRET}`],
    ['null in place of an event', null],
    ['an array in place of an event', [applied()]],
  ];

  for (const [name, event] of cases) {
    test(`an event with ${name} is dropped`, async () => {
      const storage = makeSessionStorage();
      const worker = startWorker(code, { storage });
      await worker.deliver(envelope(applied()));
      const result = await worker.deliver(envelope(event));
      assert.deepEqual(result, { returned: true, response: { ok: false } });
      const state = storage.state();
      assert.deepEqual(state.events, [applied()], 'only the well-formed event is stored');
      assert.equal(state.total, 1);
      assert.equal(state.counts.applied, 1);
      assert.equal(state.dropped, 1);
      assert.equal(JSON.stringify([...storage.data]).includes('SECRET'), false, 'nothing from the dropped event is kept');
    });
  }

  test('an envelope with an extra key, or without an event, is dropped', async () => {
    const storage = makeSessionStorage();
    const worker = startWorker(code, { storage });
    for (const message of [{ ...envelope(applied()), tabId: 7 }, { type: 'fixer-event' }, { type: 'fixer-event', payload: applied() }]) {
      assert.deepEqual(await worker.deliver(message), { returned: true, response: { ok: false } });
    }
    assert.deepEqual(storage.state().events, []);
    assert.equal(storage.state().dropped, 3);
  });
});

// A content script of this extension can call runtime.sendMessage itself (an
// owner user script can), so the worker cannot assume that what arrives came
// through the core's reporter. Every event below has the right shape; what
// is wrong is a name. The worker gives the sanitizer the names this build
// declares, so none of these is stored or shown.
describe('events that name something this build does not declare', () => {
  const SECRET = 'Lakers to win 2.10 Stake 25.00 Account 4111 1111 1111 1111';
  const readyWith = (browser) => ({ ...eventOfKind('ready'), browser });
  const chrome = { product: 'Chrome', version: '159.0.8154.112', engine: 'Blink' };
  const cases = [
    ['page text as the browser product', () => readyWith({ ...chrome, product: SECRET })],
    ['page text as the browser engine', () => readyWith({ ...chrome, engine: SECRET })],
    ['page text as the browser version', () => readyWith({ ...chrome, version: SECRET })],
    ['a word in place of a version number', () => readyWith({ ...chrome, version: 'SECRET-TOKEN' })],
    ['a version with a word after the number', () => readyWith({ ...chrome, version: '159.0 SECRET' })],
    ['a long run of digits as a version', () => readyWith({ ...chrome, version: '4111111111111111' })],
    ['a version with five parts', () => readyWith({ ...chrome, version: '1.2.3.4.5' })],
    ['a product that is not one of the fixed labels', () => readyWith({ ...chrome, product: 'SECRET-Browser' })],
    ['a rule ID this build does not hold', () => ({ ...applied(), ruleId: 'SECRET-session-9f8e7d6c5b4a' })],
    ['a rule ID that differs from a declared one by case', () => ({ ...applied(), ruleId: 'Fixture-Odds-Cell' })],
    ['a script ID this build does not package', () => ({ ...eventOfKind('scope-left'), scriptId: 'SECRET-script' })],
    ['a script ID from another build', () => ({ ...eventOfKind('scope-left'), scriptId: 'close-promo' })],
    ['a token in place of the script hash', () => ({ ...eventOfKind('userscript-ran'), hash: 'SECRET-card-4111111111111111' })],
    ['a well-formed hash that is not this script\'s', () => ({ ...eventOfKind('userscript-ran'), hash: FOREIGN_HASH })],
    ['the hash of the script file, which no event carries', () => ({ ...eventOfKind('userscript-ran'), hash: inputs.bootstrap.userscripts[0].hash })],
    ['build hashes of another build', () => ({ ...eventOfKind('ready'), build: { coreHash: FOREIGN_HASH, rulesHash: BUILD.rulesHash } })],
    ['tokens in place of the build hashes', () => ({ ...eventOfKind('ready'), build: { coreHash: 'SECRET', rulesHash: 'SECRET-2' } })],
    ['an origin that is not on the allowlist', () => ({ ...applied(), origin: 'https://secret.evil.example' })],
    ['a host that only starts with an allowlisted one', () => ({ ...applied(), origin: 'http://127.0.0.1.secret.example:41731' })],
    ['a host that only ends with an allowlisted one', () => ({ ...applied(), origin: 'https://secret-sportsbook.example' })],
    ['a subdomain of an allowlisted host', () => ({ ...applied(), origin: 'https://secret.sportsbook.example' })],
    ['an allowlisted host under the other scheme', () => ({ ...applied(), origin: 'https://127.0.0.1:41731' })],
    ['the origin "null" of an opaque document', () => ({ ...applied(), origin: 'null' })],
  ];

  for (const [name, make] of cases) {
    test(`an event with ${name} is dropped`, async () => {
      const event = make();
      // On shape alone the sanitizer returns this event unchanged, which is
      // why a worker that gave it no vocabulary stored it.
      assert.deepEqual(sanitizeEvent(event), event);
      const storage = makeSessionStorage();
      const worker = startWorker(code, { storage });
      await worker.deliver(envelope(applied()));
      const result = await worker.deliver(envelope(event));
      assert.deepEqual(result, { returned: true, response: { ok: false } });
      const state = storage.state();
      assert.deepEqual(state.events, [applied()], 'only the declared event is stored');
      assert.equal(state.total, 1);
      assert.equal(state.dropped, 1);
      const kept = JSON.stringify([...storage.data]);
      for (const leaked of ['SECRET', 'secret', '4111', FOREIGN_HASH]) {
        assert.equal(kept.includes(leaked), false, `"${leaked}" from the dropped event was kept`);
      }
    });
  }

  const browsers = [
    ['Chrome', { product: 'Chrome', version: '159.0.8154.112', engine: 'Blink' }],
    ['Chrome with a reduced version', { product: 'Chrome', version: '159.0.0.0', engine: 'Blink' }],
    ['Safari', { product: 'Safari', version: '27.2', engine: 'WebKit' }],
    ['Safari with a patch version', { product: 'Safari', version: '18.3.1', engine: 'WebKit' }],
    ['an unrecognised WebKit browser', { product: 'unknown', version: 'unknown', engine: 'WebKit' }],
    ['an unrecognised browser', { product: 'unknown', version: 'unknown', engine: 'unknown' }],
  ];
  for (const [name, browser] of browsers) {
    test(`a ready event from ${name} is stored`, async () => {
      const storage = makeSessionStorage();
      const worker = startWorker(code, { storage });
      const event = readyWith(browser);
      assert.deepEqual(await worker.deliver(envelope(event)), { returned: true, response: { ok: true } });
      assert.deepEqual(storage.state().events, [event]);
    });
  }

  test('the fixed labels are the words the core uses for a browser, and its versions are plain numbers', async () => {
    const userAgents = [
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.8154.112 Safari/537.36',
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chromium/159.0.8154.112 Safari/537.36',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Safari/605.1.15',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3.1 Safari/605.1.15',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)',
      'Mozilla/5.0 (darwin) AppleWebKit/537.36 (KHTML, like Gecko) jsdom/31.0.1',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:140.0) Gecko/20100101 Firefox/140.0',
      '',
    ];
    const seen = new Set();
    for (const userAgent of userAgents) {
      const browser = parseUserAgent(userAgent);
      assert.ok(BROWSER_LABELS.includes(browser.product), `the core names a product "${browser.product}" that build.mjs does not list`);
      assert.ok(BROWSER_LABELS.includes(browser.engine), `the core names an engine "${browser.engine}" that build.mjs does not list`);
      seen.add(browser.product).add(browser.engine);
      // What the core's reporter would send from this browser is stored.
      const storage = makeSessionStorage();
      const worker = startWorker(code, { storage });
      const result = await worker.deliver(envelope(readyWith(browser)));
      assert.deepEqual(result.response, { ok: true }, `a ready event from "${userAgent}" was dropped: ${JSON.stringify(browser)}`);
    }
    assert.deepEqual([...seen].sort(), [...BROWSER_LABELS].sort(), 'every listed label is one the core produces');
  });

  test('a page on another port of an allowlisted host is heard: the core reports ready there and enforces the port itself', async () => {
    const storage = makeSessionStorage();
    const worker = startWorker(code, { storage });
    for (const origin of ['http://127.0.0.1:8888', 'https://sportsbook.example', 'https://sportsbook.example:8443']) {
      const event = { ...eventOfKind('ready'), origin };
      assert.deepEqual(await worker.deliver(envelope(event)), { returned: true, response: { ok: true } }, origin);
    }
    assert.equal(storage.state().total, 3);
  });

  test('built with --no-userscripts, the worker hears no user script', async () => {
    const storage = makeSessionStorage();
    const worker = startWorker(codeWithoutScripts, { storage });
    for (const kind of ['userscript-ran', 'scope-left']) {
      assert.deepEqual(await worker.deliver(envelope(eventOfKind(kind))), { returned: true, response: { ok: false } });
    }
    assert.deepEqual(await worker.deliver(envelope(applied())), { returned: true, response: { ok: true } });
    assert.equal(storage.state().dropped, 2);
    assert.equal(codeWithoutScripts.includes(SCRIPT_HASH), false);
    assert.equal(codeWithoutScripts.includes(SCRIPT_ID), false);
  });

  test('the vocabulary is exactly what the build declares', () => {
    const userscripts = inputs.bootstrap.userscripts.map((script) => ({ ...script, eventHash: inputs.eventHashes[script.id] }));
    assert.deepEqual(eventVocabulary(inputs.bootstrap, userscripts), {
      ids: [...RULE_IDS, SCRIPT_ID].sort(),
      hashes: [BUILD.coreHash, BUILD.rulesHash, SCRIPT_HASH].sort(),
      labels: [...BROWSER_LABELS],
      hosts: ['http://127.0.0.1', 'https://sportsbook.example'],
    });
    assert.deepEqual(eventVocabulary(inputs.bootstrap, []).ids, [...RULE_IDS].sort());
    assert.deepEqual(eventVocabulary(inputs.bootstrap, []).hashes, [BUILD.coreHash, BUILD.rulesHash].sort());
    // A script whose event hash is not known adds its ID and no hash.
    const unknown = eventVocabulary(inputs.bootstrap, userscripts.map((script) => ({ ...script, eventHash: null })));
    assert.deepEqual(unknown.ids, [...RULE_IDS, SCRIPT_ID].sort());
    assert.deepEqual(unknown.hashes, [BUILD.coreHash, BUILD.rulesHash].sort());
    // Two ports of one host are one host, as they are one match pattern.
    const twoPorts = structuredClone(inputs.bootstrap);
    twoPorts.allowlist.origins = ['http://127.0.0.1:41731', 'http://127.0.0.1:41732', 'http://localhost:41731'];
    assert.deepEqual(eventVocabulary(twoPorts, []).hosts, ['http://127.0.0.1', 'http://localhost']);
    // The names are in the built worker as data, and the file hash of the
    // user script, which no event carries, is not among them.
    for (const name of [...RULE_IDS, SCRIPT_ID, BUILD.coreHash, BUILD.rulesHash, SCRIPT_HASH]) {
      assert.ok(code.includes(JSON.stringify(name)), `${name} is not in the built worker`);
    }
    assert.equal(code.includes(inputs.bootstrap.userscripts[0].hash), false);
  });
});

describe('messages that are not for this listener', () => {
  test('another message type is left alone and touches no storage', async () => {
    const storage = makeSessionStorage();
    const worker = startWorker(code, { storage });
    for (const message of [{ type: 'GET_STATUS' }, { event: applied() }, 'fixer-event', null, undefined, 42, [envelope(applied())]]) {
      const result = await worker.deliver(message);
      assert.equal(result.returned, false);
    }
    assert.deepEqual(storage.calls, { get: 0, set: 0, remove: 0 });
  });

  test('a sender that is not this extension is not heard', async () => {
    const storage = makeSessionStorage();
    const worker = startWorker(code, { storage });
    for (const sender of [{ id: 'someotherextensionid' }, {}, null, undefined, { id: EXTENSION_ID.toUpperCase() }]) {
      const result = await worker.deliver(envelope(applied()), sender);
      assert.equal(result.returned, false);
    }
    assert.deepEqual(storage.calls, { get: 0, set: 0, remove: 0 });
    assert.equal(storage.state(), undefined);
  });
});

describe('the ring buffer', () => {
  test('holds at most 200 events and keeps the newest', async () => {
    const storage = makeSessionStorage();
    const worker = startWorker(code, { storage });
    for (let index = 1; index <= 250; index += 1) {
      await worker.deliver(envelope(applied(index)));
      assert.ok(storage.state().events.length <= MAX_EVENTS, `the buffer grew past ${MAX_EVENTS} at event ${index}`);
    }
    const state = storage.state();
    assert.equal(state.events.length, MAX_EVENTS);
    assert.deepEqual(state.events.map((event) => event.matchCount), Array.from({ length: MAX_EVENTS }, (_, i) => i + 51));
    assert.equal(state.total, 250);
    assert.equal(state.counts.applied, 250);
  });

  test('250 overlapping messages lose no update', async () => {
    const storage = makeSessionStorage();
    const worker = startWorker(code, { storage });
    const results = await Promise.all(
      Array.from({ length: 250 }, (_, i) => worker.deliver(envelope(applied(i + 1)))),
    );
    assert.ok(results.every((result) => result.response.ok === true));
    const state = storage.state();
    assert.equal(state.total, 250);
    assert.equal(state.counts.applied, 250);
    assert.equal(state.events.length, MAX_EVENTS);
    assert.equal(new Set(state.events.map((event) => event.matchCount)).size, MAX_EVENTS);
  });

  test('a record that came back from storage malformed is rebuilt, not trusted', async () => {
    const storage = makeSessionStorage();
    storage.data.set(STATE_KEY, {
      version: 1,
      total: 'many',
      dropped: -4,
      counts: { applied: 'lots', invented: 9 },
      events: [
        ...Array.from({ length: 300 }, (_, i) => applied(i + 1)),
        { kind: 'applied', innerText: 'page text' },
        // Well-formed, but naming a rule this build does not hold.
        { ...applied(301), ruleId: 'left-by-another-build' },
        'text',
      ],
    });
    const worker = startWorker(code, { storage });
    await worker.deliver(envelope(eventOfKind('ready')));
    const state = storage.state();
    assert.equal(state.events.length, MAX_EVENTS);
    assert.ok(state.events.every((event) => sanitizeEvent(event) !== null && !Object.hasOwn(event, 'innerText')));
    assert.equal(JSON.stringify(state).includes('left-by-another-build'), false);
    assert.deepEqual(state.events.at(-1), eventOfKind('ready'));
    assert.deepEqual(Object.keys(state.counts), [...EVENT_KINDS]);
    assert.equal(state.counts.applied, 0);
    assert.equal(state.counts.ready, 1);
    assert.equal(state.total, 1);
    assert.equal(state.dropped, 0);
  });
});

describe('no state in globals, no network, no page action', () => {
  test('a worker restarted before every message keeps the same record', async () => {
    const kept = makeSessionStorage();
    const restarted = makeSessionStorage();
    const longLived = startWorker(code, { storage: kept });
    for (let index = 1; index <= 230; index += 1) {
      const message = index % 10 === 0 ? envelope({ ...applied(index), extra: true }) : envelope(applied(index));
      await longLived.deliver(message);
      // A fresh context each time: nothing in memory survives between messages.
      await startWorker(code, { storage: restarted }).deliver(message);
    }
    assert.deepEqual(restarted.state(), kept.state());
    assert.equal(kept.state().events.length, MAX_EVENTS);
    assert.equal(kept.state().dropped, 23);
  });

  test('the worker adds no global and registers exactly one listener, synchronously', () => {
    const storage = makeSessionStorage();
    const baseline = ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts', 'navigator', 'URL', 'chrome'];
    const worker = startWorker(code, { storage });
    assert.deepEqual(worker.globals().sort(), baseline.sort());
    assert.equal(worker.listeners.chrome.length, 1);
  });

  test('each message takes the lock once and makes one read and one write', async () => {
    const storage = makeSessionStorage();
    const locks = { names: [], request(name, task) { this.names.push(name); return task(); } };
    const worker = startWorker(code, { storage, locks });
    await worker.deliver(envelope(applied(1)));
    await worker.deliver(envelope({ ...applied(2), extra: true }));
    assert.equal(locks.names.length, 2);
    assert.equal(new Set(locks.names).size, 1);
    assert.deepEqual(storage.calls, { get: 2, set: 2, remove: 0 });
  });

  test('it still records events where Web Locks are missing', async () => {
    const storage = makeSessionStorage();
    const worker = startWorker(code, { storage, locks: null });
    for (let index = 1; index <= 3; index += 1) await worker.deliver(envelope(applied(index)));
    assert.equal(storage.state().total, 3);
  });

  test('a storage failure is answered, not thrown', async () => {
    const storage = makeSessionStorage();
    storage.fail(true);
    const worker = startWorker(code, { storage });
    assert.deepEqual(await worker.deliver(envelope(applied())), { returned: true, response: { ok: false } });
  });

  test('nothing reaches the network and no other extension API is read', async () => {
    const storage = makeSessionStorage();
    const worker = startWorker(code, { storage });
    await worker.deliver(envelope(applied()));
    await worker.deliver(envelope({ ...applied(), extra: 1 }));
    await worker.deliver({ type: 'other' });
    // The stand-in APIs throw on any member outside runtime.id,
    // runtime.onMessage, and storage.session, so reaching here means none was
    // read. The traps below would have recorded any network call.
    assert.deepEqual(worker.network, []);
  });

  test('the built worker holds no network, scripting, or tab API', () => {
    for (const banned of [
      /\bfetch\s*\(/, /XMLHttpRequest/, /WebSocket/, /EventSource/, /sendBeacon/, /importScripts/,
      /\.scripting\b/, /\.tabs\b/, /executeScript/, /\.webRequest\b/, /declarativeNetRequest/,
      /\.debugger\b/, /\.cookies\b/, /\.windows\b/, /\.action\b/, /\.alarms\b/, /\bsetInterval\b/,
    ]) {
      assert.equal(banned.test(code), false, `the built service worker matches ${banned}`);
    }
  });
});

describe('the sanitizer comes from the core', () => {
  test('the bundle contains core/src/events.ts and the source does not restate the schema', async () => {
    assert.match(code, /\/\/ \.\.\/core\/src\/events\.ts/);
    const source = await readFile(path.join(ADAPTERS_DIR, 'webext', 'service-worker.js'), 'utf8');
    assert.match(source, /import \{[^}]*\bsanitizeEvent\b[^}]*\} from '\.\.\/\.\.\/core\/src\/events\.ts';/);
    for (const term of ['userscript-ran', 'invalid-rule', 'author-semantics', 'count-mismatch', 'matchCount', 'aria-', 'initiatorType']) {
      assert.equal(source.includes(term), false, `the worker source names "${term}", which belongs to the core schema`);
    }
  });

  test('the sanitizer is always given the vocabulary the build generated', async () => {
    const source = await readFile(path.join(ADAPTERS_DIR, 'webext', 'service-worker.js'), 'utf8');
    assert.match(source, new RegExp(`^import VOCABULARY from '${VOCABULARY_MODULE}';$`, 'm'));
    const calls = [...source.matchAll(/\bsanitizeEvent\(([^)]*\)?)\)/g)].map((match) => match[1]);
    assert.deepEqual(calls, ['candidate, vocabularyFor(candidate)'], 'every call passes a vocabulary');
    // The generated module is data in the bundle, not a file beside it.
    assert.match(code, new RegExp(`^ {2}// ${VOCABULARY_MODULE}\\n {2}var \\w+ = \\{ ids: \\[`, 'm'));
    // No rule ID, hash, or host is written in the hand-written source.
    for (const name of [...RULE_IDS, SCRIPT_ID, '127.0.0.1', 'sportsbook']) {
      assert.equal(source.includes(name), false, `the worker source names "${name}"`);
    }
    assert.equal(/[0-9a-f]{64}/.test(source), false);
  });

  test('the worker source declares no mutable top-level binding', async () => {
    const source = await readFile(path.join(ADAPTERS_DIR, 'webext', 'service-worker.js'), 'utf8');
    const topLevel = source.split('\n').filter((line) => /^(let|var|const)\b/.test(line));
    assert.ok(topLevel.length > 0);
    for (const line of topLevel) {
      assert.match(line, /^const [A-Z_]+ = ('[^']*'|\d+);$/, `top-level binding is not a literal constant: ${line}`);
    }
  });
});
