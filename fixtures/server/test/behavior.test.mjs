// Runs each fixture page's real script in the mini DOM against a live fixture
// server, and checks that the control works when clicked: the click calls the
// mock API, the journal records it, and the page shows the effect. A browser
// is still the only judge of accessibility-tree behaviour; this proves the
// page logic and the server agree.

import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';

import { createFixtureServer } from '../server.mjs';
import { MiniEvent, normalizeSpace } from '../test-support/mini-dom.mjs';
import { openPage, readJournal, resetJournal } from '../test-support/harness.mjs';

let fixture;
let base;

before(async () => {
  fixture = await createFixtureServer({ port: 0 });
  base = fixture.url;
});

after(async () => {
  await fixture.close();
});

beforeEach(async () => {
  await resetJournal(base);
});

const hook = (page, name) => page.document.querySelector(`[data-testid="${name}"]`);
const text = (page, id) => normalizeSpace(page.document.getElementById(id).textContent);
const apiCalls = async () => (await readJournal(base)).map((entry) => `${entry.method} ${entry.path}`);
const key = (type, init) => new MiniEvent(type, { bubbles: true, cancelable: true, ...init });

async function clickAndSettle(page, element) {
  element.click();
  await page.settle();
}

describe('add a selection', () => {
  for (const file of ['odds-cell.html', 'odds-cell.native.html', 'unmatched.html', 'author-correct.html', 'drift.html']) {
    test(`${file}: a click adds the selection`, async () => {
      const page = await openPage(base, file);
      assert.equal(text(page, 'slip-count'), '0');
      assert.equal(text(page, 'status'), 'No action yet');
      assert.deepEqual(await apiCalls(), [], 'loading the page calls no API');

      await clickAndSettle(page, hook(page, 'odds-home'));

      assert.deepEqual(await apiCalls(), ['POST /api/slip/add']);
      assert.equal(text(page, 'slip-count'), '1');
      assert.equal(text(page, 'status'), 'Added Home win at 2.10 to the slip');
      assert.equal(page.document.getElementById('slip-row').hidden, false);
      assert.equal(page.document.getElementById('slip-empty').hidden, true);
      assert.deepEqual(page.document.navigations, []);
    });
  }

  test('odds-cell.html: the barrier control gains no semantics from being used', async () => {
    const page = await openPage(base, 'odds-cell.html');
    const control = hook(page, 'odds-home');
    const before = control.outerHTML;
    await clickAndSettle(page, control);
    assert.equal(control.outerHTML, before);
    control.focus();
    assert.equal(page.document.activeElement, page.document.body, 'the div cannot take focus');
  });

  test('author-correct.html: the author keyboard support activates once per key press', async () => {
    const page = await openPage(base, 'author-correct.html');
    const control = hook(page, 'odds-home');
    control.focus();
    assert.equal(page.document.activeElement, control);

    control.dispatchEvent(key('keydown', { key: 'Enter' }));
    await page.settle();
    assert.deepEqual(await apiCalls(), ['POST /api/slip/add']);

    const spaceDown = key('keydown', { key: ' ' });
    control.dispatchEvent(spaceDown);
    await page.settle();
    assert.equal(spaceDown.defaultPrevented, true, 'Space does not scroll the page');
    assert.equal((await apiCalls()).length, 1, 'Space does nothing on keydown');
    control.dispatchEvent(key('keyup', { key: ' ' }));
    await page.settle();
    assert.equal((await apiCalls()).length, 2, 'Space activates on keyup');

    control.dispatchEvent(key('keydown', { key: 'Enter', metaKey: true }));
    control.dispatchEvent(key('keydown', { key: 'Enter', isComposing: true }));
    control.dispatchEvent(key('keydown', { key: 'a' }));
    control.dispatchEvent(key('keyup', { key: 'Enter' }));
    await page.settle();
    assert.equal((await apiCalls()).length, 2);
  });
});

