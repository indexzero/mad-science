import assert from 'node:assert/strict';
import { test } from 'node:test';

import { startCore } from '../src/core.ts';
import type { Core } from '../src/core.ts';
import type { Rule } from '../src/schema.ts';
import { validateBundle } from '../src/schema.ts';
import { ALLOWED, BUILD, FakeClock, ORIGIN, attributeSnapshot, compile, flush, oddsRule, page, recorder } from './support/dom.ts';
import type { Recorder } from './support/dom.ts';

const CELL = '<div data-testid="odds-home">2.10</div>';
const PATCHED = { role: 'button', 'aria-label': 'Home win, 2.10', tabindex: '0' };

type Running = { core: Core; clock: FakeClock; log: Recorder; settle(): Promise<void> };

function run(win: unknown, rules: Rule[], options: Record<string, unknown> = {}): Running {
  const clock = new FakeClock();
  const log = recorder();
  const core = startCore({ window: win, host: log.host(rules), adapter: 'wkwebview', build: BUILD, clock, ...options });
  return {
    core,
    clock,
    log,
    // Delivers pending mutation records, then lets the debounce elapse.
    async settle() {
      await flush();
      clock.advance(60);
      await flush();
    },
  };
}

function attributes(element: Element): Record<string, string> {
  const found: Record<string, string> = {};
  for (const attribute of Array.from(element.attributes)) found[attribute.name] = attribute.value;
  return found;
}

function target(doc: Document, selector = '[data-testid="odds-home"]'): Element {
  const element = doc.querySelector(selector);
  assert.ok(element, `${selector} must exist`);
  return element;
}

test('core: applies the whole patch and reports ready then applied', async () => {
  const dom = await page(CELL);
  const { log } = run(dom.window, compile(oddsRule()));
  assert.deepEqual(attributes(target(dom.window.document)), { 'data-testid': 'odds-home', ...PATCHED });
  assert.deepEqual(log.kinds(), ['ready', 'applied']);
  const [ready, applied] = log.events;
  assert.deepEqual(ready, {
    v: 1,
    kind: 'ready',
    t: 0,
    origin: ORIGIN,
    path: '/odds-cell.html',
    adapter: 'wkwebview',
    browser: { product: 'jsdom', version: '0', engine: 'test' },
    build: BUILD,
  });
  assert.deepEqual(applied, {
    v: 1,
    kind: 'applied',
    t: 0,
    origin: ORIGIN,
    path: '/odds-cell.html',
    ruleId: 'fixture-odds-cell',
    matchCount: 1,
    attrs: ['role', 'aria-label', 'tabindex'],
  });
});

test('core: applying twice is a no-op and reports nothing new', async () => {
  const dom = await page(`${CELL}<p id="other">x</p>`);
  const { core, log, clock, settle } = run(dom.window, compile(oddsRule()));
  const before = attributeSnapshot(dom.window.document);
  core.evaluate();
  core.evaluate();
  assert.equal(core.stats().evaluations, 3);
  // An unrelated mutation triggers one more pass, which also changes nothing.
  (dom.window.document.getElementById('other') as Element).setAttribute('title', 'changed');
  await settle();
  assert.equal(core.stats().evaluations, 4);
  clock.advance(5000);
  await flush();
  assert.equal(core.stats().evaluations, 4);
  assert.deepEqual(log.kinds(), ['ready', 'applied']);
  assert.deepEqual(
    attributeSnapshot(dom.window.document).filter((line) => !line.includes('title=')),
    before,
  );
});

test('core: its own writes never schedule another evaluation', async () => {
  const dom = await page(CELL);
  const { core, clock, settle } = run(dom.window, compile(oddsRule()));
  await settle();
  clock.advance(10_000);
  await flush();
  assert.equal(core.stats().evaluations, 1);
  assert.equal(clock.pending, 0);
});

test('core: a count mismatch applies nothing and reports drift once', async () => {
  const dom = await page(`${CELL}${CELL}`);
  const before = dom.window.document.documentElement.outerHTML;
  const { core, log } = run(dom.window, compile(oddsRule()));
  core.evaluate();
  assert.equal(dom.window.document.documentElement.outerHTML, before);
  assert.deepEqual(log.kinds(), ['ready', 'drift']);
  assert.deepEqual(
    { ruleId: log.events[1].ruleId, matchCount: log.events[1].matchCount, reason: log.events[1].reason },
    { ruleId: 'fixture-odds-cell', matchCount: 2, reason: 'count-mismatch' },
  );
});

