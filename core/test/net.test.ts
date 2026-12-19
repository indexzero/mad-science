import assert from 'node:assert/strict';
import { test } from 'node:test';

import { startCore } from '../src/core.ts';
import { observeResources } from '../src/net.ts';
import { BUILD, FakeClock, ORIGIN, compile, oddsRule, page, recorder } from './support/dom.ts';
import { installResourceTiming } from './support/hosts.ts';

const CELL = '<div data-testid="odds-home">2.10</div>';
const EXPECTING = oddsRule({
  expect: { resources: [{ path: '/api/slip/add', initiatorType: 'fetch' }] },
});
const ELSEWHERE = oddsRule({
  id: 'other-page',
  scope: { scheme: 'http', host: '127.0.0.1', port: 41731, path: '/other.html', frame: 'top' },
  expect: { resources: [{ path: '/api/slip/remove', initiatorType: 'fetch' }] },
});

function entry(name: string, initiatorType = 'fetch', entryType = 'resource') {
  return { name, entryType, initiatorType };
}

test('net: observes buffered resource entries and nothing else', async () => {
  const dom = await page(CELL);
  const timing = installResourceTiming(dom.window);
  observeResources({ window: dom.window, expected: () => new Set(), report: () => {} });
  assert.equal(timing.observers.length, 1);
  assert.deepEqual(timing.observers[0].options, { type: 'resource', buffered: true });
});

test('net: reports only resources an in-scope rule expects', async () => {
  const dom = await page(CELL);
  const timing = installResourceTiming(dom.window);
  const log = recorder();
  startCore({
    window: dom.window,
    host: log.host(compile(EXPECTING, ELSEWHERE)),
    adapter: 'wkwebview',
    build: BUILD,
    clock: new FakeClock(),
  });
  timing.emit([
    entry(`${ORIGIN}/api/slip/add?token=abc&stake=25#frag`),
    entry(`${ORIGIN}/api/slip/remove`),
    entry(`${ORIGIN}/api/slip/add/extra`),
    entry(`${ORIGIN}/api/slip/addendum`),
    entry(`${ORIGIN}/sportsbook.css`, 'link'),
    entry(`${ORIGIN}/api/slip/add`, 'fetch', 'navigation'),
    entry('not a url'),
    entry('https://cdn.example/api/slip/add', 'xmlhttprequest'),
    entry(`${ORIGIN}/api/slip/add`, 'something new'),
  ]);
  assert.deepEqual(
    log.of('resource').map((event) => event.resource),
    [
      { origin: ORIGIN, pathname: '/api/slip/add', initiatorType: 'fetch' },
      { origin: ORIGIN, pathname: '/api/slip/add', initiatorType: 'other' },
    ],
    'the same pathname on an origin no rule declares is not a resource the rule expects',
  );
  for (const event of log.of('resource')) {
    assert.deepEqual(Object.keys(event), ['v', 'kind', 't', 'origin', 'path', 'resource']);
    assert.equal(event.path, '/odds-cell.html');
  }
});

test('net: which paths are expected follows the current scope', async () => {
  const dom = await page(CELL);
  const timing = installResourceTiming(dom.window);
  const log = recorder();
  startCore({
    window: dom.window,
    host: log.host(compile(EXPECTING, ELSEWHERE)),
    adapter: 'wkwebview',
    build: BUILD,
    clock: new FakeClock(),
  });
  dom.window.history.pushState({}, '', '/other.html');
  timing.emit([entry(`${ORIGIN}/api/slip/add`), entry(`${ORIGIN}/api/slip/remove`)]);
  assert.deepEqual(
    log.of('resource').map((event) => event.resource?.pathname),
    ['/api/slip/remove'],
  );
});

test('net: reads only the name, entry type, and initiator type of an entry', async () => {
  const dom = await page(CELL);
  const timing = installResourceTiming(dom.window);
  const reported: unknown[] = [];
  observeResources({
    window: dom.window,
    expected: () => new Set([`${ORIGIN}/api/slip/add`]),
    report: (signature) => reported.push(signature),
  });
  const touched = new Set<string>();
  const guarded = new Proxy(entry(`${ORIGIN}/api/slip/add?token=abc`), {
    get(target, key) {
      touched.add(String(key));
      return Reflect.get(target, key);
    },
  });
  timing.emit([guarded]);
  assert.deepEqual(reported, [{ origin: ORIGIN, pathname: '/api/slip/add', initiatorType: 'fetch' }]);
  assert.deepEqual([...touched].sort(), ['entryType', 'initiatorType', 'name']);
});

