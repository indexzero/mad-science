import assert from 'node:assert/strict';
import vm from 'node:vm';
import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { describe, test } from 'node:test';

import { BRAND, FIXTURES, PAGE_FILES } from '../catalog.mjs';
import { normalizeSpace, visibleText } from '../test-support/mini-dom.mjs';
import { PAGES_DIR, readPage, readPageSource } from '../test-support/harness.mjs';

const NAMING_ATTRIBUTES = ['aria-label', 'aria-labelledby', 'title'];
const LIVE_ROLES = ['status', 'alert', 'log', 'marquee', 'timer'];

const hookSelector = (name) => `[data-testid="${name}"]`;

function assertNoAttributes(element, names, what) {
  for (const name of names) {
    assert.equal(element.hasAttribute(name), false, `${what} must not have ${name}`);
  }
}

// Every element from `element` up to the root.
function selfAndAncestors(element) {
  const chain = [];
  for (let node = element; node && node.nodeType === 1; node = node.parentNode) chain.push(node);
  return chain;
}

function labelsFor(doc, field) {
  const byFor = doc.querySelectorAll('label').filter((label) => label.getAttribute('for') === field.getAttribute('id'));
  const wrapping = field.closest('label');
  return wrapping ? [...byFor, wrapping] : byFor;
}

