import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  alignment, headerWords, nameGridControls, planGrid, unnameGridControls, visibleText, watchGrid,
} from '../lib/grid-context.js';

// jsdom is a pinned dev dependency of core/; these tests borrow it.
const here = dirname(fileURLToPath(import.meta.url));
const { JSDOM } = createRequire(join(here, '../../core/package.json'))('jsdom');

// Invented teams and invented class names. The shape is the one measured on a
// live sportsbook: one flat container, column labels, then for each event two
// row links followed by rows-times-columns price controls, with other links
// of the same class in between.
const CONFIG = {
  container: '.board',
  rowHeader: { selector: 'a.side', test: (element) => element.querySelector('.crest') !== null },
  columnHeader: { selector: '.col' },
  control: { selector: '.price' },
};

const cell = (points, odds) => `<button type="button" class="price" aria-pressed="false">`
  + (points ? `<span class="pts">${points}</span>` : '') + `<span class="odds">${odds}</span></button>`;

function board({ secondEventCells = 6, headersAfterTeams = false } = {}) {
  const head = '<span class="col">Line</span><span class="col">Total</span><span class="col">Win</span>';
  const second = [
    cell('+1.5', '1.83'), cell('O 5.5', '1.95'), cell('', '2.60'),
    cell('-1.5', '2.05'), cell('U 5.5', '1.87'), cell('', '1.52'),
  ].slice(0, secondEventCells).join('');
  return `<!doctype html><html lang="en"><body><main><div class="board">
    <div class="head"><span class="when">Today</span>${head}</div>
    <a class="side" href="#a"><span class="crest"></span><span>Marrow Bay Otters</span><span>0</span></a>
    <span>at</span>
    <a class="side" href="#b"><span class="crest"></span><span>3</span><span>Tindle Vale Herons</span></a>
    ${cell('+3.5', '1.91')}${cell('O 42.5', '1.90')}${cell('', '2.40')}
    ${cell('-3.5', '1.91')}${cell('U 42.5', '1.92')}${cell('', '1.61')}
    <a class="side" href="#event">Open event page</a>
    <a class="side" href="#more">More markets</a>
    <a class="side" href="#c"><span class="crest"></span><span>Fenwick Stoats</span></a>
    <span>at</span>
    <a class="side" href="#d"><span class="crest"></span><span>Harrow Kestrels</span></a>
    ${headersAfterTeams ? head : ''}
    ${second}
  </div></main></body></html>`;
}

const dom = (html) => new JSDOM(html, { pretendToBeVisual: true });
const labels = (document) => [...document.querySelectorAll('.price')].map((element) => element.getAttribute('aria-label'));

describe('reading text', () => {
  test('visible text joins text nodes with single spaces', () => {
    const { document } = dom(board()).window;
    assert.equal(visibleText(document.querySelector('.price')), '+3.5 1.91');
  });

  test('a row header keeps its words and drops a bare score or ranking', () => {
    const { document } = dom(board()).window;
    const sides = [...document.querySelectorAll('a.side')];
    assert.equal(headerWords(sides[0]), 'Marrow Bay Otters');
    assert.equal(headerWords(sides[1]), 'Tindle Vale Herons');
  });
});

describe('planning', () => {
  test('finds one group per event and ignores same-class links that are not row headers', () => {
    const { document } = dom(board()).window;
    const groups = planGrid(document.querySelector('.board'), CONFIG);
    assert.equal(groups.length, 2);
    assert.deepEqual(groups[0].rows.map((row) => row.words), ['Marrow Bay Otters', 'Tindle Vale Herons']);
    assert.deepEqual(groups[0].columns.map((column) => column.words), ['Line', 'Total', 'Win']);
    assert.equal(groups[0].controls.length, 6);
    assert.deepEqual(groups[1].rows.map((row) => row.words), ['Fenwick Stoats', 'Harrow Kestrels']);
    assert.ok(groups.every((group) => group.ok));
  });

  test('a fresh run of column headers replaces the earlier run', () => {
    const { document } = dom(board({ headersAfterTeams: true })).window;
    const groups = planGrid(document.querySelector('.board'), CONFIG);
    assert.deepEqual(groups[1].columns.map((column) => column.words), ['Line', 'Total', 'Win']);
    assert.ok(groups[1].ok);
  });

  test('a group whose control count is not rows times columns is not ok', () => {
    const { document } = dom(board({ secondEventCells: 5 })).window;
    const groups = planGrid(document.querySelector('.board'), CONFIG);
    assert.equal(groups[0].ok, true);
    assert.equal(groups[1].ok, false);
  });
});