describe('drift', () => {
  test('a second element matching the hook arrives exactly 500 ms after load', async () => {
    const page = await openPage(base, 'drift.html');
    const matches = () => page.document.querySelectorAll('[data-testid="odds-home"]');
    assert.equal(matches().length, 1);
    page.advance(499);
    assert.equal(matches().length, 1);
    page.advance(1);
    assert.equal(matches().length, 2);
    assert.deepEqual(matches().map((element) => element.id), ['odds-home', 'odds-home-2']);
    assert.equal(page.document.querySelectorAll('#odds-home').length, 1, 'ids stay unique');
    assert.equal(page.document.getElementById('popular').hidden, false);

    const late = page.document.getElementById('odds-home-2');
    assert.equal(late.localName, 'div');
    assert.equal(late.textContent, '2.10');
    for (const name of ['role', 'tabindex', 'aria-label']) assert.equal(late.hasAttribute(name), false);

    page.advance(60000);
    assert.equal(matches().length, 2, 'nothing else is ever added');

    await clickAndSettle(page, late);
    assert.deepEqual(await apiCalls(), ['POST /api/slip/add']);
    assert.equal(text(page, 'slip-count'), '1');
  });
});

describe('remove a selection', () => {
  for (const file of ['remove-icon.html', 'remove-icon.native.html']) {
    test(`${file}: a click removes the selection and keeps focus on the slip`, async () => {
      const page = await openPage(base, file);
      const control = hook(page, 'remove-selection');
      assert.equal(text(page, 'slip-count'), '1');
      control.focus();
      assert.equal(page.document.activeElement, control);

      await clickAndSettle(page, control);

      assert.deepEqual(await apiCalls(), ['POST /api/slip/remove']);
      assert.equal(text(page, 'slip-count'), '0');
      assert.equal(text(page, 'status'), 'Removed Home win at 2.10 from the slip');
      assert.equal(page.document.getElementById('slip-row').hidden, true);
      assert.equal(page.document.getElementById('slip-empty').hidden, false);
      assert.equal(page.document.activeElement, page.document.getElementById('slip-heading'));
      // The control stays in the document, so a rule that expects one match does not drift.
      assert.equal(page.document.querySelectorAll('[data-testid="remove-selection"]').length, 1);
    });
  }

  test('remove-icon.html: focus is left alone when the control did not have it', async () => {
    const page = await openPage(base, 'remove-icon.html');
    await clickAndSettle(page, hook(page, 'remove-selection'));
    assert.equal(page.document.activeElement, page.document.body);
  });
});

describe('stake field', () => {
  for (const file of ['stake-field.html', 'stake-field.native.html']) {
    test(`${file}: typing has no effect on the page or the API`, async () => {
      const page = await openPage(base, file);
      const field = hook(page, 'stake');
      field.focus();
      field.value = '25';
      field.dispatchEvent(new MiniEvent('input', { bubbles: true }));
      field.dispatchEvent(key('keydown', { key: 'Enter' }));
      page.advance(60000);
      await page.settle();
      assert.deepEqual(await apiCalls(), []);
      assert.equal(text(page, 'status'), 'No action yet');
      assert.deepEqual(page.document.navigations, []);
    });
  }
});

