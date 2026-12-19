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
  const core = startCore({
    window: win,
    host: log.host(rules),
    adapter: 'wkwebview',
    build: BUILD,
    allowlist: ALLOWED,
    clock,
    ...options,
  });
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
  const { log, clock, settle } = run(dom.window, compile(oddsRule()));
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
  clock.advance(100);
  assert.equal(clicks, 0, 'the control no longer answers the keyboard');

  // When the count comes back, the rule applies again.
  late.remove();
  await settle();
  assert.equal(first.getAttribute('role'), 'button');
  assert.deepEqual(log.kinds(), ['ready', 'applied', 'reverted', 'drift', 'applied']);
  first.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  clock.advance(100);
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
  ['an existing tabindex of another value', '<div data-testid="odds-home" tabindex="-1">2.10</div>', {}],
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
    { patch: { 'aria-expanded': { bind: { selector: '#panel', when: 'visible' } } }, targetHasNativeRole: true },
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
  ['a tabindex the author already set to the patch value', '<div data-testid="odds-home" tabindex="0">2.10</div>', {}],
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
    targetHasNativeRole: true,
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
      'aria-expanded': { bind: { selector: '#slot > .error', when: 'present' } },
    },
  });
  const { settle } = run(dom.window, compile(rule));
  const tab = target(doc, '[data-testid="tab-singles"]');
  assert.equal(tab.getAttribute('aria-pressed'), 'true');
  assert.equal(tab.getAttribute('aria-expanded'), 'false');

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
  assert.equal(tab.getAttribute('aria-expanded'), 'true');
  error.remove();
  await settle();
  assert.equal(tab.getAttribute('aria-expanded'), 'false');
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
  const dom = await page('<div class="tab active" id="a">Slip</div><div class="tab" id="b">Slip</div>');
  const doc = dom.window.document;
  const rule = oddsRule({ selector: '.tab.active', patch: { role: 'button', 'aria-label': 'Current slip', tabindex: '0' } });
  const { settle } = run(dom.window, compile(rule));
  const a = target(doc, '#a');
  const b = target(doc, '#b');
  assert.equal(a.getAttribute('role'), 'button');
  a.setAttribute('class', 'tab');
  b.setAttribute('class', 'tab active');
  await settle();
  assert.deepEqual(attributes(a), { class: 'tab', id: 'a' });
  assert.equal(b.getAttribute('aria-label'), 'Current slip');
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
  const rule = oddsRule({
    targetHasNativeRole: true,
    patch: { 'aria-expanded': { bind: { selector: '#panel[', when: 'visible' } } },
  });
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
    targetHasNativeRole: true,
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
    { reason: 'out-of-scope', path: '/odds-cell.html', attrs: ['role', 'aria-label', 'tabindex'] },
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

// --- D-007 findings -----------------------------------------------------------

function press(win: any, element: Element, clock: FakeClock): void {
  element.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  element.dispatchEvent(new win.KeyboardEvent('keyup', { key: 'Enter', bubbles: true, cancelable: true }));
  clock.advance(0);
}

// M1. A copy of a patched node carries the patch and none of the behaviour.
// The core used to find no record for it, see a role, and report
// `skipped`/`author-semantics`: a focusable button deaf to the keyboard, under
// a reason that says the site fixed itself.
test('core: a patched node the page parses again is taken over, not called the author’s', async () => {
  const dom = await page(`<div id="wrap">${CELL}</div>`);
  const doc = dom.window.document;
  const before = doc.documentElement.outerHTML;
  const { log, clock, settle } = run(dom.window, compile(oddsRule()));
  const wrap = target(doc, '#wrap');
  // The page renders the same markup again from a string.
  // eslint-disable-next-line no-self-assign
  wrap.innerHTML = wrap.innerHTML;
  await settle();
  const again = target(doc);
  assert.deepEqual(attributes(again), { 'data-testid': 'odds-home', ...PATCHED });
  assert.deepEqual(log.kinds(), ['ready', 'applied', 'applied']);
  assert.deepEqual(log.events[2].attrs, ['role', 'aria-label', 'tabindex']);
  assert.ok(!log.events.some((event) => event.reason === 'author-semantics'));

  let clicks = 0;
  again.addEventListener('click', () => {
    clicks += 1;
  });
  press(dom.window, again, clock);
  assert.equal(clicks, 1, 'the copy answers the keyboard');

  // It is the core's now, so a revert takes every attribute off it again.
  const extra = doc.createElement('div');
  extra.setAttribute('data-testid', 'odds-home');
  wrap.append(extra);
  await settle();
  extra.remove();
  assert.equal(doc.documentElement.outerHTML, before);
});

// D-011 M4. The core never removes an attribute from a node it did not write
// to: a second node beside a recorded one is a count mismatch like any other.
test('core: a node beside the original that carries the patch is left exactly as it is', async () => {
  const dom = await page(`<div id="wrap">${CELL}</div><div id="other"></div>`);
  const doc = dom.window.document;
  const { log, settle } = run(dom.window, compile(oddsRule()));
  const original = target(doc);
  const copy = original.cloneNode(true) as Element;
  target(doc, '#other').append(copy);
  await settle();
  assert.deepEqual(attributes(original), { 'data-testid': 'odds-home' }, 'the recorded node is reverted');
  assert.deepEqual(attributes(copy), { 'data-testid': 'odds-home', ...PATCHED }, 'the other node is not the core’s');
  assert.deepEqual(log.kinds(), ['ready', 'applied', 'reverted', 'drift']);
  assert.deepEqual(log.events[2].attrs, ['role', 'aria-label', 'tabindex']);

  // Once it is the only match it replaced nothing the rule holds: it is the
  // author's, and it is still left alone.
  original.remove();
  await settle();
  assert.deepEqual(attributes(copy), { 'data-testid': 'odds-home', ...PATCHED });
  assert.deepEqual(log.kinds(), ['ready', 'applied', 'reverted', 'drift', 'skipped']);
  assert.equal(log.events[4].reason, 'author-semantics');
});

test('core: an author’s control that replaces a patched node with a bare role and tabindex is not taken over', async () => {
  // The D-011 M4 input: the patch names nothing, so a node that carries it
  // proves nothing about where it came from.
  const bare = { patch: { role: 'button', tabindex: '0', keyboardActivation: true } };
  const dom = await page(`<main id="m"><div data-testid="odds-home">2.10</div></main>`);
  const doc = dom.window.document;
  const { log, clock, settle } = run(dom.window, compile(oddsRule(bare)), { maxEvaluationsPerSecond: 1000 });
  assert.deepEqual(log.kinds(), ['ready', 'applied']);
  target(doc, '#m').innerHTML = '<div data-testid="odds-home" role="button" tabindex="0">2.10</div>';
  const author = target(doc);
  let adds = 0;
  author.addEventListener('click', () => {
    adds += 1;
  });
  author.addEventListener('keydown', (event: any) => {
    if (event.key === 'Enter') adds += 1;
  });
  await settle();
  assert.deepEqual(log.kinds(), ['ready', 'applied', 'skipped']);
  assert.equal(log.events[2].reason, 'author-semantics');
  press(dom.window, author, clock);
  clock.advance(100);
  assert.equal(adds, 1, 'the author’s own Enter, and no second activation');

  // Leaving scope takes nothing from the author's control.
  dom.window.history.pushState({}, '', '/elsewhere.html');
  dom.window.dispatchEvent(new dom.window.PopStateEvent('popstate'));
  assert.deepEqual(attributes(author), { 'data-testid': 'odds-home', role: 'button', tabindex: '0' });
});

test('core: a copy is taken over only in the place of a patched node that left, as the same element under the same parent', async () => {
  const cases: [string, (doc: Document, original: Element) => Element][] = [
    [
      'under another parent',
      (doc, original) => {
        const copy = original.cloneNode(true) as Element;
        original.remove();
        target(doc, '#other').append(copy);
        return copy;
      },
    ],
    [
      'as another element',
      (doc, original) => {
        const copy = doc.createElement('span');
        for (const attribute of Array.from(original.attributes)) copy.setAttribute(attribute.name, attribute.value);
        copy.textContent = '2.10';
        original.replaceWith(copy);
        return copy;
      },
    ],
  ];
  for (const [label, swap] of cases) {
    const dom = await page(`<div id="wrap">${CELL}</div><div id="other"></div>`);
    const doc = dom.window.document;
    const { log, settle } = run(dom.window, compile(oddsRule()));
    const copy = swap(doc, target(doc));
    await settle();
    assert.deepEqual(log.kinds(), ['ready', 'applied', 'skipped'], label);
    assert.equal(log.events[2].reason, 'author-semantics', label);
    assert.deepEqual(attributes(copy), { 'data-testid': 'odds-home', ...PATCHED }, label);
  }
});

