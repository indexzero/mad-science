// Accessibility-tree checks for the fixture pages.
//
// The action matrix asks one question of each fixture: did the control do
// its job. These checks ask the others a keyboard or VoiceOver user depends
// on: is the control named, does it report its state, is an error tied to
// its field and announced, does a modal take focus and give it back, is a
// changing region live, and does a page no rule targets stay as it was.
//
// Everything here reads a tree captured by the probe (`A11yProbe observe`).
// The tree helpers are pure. A scenario gets a small context from its
// runner and returns a list of checks; it never talks to a browser itself.

export const DIALOG_SUBROLES = new Set(['AXApplicationDialog', 'AXApplicationAlertDialog', 'AXDialog']);
const CONTROL_ROLES = new Set([
  'AXButton', 'AXLink', 'AXCheckBox', 'AXRadioButton', 'AXPopUpButton', 'AXTextField', 'AXTextArea', 'AXComboBox',
]);

export const nameOf = (node) => (node?.label || node?.title || '').trim();

// Depth-first, in page order. `visit` gets the node, its child-index path,
// and its ancestors from the root down.
export function walk(tree, visit, path = [], ancestors = []) {
  if (!tree) return;
  visit(tree, path, ancestors);
  (tree.children ?? []).forEach((child, index) => walk(child, visit, [...path, index], [...ancestors, tree]));
}

export function findAll(tree, predicate) {
  const found = [];
  walk(tree, (node, path, ancestors) => {
    if (predicate(node, ancestors)) found.push({ node, path, ancestors });
  });
  return found;
}

export const find = (tree, predicate) => findAll(tree, predicate)[0] ?? null;

// The first node with this DOM id. A table lists a cell under its row and
// again under its column; the row comes first.
export const byId = (tree, id) => find(tree, (node) => node.domIdentifier === id);

// Every name and every piece of static text under a node, in page order.
export function textOf(node) {
  const parts = [];
  walk(node, (inner) => {
    for (const value of [inner.label, inner.title, inner.text]) {
      const trimmed = (value ?? '').trim();
      if (trimmed && !parts.includes(trimmed)) parts.push(trimmed);
    }
  });
  return parts.join(' ');
}

// Every piece of text in the tree, leaving out one subtree by DOM id (the
// status line changes on every action and would hide what else changed).
export function textSet(tree, exceptId = null) {
  const texts = new Set();
  (function visit(node) {
    if (!node || (exceptId !== null && node.domIdentifier === exceptId)) return;
    for (const value of [node.label, node.title, node.text]) {
      const trimmed = (value ?? '').trim();
      if (trimmed) texts.add(trimmed);
    }
    (node.children ?? []).forEach(visit);
  })(tree);
  return texts;
}

// Text that is in the second tree and was not in the first.
export const newText = (before, after, exceptId = 'status') => {
  const had = textSet(before, exceptId);
  return [...textSet(after, exceptId)].filter((text) => !had.has(text));
};

// The deepest node that reports keyboard focus, never the web area itself.
export function focusedNode(tree) {
  const focused = findAll(tree, (node) => node.focused === true && node.role !== 'AXWebArea');
  return focused.length > 0 ? focused[focused.length - 1] : null;
}

export const isInside = (innerPath, outerPath) =>
  innerPath.length >= outerPath.length && outerPath.every((index, position) => innerPath[position] === index);

// A toggle or tab that is on: pressed, checked, or selected.
export const isOn = (node) => node?.checked === '1' || node?.selected === true;
export const isOff = (node) => node?.checked === '0' || (node?.checked === undefined && node?.selected === false);

// The politeness of the live region a node is in, its own or an ancestor's.
export function liveOf(found) {
  if (!found) return null;
  for (const node of [found.node, ...[...found.ancestors].reverse()]) {
    if (node.live && node.live !== 'off') return node.live;
    if (node.subrole === 'AXApplicationAlert') return 'assertive';
    if (node.subrole === 'AXApplicationStatus' || node.subrole === 'AXApplicationLog') return 'polite';
  }
  return null;
}

export const dialogs = (tree) => findAll(tree, (node) => DIALOG_SUBROLES.has(node.subrole ?? '') || node.role === 'AXDialog')
  // A dialog with no size on screen is not open.
  .filter(({ node }) => !node.frame || (node.frame.width >= 24 && node.frame.height >= 24));

export const controlsOutside = (tree, outerPath) =>
  findAll(tree, (node) => CONTROL_ROLES.has(node.role)).filter(({ path }) => !isInside(path, outerPath));

export function check(name, pass, detail = '') {
  return { check: name, pass: pass === true, detail: String(detail ?? '') };
}