test('core: drift after apply reverts every attribute and listener, and reports', async () => {
  const dom = await page(`<div id="list">${CELL}</div>`);
  const doc = dom.window.document;
  const before = doc.documentElement.outerHTML;
  let clicks = 0;
  const first = target(doc);
  first.addEventListener('click', () => {
    clicks += 1;
  });
  const { log, settle } = run(dom.window, compile(oddsRule()));
  assert.equal(first.getAttribute('role'), 'button');

  // The fixture-9 case: a second element matching the selector arrives late.
  const late = doc.createElement('div');
  late.setAttribute('data-testid', 'odds-home');
  (doc.getElementById('list') as Element).append(late);
  await settle();

  assert.deepEqual(attributes(first), { 'data-testid': 'odds-home' });
  assert.deepEqual(attributes(late), { 'data-testid': 'odds-home' });
  assert.deepEqual(log.kinds(), ['ready', 'applied', 'reverted', 'drift']);
  assert.deepEqual(log.events[2].attrs, ['role', 'aria-label', 'tabindex']);
  assert.equal(log.events[2].reason, 'count-mismatch');
  assert.equal(log.events[3].matchCount, 2);

  first.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  assert.equal(clicks, 0, 'the keyboard listener is gone');

  // When the count comes back, the rule applies again.
  late.remove();
  await settle();
  assert.equal(first.getAttribute('role'), 'button');
  assert.deepEqual(log.kinds(), ['ready', 'applied', 'reverted', 'drift', 'applied']);
  first.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  assert.equal(clicks, 1);

  // And taking it all back leaves the original markup.
  (doc.getElementById('list') as Element).append(late);
  await settle();
  late.remove();
  assert.equal(doc.documentElement.outerHTML, before);
});

test('core: a changing wrong count is reported once per count', async () => {
  const dom = await page(`<div id="list">${CELL}${CELL}</div>`);
  const doc = dom.window.document;
  const { log, settle } = run(dom.window, compile(oddsRule()));
  const third = doc.createElement('div');
  third.setAttribute('data-testid', 'odds-home');
  (doc.getElementById('list') as Element).append(third);
  await settle();
  (doc.getElementById('list') as Element).setAttribute('title', 'x');
  await settle();
  assert.deepEqual(
    log.of('drift').map((event) => event.matchCount),
    [2, 3],
  );
});

const AUTHOR_CASES: [string, string, Record<string, unknown>][] = [
  ['an explicit role', '<div data-testid="odds-home" role="link">2.10</div>', {}],
  ['an existing aria-label', '<div data-testid="odds-home" aria-label="Home">2.10</div>', {}],
  ['an existing tabindex', '<div data-testid="odds-home" tabindex="0">2.10</div>', {}],
  ['a native button', '<button data-testid="odds-home">2.10</button>', {}],
  ['a native link', '<a href="/x" data-testid="odds-home">2.10</a>', {}],
  ['a native input', '<input data-testid="odds-home">', { patch: { role: 'button' } }],
  ['a native summary', '<details><summary data-testid="odds-home">More</summary></details>', {}],
  [
    'a natively focusable target given a tabindex',
    '<button data-testid="odds-home"></button>',
    { patch: { 'aria-label': 'Remove', tabindex: '0' }, targetHasNativeRole: true },
  ],
  [
    'an existing state attribute',
    '<button data-testid="odds-home" aria-expanded="false">More</button><div id="panel"></div>',
    { patch: { 'aria-expanded': { bind: { selector: '#panel', when: 'visible' } } } },
  ],
  [
    'an existing aria-describedby',
    '<input data-testid="odds-home" aria-describedby="hint"><p id="hint">h</p>',
    { patch: { 'aria-describedby': 'error' } },
  ],
  [
    'a name from aria-label when the patch sets aria-labelledby',
    '<div data-testid="odds-home" aria-label="Slip"></div><h2 id="t">Slip</h2>',
    { patch: { role: 'region', 'aria-labelledby': 't' } },
  ],
  [
    'a name from a resolvable aria-labelledby',
    '<div data-testid="odds-home" aria-labelledby="t"></div><h2 id="t">Slip</h2>',
    { patch: { role: 'region', 'aria-label': 'Bet slip' } },
  ],
  [
    'a name from an associated label',
    '<label for="stake">Stake</label><input id="stake" data-testid="odds-home">',
    { patch: { 'aria-label': 'Stake' }, targetHasNativeRole: true },
  ],
  [
    'a name from a wrapping label',
    '<label>Stake <input data-testid="odds-home"></label>',
    { patch: { 'aria-label': 'Stake' }, targetHasNativeRole: true },
  ],
  [
    'a name from the content of a native button',
    '<button data-testid="odds-home">Remove</button>',
    { patch: { 'aria-label': 'Remove selection' }, targetHasNativeRole: true },
  ],
  [
    'a name from an image alternative inside a native button',
    '<button data-testid="odds-home"><img alt="Remove" src="data:,"></button>',
    { patch: { 'aria-label': 'Remove selection' }, targetHasNativeRole: true },
  ],
  [
    'a name from the content of an explicit role',
    '<span data-testid="odds-home" role="tab">Singles</span>',
    { patch: { 'aria-label': 'Singles tab' }, targetHasNativeRole: true },
  ],
];