test('core: a copy taken over is reverted like a node the core patched', async () => {
  const dom = await page(`<div id="wrap">${CELL}</div>`);
  const doc = dom.window.document;
  const { log, settle } = run(dom.window, compile(oddsRule()));
  const copy = target(doc).cloneNode(true) as Element;
  target(doc).replaceWith(copy);
  await settle();
  assert.deepEqual(log.kinds(), ['ready', 'applied', 'applied']);
  dom.window.history.pushState({}, '', '/elsewhere.html');
  dom.window.dispatchEvent(new dom.window.PopStateEvent('popstate'));
  assert.deepEqual(attributes(copy), { 'data-testid': 'odds-home' });
  assert.deepEqual(log.kinds(), ['ready', 'applied', 'applied', 'reverted']);
});

test('core: a clone that is the only match is adopted, with a bound state as it stood when copied', async () => {
  const dom = await page('<div id="wrap"><div data-testid="tab" class="is-active">Singles</div></div>');
  const doc = dom.window.document;
  const rule = oddsRule({
    selector: "[data-testid='tab']",
    patch: {
      role: 'button',
      'aria-label': 'Singles',
      tabindex: '0',
      keyboardActivation: true,
      'aria-pressed': { bind: { selector: "[data-testid='tab']", when: 'has-class', class: 'is-active' } },
    },
  });
  const { log, settle } = run(dom.window, compile(rule));
  const first = target(doc, '[data-testid="tab"]');
  assert.equal(first.getAttribute('aria-pressed'), 'true');
  const copy = first.cloneNode(true) as Element;
  copy.setAttribute('class', '');
  first.replaceWith(copy);
  await settle();
  assert.equal(copy.getAttribute('aria-pressed'), 'false', 'the state is computed again, not kept from the copy');
  assert.deepEqual(log.kinds(), ['ready', 'applied', 'applied']);
  assert.deepEqual(log.events[2].attrs, ['role', 'aria-label', 'aria-pressed', 'tabindex']);
});

test('core: the same attributes on a page the rule never touched are still the author’s', async () => {
  // Nothing was ever applied here, so this cannot be a copy of the core's work.
  const dom = await page('<div data-testid="odds-home" role="button" aria-label="Home win, 2.10" tabindex="0">2.10</div>');
  const before = dom.window.document.documentElement.outerHTML;
  const { log, settle } = run(dom.window, compile(oddsRule()));
  await settle();
  assert.deepEqual(log.kinds(), ['ready', 'skipped']);
  assert.equal(log.events[1].reason, 'author-semantics');
  assert.equal(dom.window.document.documentElement.outerHTML, before);
});

test('core: a copy the page then changed is not taken over', async () => {
  const dom = await page(`<div id="wrap">${CELL}</div>`);
  const doc = dom.window.document;
  const { log, settle } = run(dom.window, compile(oddsRule()));
  const copy = target(doc).cloneNode(true) as Element;
  copy.setAttribute('aria-label', 'Home win');
  target(doc).replaceWith(copy);
  await settle();
  assert.equal(copy.getAttribute('aria-label'), 'Home win', 'a value that is not the rule’s is left alone');
  assert.deepEqual(log.kinds(), ['ready', 'applied', 'skipped']);
  assert.equal(log.events[2].reason, 'author-semantics');
});

// M2. Nothing checked that the element was still the control that was
// reviewed. The observer did not see text change, and apply compared
// attributes only, so a literal name outlived the text it described.
test('core: a literal name that no longer contains the visible text is taken back as drift', async () => {
  const dom = await page(`<span>Home win</span>${CELL}`);
  const doc = dom.window.document;
  const { core, log, settle } = run(dom.window, compile(oddsRule()));
  const cell = target(doc);
  assert.equal(cell.getAttribute('aria-label'), 'Home win, 2.10');
  const evaluations = core.stats().evaluations;

  // The price changes in place: character data, no node added or removed.
  (cell.firstChild as Text).data = '1.45';
  await settle();
  assert.ok(core.stats().evaluations > evaluations, 'a change of text is observed');
  assert.deepEqual(attributes(cell), { 'data-testid': 'odds-home' }, 'the stale name is gone, with the rest of the patch');
  assert.deepEqual(log.kinds(), ['ready', 'applied', 'reverted', 'drift']);
  assert.deepEqual(
    { reason: log.events[2].reason, attrs: log.events[2].attrs },
    { reason: 'schema', attrs: ['role', 'aria-label', 'tabindex'] },
  );
  assert.deepEqual(
    { reason: log.events[3].reason, attrs: log.events[3].attrs, matchCount: log.events[3].matchCount },
    { reason: 'schema', attrs: ['aria-label'], matchCount: 1 },
  );
  assert.equal(JSON.stringify(log.events).includes('1.45'), false, 'the text itself is never reported');

  // Still wrong: said once, not on every pass.
  cell.textContent = '9.99';
  await settle();
  assert.deepEqual(log.kinds(), ['ready', 'applied', 'reverted', 'drift']);

  // The text the name was reviewed against comes back, and so does the rule.
  cell.textContent = '2.10';
  await settle();
  assert.equal(cell.getAttribute('aria-label'), 'Home win, 2.10');
  assert.deepEqual(log.kinds(), ['ready', 'applied', 'reverted', 'drift', 'applied']);
});

test('core: a name is checked against the text when the rule is first applied, too', async () => {
  // A control that reads "Deposit" and carries the hook of the price cell.
  const dom = await page('<div data-testid="odds-home">Deposit</div>');
  const before = dom.window.document.documentElement.outerHTML;
  const { log } = run(dom.window, compile(oddsRule()));
  assert.deepEqual(log.kinds(), ['ready', 'drift']);
  assert.deepEqual([log.events[1].reason, log.events[1].attrs], ['schema', ['aria-label']]);
  assert.equal(dom.window.document.documentElement.outerHTML, before);
});

test('core: a re-rendered node is named again only if its text still fits the name', async () => {
  const dom = await page(`<div id="slot">${CELL}</div>`);
  const doc = dom.window.document;
  const { log, settle } = run(dom.window, compile(oddsRule()));
  const fresh = doc.createElement('div');
  fresh.setAttribute('data-testid', 'odds-home');
  fresh.textContent = '2.29';
  target(doc, '#slot').replaceChildren(fresh);
  await settle();
  assert.deepEqual(attributes(fresh), { 'data-testid': 'odds-home' });
  assert.deepEqual(log.kinds(), ['ready', 'applied', 'drift']);
});

const NAME_CASES: [string, string, Record<string, unknown>, boolean][] = [
  ['an icon with no text', '<div data-testid="odds-home"><svg aria-hidden="true"><path d="M0 0"></path></svg></div>', {}, true],
  ['an empty control', '<div data-testid="odds-home"></div>', {}, true],
  ['text in another case and spacing', '<div data-testid="odds-home"> HOME   WIN </div>', {}, true],
  ['text split across inline elements', '<div data-testid="odds-home"><b>Home win,</b><i>2.10</i></div>', {}, true],
  ['text hidden from assistive technology', '<div data-testid="odds-home">2.10<span aria-hidden="true">▲</span></div>', {}, true],
  ['text in a hidden child', '<div data-testid="odds-home">2.10<span hidden>was 1.90</span></div>', {}, true],
  ['text the stylesheet hides', '<div data-testid="odds-home">2.10<span class="gone">was 1.90</span></div>', {}, true],
  ['an SVG title, which is not shown', '<div data-testid="odds-home">2.10<svg><title>Trending up</title></svg></div>', {}, true],
  ['more text than the name holds', '<div data-testid="odds-home">2.10 Boosted</div>', {}, false],
  ['other text of the same length', '<div data-testid="odds-home">3.40</div>', {}, false],
  [
    'a native button named by a rule, with its text in the name',
    '<button data-testid="odds-home"><svg aria-hidden="true"></svg></button>',
    { patch: { 'aria-label': 'Remove Home win' }, targetHasNativeRole: true },
    true,
  ],
  [
    'a region, which is not named by repeating what is inside it',
    '<div data-testid="odds-home"><h2>Play slip</h2><p>Home win at 2.10</p></div>',
    { patch: { role: 'region', 'aria-label': 'Bet slip' } },
    true,
  ],
  [
    'a dialog',
    '<div data-testid="odds-home"><p>Every winning pick pays double.</p></div>',
    { patch: { role: 'dialog', 'aria-label': 'Weekend offer' } },
    true,
  ],
  [
    'a text field, whose content is a value and not a label',
    '<textarea data-testid="odds-home">typed text</textarea>',
    { patch: { 'aria-label': 'Note' }, targetHasNativeRole: true },
    true,
  ],
  [
    'a link repaired by a rule',
    '<div data-testid="odds-home">Rules</div>',
    { patch: { role: 'link', 'aria-label': 'Terms', tabindex: '0' } },
    false,
  ],
];