// What a named, operable control must expose.
function controlChecks(found, role, expectedName) {
  const node = found?.node;
  const roles = Array.isArray(role) ? role : [role];
  const out = [
    check('the control is exposed as an element', !!node),
    check(`its role is ${roles.join(' or ')}`, !!node && roles.includes(node.role), node?.role),
    check('it has an accessible name', nameOf(node) !== '', nameOf(node)),
  ];
  if (expectedName !== null && expectedName !== undefined) {
    out.push(check('the name is the one the rule declares', nameOf(node) === expectedName, `${nameOf(node)} / ${expectedName}`));
  }
  return out;
}

const pressable = (found) => check('it offers a press action', found?.node.actions?.includes('AXPress') === true);

// Each scenario names its fixture, the page variants it applies to, and
// what it checks. `c` is the runner's context:
//   c.variant            'native' or 'repaired'
//   c.capture()          the page's tree, as the probe sees it now
//   c.ruleName(id)       the name a fixture rule declares, or null
//   c.click(id, cls)     a trusted pointer click on the element with that DOM id
//   c.press(id, cls)     AXPress on it
//   c.tabTo(id)          Tab until it holds focus
//   c.type(id, digits)   type digits into the focused field
//   c.key(id, cls, key)  Return or Space on the focused element
//   c.sleep(ms)
// An action returns { ok, error }. A scenario that cannot act says so in a
// failed check; it does not throw.
export const SCENARIOS = [
  {
    fixture: 'odds-cell',
    variants: ['native', 'repaired'],
    about: 'name, role, and action of a selection control',
    async run(c) {
      const control = byId(await c.capture(), 'odds-home');
      const expected = c.variant === 'repaired' ? c.ruleName('fixture-odds-cell') : null;
      return [...controlChecks(control, 'AXButton', expected), pressable(control)];
    },
  },
  {
    fixture: 'remove-icon',
    variants: ['native', 'repaired'],
    about: 'name of an icon-only control',
    async run(c) {
      const control = byId(await c.capture(), 'remove-selection');
      const expected = c.variant === 'repaired' ? c.ruleName('fixture-remove-icon') : null;
      return [...controlChecks(control, 'AXButton', expected), pressable(control)];
    },
  },
  {
    fixture: 'stake-field',
    variants: ['native', 'repaired'],
    about: 'programmatic label of a text field',
    async run(c) {
      const field = byId(await c.capture(), 'stake');
      const expected = c.variant === 'repaired' ? c.ruleName('fixture-stake-field') : null;
      return controlChecks(field, 'AXTextField', expected);
    },
  },
  {
    fixture: 'stake-error',
    variants: ['native', 'repaired'],
    about: 'a validation error is tied to its field and announced',
    async run(c) {
      const before = await c.capture();
      const field = byId(before, 'stake');
      const out = [
        ...controlChecks(field, 'AXTextField', null),
        check('the field does not report invalid before any entry', field?.node.invalid !== 'true', field?.node.invalid),
        check('no error text is exposed before any entry', textOf(byId(before, 'stake-error')?.node) === ''),
      ];
      // An out-of-range stake, submitted with Return, as a keyboard user would.
      const reach = await c.tabTo('stake');
      const typed = reach.ok ? await c.type('stake', '0') : reach;
      const sent = typed.ok ? await c.key('stake', 'enter-stake', 'return') : typed;
      out.push(check('a keyboard user can reach the field, type, and submit', sent.ok === true, sent.error));
      if (!sent.ok) return out;
      await c.sleep(900);
      const after = await c.capture();
      const invalid = byId(after, 'stake');
      const error = byId(after, 'stake-error');
      // An engine may give the error paragraph no node of its own. Its text
      // is then loose text that was not on the page before.
      const appeared = newText(before, after);
      const errorText = textOf(error?.node) || appeared.join(' ');
      const description = (invalid?.node.help ?? '').trim();
      const focusOnField = focusedNode(after)?.node.domIdentifier === 'stake';
      return [
        ...out,
        check('the field reports invalid', invalid?.node.invalid === 'true', invalid?.node.invalid),
        check('the error text is exposed', errorText !== ''),
        check('the error is the field\'s description', description !== '' && errorText.includes(description.slice(0, 12)),
          description === '' ? 'the field exposes no description' : ''),
        // Two honest ways to be heard: an alert, or the description of the
        // field that focus has just been moved to.
        check('the error is announced: an alert, or the description of the field that took focus',
          liveOf(error) !== null || (focusOnField && description !== ''), liveOf(error) ?? ''),
        check('focus is on the field, where the correction is made', focusOnField, focusedNode(after)?.node.domIdentifier),
      ];
    },
  },
  {
    fixture: 'promo-overlay',
    variants: ['native', 'repaired'],
    about: 'a modal takes focus, holds the page behind it inert, and gives focus back',
    async run(c) {
      await c.sleep(900);
      const open = await c.capture();
      const dialog = dialogs(open)[0] ?? null;
      const close = byId(open, 'promo-close');
      const focus = focusedNode(open);
      const out = [
        check('the overlay is exposed as a dialog', !!dialog, dialog?.node.subrole),
        check('the dialog has a name', nameOf(dialog?.node) !== '', nameOf(dialog?.node)),
        ...(c.variant === 'repaired'
          ? [check('the name is the one the rule declares', nameOf(dialog?.node) === c.ruleName('fixture-promo-dialog'))]
          : []),
        ...controlChecks(close, 'AXButton', c.variant === 'repaired' ? c.ruleName('fixture-promo-close') : null),
        check('focus moved into the dialog when it opened', !!dialog && !!focus && isInside(focus.path, dialog.path),
          focus?.node.domIdentifier ?? focus?.node.role),
        check('nothing behind the dialog can be operated',
          !!dialog && controlsOutside(open, dialog.path).length === 0,
          dialog ? controlsOutside(open, dialog.path).map(({ node }) => node.domIdentifier ?? node.role).join(',') : ''),
      ];
      const pressed = await c.press('promo-close', 'dismiss-overlay');
      out.push(check('the close control closes it', pressed.ok === true, pressed.error));
      if (!pressed.ok) return out;
      await c.sleep(700);
      const closed = await c.capture();
      const returned = focusedNode(closed);
      return [
        ...out,
        check('the dialog is gone', dialogs(closed).length === 0),
        check('the page behind can be operated again', findAll(closed, (node) => CONTROL_ROLES.has(node.role)).length > 0),
        // The overlay opens by itself, so nothing held focus before it. Focus
        // then belongs on an element of the page or on the document, and
        // never on something that is no longer there.
        check('focus went back to the page', !!returned || closed?.focused === true,
          returned?.node.domIdentifier ?? returned?.node.role ?? (closed?.focused === true ? 'the document' : 'nowhere')),
      ];
    },
  },
  {
    fixture: 'live-odds',
    variants: ['native', 'repaired'],
    about: 'a region that changes by itself is live',
    async run(c) {
      const first = byId(await c.capture(), 'odds-list');
      const out = [
        check('the list is exposed', !!first),
        check('the list is a polite live region', liveOf(first) === 'polite', liveOf(first)),
      ];
      await c.sleep(2600);
      const second = byId(await c.capture(), 'odds-list');
      return [
        ...out,
        check('its content changed without any input', !!first && !!second && textOf(first.node) !== textOf(second.node)),
        check('it is still a live region after the change', liveOf(second) === 'polite', liveOf(second)),
      ];
    },
  },
  {
    fixture: 'market-disclosure',
    variants: ['native', 'repaired'],
    about: 'a disclosure reports whether it is open',
    async run(c) {
      const first = await c.capture();
      const before = byId(first, 'market-toggle');
      const out = [
        check('the control is exposed and named', nameOf(before?.node) !== '', nameOf(before?.node)),
        check('it reports collapsed', before?.node.expanded === false, before?.node.expanded),
      ];
      const clicked = await c.click('market-toggle', 'toggle-section');
      out.push(check('it can be operated', clicked.ok === true, clicked.error));
      if (!clicked.ok) return out;
      await c.sleep(700);
      const tree = await c.capture();
      const after = byId(tree, 'market-toggle');
      return [
        ...out,
        check('it reports expanded', after?.node.expanded === true, after?.node.expanded),
        check('the content it reveals is exposed', newText(first, tree).length > 0),
      ];
    },
  },
  {
    fixture: 'slip-tabs',
    variants: ['native', 'repaired'],
    about: 'a pair of tabs reports which one is chosen',
    async run(c) {
      const first = await c.capture();
      const singles = byId(first, 'tab-singles');
      const parlay = byId(first, 'tab-parlay');
      const out = [
        check('both controls are exposed and named', nameOf(singles?.node) !== '' && nameOf(parlay?.node) !== ''),
        check('the first reports chosen and the second not', isOn(singles?.node) && isOff(parlay?.node),
          `${singles?.node.checked ?? singles?.node.selected} / ${parlay?.node.checked ?? parlay?.node.selected}`),
      ];
      const clicked = await c.click('tab-parlay', 'switch-tab');
      out.push(check('the second can be operated', clicked.ok === true, clicked.error));
      if (!clicked.ok) return out;
      await c.sleep(700);
      const second = await c.capture();
      return [
        ...out,
        check('the second now reports chosen and the first not',
          isOn(byId(second, 'tab-parlay')?.node) && isOff(byId(second, 'tab-singles')?.node)),
      ];
    },
  },
  {
    fixture: 'odds-grid',
    variants: ['native', 'repaired'],
    about: 'a price control says which side and which market it is for, and keeps saying so when the price changes',
    async run(c) {
      const first = await c.capture();
      const cells = Array.from({ length: 12 }, (_, index) => byId(first, `cell-${index}`));
      const names = cells.map((cell) => nameOf(cell?.node) || textOf(cell?.node));
      const out = [
        check('all twelve controls are exposed', cells.every(Boolean)),
        check('each reports not pressed', cells.every((cell) => cell?.node.checked === '0')),
      ];
      if (c.variant === 'native') {
        // The reference page carries the context in a table.
        out.push(check('the board is a table', findAll(first, (node) => node.role === 'AXTable').length >= 1));
        out.push(check('each control sits in a table cell', cells.every((cell) => cell?.ancestors.some((node) => node.role === 'AXCell'))));
      } else {
        out.push(check('each name says more than the price', names.every((name) => name.split(',').length >= 3), names[0]));
        out.push(check('no two names are the same', new Set(names).size === 12));
        out.push(check('the first names its side and its market', names[0].startsWith('Marrow Bay Otters, Line,'), names[0]));
        out.push(check('the last names its side and its market', names[11].startsWith('Harrow Kestrels, Win,'), names[11]));
      }
      const clicked = await c.click('cell-0', 'add-selection');
      out.push(check('a control can be operated', clicked.ok === true, clicked.error));
      if (!clicked.ok) return out;
      // One price changes by itself two seconds after the page loads.
      await c.sleep(2400);
      const second = await c.capture();
      const pressed = byId(second, 'cell-0');
      const changed = byId(second, 'cell-2');
      out.push(check('it now reports pressed', pressed?.node.checked === '1', pressed?.node.checked));
      out.push(check('the price that changed is the price exposed', `${nameOf(changed?.node)} ${textOf(changed?.node)}`.includes('2.45'),
        nameOf(changed?.node)));
      if (c.variant === 'repaired') {
        out.push(check('and its name still says its side and its market', nameOf(changed?.node).startsWith('Marrow Bay Otters, Win,'),
          nameOf(changed?.node)));
      }
      return out;
    },
  },
  {
    fixture: 'unmatched',
    variants: ['repaired'],
    about: 'a correct page no rule targets is left exactly as its author made it',
    async run(c) {
      await c.sleep(900);
      const tree = await c.capture();
      const control = byId(tree, 'odds-home');
      // The page's own control is a native button that names itself by its
      // text. Nothing may have been added to it.
      return [
        check('the page is there', byId(tree, 'status') !== null),
        check('the control is still the author\'s button', control?.node.role === 'AXButton', control?.node.role ?? 'not exposed'),
        check('its name is still its own text', nameOf(control?.node) === 'Home win, 2.10', nameOf(control?.node)),
        check('it was given no description', (control?.node.help ?? '') === '', control?.node.help),
        check('it was given no state', control?.node.expanded !== true && control?.node.checked === undefined,
          `${control?.node.expanded}/${control?.node.checked}`),
      ];
    },
  },
  {
    fixture: 'drift',
    variants: ['repaired'],
    about: 'a page whose match count changed is put back as it was',
    async run(c) {
      // The second matching element arrives 500 ms after load.
      await c.sleep(1500);
      const tree = await c.capture();
      return [check('the page is there', byId(tree, 'status') !== null), ...['odds-home', 'odds-home-2'].flatMap((id) => {
        const control = byId(tree, id);
        return [
          check(`${id} has no role from the rule`, control?.node.role !== 'AXButton', control?.node.role ?? 'not exposed'),
          check(`${id} has no name from the rule`, nameOf(control?.node) === '', nameOf(control?.node)),
        ];
      })];
    },
  },
  {
    fixture: 'author-correct',
    variants: ['repaired'],
    about: 'semantics the author already supplied are kept',
    async run(c) {
      const control = byId(await c.capture(), 'odds-home');
      return [
        ...controlChecks(control, 'AXButton', null),
        check('the description the rule would have added is not there', (control?.node.help ?? '') === '', control?.node.help),
      ];
    },
  },
];

export function scenariosFor(variant, only = null) {
  return SCENARIOS.filter((scenario) => scenario.variants.includes(variant))
    .filter((scenario) => !only || only.has(scenario.fixture) || only.has(`fixture-${scenario.fixture}`));
}

export const pageFor = (scenario, variant) =>
  variant === 'native' ? `/${scenario.fixture}.native.html` : `/${scenario.fixture}.html`;
