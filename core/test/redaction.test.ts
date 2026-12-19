import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createWebextensionHost } from '../src/adapters/webextension.ts';
import { createWkwebviewHost } from '../src/adapters/wkwebview.ts';
import { boot } from '../src/entry.ts';
import { ALLOWED, ORIGIN, oddsRule, page, sleep } from './support/dom.ts';
import { BOOTSTRAP_KEY, bootstrap, installHost, installResourceTiming, received } from './support/hosts.ts';
import type { AdapterName, Captured } from './support/hosts.ts';

// Values that must never reach a host. Each is planted somewhere the core
// reads or could read.
const SECRETS = {
  query: 'QUERYSECRET-9f3a',
  fragment: 'FRAGSECRET-77c1',
  formAttribute: 'FORMSECRET-51be',
  formTyped: 'TYPEDSECRET-08dd',
  cookie: 'COOKIESECRET-e2a4',
  pageText: 'PAGETEXT-4b6f',
  attribute: 'ATTRSECRET-c0d9',
  resourceQuery: 'RESOURCESECRET-1a2b',
  resourceFragment: 'RESFRAG-3c4d',
  title: 'TITLESECRET-5e6f',
  // Text a page or a link can put in the pathname itself.
  path: 'PATHSECRET-7d1c',
  encodedPath: 'ENCODEDSECRET-2f9e',
  // Text the page writes into the control after the rule was applied, and an
  // id it gives the element a rule refers to.
  laterText: 'LATERTEXT-6a0b',
  laterId: 'LATERID-93cc',
  // The rule's own declared name is not page data, but events carry names of
  // attributes, never their values, so it must not appear either.
  ruleLabel: 'Home win, 2.10',
};

const LONG_TEXT = `${SECRETS.pageText} `.repeat(2000);
const URL_WITH_SECRETS = `${ORIGIN}/odds-cell.html?token=${SECRETS.query}&next=/account#${SECRETS.fragment}`;

const BODY = [
  `<main><h1>Odds</h1><p id="long">${LONG_TEXT}</p>`,
  `<div id="list"><div data-testid="odds-home" data-account="${SECRETS.attribute}">2.10</div></div>`,
  `<form><input id="stake" name="stake" value="${SECRETS.formAttribute}"><input type="password" value="${SECRETS.formAttribute}"></form>`,
  `<button data-testid="market-toggle">${SECRETS.pageText}</button><div id="market-panel">${SECRETS.pageText}</div>`,
  `<div data-testid="author" role="button" aria-label="${SECRETS.attribute}" tabindex="0">3.40</div>`,
  '</main>',
].join('');

const RULES = [
  oddsRule({
    expect: {
      axRole: 'AXButton',
      axName: SECRETS.ruleLabel,
      dom: { selector: '#long', textIncludes: SECRETS.pageText },
      resources: [{ path: '/api/slip/add', initiatorType: 'fetch' }],
    },
  }),
  oddsRule({
    id: 'market',
    selector: "[data-testid='market-toggle']",
    targetHasNativeRole: true,
    patch: { 'aria-expanded': { bind: { selector: '#market-panel', when: 'visible' } }, 'aria-controls': 'market-panel' },
  }),
  oddsRule({ id: 'author', selector: "[data-testid='author']" }),
  oddsRule({ id: 'broken', patch: { role: 'button', title: SECRETS.attribute } }),
];

// Events a buggy or hostile caller might hand an adapter directly.
function hostileEvents(): unknown[] {
  const everywhere = Object.values(SECRETS).join(' ');
  return [
    {
      v: 1,
      kind: 'applied',
      t: 1,
      origin: `${ORIGIN}/?token=${SECRETS.query}`,
      path: `/odds-cell.html?token=${SECRETS.query}#${SECRETS.fragment}`,
      ruleId: everywhere,
      matchCount: 1,
      attrs: ['role', SECRETS.ruleLabel, SECRETS.attribute, `aria-label=${SECRETS.ruleLabel}`],
      reason: SECRETS.pageText,
      resource: {
        origin: `${ORIGIN}/${SECRETS.resourceQuery}`,
        pathname: `/api/slip/add?token=${SECRETS.resourceQuery}#${SECRETS.resourceFragment}`,
        initiatorType: SECRETS.pageText,
        body: SECRETS.formTyped,
        headers: { cookie: SECRETS.cookie },
      },
      scriptId: SECRETS.cookie,
      hash: SECRETS.formTyped,
      adapter: SECRETS.pageText,
      browser: { product: everywhere, version: SECRETS.cookie, engine: SECRETS.query },
      build: { coreHash: everywhere, rulesHash: SECRETS.cookie },
      text: LONG_TEXT,
      value: SECRETS.formTyped,
      cookie: SECRETS.cookie,
      href: URL_WITH_SECRETS,
      label: SECRETS.ruleLabel,
    },
    {
      v: 1,
      kind: 'resource',
      t: 2,
      origin: ORIGIN,
      path: `/odds-cell.html#${SECRETS.fragment}`,
      resource: {
        origin: ORIGIN,
        pathname: `/api/slip/add?stake=${SECRETS.formTyped}`,
        initiatorType: 'fetch',
      },
      [SECRETS.cookie]: SECRETS.cookie,
    },
    { v: 1, kind: 'skipped', t: 3, origin: ORIGIN, path: LONG_TEXT, ruleId: LONG_TEXT, hash: LONG_TEXT },
    { kind: SECRETS.pageText, text: LONG_TEXT },
  ];
}

