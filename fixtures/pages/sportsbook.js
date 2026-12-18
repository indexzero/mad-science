/*
 * Quillmarsh Play Sportsbook: shared fixture behaviour.
 *
 * An invented sportsbook for accessibility testing. Play money only.
 * Classic script, no dependency, no build step.
 *
 * Every action first calls the mock API with fetch and only then updates the
 * page. Timed behaviour uses the fixed delays below. Nothing here reads a
 * clock or uses randomness, so every load behaves the same way.
 *
 * The page picks its behaviour from <body data-fixture="..."> and, where a
 * fixture has two pages, <body data-variant="barrier|native">.
 */
(function () {
  'use strict';

  const PROMO_DELAY_MS = 300;
  const DRIFT_DELAY_MS = 500;
  const LIVE_ODDS_INTERVAL_MS = 2000;
  const ODDS_GRID_UPDATE_MS = 2000;
  const LIVE_ODDS_CHANGES = [
    { index: 0, name: 'Home win', price: '2.15' },
    { index: 1, name: 'Draw', price: '3.30' },
    { index: 2, name: 'Away win', price: '3.90' }
  ];
  const STAKE_MIN = 1;
  const STAKE_MAX = 500;
  const STAKE_ERROR_TEXT = 'Error: Enter a whole number of play chips from 1 to 500.';

  const byId = (id) => document.getElementById(id);
  const hook = (name) => document.querySelector('[data-testid="' + name + '"]');

  function setStatus(text) {
    const status = byId('status');
    if (status) status.textContent = text;
  }

  // Calls the mock API, then runs `update`. If the API does not answer with
  // success the page is left as it was.
  function act(path, payload, update) {
    return fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }).then((response) => {
      if (!response.ok) throw new Error('play API answered ' + response.status);
    }).then(update, () => {
      setStatus('The play API did not answer, so nothing changed');
    });
  }

  // Fixtures 1, 9, 10 and 11: add the Home win selection to the slip.
  function wireAddSelection(control) {
    control.addEventListener('click', () => {
      act('/api/slip/add', { selection: 'home-win', price: '2.10' }, () => {
        byId('slip-count').textContent = '1';
        byId('slip-empty').hidden = true;
        byId('slip-row').hidden = false;
        setStatus('Added Home win at 2.10 to the slip');
      });
    });
  }

  // Fixture 11: the author's own keyboard support for a div with role="button".
  // Enter acts on keydown and Space on keyup, as a native button does.
  function wireAuthorKeyboard(control) {
    const plainKey = (event) =>
      event.target === control && !event.altKey && !event.ctrlKey && !event.metaKey && !event.isComposing;
    control.addEventListener('keydown', (event) => {
      if (!plainKey(event)) return;
      if (event.key === 'Enter') control.click();
      if (event.key === ' ') event.preventDefault();
    });
    control.addEventListener('keyup', (event) => {
      if (plainKey(event) && event.key === ' ') control.click();
    });
  }

  // Fixture 9: a second element matching the same hook arrives late.
  function insertLateDuplicate() {
    const name = document.createElement('span');
    name.className = 'outcome-name';
    name.textContent = 'Home win';

    const cell = document.createElement('div');
    cell.className = 'price-cell';
    cell.id = 'odds-home-2';
    cell.setAttribute('data-testid', 'odds-home');
    cell.textContent = '2.10';
    wireAddSelection(cell);

    byId('popular-slot').append(name, cell);
    byId('popular').hidden = false;
  }

  // Fixture 2: remove the selection from the slip.
  function initRemoveIcon() {
    const control = hook('remove-selection');
    control.addEventListener('click', () => {
      act('/api/slip/remove', { selection: 'home-win' }, () => {
        const hadFocus = document.activeElement === control;
        byId('slip-count').textContent = '0';
        byId('slip-row').hidden = true;
        byId('slip-empty').hidden = false;
        setStatus('Removed Home win at 2.10 from the slip');
        // The control is now hidden, so keep keyboard focus on the slip.
        if (hadFocus) byId('slip-heading').focus();
      });
    });
  }

  // Fixture 4: submit a stake and show an error when it is not valid.
  function stakeIsValid(raw) {
    const text = raw.trim();
    if (!/^[0-9]{1,3}$/.test(text)) return false;
    const amount = Number(text);
    return amount >= STAKE_MIN && amount <= STAKE_MAX;
  }

  function initStakeError(native) {
    const form = byId('stake-form');
    const field = hook('stake');
    const wrapper = byId('stake-wrapper');
    const error = byId('stake-error');
    const errorText = byId('stake-error-text');

    const showError = (invalid) => {
      errorText.textContent = invalid ? STAKE_ERROR_TEXT : '';
      error.hidden = !invalid;
      wrapper.classList.toggle('has-error', invalid);
      if (!native) return;
      // The native page exposes the state and links the message only while
      // the field is invalid.
      field.setAttribute('aria-invalid', invalid ? 'true' : 'false');
      if (invalid) field.setAttribute('aria-describedby', 'stake-error');
      else field.removeAttribute('aria-describedby');
    };

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const raw = field.value;
      act('/api/slip/stake', { stake: raw }, () => {
        const valid = stakeIsValid(raw);
        showError(!valid);
        setStatus(valid ? 'Stake set to ' + Number(raw.trim()) + ' play chips' : 'Stake not set');
        // The native page sends focus to the invalid field so its error is read.
        if (!valid && native) field.focus();
      });
    });

    // Clear the error as soon as the value is fixed; never raise one while typing.
    field.addEventListener('input', () => {
      if (!error.hidden && stakeIsValid(field.value)) showError(false);
    });
  }

  // Fixture 5: a promotional overlay that opens after a fixed delay.
  function initPromo(native) {
    const promo = byId('promo');
    const closeOffer = (update) => act('/api/promo/close', { offer: 'double-chips-weekend' }, update);

    // Claiming calls no API. It only records that it happened.
    hook('promo-claim').addEventListener('click', () => setStatus('Offer claimed'));
    byId('refresh-fixtures').addEventListener('click', () => setStatus('Fixture list refreshed'));

    if (native) {
      // The dialog closes itself through its form or the Escape key.
      promo.addEventListener('close', () => {
        closeOffer(() => setStatus('Offer closed'));
      });
      setTimeout(() => promo.showModal(), PROMO_DELAY_MS);
      return;
    }

    hook('promo-close').addEventListener('click', () => {
      closeOffer(() => {
        promo.hidden = true;
        setStatus('Offer closed');
      });
    });
    setTimeout(() => {
      promo.hidden = false;
    }, PROMO_DELAY_MS);
  }

  // Fixture 6: three price changes, one every two seconds. Each change swaps
  // in a whole new list item, so the changed outcome and price arrive together.
  function initLiveOdds() {
    const list = byId('odds-list');
    let round = 0;

    const applyChange = () => {
      const change = LIVE_ODDS_CHANGES[round];
      const name = document.createElement('span');
      name.className = 'outcome-name';
      name.textContent = change.name;
      const price = document.createElement('span');
      price.className = 'price';
      price.textContent = change.price;
      const item = document.createElement('li');
      item.append(name, ' ', price);
      list.children[change.index].replaceWith(item);

      round += 1;
      list.setAttribute('data-round', String(round));
      if (round < LIVE_ODDS_CHANGES.length) setTimeout(applyChange, LIVE_ODDS_INTERVAL_MS);
    };

    setTimeout(applyChange, LIVE_ODDS_INTERVAL_MS);
  }

  // Fixture 7: show and hide the extra markets.
  function initDisclosure(native) {
    const say = (open) => setStatus(open ? 'More markets shown' : 'More markets hidden');

    if (native) {
      const details = byId('market-details');
      details.addEventListener('toggle', () => {
        const open = details.open;
        act('/api/markets/toggle', { open: open }, () => say(open));
      });
      return;
    }

    const toggle = hook('market-toggle');
    const panel = byId('market-panel');
    toggle.addEventListener('click', () => {
      act('/api/markets/toggle', { open: panel.hidden }, () => {
        panel.hidden = !panel.hidden;
        toggle.classList.toggle('is-open', !panel.hidden);
        say(!panel.hidden);
      });
    });
  }

  // Fixture 8: switch between the Singles and Parlay slips.
  function initSlipTabs(native) {
    const options = [
      { label: 'Singles', control: hook('tab-singles'), panel: byId('panel-singles') },
      { label: 'Parlay', control: hook('tab-parlay'), panel: byId('panel-parlay') }
    ];

    const choose = (chosen) => {
      options.forEach((option) => {
        const active = option === chosen;
        option.panel.hidden = !active;
        option.control.classList.toggle('is-active', active);
        if (native) option.control.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      setStatus(chosen.label + ' slip shown');
    };

    options.forEach((option) => {
      option.control.addEventListener('click', () => {
        act('/api/slip/tab', { tab: option.label.toLowerCase() }, () => choose(option));
      });
    });
  }

  // Fixture 12: a board of price toggles. Each one adds its selection to the
  // slip or takes it back, and one price changes once after a fixed delay.
  function initOddsGrid() {
    const toggles = Array.from(document.querySelectorAll('.price-toggle'));
    let count = 0;
    toggles.forEach((toggle) => {
      toggle.addEventListener('click', () => {
        const pressed = toggle.getAttribute('aria-pressed') === 'true';
        act(pressed ? '/api/slip/remove' : '/api/slip/add', { selection: toggle.id }, () => {
          toggle.setAttribute('aria-pressed', pressed ? 'false' : 'true');
          count += pressed ? -1 : 1;
          byId('slip-count').textContent = String(count);
          setStatus(pressed ? 'Removed a selection from the slip' : 'Added a selection to the slip');
        });
      });
    });
    const updateOnePrice = () => {
      const cell = byId('cell-2');
      const odds = cell && cell.querySelector('.odds');
      if (odds) odds.textContent = '2.45';
    };
    setTimeout(updateOnePrice, ODDS_GRID_UPDATE_MS);
  }

  const fixtures = {
    'odds-cell': () => wireAddSelection(hook('odds-home')),
    'remove-icon': initRemoveIcon,
    'stake-field': () => {},
    'stake-error': initStakeError,
    'promo-overlay': initPromo,
    'live-odds': initLiveOdds,
    'market-disclosure': initDisclosure,
    'slip-tabs': initSlipTabs,
    'drift': () => {
      wireAddSelection(hook('odds-home'));
      setTimeout(insertLateDuplicate, DRIFT_DELAY_MS);
    },
    'unmatched': () => wireAddSelection(hook('odds-home')),
    'author-correct': () => {
      const control = hook('odds-home');
      wireAddSelection(control);
      wireAuthorKeyboard(control);
    },
    'odds-grid': initOddsGrid
  };

  const name = document.body.dataset.fixture;
  if (Object.prototype.hasOwnProperty.call(fixtures, name)) {
    fixtures[name](document.body.dataset.variant === 'native');
  }
})();
