import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  alignment, guardAgainstReturn, headerWords, nameGridControls, planGrid, unnameGridControls, visibleText, watchGrid,
} from '../lib/grid-context.js';

// jsdom is a pinned dev dependency of core/; these tests borrow it.
const here = dirname(fileURLToPath(import.meta.url));
const { JSDOM } = createRequire(join(here, '../../core/package.json'))('jsdom');

// Invented teams and invented class names. The shape is the one measured on a
// live sportsbook: one flat container, column labels, then for each event two
// row links followed by rows-times-columns price controls, with other links
// of the same class in between.
// One run of column labels stands above every event of this board, which the
// configuration has to declare. OWN is the same without that declaration:
// every event needs headings of its own, as on the live page.
const CONFIG = {
  container: '.board',
  rowHeader: { selector: 'a.side', test: (element) => element.querySelector('.crest') !== null },
  columnHeader: { selector: '.col', shared: true },
  control: { selector: '.price' },
};
const OWN = { ...CONFIG, columnHeader: { selector: '.col' } };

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
    assert.equal(result.renamed, 1);
    assert.equal(result.named, 0, 'a name that follows a price is not a newly named control');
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
    // Every pass after the first is started by a timer, so counting the
    // timers the helper sets counts the passes it was woken for.
    let timers = 0;
    const counted = {
      setTimeout: (...args) => { timers += 1; return window.setTimeout(...args); },
      clearTimeout: (id) => window.clearTimeout(id),
      performance: window.performance,
      MutationObserver: window.MutationObserver,
    };
    watchGrid({ document, window: counted, report: (event) => events.push(event), signal: controller.signal }, CONFIG);
    assert.equal(labels(document).filter(Boolean).length, 12);
    await settle(window, 500);
    assert.equal(timers, 0, 'its own twelve aria-label writes woke nothing');
    assert.equal(events.length, 1);

    const odds = document.querySelector('.price .odds');
    for (let i = 0; i < 200; i += 1) odds.textContent = `2.${10 + (i % 80)}`;
    await settle(window, 700);
    assert.ok(timers >= 1 && timers <= 4, `200 changes in one turn started ${timers} passes`);
    assert.equal(labels(document)[0], 'Marrow Bay Otters, Line, +3.5 2.49', 'and the name ends on the last price');
    assert.equal(events.length, 1, 'a name following a price is not reported as newly applied');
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
    assert.equal(result.removed, 5, 'the five names still on the page are taken back');
    assert.equal(prices[1].getAttribute('aria-label'), null, 'and the control that left the page is cleaned too, uncounted');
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
    assert.equal(result.misplacedGroups, 1, 'a group with no row header is left alone');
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
    assert.deepEqual(events.map((event) => `${event.kind}:${event.matchCount}`), ['applied:12', 'reverted:5', 'skipped:1']);
    // A class change alone wakes it too.
    prices[11].className = 'price--locked';
    await settle(window);
    assert.equal(prices[6].getAttribute('aria-label'), null, 'the second group no longer fits either');
    controller.abort();
    assert.deepEqual([...document.querySelectorAll('[aria-label]')], []);
    window.close();
  });
});


// The inputs of the third review (D-013): two more ways a name the helper
// wrote could be forgotten and left on a control.