async function everythingReported(adapter: AdapterName): Promise<{ captured: Captured; text: string }> {
  const dom = await page(BODY, { url: URL_WITH_SECRETS, head: `<title>${SECRETS.title}</title>` });
  const win: any = dom.window;
  const doc = dom.window.document;
  doc.cookie = `session=${SECRETS.cookie}`;
  (doc.getElementById('stake') as HTMLInputElement).value = SECRETS.formTyped;
  const captured = installHost(win, adapter);
  const timing = installResourceTiming(win);

  win[BOOTSTRAP_KEY] = bootstrap(adapter, RULES);
  assert.notEqual(boot(win), null);

  // A matching resource whose URL carries a query and a fragment, and one
  // the rules do not name.
  timing.emit([
    {
      name: `${ORIGIN}/api/slip/add?token=${SECRETS.resourceQuery}&stake=${SECRETS.formTyped}#${SECRETS.resourceFragment}`,
      entryType: 'resource',
      initiatorType: 'fetch',
      requestBody: SECRETS.formTyped,
      responseHeaders: SECRETS.cookie,
    },
    { name: `${ORIGIN}/api/account/${SECRETS.resourceQuery}`, entryType: 'resource', initiatorType: 'fetch' },
  ]);

  // Page activity that makes the core re-evaluate, revert, and re-apply.
  (doc.getElementById('market-panel') as Element).setAttribute('hidden', '');
  await sleep(80);
  const late = doc.createElement('div');
  late.setAttribute('data-testid', 'odds-home');
  late.setAttribute('data-account', SECRETS.attribute);
  (doc.getElementById('list') as Element).append(late);
  await sleep(80);
  late.remove();
  await sleep(80);
  // The page rewrites the text of the patched control, then renames the
  // element another rule refers to. Both make the core report drift, and a
  // drift event names attributes, never the text or the id that changed.
  const cell = doc.querySelector('[data-testid="odds-home"]') as Element;
  (cell.firstChild as Text).data = SECRETS.laterText;
  (doc.getElementById('market-panel') as Element).setAttribute('id', SECRETS.laterId);
  await sleep(80);
  win.history.pushState({}, '', `/odds-cell.html?token=${SECRETS.query}-2#${SECRETS.fragment}-2`);
  win.dispatchEvent(new win.Event('hashchange'));
  // A single-page route change that carries text in the path itself, raw and
  // percent-encoded, with the query sign encoded as well.
  win.history.pushState({}, '', `/account/${SECRETS.path}/statement`);
  win.dispatchEvent(new win.PopStateEvent('popstate'));
  win.history.pushState({}, '', `/search/${SECRETS.encodedPath}%3Ftoken%3D${SECRETS.encodedPath}`);
  (doc.getElementById('long') as Element).setAttribute('title', 'x');
  await sleep(80);
  win.history.pushState({}, '', `/elsewhere/${'x'.repeat(600)}?token=${SECRETS.query}`);
  win.dispatchEvent(new win.PopStateEvent('popstate'));
  await sleep(80);

  // And events handed straight to the adapter.
  const host =
    adapter === 'wkwebview'
      ? createWkwebviewHost({ scope: win, rules: [] })
      : createWebextensionHost({ scope: win, rules: [], allowlist: ALLOWED });
  assert.ok(host);
  for (const event of hostileEvents()) host.report(event as never);

  const bodies: string[] = [];
  for (const beacon of captured.beacons) {
    bodies.push(beacon.url);
    bodies.push(await beacon.body.text());
  }
  const text = JSON.stringify([captured.posted, captured.sent, bodies]);
  return { captured, text };
}

