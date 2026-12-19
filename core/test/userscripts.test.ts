import assert from 'node:assert/strict';
import { test } from 'node:test';

import { launchUserScript } from '../src/adapters/userscript.ts';
import type { FixerEvent } from '../src/events.ts';
import { collectUserScripts, deriveSiteScript, validateRegistry } from '../src/schema.ts';
import type { UserScriptEntry } from '../src/schema.ts';
import { startUserScript } from '../src/userscripts.ts';
import type { UserScriptContext, UserScriptDefinition } from '../src/userscripts.ts';
import { ALLOWED, LIVE_ORIGIN, ORIGIN, page, sleep } from './support/dom.ts';
import { installHost, received } from './support/hosts.ts';

const HASH = 'ab'.repeat(32);
const SITE = 'https://whatslip.com';
const SITE_ALLOWED = [...ALLOWED, SITE, 'https://whatslip.com:8443', 'http://localhost:3000'];

function entry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'fixture-promo-focus',
    enabled: true,
    scope: { origin: ORIGIN, pathname: '/promo-overlay.html', frame: 'top' },
    file: 'fixture-promo-focus.js',
    runAt: 'document_idle',
    ...overrides,
  };
}

const exists = (file: string): boolean => ['fixture-promo-focus.js', 'second.js'].includes(file);

function registry(...scripts: unknown[]) {
  return validateRegistry({ version: 1, scripts }, ALLOWED, exists);
}

function rejectsEntry(script: unknown, why: RegExp, label: string): void {
  const result = registry(script);
  assert.equal(result.ok, false, label);
  assert.deepEqual(result.scripts, [], label);
  assert.equal(result.invalid.length, 1, label);
  assert.match(result.invalid[0].errors.join(' | '), why, label);
}

test('registry: a valid registry loads', () => {
  const result = registry(
    entry(),
    entry({ id: 'second', enabled: false, file: 'second.js', runAt: 'document_start', scope: { origin: LIVE_ORIGIN, pathname: '/event/*' } }),
  );
  assert.equal(result.ok, true);
  assert.deepEqual(result.scripts, [
    {
      id: 'fixture-promo-focus',
      enabled: true,
      scope: { origin: ORIGIN, pathname: '/promo-overlay.html', frame: 'top' },
      file: 'fixture-promo-focus.js',
      runAt: 'document_idle',
      source: 'registry',
    },
    {
      id: 'second',
      enabled: false,
      scope: { origin: LIVE_ORIGIN, pathname: '/event/*', frame: 'top' },
      file: 'second.js',
      runAt: 'document_start',
      source: 'registry',
    },
  ]);
  assert.deepEqual(result.files, ['fixture-promo-focus.js', 'second.js']);
});

test('registry: unknown keys are rejected at every level', () => {
  rejectsEntry(entry({ world: 'MAIN' }), /script has unknown key "world"/, 'entry');
  rejectsEntry(
    entry({ scope: { origin: ORIGIN, pathname: '/*', frame: 'top', host: '127.0.0.1' } }),
    /scope has unknown key "host"/,
    'scope',
  );
  rejectsEntry(
    entry({ scope: { origin: ORIGIN, pathname: '/*', frame: { origin: LIVE_ORIGIN, all: true } } }),
    /scope\.frame/,
    'frame',
  );
  const top = validateRegistry({ version: 1, scripts: [], remote: 'https://cdn.example' }, ALLOWED, exists);
  assert.equal(top.ok, false);
  assert.match(top.errors.join(' '), /registry has unknown key "remote"/);
});

test('registry: an origin off the allowlist is rejected', () => {
  rejectsEntry(entry({ scope: { origin: 'https://elsewhere.example', pathname: '/*', frame: 'top' } }), /not on the allowlist/, 'origin');
  rejectsEntry(entry({ scope: { origin: 'http://127.0.0.1:9999', pathname: '/*', frame: 'top' } }), /not on the allowlist/, 'port');
  rejectsEntry(
    entry({ scope: { origin: ORIGIN, pathname: '/*', frame: { origin: 'https://elsewhere.example' } } }),
    /frame\.origin is not on the allowlist/,
    'frame origin',
  );
  rejectsEntry(entry({ scope: { origin: `${ORIGIN}/`, pathname: '/*', frame: 'top' } }), /scope\.origin/, 'origin with a path');
});

test('registry: a wildcard host is rejected', () => {
  rejectsEntry(entry({ scope: { origin: 'https://*.sportsbook.example', pathname: '/*', frame: 'top' } }), /wildcard host/, 'subdomain');
  rejectsEntry(entry({ scope: { origin: 'https://*', pathname: '/*', frame: 'top' } }), /wildcard host/, 'any host');
  rejectsEntry(entry({ scope: { origin: '*', pathname: '/*', frame: 'top' } }), /wildcard host/, 'bare');
});

test('registry: a bad pathname pattern is rejected', () => {
  for (const pathname of ['event/*', '/event/:id?', '/event/(\\d+)', '/*/x', '/event*', '', undefined, 7]) {
    rejectsEntry(entry({ scope: { origin: ORIGIN, pathname, frame: 'top' } }), /scope\.pathname/, String(pathname));
  }
});

test('registry: a duplicate or empty id is rejected', () => {
  rejectsEntry(entry({ id: '' }), /script\.id must be a non-empty string/, 'empty');
  rejectsEntry(entry({ id: undefined }), /script\.id must be a non-empty string/, 'missing');
  rejectsEntry(entry({ id: '../escape' }), /script\.id may use only/, 'path characters');
  rejectsEntry(entry({ id: 'Upper' }), /script\.id may use only/, 'uppercase');
  const result = registry(entry(), entry({ file: 'second.js' }), entry({ id: 'second', file: 'second.js' }));
  assert.equal(result.ok, false);
  assert.deepEqual(
    result.scripts.map((script) => script.id),
    ['second'],
  );
  assert.equal(result.invalid.length, 2);
  for (const invalid of result.invalid) assert.match(invalid.errors.join(' '), /duplicate/);
});

test('registry: runAt must be one of the three phases', () => {
  for (const runAt of ['document_load', 'idle', '', undefined, 0]) {
    rejectsEntry(entry({ runAt }), /script\.runAt must be/, String(runAt));
  }
  for (const runAt of ['document_start', 'document_end', 'document_idle']) {
    assert.equal(registry(entry({ runAt })).ok, true, runAt);
  }
});

test('registry: a missing or unsafe file is rejected', () => {
  rejectsEntry(entry({ file: 'missing.js' }), /"missing\.js" does not exist/, 'missing');
  rejectsEntry(entry({ file: '../core/src/entry.ts' }), /script\.file must be a plain \.js file name/, 'traversal');
  rejectsEntry(entry({ file: '/etc/passwd' }), /script\.file must be a plain/, 'absolute');
  rejectsEntry(entry({ file: 'https://cdn.example/x.js' }), /script\.file must be a plain/, 'remote');
  rejectsEntry(entry({ file: 'dir/fixture-promo-focus.js' }), /script\.file must be a plain/, 'nested');
  rejectsEntry(entry({ file: undefined }), /script\.file must be a plain/, 'absent');
  rejectsEntry(entry({ enabled: 'yes' }), /script\.enabled must be a boolean/, 'enabled');
});

