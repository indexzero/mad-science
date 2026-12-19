import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  createWebextensionHost,
  journalEndpoint,
  parseUserAgent,
  resolveRuntime,
} from '../src/adapters/webextension.ts';
import { createWkwebviewHost, wkwebviewMetadata } from '../src/adapters/wkwebview.ts';
import { boot } from '../src/entry.ts';
import { makeEvent } from '../src/events.ts';
import { ALLOWED, BUILD, LIVE_ORIGIN, ORIGIN, attributeSnapshot, flush, oddsRule, page, sleep } from './support/dom.ts';
import { BOOTSTRAP_KEY, bootstrap, installHost, installResourceTiming, received } from './support/hosts.ts';
import type { AdapterName, Captured, Namespace } from './support/hosts.ts';

const BODY = [
  '<main><h1>Odds</h1>',
  '<div id="list"><div data-testid="odds-home">2.10</div></div>',
  '<button data-testid="market-toggle">More markets</button><div id="market-panel" hidden>Markets</div>',
  '<div data-testid="author" role="button" aria-label="Away win, 3.40" tabindex="0">3.40</div>',
  '<span class="twice">a</span><span class="twice">b</span>',
  '<p id="slip-count">0</p></main>',
].join('');

// One bundle exercising applied, a binding, skipped, drift, and invalid-rule.
const RULES = [
  oddsRule(),
  oddsRule({
    id: 'market',
    selector: "[data-testid='market-toggle']",
    targetHasNativeRole: true,
    patch: { 'aria-expanded': { bind: { selector: '#market-panel', when: 'visible' } }, 'aria-controls': 'market-panel' },
  }),
  oddsRule({ id: 'author', selector: "[data-testid='author']" }),
  oddsRule({ id: 'twice', selector: '.twice', patch: { role: 'listitem' } }),
  oddsRule({ id: 'broken', patch: { role: 'tab' } }),
  oddsRule({ id: 'elsewhere', scope: { scheme: 'http', host: '127.0.0.1', port: 41731, path: '/other.html', frame: 'top' } }),
];

type Run = { dom: Awaited<ReturnType<typeof page>>; captured: Captured };

async function through(adapter: AdapterName, namespace?: Namespace, url?: string): Promise<Run> {
  const dom = await page(BODY, url === undefined ? {} : { url });
  const win: any = dom.window;
  const captured = installHost(win, adapter, { namespace });
  win[BOOTSTRAP_KEY] = bootstrap(adapter, RULES);
  assert.notEqual(boot(win), null);

  // Then the same page activity under each adapter.
  const doc = dom.window.document;
  (doc.getElementById('market-panel') as Element).removeAttribute('hidden');
  await sleep(90);
  const late = doc.createElement('div');
  late.setAttribute('data-testid', 'odds-home');
  (doc.getElementById('list') as Element).append(late);
  await sleep(90);
  return { dom, captured };
}

const EXPECTED_KINDS = ['ready', 'invalid-rule', 'applied', 'applied', 'skipped', 'drift', 'reverted', 'drift'];

test('adapters: the same bundle and document give the same events and DOM through both', async () => {
  const webkit = await through('wkwebview');
  const portable = await through('webextension', 'browser');
  const legacy = await through('webextension', 'chrome');

  const kinds = (run: Run): string[] => received(run.captured).map((event) => event.kind);
  assert.deepEqual(kinds(webkit), EXPECTED_KINDS);
  assert.deepEqual(kinds(portable), EXPECTED_KINDS);
  assert.deepEqual(kinds(legacy), EXPECTED_KINDS);

  // Beyond the kinds, every field but the clock, the adapter name, and the
  // engine metadata is identical.
  const comparable = (run: Run) =>
    received(run.captured).map((event) => {
      const { t, adapter, browser, ...rest } = event;
      assert.equal(typeof t, 'number');
      return rest;
    });
  assert.deepEqual(comparable(portable), comparable(webkit));
  assert.deepEqual(comparable(legacy), comparable(webkit));

  const markup = (run: Run): string => run.dom.window.document.documentElement.outerHTML;
  assert.equal(markup(portable), markup(webkit));
  assert.equal(markup(legacy), markup(webkit));
  const doc = webkit.dom.window.document;
  assert.equal((doc.querySelector('[data-testid="market-toggle"]') as Element).getAttribute('aria-expanded'), 'true');
  assert.equal((doc.querySelector('[data-testid="odds-home"]') as Element).getAttribute('role'), null);

  assert.equal(received(webkit.captured)[0].adapter, 'wkwebview');
  assert.equal(received(portable.captured)[0].adapter, 'webextension');
  assert.deepEqual(received(webkit.captured)[0].build, BUILD);
  assert.equal(received(webkit.captured)[1].ruleId, 'broken');
});