describe('a name the helper wrote is never forgotten', () => {
  test('a control the page names another way loses the helper\'s label, and gets a fresh one when the page lets go', () => {
    const { document } = dom(board()).window;
    const written = new Map();
    nameGridControls(document, CONFIG, written);
    const first = document.querySelector('.price');
    first.setAttribute('aria-labelledby', 'sel-1');
    let result = nameGridControls(document, CONFIG, written);
    assert.equal(result.removed, 1);
    assert.equal(first.getAttribute('aria-label'), null, 'no label of the helper\'s stays behind the page\'s own naming');
    first.removeAttribute('aria-labelledby');
    first.querySelector('.odds').textContent = '9.99';
    result = nameGridControls(document, CONFIG, written);
    assert.equal(first.getAttribute('aria-label'), 'Marrow Bay Otters, Line, +3.5 9.99');
    unnameGridControls(document, CONFIG, written);
    assert.deepEqual([...document.querySelectorAll('[aria-label]')], []);
  });

  test('copies made when the page re-parses its markup are the helper\'s own: renamed with the price and cleared at the end', () => {
    const { document } = dom(board()).window;
    const written = new Map();
    nameGridControls(document, CONFIG, written);
    const main = document.querySelector('main');
    main.innerHTML = main.innerHTML;
    const copies = [...document.querySelectorAll('.price')];
    assert.equal(copies[0].getAttribute('aria-label'), 'Marrow Bay Otters, Line, +3.5 1.91', 'the copy carries the old label');
    copies[0].querySelector('.odds').textContent = '9.99';
    const result = nameGridControls(document, CONFIG, written);
    assert.equal(copies[0].getAttribute('aria-label'), 'Marrow Bay Otters, Line, +3.5 9.99', 'and it is renamed, not left stale');
    assert.equal(result.named, 0);
    assert.equal(result.renamed, 1);
    assert.equal(result.foreignLabels, 0);
    assert.equal(unnameGridControls(document, CONFIG, written), 12);
    assert.deepEqual([...document.querySelectorAll('[aria-label]')], [], 'nothing is left after the scope ends');
  });

  test('a copy in a group that no longer fits, or that no longer matches, is cleared too', () => {
    const { document } = dom(board()).window;
    const written = new Map();
    nameGridControls(document, CONFIG, written);
    const main = document.querySelector('main');
    main.innerHTML = main.innerHTML;
    const copies = [...document.querySelectorAll('.price')];
    copies[1].remove();
    copies[6].className = 'price--locked';
    const result = nameGridControls(document, CONFIG, written);
    assert.equal(result.removed, 11, 'five left in the first group, and all six of the second');
    assert.deepEqual([...document.querySelectorAll('.board [aria-label]')], []);
  });

  test('a name the page wrote itself is still never touched', () => {
    const { document } = dom(board()).window;
    const written = new Map();
    const first = document.querySelector('.price');
    first.setAttribute('aria-label', 'Named by the page');
    nameGridControls(document, CONFIG, written);
    unnameGridControls(document, CONFIG, written);
    assert.equal(first.getAttribute('aria-label'), 'Named by the page');
  });
});

describe('when the page is not the one the script was written for', () => {
  test('nothing is named, and names already written are taken back', () => {
    const { document } = dom(board()).window;
    const marker = document.createElement('a');
    marker.id = 'log-in';
    document.body.append(marker);
    const config = { ...CONFIG, active: (root) => root.getElementById('log-in') !== null };
    const written = new Map();
    assert.equal(nameGridControls(document, config, written).named, 12);
    marker.remove();
    const result = nameGridControls(document, config, written);
    assert.equal(result.removed, 12);
    assert.deepEqual(labels(document).filter(Boolean), []);
    assert.equal(nameGridControls(document, config, new Map()).named, 0);
  });
});