test('registry: a malformed registry loads nothing', () => {
  for (const input of [null, [], 'scripts', { scripts: [] }, { version: 2, scripts: [] }, { version: 1, scripts: {} }]) {
    const result = validateRegistry(input, ALLOWED, exists);
    assert.equal(result.ok, false, JSON.stringify(input));
    assert.deepEqual(result.scripts, []);
  }
  rejectsEntry('fixture-promo-focus.js', /script entry must be an object/, 'string entry');
});

function definition(overrides: Partial<UserScriptDefinition> = {}): UserScriptDefinition {
  return {
    id: 'fixture-promo-focus',
    hash: HASH,
    scope: { origin: ORIGIN, pathname: '/promo-overlay.html', frame: 'top' },
    runAt: 'document_idle',
    allowlist: ALLOWED,
    ...overrides,
  };
}

type Gated = {
  events: FixerEvent[];
  calls: UserScriptContext[];
  gate: ReturnType<typeof startUserScript>;
  win: any;
};

async function gated(
  url: string,
  overrides: Partial<UserScriptDefinition> = {},
  body: (context: UserScriptContext) => unknown = () => undefined,
  quiet = false,
): Promise<Gated> {
  const dom = await page('<main><h1>Promo</h1><div id="promo">Offer</div></main>', { url, quiet });
  const events: FixerEvent[] = [];
  const calls: UserScriptContext[] = [];
  const gate = startUserScript(
    definition(overrides),
    (context) => {
      calls.push(context);
      return body(context);
    },
    { window: dom.window, report: (event) => events.push(event) },
  );
  return { events, calls, gate, win: dom.window };
}

test('gate: runs once in scope and reports userscript-ran with its id and hash', async () => {
  const { events, calls, gate, win } = await gated(`${ORIGIN}/promo-overlay.html?offer=1#top`);
  assert.equal(calls.length, 1);
  assert.equal(gate.state(), 'ran');
  assert.equal(calls[0].document, win.document);
  assert.equal(calls[0].window, win);
  assert.equal(typeof calls[0].report, 'function');
  assert.equal(calls[0].signal.aborted, false);
  assert.deepEqual(Object.keys(calls[0]).sort(), ['document', 'report', 'signal', 'window']);
  assert.equal(events.length, 1);
  const { t, ...rest } = events[0];
  assert.equal(typeof t, 'number');
  assert.deepEqual(rest, {
    v: 1,
    kind: 'userscript-ran',
    origin: ORIGIN,
    path: '/promo-overlay.html',
    scriptId: 'fixture-promo-focus',
    hash: HASH,
  });
  // History events inside the scope neither rerun nor signal the script.
  win.dispatchEvent(new win.Event('hashchange'));
  win.dispatchEvent(new win.PopStateEvent('popstate'));
  assert.equal(calls.length, 1);
  assert.equal(events.length, 1);
});

test('gate: does not run out of scope', async () => {
  const outside = [
    `${ORIGIN}/odds-cell.html`,
    `${ORIGIN}/promo-overlay.html.bak`,
    `${ORIGIN}/promo-overlay.html/`,
    `${ORIGIN}/x/promo-overlay.html`,
    'http://127.0.0.1:41732/promo-overlay.html',
    'http://localhost:41731/promo-overlay.html',
    'https://127.0.0.1:41731/promo-overlay.html',
    'http://127.0.0.1.evil.example:41731/promo-overlay.html',
    'http://127.0.0.1:41731@evil.example/promo-overlay.html',
  ];
  for (const url of outside) {
    const { events, calls, gate } = await gated(url);
    assert.equal(calls.length, 0, url);
    assert.deepEqual(events, [], url);
    assert.equal(gate.state(), 'waiting', url);
  }
});

test('gate: a top script does not run in a child frame', async () => {
  const dom = await page('<iframe id="child"></iframe>');
  const child = (dom.window.document.getElementById('child') as HTMLIFrameElement).contentWindow as any;
  const framed = new Proxy(child, {
    get(object, key) {
      if (key === 'location') {
        return { href: `${ORIGIN}/promo-overlay.html`, origin: ORIGIN, pathname: '/promo-overlay.html' };
      }
      const found = Reflect.get(object, key);
      return typeof found === 'function' ? found.bind(object) : found;
    },
  });
  let ran = 0;
  const events: FixerEvent[] = [];
  startUserScript(definition({ runAt: 'document_start' }), () => (ran += 1), {
    window: framed,
    report: (event) => events.push(event),
  });
  assert.equal(ran, 0);
  assert.deepEqual(events, []);
  // The same document, named as a frame under an allowlisted top origin, runs.
  startUserScript(
    definition({ runAt: 'document_start', scope: { origin: ORIGIN, pathname: '/promo-overlay.html', frame: { origin: ORIGIN } } }),
    () => (ran += 1),
    { window: framed, report: (event) => events.push(event) },
  );
  assert.equal(ran, 1);
});

test('gate: leaving scope aborts the signal and reports scope-left once', async () => {
  const { events, calls, gate, win } = await gated(`${ORIGIN}/promo-overlay.html`);
  let aborted = 0;
  calls[0].signal.addEventListener('abort', () => {
    aborted += 1;
  });
  win.history.pushState({}, '', '/odds-cell.html?token=abc');
  win.dispatchEvent(new win.PopStateEvent('popstate'));
  assert.equal(calls[0].signal.aborted, true);
  assert.equal(aborted, 1);
  assert.equal(gate.state(), 'left');
  assert.deepEqual(
    events.map((event) => [event.kind, event.path, event.scriptId, event.hash]),
    [
      ['userscript-ran', '/promo-overlay.html', 'fixture-promo-focus', HASH],
      // Every event of a script names the script's own declared pathname,
      // not the address the page moved to.
      ['scope-left', '/promo-overlay.html', 'fixture-promo-focus', HASH],
    ],
  );
  assert.equal(JSON.stringify(events).includes('odds-cell'), false);
  // Coming back does not run the script a second time in the same document.
  win.history.pushState({}, '', '/promo-overlay.html');
  win.dispatchEvent(new win.PopStateEvent('popstate'));
  win.dispatchEvent(new win.Event('hashchange'));
  assert.equal(calls.length, 1);
  assert.equal(events.length, 2);
});