test('adapters: wkwebview posts sanitized events to webkit.messageHandlers.fixer and never beacons', async () => {
  const { captured } = await through('wkwebview');
  assert.equal(captured.posted.length, EXPECTED_KINDS.length);
  assert.deepEqual(captured.sent, []);
  assert.deepEqual(captured.beacons, [], 'the WKWebView adapter has no network path');
  assert.deepEqual((captured.posted[0] as any).browser, { product: 'WKWebView', version: '537.36', engine: 'WebKit' });
});

test('adapters: webextension sends { type: "fixer-event", event } with runtime.sendMessage', async () => {
  const { captured } = await through('webextension', 'browser');
  assert.equal(captured.sent.length, EXPECTED_KINDS.length);
  for (const message of captured.sent as any[]) {
    assert.deepEqual(Object.keys(message), ['type', 'event']);
    assert.equal(message.type, 'fixer-event');
  }
  assert.deepEqual(captured.posted, []);
});

test('adapters: the beacon carries the same sanitized event to the allowlisted loopback journal', async () => {
  const { captured } = await through('webextension', 'browser');
  assert.equal(captured.beacons.length, captured.sent.length);
  const bodies: unknown[] = [];
  for (const beacon of captured.beacons) {
    assert.equal(beacon.url, `${ORIGIN}/__journal/fixer`);
    assert.equal(beacon.body.type, 'application/json');
    bodies.push(JSON.parse(await beacon.body.text()));
  }
  assert.deepEqual(bodies, received(captured));
});

test('adapters: the beacon is sent only for an allowlisted loopback 127.0.0.1 origin', () => {
  const allow = [ORIGIN, 'http://localhost:41731', LIVE_ORIGIN];
  assert.equal(journalEndpoint(`${ORIGIN}/odds-cell.html?token=abc#x`, allow), `${ORIGIN}/__journal/fixer`);
  const refused: [string, string, string[]][] = [
    ['a loopback port that is not on the allowlist', 'http://127.0.0.1:3000/app', allow],
    ['an empty allowlist', `${ORIGIN}/odds-cell.html`, []],
    ['localhost, even when allowlisted', 'http://localhost:41731/odds-cell.html', allow],
    ['an allowlisted https origin', `${LIVE_ORIGIN}/event/1`, allow],
    ['https on the loopback address', 'https://127.0.0.1:41731/odds-cell.html', allow],
    ['a lookalike host', 'http://127.0.0.1.evil.example:41731/odds-cell.html', allow],
    ['user-info in front of another host', 'http://127.0.0.1:41731@evil.example/odds-cell.html', allow],
    ['credentials on the loopback address', 'http://user:pw@127.0.0.1:41731/odds-cell.html', allow],
    ['the default port', 'http://127.0.0.1/odds-cell.html', ['http://127.0.0.1:80']],
    ['another loopback address', 'http://127.0.0.2:41731/odds-cell.html', allow],
    ['a file URL', 'file:///tmp/odds-cell.html', allow],
    ['about:blank', 'about:blank', allow],
    ['not a URL', 'odds-cell.html', allow],
  ];
  for (const [label, href, list] of refused) assert.equal(journalEndpoint(href, list), null, label);
});

test('adapters: no beacon leaves a document that is not on an allowlisted loopback origin', async () => {
  for (const url of ['http://127.0.0.1:3000/odds-cell.html', 'http://localhost:41731/odds-cell.html', `${LIVE_ORIGIN}/odds-cell.html`]) {
    const dom = await page(BODY, { url });
    const win: any = dom.window;
    const captured = installHost(win, 'webextension');
    const host = createWebextensionHost({ scope: win, rules: [], allowlist: [ORIGIN, 'http://localhost:41731', LIVE_ORIGIN] });
    assert.ok(host);
    host.report(makeEvent('ready', win.location.origin, '/', 1));
    assert.equal(captured.sent.length, 1, url);
    assert.deepEqual(captured.beacons, [], url);
  }
});