for (const [label, markup, overrides] of AUTHOR_CASES) {
  test(`core: author semantics skip the whole rule: ${label}`, async () => {
    const dom = await page(markup);
    const before = dom.window.document.documentElement.outerHTML;
    const { core, log } = run(dom.window, compile(oddsRule(overrides)));
    core.evaluate();
    assert.equal(dom.window.document.documentElement.outerHTML, before, 'nothing is applied');
    assert.deepEqual(log.kinds(), ['ready', 'skipped']);
    assert.equal(log.events[1].reason, 'author-semantics');
    assert.equal(log.events[1].ruleId, 'fixture-odds-cell');
  });
}

const ABSENT_CASES: [string, string, Record<string, unknown>][] = [
  ['an empty role attribute', '<div data-testid="odds-home" role="">2.10</div>', {}],
  ['a blank aria-label', '<div data-testid="odds-home" aria-label="  ">2.10</div>', {}],
  ['text in an element with no role', '<div data-testid="odds-home">2.10</div>', {}],
  [
    'an aria-labelledby that resolves to nothing',
    '<div data-testid="odds-home" aria-labelledby="missing">2.10</div>',
    {},
  ],
  [
    'an icon-only native button',
    '<button data-testid="odds-home"><svg aria-hidden="true"><path d="M0 0"></path></svg></button>',
    { patch: { 'aria-label': 'Remove selection' }, targetHasNativeRole: true },
  ],
  [
    'a placeholder, which is not a name',
    '<input data-testid="odds-home" placeholder="Stake">',
    { patch: { 'aria-label': 'Stake' }, targetHasNativeRole: true },
  ],
  [
    'a link without href',
    '<a data-testid="odds-home">2.10</a>',
    {},
  ],
];

for (const [label, markup, overrides] of ABSENT_CASES) {
  test(`core: absent semantics are repaired: ${label}`, async () => {
    const dom = await page(markup);
    const { log } = run(dom.window, compile(oddsRule(overrides)));
    assert.deepEqual(log.kinds(), ['ready', 'applied']);
  });
}

test('core: one node with author semantics stops the rule for every node', async () => {
  const dom = await page(`${CELL}<div data-testid="odds-home" role="link">3.40</div>`);
  const before = dom.window.document.documentElement.outerHTML;
  const { log } = run(dom.window, compile(oddsRule({ expectedMatches: 2 })));
  assert.equal(dom.window.document.documentElement.outerHTML, before);
  assert.deepEqual(log.kinds(), ['ready', 'skipped']);
  assert.equal(log.events[1].matchCount, 2);
});

test('core: an emptied attribute is overwritten and restored on revert', async () => {
  const dom = await page('<div id="wrap"><div data-testid="odds-home" role="">2.10</div></div>');
  const doc = dom.window.document;
  const before = doc.documentElement.outerHTML;
  const { settle } = run(dom.window, compile(oddsRule()));
  const cell = target(doc);
  assert.equal(cell.getAttribute('role'), 'button');
  const extra = cell.cloneNode(false) as Element;
  for (const name of Object.keys(PATCHED)) extra.removeAttribute(name);
  (doc.getElementById('wrap') as Element).append(extra);
  await settle();
  extra.remove();
  assert.equal(doc.documentElement.outerHTML, before);
});

test('core: override with a review note replaces author semantics and restores them', async () => {
  const dom = await page('<div id="wrap"><div data-testid="odds-home" role="link" aria-label="Odds">2.10</div></div>');
  const doc = dom.window.document;
  const before = doc.documentElement.outerHTML;
  const rule = oddsRule({ override: true, overrideReviewed: 'Fixture author-wrong; review R-7.' });
  const { log, settle } = run(dom.window, compile(rule));
  const cell = target(doc);
  assert.deepEqual(attributes(cell), { 'data-testid': 'odds-home', ...PATCHED });
  assert.deepEqual(log.kinds(), ['ready', 'applied']);

  const extra = doc.createElement('div');
  extra.setAttribute('data-testid', 'odds-home');
  (doc.getElementById('wrap') as Element).append(extra);
  await settle();
  extra.remove();
  assert.equal(doc.documentElement.outerHTML, before, 'the author values come back on revert');
});