test('gate: hashchange is a scope check too, and a pattern scope follows the path', async () => {
  const { events, calls, win } = await gated(`${ORIGIN}/event/42`, {
    scope: { origin: ORIGIN, pathname: '/event/:id', frame: 'top' },
  });
  assert.equal(calls.length, 1);
  win.history.pushState({}, '', '/event/43#markets');
  win.dispatchEvent(new win.Event('hashchange'));
  assert.equal(calls[0].signal.aborted, false, 'still inside the pattern');
  win.history.pushState({}, '', '/event/43/markets');
  win.dispatchEvent(new win.Event('hashchange'));
  assert.equal(calls[0].signal.aborted, true);
  assert.deepEqual(events.map((event) => event.kind), ['userscript-ran', 'scope-left']);
});

test('gate: a document that enters scope later runs the script then', async () => {
  const { events, calls, win } = await gated(`${ORIGIN}/odds-cell.html`);
  assert.equal(calls.length, 0);
  win.history.pushState({}, '', '/promo-overlay.html');
  win.dispatchEvent(new win.PopStateEvent('popstate'));
  assert.equal(calls.length, 1);
  assert.deepEqual(events.map((event) => event.kind), ['userscript-ran']);
});

// M8. history.pushState and replaceState fire no event, so a gate that
// listened only for popstate and hashchange never learned of a route change
// on a single-page site: a page-scoped script kept acting on every later
// route, and a script out of scope at load never started.
test('gate: pushState out of scope is noticed from the document changing, with no history event', async () => {
  const ticks = { count: 0 };
  const { events, calls, gate, win } = await gated(`${ORIGIN}/promo-overlay.html`, {}, ({ signal, window }) => {
    const timer = window.setInterval(() => {
      if (!signal.aborted) ticks.count += 1;
    }, 10);
    signal.addEventListener('abort', () => window.clearInterval(timer));
  });
  try {
    win.history.pushState({}, '', '/account/deposit');
    // A route change redraws something.
    win.document.body.setAttribute('class', 'route-deposit');
    win.document.body.append(win.document.createElement('section'));
    assert.equal(gate.state(), 'ran', 'the check is debounced, not made on every record');
    await sleep(120);
    assert.equal(gate.state(), 'left');
    assert.equal(calls[0].signal.aborted, true);
    assert.deepEqual(events.map((event) => [event.kind, event.path]), [
      ['userscript-ran', '/promo-overlay.html'],
      ['scope-left', '/promo-overlay.html'],
    ]);
    const stoppedAt = ticks.count;
    await sleep(60);
    assert.equal(ticks.count, stoppedAt, 'the script’s own timer stopped with the signal');
  } finally {
    // The script's timer runs for as long as its signal is not aborted. End
    // it with the window, so a gate that never signals fails this test
    // instead of keeping the test process alive.
    win.close();
  }
});

test('gate: replaceState out of scope is noticed from a change of text alone', async () => {
  const { events, gate, win } = await gated(`${ORIGIN}/promo-overlay.html`);
  win.history.replaceState({}, '', '/login');
  (win.document.querySelector('h1').firstChild as Text).data = 'Log in';
  await sleep(120);
  assert.equal(gate.state(), 'left');
  assert.deepEqual(events.map((event) => event.kind), ['userscript-ran', 'scope-left']);
});

test('gate: pushState into scope starts a script that was out of scope at load', async () => {
  const { events, calls, gate, win } = await gated(`${ORIGIN}/home`);
  assert.equal(gate.state(), 'waiting');
  win.history.pushState({}, '', '/promo-overlay.html');
  win.document.body.setAttribute('class', 'route-promo');
  await sleep(120);
  assert.equal(gate.state(), 'ran');
  assert.equal(calls.length, 1);
  assert.deepEqual(events.map((event) => [event.kind, event.path]), [['userscript-ran', '/promo-overlay.html']]);
  // And it still runs once only, however the document goes on changing.
  win.document.body.setAttribute('class', 'again');
  await sleep(120);
  assert.equal(calls.length, 1);
});

test('gate: a change of the document inside the scope neither reruns nor signals the script', async () => {
  const { events, calls, gate, win } = await gated(`${ORIGIN}/event/42`, {
    scope: { origin: ORIGIN, pathname: '/event/:id', frame: 'top' },
  });
  win.history.pushState({}, '', '/event/43');
  win.document.body.setAttribute('class', 'x');
  await sleep(120);
  assert.equal(gate.state(), 'ran');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].signal.aborted, false);
  assert.deepEqual(events.map((event) => event.kind), ['userscript-ran']);
});

// A stand-in for the Navigation API, which jsdom does not have.
function withNavigation(win: any): { fire(): void; listeners(): number } {
  const target = new win.EventTarget();
  let count = 0;
  const add = target.addEventListener.bind(target);
  const remove = target.removeEventListener.bind(target);
  target.addEventListener = (type: string, listener: EventListener) => {
    if (type === 'currententrychange') count += 1;
    add(type, listener);
  };
  target.removeEventListener = (type: string, listener: EventListener) => {
    if (type === 'currententrychange') count -= 1;
    remove(type, listener);
  };
  win.navigation = target;
  return { fire: () => target.dispatchEvent(new win.Event('currententrychange')), listeners: () => count };
}

test('gate: where the Navigation API exists, a route change is noticed at once and with no change to the document', async () => {
  const dom = await page('<main><h1>Promo</h1></main>', { url: `${ORIGIN}/promo-overlay.html` });
  const win: any = dom.window;
  const navigation = withNavigation(win);
  const events: FixerEvent[] = [];
  const signals: AbortSignal[] = [];
  const gate = startUserScript(definition(), ({ signal }) => signals.push(signal), { window: win, report: (event) => events.push(event) });
  assert.equal(navigation.listeners(), 1);
  win.history.pushState({}, '', '/account/deposit');
  navigation.fire();
  assert.equal(gate.state(), 'left');
  assert.equal(signals[0].aborted, true);
  assert.deepEqual(events.map((event) => event.kind), ['userscript-ran', 'scope-left']);
  assert.equal(navigation.listeners(), 0, 'and the gate stops listening once the script has left');

  // Into scope, the same way.
  const other = await page('<main></main>', { url: `${ORIGIN}/home` });
  const otherNavigation = withNavigation(other.window);
  let ran = 0;
  const waiting = startUserScript(definition(), () => (ran += 1), { window: other.window, report: () => {} });
  other.window.history.pushState({}, '', '/promo-overlay.html');
  otherNavigation.fire();
  assert.equal(waiting.state(), 'ran');
  assert.equal(ran, 1);
});

// Counts what a gate installs on a window: listeners and mutation observers.
function footprint(win: any): { listeners: string[]; observers(): number; connected(): number } {
  const listeners: string[] = [];
  for (const target of [win, win.document]) {
    const add = target.addEventListener.bind(target);
    target.addEventListener = (type: string, ...rest: unknown[]) => {
      listeners.push(type);
      add(type, ...rest);
    };
  }
  let made = 0;
  let live = 0;
  const RealObserver = win.MutationObserver;
  win.MutationObserver = class extends RealObserver {
    constructor(callback: MutationCallback) {
      super(callback);
      made += 1;
    }

    observe(target: Node, options?: MutationObserverInit): void {
      live += 1;
      super.observe(target, options);
    }

    disconnect(): void {
      live -= 1;
      super.disconnect();
    }
  };
  return { listeners, observers: () => made, connected: () => live };
}

