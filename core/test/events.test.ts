import assert from 'node:assert/strict';
import { test } from 'node:test';

import { EVENT_KINDS, MAX_ATTRS, MAX_STRING, makeEvent, readyFields, sanitizeEvent } from '../src/events.ts';
import { ATTRIBUTE_NAMES } from '../src/schema.ts';
import { BUILD, ORIGIN } from './support/dom.ts';

const BASE = { v: 1, kind: 'applied', t: 12.5, origin: ORIGIN, path: '/odds-cell.html' };

test('events: a full, well-formed event survives unchanged', () => {
  const event = {
    ...BASE,
    ruleId: 'fixture-odds-cell',
    matchCount: 1,
    attrs: ['role', 'aria-label', 'tabindex'],
    reason: 'schema',
    resource: { origin: ORIGIN, pathname: '/api/slip/add', initiatorType: 'fetch' },
    scriptId: 'fixture-promo-focus',
    hash: 'a'.repeat(64),
    adapter: 'webextension',
    browser: { product: 'Chrome', version: '159.0.8154.112', engine: 'Blink' },
    build: BUILD,
  };
  assert.deepEqual(sanitizeEvent(event), event);
  assert.notEqual(sanitizeEvent(event), event, 'the event is rebuilt, never passed through');
});

test('events: every kind is accepted and nothing else is', () => {
  for (const kind of EVENT_KINDS) assert.equal(sanitizeEvent({ ...BASE, kind })?.kind, kind);
  assert.equal(EVENT_KINDS.length, 9);
  for (const kind of ['click', 'READY', '', undefined, 7, null]) {
    assert.equal(sanitizeEvent({ ...BASE, kind }), null, String(kind));
  }
  for (const input of [null, undefined, 'applied', 7, [], [BASE]]) {
    assert.equal(sanitizeEvent(input), null);
  }
});

test('events: unknown keys are dropped', () => {
  const clean = sanitizeEvent({
    ...BASE,
    text: 'page text',
    value: 'form value',
    url: `${ORIGIN}/odds-cell.html?token=abc`,
    cookie: 'session=1',
    selector: '#slip',
    nested: { anything: true },
  });
  assert.deepEqual(clean, BASE);
});

test('events: the output key set is closed', () => {
  const allowed = [
    'v',
    'kind',
    't',
    'origin',
    'path',
    'ruleId',
    'matchCount',
    'attrs',
    'reason',
    'resource',
    'scriptId',
    'hash',
    'adapter',
    'browser',
    'build',
  ];
  const hostile: Record<string, unknown> = { ...BASE };
  for (const key of allowed) if (!(key in hostile)) hostile[key] = { toString: () => 'x' };
  hostile.extra = 'x';
  const clean = sanitizeEvent(hostile) as Record<string, unknown>;
  for (const key of Object.keys(clean)) assert.ok(allowed.includes(key), key);
  assert.deepEqual(Object.keys(clean), ['v', 'kind', 't', 'origin', 'path'], 'wrongly typed values remove their keys');
});

test('events: every string is capped at 256 characters', () => {
  const long = 'a'.repeat(5000);
  const clean = sanitizeEvent({
    ...BASE,
    path: `/${long}`,
    ruleId: long,
    scriptId: long,
    hash: long,
    resource: { origin: ORIGIN, pathname: `/${long}`, initiatorType: 'fetch' },
    browser: { product: long, version: long, engine: long },
    build: { coreHash: long, rulesHash: long },
  });
  assert.ok(clean);
  const lengths: number[] = [];
  JSON.stringify(clean, (_key, entry) => {
    if (typeof entry === 'string') lengths.push(entry.length);
    return entry;
  });
  assert.ok(lengths.length >= 12);
  assert.ok(Math.max(...lengths) <= MAX_STRING);
  assert.equal(clean.path.length, MAX_STRING);
  assert.equal(clean.ruleId?.length, MAX_STRING);
});

test('events: attrs keep allowed attribute names only, at most 16', () => {
  const clean = sanitizeEvent({
    ...BASE,
    attrs: ['role', 'Home win, 2.10', 'onclick', 'role', 7, null, 'aria-label', 'data-testid', 'keyboardActivation'],
  });
  assert.deepEqual(clean?.attrs, ['role', 'aria-label']);
  const many = sanitizeEvent({ ...BASE, attrs: [...ATTRIBUTE_NAMES, ...ATTRIBUTE_NAMES, 'class', 'style'] });
  assert.deepEqual(many?.attrs, [...ATTRIBUTE_NAMES]);
  assert.ok(ATTRIBUTE_NAMES.length <= MAX_ATTRS);
  assert.equal(sanitizeEvent({ ...BASE, attrs: 'role' })?.attrs, undefined);
});

test('events: a query string or fragment is stripped from path and resource.pathname', () => {
  const clean = sanitizeEvent({
    ...BASE,
    path: '/odds-cell.html?token=abc#slip',
    resource: { origin: ORIGIN, pathname: '/api/slip/add#frag?x=1', initiatorType: 'fetch' },
  });
  assert.equal(clean?.path, '/odds-cell.html');
  assert.equal(clean?.resource?.pathname, '/api/slip/add');
  assert.equal(sanitizeEvent({ ...BASE, path: '?only=query' })?.path, '');
  assert.equal(sanitizeEvent({ ...BASE, path: 42 })?.path, '');
});