describe('naming', () => {
  test('each control gets row, column, and its own visible text, in that order', () => {
    const { document } = dom(board()).window;
    const result = nameGridControls(document, CONFIG, new Map());
    assert.equal(result.named, 12);
    assert.deepEqual(labels(document).slice(0, 6), [
      'Marrow Bay Otters, Line, +3.5 1.91',
      'Marrow Bay Otters, Total, O 42.5 1.90',
      'Marrow Bay Otters, Win, 2.40',
      'Tindle Vale Herons, Line, -3.5 1.91',
      'Tindle Vale Herons, Total, U 42.5 1.92',
      'Tindle Vale Herons, Win, 1.61',
    ]);
  });

  test('every name contains the control\'s visible text exactly (label in name)', () => {
    const { document } = dom(board()).window;
    nameGridControls(document, CONFIG, new Map());
    for (const control of document.querySelectorAll('.price')) {
      assert.ok(control.getAttribute('aria-label').endsWith(visibleText(control)));
    }
  });

  test('a malformed group is left completely alone while a good one is named', () => {
    const { document } = dom(board({ secondEventCells: 5 })).window;
    const result = nameGridControls(document, CONFIG, new Map());
    assert.equal(result.named, 6);
    assert.equal(result.skippedGroups, 1);
    assert.deepEqual(labels(document).slice(6), [null, null, null, null, null]);
  });

  test('a second pass writes nothing and reports nothing new', () => {
    const { document } = dom(board()).window;
    const written = new Map();
    nameGridControls(document, CONFIG, written);
    const again = nameGridControls(document, CONFIG, written);
    assert.equal(again.named, 0);
    assert.equal(again.unchanged, 12);
  });

  test('an author-supplied name is never overwritten', () => {
    const { document } = dom(board()).window;
    const first = document.querySelector('.price');
    first.setAttribute('aria-label', 'Author says this');
    const second = document.querySelectorAll('.price')[1];
    second.setAttribute('aria-labelledby', 'elsewhere');
    const result = nameGridControls(document, CONFIG, new Map());
    assert.equal(first.getAttribute('aria-label'), 'Author says this');
    assert.equal(second.hasAttribute('aria-label'), false);
    assert.equal(result.foreignLabels, 2);
    assert.equal(result.named, 10);
  });

  test('a name the page changed after it was written is left to the page', () => {
    const { document } = dom(board()).window;
    const written = new Map();
    nameGridControls(document, CONFIG, written);
    const first = document.querySelector('.price');
    first.setAttribute('aria-label', 'The page took over');
    nameGridControls(document, CONFIG, written);
    assert.equal(first.getAttribute('aria-label'), 'The page took over');
  });

  test('a changed price is renamed on the next pass', () => {
    const { document } = dom(board()).window;
    const written = new Map();
    nameGridControls(document, CONFIG, written);
    document.querySelector('.price .odds').textContent = '2.05';
    const result = nameGridControls(document, CONFIG, written);
    assert.equal(result.named, 1);
    assert.equal(labels(document)[0], 'Marrow Bay Otters, Line, +3.5 2.05');
  });

  test('only aria-label is ever added', () => {
    const { document } = dom(board()).window;
    const before = document.documentElement.outerHTML;
    nameGridControls(document, CONFIG, new Map());
    const stripped = document.documentElement.outerHTML.replace(/ aria-label="[^"]*"/g, '');
    assert.equal(stripped, before);
  });

  test('unnaming removes exactly what was written and restores the document', () => {
    const { document } = dom(board()).window;
    const before = document.documentElement.outerHTML;
    const written = new Map();
    nameGridControls(document, CONFIG, written);
    document.querySelector('.price').setAttribute('aria-label', 'The page took over');
    assert.equal(unnameGridControls(document, CONFIG, written), 11);
    document.querySelector('.price').removeAttribute('aria-label');
    assert.equal(document.documentElement.outerHTML, before);
  });
});