test('adapters: resolveRuntime prefers browser and falls back to chrome', () => {
  const portable = { sendMessage() {} };
  const legacy = { sendMessage() {} };
  assert.equal(resolveRuntime({ browser: { runtime: portable }, chrome: { runtime: legacy } }), portable);
  assert.equal(resolveRuntime({ chrome: { runtime: legacy } }), legacy);
  assert.equal(resolveRuntime({ browser: { runtime: portable } }), portable);
  // A browser namespace without a usable runtime falls through to chrome.
  assert.equal(resolveRuntime({ browser: {}, chrome: { runtime: legacy } }), legacy);
  assert.equal(resolveRuntime({ browser: { runtime: { id: 'x' } }, chrome: { runtime: legacy } }), legacy);
  assert.equal(resolveRuntime({}), null);
  assert.equal(resolveRuntime({ browser: null, chrome: undefined }), null);
  assert.equal(resolveRuntime({ chrome: { runtime: {} } }), null);
  const throwing = {
    get browser(): never {
      throw new Error('denied');
    },
    chrome: { runtime: legacy },
  };
  assert.equal(resolveRuntime(throwing), legacy);
});

test('adapters: a rejected, throwing, or missing receiver is swallowed', async () => {
  const rejections: unknown[] = [];
  const onRejection = (reason: unknown): void => {
    rejections.push(reason);
  };
  process.on('unhandledRejection', onRejection);
  try {
    const behaviours: [string, () => unknown][] = [
      ['a rejected promise', () => Promise.reject(new Error('Could not establish connection. Receiving end does not exist.'))],
      ['a synchronous throw', () => {
        throw new Error('Extension context invalidated.');
      }],
      ['no return value', () => undefined],
      ['a non-promise return value', () => true],
    ];
    for (const [label, sendMessage] of behaviours) {
      const dom = await page(BODY);
      const win: any = dom.window;
      installHost(win, 'webextension', { namespace: 'chrome', sendMessage });
      win[BOOTSTRAP_KEY] = bootstrap('webextension', RULES);
      assert.doesNotThrow(() => boot(win), label);
      const cell = dom.window.document.querySelector('[data-testid="odds-home"]') as Element;
      assert.equal(cell.getAttribute('role'), 'button', `${label}: the core still works`);
    }
    await sleep(20);
    assert.deepEqual(rejections, []);
  } finally {
    process.off('unhandledRejection', onRejection);
  }
});

test('adapters: a missing host API means the core does not start', async () => {
  for (const adapter of ['wkwebview', 'webextension'] as const) {
    const dom = await page(BODY);
    const win: any = dom.window;
    const before = dom.window.document.documentElement.outerHTML;
    win[BOOTSTRAP_KEY] = bootstrap(adapter, RULES);
    assert.equal(boot(win), null);
    assert.equal(dom.window.document.documentElement.outerHTML, before);
    assert.equal(BOOTSTRAP_KEY in win, false);
  }
  assert.equal(createWkwebviewHost({ scope: {}, rules: [] }), null);
  assert.equal(createWkwebviewHost({ scope: { webkit: { messageHandlers: {} } }, rules: [] }), null);
  assert.equal(createWebextensionHost({ scope: {}, rules: [], allowlist: ALLOWED }), null);
});

test('adapters: a handler that throws or rejects is swallowed', async () => {
  for (const postMessage of [
    () => {
      throw new Error('handler gone');
    },
    () => Promise.reject(new Error('no reply')),
  ]) {
    const dom = await page(BODY);
    const win: any = dom.window;
    win.webkit = { messageHandlers: { fixer: { postMessage } } };
    win[BOOTSTRAP_KEY] = bootstrap('wkwebview', RULES);
    assert.doesNotThrow(() => boot(win));
    await flush();
  }
});