describe('placement, more closely', () => {
  function place(document, positions) {
    for (const [selector, rects] of Object.entries(positions)) {
      [...document.querySelectorAll(selector)].forEach((element, index) => {
        const [left, top, width, height] = rects[index] ?? [0, 0, 0, 0];
        element.getBoundingClientRect = () => ({ left, top, width, height, right: left + width, bottom: top + height });
      });
    }
  }
  const grid = `<!doctype html><html lang="en"><body><div class="board">
    <span class="col">Spread</span><span class="col">Total</span>
    <a class="side" href="#a"><span class="crest"></span><span>Harbor City</span></a>
    <a class="side" href="#b"><span class="crest"></span><span>Ridge Town</span></a>
    ${cell('', '1.10')}${cell('', '1.20')}${cell('', '1.30')}${cell('', '1.40')}
  </div></body></html>`;
  const reasonFor = (document, prices, headers = {}) => {
    place(document, { '.col': [[300, 0, 90, 14], [400, 0, 90, 14]], 'a.side': [[0, 20, 250, 14], [0, 36, 250, 14]], ...headers, '.price': prices });
    return planGrid(document.querySelector('.board'), CONFIG)[0];
  };

  test('rows packed sixteen points apart: controls on the wrong row\'s line are refused', () => {
    // In the page's order the first two controls sit on the second row.
    const swapped = reasonFor(dom(grid).window.document, [[300, 36, 90, 14], [400, 36, 90, 14], [300, 20, 90, 14], [400, 20, 90, 14]]);
    assert.equal(swapped.ok, false);
    assert.equal(swapped.reason, 'misaligned');
    const right = reasonFor(dom(grid).window.document, [[300, 20, 90, 14], [400, 20, 90, 14], [300, 36, 90, 14], [400, 36, 90, 14]]);
    assert.equal(right.ok, true);
  });

  test('controls under the other column are refused', () => {
    const swapped = reasonFor(dom(grid).window.document, [[400, 20, 90, 14], [300, 20, 90, 14], [400, 36, 90, 14], [300, 36, 90, 14]]);
    assert.equal(swapped.reason, 'misaligned');
    // Columns closer together than a control is wide: nearest decides.
    const tight = reasonFor(dom(grid).window.document,
      [[340, 20, 90, 14], [300, 20, 90, 14], [340, 36, 90, 14], [300, 36, 90, 14]],
      { '.col': [[300, 0, 90, 14], [340, 0, 90, 14]] });
    assert.equal(tight.reason, 'misaligned');
  });

  test('a layout only partly measurable is refused', () => {
    const { document } = dom(grid).window;
    const group = reasonFor(document, [[300, 20, 90, 14], [400, 20, 90, 14], [300, 36, 90, 14]]);
    assert.equal(group.reason, 'misaligned', 'one control has no size');
    assert.equal(alignment(group), 'misaligned');
  });

  test('a hidden control is not a control, so its group stops fitting', () => {
    const { document } = dom(grid).window;
    document.querySelectorAll('.price')[3].hidden = true;
    const [group] = planGrid(document.querySelector('.board'), CONFIG);
    assert.equal(group.controls.length, 3);
    assert.equal(group.reason, 'count-mismatch');
  });
});

describe('what wakes the watcher and what it reports', () => {
  const settle = (window, ms = 400) => new Promise((done) => window.setTimeout(done, ms));

  test('hiding a control, and the page naming one, each wake it; a misplaced group is reported as such', async () => {
    const { window } = dom(board());
    const { document } = window;
    const events = [];
    const controller = new window.AbortController();
    watchGrid({ document, window, report: (event) => events.push(event), signal: controller.signal }, CONFIG);
    const prices = [...document.querySelectorAll('.price')];
    prices[0].hidden = true;
    await settle(window);
    assert.equal(prices[1].getAttribute('aria-label'), null, 'a hidden attribute alone woke it and the group was cleared');
    prices[7].setAttribute('aria-labelledby', 'elsewhere');
    await settle(window);
    assert.equal(prices[7].getAttribute('aria-label'), null, 'aria-labelledby alone woke it');
    prices[8].style.display = 'none';
    await settle(window);
    assert.equal(prices[9].getAttribute('aria-label'), null, 'a style change alone woke it');
    assert.deepEqual(events.map((event) => `${event.kind}:${event.matchCount}${event.reason ? `:${event.reason}` : ''}`),
      ['applied:12', 'reverted:6', 'skipped:1:count-mismatch', 'reverted:1', 'reverted:5', 'skipped:2:count-mismatch']);
    controller.abort();
    window.close();
  });

  test('a group with no row header is reported with its own reason', async () => {
    const html = `<!doctype html><html lang="en"><body><div class="board">
      <span class="col">Spread</span>
      <a class="side" href="#c"><span>No crest here</span></a>
      ${cell('', '1.10')}
    </div></body></html>`;
    const { window } = dom(html);
    const events = [];
    const controller = new window.AbortController();
    watchGrid({ document: window.document, window, report: (event) => events.push(event), signal: controller.signal }, CONFIG);
    assert.deepEqual(events, [{ kind: 'skipped', matchCount: 1, reason: 'schema' }]);
    controller.abort();
    window.close();
  });
});

// The inputs of the fourth review (D-015).