describe('watching', () => {
  const settle = (window, ms = 400) => new Promise((done) => window.setTimeout(done, ms));

  test('names on start, renames after a price change, and reverts on abort', async () => {
    const { window } = dom(board());
    const { document } = window;
    const events = [];
    const controller = new window.AbortController();
    watchGrid({ document, window, report: (event) => events.push(event), signal: controller.signal }, CONFIG);
    assert.equal(labels(document)[0], 'Marrow Bay Otters, Line, +3.5 1.91');
    assert.deepEqual(events[0], { kind: 'applied', matchCount: 12, attrs: ['aria-label'] });

    document.querySelector('.price .odds').textContent = '2.10';
    await settle(window);
    assert.equal(labels(document)[0], 'Marrow Bay Otters, Line, +3.5 2.10');

    controller.abort();
    assert.deepEqual(labels(document), new Array(12).fill(null));
    assert.equal(events.at(-1).kind, 'reverted');
    window.close();
  });

  test('its own writes do not wake it, and a burst of changes stays bounded', async () => {
    const { window } = dom(board());
    const { document } = window;
    const events = [];
    const controller = new window.AbortController();
    watchGrid({ document, window, report: (event) => events.push(event), signal: controller.signal }, CONFIG);
    await settle(window, 500);
    assert.equal(events.length, 1, 'no pass ran in response to its own aria-label writes');

    const odds = document.querySelector('.price .odds');
    for (let i = 0; i < 200; i += 1) odds.textContent = `2.${10 + (i % 80)}`;
    await settle(window, 600);
    assert.ok(events.length <= 4, `200 changes produced ${events.length} reports`);
    controller.abort();
    window.close();
  });

  test('a malformed group is reported once as skipped, with a count and no text', async () => {
    const { window } = dom(board({ secondEventCells: 5 }));
    const { document } = window;
    const events = [];
    const controller = new window.AbortController();
    watchGrid({ document, window, report: (event) => events.push(event), signal: controller.signal }, CONFIG);
    await settle(window, 300);
    const skipped = events.filter((event) => event.kind === 'skipped');
    assert.deepEqual(skipped, [{ kind: 'skipped', matchCount: 1, reason: 'count-mismatch' }]);
    for (const event of events) {
      assert.deepEqual(Object.keys(event).sort().filter((key) => !['kind', 'matchCount', 'attrs', 'reason'].includes(key)), []);
    }
    controller.abort();
    window.close();
  });
});

// The cases below are the inputs an adversarial review (D-011) used to show
// the helper leaving an untrue name on a price control.

describe('taking a name back', () => {
  const names = (document) => labels(document);

  test('a named group that loses a control loses every name it was given', () => {
    const { document } = dom(board()).window;
    const written = new Map();
    nameGridControls(document, CONFIG, written);
    assert.equal(names(document).filter(Boolean).length, 12);
    // A market locks: one control of the first event is replaced by a
    // placeholder, and afterwards a remaining price changes in place.
    const prices = [...document.querySelectorAll('.price')];
    const placeholder = document.createElement('span');
    placeholder.className = 'locked';
    prices[1].replaceWith(placeholder);
    prices[0].querySelector('.odds').textContent = '9.99';
    const result = nameGridControls(document, CONFIG, written);
    assert.equal(result.removed, 6, 'all six names of that group are taken back, the detached control included');
    assert.equal(result.skippedGroups, 1);
    for (const control of [prices[0], prices[2], prices[3], prices[4], prices[5]]) {
      assert.equal(control.getAttribute('aria-label'), null, 'no stale name stays on a control of the malformed group');
    }
    assert.equal(visibleText(prices[0]), '+3.5 9.99');
    // The other event is untouched and still named.
    assert.match(prices[6].getAttribute('aria-label'), /^Fenwick Stoats, Line, /);
  });

  test('a control whose class changes loses its name, and stopping clears every name ever written', () => {
    const { document } = dom(board()).window;
    const written = new Map();
    nameGridControls(document, CONFIG, written);
    const prices = [...document.querySelectorAll('.price')];
    prices[5].className = 'price--locked';
    prices[5].textContent = '';
    nameGridControls(document, CONFIG, written);
    assert.equal(prices[5].getAttribute('aria-label'), null, 'a control that no longer matches has no name from the helper');
    assert.equal(prices[0].getAttribute('aria-label'), null, 'and its group, now five controls, has none either');
    // A control is renamed out from under the helper between passes, then the scope ends.
    prices[6].className = 'price--locked';
    assert.ok(prices[6].getAttribute('aria-label'));
    unnameGridControls(document, CONFIG, written);
    assert.deepEqual([...document.querySelectorAll('[aria-label]')], [], 'nothing the helper wrote is left anywhere');
  });

  test('a name the page changed is left to the page when its group stops fitting', () => {
    const { document } = dom(board()).window;
    const written = new Map();
    nameGridControls(document, CONFIG, written);
    const prices = [...document.querySelectorAll('.price')];
    prices[2].setAttribute('aria-label', 'Set by the page');
    prices[1].remove();
    nameGridControls(document, CONFIG, written);
    assert.equal(prices[2].getAttribute('aria-label'), 'Set by the page');
  });
});