test('adapters: metadata comes from the user agent', () => {
  assert.deepEqual(
    parseUserAgent(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36',
    ),
    { product: 'Chrome', version: '159.0.0.0', engine: 'Blink' },
  );
  assert.deepEqual(
    parseUserAgent(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Safari/605.1.15',
    ),
    { product: 'Safari', version: '27.2', engine: 'WebKit' },
  );
  assert.deepEqual(parseUserAgent('curl/8'), { product: 'unknown', version: 'unknown', engine: 'unknown' });
  assert.deepEqual(
    wkwebviewMetadata({
      navigator: { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)' },
    }),
    { product: 'WKWebView', version: '605.1.15', engine: 'WebKit' },
  );
  assert.deepEqual(wkwebviewMetadata({}), { product: 'WKWebView', version: 'unknown', engine: 'WebKit' });
});

test('entry: with no bootstrap it does nothing', async () => {
  const dom = await page(BODY);
  const win: any = dom.window;
  const captured = installHost(win, 'wkwebview');
  const before = dom.window.document.documentElement.outerHTML;
  assert.equal(boot(win), null);
  assert.equal(boot(null), null);
  assert.equal(boot(undefined), null);
  assert.equal(boot({}), null);
  await sleep(70);
  assert.deepEqual(captured.posted, []);
  assert.equal(dom.window.document.documentElement.outerHTML, before);
});

test('entry: the bootstrap is read once and deleted', async () => {
  const dom = await page(BODY);
  const win: any = dom.window;
  const captured = installHost(win, 'wkwebview');
  win[BOOTSTRAP_KEY] = bootstrap('wkwebview', RULES);
  assert.notEqual(boot(win), null);
  assert.equal(Object.hasOwn(win, BOOTSTRAP_KEY), false);
  const count = captured.posted.length;
  // A second run of the bundle finds nothing and starts nothing.
  assert.equal(boot(win), null);
  assert.equal(captured.posted.length, count);
});

test('entry: a bootstrap that cannot be deleted is cleared', async () => {
  const dom = await page(BODY);
  const win: any = dom.window;
  installHost(win, 'wkwebview');
  Object.defineProperty(win, BOOTSTRAP_KEY, { configurable: false, writable: true, value: bootstrap('wkwebview', RULES) });
  assert.notEqual(boot(win), null);
  assert.equal(win[BOOTSTRAP_KEY], undefined);
  assert.equal(boot(win), null);
});

test('entry: an invalid bootstrap reports invalid-rule or does nothing, and never throws', async () => {
  const reported: [string, Record<string, unknown>][] = [
    ['an unknown bootstrap key', bootstrap('wkwebview', RULES, { extra: true })],
    ['a bundle that is not an object', bootstrap('wkwebview', RULES, { bundle: 'rules' })],
    ['a bundle of the wrong version', bootstrap('wkwebview', RULES, { bundle: { version: 2, rules: [] } })],
    ['a bundle with an unknown key', bootstrap('wkwebview', RULES, { bundle: { version: 1, rules: [], more: 1 } })],
    ['a missing build', bootstrap('wkwebview', RULES, { build: undefined })],
    ['a build with an extra key', bootstrap('wkwebview', RULES, { build: { ...BUILD, time: 'now' } })],
    ['a build hash that is not a token', bootstrap('wkwebview', RULES, { build: { coreHash: 'a b', rulesHash: 'c' } })],
  ];
  for (const [label, value] of reported) {
    const dom = await page(BODY);
    const win: any = dom.window;
    const captured = installHost(win, 'wkwebview');
    const before = dom.window.document.documentElement.outerHTML;
    win[BOOTSTRAP_KEY] = value;
    assert.equal(boot(win), null, label);
    assert.deepEqual(
      captured.posted.map((event: any) => [event.kind, event.reason, event.ruleId]),
      [['invalid-rule', 'schema', undefined]],
      label,
    );
    assert.equal(dom.window.document.documentElement.outerHTML, before, label);
    assert.equal(BOOTSTRAP_KEY in win, false, label);
  }

  const silent: [string, unknown][] = [
    // With no valid allowlist no origin is known to be the owner's, so the
    // bundle cannot tell this document from any other and says nothing.
    ['a missing allowlist', bootstrap('wkwebview', RULES, { allowlist: undefined })],
    ['a wildcard allowlist entry', bootstrap('wkwebview', RULES, { allowlist: { version: 1, origins: ['https://*.example'] } })],
    ['an allowlist that omits this origin', bootstrap('wkwebview', RULES, { allowlist: { version: 1, origins: [LIVE_ORIGIN] }, extra: true })],
    ['an unknown adapter', bootstrap('wkwebview', RULES, { adapter: 'firefox' })],
    ['no adapter', bootstrap('wkwebview', RULES, { adapter: undefined })],
    ['a string', 'bootstrap'],
    ['null', null],
    ['an array', [bootstrap('wkwebview', RULES)]],
    ['a number', 7],
  ];
  for (const [label, value] of silent) {
    const dom = await page(BODY);
    const win: any = dom.window;
    const captured = installHost(win, 'wkwebview');
    const before = dom.window.document.documentElement.outerHTML;
    win[BOOTSTRAP_KEY] = value;
    assert.equal(boot(win), null, label);
    assert.deepEqual(captured.posted, [], label);
    assert.equal(dom.window.document.documentElement.outerHTML, before, label);
    assert.equal(BOOTSTRAP_KEY in win, false, label);
  }
});