const pause = (window, ms = 400) => new Promise((done) => window.setTimeout(done, ms));
const SIX_A = [cell('+1.5', '1.91'), cell('O 5.5', '1.90'), cell('', '2.40'), cell('-1.5', '1.91'), cell('U 5.5', '1.92'), cell('', '1.61')].join('');
const SIX_B = [cell('', '2.05'), cell('O 6.5', '1.95'), cell('-1.5', '3.10'), cell('', '1.80'), cell('U 6.5', '1.87'), cell('+1.5', '1.36')].join('');
const heads = (className, words) => words.map((word) => `<span class="${className}">${word}</span>`).join('');
const sides = (first, second) => `<a class="side" href="#1"><span class="crest"></span><span>${first}</span></a>`
  + `<a class="side" href="#2"><span class="crest"></span><span>${second}</span></a>`;
const page = (inner) => `<!doctype html><html lang="en"><body><main><div class="board">${inner}</div></main><aside id="slip"></aside></body></html>`;

describe('a group is read under its own headings only', () => {
  // The second event shows Win, Total, Line. Its headings are drawn with a
  // class the selector does not match.
  const second = (className) => page(`${heads('col', ['Line', 'Total', 'Win'])}${sides('Harbor City', 'Ridge Town')}${SIX_A}
    <a class="side" href="#event">Open event page</a>
    ${heads(className, ['Win', 'Total', 'Line'])}${sides('Frost Bay', 'Pine Hollow')}${SIX_B}`);

  test('a group whose headings the selector misses is not named with its neighbour\'s', () => {
    const { document } = dom(second('col-plain')).window;
    const groups = planGrid(document.querySelector('.board'), OWN);
    assert.equal(groups[0].ok, true);
    assert.equal(groups[1].ok, false);
    assert.equal(groups[1].reason, 'no-header');
    const result = nameGridControls(document, OWN, new Map());
    assert.equal(result.named, 6);
    assert.equal(result.misplacedGroups, 1);
    assert.deepEqual(labels(document).slice(6), new Array(6).fill(null), 'a price under "Win" is not announced as "Line"');
  });

  test('with headings the selector matches, each group gets its own', () => {
    const { document } = dom(second('col')).window;
    nameGridControls(document, OWN, new Map());
    assert.equal(labels(document)[0], 'Harbor City, Line, +1.5 1.91');
    assert.equal(labels(document)[6], 'Frost Bay, Win, 2.05');
    assert.equal(labels(document)[8], 'Frost Bay, Line, -1.5 3.10');
  });

  test('one run above several events has to be declared', () => {
    const { document } = dom(board()).window;
    assert.equal(nameGridControls(document, OWN, new Map()).named, 6, 'undeclared, the second event has no headings');
    assert.equal(nameGridControls(dom(board()).window.document, CONFIG, new Map()).named, 12);
  });

  test('the headings of an event that shows no controls are not the next event\'s', () => {
    const html = page(`${heads('col', ['Line', 'Total', 'Win'])}${sides('Harbor City', 'Ridge Town')}
      <a class="side" href="#event">Open event page</a>
      ${heads('col-plain', ['Win', 'Total', 'Line'])}${sides('Frost Bay', 'Pine Hollow')}${SIX_B}`);
    const { document } = dom(html).window;
    const [group] = planGrid(document.querySelector('.board'), OWN);
    assert.equal(group.reason, 'no-header');
    assert.equal(nameGridControls(document, OWN, new Map()).named, 0);
  });
});