// M9. A user-script bundle is injected on every port of its host.
test('gate: on a document of another origin the gate installs nothing', async () => {
  for (const url of [
    'http://127.0.0.1:8888/promo-overlay.html',
    'http://localhost:41731/promo-overlay.html',
    'http://127.0.0.1.evil.example:41731/promo-overlay.html',
    `${LIVE_ORIGIN}/promo-overlay.html`,
  ]) {
    const dom = await page('<main></main>', { url });
    const seen = footprint(dom.window);
    const events: FixerEvent[] = [];
    let ran = 0;
    const gate = startUserScript(definition(), () => (ran += 1), { window: dom.window, report: (event) => events.push(event) });
    dom.window.document.body.setAttribute('class', 'x');
    dom.window.dispatchEvent(new dom.window.PopStateEvent('popstate'));
    await sleep(120);
    assert.equal(ran, 0, url);
    assert.deepEqual(events, [], url);
    assert.deepEqual(seen.listeners, [], `${url}: no listener`);
    assert.equal(seen.observers(), 0, `${url}: no observer`);
    assert.equal(gate.state(), 'waiting');
    gate.stop();
  }
});

test('gate: the observer is released when the script leaves, when it can never leave, and on stop', async () => {
  // Page-scoped: watched while it runs, released when it has left.
  const scoped = await page('<main></main>', { url: `${ORIGIN}/promo-overlay.html` });
  const scopedSeen = footprint(scoped.window);
  startUserScript(definition(), () => {}, { window: scoped.window, report: () => {} });
  assert.equal(scopedSeen.connected(), 1);
  scoped.window.history.pushState({}, '', '/elsewhere');
  scoped.window.dispatchEvent(new scoped.window.PopStateEvent('popstate'));
  assert.equal(scopedSeen.connected(), 0);

  // Scoped to every path of its origin: nothing to watch for once it has run.
  const whole = await page('<main></main>', { url: `${ORIGIN}/any/route` });
  const wholeSeen = footprint(whole.window);
  const everywhere = startUserScript(
    definition({ scope: { origin: ORIGIN, pathname: '/*', frame: 'top' } }),
    () => {},
    { window: whole.window, report: () => {} },
  );
  assert.equal(everywhere.state(), 'ran');
  assert.equal(wholeSeen.connected(), 0);

  // Still waiting: watched until stopped.
  const waiting = await page('<main></main>', { url: `${ORIGIN}/home` });
  const waitingSeen = footprint(waiting.window);
  const gate = startUserScript(definition(), () => {}, { window: waiting.window, report: () => {} });
  assert.equal(waitingSeen.connected(), 1);
  gate.stop();
  assert.equal(waitingSeen.connected(), 0);
});

test('gate: a throwing script is contained', async () => {
  const thrown = await gated(`${ORIGIN}/promo-overlay.html`, {}, () => {
    throw new Error('script bug');
  });
  assert.equal(thrown.gate.state(), 'ran');
  assert.deepEqual(thrown.events.map((event) => event.kind), ['userscript-ran']);

  const rejections: unknown[] = [];
  const onRejection = (reason: unknown): void => {
    rejections.push(reason);
  };
  process.on('unhandledRejection', onRejection);
  try {
    const rejected = await gated(`${ORIGIN}/promo-overlay.html`, {}, () => Promise.reject(new Error('async script bug')));
    await sleep(20);
    assert.equal(rejected.gate.state(), 'ran');
    assert.deepEqual(rejections, []);

    // An abort listener that throws does not stop scope-left from being sent.
    const noisy = await gated(
      `${ORIGIN}/promo-overlay.html`,
      {},
      ({ signal }) => {
        signal.addEventListener('abort', () => {
          throw new Error('abort bug');
        });
      },
      true,
    );
    noisy.win.history.pushState({}, '', '/odds-cell.html');
    assert.doesNotThrow(() => noisy.win.dispatchEvent(new noisy.win.PopStateEvent('popstate')));
    assert.deepEqual(noisy.events.map((event) => event.kind), ['userscript-ran', 'scope-left']);
  } finally {
    process.off('unhandledRejection', onRejection);
  }
});

test('gate: a host whose report throws does not stop the script', async () => {
  const dom = await page('<main></main>', { url: `${ORIGIN}/promo-overlay.html` });
  let ran = 0;
  startUserScript(definition(), () => (ran += 1), {
    window: dom.window,
    report: () => {
      throw new Error('host gone');
    },
  });
  assert.equal(ran, 1);
});

test('gate: a script may report its own work, in the closed schema only', async () => {
  const { events } = await gated(`${ORIGIN}/promo-overlay.html?token=abc`, {}, ({ report }) => {
    report({ kind: 'applied', matchCount: 1, attrs: ['tabindex', 'inert', 'page text'], text: 'page text' });
    report({ kind: 'skipped', reason: 'author-semantics', ruleId: 'forged', scriptId: 'forged', hash: 'forged', origin: 'https://evil.example', path: '/forged' });
    report({ kind: 'ready', adapter: 'wkwebview' });
    report({ kind: 'userscript-ran' });
    report({ kind: 'scope-left' });
    report({ kind: 'resource', resource: { origin: ORIGIN, pathname: '/api', initiatorType: 'fetch' } });
    report('applied');
    report(null);
    report(undefined);
  });
  assert.deepEqual(
    events.map(({ t, ...rest }) => rest),
    [
      { v: 1, kind: 'userscript-ran', origin: ORIGIN, path: '/promo-overlay.html', scriptId: 'fixture-promo-focus', hash: HASH },
      { v: 1, kind: 'applied', origin: ORIGIN, path: '/promo-overlay.html', scriptId: 'fixture-promo-focus', hash: HASH, matchCount: 1, attrs: ['tabindex'] },
      { v: 1, kind: 'skipped', origin: ORIGIN, path: '/promo-overlay.html', scriptId: 'fixture-promo-focus', hash: HASH, reason: 'author-semantics' },
    ],
  );
});

// D-011 N6. One script reporting 5000 times delivered 5001 events.
test('gate: a script reports at most 256 events in a document, then one budget event', async () => {
  const { events } = await gated(`${ORIGIN}/promo-overlay.html`, {}, ({ report }) => {
    for (let index = 0; index < 5000; index += 1) report({ kind: 'applied', matchCount: 1, attrs: ['aria-label'] });
  });
  assert.equal(events.filter((event) => event.kind === 'applied').length, 256);
  const last = events.at(-1) as (typeof events)[number];
  assert.deepEqual([last.kind, last.reason, last.scriptId], ['skipped', 'budget', 'fixture-promo-focus']);
  assert.equal(events.length, 258, 'userscript-ran, 256 reports, one budget event');
});