for (const [label, markup, overrides, fits] of NAME_CASES) {
  test(`core: label in name: ${label} ${fits ? 'passes' : 'is drift'}`, async () => {
    const dom = await page(markup, { head: '<style>.gone { display: none }</style>' });
    const { log } = run(dom.window, compile(oddsRule(overrides)));
    assert.deepEqual(log.kinds(), ['ready', fits ? 'applied' : 'drift']);
  });
}

// M3. Only a native interactive role stopped a role patch, so a heading, a
// list, a landmark, a table, and a dialog were all silently given a new role,
// and a name from alt, title, legend, caption, or figcaption was written over.
const NATIVE_ROLE_CASES: [string, string, Record<string, unknown>][] = [
  ['a heading made a button', '<h2 data-testid="odds-home">Match winner</h2>', { patch: { role: 'button', tabindex: '0', keyboardActivation: true } }],
  ['a list made a group', '<ul data-testid="odds-home"><li>a</li></ul>', { patch: { role: 'group' } }],
  ['a list item made a button', '<ul><li data-testid="odds-home">2.10</li></ul>', {}],
  ['a navigation landmark made a list', '<nav data-testid="odds-home"><a href="/x">x</a></nav>', { patch: { role: 'list' } }],
  ['a table made a list', '<table data-testid="odds-home"><tbody><tr><td>1</td></tr></tbody></table>', { patch: { role: 'list' } }],
  ['a table cell made a button', '<table><tbody><tr><td data-testid="odds-home">2.10</td></tr></tbody></table>', {}],
  ['a dialog made an alert', '<dialog data-testid="odds-home" open>hi</dialog>', { patch: { role: 'alert' } }],
  ['the main landmark made a region', '<main data-testid="odds-home">x</main>', { patch: { role: 'region', 'aria-label': 'x' } }],
  ['a banner made a region', '<header data-testid="odds-home">x</header>', { patch: { role: 'region', 'aria-label': 'x' } }],
  ['a named section made a group', '<section data-testid="odds-home" aria-labelledby="t"><h2 id="t">Slip</h2></section>', { patch: { role: 'group' } }],
  ['an image made a button', '<img data-testid="odds-home" src="data:,">', { patch: { role: 'button', tabindex: '0', keyboardActivation: true } }],
  ['a figure made a group', '<figure data-testid="odds-home"></figure>', { patch: { role: 'group' } }],
  ['a fieldset given a role and a name', '<fieldset data-testid="odds-home"><legend>Stake</legend></fieldset>', { patch: { role: 'group', 'aria-label': 'Payment' } }],
  ['a name over an image alternative', '<img data-testid="odds-home" alt="Close promotion" src="data:,">', { patch: { 'aria-label': 'Dismiss' }, targetHasNativeRole: true }],
  ['a name over a title on a button', '<button data-testid="odds-home" title="Remove selection"><svg aria-hidden="true"></svg></button>', { patch: { 'aria-label': 'Close offer' }, targetHasNativeRole: true }],
  ['a name over a title on a field', '<input data-testid="odds-home" type="text" title="Stake in dollars">', { patch: { 'aria-label': 'Promo code' }, targetHasNativeRole: true }],
  ['a name over a legend', '<fieldset data-testid="odds-home"><legend>Stake</legend></fieldset>', { patch: { 'aria-label': 'Payment' }, targetHasNativeRole: true }],
  ['a name over a caption', '<table data-testid="odds-home"><caption>Odds</caption><tbody><tr><td>1</td></tr></tbody></table>', { patch: { 'aria-label': 'Prices' }, targetHasNativeRole: true }],
  ['a name over a figcaption', '<figure data-testid="odds-home"><figcaption>Form guide</figcaption></figure>', { patch: { 'aria-label': 'Chart' }, targetHasNativeRole: true }],
  ['a name over an SVG title', '<svg data-testid="odds-home" role="img"><title>Trending up</title></svg>', { patch: { 'aria-label': 'Chart' }, targetHasNativeRole: true }],
  ['a name over the alternative of an image button', '<input data-testid="odds-home" type="image" alt="Search" src="data:,">', { patch: { 'aria-label': 'Go' }, targetHasNativeRole: true }],
];

for (const [label, markup, overrides] of NATIVE_ROLE_CASES) {
  test(`core: native semantics are not written over: ${label}`, async () => {
    const dom = await page(markup);
    const before = dom.window.document.documentElement.outerHTML;
    const { log } = run(dom.window, compile(oddsRule(overrides)));
    assert.deepEqual(log.kinds(), ['ready', 'skipped']);
    assert.equal(log.events[1].reason, 'author-semantics');
    assert.equal(dom.window.document.documentElement.outerHTML, before, 'nothing is applied');
  });
}

const GENERIC_CASES: [string, string, Record<string, unknown>][] = [
  ['a paragraph made an alert', '<p data-testid="odds-home">Enter a whole number</p>', { patch: { role: 'alert' } }],
  ['a span made a button', '<span data-testid="odds-home">2.10</span>', {}],
  ['an unnamed section made a region', '<section data-testid="odds-home"><p>x</p></section>', { patch: { role: 'region', 'aria-label': 'Play slip' } }],
  ['a header inside an article made a group', '<article><header data-testid="odds-home">x</header></article>', { patch: { role: 'group' } }],
  ['a decorative image made a button', '<img data-testid="odds-home" alt="" src="data:,">', {}],
  ['an empty title, which names nothing', '<button data-testid="odds-home" title=" "><svg aria-hidden="true"></svg></button>', { patch: { 'aria-label': 'Remove Home win' }, targetHasNativeRole: true }],
  ['an empty legend', '<fieldset data-testid="odds-home"><legend> </legend></fieldset>', { patch: { 'aria-label': 'Stake' }, targetHasNativeRole: true }],
];

for (const [label, markup, overrides] of GENERIC_CASES) {
  test(`core: a gap in native semantics is still filled: ${label}`, async () => {
    const dom = await page(markup);
    const { log } = run(dom.window, compile(oddsRule(overrides)));
    assert.deepEqual(log.kinds(), ['ready', 'applied']);
  });
}

test('core: a reviewed override may still replace a native role', async () => {
  const dom = await page('<ul><li data-testid="odds-home">2.10</li></ul>');
  const rule = oddsRule({ override: true, overrideReviewed: 'The list is presentational; review R-9.' });
  const { log } = run(dom.window, compile(rule));
  assert.deepEqual(log.kinds(), ['ready', 'applied']);
  assert.equal(target(dom.window.document).getAttribute('role'), 'button');
});