test('core: override without a review note never loads, so nothing is applied', async () => {
  const dom = await page('<div data-testid="odds-home" role="link">2.10</div>');
  const before = dom.window.document.documentElement.outerHTML;
  const loaded = validateBundle({ version: 1, rules: [oddsRule({ override: true })] }, ALLOWED);
  assert.deepEqual(loaded.rules, []);
  const { log } = run(dom.window, loaded.rules, { invalidRuleIds: loaded.invalid.map((entry) => entry.id) });
  assert.equal(dom.window.document.documentElement.outerHTML, before);
  assert.deepEqual(log.kinds(), ['ready', 'invalid-rule']);
  assert.equal(log.events[1].ruleId, 'fixture-odds-cell');
  assert.equal(log.events[1].reason, 'schema');
});

test('core: a visible binding follows the bound element', async () => {
  const dom = await page(
    '<button data-testid="market-toggle">More markets</button><div id="wrap"><div id="market-panel" hidden>Markets</div></div>',
    { head: '<style>.closed { display: none } .ghost { visibility: hidden }</style>' },
  );
  const doc = dom.window.document;
  const rule = oddsRule({
    id: 'fixture-market-disclosure',
    selector: "[data-testid='market-toggle']",
    patch: { 'aria-expanded': { bind: { selector: '#market-panel', when: 'visible' } }, 'aria-controls': 'market-panel' },
  });
  const { log, settle } = run(dom.window, compile(rule));
  const toggle = target(doc, '[data-testid="market-toggle"]');
  const panel = target(doc, '#market-panel');
  const wrap = target(doc, '#wrap');
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(toggle.getAttribute('aria-controls'), 'market-panel');

  const steps: [() => void, string, string][] = [
    [() => panel.removeAttribute('hidden'), 'true', 'hidden attribute removed'],
    [() => panel.setAttribute('class', 'closed'), 'false', 'display: none'],
    [() => panel.removeAttribute('class'), 'true', 'display restored'],
    [() => panel.setAttribute('class', 'ghost'), 'false', 'visibility: hidden'],
    [() => panel.removeAttribute('class'), 'true', 'visibility restored'],
    [() => wrap.setAttribute('class', 'closed'), 'false', 'an ancestor is display: none'],
    [() => wrap.removeAttribute('class'), 'true', 'ancestor restored'],
    [() => wrap.setAttribute('hidden', ''), 'false', 'an ancestor is hidden'],
    [() => wrap.removeAttribute('hidden'), 'true', 'ancestor shown'],
    [() => panel.remove(), 'false', 'the bound element is gone'],
    [() => wrap.append(panel), 'true', 'the bound element is back'],
  ];
  for (const [change, expected, label] of steps) {
    change();
    await settle();
    assert.equal(toggle.getAttribute('aria-expanded'), expected, label);
  }
  // A state change is not a new application.
  assert.deepEqual(log.kinds(), ['ready', 'applied']);
  assert.deepEqual(log.events[1].attrs, ['aria-controls', 'aria-expanded']);
});

test('core: has-class and present bindings follow the bound element', async () => {
  const dom = await page(
    '<div data-testid="tab-singles" class="tab is-active">Singles</div><div id="slot"></div>',
  );
  const doc = dom.window.document;
  const rule = oddsRule({
    selector: "[data-testid='tab-singles']",
    patch: {
      role: 'button',
      'aria-label': 'Singles',
      tabindex: '0',
      'aria-pressed': { bind: { selector: "[data-testid='tab-singles']", when: 'has-class', class: 'is-active' } },
      'aria-invalid': { bind: { selector: '#slot > .error', when: 'present' } },
    },
  });
  const { settle } = run(dom.window, compile(rule));
  const tab = target(doc, '[data-testid="tab-singles"]');
  assert.equal(tab.getAttribute('aria-pressed'), 'true');
  assert.equal(tab.getAttribute('aria-invalid'), 'false');

  tab.setAttribute('class', 'tab');
  await settle();
  assert.equal(tab.getAttribute('aria-pressed'), 'false');
  tab.setAttribute('class', 'tab is-active-not');
  await settle();
  assert.equal(tab.getAttribute('aria-pressed'), 'false', 'a class name is compared whole');
  tab.setAttribute('class', 'is-active tab');
  await settle();
  assert.equal(tab.getAttribute('aria-pressed'), 'true');

  const error = doc.createElement('p');
  error.setAttribute('class', 'error');
  (doc.getElementById('slot') as Element).append(error);
  await settle();
  assert.equal(tab.getAttribute('aria-invalid'), 'true');
  error.remove();
  await settle();
  assert.equal(tab.getAttribute('aria-invalid'), 'false');
});