describe('text that is not on screen', () => {
  test('hidden text is in no name and no header', () => {
    const html = `<!doctype html><html lang="en"><body><div class="board">
      <span class="col">Spread</span><span class="col">Total</span>
      <a class="side" href="#a"><span class="crest"></span><span>Harbor City</span><span style="display:none">HAR</span></a>
      <button class="price"><span>-125</span><span hidden>-110</span></button>
      <button class="price"><span>O 8.5</span><span style="display:none">Suspended</span></button>
    </div></body></html>`;
    const { document } = dom(html).window;
    nameGridControls(document, CONFIG, new Map());
    assert.deepEqual(labels(document), ['Harbor City, Spread, -125', 'Harbor City, Total, O 8.5']);
  });

  test('aria-hidden text is left out, and an image speaks through its alt text', () => {
    const html = `<!doctype html><html lang="en"><body><div class="board">
      <span class="col">Win</span>
      <a class="side" href="#a"><span class="crest"></span><span>Harbor City</span></a>
      <button class="price"><img alt="Boosted" src="data:,"><span>2.40</span><span aria-hidden="true">▲</span></button>
    </div></body></html>`;
    const { document } = dom(html).window;
    nameGridControls(document, CONFIG, new Map());
    assert.deepEqual(labels(document), ['Harbor City, Win, Boosted 2.40']);
  });
});