describe('a name the helper wrote does not outlive it', () => {
  test('a named control cloned outside the grid loses the label on the next pass', () => {
    const { document } = dom(page(`${heads('col', ['Line', 'Total', 'Win'])}${sides('Harbor City', 'Ridge Town')}${SIX_A}`)).window;
    const written = new Map();
    nameGridControls(document, OWN, written);
    const ghost = document.querySelector('.price').cloneNode(true);
    document.getElementById('slip').append(ghost);
    ghost.querySelector('.odds').textContent = '9.99';
    const result = nameGridControls(document, OWN, written);
    assert.equal(result.removed, 1);
    assert.equal(ghost.getAttribute('aria-label'), null);
    assert.equal(labels(document).filter(Boolean).length, 6, 'the six in the grid keep theirs');
  });

  test('stopping clears a copy the ledger never held', () => {
    const { document } = dom(page(`${heads('col', ['Line', 'Total', 'Win'])}${sides('Harbor City', 'Ridge Town')}${SIX_A}`)).window;
    const written = new Map();
    nameGridControls(document, OWN, written);
    document.getElementById('slip').append(document.querySelector('.price').cloneNode(true));
    assert.equal(unnameGridControls(document, OWN, written), 7);
    assert.deepEqual([...document.querySelectorAll('[aria-label]')], []);
  });

  test('markup the page saved and puts back after the script has ended comes back without its names', async () => {
    const { window } = dom(page(`${heads('col', ['Line', 'Total', 'Win'])}${sides('Harbor City', 'Ridge Town')}${SIX_A}`));
    const { document } = window;
    const controller = new window.AbortController();
    watchGrid({ document, window, report: () => {}, signal: controller.signal }, OWN);
    const main = document.querySelector('main');
    const saved = main.innerHTML;
    assert.equal((saved.match(/aria-label=/g) ?? []).length, 6, 'the saved markup holds the six names');
    controller.abort();
    assert.deepEqual([...document.querySelectorAll('[aria-label]')], []);

    main.innerHTML = saved;
    document.querySelector('.price .odds').textContent = '9.99';
    await pause(window, 30);
    assert.deepEqual([...document.querySelectorAll('[aria-label]')], [], 'no stale price is announced');

    // A label put back on a node by itself is taken off too.
    document.querySelector('.price').setAttribute('aria-label', 'Harbor City, Line, +1.5 1.91');
    await pause(window, 30);
    assert.equal(document.querySelector('.price').getAttribute('aria-label'), null);
    window.close();
  });

  test('the guard touches nothing but a copy, and is not left behind when nothing was written', async () => {
    const { window } = dom(page(`${heads('col', ['Line', 'Total', 'Win'])}${sides('Harbor City', 'Ridge Town')}${SIX_A}`));
    const { document } = window;
    assert.equal(guardAgainstReturn({ document, window }, new Map()), null);
    const controller = new window.AbortController();
    watchGrid({ document, window, report: () => {}, signal: controller.signal }, OWN);
    controller.abort();
    document.getElementById('slip').innerHTML = '<button type="button" aria-label="Named by the page">x</button>'
      + '<div role="group" aria-label="Harbor City, Line, +1.5 1.91">a slip entry the page wrote</div>';
    await pause(window, 30);
    assert.deepEqual([...document.querySelectorAll('#slip [aria-label]')].map((element) => element.getAttribute('aria-label')),
      ['Named by the page', 'Harbor City, Line, +1.5 1.91']);
    window.close();
  });

  test('a label of the same words on another kind of element is the page\'s, during the run and at the end', () => {
    const { document } = dom(page(`${heads('col', ['Line', 'Total', 'Win'])}${sides('Harbor City', 'Ridge Town')}${SIX_A}`)).window;
    const written = new Map();
    nameGridControls(document, OWN, written);
    const words = 'Harbor City, Line, +1.5 1.91';
    document.querySelector('.board').insertAdjacentHTML('beforeend', `<span id="tip" role="img" aria-label="${words}"></span>`);
    document.getElementById('slip').innerHTML = `<div id="leg" role="group" aria-label="${words}">entry</div>`;
    assert.equal(nameGridControls(document, OWN, written).removed, 0);
    unnameGridControls(document, OWN, written);
    assert.equal(document.getElementById('tip').getAttribute('aria-label'), words);
    assert.equal(document.getElementById('leg').getAttribute('aria-label'), words);
  });
});