test('core: a node added later is patched', async () => {
  const dom = await page('<div id="list"></div>');
  const doc = dom.window.document;
  const { log, settle } = run(dom.window, compile(oddsRule()));
  assert.deepEqual(log.kinds(), ['ready', 'drift']);
  assert.equal(log.events[1].matchCount, 0);

  const cell = doc.createElement('div');
  cell.setAttribute('data-testid', 'odds-home');
  (doc.getElementById('list') as Element).append(cell);
  await flush();
  assert.equal(cell.getAttribute('role'), null, 'nothing happens before the debounce elapses');
  await settle();
  assert.deepEqual(attributes(cell), { 'data-testid': 'odds-home', ...PATCHED });
  assert.deepEqual(log.kinds(), ['ready', 'drift', 'applied']);
});

test('core: a replaced node is patched and the old node is restored', async () => {
  const dom = await page(`<div id="list">${CELL}</div>`);
  const doc = dom.window.document;
  const { log, settle } = run(dom.window, compile(oddsRule()));
  const old = target(doc);
  const fresh = doc.createElement('div');
  fresh.setAttribute('data-testid', 'odds-home');
  old.replaceWith(fresh);
  await settle();
  assert.deepEqual(attributes(fresh), { 'data-testid': 'odds-home', ...PATCHED });
  assert.deepEqual(attributes(old), { 'data-testid': 'odds-home' }, 'a detached node keeps nothing');
  assert.deepEqual(log.kinds(), ['ready', 'applied', 'applied']);
});

test('core: a node that stops matching is restored while another takes its place', async () => {
  const dom = await page('<div class="tab active" id="a">A</div><div class="tab" id="b">B</div>');
  const doc = dom.window.document;
  const rule = oddsRule({ selector: '.tab.active', patch: { role: 'button', 'aria-label': 'Current', tabindex: '0' } });
  const { settle } = run(dom.window, compile(rule));
  const a = target(doc, '#a');
  const b = target(doc, '#b');
  assert.equal(a.getAttribute('role'), 'button');
  a.setAttribute('class', 'tab');
  b.setAttribute('class', 'tab active');
  await settle();
  assert.deepEqual(attributes(a), { class: 'tab', id: 'a' });
  assert.equal(b.getAttribute('aria-label'), 'Current');
});

test('core: a mutation storm stays within budget and terminates', async () => {
  const dom = await page('<div id="list"></div><p id="noise">x</p>');
  const doc = dom.window.document;
  const { core, clock, log } = run(dom.window, compile(oddsRule()));
  const noise = target(doc, '#noise');
  // Record the clock time of every evaluation, taken as it queries the rule.
  const stamps: number[] = [];
  let seen = core.stats().evaluations;
  const query = doc.querySelectorAll.bind(doc);
  doc.querySelectorAll = ((selector: string) => {
    if (core.stats().evaluations !== seen) {
      seen = core.stats().evaluations;
      stamps.push(clock.time);
    }
    return query(selector);
  }) as typeof doc.querySelectorAll;

  // Three seconds of continuous page mutations, 200 per second.
  for (let step = 0; step < 600; step += 1) {
    noise.setAttribute('title', String(step));
    if (step === 300) {
      const cell = doc.createElement('div');
      cell.setAttribute('data-testid', 'odds-home');
      (doc.getElementById('list') as Element).append(cell);
    }
    await flush();
    clock.advance(5);
  }
  const during = core.stats().evaluations;
  assert.equal(stamps.length, during - 1, 'every evaluation after the first was timed');
  assert.ok(during >= 30, `the storm does not starve evaluation (${during} passes)`);
  for (let index = 0; index + 20 < stamps.length; index += 1) {
    assert.ok(
      stamps[index + 20] - stamps[index] >= 1000,
      'no more than 20 evaluations start in any one-second window',
    );
  }
  assert.equal(target(doc).getAttribute('role'), 'button', 'the node added mid-storm was patched');

  // After the storm the core goes quiet.
  await flush();
  clock.advance(10_000);
  await flush();
  const after = core.stats().evaluations;
  assert.ok(after <= during + 1);
  clock.advance(60_000);
  await flush();
  assert.equal(core.stats().evaluations, after);
  assert.equal(clock.pending, 0, 'no timer is left running');
  assert.deepEqual(log.kinds().filter((kind) => kind !== 'skipped'), ['ready', 'drift', 'applied']);
});