test('net: stops after its per-document limit and says so once', async () => {
  const dom = await page(CELL);
  const timing = installResourceTiming(dom.window);
  const log = recorder();
  startCore({
    window: dom.window,
    host: log.host(compile(EXPECTING)),
    adapter: 'wkwebview',
    build: BUILD,
    clock: new FakeClock(),
  });
  const burst = Array.from({ length: 300 }, () => entry(`${ORIGIN}/api/slip/add`));
  timing.emit(burst);
  timing.emit(burst);
  assert.equal(log.of('resource').length, 256);
  assert.deepEqual(log.of('skipped').map((event) => event.reason), ['budget']);
  assert.equal(timing.observers[0].disconnected, true);
});

test('net: without resource timing it does nothing', async () => {
  const dom = await page(CELL);
  assert.equal((dom.window as any).PerformanceObserver, undefined);
  const observer = observeResources({
    window: dom.window,
    expected: () => {
      throw new Error('must not be asked');
    },
    report: () => {
      throw new Error('must not report');
    },
  });
  assert.doesNotThrow(() => observer.stop());
});

test('net: an observer that cannot start is contained', async () => {
  const dom = await page(CELL);
  (dom.window as any).PerformanceObserver = class {
    observe(): void {
      throw new TypeError('entry type not supported');
    }

    disconnect(): void {}
  };
  const observer = observeResources({ window: dom.window, expected: () => new Set(), report: () => {} });
  assert.doesNotThrow(() => observer.stop());
});

test('net: stop disconnects the observer', async () => {
  const dom = await page(CELL);
  const timing = installResourceTiming(dom.window);
  const reported: unknown[] = [];
  const observer = observeResources({
    window: dom.window,
    expected: () => new Set([`${ORIGIN}/api/slip/add`]),
    report: (signature) => reported.push(signature),
  });
  observer.stop();
  assert.equal(timing.observers[0].disconnected, true);
  timing.observers[0].callback({ getEntries: () => [entry(`${ORIGIN}/api/slip/add`)] });
  assert.deepEqual(reported, []);
});

// M9. A resource used to be matched by pathname on any origin, so the origin
// of whatever third party served that pathname was written into an event.
test('net: a resource is reported only from the document origin or an origin the rule declares', async () => {
  const dom = await page(CELL);
  const timing = installResourceTiming(dom.window);
  const log = recorder();
  const declared = oddsRule({
    expect: {
      resources: [
        { path: '/api/slip/add', initiatorType: 'fetch' },
        { path: '/v1/odds', initiatorType: 'fetch', origin: 'https://api.sportsbook.example' },
      ],
    },
  });
  startCore({ window: dom.window, host: log.host(compile(declared)), adapter: 'wkwebview', build: BUILD, clock: new FakeClock() });
  timing.emit([
    entry('https://uid-48213-jane-doe.tracker.example/api/slip/add?x=1'),
    entry('https://user:pw@other.example/api/slip/add', 'img'),
    entry('https://api.sportsbook.example/api/slip/add'),
    entry(`${ORIGIN}/v1/odds`),
    entry('http://127.0.0.1:9999/api/slip/add'),
    entry('https://api.sportsbook.example/v1/odds?market=SECRET'),
    entry('https://user:pw@api.sportsbook.example/v1/odds'),
    entry(`${ORIGIN}/api/slip/add`),
  ]);
  assert.deepEqual(
    log.of('resource').map((event) => event.resource),
    [
      { origin: 'https://api.sportsbook.example', pathname: '/v1/odds', initiatorType: 'fetch' },
      { origin: 'https://api.sportsbook.example', pathname: '/v1/odds', initiatorType: 'fetch' },
      { origin: ORIGIN, pathname: '/api/slip/add', initiatorType: 'fetch' },
    ],
  );
  assert.ok(!JSON.stringify(log.events).includes('tracker'), 'no undeclared origin reaches an event');
  assert.ok(!JSON.stringify(log.events).includes('SECRET'));
});