// M4. `targetHasNativeRole` was a claim nobody checked.
test('core: targetHasNativeRole is held against every match, and the rule is skipped when it is false', async () => {
  const cases: [string, string, Record<string, unknown>][] = [
    ['a name on a div', '<div data-testid="odds-home">2.10</div>', { patch: { 'aria-label': 'Place bet 2.10' } }],
    ['a name by reference on a span', '<span data-testid="odds-home">x</span><h2 id="t">T</h2>', { patch: { 'aria-labelledby': 't' } }],
    ['a state on a div', '<div data-testid="odds-home">More</div><div id="p"></div>', { patch: { 'aria-expanded': { bind: { selector: '#p', when: 'visible' } } } }],
    ['a name on a paragraph', '<p data-testid="odds-home">2.10</p>', { patch: { 'aria-label': 'Home win, 2.10' } }],
  ];
  for (const [label, markup, overrides] of cases) {
    const dom = await page(markup);
    const before = dom.window.document.documentElement.outerHTML;
    const { log } = run(dom.window, compile(oddsRule({ ...overrides, targetHasNativeRole: true })));
    assert.deepEqual(log.kinds(), ['ready', 'skipped'], label);
    assert.deepEqual([log.events[1].reason, log.events[1].matchCount], ['schema', 1], label);
    assert.equal(dom.window.document.documentElement.outerHTML, before, label);
  }
});

test('core: a native or explicit role satisfies targetHasNativeRole', async () => {
  for (const markup of [
    '<button data-testid="odds-home"><svg aria-hidden="true"></svg></button>',
    '<div data-testid="odds-home" role="button"><svg aria-hidden="true"></svg></div>',
    '<input data-testid="odds-home" type="text">',
    '<h2 data-testid="odds-home"></h2>',
  ]) {
    const dom = await page(markup);
    const rule = oddsRule({ patch: { 'aria-label': 'Remove Home win' }, targetHasNativeRole: true });
    const { log } = run(dom.window, compile(rule));
    assert.deepEqual(log.kinds(), ['ready', 'applied'], markup);
  }
});

test('core: when the site turns the button a rule names into a div, the name is taken back', async () => {
  const dom = await page('<div id="slot"><button data-testid="odds-home"><svg aria-hidden="true"></svg></button></div>');
  const doc = dom.window.document;
  const rule = oddsRule({ patch: { 'aria-label': 'Remove Home win' }, targetHasNativeRole: true });
  const { log, settle } = run(dom.window, compile(rule));
  assert.deepEqual(log.kinds(), ['ready', 'applied']);
  const plain = doc.createElement('div');
  plain.setAttribute('data-testid', 'odds-home');
  target(doc, '#slot').replaceChildren(plain);
  await settle();
  assert.deepEqual(attributes(plain), { 'data-testid': 'odds-home' });
  assert.deepEqual(log.kinds(), ['ready', 'applied', 'skipped']);
  assert.equal(log.events[2].reason, 'schema');
  // It is not given up for good: the button comes back, and so does its name.
  const button = doc.createElement('button');
  button.setAttribute('data-testid', 'odds-home');
  target(doc, '#slot').replaceChildren(button);
  await settle();
  assert.equal(button.getAttribute('aria-label'), 'Remove Home win');
});

// M5, at apply time. The loader holds a patch role to the role-to-state
// table; with no patch role the element's own role is held to it here.
test('core: a state the element’s own role does not support is not written', async () => {
  const bound = { bind: { selector: '#p', when: 'visible' } };
  const refused: [string, string, string][] = [
    ['aria-pressed on a text field', '<input data-testid="odds-home" type="text">', 'aria-pressed'],
    ['aria-selected on a button', '<button data-testid="odds-home">A</button>', 'aria-selected'],
    ['aria-invalid on a button', '<button data-testid="odds-home">A</button>', 'aria-invalid'],
    ['aria-expanded on a heading', '<h2 data-testid="odds-home">A</h2>', 'aria-expanded'],
    ['aria-pressed on an explicit tab', '<div data-testid="odds-home" role="tab">A</div>', 'aria-pressed'],
  ];
  for (const [label, markup, name] of refused) {
    const dom = await page(`${markup}<div id="p"></div>`);
    const before = dom.window.document.documentElement.outerHTML;
    const { log } = run(dom.window, compile(oddsRule({ patch: { [name]: bound }, targetHasNativeRole: true })));
    assert.deepEqual(log.kinds(), ['ready', 'skipped'], label);
    assert.equal(log.events[1].reason, 'schema', label);
    assert.equal(dom.window.document.documentElement.outerHTML, before, label);
  }
  const allowed: [string, string, string][] = [
    ['aria-invalid on a text field', '<input data-testid="odds-home" type="text">', 'aria-invalid'],
    ['aria-invalid on a select', '<select data-testid="odds-home"><option>a</option></select>', 'aria-invalid'],
    ['aria-expanded on a button', '<button data-testid="odds-home">A</button>', 'aria-expanded'],
    ['aria-pressed on a button', '<button data-testid="odds-home">A</button>', 'aria-pressed'],
    ['aria-selected on an explicit tab', '<div data-testid="odds-home" role="tab">A</div>', 'aria-selected'],
    ['aria-selected on an option', '<select><option data-testid="odds-home">a</option></select>', 'aria-selected'],
  ];
  for (const [label, markup, name] of allowed) {
    const dom = await page(`${markup}<div id="p"></div>`);
    const { log } = run(dom.window, compile(oddsRule({ patch: { [name]: bound }, targetHasNativeRole: true })));
    assert.deepEqual(log.kinds(), ['ready', 'applied'], label);
  }
});

// M6. ID references were never resolved, so a name or a relationship that
// pointed at nothing was `applied`, and losing the target was silent.
test('core: a reference to an element that does not exist is drift, and nothing is applied', async () => {
  const dom = await page('<button data-testid="odds-home">More</button><div id="market-panel">p</div>');
  const before = dom.window.document.documentElement.outerHTML;
  const dangling = oddsRule({ patch: { 'aria-controls': 'no-such-panel', 'aria-describedby': 'no-such-text' } });
  const partial = oddsRule({ id: 'partial', patch: { 'aria-describedby': 'market-panel no-such-text' } });
  const { log } = run(dom.window, compile(dangling, partial));
  assert.deepEqual(log.kinds(), ['ready', 'drift', 'drift']);
  assert.deepEqual(
    [log.events[1].reason, log.events[1].attrs, log.events[1].matchCount],
    ['schema', ['aria-describedby', 'aria-controls'], 1],
  );
  assert.deepEqual(log.events[2].attrs, ['aria-describedby'], 'every id of a list must resolve');
  assert.equal(dom.window.document.documentElement.outerHTML, before);
});

test('core: losing the element a name refers to reverts the rule and reports drift', async () => {
  // The shape of the promo dialog fixture.
  const dom = await page('<div id="promo"><h2 id="promo-title">Double chips weekend</h2></div>');
  const doc = dom.window.document;
  const rule = oddsRule({ id: 'dialog', selector: '#promo', patch: { role: 'dialog', 'aria-labelledby': 'promo-title' } });
  const { log, settle } = run(dom.window, compile(rule));
  const promo = target(doc, '#promo');
  assert.equal(promo.getAttribute('aria-labelledby'), 'promo-title');

  const title = target(doc, '#promo-title');
  title.setAttribute('id', 'promo-heading-v2');
  await settle();
  assert.deepEqual(attributes(promo), { id: 'promo' }, 'a dialog with a name that resolves to nothing is not left behind');
  assert.deepEqual(log.kinds(), ['ready', 'applied', 'reverted', 'drift']);
  assert.deepEqual([log.events[2].reason, log.events[2].attrs], ['schema', ['role', 'aria-labelledby']]);
  assert.deepEqual([log.events[3].reason, log.events[3].attrs], ['schema', ['aria-labelledby']]);
  assert.equal(JSON.stringify(log.events).includes('promo-heading-v2'), false, 'the id is never reported');

  title.setAttribute('id', 'promo-title');
  await settle();
  assert.equal(promo.getAttribute('aria-labelledby'), 'promo-title');
  assert.deepEqual(log.kinds(), ['ready', 'applied', 'reverted', 'drift', 'applied']);

  // Removing the element altogether is the same loss.
  title.remove();
  await settle();
  assert.deepEqual(attributes(promo), { id: 'promo' });
  assert.deepEqual(log.kinds(), ['ready', 'applied', 'reverted', 'drift', 'applied', 'reverted', 'drift']);
});