describe('stake error', () => {
  const ERROR = 'Error: Enter a whole number of play chips from 1 to 500.';

  for (const file of ['stake-error.html', 'stake-error.native.html']) {
    const native = file.includes('.native.');

    test(`${file}: an invalid stake shows the error, a valid one clears it`, async () => {
      const page = await openPage(base, file);
      const field = hook(page, 'stake');
      const error = page.document.getElementById('stake-error');
      const submit = page.document.querySelector('#stake-form button');
      assert.equal(error.hidden, true);

      submit.focus();
      await clickAndSettle(page, submit);

      assert.deepEqual(await apiCalls(), ['POST /api/slip/stake']);
      assert.equal(error.hidden, false, 'the error is shown');
      assert.equal(text(page, 'stake-error'), ERROR);
      assert.equal(text(page, 'status'), 'Stake not set');
      assert.deepEqual(page.document.navigations, [], 'the form never navigates');
      assert.ok(page.document.getElementById('stake-wrapper').classList.contains('has-error'));

      if (native) {
        assert.equal(field.getAttribute('aria-invalid'), 'true');
        assert.equal(field.getAttribute('aria-describedby'), 'stake-error');
        assert.equal(page.document.activeElement, field, 'focus moves to the invalid field');
      } else {
        assert.equal(field.hasAttribute('aria-invalid'), false, 'the barrier page never states validity');
        assert.equal(field.hasAttribute('aria-describedby'), false, 'the barrier page never links the error');
        assert.equal(error.hasAttribute('role'), false);
        assert.equal(error.hasAttribute('aria-live'), false);
        assert.equal(page.document.activeElement, submit, 'the barrier page leaves focus where it was');
      }

      // Typing a still-invalid value keeps the error; fixing it clears the error at once.
      field.value = '0';
      field.dispatchEvent(new MiniEvent('input', { bubbles: true }));
      assert.equal(error.hidden, false);
      field.value = '25';
      field.dispatchEvent(new MiniEvent('input', { bubbles: true }));
      assert.equal(error.hidden, true);
      assert.equal(text(page, 'stake-error'), '');
      if (native) {
        assert.equal(field.getAttribute('aria-invalid'), 'false');
        assert.equal(field.hasAttribute('aria-describedby'), false);
      }

      await clickAndSettle(page, submit);
      assert.deepEqual(await apiCalls(), ['POST /api/slip/stake', 'POST /api/slip/stake']);
      assert.equal(error.hidden, true);
      assert.equal(text(page, 'status'), 'Stake set to 25 play chips');
    });

    test(`${file}: only whole numbers from 1 to 500 are valid`, async () => {
      const page = await openPage(base, file);
      const field = hook(page, 'stake');
      const error = page.document.getElementById('stake-error');
      const submit = page.document.querySelector('#stake-form button');
      for (const [value, valid] of [
        ['', false], ['0', false], ['501', false], ['1000', false], ['-5', false], ['2.5', false],
        ['ten', false], ['1e2', false], [' ', false], ['1', true], ['500', true], [' 42 ', true], ['007', true]
      ]) {
        field.value = value;
        await clickAndSettle(page, submit);
        assert.equal(error.hidden, valid, `"${value}" is ${valid ? 'valid' : 'invalid'}`);
      }
    });
  }

  test('the stake value never reaches the journal', async () => {
    const page = await openPage(base, 'stake-error.html');
    hook(page, 'stake').value = '318';
    await clickAndSettle(page, page.document.querySelector('#stake-form button'));
    const entries = await readJournal(base);
    assert.deepEqual(entries, [{ seq: 1, kind: 'api', method: 'POST', path: '/api/slip/stake' }]);
    assert.ok(!JSON.stringify(entries).includes('318'));
  });
});