test('entry: a bootstrap whose accessors throw is contained', async () => {
  const dom = await page(BODY);
  const win: any = dom.window;
  installHost(win, 'wkwebview');
  win[BOOTSTRAP_KEY] = new Proxy(
    {},
    {
      get() {
        throw new Error('trap');
      },
      ownKeys() {
        throw new Error('trap');
      },
    },
  );
  assert.equal(boot(win), null);
});

test('entry: an empty bundle starts, reports ready, and changes nothing', async () => {
  const dom = await page(BODY);
  const win: any = dom.window;
  const captured = installHost(win, 'wkwebview');
  const before = dom.window.document.documentElement.outerHTML;
  win[BOOTSTRAP_KEY] = bootstrap('wkwebview', []);
  assert.notEqual(boot(win), null);
  await sleep(70);
  assert.deepEqual(captured.posted.map((event: any) => event.kind), ['ready']);
  assert.equal(dom.window.document.documentElement.outerHTML, before);
});

for (const adapter of ['wkwebview', 'webextension'] as const) {
  test(`unmatched page: a document no rule matches is byte-identical through ${adapter}`, async () => {
    const dom = await page(
      [
        '<main><h1>Unmatched</h1>',
        '<div class="market"><span>Draw</span> <span>3.10</span></div>',
        '<form><label for="q">Search</label><input id="q" name="q" value="typed"></form>',
        '<p id="status">Nothing has happened.</p></main>',
      ].join(''),
      { url: `${ORIGIN}/unmatched.html?ref=home#top`, head: '<style>.market { display: flex }</style>' },
    );
    const win: any = dom.window;
    const doc = dom.window.document;
    const before = doc.documentElement.outerHTML;
    const attributesBefore = attributeSnapshot(doc);
    const captured = installHost(win, adapter);
    const globalsBefore = Object.getOwnPropertyNames(win).sort();

    win[BOOTSTRAP_KEY] = bootstrap(adapter, RULES);
    assert.notEqual(boot(win), null);
    // Page activity after start must not draw the core in either.
    (doc.getElementById('status') as Element).setAttribute('title', 'changed');
    (doc.getElementById('status') as Element).removeAttribute('title');
    win.dispatchEvent(new win.Event('hashchange'));
    win.dispatchEvent(new win.Event('popstate'));
    win.dispatchEvent(new win.Event('pageshow'));
    await sleep(120);

    assert.equal(doc.documentElement.outerHTML, before);
    assert.deepEqual(attributeSnapshot(doc), attributesBefore);
    assert.deepEqual(Object.getOwnPropertyNames(win).sort(), globalsBefore, 'no global is left behind');
    assert.deepEqual(
      received(captured).map((event) => event.kind),
      ['ready', 'invalid-rule'],
      'only the start and the bad rule are reported; no rule is in scope',
    );
    assert.equal(received(captured)[0].path, '/', 'a page no rule declares reports no pathname');
  });
}

// M9. The extension manifests match http://127.0.0.1/* on every port, because
// a match pattern cannot name one, so this bundle is injected into whatever
// else runs on the loopback address. It used to send `ready` with the full
// pathname from any such document and then observe all of it.
const FOREIGN = [
  'http://127.0.0.1:8888/notebooks/clients/acme-merger/notes.ipynb',
  'http://localhost:3000/admin/users/jane.doe@example.com/edit',
  'http://127.0.0.1:41732/odds-cell.html',
  'http://localhost:41731/odds-cell.html',
  'https://sportsbook.example.evil.example/event/1',
  `http://user:pw@127.0.0.1:41731/odds-cell.html`,
];