test('core: the panel a disclosure controls must exist for the state to be written', async () => {
  const dom = await page('<button data-testid="market-toggle">More markets</button><div id="wrap"><div id="market-panel" hidden>Markets</div></div>');
  const doc = dom.window.document;
  const rule = oddsRule({
    selector: "[data-testid='market-toggle']",
    targetHasNativeRole: true,
    patch: { 'aria-expanded': { bind: { selector: '#market-panel', when: 'visible' } }, 'aria-controls': 'market-panel' },
  });
  const { log, settle } = run(dom.window, compile(rule));
  const toggle = target(doc, '[data-testid="market-toggle"]');
  const panel = target(doc, '#market-panel');
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  panel.remove();
  await settle();
  assert.deepEqual(attributes(toggle), { 'data-testid': 'market-toggle' });
  assert.deepEqual(log.kinds(), ['ready', 'applied', 'reverted', 'drift']);
  target(doc, '#wrap').append(panel);
  await settle();
  assert.equal(toggle.getAttribute('aria-controls'), 'market-panel');
});

// N2. Nothing bounded how often a rule could be applied and taken back, or how
// many events it could send.
test('core: two rules that undo each other stop after a few flips, each with one budget event', async () => {
  const dom = await page('<div id="b">b</div><div id="a">a</div><div id="noise"></div>');
  const doc = dom.window.document;
  const { log, settle } = run(
    dom.window,
    compile(
      oddsRule({ id: 'A', selector: '#b:not([role]) ~ #a', patch: { role: 'group' } }),
      oddsRule({ id: 'B', selector: 'body:has(#a[role]) #b', patch: { role: 'group' } }),
    ),
  );
  const noise = target(doc, '#noise');
  for (let step = 0; step < 40; step += 1) {
    noise.setAttribute('title', String(step));
    await settle();
  }
  const quiet = log.events.length;
  const flips = (id: string) => log.events.filter((event) => event.ruleId === id && event.kind === 'reverted').length;
  assert.ok(flips('A') <= 5 && flips('B') <= 5, `A was taken back ${flips('A')} times and B ${flips('B')}`);
  const stopped = log.events.filter((event) => event.kind === 'skipped' && event.reason === 'budget');
  assert.ok(stopped.length >= 1, 'a rule that flaps is stopped with reason budget');
  assert.ok(quiet < 60, `40 unrelated mutations produced ${quiet} events`);
  for (let step = 0; step < 40; step += 1) {
    noise.setAttribute('title', `again ${step}`);
    await settle();
  }
  assert.equal(log.events.length, quiet, 'and then both rules are quiet');
});

test('core: a rule that keeps flipping is stopped with its patch taken back', async () => {
  const dom = await page(`<div id="list">${CELL}</div>`);
  const doc = dom.window.document;
  const before = doc.documentElement.outerHTML;
  const { log, settle } = run(dom.window, compile(oddsRule()));
  const list = target(doc, '#list');
  const extra = doc.createElement('div');
  extra.setAttribute('data-testid', 'odds-home');
  for (let round = 0; round < 12; round += 1) {
    list.append(extra);
    await settle();
    extra.remove();
    await settle();
  }
  assert.equal(doc.documentElement.outerHTML, before, 'nothing is left applied');
  assert.equal(log.of('reverted').length, 5);
  assert.equal(log.of('applied').length, 5);
  const last = log.events.at(-1) as (typeof log.events)[number];
  assert.deepEqual([last.kind, last.reason, last.ruleId], ['skipped', 'budget', 'fixture-odds-cell']);
});

test('core: leaving the page through history is not a flip, however often it happens', async () => {
  const dom = await page(CELL);
  const doc = dom.window.document;
  const { log } = run(dom.window, compile(oddsRule()), { maxEvaluationsPerSecond: 1000 });
  for (let visit = 0; visit < 12; visit += 1) {
    dom.window.history.pushState({}, '', '/other.html');
    dom.window.dispatchEvent(new dom.window.PopStateEvent('popstate'));
    dom.window.history.pushState({}, '', '/odds-cell.html');
    dom.window.dispatchEvent(new dom.window.PopStateEvent('popstate'));
  }
  assert.equal(target(doc).getAttribute('role'), 'button');
  assert.equal(log.of('applied').length, 13);
  assert.equal(log.events.filter((event) => event.reason === 'budget').length, 0);
});

test('core: a rule sends a fixed number of events in one document, says so once, and keeps working', async () => {
  const dom = await page(`<div id="slot">${CELL}</div>`);
  const doc = dom.window.document;
  const { log, settle } = run(dom.window, compile(oddsRule()));
  const slot = target(doc, '#slot');
  // A price cell that is re-rendered as a new element, again and again.
  for (let render = 0; render < 300; render += 1) {
    const fresh = doc.createElement('div');
    fresh.setAttribute('data-testid', 'odds-home');
    fresh.textContent = '2.10';
    slot.replaceChildren(fresh);
    await settle();
  }
  const mine = log.events.filter((event) => event.ruleId === 'fixture-odds-cell');
  assert.equal(mine.length, 257, '256 events, then one that says the limit was reached');
  assert.deepEqual([mine[256].kind, mine[256].reason], ['skipped', 'budget']);
  assert.equal(mine.filter((event) => event.reason === 'budget').length, 1);
  assert.equal(target(doc).getAttribute('role'), 'button', 'the newest node is still repaired');
});

// M9. The core used to announce itself, with the page's path, wherever its
// content script was injected.
test('core: it does not start on an origin that is neither allowlisted nor the origin of a rule', async () => {
  for (const url of [
    'http://127.0.0.1:8888/notebooks/clients/acme-merger/notes.ipynb',
    'http://localhost:3000/admin/users/jane.doe@example.com/edit',
    'http://127.0.0.1:41732/odds-cell.html',
  ]) {
    const dom = await page(CELL, { url });
    const doc = dom.window.document;
    const before = doc.documentElement.outerHTML;
    const { core, log, clock, settle } = run(dom.window, compile(oddsRule()));
    core.evaluate();
    target(doc).setAttribute('title', 'x');
    dom.window.dispatchEvent(new dom.window.Event('popstate'));
    await settle();
    target(doc).removeAttribute('title');
    assert.deepEqual(log.events, [], url);
    assert.equal(core.stats().evaluations, 0, url);
    assert.equal(clock.pending, 0, url);
    assert.equal(doc.documentElement.outerHTML, before, url);
    core.stop();
  }
});

test('core: it starts on the origin of a rule even when no allowlist is passed, and on an allowlisted origin with no rule', async () => {
  const byRule = await page(CELL);
  const first = run(byRule.window, compile(oddsRule()), { allowlist: undefined });
  assert.deepEqual(first.log.kinds(), ['ready', 'applied']);

  const byList = await page(CELL, { url: 'https://sportsbook.example/account/SECRET-ACCOUNT/settings' });
  const second = run(byList.window, compile(oddsRule()));
  assert.deepEqual(second.log.events.map((event) => [event.kind, event.origin, event.path]), [
    ['ready', 'https://sportsbook.example', '/'],
  ]);
});

test('core: where the Navigation API exists, pushState is seen with no change to the document', async () => {
  const dom = await page(CELL);
  const win: any = dom.window;
  win.navigation = new win.EventTarget();
  const { log } = run(win, compile(oddsRule()));
  assert.equal(target(win.document).getAttribute('role'), 'button');
  win.history.pushState({}, '', '/account/deposit');
  win.navigation.dispatchEvent(new win.Event('currententrychange'));
  assert.equal(target(win.document).getAttribute('role'), null);
  assert.deepEqual(log.kinds(), ['ready', 'applied', 'reverted']);
  assert.deepEqual([log.events[2].reason, log.events[2].path], ['out-of-scope', '/odds-cell.html']);
});

// D-011 M2. A literal name outlived the text it described when the text
// shrank to a piece of itself, or went away.
test('core: a price that shrinks to a piece of itself or disappears takes the literal name back', async () => {
  const changes: [string, (cell: Element) => void][] = [
    ['2.10 to "2.1"', (cell) => ((cell.firstChild as Text).data = '2.1')],
    ['2.10 to "10"', (cell) => ((cell.firstChild as Text).data = '10')],
    ['2.10 to ""', (cell) => ((cell.firstChild as Text).data = '')],
    ['the price replaced by a lock icon', (cell) => (cell.innerHTML = '<svg class="lock" aria-hidden="true"></svg>')],
    ['the price replaced by a glyph', (cell) => (cell.textContent = '—')],
  ];
  for (const [label, change] of changes) {
    const dom = await page(`<main id="m">${CELL}</main>`);
    const doc = dom.window.document;
    const { log, settle } = run(dom.window, compile(oddsRule()));
    const cell = target(doc);
    change(cell);
    await settle();
    assert.equal(cell.getAttribute('aria-label'), null, label);
    assert.deepEqual(log.kinds(), ['ready', 'applied', 'reverted', 'drift'], label);
    assert.deepEqual([log.events[3].reason, log.events[3].attrs], ['schema', ['aria-label']], label);
    // The price comes back, and so does the name.
    cell.textContent = '2.10';
    await settle();
    assert.equal(cell.getAttribute('aria-label'), 'Home win, 2.10', label);
  }
});