describe('which header a control belongs to', () => {
  test('headers of an event with no controls are not given to the next event', () => {
    // Event A: two sides, fully suspended. Event B: two competitors whose
    // links the row-header test does not accept, then B's controls.
    const html = `<!doctype html><html lang="en"><body><div class="board">
      <span class="col">Spread</span><span class="col">Moneyline</span>
      <a class="side" href="#a"><span class="crest"></span><span>Harbor City</span></a>
      <a class="side" href="#b"><span class="crest"></span><span>Ridge Town</span></a>
      <a class="side" href="#c"><span>Ana Petrov</span></a>
      <a class="side" href="#d"><span>Li Wen</span></a>
      ${cell('+1.5', '-110')}${cell('', '+120')}${cell('-1.5', '-110')}${cell('', '-140')}
    </div></body></html>`;
    const { document } = dom(html).window;
    const result = nameGridControls(document, CONFIG, new Map());
    assert.equal(result.named, 0);
    assert.equal(result.skippedGroups, 1);
    assert.deepEqual(labels(document), [null, null, null, null]);
  });

  // jsdom has no layout, so the page's geometry is supplied here.
  function place(document, positions) {
    for (const [selector, rects] of Object.entries(positions)) {
      [...document.querySelectorAll(selector)].forEach((element, index) => {
        const [left, top, width, height] = rects[index];
        element.getBoundingClientRect = () => ({ left, top, width, height, right: left + width, bottom: top + height });
      });
    }
  }
  const twoByTwo = `<!doctype html><html lang="en"><body><div class="board">
    <span class="col">Spread</span><span class="col">Total</span>
    <a class="side" href="#a"><span class="crest"></span><span>Harbor City</span></a>
    <a class="side" href="#b"><span class="crest"></span><span>Ridge Town</span></a>
    ${cell('', '1.10')}${cell('', '1.20')}${cell('', '1.30')}${cell('', '1.40')}
  </div></body></html>`;
  const HEADERS = {
    '.col': [[300, 0, 90, 14], [400, 0, 90, 14]],
    'a.side': [[0, 20, 250, 32], [0, 70, 250, 32]],
  };

  test('controls on their header\'s line and under their column are named', () => {
    const { document } = dom(twoByTwo).window;
    place(document, { ...HEADERS, '.price': [[300, 14, 90, 44], [400, 14, 90, 44], [300, 64, 90, 44], [400, 64, 90, 44]] });
    const [group] = planGrid(document.querySelector('.board'), CONFIG);
    assert.equal(alignment(group), 'aligned');
    nameGridControls(document, CONFIG, new Map());
    assert.deepEqual(labels(document), [
      'Harbor City, Spread, 1.10', 'Harbor City, Total, 1.20', 'Ridge Town, Spread, 1.30', 'Ridge Town, Total, 1.40',
    ]);
  });

  test('controls laid out market by market in the page\'s order are not named', () => {
    // The same four controls, in document order column by column: on screen
    // the second control sits in the second row, under the first column.
    const { document } = dom(twoByTwo).window;
    place(document, { ...HEADERS, '.price': [[300, 14, 90, 44], [300, 64, 90, 44], [400, 14, 90, 44], [400, 64, 90, 44]] });
    const [group] = planGrid(document.querySelector('.board'), CONFIG);
    assert.equal(group.ok, false);
    assert.equal(group.reason, 'misaligned');
    const result = nameGridControls(document, CONFIG, new Map());
    assert.equal(result.named, 0);
    assert.deepEqual(labels(document), [null, null, null, null]);
  });

  test('a group that moves off its headers after it was named loses its names', () => {
    const { document } = dom(twoByTwo).window;
    place(document, { ...HEADERS, '.price': [[300, 14, 90, 44], [400, 14, 90, 44], [300, 64, 90, 44], [400, 64, 90, 44]] });
    const written = new Map();
    nameGridControls(document, CONFIG, written);
    place(document, { '.price': [[300, 214, 90, 44], [400, 214, 90, 44], [300, 264, 90, 44], [400, 264, 90, 44]] });
    const result = nameGridControls(document, CONFIG, written);
    assert.equal(result.removed, 4);
    assert.deepEqual(labels(document), [null, null, null, null]);
  });

  test('a site script may require a layout to measure, and a page with none is then left alone', () => {
    const { document } = dom(twoByTwo).window;
    const strict = { ...CONFIG, layout: 'required' };
    assert.equal(nameGridControls(document, strict, new Map()).named, 0);
    assert.equal(planGrid(document.querySelector('.board'), strict)[0].reason, 'misaligned');
    // Without that requirement the order and the count decide.
    assert.equal(nameGridControls(document, CONFIG, new Map()).named, 4);
  });
});

describe('watching a group that stops fitting', () => {
  const settle = (window, ms = 400) => new Promise((done) => window.setTimeout(done, ms));

  test('the names are taken back, reported, and nothing is left after abort', async () => {
    const { window } = dom(board());
    const { document } = window;
    const events = [];
    const controller = new window.AbortController();
    watchGrid({ document, window, report: (event) => events.push(event), signal: controller.signal }, CONFIG);
    const prices = [...document.querySelectorAll('.price')];
    prices[1].remove();
    prices[0].querySelector('.odds').textContent = '9.99';
    await settle(window);
    assert.equal(prices[0].getAttribute('aria-label'), null);
    assert.deepEqual(events.map((event) => `${event.kind}:${event.matchCount}`), ['applied:12', 'reverted:6', 'skipped:1']);
    // A class change alone wakes it too.
    prices[11].className = 'price--locked';
    await settle(window);
    assert.equal(prices[6].getAttribute('aria-label'), null, 'the second group no longer fits either');
    controller.abort();
    assert.deepEqual([...document.querySelectorAll('[aria-label]')], []);
    window.close();
  });
});