test('gate: an invalid definition never runs', async () => {
  const dom = await page('<main></main>', { url: `${ORIGIN}/promo-overlay.html` });
  let ran = 0;
  const bad: Partial<UserScriptDefinition>[] = [
    { scope: { origin: 'https://elsewhere.example', pathname: '/*', frame: 'top' } },
    { scope: { origin: ORIGIN, pathname: '/event/:id?', frame: 'top' } },
    { allowlist: [] },
  ];
  for (const overrides of bad) {
    const gate = startUserScript(definition(overrides), () => (ran += 1), { window: dom.window, report: () => {} });
    assert.equal(gate.state(), 'invalid');
  }
  const noFunction = startUserScript(definition(), undefined as never, { window: dom.window, report: () => {} });
  assert.equal(noFunction.state(), 'invalid');
  assert.equal(ran, 0);
});

test('gate: runAt holds the script until its phase', async () => {
  const dom = await page('<main></main>', { url: `${ORIGIN}/promo-overlay.html` });
  const win: any = dom.window;
  const doc = dom.window.document;
  let state = 'loading';
  Object.defineProperty(doc, 'readyState', { configurable: true, get: () => state });
  const ran: string[] = [];
  const start = (runAt: UserScriptDefinition['runAt']) =>
    startUserScript(definition({ runAt }), () => ran.push(runAt), { window: win, report: () => {} });

  start('document_start');
  assert.deepEqual(ran, ['document_start'], 'document_start runs at once');
  start('document_end');
  const idle = start('document_idle');
  assert.deepEqual(ran, ['document_start'], 'the others wait while the document is loading');

  state = 'interactive';
  doc.dispatchEvent(new win.Event('DOMContentLoaded'));
  assert.deepEqual(ran, ['document_start', 'document_end'], 'document_end runs when parsing ends');

  state = 'complete';
  win.dispatchEvent(new win.Event('load'));
  assert.deepEqual(ran, ['document_start', 'document_end', 'document_idle'], 'document_idle runs at load');
  await sleep(260);
  assert.deepEqual(ran, ['document_start', 'document_end', 'document_idle'], 'and only once');
  assert.equal(idle.state(), 'ran');

  // With a slow load, document_idle runs a short pause after parsing instead.
  state = 'interactive';
  const patient = startUserScript(definition({ runAt: 'document_idle' }), () => ran.push('idle-by-timer'), {
    window: win,
    report: () => {},
  });
  assert.equal(patient.state(), 'waiting');
  await sleep(260);
  assert.equal(patient.state(), 'ran');
  assert.equal(ran.at(-1), 'idle-by-timer');
});

test('gate: stop detaches the gate', async () => {
  const { gate, calls, events, win } = await gated(`${ORIGIN}/promo-overlay.html`);
  gate.stop();
  win.history.pushState({}, '', '/odds-cell.html');
  win.dispatchEvent(new win.PopStateEvent('popstate'));
  assert.equal(calls[0].signal.aborted, false);
  assert.equal(events.length, 1);
});

test('launcher: finds the host by what the world provides, and does not run without one', async () => {
  for (const adapter of ['wkwebview', 'webextension'] as const) {
    const dom = await page('<main></main>', { url: `${ORIGIN}/promo-overlay.html?token=abc` });
    const captured = installHost(dom.window, adapter, { namespace: 'chrome' });
    let ran = 0;
    const gate = launchUserScript(definition(), () => (ran += 1), dom.window);
    assert.equal(gate?.state(), 'ran', adapter);
    assert.equal(ran, 1);
    const events = received(captured);
    assert.deepEqual(
      events.map((event) => [event.kind, event.scriptId, event.hash, event.path]),
      [['userscript-ran', 'fixture-promo-focus', HASH, '/promo-overlay.html']],
    );
    if (adapter === 'webextension') {
      assert.deepEqual(
        captured.beacons.map((beacon) => beacon.url),
        [`${ORIGIN}/__journal/fixer`],
      );
    } else {
      assert.deepEqual(captured.beacons, []);
    }
  }

  const bare = await page('<main></main>', { url: `${ORIGIN}/promo-overlay.html` });
  let ran = 0;
  assert.equal(launchUserScript(definition(), () => (ran += 1), bare.window), null);
  assert.equal(ran, 0, 'a run that could not be reported does not happen');
});

// --- Site scripts: scope from the file name --------------------------------

function site(file: string, allowlist: readonly string[] = SITE_ALLOWED): UserScriptEntry {
  const derived = deriveSiteScript(file, allowlist);
  assert.ok(derived.ok, derived.ok ? '' : derived.error);
  return derived.entry;
}

test('site scripts: a bare host covers every path on exactly that host', () => {
  assert.deepEqual(site('whatslip.com.js'), {
    id: 'site-whatslip.com',
    enabled: true,
    scope: { origin: 'https://whatslip.com', pathname: '/*', frame: 'top' },
    file: 'whatslip.com.js',
    runAt: 'document_idle',
    source: 'site',
  });
});

test('site scripts: an encoded path is an exact pathname', () => {
  const entry = site('whatslip.com%2fpath%2fwhatever%2fpage.js');
  assert.deepEqual(entry.scope, { origin: 'https://whatslip.com', pathname: '/path/whatever/page', frame: 'top' });
  assert.equal(entry.id, 'site-whatslip.com-2fpath-2fwhatever-2fpage');
  assert.equal(entry.runAt, 'document_idle');
  assert.equal(entry.enabled, true);
});

test('site scripts: a trailing * is a subtree', () => {
  const entry = site('whatslip.com%2fevents%2f*.js');
  assert.deepEqual(entry.scope, { origin: 'https://whatslip.com', pathname: '/events/*', frame: 'top' });
  assert.equal(entry.id, 'site-whatslip.com-2fevents-2f-');
});

test('site scripts: a loopback host is http and carries its port', () => {
  const entry = site('127.0.0.1%3a41731%2fpromo-overlay.html.js');
  assert.deepEqual(entry.scope, { origin: 'http://127.0.0.1:41731', pathname: '/promo-overlay.html', frame: 'top' });
  assert.equal(entry.id, 'site-127.0.0.1-3a41731-2fpromo-overlay.html');
  assert.deepEqual(site('localhost%3a3000.js').scope, { origin: 'http://localhost:3000', pathname: '/*', frame: 'top' });
});