test('core: a name must hold the visible text on its own word boundaries', async () => {
  const cases: [string, string, string, boolean][] = [
    ['a piece of the last word', '2.1', 'Home win, 2.10', false],
    ['the tail of a word', '10', 'Home win, 2.10', false],
    ['a word with its punctuation left out', 'Home win', 'Home win, 2.10', true],
    ['a whole word', '<b>2.10</b>', 'Home win, 2.10', true],
    ['a word split across two inline elements', '<b>Har</b><i>bor</i>', 'Harbor City, 2.10', true],
    ['a close glyph under a name', '×', 'Close offer', true],
    ['a disclosure arrow after the words', 'Markets ▾', 'Markets', true],
    ['an arrow glued to a word', 'Markets▾', 'Markets', false],
    ['an image alternative', '<img alt="Deposit" src="data:,">', 'Home win, 2.10', false],
    ['an image alternative in the name', '<img alt="Boosted" src="data:,"> 2.10', 'Boosted 2.10', true],
    ['a child with a label of its own', '<svg role="img" aria-label="Odds dropping"></svg>', 'Home win, 2.10', false],
    ['a hidden child', '2.10<span style="display: none">Suspended</span>', 'Home win, 2.10', true],
  ];
  for (const [label, inner, name, fits] of cases) {
    const dom = await page(`<div data-testid="odds-home">${inner}</div>`);
    const { log } = run(dom.window, compile(oddsRule({ patch: { role: 'button', 'aria-label': name, tabindex: '0' } })));
    assert.deepEqual(log.kinds(), ['ready', fits ? 'applied' : 'drift'], label);
  }
});

// D-011 M3. Five ordinary re-renders used to stop a truthful rule for the
// document, and after 256 events a real drift was acted on and not reported.
// D-013 N8: each loading state costs two events other than `applied`
// (`reverted` and `drift`), so the documented cap is reached at the 128th.
test('core: a control re-rendered as a new node through a loading state is repaired every time until 256 other events are spent', async () => {
  const bare = { patch: { role: 'button', tabindex: '0', keyboardActivation: true } };
  const dom = await page('<main id="m"><div data-testid="odds-home">2.10</div></main>');
  const doc = dom.window.document;
  const { log, settle } = run(dom.window, compile(oddsRule(bare)), { maxEvaluationsPerSecond: 1000 });
  let firstMissed = 0;
  for (let render = 1; render <= 130; render += 1) {
    target(doc, '#m').innerHTML = '<p>Loading</p>';
    await settle();
    target(doc, '#m').innerHTML = '<div data-testid="odds-home">2.10</div>';
    await settle();
    if (firstMissed === 0 && target(doc).getAttribute('role') !== 'button') firstMissed = render;
  }
  assert.equal(firstMissed, 128, 'repaired after each of the first 127 loading states, none of them a flap');
  assert.equal(log.of('applied').length, 128);
  const budget = log.events.filter((event) => event.reason === 'budget');
  assert.equal(budget.length, 1);
  assert.deepEqual([log.events.at(-1)?.kind, log.events.at(-1)?.reason], ['skipped', 'budget'], 'the documented stop');
});

test('core: the same node flapping is counted in a ten-second window', async () => {
  const dom = await page(`<div id="list">${CELL}</div>`);
  const doc = dom.window.document;
  const { log, clock, settle } = run(dom.window, compile(oddsRule()));
  const list = target(doc, '#list');
  const extra = doc.createElement('div');
  extra.setAttribute('data-testid', 'odds-home');
  // Twelve flaps, three seconds apart: never five within ten seconds.
  for (let round = 0; round < 12; round += 1) {
    list.append(extra);
    await settle();
    extra.remove();
    await settle();
    clock.advance(3000);
  }
  assert.equal(target(doc).getAttribute('role'), 'button');
  assert.equal(log.events.filter((event) => event.reason === 'budget').length, 0);
  assert.equal(log.of('applied').length, 13);
});

test('core: past the cap on applied events, a drift is still reported and acted on', async () => {
  const dom = await page(`<div id="slot">${CELL}</div>`);
  const doc = dom.window.document;
  const { log, settle } = run(dom.window, compile(oddsRule()), { maxEvaluationsPerSecond: 1000 });
  const slot = target(doc, '#slot');
  for (let render = 0; render < 260; render += 1) {
    slot.innerHTML = CELL;
    await settle();
  }
  assert.equal(log.of('applied').length, 256);
  const quiet = log.events.length;
  const second = doc.createElement('div');
  second.setAttribute('data-testid', 'odds-home');
  slot.append(second);
  await settle();
  assert.deepEqual(log.events.slice(quiet).map((event) => [event.kind, event.reason]), [
    ['reverted', 'count-mismatch'],
    ['drift', 'count-mismatch'],
  ]);
  assert.equal(target(doc).getAttribute('role'), null);
});

test('core: at the cap on other events the rule is stopped and taken back, with one final budget event', async () => {
  const dom = await page(`<div id="list">${CELL}</div>`);
  const doc = dom.window.document;
  const { log, clock, settle } = run(dom.window, compile(oddsRule()), { maxEvaluationsPerSecond: 1000 });
  const list = target(doc, '#list');
  // A second match that comes and goes, slowly enough never to be a flap.
  for (let round = 0; round < 200; round += 1) {
    const extra = doc.createElement('div');
    extra.setAttribute('data-testid', 'odds-home');
    list.append(extra);
    await settle();
    extra.remove();
    await settle();
    clock.advance(3000);
  }
  const mine = log.events.filter((event) => event.ruleId === 'fixture-odds-cell');
  const others = mine.filter((event) => event.kind !== 'applied');
  assert.equal(others.length, 257, '256 events, then one that says the rule stopped');
  const last = mine.at(-1) as (typeof mine)[number];
  assert.deepEqual([last.kind, last.reason], ['skipped', 'budget']);
  assert.equal(mine.filter((event) => event.reason === 'budget').length, 1);
  assert.equal(target(doc).getAttribute('role'), null, 'nothing is left applied');
  const after = log.events.length;
  list.append(doc.createElement('p'));
  await settle();
  assert.equal(log.events.length, after, 'and the rule is quiet');
});

// D-011 M5. A control the author made focusable needed `override`, and the
// override then wrote over a later author fix.
test('core: a tabindex the author set to the patch value is repaired around, and never touched', async () => {
  const dom = await page('<div id="wrap"><div data-testid="odds-home" tabindex="0">2.10</div></div>');
  const doc = dom.window.document;
  const before = doc.documentElement.outerHTML;
  const { log, settle } = run(dom.window, compile(oddsRule()));
  const cell = target(doc);
  assert.deepEqual(attributes(cell), { 'data-testid': 'odds-home', ...PATCHED });
  assert.deepEqual(log.kinds(), ['ready', 'applied']);
  assert.deepEqual(log.events[1].attrs, ['role', 'aria-label'], 'the author’s tabindex was not written');

  // A revert leaves the author's attribute where it was.
  const extra = doc.createElement('div');
  extra.setAttribute('data-testid', 'odds-home');
  target(doc, '#wrap').append(extra);
  await settle();
  extra.remove();
  assert.equal(doc.documentElement.outerHTML, before);
  await settle();
  assert.equal(cell.getAttribute('role'), 'button');

  // The author takes the control out of the tab order: that is the author's
  // to do, and the rule steps back rather than restore it.
  cell.setAttribute('tabindex', '-1');
  await settle();
  assert.deepEqual(attributes(cell), { 'data-testid': 'odds-home', tabindex: '-1' });
  assert.equal(log.events.at(-1)?.reason, 'author-semantics');
});