test('core: over budget, requests coalesce and one skipped event says so', async () => {
  const dom = await page(CELL);
  const { core, clock, log } = run(dom.window, compile(oddsRule()));
  // One evaluation ran at start. Ask for 60 more within the same second.
  for (let index = 0; index < 60; index += 1) {
    core.evaluate();
    clock.advance(10);
  }
  assert.equal(core.stats().evaluations, 20, 'the budget caps a one-second window at 20');
  assert.deepEqual(log.of('skipped').map((event) => event.reason), ['budget']);
  assert.equal(log.of('skipped')[0].ruleId, undefined);
  clock.advance(1000);
  assert.equal(core.stats().evaluations, 21, 'the coalesced requests become exactly one deferred evaluation');
  clock.advance(60_000);
  assert.equal(core.stats().evaluations, 21);
  assert.equal(clock.pending, 0);
});

test('core: a hashchange flood is bounded by the budget', async () => {
  const dom = await page(CELL);
  const { core, clock, log } = run(dom.window, compile(oddsRule()));
  for (let index = 0; index < 100; index += 1) {
    dom.window.dispatchEvent(new dom.window.Event('hashchange'));
  }
  assert.equal(core.stats().evaluations, 20);
  assert.equal(log.of('skipped').length, 1);
  clock.advance(2000);
  assert.equal(core.stats().evaluations, 21);
});

test('core: nothing but the declared patch appears on the document or the window', async () => {
  const dom = await page(
    `<main><h1>Odds</h1>${CELL}<p id="slip-count">0</p><form><input name="stake" value="25"></form></main>`,
  );
  const doc = dom.window.document;
  const before = attributeSnapshot(doc);
  const globalsBefore = Object.getOwnPropertyNames(dom.window).sort();
  const markupBefore = doc.documentElement.outerHTML;
  const nodesBefore = doc.querySelectorAll('*').length;
  const { settle } = run(dom.window, compile(oddsRule()));
  await settle();

  const cellIndex = Array.from(doc.querySelectorAll('*')).indexOf(target(doc));
  const added = attributeSnapshot(doc).filter((line) => !before.includes(line));
  assert.deepEqual(added, [
    `div#${cellIndex} role=button`,
    `div#${cellIndex} aria-label=Home win, 2.10`,
    `div#${cellIndex} tabindex=0`,
  ]);
  assert.equal(attributeSnapshot(doc).length, before.length + 3, 'no attribute was removed or changed');
  assert.deepEqual(Object.getOwnPropertyNames(dom.window).sort(), globalsBefore, 'no global was added');
  assert.equal(doc.querySelectorAll('*').length, nodesBefore, 'no node was created or removed');
  assert.equal(target(doc).textContent, '2.10');
  assert.equal(target(doc).getAttribute('class'), null);
  assert.equal(target(doc).getAttribute('style'), null);

  const cell = target(doc);
  for (const name of Object.keys(PATCHED)) cell.removeAttribute(name);
  assert.equal(doc.documentElement.outerHTML, markupBefore, 'only those three attributes differed');
});

test('core: a selector the engine rejects is skipped with reason schema', async () => {
  const dom = await page(CELL);
  const before = dom.window.document.documentElement.outerHTML;
  const { core, log } = run(dom.window, compile(oddsRule({ selector: 'div[' }), oddsRule({ id: 'good' })));
  core.evaluate();
  assert.deepEqual(log.kinds(), ['ready', 'skipped', 'applied']);
  assert.deepEqual([log.events[1].ruleId, log.events[1].reason], ['fixture-odds-cell', 'schema']);
  assert.equal(log.events[2].ruleId, 'good');
  assert.notEqual(dom.window.document.documentElement.outerHTML, before);
});

test('core: a binding selector the engine rejects is skipped with reason schema', async () => {
  const dom = await page('<button data-testid="odds-home">More</button>');
  const before = dom.window.document.documentElement.outerHTML;
  const rule = oddsRule({ patch: { 'aria-expanded': { bind: { selector: '#panel[', when: 'visible' } } } });
  const { log } = run(dom.window, compile(rule));
  assert.deepEqual(log.kinds(), ['ready', 'skipped']);
  assert.equal(log.events[1].reason, 'schema');
  assert.equal(dom.window.document.documentElement.outerHTML, before);
});