for (const adapter of ['wkwebview', 'webextension'] as const) {
  test(`redaction: no secret appears in any event reported through ${adapter}`, async () => {
    const { captured, text } = await everythingReported(adapter);
    const events = received(captured);
    assert.ok(events.length >= 10, `the run produced events (${events.length})`);
    for (const [name, secret] of Object.entries(SECRETS)) {
      assert.equal(text.includes(secret), false, `${name} leaked`);
    }
    assert.equal(text.includes('?'), false, 'no query string survives anywhere');
    assert.equal(text.includes('#'), false, 'no fragment survives anywhere');
    assert.equal(text.includes('token'), false);
    assert.equal(text.includes('session'), false);
    // The path of every event is one a rule declares, or the placeholder.
    for (const event of events) {
      assert.ok(['/odds-cell.html', '/'].includes(event.path) || event.path === '', `path ${event.path}`);
    }
    assert.ok(
      events.some((event) => event.kind === 'drift' && event.reason === 'schema' && event.attrs?.includes('aria-label')),
      'the text change was reported as drift',
    );
    assert.ok(
      events.some((event) => event.kind === 'drift' && event.reason === 'schema' && event.attrs?.includes('aria-controls')),
      'the renamed reference was reported as drift',
    );
  });

  test(`redaction: every event reported through ${adapter} is inside the closed schema`, async () => {
    const { captured } = await everythingReported(adapter);
    const allowed = new Set([
      'v', 'kind', 't', 'origin', 'path', 'ruleId', 'matchCount', 'attrs', 'reason',
      'resource', 'scriptId', 'hash', 'adapter', 'browser', 'build',
    ]);
    const nested: Record<string, string[]> = {
      resource: ['origin', 'pathname', 'initiatorType'],
      browser: ['product', 'version', 'engine'],
      build: ['coreHash', 'rulesHash'],
    };
    const kinds = new Set<string>();
    for (const event of received(captured)) {
      kinds.add(event.kind);
      for (const key of Object.keys(event)) assert.ok(allowed.has(key), `unexpected key ${key}`);
      for (const [key, inner] of Object.entries(nested)) {
        if (event[key] !== undefined) assert.deepEqual(Object.keys(event[key]), inner);
      }
      assert.equal(event.v, 1);
      assert.equal(typeof event.t, 'number');
      assert.equal(event.origin === ORIGIN || event.origin === 'null', true, event.origin);
      assert.ok(event.path.length <= 256);
      JSON.stringify(event, (_key, entry) => {
        if (typeof entry === 'string') assert.ok(entry.length <= 256, `string of ${entry.length} characters`);
        return entry;
      });
      if (event.attrs !== undefined) {
        assert.ok(event.attrs.length <= 16);
        for (const name of event.attrs) assert.match(name, /^(role|tabindex|aria-[a-z]+)$/);
      }
    }
    // The run really exercised the paths that read the page.
    for (const kind of ['ready', 'applied', 'skipped', 'drift', 'reverted', 'invalid-rule', 'resource']) {
      assert.ok(kinds.has(kind), `no ${kind} event was produced`);
    }
    const resources = received(captured).filter((event) => event.kind === 'resource');
    assert.deepEqual(resources[0].resource, { origin: ORIGIN, pathname: '/api/slip/add', initiatorType: 'fetch' });
  });
}

test('redaction: the webextension beacon body is exactly the sanitized event', async () => {
  const { captured } = await everythingReported('webextension');
  assert.equal(captured.beacons.length, captured.sent.length);
  for (let index = 0; index < captured.beacons.length; index += 1) {
    assert.equal(captured.beacons[index].url, `${ORIGIN}/__journal/fixer`);
    assert.deepEqual(JSON.parse(await captured.beacons[index].body.text()), (captured.sent[index] as any).event);
  }
});

// M9. The secrets above used to be planted in the query and the fragment only.
// A document that is not the page of any rule reported its whole pathname.
for (const adapter of ['wkwebview', 'webextension'] as const) {
  test(`redaction: a pathname no rule declares never reaches an event through ${adapter}`, async () => {
    for (const pathname of [
      `/reset-password/${SECRETS.path};sid=${SECRETS.cookie}`,
      `/search/${SECRETS.encodedPath}%3Ftoken%3D${SECRETS.query}`,
      `/${SECRETS.path}`,
      `/users/${SECRETS.path}@example.com/edit.html`,
    ]) {
      const dom = await page(BODY, { url: `${ORIGIN}${pathname}?x=1#f` });
      const win: any = dom.window;
      const captured = installHost(win, adapter);
      win[BOOTSTRAP_KEY] = bootstrap(adapter, RULES);
      assert.notEqual(boot(win), null);
      win.history.pushState({}, '', `/odds-cell.html`);
      win.dispatchEvent(new win.PopStateEvent('popstate'));
      win.history.pushState({}, '', pathname);
      win.dispatchEvent(new win.PopStateEvent('popstate'));
      await sleep(80);
      const events = received(captured);
      assert.ok(events.some((event) => event.kind === 'ready'), 'the core started: the origin is on the allowlist');
      assert.ok(events.some((event) => event.kind === 'reverted'), 'the run applied a rule and took it back');
      const bodies = await Promise.all(captured.beacons.map((beacon) => beacon.body.text()));
      const text = JSON.stringify([events, bodies]);
      for (const secret of [SECRETS.path, SECRETS.encodedPath, SECRETS.cookie, SECRETS.query]) {
        assert.equal(text.includes(secret), false, `${secret} leaked from ${pathname}`);
      }
      assert.deepEqual([...new Set(events.map((event) => event.path))].sort(), ['/', '/odds-cell.html'], pathname);
    }
  });
}