test('core: a reviewed override never applies to a native control the site ships later', async () => {
  const rule = oddsRule({ override: true, overrideReviewed: 'Reviewed: the cell carries the author tabindex.' });
  const dom = await page('<div id="slot"><div data-testid="odds-home" tabindex="0">2.10</div></div>');
  const doc = dom.window.document;
  const { log, settle } = run(dom.window, compile(rule));
  assert.deepEqual(log.kinds(), ['ready', 'applied']);
  target(doc, '#slot').innerHTML = '<button data-testid="odds-home" aria-label="Harbor City to win, 2.10">2.10</button>';
  await settle();
  assert.deepEqual(attributes(target(doc)), { 'data-testid': 'odds-home', 'aria-label': 'Harbor City to win, 2.10' });
  assert.deepEqual(log.kinds().slice(2), ['skipped']);
  assert.equal(log.events[2].reason, 'author-semantics');
});

test('core: the author’s own role and name equal to the patch keep the keyboard the author’s', async () => {
  // author-correct.html: role, name, and tabindex as the rule has them, plus
  // one attribute the author did not set.
  const dom = await page('<div data-testid="odds-home" role="button" tabindex="0" aria-label="Home win, 2.10">2.10</div><p id="match-title">M</p>');
  const before = dom.window.document.documentElement.outerHTML;
  const rule = oddsRule({ patch: { ...PATCHED, 'aria-describedby': 'match-title', keyboardActivation: true } });
  const { log } = run(dom.window, compile(rule));
  assert.deepEqual(log.kinds(), ['ready', 'skipped']);
  assert.equal(log.events[1].reason, 'author-semantics');
  assert.equal(dom.window.document.documentElement.outerHTML, before);
  // Without keyboard activation the equal attributes are no conflict.
  const named = await page('<div data-testid="odds-home" role="button" tabindex="0">2.10</div><p id="match-title">M</p>');
  const plain = run(named.window, compile(oddsRule({ patch: { role: 'button', 'aria-describedby': 'match-title' } })));
  assert.deepEqual(plain.log.kinds(), ['ready', 'applied']);
  assert.deepEqual(plain.log.events[1].attrs, ['aria-describedby']);
});

// D-011 N3. targetHasNativeRole was met by role="none", role="presentation",
// and a token that is no role; a list item needed no list.
test('core: targetHasNativeRole is not met by none, presentation, generic, or a token that is no role', async () => {
  for (const role of ['none', 'presentation', 'generic', 'price-cell']) {
    const dom = await page(`<div data-testid="odds-home" role="${role}"><svg aria-hidden="true"></svg></div>`);
    const rule = oddsRule({ patch: { 'aria-label': 'Remove Home win' }, targetHasNativeRole: true });
    const { log } = run(dom.window, compile(rule));
    assert.deepEqual([log.kinds(), log.events[1].reason], [['ready', 'skipped'], 'schema'], role);
  }
  // A fallback list is read as one: the first token that is a role counts.
  const dom = await page('<div data-testid="odds-home" role="price-cell button"><svg aria-hidden="true"></svg></div>');
  const { log } = run(dom.window, compile(oddsRule({ patch: { 'aria-label': 'Remove Home win' }, targetHasNativeRole: true })));
  assert.deepEqual(log.kinds(), ['ready', 'applied']);
});

test('core: a list item is given its role only inside a list', async () => {
  const rule = oddsRule({ selector: '.leg', patch: { role: 'listitem' } });
  const loose = await page('<div><div class="leg">Leg 1</div></div>');
  const refused = run(loose.window, compile(rule));
  assert.deepEqual([refused.log.kinds(), refused.log.events[1].reason], [['ready', 'skipped'], 'schema']);
  for (const markup of ['<ul><div class="leg">Leg 1</div></ul>', '<div role="list"><div class="leg">Leg 1</div></div>']) {
    const dom = await page(markup);
    const { log } = run(dom.window, compile(rule));
    assert.deepEqual(log.kinds(), ['ready', 'applied'], markup);
  }
});

test('core: a copy of a node whose tabindex was the author’s keeps that tabindex as the author’s', async () => {
  const dom = await page('<div id="wrap"><div data-testid="odds-home" tabindex="0">2.10</div></div>');
  const doc = dom.window.document;
  const { log, settle } = run(dom.window, compile(oddsRule()));
  assert.deepEqual(log.events[1].attrs, ['role', 'aria-label']);
  const wrap = target(doc, '#wrap');
  // eslint-disable-next-line no-self-assign
  wrap.innerHTML = wrap.innerHTML;
  await settle();
  const copy = target(doc);
  assert.deepEqual(log.kinds(), ['ready', 'applied', 'applied'], 'the copy is taken over');
  assert.deepEqual(log.events[2].attrs, ['role', 'aria-label'], 'only what the core wrote is the core’s on the copy');
  dom.window.history.pushState({}, '', '/elsewhere.html');
  dom.window.dispatchEvent(new dom.window.PopStateEvent('popstate'));
  assert.deepEqual(log.kinds().at(-1), 'reverted');
  assert.deepEqual(attributes(copy), { 'data-testid': 'odds-home', tabindex: '0' });
});

// D-013 N2. The slot a patched node left was kept for one evaluation only, so
// a copy put back after a loading state read as the author's and kept the
// patch with no key handling and no name check.
test('core: a copy put back after a loading state, or on coming back through history, is taken over', async () => {
  for (const label of ['after a loading state', 'after leaving the scope through history and coming back']) {
    const dom = await page(`<div id="wrap">${CELL}</div>`);
    const doc = dom.window.document;
    const { log, settle } = run(dom.window, compile(oddsRule()));
    const wrap = target(doc, '#wrap');
    const saved = wrap.innerHTML;
    if (label === 'after a loading state') {
      wrap.innerHTML = '<p>Loading</p>';
      await settle();
      assert.deepEqual(log.kinds(), ['ready', 'applied', 'reverted', 'drift'], label);
    } else {
      dom.window.history.pushState({}, '', '/other.html');
      wrap.innerHTML = '<p>Other view</p>';
      await settle();
      assert.deepEqual(log.kinds(), ['ready', 'applied', 'reverted'], label);
      dom.window.history.pushState({}, '', '/odds-cell.html');
    }
    wrap.innerHTML = saved;
    await settle();
    const copy = target(doc);
    assert.equal(log.kinds().at(-1), 'applied', label);
    // Taken over: its name is checked again, and taken back when it no
    // longer fits.
    (copy.firstChild as Text).data = '1.45';
    await settle();
    assert.deepEqual(attributes(copy), { 'data-testid': 'odds-home' }, label);
    assert.deepEqual(log.kinds().slice(-2), ['reverted', 'drift'], label);
  }
});

test('core: the slot a patched node left is dropped once the rule is applied again', async () => {
  const dom = await page(`<div id="wrap">${CELL}</div><div id="other"></div>`);
  const doc = dom.window.document;
  const { log, settle } = run(dom.window, compile(oddsRule()));
  const wrap = target(doc, '#wrap');
  const saved = wrap.innerHTML;
  wrap.innerHTML = '<p>Loading</p>';
  target(doc, '#other').innerHTML = CELL;
  await settle();
  assert.deepEqual(log.kinds(), ['ready', 'applied', 'applied'], 'applied to a new node elsewhere');
  target(doc, '#other').innerHTML = '';
  wrap.innerHTML = saved;
  await settle();
  assert.deepEqual(log.kinds().slice(3), ['skipped']);
  assert.equal(log.events[3].reason, 'author-semantics');
});

// D-013 N8. Conditions of a takeover that no test held.
test('core: a copy is not taken over while the node it would replace is still in the document', async () => {
  {
    // The patched node stops matching but stays; a copy of it comes in.
    const dom = await page(`<div id="wrap">${CELL}</div>`);
    const doc = dom.window.document;
    const { log, settle } = run(dom.window, compile(oddsRule()));
    const original = target(doc);
    const copy = original.cloneNode(true) as Element;
    original.removeAttribute('data-testid');
    target(doc, '#wrap').append(copy);
    await settle();
    assert.deepEqual(log.kinds(), ['ready', 'applied', 'skipped']);
    assert.equal(log.events[2].reason, 'author-semantics');
  }
  {
    // The patched node left, then came back elsewhere as a copy of it came in
    // where it had been.
    const dom = await page(`<div id="wrap">${CELL}</div><div id="other"></div>`);
    const doc = dom.window.document;
    const { log, settle } = run(dom.window, compile(oddsRule()));
    const original = target(doc);
    const copy = original.cloneNode(true) as Element;
    original.remove();
    await settle();
    assert.deepEqual(log.kinds(), ['ready', 'applied', 'reverted', 'drift']);
    original.removeAttribute('data-testid');
    target(doc, '#other').append(original);
    target(doc, '#wrap').append(copy);
    await settle();
    assert.deepEqual(log.kinds().slice(4), ['skipped']);
    assert.equal(log.events[4].reason, 'author-semantics');
  }
});

