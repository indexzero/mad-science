// Fixture catalog for the mock sportsbook. This is the single list the server
// index, the health endpoint, and the tests read. Everything named here is
// invented for this harness; all money is play money.

export const DEFAULT_PORT = 41731;
export const HOST = '127.0.0.1';
export const BRAND = 'Quillmarsh Play Sportsbook';

// outcome: what the declarative core is expected to report for the fixture's
// rules once the page has settled.
//   applied   - the rules repair the page
//   drift     - the selector count changes after load; nothing stays applied
//   skipped   - the author already supplied the semantics; nothing is applied
//   unmatched - no rule is in scope; the page is left untouched
//   userscript - no rule is in scope; a site script repairs the page
export const FIXTURES = Object.freeze([
  {
    number: 1,
    name: 'odds-cell',
    title: 'Odds cell',
    barrier: 'The price control is a div with a click handler and no role, name, or tabindex.',
    effect: 'POST /api/slip/add; #slip-count becomes 1.',
    pages: ['odds-cell.html', 'odds-cell.native.html'],
    hooks: ['odds-home'],
    rules: ['fixture-odds-cell'],
    outcome: 'applied',
    wcag: ['2.1.1 Keyboard', '4.1.2 Name, Role, Value', '2.5.3 Label in Name']
  },
  {
    number: 2,
    name: 'remove-icon',
    title: 'Remove icon',
    barrier: 'A real button holds only a decorative icon and has no accessible name.',
    effect: 'POST /api/slip/remove; #slip-count becomes 0.',
    pages: ['remove-icon.html', 'remove-icon.native.html'],
    hooks: ['remove-selection'],
    rules: ['fixture-remove-icon'],
    outcome: 'applied',
    wcag: ['1.1.1 Non-text Content', '4.1.2 Name, Role, Value']
  },
  {
    number: 3,
    name: 'stake-field',
    title: 'Stake field',
    barrier: 'A text field has placeholder text and no label of any kind.',
    effect: 'None. Name and role only.',
    pages: ['stake-field.html', 'stake-field.native.html'],
    hooks: ['stake'],
    rules: ['fixture-stake-field'],
    outcome: 'applied',
    wcag: ['1.3.1 Info and Relationships', '3.3.2 Labels or Instructions', '4.1.2 Name, Role, Value', '2.5.3 Label in Name']
  },
  {
    number: 4,
    name: 'stake-error',
    title: 'Stake error',
    barrier: 'After an invalid stake is submitted a visible error appears, but it is not associated with the field and not announced.',
    effect: 'POST /api/slip/stake; #stake-error is shown.',
    pages: ['stake-error.html', 'stake-error.native.html'],
    hooks: ['stake'],
    rules: ['fixture-stake-error-field', 'fixture-stake-error-message'],
    outcome: 'applied',
    wcag: ['1.3.1 Info and Relationships', '3.3.1 Error Identification', '4.1.2 Name, Role, Value', '4.1.3 Status Messages']
  },
  {
    number: 5,
    name: 'promo-overlay',
    title: 'Promo overlay',
    barrier: 'An overlay opens 300 ms after load as a plain div: no dialog role or name, no focus handling, and a div close control with no role or name.',
    effect: 'POST /api/promo/close; #promo gets the hidden attribute.',
    pages: ['promo-overlay.html', 'promo-overlay.native.html'],
    hooks: ['promo-close', 'promo-claim'],
    rules: ['fixture-promo-dialog', 'fixture-promo-close'],
    outcome: 'applied',
    wcag: ['1.3.2 Meaningful Sequence', '2.1.1 Keyboard', '2.4.3 Focus Order', '2.4.11 Focus Not Obscured (Minimum)', '4.1.2 Name, Role, Value']
  },
  {
    number: 6,
    name: 'live-odds',
    title: 'Live odds',
    barrier: 'A list of prices changes three times at fixed 2 s intervals with no live region.',
    effect: 'None. The change must be announced.',
    pages: ['live-odds.html', 'live-odds.native.html'],
    hooks: [],
    rules: ['fixture-live-odds'],
    outcome: 'applied',
    wcag: ['4.1.3 Status Messages']
  },
  {
    number: 7,
    name: 'market-disclosure',
    title: 'Market disclosure',
    barrier: 'A real button shows and hides a panel but never exposes aria-expanded or aria-controls.',
    effect: 'POST /api/markets/toggle; #market-panel toggles its hidden attribute.',
    pages: ['market-disclosure.html', 'market-disclosure.native.html'],
    hooks: ['market-toggle'],
    rules: ['fixture-market-disclosure'],
    outcome: 'applied',
    wcag: ['4.1.2 Name, Role, Value']
  },
  {
    number: 8,
    name: 'slip-tabs',
    title: 'Slip tabs',
    barrier: 'Two div controls switch a panel with no role, name, state, or keyboard reach.',
    effect: 'POST /api/slip/tab; the chosen panel is shown and its control gets class is-active.',
    pages: ['slip-tabs.html', 'slip-tabs.native.html'],
    hooks: ['tab-singles', 'tab-parlay'],
    rules: ['fixture-slip-tabs-singles', 'fixture-slip-tabs-parlay'],
    outcome: 'applied',
    wcag: ['1.3.1 Info and Relationships', '2.1.1 Keyboard', '4.1.2 Name, Role, Value']
  },
  {
    number: 9,
    name: 'drift',
    title: 'Drift',
    barrier: 'The fixture 1 control, plus a second element matching the same selector inserted 500 ms after load.',
    effect: 'None expected from the repair; the core reports drift.',
    pages: ['drift.html'],
    hooks: ['odds-home'],
    rules: ['fixture-drift'],
    outcome: 'drift',
    wcag: ['2.1.1 Keyboard', '4.1.2 Name, Role, Value']
  },
  {
    number: 10,
    name: 'unmatched',
    title: 'Unmatched',
    barrier: 'None. A correct page that no rule targets.',
    effect: 'Must be unchanged.',
    pages: ['unmatched.html'],
    hooks: ['odds-home'],
    rules: [],
    outcome: 'unmatched',
    wcag: []
  },
  {
    number: 11,
    name: 'author-correct',
    title: 'Author-correct',
    barrier: 'None. The author already supplied a truthful role, name, and tabindex on a div control.',
    effect: 'Must be unchanged; the core reports skipped and the click still works.',
    pages: ['author-correct.html'],
    hooks: ['odds-home'],
    rules: ['fixture-author-correct'],
    outcome: 'skipped',
    wcag: ['4.1.2 Name, Role, Value']
  },
  {
    number: 12,
    name: 'odds-grid',
    title: 'Odds grid',
    barrier: 'Twelve price controls are named by price alone, in a board with no table structure, so nothing says which side or which market a price belongs to.',
    effect: 'POST /api/slip/add or /api/slip/remove; the pressed state of the control and #slip-count change.',
    pages: ['odds-grid.html', 'odds-grid.native.html'],
    hooks: ['cell-0', 'cell-1', 'cell-2', 'cell-3', 'cell-4', 'cell-5', 'cell-6', 'cell-7', 'cell-8', 'cell-9', 'cell-10', 'cell-11'],
    rules: [],
    outcome: 'userscript',
    wcag: ['1.3.1 Info and Relationships', '2.4.6 Headings and Labels', '4.1.2 Name, Role, Value', '2.5.3 Label in Name']
  }
]);

export const PAGE_FILES = Object.freeze(FIXTURES.flatMap((fixture) => fixture.pages));

export const API_PATHS = Object.freeze([
  '/api/slip/add',
  '/api/slip/remove',
  '/api/slip/stake',
  '/api/slip/tab',
  '/api/markets/toggle',
  '/api/promo/close'
]);