describe('page inventory', () => {
  test('the catalog lists the twelve fixtures with the pages each one needs', () => {
    assert.deepEqual(FIXTURES.map((fixture) => fixture.number), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    assert.deepEqual(FIXTURES.map((fixture) => fixture.name), [
      'odds-cell', 'remove-icon', 'stake-field', 'stake-error', 'promo-overlay', 'live-odds',
      'market-disclosure', 'slip-tabs', 'drift', 'unmatched', 'author-correct', 'odds-grid'
    ]);
    for (const fixture of FIXTURES) {
      // Fixtures 1 to 8 and 12 have a native reference page beside the
      // barrier page.
      const expected = fixture.number <= 8 || fixture.number === 12
        ? [`${fixture.name}.html`, `${fixture.name}.native.html`]
        : [`${fixture.name}.html`];
      assert.deepEqual(fixture.pages, expected, fixture.name);
    }
  });

  test('fixtures/pages holds exactly the catalog pages plus the shared stylesheet and script', async () => {
    const files = (await readdir(PAGES_DIR)).sort();
    assert.deepEqual(files, [...PAGE_FILES, 'sportsbook.css', 'sportsbook.js'].sort());
  });
});

describe('every page', () => {
  test('parses as balanced markup with a doctype', async () => {
    for (const file of PAGE_FILES) {
      const doc = await readPage(file);
      assert.match(doc.doctype ?? '', /^<!doctype html>$/i, file);
    }
  });

  test('declares lang="en" and has a unique, non-empty title', async () => {
    const titles = new Map();
    for (const file of PAGE_FILES) {
      const doc = await readPage(file);
      assert.equal(doc.documentElement.getAttribute('lang'), 'en', file);
      assert.equal(doc.querySelectorAll('title').length, 1, file);
      const title = normalizeSpace(doc.title);
      assert.notEqual(title, '', file);
      assert.ok(title.endsWith(`| ${BRAND}`), `${file}: the title ends with the site name`);
      assert.ok(!titles.has(title), `${file} repeats the title of ${titles.get(title)}`);
      titles.set(title, file);
    }
    assert.equal(titles.size, PAGE_FILES.length);
  });

  test('has one h1, one main landmark, and a #status element that states the last effect', async () => {
    for (const file of PAGE_FILES) {
      const doc = await readPage(file);
      assert.equal(doc.querySelectorAll('h1').length, 1, `${file}: one h1`);
      assert.notEqual(visibleText(doc.querySelector('h1')), '', `${file}: the h1 has text`);
      assert.equal(doc.querySelectorAll('main').length, 1, `${file}: one main`);
      assert.ok(doc.querySelector('main').contains(doc.querySelector('h1')), `${file}: the h1 is in main`);

      const status = doc.querySelectorAll('#status');
      assert.equal(status.length, 1, `${file}: one #status`);
      assert.equal(status[0].getAttribute('role'), 'status', `${file}: #status is a status region`);
      assert.equal(visibleText(status[0]), 'No action yet', `${file}: #status starts with a stated effect`);
    }
  });

  test('says that all money is play money', async () => {
    for (const file of PAGE_FILES) {
      const doc = await readPage(file);
      const text = normalizeSpace(doc.body.textContent);
      assert.match(text, /Play money only/, file);
      assert.match(text, /invented sportsbook/, file);
    }
  });

  test('uses ids that are unique within the page', async () => {
    for (const file of PAGE_FILES) {
      const doc = await readPage(file);
      const ids = doc.querySelectorAll('[id]').map((element) => element.getAttribute('id'));
      assert.equal(new Set(ids).size, ids.length, `${file}: duplicate id among ${ids.join(', ')}`);
    }
  });

  test('gives each hook element one unique id equal to its data-testid', async () => {
    for (const fixture of FIXTURES) {
      for (const file of fixture.pages) {
        const doc = await readPage(file);
        const present = doc.querySelectorAll('[data-testid]').map((element) => element.getAttribute('data-testid'));
        assert.deepEqual([...present].sort(), [...fixture.hooks].sort(), `${file}: hooks present`);
        for (const hook of fixture.hooks) {
          const matches = doc.querySelectorAll(hookSelector(hook));
          assert.equal(matches.length, 1, `${file}: one element for hook ${hook}`);
          assert.equal(matches[0].getAttribute('id'), hook, `${file}: hook ${hook} has the matching id`);
          assert.equal(doc.querySelectorAll(`#${hook}`).length, 1, `${file}: id ${hook} is unique`);
          assert.equal(doc.getElementById(hook), matches[0], `${file}: id ${hook} names the hook element`);
        }
      }
    }
  });

  test('references no external URL and only local files that exist', async () => {
    for (const file of [...PAGE_FILES, 'sportsbook.css', 'sportsbook.js']) {
      const source = await readPageSource(file);
      assert.ok(!/https?:/i.test(source), `${file} names an http(s) URL`);
      assert.ok(!/(src|href|action)\s*=\s*["']?\/\//i.test(source), `${file} uses a scheme-relative URL`);
      assert.ok(!/\b(ftp|wss?):/i.test(source), `${file} names another network scheme`);
    }
    for (const file of PAGE_FILES) {
      const doc = await readPage(file);
      for (const element of doc.querySelectorAll('[src], [href]')) {
        const target = element.getAttribute('src') ?? element.getAttribute('href');
        if (target === 'data:,') continue;
        if (target.startsWith('#')) {
          // A link that stays on the page. It names no file and no host.
          assert.match(target, /^#[a-z0-9-]+$/, `${file}: ${target} is a plain fragment`);
          continue;
        }
        assert.match(target, /^[a-z0-9.-]+\.(css|js)$/, `${file}: ${target} is a plain local file name`);
        assert.ok(existsSync(path.join(PAGES_DIR, target)), `${file}: ${target} exists`);
      }
      assert.deepEqual(
        doc.querySelectorAll('script').map((script) => script.getAttribute('src')),
        ['sportsbook.js'],
        `${file}: the only script is the shared classic script`
      );
      const script = doc.querySelector('script');
      assert.equal(script.hasAttribute('type'), false, `${file}: the script is a classic script`);
      assert.equal(script.textContent, '', `${file}: no inline script`);
      assert.deepEqual(
        doc.querySelectorAll('link').map((link) => `${link.getAttribute('rel')} ${link.getAttribute('href')}`),
        ['icon data:,', 'stylesheet sportsbook.css'],
        file
      );
      assert.equal(doc.querySelectorAll('img, iframe, object, embed, video, audio, source, style').length, 0, file);
    }
    const css = await readPageSource('sportsbook.css');
    assert.ok(!/@import|url\(/i.test(css), 'the stylesheet loads nothing');
  });

  test('carries no inline handler, inline style, or positive tabindex', async () => {
    for (const file of PAGE_FILES) {
      const doc = await readPage(file);
      for (const element of doc.querySelectorAll('*')) {
        for (const name of element.getAttributeNames()) {
          assert.ok(!/^on/i.test(name), `${file}: inline handler ${name}`);
          assert.notEqual(name, 'style', `${file}: inline style`);
        }
        if (element.hasAttribute('tabindex')) {
          assert.ok(['0', '-1'].includes(element.getAttribute('tabindex')), `${file}: tabindex is 0 or -1`);
        }
      }
    }
  });

  test('keeps everything outside the named barrier correct', async () => {
    for (const file of PAGE_FILES) {
      const doc = await readPage(file);
      for (const button of doc.querySelectorAll('button')) {
        assert.ok(['button', 'submit'].includes(button.getAttribute('type')), `${file}: every button states its type`);
      }
      for (const svg of doc.querySelectorAll('svg')) {
        assert.equal(svg.getAttribute('aria-hidden'), 'true', `${file}: decorative icons are hidden from assistive technology`);
      }
      // Headings never skip a level.
      const levels = doc.querySelectorAll('h1, h2, h3, h4, h5, h6').map((heading) => Number(heading.localName[1]));
      assert.equal(levels[0], 1, `${file}: the first heading is the h1`);
      for (let i = 1; i < levels.length; i += 1) {
        assert.ok(levels[i] - levels[i - 1] <= 1, `${file}: heading levels do not skip`);
      }
      // Every native button outside the remove-icon barrier has a text name.
      for (const button of doc.querySelectorAll('button')) {
        if (file === 'remove-icon.html' && button.getAttribute('data-testid') === 'remove-selection') continue;
        assert.notEqual(normalizeSpace(button.textContent), '', `${file}: button ${button.id} has a text name`);
      }
      // Every text field outside the stake-field barrier has a label.
      for (const field of doc.querySelectorAll('input')) {
        if (file === 'stake-field.html') continue;
        assert.equal(labelsFor(doc, field).length, 1, `${file}: the field has one label`);
      }
      // aria-labelledby and label[for] point at ids that exist.
      for (const element of doc.querySelectorAll('[aria-labelledby], [aria-describedby], [aria-controls]')) {
        for (const name of ['aria-labelledby', 'aria-describedby', 'aria-controls']) {
          for (const id of (element.getAttribute(name) ?? '').split(/\s+/).filter(Boolean)) {
            assert.ok(doc.getElementById(id), `${file}: ${name} names an id that exists`);
          }
        }
      }
      for (const label of doc.querySelectorAll('label')) {
        assert.ok(doc.getElementById(label.getAttribute('for')), `${file}: label for names an id that exists`);
      }
    }
  });
});

describe('shared script', () => {
  test('is a classic script that compiles', async () => {
    const source = await readPageSource('sportsbook.js');
    assert.doesNotThrow(() => new vm.Script(source, { filename: 'sportsbook.js' }));
    assert.ok(!/^\s*(import|export)\s/m.test(source), 'no module syntax');
  });

  test('is deterministic: no randomness and no clock', async () => {
    const source = await readPageSource('sportsbook.js');
    for (const banned of ['Math.random', 'Date', 'performance.', 'crypto', 'setInterval', 'requestAnimationFrame']) {
      assert.ok(!source.includes(banned), `sportsbook.js must not use ${banned}`);
    }
    const delays = [...source.matchAll(/const ([A-Z_]+_MS) = (\d+);/g)].map((match) => [match[1], Number(match[2])]);
    assert.deepEqual(delays, [
      ['PROMO_DELAY_MS', 300],
      ['DRIFT_DELAY_MS', 500],
      ['LIVE_ODDS_INTERVAL_MS', 2000],
      ['ODDS_GRID_UPDATE_MS', 2000]
    ]);
    // Every timer uses one of the named fixed delays.
    const timers = [...source.matchAll(/setTimeout\(([\s\S]*?)\)\s*;/g)].map((match) => match[0]);
    assert.ok(timers.length >= 4);
    for (const call of timers) {
      assert.match(call, /(PROMO_DELAY_MS|DRIFT_DELAY_MS|LIVE_ODDS_INTERVAL_MS|ODDS_GRID_UPDATE_MS)\)\s*;$/, call);
    }
  });

  test('reaches the network only through same-origin mock API paths', async () => {
    const source = await readPageSource('sportsbook.js');
    assert.ok(!/XMLHttpRequest|sendBeacon|WebSocket|EventSource|importScripts/.test(source));
    assert.equal([...source.matchAll(/\bfetch\(/g)].length, 1, 'one fetch call site');
    const paths = [...source.matchAll(/'(\/api\/[a-z/]+)'/g)].map((match) => match[1]);
    assert.deepEqual([...new Set(paths)].sort(), [
      '/api/markets/toggle', '/api/promo/close', '/api/slip/add', '/api/slip/remove', '/api/slip/stake', '/api/slip/tab'
    ]);
  });
});

describe('fixture 1: odds cell', () => {
  test('barrier page: the price control is a div with no role, name, or tabindex', async () => {
    const doc = await readPage('odds-cell.html');
    const control = doc.querySelector(hookSelector('odds-home'));
    assert.equal(control.localName, 'div');
    assertNoAttributes(control, ['role', 'tabindex', ...NAMING_ATTRIBUTES], 'the price control');
    assert.equal(control.textContent, '2.10', 'its visible text is only the price');
    assert.equal(control.closest('button, a, label, summary'), null, 'no interactive ancestor');
  });

  test('native page: the price control is a button named by its visible text', async () => {
    const doc = await readPage('odds-cell.native.html');
    const control = doc.querySelector(hookSelector('odds-home'));
    assert.equal(control.localName, 'button');
    assert.equal(control.getAttribute('type'), 'button');
    assert.equal(normalizeSpace(control.textContent), 'Home win, 2.10');
    assertNoAttributes(control, ['role', 'tabindex', 'aria-label'], 'the native button');
  });
});

describe('fixture 2: remove icon', () => {
  test('barrier page: a real button holds only a decorative icon and has no name', async () => {
    const doc = await readPage('remove-icon.html');
    const control = doc.querySelector(hookSelector('remove-selection'));
    assert.equal(control.localName, 'button');
    assertNoAttributes(control, NAMING_ATTRIBUTES, 'the remove button');
    assert.equal(control.textContent, '', 'the button has no text at all');
    assert.deepEqual(control.children.map((child) => child.localName), ['svg']);
    assert.equal(control.children[0].getAttribute('aria-hidden'), 'true');
    assert.equal(control.querySelectorAll('title, desc, text').length, 0, 'the icon carries no text alternative');
    assert.equal(doc.querySelectorAll('label').length, 0);
    assert.equal(doc.getElementById('slip-count').textContent, '1');
  });

  test('native page: the same button has a text name', async () => {
    const doc = await readPage('remove-icon.native.html');
    const control = doc.querySelector(hookSelector('remove-selection'));
    assert.equal(control.localName, 'button');
    assert.equal(normalizeSpace(control.textContent), 'Remove Home win, 2.10');
    assert.equal(control.querySelector('svg').getAttribute('aria-hidden'), 'true');
    assert.equal(doc.getElementById('slip-count').textContent, '1');
  });
});

describe('fixture 3: stake field', () => {
  test('barrier page: the field has a placeholder and no label of any kind', async () => {
    const doc = await readPage('stake-field.html');
    const field = doc.querySelector(hookSelector('stake'));
    assert.equal(field.localName, 'input');
    assert.equal(field.getAttribute('type'), 'text');
    assert.equal(field.getAttribute('placeholder'), 'Stake');
    assertNoAttributes(field, [...NAMING_ATTRIBUTES, 'aria-describedby'], 'the stake field');
    assert.equal(doc.querySelectorAll('label').length, 0, 'the page has no label element');
    assert.equal(doc.querySelectorAll('form').length, 0, 'nothing can be submitted');
  });

  test('native page: a visible label is tied to the field with for and id', async () => {
    const doc = await readPage('stake-field.native.html');
    const field = doc.querySelector(hookSelector('stake'));
    const labels = labelsFor(doc, field);
    assert.equal(labels.length, 1);
    assert.equal(labels[0].getAttribute('for'), 'stake');
    assert.equal(visibleText(labels[0]), 'Stake in play chips');
    assertNoAttributes(field, ['aria-label', 'placeholder'], 'the native field');
  });
});

describe('fixture 4: stake error', () => {
  test('barrier page: the error is not associated with the field and not announced', async () => {
    const doc = await readPage('stake-error.html');
    const field = doc.querySelector(hookSelector('stake'));
    const error = doc.getElementById('stake-error');
    assertNoAttributes(field, ['aria-invalid', 'aria-describedby', 'aria-errormessage', 'required'], 'the stake field');
    assert.equal(error.hasAttribute('hidden'), true, 'the error starts hidden');
    assert.equal(visibleText(error), '', 'the error starts empty');
    for (const node of selfAndAncestors(error)) {
      assertNoAttributes(node, ['aria-live', 'aria-atomic'], 'the error and its ancestors');
      assert.ok(!LIVE_ROLES.includes(node.getAttribute('role')), 'the error is in no live region');
    }
    // The label is correct here: only the error handling is the barrier.
    assert.equal(visibleText(labelsFor(doc, field)[0]), 'Stake (play chips, 1 to 500)');
    assert.equal(doc.querySelector('#stake-form button').getAttribute('type'), 'submit');
  });

  test('native page: the field states its validity and the script links the error', async () => {
    const doc = await readPage('stake-error.native.html');
    const field = doc.querySelector(hookSelector('stake'));
    assert.equal(field.getAttribute('aria-invalid'), 'false');
    // The error is linked only while it is shown, so the markup has no aria-describedby.
    assert.equal(field.hasAttribute('aria-describedby'), false);
    assert.equal(doc.getElementById('stake-error').hasAttribute('hidden'), true);
    assert.equal(visibleText(labelsFor(doc, field)[0]), 'Stake (play chips, 1 to 500)');
    const source = await readPageSource('sportsbook.js');
    assert.match(source, /setAttribute\('aria-invalid', invalid \? 'true' : 'false'\)/);
    assert.match(source, /setAttribute\('aria-describedby', 'stake-error'\)/);
  });
});

describe('fixture 5: promo overlay', () => {
  test('barrier page: the overlay and its close control are plain divs', async () => {
    const doc = await readPage('promo-overlay.html');
    const promo = doc.getElementById('promo');
    const close = doc.querySelector(hookSelector('promo-close'));
    const claim = doc.querySelector(hookSelector('promo-claim'));
    const page = doc.getElementById('page');

    assert.equal(promo.localName, 'div');
    assert.equal(promo.hasAttribute('hidden'), true, 'the overlay starts hidden');
    assertNoAttributes(promo, ['role', 'aria-modal', 'tabindex', ...NAMING_ATTRIBUTES], 'the overlay');
    assert.equal(doc.querySelectorAll('dialog, [role="dialog"], [role="alertdialog"], [inert], [autofocus]').length, 0);

    assert.equal(close.localName, 'div');
    assertNoAttributes(close, ['role', 'tabindex', ...NAMING_ATTRIBUTES], 'the close control');
    assert.equal(close.textContent, '', 'the close control has no text');
    assert.ok(promo.contains(close));

    assert.equal(claim.localName, 'button');
    assert.equal(normalizeSpace(claim.textContent), 'Claim offer');
    assert.ok(promo.contains(claim));

    assert.equal(doc.getElementById('promo-title').localName, 'h2');
    assert.ok(promo.contains(doc.getElementById('promo-title')));

    // #page holds all background content and neither the overlay nor the status line.
    assert.equal(page.parentNode, doc.body);
    assert.equal(promo.parentNode, doc.body);
    assert.ok(!page.contains(promo));
    assert.ok(!page.contains(doc.getElementById('status')));
    for (const tag of ['header', 'main', 'footer', 'h1']) {
      assert.ok(page.contains(doc.querySelector(tag)), `#page contains ${tag}`);
    }
    assert.deepEqual(doc.body.children.map((child) => child.id), ['page', 'status', 'promo']);
    assert.equal(doc.querySelector('h1').hasAttribute('tabindex'), false, 'the h1 has no tabindex of its own');
  });

  test('native page: the overlay is a labelled modal dialog with a real close button', async () => {
    const doc = await readPage('promo-overlay.native.html');
    const promo = doc.getElementById('promo');
    const close = doc.querySelector(hookSelector('promo-close'));
    const claim = doc.querySelector(hookSelector('promo-claim'));

    assert.equal(promo.localName, 'dialog');
    assert.equal(promo.getAttribute('aria-labelledby'), 'promo-title');
    assertNoAttributes(promo, ['role', 'aria-modal', 'open', 'hidden'], 'the native dialog');
    assert.equal(normalizeSpace(doc.getElementById('promo-title').textContent), 'Double chips weekend');

    assert.equal(close.localName, 'button');
    assert.equal(normalizeSpace(close.textContent), 'Close offer');
    assert.equal(close.hasAttribute('autofocus'), true, 'focus starts on the close button');
    assert.equal(close.closest('form').getAttribute('method'), 'dialog');
    assert.ok(promo.contains(close));

    assert.equal(claim.localName, 'button');
    assert.equal(claim.getAttribute('type'), 'button', 'claiming never closes the dialog');
    assert.equal(claim.closest('form'), null);

    const source = await readPageSource('sportsbook.js');
    assert.match(source, /promo\.showModal\(\)/, 'the dialog opens as a modal');
    assert.ok(!/\.show\(\)/.test(source), 'the dialog is never opened non-modally');
  });
});

describe('fixture 6: live odds', () => {
  test('barrier page: the changing list is in no live region', async () => {
    const doc = await readPage('live-odds.html');
    const list = doc.getElementById('odds-list');
    assert.equal(list.localName, 'ul');
    assert.equal(list.children.length, 3);
    for (const node of selfAndAncestors(list)) {
      assertNoAttributes(node, ['aria-live', 'aria-atomic', 'aria-relevant'], 'the list and its ancestors');
      assert.ok(!LIVE_ROLES.includes(node.getAttribute('role')), 'the list is in no live region');
    }
    assert.equal(doc.querySelectorAll('[aria-live], output').length, 0);
    assert.ok(!doc.getElementById('status').contains(list));
  });

  test('native page: the list is a polite live region', async () => {
    const doc = await readPage('live-odds.native.html');
    const list = doc.getElementById('odds-list');
    assert.equal(list.localName, 'ul');
    assert.equal(list.getAttribute('aria-live'), 'polite');
    assert.equal(list.hasAttribute('role'), false, 'the list keeps its native role');
  });
});

describe('fixture 7: market disclosure', () => {
  test('barrier page: a real button never exposes its expanded state', async () => {
    const doc = await readPage('market-disclosure.html');
    const toggle = doc.querySelector(hookSelector('market-toggle'));
    const panel = doc.getElementById('market-panel');
    assert.equal(toggle.localName, 'button');
    assert.equal(normalizeSpace(toggle.textContent), 'More markets');
    assertNoAttributes(toggle, ['aria-expanded', 'aria-controls', 'aria-pressed', 'aria-haspopup'], 'the toggle');
    assert.equal(panel.hasAttribute('hidden'), true, 'the panel starts hidden');
    assert.equal(doc.querySelectorAll('details, summary, [aria-expanded]').length, 0);
  });

  test('native page: details and summary carry the state', async () => {
    const doc = await readPage('market-disclosure.native.html');
    const toggle = doc.querySelector(hookSelector('market-toggle'));
    const panel = doc.getElementById('market-panel');
    assert.equal(toggle.localName, 'summary');
    assert.equal(toggle.parentNode.localName, 'details');
    assert.equal(toggle.parentNode.firstElementChild, toggle, 'the summary is the first child of details');
    assert.equal(toggle.parentNode.hasAttribute('open'), false, 'the disclosure starts closed');
    assert.ok(toggle.parentNode.contains(panel));
    assert.equal(normalizeSpace(toggle.textContent), 'More markets');
    assert.equal(toggle.querySelectorAll('h1, h2, h3, h4, h5, h6').length, 0, 'no heading inside summary');
    assertNoAttributes(toggle, ['role', 'aria-expanded', 'tabindex'], 'the summary');
  });
});

describe('fixture 8: slip tabs', () => {
  test('barrier page: two div controls have no role, name, state, or keyboard reach', async () => {
    const doc = await readPage('slip-tabs.html');
    const singles = doc.querySelector(hookSelector('tab-singles'));
    const parlay = doc.querySelector(hookSelector('tab-parlay'));
    for (const control of [singles, parlay]) {
      assert.equal(control.localName, 'div');
      assertNoAttributes(control, [
        'role', 'tabindex', 'aria-pressed', 'aria-selected', 'aria-current', 'aria-controls', ...NAMING_ATTRIBUTES
      ], 'the slip control');
      assert.equal(control.closest('button, a, [role]'), null);
    }
    assert.equal(singles.textContent, 'Singles');
    assert.equal(parlay.textContent, 'Parlay');
    assert.ok(singles.classList.contains('is-active'));
    assert.ok(!parlay.classList.contains('is-active'));
    assert.equal(doc.getElementById('panel-singles').hasAttribute('hidden'), false);
    assert.equal(doc.getElementById('panel-parlay').hasAttribute('hidden'), true);
    assert.equal(doc.querySelectorAll('[role="tab"], [role="tablist"], [role="tabpanel"]').length, 0);
  });

  test('native page: two real toggle buttons state which one is pressed', async () => {
    const doc = await readPage('slip-tabs.native.html');
    const singles = doc.querySelector(hookSelector('tab-singles'));
    const parlay = doc.querySelector(hookSelector('tab-parlay'));
    for (const control of [singles, parlay]) {
      assert.equal(control.localName, 'button');
      assert.equal(control.getAttribute('type'), 'button');
      assertNoAttributes(control, ['role', 'tabindex', 'aria-selected'], 'the native toggle button');
    }
    assert.equal(singles.getAttribute('aria-pressed'), 'true');
    assert.equal(parlay.getAttribute('aria-pressed'), 'false');
    assert.equal(normalizeSpace(singles.textContent), 'Singles');
    assert.equal(normalizeSpace(parlay.textContent), 'Parlay');
    assert.equal(doc.getElementById('panel-singles').hasAttribute('hidden'), false);
    assert.equal(doc.getElementById('panel-parlay').hasAttribute('hidden'), true);
    // A pair of toggle buttons, not ARIA tabs.
    assert.equal(doc.querySelectorAll('[role="tab"], [role="tablist"], [role="tabpanel"]').length, 0);
  });
});

describe('fixtures 9, 10 and 11', () => {
  test('drift: the source holds one fixture 1 control; the script adds the second', async () => {
    const doc = await readPage('drift.html');
    const controls = doc.querySelectorAll(hookSelector('odds-home'));
    assert.equal(controls.length, 1);
    assert.equal(controls[0].localName, 'div');
    assertNoAttributes(controls[0], ['role', 'tabindex', ...NAMING_ATTRIBUTES], 'the price control');
    assert.equal(controls[0].textContent, '2.10');
    assert.equal(doc.getElementById('popular').hasAttribute('hidden'), true);
    assert.equal(doc.getElementById('odds-home-2'), null);
    const source = await readPageSource('sportsbook.js');
    assert.match(source, /cell\.id = 'odds-home-2'/);
    assert.match(source, /setTimeout\(insertLateDuplicate, DRIFT_DELAY_MS\)/);
  });

  test('unmatched: a correct page with a native control', async () => {
    const doc = await readPage('unmatched.html');
    const control = doc.querySelector(hookSelector('odds-home'));
    assert.equal(control.localName, 'button');
    assert.equal(normalizeSpace(control.textContent), 'Home win, 2.10');
    assert.equal(doc.querySelectorAll('[role="button"], div[tabindex], div[data-testid]').length, 0);
  });

  test('author-correct: the author supplied a truthful role, name, and tabindex', async () => {
    const doc = await readPage('author-correct.html');
    const control = doc.querySelector(hookSelector('odds-home'));
    assert.equal(control.localName, 'div');
    assert.equal(control.getAttribute('role'), 'button');
    assert.equal(control.getAttribute('tabindex'), '0');
    assert.equal(control.getAttribute('aria-label'), 'Home win, 2.10');
    assert.ok(control.getAttribute('aria-label').includes(visibleText(control)), 'the name contains the visible text');
    assert.equal(control.hasAttribute('aria-describedby'), false);
  });
});