test('core: each slot a patched node left is used once', async () => {
  const dom = await page(`<div id="wrap">${CELL}</div><div id="other">${CELL}</div>`);
  const doc = dom.window.document;
  const { log, settle } = run(dom.window, compile(oddsRule({ expectedMatches: 2 })));
  assert.deepEqual(log.kinds(), ['ready', 'applied']);
  const original = target(doc, '#wrap > div');
  const first = original.cloneNode(true) as Element;
  const second = original.cloneNode(true) as Element;
  // Both patched nodes leave; two copies of one come in where it was.
  original.remove();
  target(doc, '#other').replaceChildren();
  target(doc, '#wrap').append(first, second);
  await settle();
  assert.deepEqual(log.kinds().slice(2), ['skipped']);
  assert.equal(log.events[2].reason, 'author-semantics');
});

test('core: a history navigation out of scope starts the flap count again', async () => {
  const dom = await page(`<div id="list">${CELL}</div>`);
  const doc = dom.window.document;
  const { log, settle } = run(dom.window, compile(oddsRule()), { maxEvaluationsPerSecond: 1000 });
  const list = target(doc, '#list');
  const extra = doc.createElement('div');
  extra.setAttribute('data-testid', 'odds-home');
  const flap = async (): Promise<void> => {
    list.append(extra);
    await settle();
    extra.remove();
    await settle();
  };
  for (let round = 0; round < 4; round += 1) await flap();
  dom.window.history.pushState({}, '', '/other.html');
  dom.window.dispatchEvent(new dom.window.PopStateEvent('popstate'));
  dom.window.history.pushState({}, '', '/odds-cell.html');
  dom.window.dispatchEvent(new dom.window.PopStateEvent('popstate'));
  // A fifth flap within ten seconds of the first four, but after the return.
  await flap();
  assert.equal(target(doc).getAttribute('role'), 'button');
  assert.equal(log.events.filter((event) => event.reason === 'budget').length, 0);
});

// D-013 N3. A sign in a node of its own was dropped from the visible text, so
// a sign that flipped at the same number was not seen.
test('core: a lone sign is part of the number after it, and a sign that flips is drift', async () => {
  const cases: [string, (cell: Element) => void, string, (cell: Element) => void][] = [
    [
      'a sign in its own element',
      (cell) => (cell.innerHTML = '<span id="s">+</span><span>110</span>'),
      'Home win, +110',
      (cell) => ((cell.querySelector('#s') as Element).textContent = '-'),
    ],
    [
      'a sign in its own text node',
      (cell) => cell.replaceChildren('+', '110'),
      'Home win, +110',
      (cell) => ((cell.firstChild as Text).data = '-'),
    ],
    [
      'a minus that becomes a plus',
      (cell) => (cell.innerHTML = '<span id="s">-</span> <span>1.5</span>'),
      'Harbor City -1.5',
      (cell) => ((cell.querySelector('#s') as Element).textContent = '+'),
    ],
  ];
  for (const [label, render, name, flip] of cases) {
    const dom = await page(CELL);
    const cell = target(dom.window.document);
    render(cell);
    const { log, settle } = run(dom.window, compile(oddsRule({ patch: { role: 'button', 'aria-label': name, tabindex: '0' } })));
    assert.deepEqual(log.kinds(), ['ready', 'applied'], label);
    flip(cell);
    await settle();
    assert.equal(cell.getAttribute('aria-label'), null, label);
    assert.deepEqual(log.kinds().slice(2), ['reverted', 'drift'], label);
  }
  // A plus before a word, not a number, is still a glyph.
  const dom = await page('<div data-testid="odds-home"><span>+</span> Add</div>');
  const { log } = run(dom.window, compile(oddsRule({ patch: { role: 'button', 'aria-label': 'Add to bet slip', tabindex: '0' } })));
  assert.deepEqual(log.kinds(), ['ready', 'applied']);
});

// D-013 N3. Only "had text" was remembered, so a control that lost its price
// but kept other text kept a name that still held the price.
test('core: a control that loses part of the text its name was accepted against is drift', async () => {
  const team = '<span>Harbor City</span> <span id="p">2.10</span>';
  const cases: [string, string, string, (price: Element) => void][] = [
    ['the price removed', team, 'Harbor City 2.10 to win', (price) => price.remove()],
    ['the price turned into a lock icon', team, 'Harbor City 2.10 to win', (price) => (price.innerHTML = '<svg aria-hidden="true"></svg>')],
    ['the price of a line removed', '<span>Over 8.5</span> <span id="p">1.91</span>', 'Over 8.5 1.91', (price) => price.remove()],
  ];
  for (const [label, inner, name, change] of cases) {
    const dom = await page(`<div data-testid="odds-home">${inner}</div>`);
    const doc = dom.window.document;
    const { log, settle } = run(dom.window, compile(oddsRule({ patch: { role: 'button', 'aria-label': name, tabindex: '0' } })));
    assert.deepEqual(log.kinds(), ['ready', 'applied'], label);
    change(target(doc, '#p'));
    await settle();
    assert.equal(target(doc).getAttribute('aria-label'), null, label);
    assert.deepEqual(log.kinds().slice(2), ['reverted', 'drift'], label);
  }
  // Text that grows within the name stays accepted, and is then what the name
  // is held to.
  const dom = await page('<div data-testid="odds-home"><span>Harbor City</span> <span id="p"></span></div>');
  const doc = dom.window.document;
  const { log, settle } = run(dom.window, compile(oddsRule({ patch: { role: 'button', 'aria-label': 'Harbor City 2.10 to win', tabindex: '0' } })));
  target(doc, '#p').textContent = '2.10';
  await settle();
  assert.equal(target(doc).getAttribute('aria-label'), 'Harbor City 2.10 to win');
  assert.deepEqual(log.kinds(), ['ready', 'applied']);
  target(doc, '#p').textContent = '';
  await settle();
  assert.deepEqual(log.kinds().slice(2), ['reverted', 'drift']);
});

// D-013 N6. When the author removed a kept attribute, the rule stepped back
// and left the control bare until some unrelated change.
test('core: when the author removes a kept attribute, the bare control is repaired in the same pass', async () => {
  const dom = await page('<div id="wrap"><div data-testid="odds-home" tabindex="0">2.10</div></div>');
  const doc = dom.window.document;
  const { log, settle } = run(dom.window, compile(oddsRule()));
  const cell = target(doc);
  assert.deepEqual(log.events[1].attrs, ['role', 'aria-label']);
  cell.removeAttribute('tabindex');
  await settle();
  assert.deepEqual(attributes(cell), { 'data-testid': 'odds-home', ...PATCHED });
  assert.deepEqual(log.kinds(), ['ready', 'applied', 'reverted', 'skipped', 'applied']);
  assert.deepEqual(log.events[4].attrs, ['role', 'aria-label', 'tabindex']);
  // The tabindex is now the core's, and a revert takes it back.
  dom.window.history.pushState({}, '', '/elsewhere.html');
  dom.window.dispatchEvent(new dom.window.PopStateEvent('popstate'));
  assert.deepEqual(attributes(cell), { 'data-testid': 'odds-home' });

  // A kept value the author changes is still the author's: one step back,
  // and nothing more reported.
  const roving = await page('<div data-testid="odds-home" tabindex="0">2.10</div>');
  const second = run(roving.window, compile(oddsRule()));
  target(roving.window.document).setAttribute('tabindex', '-1');
  await second.settle();
  assert.deepEqual(second.log.kinds(), ['ready', 'applied', 'reverted', 'skipped']);
  assert.deepEqual(attributes(target(roving.window.document)), { 'data-testid': 'odds-home', tabindex: '-1' });
});