describe('labels the page writes while the helper runs', () => {
  test('a label the page copied from another control is renamed, not taken for the page\'s own', () => {
    const { document } = dom(page(`${heads('col', ['Line', 'Total', 'Win'])}${sides('Harbor City', 'Ridge Town')}${SIX_A}`)).window;
    const written = new Map();
    nameGridControls(document, OWN, written);
    const prices = [...document.querySelectorAll('.price')];
    prices[2].setAttribute('aria-label', prices[0].getAttribute('aria-label'));
    prices[2].querySelector('.odds').textContent = '2.55';
    nameGridControls(document, OWN, written);
    assert.equal(prices[2].getAttribute('aria-label'), 'Harbor City, Win, 2.55');
  });

  test('an icon\'s label changing alone, a saved label put back, and the marker losing its id each wake it', async () => {
    const { window } = dom(page(`${heads('col', ['Line', 'Total', 'Win'])}${sides('Harbor City', 'Ridge Town')}${SIX_A}`));
    const { document } = window;
    const marker = document.createElement('a');
    marker.id = 'log-in';
    document.body.append(marker);
    const prices = [...document.querySelectorAll('.price')];
    prices[2].insertAdjacentHTML('afterbegin', '<i aria-label="Boosted"></i>');
    const controller = new window.AbortController();
    const config = { ...OWN, active: (root) => root.getElementById('log-in') !== null };
    watchGrid({ document, window, report: () => {}, signal: controller.signal }, config);
    assert.equal(prices[2].getAttribute('aria-label'), 'Harbor City, Win, Boosted 2.40');

    prices[2].querySelector('i').setAttribute('aria-label', 'Suspended');
    await pause(window);
    assert.equal(prices[2].getAttribute('aria-label'), 'Harbor City, Win, Suspended 2.40');

    const saved = prices[0].getAttribute('aria-label');
    prices[0].setAttribute('aria-label', 'Selected');
    await pause(window);
    prices[0].querySelector('.odds').textContent = '2.75';
    await pause(window);
    prices[0].setAttribute('aria-label', saved);
    await pause(window);
    assert.equal(prices[0].getAttribute('aria-label'), 'Harbor City, Line, +1.5 2.75', 'the stale saved label was replaced');

    marker.removeAttribute('id');
    await pause(window);
    assert.deepEqual(labels(document).filter(Boolean), [], 'no longer the page it was written for');
    controller.abort();
    window.close();
  });
});

describe('placement: each check alone', () => {
  function place(document, positions) {
    for (const [selector, rects] of Object.entries(positions)) {
      [...document.querySelectorAll(selector)].forEach((element, index) => {
        const [left, top, width, height] = rects[index];
        element.getBoundingClientRect = () => ({ left, top, width, height, right: left + width, bottom: top + height });
      });
    }
  }
  const grid = (rows, columns, cells) => page(`${heads('col', columns)}`
    + rows.map((name) => `<a class="side" href="#r"><span class="crest"></span><span>${name}</span></a>`).join('') + cells);

  test('rows sixteen high and sixteen apart: only the nearest row decides', () => {
    // Each control's middle is inside both rows' bands; in the page's order
    // the first two controls sit on the second row.
    const { document } = dom(grid(['Harbor City', 'Ridge Town'], ['Line', 'Win'],
      cell('', '1.10') + cell('', '1.20') + cell('', '1.30') + cell('', '1.40'))).window;
    place(document, {
      '.col': [[300, 0, 90, 14], [400, 0, 90, 14]],
      'a.side': [[0, 20, 250, 16], [0, 36, 250, 16]],
      '.price': [[300, 36, 90, 16], [400, 36, 90, 16], [300, 20, 90, 16], [400, 20, 90, 16]],
    });
    assert.equal(planGrid(document.querySelector('.board'), OWN)[0].reason, 'misaligned');
  });

  test('one row: a control far below its line is refused by the band alone', () => {
    const { document } = dom(grid(['Harbor City'], ['Line', 'Win'], cell('', '1.10') + cell('', '1.20'))).window;
    place(document, { '.col': [[300, 0, 90, 14], [400, 0, 90, 14]], 'a.side': [[0, 20, 250, 16]], '.price': [[300, 220, 90, 16], [400, 220, 90, 16]] });
    assert.equal(planGrid(document.querySelector('.board'), OWN)[0].reason, 'misaligned');
  });

  test('one column: a control far to the side is refused by the tolerance alone', () => {
    const { document } = dom(grid(['Harbor City', 'Ridge Town'], ['Win'], cell('', '1.10') + cell('', '1.20'))).window;
    place(document, { '.col': [[300, 0, 90, 14]], 'a.side': [[0, 20, 250, 16], [0, 60, 250, 16]], '.price': [[600, 20, 90, 16], [600, 60, 90, 16]] });
    assert.equal(planGrid(document.querySelector('.board'), OWN)[0].reason, 'misaligned');
  });
});