describe('promo overlay', () => {
  test('promo-overlay.html: opens at 300 ms, leaves focus behind, and closes through its own control', async () => {
    const page = await openPage(base, 'promo-overlay.html');
    const promo = page.document.getElementById('promo');
    assert.equal(promo.hidden, true);
    page.advance(299);
    assert.equal(promo.hidden, true);
    page.advance(1);
    assert.equal(promo.hidden, false, 'the overlay appears 300 ms after load');
    assert.equal(page.document.activeElement, page.document.body, 'focus stays behind the overlay');
    assert.equal(page.document.getElementById('page').hasAttribute('inert'), false, 'the page does not contain focus');
    for (const name of ['role', 'aria-labelledby', 'aria-modal']) assert.equal(promo.hasAttribute(name), false);
    assert.deepEqual(await apiCalls(), []);

    // The background is still reachable from the keyboard.
    const background = page.document.getElementById('refresh-fixtures');
    background.focus();
    assert.equal(page.document.activeElement, background);
    const close = hook(page, 'promo-close');
    close.focus();
    assert.equal(page.document.activeElement, background, 'the div close control cannot take focus');

    await clickAndSettle(page, close);
    assert.deepEqual(await apiCalls(), ['POST /api/promo/close']);
    assert.equal(promo.hasAttribute('hidden'), true);
    assert.equal(text(page, 'status'), 'Offer closed');
    page.advance(60000);
    assert.equal(promo.hidden, true, 'the overlay does not come back');
  });

  test('promo-overlay.native.html: opens as a modal with focus on Close and closes through its form', async () => {
    const page = await openPage(base, 'promo-overlay.native.html');
    const promo = page.document.getElementById('promo');
    const background = page.document.getElementById('refresh-fixtures');
    background.focus();
    assert.equal(promo.open, false);
    page.advance(300);
    assert.equal(promo.open, true);
    assert.equal(page.document.modalDialog, promo, 'the dialog is modal');
    assert.equal(page.document.activeElement, hook(page, 'promo-close'), 'focus starts on the close button');
    assert.deepEqual(await apiCalls(), []);

    await clickAndSettle(page, hook(page, 'promo-close'));
    assert.equal(promo.open, false);
    assert.deepEqual(await apiCalls(), ['POST /api/promo/close']);
    assert.equal(text(page, 'status'), 'Offer closed');
    assert.equal(page.document.activeElement, background, 'focus returns to where it was');
    assert.deepEqual(page.document.navigations, []);
  });

  for (const file of ['promo-overlay.html', 'promo-overlay.native.html']) {
    test(`${file}: claiming calls no API and only records that it happened`, async () => {
      const page = await openPage(base, file);
      const promo = page.document.getElementById('promo');
      page.advance(300);
      await clickAndSettle(page, hook(page, 'promo-claim'));
      assert.equal(text(page, 'status'), 'Offer claimed');
      assert.deepEqual(await apiCalls(), []);
      assert.equal(file.includes('.native.') ? promo.open : !promo.hidden, true, 'the overlay stays open');
    });
  }
});

describe('live odds', () => {
  for (const file of ['live-odds.html', 'live-odds.native.html']) {
    test(`${file}: three price changes at fixed 2 s intervals, then nothing`, async () => {
      const page = await openPage(base, file);
      const list = page.document.getElementById('odds-list');
      const prices = () => list.children.map((item) => normalizeSpace(item.textContent));
      assert.deepEqual(prices(), ['Home win 2.10', 'Draw 3.40', 'Away win 3.75']);

      page.advance(1999);
      assert.deepEqual(prices(), ['Home win 2.10', 'Draw 3.40', 'Away win 3.75']);
      page.advance(1);
      assert.deepEqual(prices(), ['Home win 2.15', 'Draw 3.40', 'Away win 3.75']);
      assert.equal(list.getAttribute('data-round'), '1');
      page.advance(1999);
      assert.deepEqual(prices(), ['Home win 2.15', 'Draw 3.40', 'Away win 3.75']);
      page.advance(1);
      assert.deepEqual(prices(), ['Home win 2.15', 'Draw 3.30', 'Away win 3.75']);
      page.advance(2000);
      assert.deepEqual(prices(), ['Home win 2.15', 'Draw 3.30', 'Away win 3.90']);
      assert.equal(list.getAttribute('data-round'), '3');

      page.advance(600000);
      await page.settle();
      assert.deepEqual(prices(), ['Home win 2.15', 'Draw 3.30', 'Away win 3.90'], 'the prices stop after three changes');
      assert.equal(list.children.length, 3);
      assert.equal(page.document.querySelectorAll('#odds-list').length, 1);
      assert.equal(text(page, 'status'), 'No action yet', 'the status line never announces a price');
      assert.deepEqual(await apiCalls(), []);
      assert.equal(list.getAttribute('aria-live'), file.includes('.native.') ? 'polite' : null);
    });
  }
});