test('core: a rule whose selector depends on its own patch is stopped, not oscillated', async () => {
  const dom = await page(`${CELL}<p id="noise">x</p>`);
  const doc = dom.window.document;
  const before = doc.documentElement.outerHTML;
  const rule = oddsRule({ selector: "[data-testid='odds-home']:not([role])" });
  const { log, settle } = run(dom.window, compile(rule));
  assert.deepEqual(log.kinds(), ['ready', 'skipped']);
  assert.equal(log.events[1].reason, 'schema');
  assert.equal(doc.documentElement.outerHTML, before);
  for (let step = 0; step < 5; step += 1) {
    target(doc, '#noise').setAttribute('title', String(step));
    await settle();
  }
  assert.deepEqual(log.kinds(), ['ready', 'skipped']);
  target(doc, '#noise').removeAttribute('title');
  assert.equal(doc.documentElement.outerHTML, before);
});

test('core: two rules may not write the same attribute on one node', async () => {
  const dom = await page(CELL);
  const second = oddsRule({
    id: 'second',
    patch: { role: 'link' },
    override: true,
    overrideReviewed: 'Deliberate conflict for the test.',
  });
  const { log } = run(dom.window, compile(oddsRule(), second));
  assert.deepEqual(log.kinds(), ['ready', 'applied', 'skipped']);
  assert.deepEqual([log.events[2].ruleId, log.events[2].reason], ['second', 'schema']);
  assert.equal(target(dom.window.document).getAttribute('role'), 'button');
});

test('core: two rules may patch different attributes of one node', async () => {
  const dom = await page('<div data-testid="odds-home">2.10</div><div id="panel" hidden></div>');
  const second = oddsRule({
    id: 'state',
    patch: { 'aria-expanded': { bind: { selector: '#panel', when: 'visible' } } },
  });
  const { log } = run(dom.window, compile(oddsRule(), second));
  assert.deepEqual(log.kinds(), ['ready', 'applied', 'applied']);
  assert.deepEqual(attributes(target(dom.window.document)), {
    'data-testid': 'odds-home',
    ...PATCHED,
    'aria-expanded': 'false',
  });
});

test('core: when the page takes over a patched attribute the rule steps back', async () => {
  const dom = await page(CELL);
  const doc = dom.window.document;
  const { log, settle } = run(dom.window, compile(oddsRule()));
  const cell = target(doc);
  cell.setAttribute('aria-label', 'Author label');
  await settle();
  assert.deepEqual(attributes(cell), { 'data-testid': 'odds-home', 'aria-label': 'Author label' });
  assert.deepEqual(log.kinds(), ['ready', 'applied', 'reverted', 'skipped']);
  assert.deepEqual(log.events[2].attrs, ['role', 'tabindex'], 'only what was still the core’s is removed');
  assert.equal(log.events[3].reason, 'author-semantics');
  cell.setAttribute('title', 'x');
  await settle();
  assert.deepEqual(log.kinds(), ['ready', 'applied', 'reverted', 'skipped'], 'and it is reported once');
});

test('core: an attribute the page keeps removing is restored a few times, then given up', async () => {
  const dom = await page(CELL);
  const doc = dom.window.document;
  const { log, settle } = run(dom.window, compile(oddsRule()));
  const cell = target(doc);
  for (let round = 0; round < 3; round += 1) {
    cell.removeAttribute('role');
    await settle();
    assert.equal(cell.getAttribute('role'), 'button', `restored in round ${round + 1}`);
  }
  cell.removeAttribute('role');
  await settle();
  assert.deepEqual(attributes(cell), { 'data-testid': 'odds-home' });
  assert.deepEqual(log.kinds(), ['ready', 'applied', 'applied', 'applied', 'applied', 'reverted', 'skipped']);
  assert.deepEqual(log.events[2].attrs, ['role']);
  cell.setAttribute('title', 'x');
  await settle();
  assert.deepEqual(attributes(cell), { 'data-testid': 'odds-home', title: 'x' }, 'the rule stays off');
});

test('core: leaving scope through history reverts, and coming back re-applies', async () => {
  const dom = await page(CELL);
  const doc = dom.window.document;
  const before = doc.documentElement.outerHTML;
  const { log } = run(dom.window, compile(oddsRule()));
  assert.equal(target(doc).getAttribute('role'), 'button');

  dom.window.history.pushState({}, '', '/other.html?token=abc');
  dom.window.dispatchEvent(new dom.window.PopStateEvent('popstate'));
  assert.equal(doc.documentElement.outerHTML, before);
  assert.deepEqual(log.kinds(), ['ready', 'applied', 'reverted']);
  assert.deepEqual(
    { reason: log.events[2].reason, path: log.events[2].path, attrs: log.events[2].attrs },
    { reason: 'out-of-scope', path: '/other.html', attrs: ['role', 'aria-label', 'tabindex'] },
  );

  dom.window.history.pushState({}, '', '/odds-cell.html#slip');
  dom.window.dispatchEvent(new dom.window.Event('hashchange'));
  assert.equal(target(doc).getAttribute('role'), 'button');
  assert.deepEqual(log.kinds(), ['ready', 'applied', 'reverted', 'applied']);
});