// D-011 N4: upper-case hex digits and host letters used to be a second
// spelling of the same scope. Only the path keeps its case.
test('site scripts: a host and its escapes are lower case, the path keeps its case, and https may name a port', () => {
  assert.deepEqual(site('127.0.0.1%3a41731%2fpromo-overlay.html.js').scope, {
    origin: 'http://127.0.0.1:41731',
    pathname: '/promo-overlay.html',
    frame: 'top',
  });
  assert.equal(site('127.0.0.1%3a41731%2fpromo-overlay.html.js').id, 'site-127.0.0.1-3a41731-2fpromo-overlay.html');
  assert.deepEqual(site('whatslip.com%2fEvents.js').scope, { origin: SITE, pathname: '/Events', frame: 'top' });
  assert.equal(site('whatslip.com%2fEvents.js').id, 'site-whatslip.com-2fevents');
  for (const file of ['127.0.0.1%3A41731%2Fpromo-overlay.html.js', 'WhatSlip.COM%2FEvents.js', 'WHATSLIP.COM.js']) {
    assert.equal(deriveSiteScript(file, SITE_ALLOWED).ok, false, file);
  }
  assert.deepEqual(site('whatslip.com%3a8443%2fslip.js').scope, {
    origin: 'https://whatslip.com:8443',
    pathname: '/slip',
    frame: 'top',
  });
  assert.deepEqual(site('whatslip.com%2f.js').scope.pathname, '/', 'a lone slash is the root page only');
  // A path the address bar shows with a percent-escape is named with that
  // escape, its "%" written as %25. The file name is never decoded twice.
  assert.equal(site('whatslip.com%2fa%2520b%2fc.js').scope.pathname, '/a%20b/c');
  assert.equal(site('whatslip.com%2fcaf%25C3%25A9.js').scope.pathname, '/caf%C3%A9');
});

const HOST_PERCENT = /the host may use "%" only as %3a/;
const PATH_PERCENT = /the pathname may use "%" only as %2f, the slash, and %25/;

const SITE_REJECTIONS: [string, string, RegExp][] = [
  ['a * in the host', '*.whatslip.com.js', /must not contain "\*"/],
  ['a * inside the host', 'whatslip.*.js', /must not contain "\*"/],
  ['a bare *', '*.js', /must not contain "\*"/],
  ['an encoded * in the host', '%2a.whatslip.com.js', HOST_PERCENT],
  ['an empty host', '.js', /host must not be empty/],
  ['an empty host before a port', '%3a8080.js', /host must not be empty/],
  ['an empty host before a path', '%2fevents.js', /host must not be empty/],
  ['user-info', 'user%40whatslip.com.js', HOST_PERCENT],
  ['user-info with a password', 'user%3apw%40whatslip.com.js', HOST_PERCENT],
  ['a literal @', 'user@whatslip.com.js', /user-info/],
  ['a scheme', 'https%3a%2f%2fwhatslip.com.js', /must not include a scheme/],
  ['an http scheme', 'http%3A%2F%2F127.0.0.1%3A41731.js', /must not include a scheme/],
  ['a host with an underscore', 'what_slip.com.js', /plain ASCII letters, digits, dots, and hyphens/],
  ['a host with a space', 'what%20slip.com.js', HOST_PERCENT],
  ['a non-ASCII host', 'bücher.example.js', /printable ASCII/],
  ['an encoded non-ASCII host', 'b%C3%BCcher.example.js', HOST_PERCENT],
  ['a doubly encoded slash', 'whatslip.com%252fevents.js', HOST_PERCENT],
  ['an IPv6 host', '%5b%3a%3a1%5d%3a8080.js', HOST_PERCENT],
  ['a literal IPv6 host', '[::1]%3a8080.js', /plain ASCII|host must not be empty/],
  ['a path that does not start with a slash', '127.0.0.1%3a41731promo-overlay.html.js', /pathname must start with "\/"/],
  ['a path glued to an https port', 'whatslip.com%3a8443events.js', /pathname must start with "\/"/],
  ['a .. segment', 'whatslip.com%2fevents%2f..%2fadmin.js', /"\.\." segment/],
  ['an encoded .. segment', 'whatslip.com%2fevents%2f%2e%2e%2fadmin.js', PATH_PERCENT],
  ['a doubly encoded .. segment', 'whatslip.com%2f%252e%252e%2fadmin.js', /"\.\." segment/],
  ['a trailing .. segment', 'whatslip.com%2fevents%2f...js', /"\.\." segment/],
  ['a * that is not the last segment', 'whatslip.com%2f*%2fevents.js', /only as the final segment/],
  ['a * inside a segment', 'whatslip.com%2fevent*.js', /unsupported construct/],
  ['an encoded :name parameter', 'whatslip.com%2fevents%2f%3aid.js', PATH_PERCENT],
  ['a :name parameter', 'whatslip.com%2fevents%2f:id.js', /trailing "\*" is the only pattern character/],
  ['an encoded query string', 'whatslip.com%2fevents%3fid%3d1.js', PATH_PERCENT],
  ['a query string', 'whatslip.com%2fevents?id=1.js', /must not contain "\?"/],
  ['an encoded fragment', 'whatslip.com%2fevents%23top.js', PATH_PERCENT],
  ['a fragment', 'whatslip.com%2fevents#top.js', /must not contain "\?", "#"/],
  ['a loopback host without a port', '127.0.0.1.js', /needs an explicit port/],
  ['localhost without a port', 'localhost%2fapp.js', /needs an explicit port/],
  ['an empty port', 'whatslip.com%3a.js', /port must be an integer/],
  ['a port out of range', 'whatslip.com%3a70000.js', /port must be an integer/],
  ['another IP literal', '10.0.0.7%3a8080.js', /IP literal/],
  ['a host with an empty label', 'whatslip..com.js', /exact lowercase DNS name/],
  ['a host starting with a hyphen', '-whatslip.com.js', /exact lowercase DNS name/],
  ['broken percent-encoding', 'whatslip.com%2fa%zz.js', /not valid percent-encoding/],
  ['a space in the file name', 'whatslip.com%2fa b.js', /printable ASCII/],
  ['a line break in the file name', 'whatslip.com%2fa\nb.js', /printable ASCII/],
  ['an encoded line break in the path', 'whatslip.com%2fa%0ab.js', PATH_PERCENT],
  ['a "." segment', 'whatslip.com%2f.%2fadmin.js', /"\." segment/],
  ['an encoded backslash', 'whatslip.com%2fa%5cb.js', PATH_PERCENT],
  ['a backslash', 'whatslip.com%2fa\\b.js', /backslash/],
  // N4. Each of these built before, as one more spelling of a scope that
  // already had one, or as a scope the name does not show.
  ['an encoded letter in the host', '%77hatslip.com.js', HOST_PERCENT],
  ['a host encoded whole', '%77%68%61%74%73%6c%69%70%2e%63%6f%6d.js', HOST_PERCENT],
  ['an encoded dot in the host', 'whatslip%2ecom.js', HOST_PERCENT],
  ['an encoded *', 'whatslip.com%2f%2a.js', /a "\*" is written as it is, never as %2a/],
  ['an encoded * after a segment', 'whatslip.com%2fevents%2f%2A.js', /never as %2a/],
  ['an encoded letter in the path', 'whatslip.com%2f%61dmin.js', PATH_PERCENT],
  ['a trailing encoded space, which the address drops', 'whatslip.com%2fadmin%20.js', PATH_PERCENT],
  ['an encoded space', 'whatslip.com%2fa%20b.js', PATH_PERCENT],
  ['a path the address bar writes differently', 'whatslip.com%2fa"b.js', /not in the form the address bar reports, which is "\/a%22b"/],
  ['the default https port spelled out', 'whatslip.com%3a443.js', /port 443 is the default for https; leave it out/],
  ['a file that is not .js', 'whatslip.com.mjs', /must end with "\.js"/],
  ['a name too long for an id', `${'a.'.repeat(70)}com.js`, /too long/],
  // D-011 N4. A host and an escape have one spelling each: lower case.
  ['an upper-case host', 'WhatSlip.com.js', /the host is written in lower case/],
  ['an upper-case escape in the path', 'whatslip.com%2Fb.js', /an escape is written in lower case/],
  ['an upper-case port separator', 'whatslip.com%3A8443.js', /an escape is written in lower case/],
];