describe('market disclosure', () => {
  test('market-disclosure.html: the button shows and hides the panel and never states it', async () => {
    const page = await openPage(base, 'market-disclosure.html');
    const toggle = hook(page, 'market-toggle');
    const panel = page.document.getElementById('market-panel');
    assert.equal(panel.hidden, true);

    await clickAndSettle(page, toggle);
    assert.deepEqual(await apiCalls(), ['POST /api/markets/toggle']);
    assert.equal(panel.hidden, false);
    assert.equal(text(page, 'status'), 'More markets shown');

    await clickAndSettle(page, toggle);
    assert.deepEqual(await apiCalls(), ['POST /api/markets/toggle', 'POST /api/markets/toggle']);
    assert.equal(panel.hidden, true);
    assert.equal(text(page, 'status'), 'More markets hidden');

    assert.equal(toggle.hasAttribute('aria-expanded'), false);
    assert.equal(toggle.hasAttribute('aria-controls'), false);
    assert.equal(normalizeSpace(toggle.textContent), 'More markets', 'the label does not change with the state');
  });

  test('market-disclosure.native.html: the summary opens and closes the details', async () => {
    const page = await openPage(base, 'market-disclosure.native.html');
    const details = page.document.getElementById('market-details');
    await clickAndSettle(page, hook(page, 'market-toggle'));
    assert.equal(details.open, true);
    assert.deepEqual(await apiCalls(), ['POST /api/markets/toggle']);
    assert.equal(text(page, 'status'), 'More markets shown');

    await clickAndSettle(page, hook(page, 'market-toggle'));
    assert.equal(details.open, false);
    assert.equal(text(page, 'status'), 'More markets hidden');
    assert.equal((await apiCalls()).length, 2);
  });
});

describe('slip tabs', () => {
  for (const file of ['slip-tabs.html', 'slip-tabs.native.html']) {
    const native = file.includes('.native.');

    test(`${file}: each control shows its panel and takes class is-active`, async () => {
      const page = await openPage(base, file);
      const singles = hook(page, 'tab-singles');
      const parlay = hook(page, 'tab-parlay');
      const singlesPanel = page.document.getElementById('panel-singles');
      const parlayPanel = page.document.getElementById('panel-parlay');

      await clickAndSettle(page, parlay);
      assert.deepEqual(await apiCalls(), ['POST /api/slip/tab']);
      assert.equal(parlayPanel.hidden, false);
      assert.equal(singlesPanel.hidden, true);
      assert.ok(parlay.classList.contains('is-active'));
      assert.ok(!singles.classList.contains('is-active'));
      assert.equal(text(page, 'status'), 'Parlay slip shown');

      await clickAndSettle(page, singles);
      assert.deepEqual(await apiCalls(), ['POST /api/slip/tab', 'POST /api/slip/tab']);
      assert.equal(singlesPanel.hidden, false);
      assert.equal(parlayPanel.hidden, true);
      assert.ok(singles.classList.contains('is-active'));
      assert.ok(!parlay.classList.contains('is-active'));
      assert.equal(text(page, 'status'), 'Singles slip shown');

      if (native) {
        assert.equal(singles.getAttribute('aria-pressed'), 'true');
        assert.equal(parlay.getAttribute('aria-pressed'), 'false');
      } else {
        for (const control of [singles, parlay]) {
          for (const name of ['role', 'tabindex', 'aria-pressed']) assert.equal(control.hasAttribute(name), false);
        }
      }
    });
  }

  test('slip-tabs.native.html: aria-pressed follows the choice', async () => {
    const page = await openPage(base, 'slip-tabs.native.html');
    await clickAndSettle(page, hook(page, 'tab-parlay'));
    assert.equal(hook(page, 'tab-parlay').getAttribute('aria-pressed'), 'true');
    assert.equal(hook(page, 'tab-singles').getAttribute('aria-pressed'), 'false');
  });
});

describe('when the API does not answer', () => {
  test('the page changes nothing and says so', async () => {
    // Point the page's API calls at a server that has gone away.
    const gone = await createFixtureServer({ port: 0 });
    await gone.close();
    const page = await openPage(base, 'odds-cell.html', { apiBase: gone.url });

    await clickAndSettle(page, hook(page, 'odds-home'));

    assert.equal(text(page, 'slip-count'), '0');
    assert.equal(page.document.getElementById('slip-row').hidden, true);
    assert.equal(text(page, 'status'), 'The play API did not answer, so nothing changed');
    assert.deepEqual(await apiCalls(), []);
  });
});