test('core: scope is re-checked on mutation and on pageshow as well', async () => {
  const dom = await page(`${CELL}<p id="noise">x</p>`);
  const doc = dom.window.document;
  const { log, settle } = run(dom.window, compile(oddsRule()));
  // A single-page navigation with no history event, followed by a DOM change.
  dom.window.history.pushState({}, '', '/event/42');
  target(doc, '#noise').setAttribute('title', 'x');
  await settle();
  assert.equal(target(doc).getAttribute('role'), null);
  assert.deepEqual(log.kinds(), ['ready', 'applied', 'reverted']);
  dom.window.history.pushState({}, '', '/odds-cell.html');
  dom.window.dispatchEvent(new dom.window.Event('pageshow'));
  assert.equal(target(doc).getAttribute('role'), 'button');
});

test('core: a rule for another page or another origin does nothing and says nothing', async () => {
  const dom = await page(CELL, { url: `${ORIGIN}/unmatched.html` });
  const before = dom.window.document.documentElement.outerHTML;
  const live = oddsRule({
    id: 'live',
    scope: { scheme: 'https', host: 'sportsbook.example', pathname: '/*', frame: 'top' },
  });
  const { log, settle } = run(dom.window, compile(oddsRule(), live));
  await settle();
  assert.deepEqual(log.kinds(), ['ready']);
  assert.equal(dom.window.document.documentElement.outerHTML, before);
});

test('core: a top rule in a child frame is skipped with reason frame', async () => {
  const dom = await page('<iframe id="child"></iframe>');
  const child = (dom.window.document.getElementById('child') as HTMLIFrameElement).contentWindow as any;
  child.document.body.insertAdjacentHTML('beforeend', CELL);
  const before = child.document.documentElement.outerHTML;
  // The child document is about:blank, so give the rule a location to match.
  const framed = new Proxy(child, {
    get(object, key) {
      if (key === 'location') return { href: `${ORIGIN}/odds-cell.html`, origin: ORIGIN, pathname: '/odds-cell.html' };
      const found = Reflect.get(object, key);
      return typeof found === 'function' ? found.bind(object) : found;
    },
  });
  const { core, log } = run(framed, compile(oddsRule()));
  core.evaluate();
  assert.deepEqual(log.kinds(), ['ready', 'skipped']);
  assert.deepEqual([log.events[1].ruleId, log.events[1].reason], ['fixture-odds-cell', 'frame']);
  assert.equal(child.document.documentElement.outerHTML, before);
});

test('core: evaluation waits for the document to finish parsing', async () => {
  const dom = await page(CELL);
  const doc = dom.window.document;
  let state = 'loading';
  Object.defineProperty(doc, 'readyState', { configurable: true, get: () => state });
  const { core, log } = run(dom.window, compile(oddsRule()));
  core.evaluate();
  assert.deepEqual(log.kinds(), ['ready'], 'ready is sent at once; rules wait');
  assert.equal(target(doc).getAttribute('role'), null);
  state = 'interactive';
  doc.dispatchEvent(new dom.window.Event('DOMContentLoaded'));
  assert.equal(target(doc).getAttribute('role'), 'button');
  assert.deepEqual(log.kinds(), ['ready', 'applied']);
});

test('core: stop ends observation', async () => {
  const dom = await page('<div id="list"></div>');
  const doc = dom.window.document;
  const { core, clock, settle } = run(dom.window, compile(oddsRule()));
  core.stop();
  const cell = doc.createElement('div');
  cell.setAttribute('data-testid', 'odds-home');
  (doc.getElementById('list') as Element).append(cell);
  await settle();
  dom.window.dispatchEvent(new dom.window.Event('hashchange'));
  assert.equal(cell.getAttribute('role'), null);
  assert.equal(core.stats().evaluations, 1);
  assert.equal(clock.pending, 0);
});

test('core: a host whose report throws does not stop the core', async () => {
  const dom = await page(CELL);
  const rules = compile(oddsRule());
  const core = startCore({
    window: dom.window,
    host: {
      rules: () => rules,
      report: () => {
        throw new Error('host is gone');
      },
      browserMetadata: () => ({ product: 'jsdom', version: '0', engine: 'test' }),
    },
    adapter: 'webextension',
    build: BUILD,
    clock: new FakeClock(),
  });
  assert.equal(target(dom.window.document).getAttribute('role'), 'button');
  core.stop();
});