for (const [label, file, why] of SITE_REJECTIONS) {
  test(`site scripts: rejects ${label}, naming the file`, () => {
    const derived = deriveSiteScript(file, [...SITE_ALLOWED, 'https://10.0.0.7:8080']);
    assert.equal(derived.ok, false, `${file} must be rejected`);
    const { error } = derived as { error: string };
    assert.match(error, why);
    assert.ok(error.includes(`"${file}"`), `the message names the file: ${error}`);
  });
}

test('site scripts: an origin off the allowlist fails with the exact origin to add', () => {
  const cases: [string, string][] = [
    ['whatslip.com.js', 'https://whatslip.com'],
    ['whatslip.com%2fevents%2f*.js', 'https://whatslip.com'],
    ['whatslip.com%3a8443.js', 'https://whatslip.com:8443'],
    ['127.0.0.1%3a41731%2fpromo-overlay.html.js', 'http://127.0.0.1:41731'],
    ['sub.whatslip.com.js', 'https://sub.whatslip.com'],
  ];
  for (const [file, origin] of cases) {
    const derived = deriveSiteScript(file, []);
    assert.equal(derived.ok, false);
    assert.equal(
      (derived as { error: string }).error,
      `site script "${file}": origin ${origin} is not on the allowlist; to enable this script add "${origin}" to rules/allowlist.json`,
    );
  }
  // A different port or a subdomain of an allowlisted origin is still off it.
  assert.equal(deriveSiteScript('whatslip.com%3a9443.js', SITE_ALLOWED).ok, false);
  assert.equal(deriveSiteScript('www.whatslip.com.js', SITE_ALLOWED).ok, false);
  assert.equal(deriveSiteScript('whatslip.com.evil.example.js', SITE_ALLOWED).ok, false);
});

test('site scripts: a registry-listed file is not treated as a site script', () => {
  const files = ['fixture-promo-focus.js', 'userscripts.json', 'whatslip.com.js', 'notes.md', '.hidden.js', 'helper.mjs'];
  const result = collectUserScripts({ registry: { version: 1, scripts: [entry()] }, files, allowlist: SITE_ALLOWED });
  assert.deepEqual(result.errors, []);
  assert.deepEqual(
    result.scripts.map((script) => [script.id, script.source, script.file]),
    [
      ['fixture-promo-focus', 'registry', 'fixture-promo-focus.js'],
      ['site-whatslip.com', 'site', 'whatslip.com.js'],
    ],
  );
  // Even a disabled registry entry keeps its file out of the convention.
  const disabled = collectUserScripts({
    registry: { version: 1, scripts: [entry({ enabled: false })] },
    files: ['fixture-promo-focus.js'],
    allowlist: SITE_ALLOWED,
  });
  assert.deepEqual(disabled.errors, []);
  assert.deepEqual(
    disabled.scripts.map((script) => [script.id, script.enabled]),
    [['fixture-promo-focus', false]],
  );
  // Without the registry entry the very same file is read as a host name.
  const unlisted = collectUserScripts({ registry: null, files: ['fixture-promo-focus.js'], allowlist: SITE_ALLOWED });
  assert.equal(unlisted.ok, false);
  assert.match(unlisted.errors[0], /site script "fixture-promo-focus\.js": origin https:\/\/fixture-promo-focus is not on the allowlist/);
});

test('site scripts: work with no registry at all, in a stable order', () => {
  const result = collectUserScripts({
    registry: null,
    files: ['whatslip.com%2fevents%2f*.js', 'whatslip.com.js', '127.0.0.1%3a41731%2fpromo-overlay.html.js'],
    allowlist: SITE_ALLOWED,
  });
  assert.equal(result.ok, true);
  assert.deepEqual(
    result.scripts.map((script) => `${script.scope.origin}${script.scope.pathname}`),
    ['http://127.0.0.1:41731/promo-overlay.html', 'https://whatslip.com/events/*', 'https://whatslip.com/*'],
  );
});

test('site scripts: an id collision is rejected, naming the file', () => {
  // Two names whose paths differ only in case, or only in a replaced character.
  const twins = collectUserScripts({ registry: null, files: ['whatslip.com%2fa.js', 'whatslip.com%2fA.js'], allowlist: SITE_ALLOWED });
  assert.equal(twins.ok, false);
  assert.deepEqual(twins.errors, [
    'site script "whatslip.com%2fa.js": its id "site-whatslip.com-2fa" collides with site script "whatslip.com%2fA.js"',
  ]);
  assert.deepEqual(
    twins.scripts.map((script) => script.file),
    ['whatslip.com%2fA.js'],
  );

  const taken = collectUserScripts({
    registry: { version: 1, scripts: [entry({ id: 'site-whatslip.com' })] },
    files: ['fixture-promo-focus.js', 'whatslip.com.js'],
    allowlist: SITE_ALLOWED,
  });
  assert.equal(taken.ok, false);
  assert.deepEqual(taken.errors, [
    'site script "whatslip.com.js": its id "site-whatslip.com" collides with a registry entry',
  ]);
});