test('events: text that is not a pathname is not kept as a path', () => {
  for (const path of ['some page text', '/two words', 'relative/path', 'blank', '/tab\there', '/caf\u00e9', '']) {
    assert.equal(sanitizeEvent({ ...BASE, path })?.path, '', JSON.stringify(path));
    assert.equal(
      sanitizeEvent({ ...BASE, resource: { origin: ORIGIN, pathname: path, initiatorType: 'fetch' } })?.resource,
      undefined,
      JSON.stringify(path),
    );
  }
  assert.equal(sanitizeEvent({ ...BASE, path: '/caf%C3%A9/a%20b' })?.path, '/caf%C3%A9/a%20b');
});

test('events: with a vocabulary, an identifier the host did not declare is dropped', () => {
  const known = { ids: ['fixture-odds-cell', 'fixture-promo-focus'], hashes: [BUILD.coreHash, BUILD.rulesHash], labels: ['Chrome', '159.0.0.0', 'Blink'] };
  const declared = {
    ...BASE,
    ruleId: 'fixture-odds-cell',
    scriptId: 'fixture-promo-focus',
    hash: BUILD.coreHash,
    browser: { product: 'Chrome', version: '159.0.0.0', engine: 'Blink' },
    build: BUILD,
  };
  assert.deepEqual(sanitizeEvent(declared, known), declared);
  const undeclared = sanitizeEvent(
    {
      ...BASE,
      ruleId: 'session-4f2a',
      scriptId: 'typed-by-the-user',
      hash: 'e'.repeat(64),
      browser: { product: 'Chrome', version: 'card-4111', engine: 'Blink' },
      build: { coreHash: BUILD.coreHash, rulesHash: 'secret' },
    },
    known,
  );
  assert.deepEqual(undeclared, BASE);
  const nothing = { ids: [], hashes: [], labels: [] };
  assert.deepEqual(sanitizeEvent(declared, nothing), BASE);
});

test('events: an origin that is not a plain origin becomes "null"', () => {
  for (const origin of [
    `${ORIGIN}/odds-cell.html?token=abc`,
    `${ORIGIN}?token=abc`,
    `${ORIGIN}#frag`,
    'https://user:pw@sportsbook.example',
    'javascript:alert(1)',
    'page text',
    '',
    42,
    undefined,
  ]) {
    assert.equal(sanitizeEvent({ ...BASE, origin })?.origin, 'null', String(origin));
  }
  for (const origin of [ORIGIN, 'https://sportsbook.example', 'https://sportsbook.example:8443', 'http://[::1]:8080']) {
    assert.equal(sanitizeEvent({ ...BASE, origin })?.origin, origin);
  }
});

test('events: values of the wrong shape remove their key', () => {
  const clean = sanitizeEvent({
    ...BASE,
    t: 'now',
    ruleId: 'has space and <markup>',
    matchCount: -1,
    reason: 'because',
    resource: { origin: ORIGIN, pathname: 'relative', initiatorType: 'fetch' },
    scriptId: { id: 'x' },
    hash: 'not a hash!',
    adapter: 'firefox',
    browser: { product: 'Chrome', version: '1' },
    build: { coreHash: 'abc' },
  });
  assert.deepEqual(clean, { ...BASE, t: 0 });
  for (const matchCount of [1.5, Number.NaN, Number.POSITIVE_INFINITY, '2', 2 ** 60]) {
    assert.equal(sanitizeEvent({ ...BASE, matchCount })?.matchCount, undefined, String(matchCount));
  }
  assert.equal(sanitizeEvent({ ...BASE, matchCount: 0 })?.matchCount, 0);
  assert.equal(sanitizeEvent({ ...BASE, t: Number.POSITIVE_INFINITY })?.t, 0);
  assert.equal(sanitizeEvent({ ...BASE, v: 2 })?.v, 1);
});

test('events: a resource needs a pathname and an initiator type', () => {
  assert.equal(sanitizeEvent({ ...BASE, resource: { origin: ORIGIN, pathname: '/api' } })?.resource, undefined);
  for (const initiatorType of ['Fetch Request', 'password', 'FETCH', 'fetch ', '', 7]) {
    assert.equal(
      sanitizeEvent({ ...BASE, resource: { origin: ORIGIN, pathname: '/api', initiatorType } })?.resource,
      undefined,
      String(initiatorType),
    );
  }
  assert.deepEqual(
    sanitizeEvent({ ...BASE, resource: { origin: 'nonsense', pathname: '/api', initiatorType: 'xmlhttprequest', method: 'POST' } })
      ?.resource,
    { origin: 'null', pathname: '/api', initiatorType: 'xmlhttprequest' },
  );
});

test('events: a hostile object cannot make the sanitizer throw', () => {
  const hostile = new Proxy(
    {},
    {
      get() {
        throw new Error('trap');
      },
    },
  );
  assert.equal(sanitizeEvent(hostile), null);
  const getter = { ...BASE };
  Object.defineProperty(getter, 'ruleId', {
    enumerable: true,
    get() {
      throw new Error('getter');
    },
  });
  assert.equal(sanitizeEvent(getter), null);
});

test('events: makeEvent stamps the origin and the declared path it is given, and nothing else', () => {
  assert.deepEqual(makeEvent('drift', ORIGIN, '/odds-cell.html', 3, { ruleId: 'r', matchCount: 2 }), {
    v: 1,
    kind: 'drift',
    t: 3,
    origin: ORIGIN,
    path: '/odds-cell.html',
    ruleId: 'r',
    matchCount: 2,
  });
  // It takes no location object, so it cannot read the address of the page.
  assert.equal(makeEvent.length, 4);
  assert.deepEqual(readyFields('wkwebview', { product: 'WKWebView', version: '605.1.15', engine: 'WebKit' }, BUILD), {
    adapter: 'wkwebview',
    browser: { product: 'WKWebView', version: '605.1.15', engine: 'WebKit' },
    build: BUILD,
  });
});