for (const adapter of ['wkwebview', 'webextension'] as const) {
  test(`entry: on an origin off the allowlist the bundle sends, observes, and listens to nothing (${adapter})`, async () => {
    for (const url of FOREIGN) {
      for (const invalid of [false, true]) {
        const dom = await page(BODY, { url });
        const win: any = dom.window;
        const doc = dom.window.document;
        const captured = installHost(win, adapter);
        const before = doc.documentElement.outerHTML;
        const listened: string[] = [];
        for (const target of [win, doc]) {
          const add = target.addEventListener.bind(target);
          target.addEventListener = (type: string, ...rest: unknown[]) => {
            listened.push(type);
            add(type, ...rest);
          };
        }
        let observers = 0;
        const RealObserver = win.MutationObserver;
        win.MutationObserver = class extends RealObserver {
          constructor(callback: MutationCallback) {
            super(callback);
            observers += 1;
          }
        };
        const timing = installResourceTiming(win);

        win[BOOTSTRAP_KEY] = bootstrap(adapter, RULES, invalid ? { extra: true } : {});
        assert.equal(boot(win), null, url);
        assert.equal(BOOTSTRAP_KEY in win, false, 'the bootstrap is still consumed');

        (doc.getElementById('slip-count') as Element).setAttribute('title', 'x');
        win.dispatchEvent(new win.Event('popstate'));
        win.dispatchEvent(new win.Event('pageshow'));
        timing.emit([{ name: `${ORIGIN}/api/slip/add`, entryType: 'resource', initiatorType: 'fetch' }]);
        await sleep(80);

        assert.deepEqual(received(captured), [], `${url}: no event`);
        assert.deepEqual(captured.beacons, [], `${url}: no beacon`);
        assert.deepEqual(listened, [], `${url}: no listener`);
        assert.equal(observers, 0, `${url}: no mutation observer`);
        assert.equal(timing.observers.length, 0, `${url}: no resource observer`);
        assert.equal((doc.getElementById('slip-count') as Element).getAttribute('title'), 'x');
        (doc.getElementById('slip-count') as Element).removeAttribute('title');
        assert.equal(doc.documentElement.outerHTML, before, url);
      }
    }
  });

  test(`entry: on an allowlisted origin a page no rule declares is reported without its pathname (${adapter})`, async () => {
    const dom = await page(BODY, { url: `${LIVE_ORIGIN}/account/statements/2026/SECRET-STATEMENT?id=7#top` });
    const win: any = dom.window;
    const captured = installHost(win, adapter);
    win[BOOTSTRAP_KEY] = bootstrap(adapter, RULES);
    assert.notEqual(boot(win), null);
    await sleep(80);
    const events = received(captured);
    assert.deepEqual(events.map((event) => [event.kind, event.origin, event.path]), [
      ['ready', LIVE_ORIGIN, '/'],
      ['invalid-rule', LIVE_ORIGIN, '/'],
    ]);
    assert.equal(JSON.stringify(events).includes('SECRET'), false);
    assert.deepEqual(captured.beacons, [], 'and the journal copy is for the loopback fixture origin only');
  });
}

test('entry: a rule event names the rule’s own path or pattern, and ready names the pattern that matched', async () => {
  const dom = await page('<div data-testid="odds-home">2.10</div>', { url: `${LIVE_ORIGIN}/event/SECRET-EVENT-ID/markets` });
  const win: any = dom.window;
  const captured = installHost(win, 'wkwebview');
  const live = oddsRule({
    id: 'live-cell',
    scope: { scheme: 'https', host: 'sportsbook.example', pathname: '/event/*', frame: 'top' },
  });
  win[BOOTSTRAP_KEY] = bootstrap('wkwebview', [live]);
  assert.notEqual(boot(win), null);
  await sleep(20);
  assert.deepEqual(
    received(captured).map((event) => [event.kind, event.path]),
    [
      ['ready', '/event/*'],
      ['applied', '/event/*'],
    ],
  );
  assert.equal(JSON.stringify(received(captured)).includes('SECRET'), false);
});
