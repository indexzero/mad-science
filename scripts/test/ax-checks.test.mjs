// Unit tests for the pure tree helpers behind the accessibility-tree checks,
// and for the shape of the scenario list. No browser is involved.

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  SCENARIOS, byId, check, controlsOutside, dialogs, findAll, focusedNode, isInside, isOff, isOn, liveOf,
  nameOf, newText, pageFor, scenariosFor, textOf, textSet,
} from '../lib/ax-checks.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const text = (value) => ({ role: 'AXStaticText', text: value });
const button = (id, label, extra = {}) => ({ role: 'AXButton', domIdentifier: id, label, actions: ['AXPress'], ...extra });
const page = (...children) => ({ role: 'AXWebArea', focused: true, children });

describe('tree helpers', () => {
  test('a name is the label or the title, trimmed, and never undefined', () => {
    assert.equal(nameOf({ label: ' Close ' }), 'Close');
    assert.equal(nameOf({ title: 'Stake' }), 'Stake');
    assert.equal(nameOf({}), '');
    assert.equal(nameOf(undefined), '');
  });

  test('byId returns the first node in page order with its path and ancestors', () => {
    const row = { role: 'AXRow', children: [{ role: 'AXCell', children: [button('cell-0', '1.91')] }] };
    const column = { role: 'AXColumn', children: [{ role: 'AXCell', children: [button('cell-0', '1.91')] }] };
    const tree = page({ role: 'AXTable', children: [row, column] });
    const found = byId(tree, 'cell-0');
    assert.deepEqual(found.path, [0, 0, 0, 0]);
    assert.deepEqual(found.ancestors.map((node) => node.role), ['AXWebArea', 'AXTable', 'AXRow', 'AXCell']);
    assert.equal(findAll(tree, (node) => node.domIdentifier === 'cell-0').length, 2);
    assert.equal(byId(tree, 'missing'), null);
  });

  test('textOf reads names and static text once each, in order', () => {
    const node = { role: 'AXButton', label: 'Close', title: 'Close', children: [text('Close'), text('offer')] };
    assert.equal(textOf(node), 'Close offer');
    assert.equal(textOf(undefined), '');
  });

  test('newText reports what appeared and ignores the status line', () => {
    const before = page(text('Set your stake'), { role: 'AXGroup', domIdentifier: 'status', children: [text('No action yet')] });
    const after = page(text('Set your stake'), text('Enter a whole number'), { role: 'AXGroup', domIdentifier: 'status', children: [text('Stake refused')] });
    assert.deepEqual(newText(before, after), ['Enter a whole number']);
    assert.deepEqual(newText(before, before), []);
    assert.ok(textSet(after, null).has('Stake refused'));
  });

  test('the focused node is the deepest focused element and never the web area', () => {
    const field = { role: 'AXTextField', domIdentifier: 'stake', focused: true };
    assert.equal(focusedNode(page({ role: 'AXGroup', focused: true, children: [field] })).node, field);
    assert.equal(focusedNode(page(button('a', 'A'))), null);
  });

  test('isInside compares child-index paths', () => {
    assert.ok(isInside([3, 1, 0], [3, 1]));
    assert.ok(isInside([3, 1], [3, 1]));
    assert.ok(!isInside([3], [3, 1]));
    assert.ok(!isInside([4, 1, 0], [3, 1]));
  });

  test('on and off read a pressed, checked, or selected state, and neither when there is none', () => {
    assert.ok(isOn({ checked: '1' }) && isOn({ selected: true }));
    assert.ok(isOff({ checked: '0' }) && isOff({ selected: false }));
    assert.ok(!isOn({}) && !isOff({}));
    assert.ok(!isOff({ checked: '1', selected: false }));
  });

  test('a live region is the node\'s own or an ancestor\'s, and an alert is assertive', () => {
    const tree = page({ role: 'AXGroup', live: 'polite', children: [{ role: 'AXList', domIdentifier: 'odds-list' }] },
      { role: 'AXGroup', subrole: 'AXApplicationAlert', domIdentifier: 'stake-error' },
      { role: 'AXGroup', live: 'off', children: [{ role: 'AXGroup', domIdentifier: 'quiet' }] });
    assert.equal(liveOf(byId(tree, 'odds-list')), 'polite');
    assert.equal(liveOf(byId(tree, 'stake-error')), 'assertive');
    assert.equal(liveOf(byId(tree, 'quiet')), null);
    assert.equal(liveOf(null), null);
  });

  test('a dialog with no size on screen is not open, and controls outside one are counted', () => {
    const open = { role: 'AXGroup', subrole: 'AXApplicationDialog', frame: { x: 0, y: 0, width: 400, height: 300 }, children: [button('promo-close', 'Close')] };
    const stray = { role: 'AXGroup', subrole: 'AXApplicationAlertDialog', frame: { x: 0, y: 0, width: 343, height: 0 } };
    const tree = page(button('refresh', 'Refresh'), stray, open);
    const found = dialogs(tree);
    assert.equal(found.length, 1);
    assert.deepEqual(found[0].path, [2]);
    assert.deepEqual(controlsOutside(tree, found[0].path).map(({ node }) => node.domIdentifier), ['refresh']);
  });

  test('a check passes only on a real true', () => {
    assert.deepEqual(check('x', true), { check: 'x', pass: true, detail: '' });
    assert.equal(check('x', 1).pass, false);
    assert.equal(check('x', undefined, null).detail, '');
  });
});

describe('scenarios', () => {
  test('every scenario names a fixture whose pages exist', () => {
    assert.ok(SCENARIOS.length >= 10);
    for (const scenario of SCENARIOS) {
      assert.ok(scenario.about.length > 10, scenario.fixture);
      for (const variant of scenario.variants) {
        assert.ok(['native', 'repaired'].includes(variant));
        const file = path.join(ROOT, 'fixtures/pages', pageFor(scenario, variant).slice(1));
        assert.ok(existsSync(file), `${file} exists`);
      }
    }
  });

  test('the pages that must stay unchanged are checked only where a repair runs', () => {
    const native = scenariosFor('native').map((scenario) => scenario.fixture);
    const repaired = scenariosFor('repaired').map((scenario) => scenario.fixture);
    for (const fixture of ['unmatched', 'drift', 'author-correct']) {
      assert.ok(!native.includes(fixture) && repaired.includes(fixture), fixture);
    }
    assert.deepEqual(scenariosFor('native', new Set(['fixture-odds-grid'])).map((scenario) => scenario.fixture), ['odds-grid']);
  });

  test('a scenario reports a failed check, and does not throw, when the page is empty', async () => {
    const context = {
      variant: 'repaired', capture: async () => ({ role: 'AXWebArea', children: [] }), ruleName: () => null,
      sleep: async () => {}, click: async () => ({ ok: false, error: 'no element' }), press: async () => ({ ok: false, error: 'no element' }),
      tabTo: async () => ({ ok: false, error: 'no element' }), type: async () => ({ ok: false }), key: async () => ({ ok: false }),
    };
    for (const scenario of scenariosFor('repaired')) {
      const checks = await scenario.run(context);
      assert.ok(checks.length > 0, scenario.fixture);
      // No scenario may pass on a page that is not there, including the
      // ones that check a page was left unchanged.
      assert.ok(checks.some((item) => item.pass === false), `${scenario.fixture} passed on an empty page`);
    }
  });
});