// N4. Two file names for one page used to build as two scripts on it.
test('site scripts: two files that derive the same origin and pathname are refused', () => {
  const twice = collectUserScripts({
    registry: null,
    files: ['whatslip.com.js', 'whatslip.com%2f*.js', 'whatslip.com%2fslip.js'],
    allowlist: SITE_ALLOWED,
  });
  assert.equal(twice.ok, false);
  assert.deepEqual(twice.errors, [
    'site script "whatslip.com.js": its scope https://whatslip.com/* is already the scope of site script "whatslip.com%2f*.js"',
  ]);
  assert.deepEqual(
    twice.scripts.map((script) => script.file),
    ['whatslip.com%2f*.js', 'whatslip.com%2fslip.js'],
  );
  // D-011 N4: a registry script for the same scope is refused the same way.
  const shared = collectUserScripts({
    registry: { version: 1, scripts: [entry({ scope: { origin: 'https://whatslip.com', pathname: '/slip', frame: 'top' } })] },
    files: ['fixture-promo-focus.js', 'whatslip.com%2fslip.js', 'whatslip.com%2fslip%2f*.js'],
    allowlist: SITE_ALLOWED,
  });
  assert.equal(shared.ok, false);
  assert.deepEqual(shared.errors, [
    'site script "whatslip.com%2fslip.js": its scope https://whatslip.com/slip is already the scope of registry script "fixture-promo-focus"',
  ]);
  assert.deepEqual(
    shared.scripts.map((script) => script.file),
    ['fixture-promo-focus.js', 'whatslip.com%2fslip%2f*.js'],
  );
  // Different pages of one host are still different scripts.
  const pages = collectUserScripts({
    registry: null,
    files: ['whatslip.com%2fslip.js', 'whatslip.com%2fslip%2f*.js', 'whatslip.com%3a8443%2fslip.js'],
    allowlist: SITE_ALLOWED,
  });
  assert.deepEqual(pages.errors, []);
  assert.equal(pages.scripts.length, 3);
});

test('site scripts: an unreadable registry stops the scan instead of guessing', () => {
  const result = collectUserScripts({
    registry: { version: 2, scripts: [entry()] },
    files: ['fixture-promo-focus.js', 'whatslip.com.js'],
    allowlist: SITE_ALLOWED,
  });
  assert.equal(result.ok, false);
  assert.deepEqual(result.errors, ['registry.version must be 1']);
  assert.deepEqual(result.scripts, []);
});

test('site scripts: registry problems and site problems are reported together', () => {
  const result = collectUserScripts({
    registry: { version: 1, scripts: [entry({ runAt: 'whenever' })] },
    files: ['fixture-promo-focus.js', 'elsewhere.example.js', '*.js'],
    allowlist: SITE_ALLOWED,
  });
  assert.equal(result.ok, false);
  assert.equal(result.errors.length, 3);
  assert.match(result.errors[0], /registry script "fixture-promo-focus": script\.runAt/);
  assert.match(result.errors[1], /site script "\*\.js"/);
  assert.match(result.errors[2], /site script "elsewhere\.example\.js": origin https:\/\/elsewhere\.example is not on the allowlist/);
});

async function siteRuns(file: string, url: string): Promise<{ ran: number; events: FixerEvent[] }> {
  const entry = site(file);
  const dom = await page('<main><h1>Slip</h1></main>', { url });
  const events: FixerEvent[] = [];
  let ran = 0;
  startUserScript(
    { id: entry.id, hash: HASH, scope: entry.scope, runAt: entry.runAt, allowlist: SITE_ALLOWED },
    () => (ran += 1),
    { window: dom.window, report: (event) => events.push(event) },
  );
  return { ran, events };
}

test('site scripts: a site script runs in scope', async () => {
  const inScope: [string, string][] = [
    ['whatslip.com.js', 'https://whatslip.com/'],
    ['whatslip.com.js', 'https://whatslip.com/any/path/at/all?q=1#x'],
    ['whatslip.com.js', 'https://whatslip.com:443/slip'],
    ['whatslip.com%2fpath%2fwhatever%2fpage.js', 'https://whatslip.com/path/whatever/page?ref=mail'],
    ['whatslip.com%2fevents%2f*.js', 'https://whatslip.com/events/'],
    ['whatslip.com%2fevents%2f*.js', 'https://whatslip.com/events/42/markets'],
    ['127.0.0.1%3a41731%2fpromo-overlay.html.js', `${ORIGIN}/promo-overlay.html`],
  ];
  for (const [file, url] of inScope) {
    const { ran, events } = await siteRuns(file, url);
    assert.equal(ran, 1, `${file} on ${url}`);
    assert.deepEqual(
      events.map((event) => [event.kind, event.scriptId, event.hash]),
      [['userscript-ran', site(file).id, HASH]],
    );
  }
});

test('site scripts: a site script does not run on another host, another path, or a lookalike host', async () => {
  const outOfScope: [string, string, string][] = [
    ['another host', 'whatslip.com.js', 'https://sportsbook.example/'],
    ['a lookalike host', 'whatslip.com.js', 'https://whatslip.com.evil.example/'],
    ['a lookalike host with a matching path', 'whatslip.com%2fevents%2f*.js', 'https://whatslip.com.evil.example/events/42'],
    ['a subdomain', 'whatslip.com.js', 'https://www.whatslip.com/'],
    ['a host that only ends the same way', 'whatslip.com.js', 'https://notwhatslip.com/'],
    ['the host as user-info of another', 'whatslip.com.js', 'https://whatslip.com@evil.example/'],
    ['plain http', 'whatslip.com.js', 'http://whatslip.com/'],
    ['another port', 'whatslip.com.js', 'https://whatslip.com:8443/'],
    ['another path', 'whatslip.com%2fpath%2fwhatever%2fpage.js', 'https://whatslip.com/path/whatever/other'],
    ['a longer path', 'whatslip.com%2fpath%2fwhatever%2fpage.js', 'https://whatslip.com/path/whatever/page/more'],
    ['a path sharing a prefix', 'whatslip.com%2fpath%2fwhatever%2fpage.js', 'https://whatslip.com/path/whatever/page2'],
    ['a trailing slash', 'whatslip.com%2fpath%2fwhatever%2fpage.js', 'https://whatslip.com/path/whatever/page/'],
    ['a different case', 'whatslip.com%2fpath%2fwhatever%2fpage.js', 'https://whatslip.com/Path/Whatever/Page'],
    ['outside the subtree', 'whatslip.com%2fevents%2f*.js', 'https://whatslip.com/eventsx/42'],
    ['the subtree root without its slash', 'whatslip.com%2fevents%2f*.js', 'https://whatslip.com/events'],
    ['another path on the fixture host', '127.0.0.1%3a41731%2fpromo-overlay.html.js', `${ORIGIN}/odds-cell.html`],
    ['another port on the fixture host', '127.0.0.1%3a41731%2fpromo-overlay.html.js', 'http://127.0.0.1:41732/promo-overlay.html'],
    ['a lookalike of the fixture host', '127.0.0.1%3a41731%2fpromo-overlay.html.js', 'http://127.0.0.1.evil.example:41731/promo-overlay.html'],
  ];
  for (const [label, file, url] of outOfScope) {
    const { ran, events } = await siteRuns(file, url);
    assert.equal(ran, 0, `${label}: ${file} on ${url}`);
    assert.deepEqual(events, [], label);
  }
});
