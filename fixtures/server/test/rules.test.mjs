import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { before, describe, test } from 'node:test';

import { API_PATHS, DEFAULT_PORT, FIXTURES, PAGE_FILES } from '../catalog.mjs';
import { normalizeSpace, visibleText } from '../test-support/mini-dom.mjs';
import { PAGES_DIR, readPage, RULES_DIR, USERSCRIPTS_DIR } from '../test-support/harness.mjs';

// The rule format of D-003 "Rule", restated here so this suite can check the
// rule file on its own.
const RULE_KEYS = ['id', 'scope', 'selector', 'expectedMatches', 'targetHasNativeRole', 'patch', 'expect', 'live'];
const SCOPE_KEYS = ['scheme', 'host', 'port', 'path', 'frame'];
const PATCH_KEYS = [
  'role', 'aria-label', 'aria-labelledby', 'aria-describedby', 'aria-controls', 'aria-live', 'aria-atomic',
  'aria-modal', 'aria-expanded', 'aria-selected', 'aria-pressed', 'aria-invalid', 'tabindex', 'keyboardActivation'
];
const STATE_ATTRIBUTES = ['aria-expanded', 'aria-selected', 'aria-pressed', 'aria-invalid'];
const IDREF_ATTRIBUTES = ['aria-labelledby', 'aria-describedby', 'aria-controls'];
const ROLES = ['button', 'link', 'dialog', 'alert', 'status', 'region', 'group', 'list', 'listitem'];
const EXPECT_KEYS = ['axRole', 'axName', 'dom', 'resources'];
const ACTION_CLASSES = [
  'add-selection', 'remove-selection', 'toggle-section', 'switch-tab', 'enter-stake', 'dismiss-overlay'
];

// The rules that operate a control with a declared effect, and the live action
// class and mock API path each one must name.
const ACTIONABLE = {
  'fixture-odds-cell': { actionClass: 'add-selection', api: '/api/slip/add' },
  'fixture-remove-icon': { actionClass: 'remove-selection', api: '/api/slip/remove' },
  'fixture-stake-error-field': { actionClass: 'enter-stake', api: '/api/slip/stake' },
  'fixture-promo-close': { actionClass: 'dismiss-overlay', api: '/api/promo/close' },
  'fixture-market-disclosure': { actionClass: 'toggle-section', api: '/api/markets/toggle' },
  'fixture-slip-tabs-singles': { actionClass: 'switch-tab', api: '/api/slip/tab' },
  'fixture-slip-tabs-parlay': { actionClass: 'switch-tab', api: '/api/slip/tab' },
  'fixture-author-correct': { actionClass: 'add-selection', api: '/api/slip/add' }
};

let bundle;
let rules;
let allowlist;
const byId = (id) => rules.find((rule) => rule.id === id);
const pageOf = (rule) => rule.scope.path.slice(1);

before(async () => {
  bundle = JSON.parse(await readFile(path.join(RULES_DIR, 'fixtures.rules.json'), 'utf8'));
  rules = bundle.rules;
  allowlist = JSON.parse(await readFile(path.join(RULES_DIR, 'allowlist.json'), 'utf8'));
});

describe('allowlist', () => {
  test('names exactly the fixture origin and the one live subject origin', () => {
    // Two exact origins and nothing else: no wildcard, no path, no second
    // loopback port. A new entry is a deliberate edit here too.
    assert.deepEqual(allowlist, {
      version: 1,
      origins: [`http://127.0.0.1:${DEFAULT_PORT}`, 'https://sportsbook.draftkings.com']
    });
    for (const origin of allowlist.origins) {
      assert.equal(new URL(origin).origin, origin, `${origin} is an exact origin`);
      assert.ok(!origin.includes('*'), `${origin} has no wildcard`);
    }
  });
});

describe('rule file', () => {
  test('parses as a version 1 bundle', () => {
    assert.deepEqual(Object.keys(bundle), ['version', 'rules']);
    assert.equal(bundle.version, 1);
    assert.ok(Array.isArray(rules) && rules.length > 0);
  });

  test('every rule id is unique and non-empty', () => {
    const ids = rules.map((rule) => rule.id);
    for (const id of ids) {
      assert.equal(typeof id, 'string');
      assert.match(id, /^fixture-[a-z-]+$/);
    }
    assert.equal(new Set(ids).size, ids.length, 'rule ids are unique');
  });

  test('every rule uses only the keys of the rule format', () => {
    for (const rule of rules) {
      for (const key of Object.keys(rule)) assert.ok(RULE_KEYS.includes(key), `${rule.id}: unknown key ${key}`);
      for (const key of ['id', 'scope', 'selector', 'expectedMatches', 'patch']) {
        assert.ok(key in rule, `${rule.id}: missing ${key}`);
      }
      assert.ok(Number.isInteger(rule.expectedMatches) && rule.expectedMatches > 0, `${rule.id}: expectedMatches`);
      assert.equal(typeof rule.selector, 'string');
      assert.ok(!('override' in rule) && !('overrideReviewed' in rule), `${rule.id}: no rule overrides the author`);

      const patchKeys = Object.keys(rule.patch);
      assert.ok(patchKeys.length > 0, `${rule.id}: empty patch`);
      for (const key of patchKeys) assert.ok(PATCH_KEYS.includes(key), `${rule.id}: patch key ${key}`);
      if ('role' in rule.patch) assert.ok(ROLES.includes(rule.patch.role), `${rule.id}: role`);
      if ('tabindex' in rule.patch) assert.ok(['0', '-1'].includes(rule.patch.tabindex), `${rule.id}: tabindex`);
      if ('keyboardActivation' in rule.patch) {
        assert.equal(rule.patch.keyboardActivation, true);
        assert.equal(rule.patch.role, 'button', `${rule.id}: keyboard activation needs the button role`);
        assert.equal(rule.patch.tabindex, '0', `${rule.id}: a keyboard-operable control is in the tab order`);
      }
      for (const key of STATE_ATTRIBUTES) {
        if (!(key in rule.patch)) continue;
        const value = rule.patch[key];
        assert.deepEqual(Object.keys(value), ['bind'], `${rule.id}: ${key} takes a binding, never a literal`);
        const { bind } = value;
        assert.equal(typeof bind.selector, 'string');
        assert.ok(['visible', 'present', 'has-class'].includes(bind.when), `${rule.id}: bind.when`);
        const allowed = bind.when === 'has-class' ? ['selector', 'when', 'class'] : ['selector', 'when'];
        assert.deepEqual(Object.keys(bind), allowed, `${rule.id}: bind keys`);
      }
      for (const key of patchKeys) {
        if (STATE_ATTRIBUTES.includes(key) || key === 'keyboardActivation') continue;
        assert.equal(typeof rule.patch[key], 'string', `${rule.id}: ${key} is a literal string`);
        assert.notEqual(rule.patch[key], '', `${rule.id}: ${key} is not empty`);
      }
      const names = 'aria-label' in rule.patch || 'aria-labelledby' in rule.patch;
      if (names && !('role' in rule.patch)) {
        assert.equal(rule.targetHasNativeRole, true, `${rule.id}: a name needs a role or a native role`);
      }
      if ('targetHasNativeRole' in rule) {
        assert.equal(rule.targetHasNativeRole, true);
        assert.ok(!('role' in rule.patch), `${rule.id}: a native role is never overwritten`);
      }
      // A state describes a control, so the core loader refuses one on an
      // element left without a role, and one binding for several matches.
      const states = STATE_ATTRIBUTES.filter((key) => key in rule.patch);
      if ((states.length > 0 || 'aria-modal' in rule.patch) && !('role' in rule.patch)) {
        assert.equal(rule.targetHasNativeRole, true, `${rule.id}: a state needs a role or a native role`);
      }
      if (states.length > 0) assert.equal(rule.expectedMatches, 1, `${rule.id}: one binding describes one control`);
      if ('role' in rule.patch) {
        const supported = { button: ['aria-expanded', 'aria-pressed'], link: ['aria-expanded'] }[rule.patch.role] ?? [];
        for (const key of states) assert.ok(supported.includes(key), `${rule.id}: ${key} is not a state of role ${rule.patch.role}`);
        assert.ok(!('aria-modal' in rule.patch) || rule.patch.role === 'dialog', `${rule.id}: aria-modal belongs to a dialog`);
      }

      if ('expect' in rule) {
        for (const key of Object.keys(rule.expect)) assert.ok(EXPECT_KEYS.includes(key), `${rule.id}: expect key ${key}`);
        assert.match(rule.expect.axRole, /^AX[A-Z][A-Za-z]+$/, `${rule.id}: axRole`);
        if ('dom' in rule.expect) {
          assert.deepEqual(Object.keys(rule.expect.dom), ['selector', 'textIncludes'], `${rule.id}: dom keys`);
        }
        for (const resource of rule.expect.resources ?? []) {
          assert.deepEqual(Object.keys(resource), ['path', 'initiatorType'], `${rule.id}: resource keys`);
        }
      }
      if ('live' in rule) {
        assert.deepEqual(Object.keys(rule.live), ['actionClass'], `${rule.id}: live keys`);
        assert.ok(ACTION_CLASSES.includes(rule.live.actionClass), `${rule.id}: actionClass`);
      }
    }
  });

  test('every scope names port 41731, the top frame, and an existing barrier page', () => {
    for (const rule of rules) {
      assert.deepEqual(Object.keys(rule.scope), SCOPE_KEYS, `${rule.id}: scope keys`);
      assert.equal(rule.scope.scheme, 'http', rule.id);
      assert.equal(rule.scope.host, '127.0.0.1', rule.id);
      assert.equal(rule.scope.port, 41731, rule.id);
      assert.equal(rule.scope.frame, 'top', rule.id);
      assert.match(rule.scope.path, /^\/[a-z-]+\.html$/, `${rule.id}: an exact page path`);
      assert.ok(PAGE_FILES.includes(pageOf(rule)), `${rule.id}: ${rule.scope.path} is a fixture page`);
      assert.ok(existsSync(path.join(PAGES_DIR, pageOf(rule))), `${rule.id}: ${rule.scope.path} exists`);
      const origin = `${rule.scope.scheme}://${rule.scope.host}:${rule.scope.port}`;
      assert.ok(allowlist.origins.includes(origin), `${rule.id}: origin is on the allowlist`);
    }
  });

  test('no rule targets unmatched.html or a native reference page', () => {
    for (const rule of rules) {
      assert.notEqual(rule.scope.path, '/unmatched.html', rule.id);
      assert.ok(!rule.scope.path.includes('.native.'), `${rule.id} targets a native page`);
    }
  });

  test('fixtures 1 to 9 and 11 each have the rules the catalog names, and nothing else does', () => {
    const fromCatalog = FIXTURES.flatMap((fixture) => fixture.rules);
    assert.deepEqual(rules.map((rule) => rule.id), fromCatalog, 'rule ids match the catalog, in order');
    for (const fixture of FIXTURES) {
      // Fixture 10 is in no rule's scope. Fixture 12 is repaired by a site
      // script, not by a rule.
      if (fixture.outcome === 'unmatched' || fixture.outcome === 'userscript') {
        assert.deepEqual(fixture.rules, [], fixture.name);
        assert.ok(['unmatched', 'odds-grid'].includes(fixture.name), fixture.name);
        continue;
      }
      assert.ok(fixture.rules.length >= 1, `${fixture.name} has a rule`);
      for (const id of fixture.rules) {
        assert.equal(byId(id).scope.path, `/${fixture.name}.html`, `${id} is scoped to its own fixture page`);
      }
    }
  });

  test('every selector matches exactly expectedMatches elements in the page source', async () => {
    for (const rule of rules) {
      const doc = await readPage(pageOf(rule));
      assert.equal(doc.querySelectorAll(rule.selector).length, rule.expectedMatches, rule.id);
      for (const key of STATE_ATTRIBUTES) {
        if (key in rule.patch) {
          assert.equal(doc.querySelectorAll(rule.patch[key].bind.selector).length, 1, `${rule.id}: ${key} binding target`);
        }
      }
    }
  });

  test('every id a patch refers to exists in the page', async () => {
    for (const rule of rules) {
      const doc = await readPage(pageOf(rule));
      for (const key of IDREF_ATTRIBUTES) {
        if (!(key in rule.patch)) continue;
        for (const id of rule.patch[key].split(/\s+/)) {
          assert.ok(doc.getElementById(id), `${rule.id}: ${key} refers to #${id}`);
        }
      }
    }
  });

  test('every aria-label contains the visible text of its target as written in the page source', async () => {
    let checked = 0;
    for (const rule of rules) {
      const label = rule.patch['aria-label'];
      if (label === undefined) continue;
      const doc = await readPage(pageOf(rule));
      for (const target of doc.querySelectorAll(rule.selector)) {
        const visible = visibleText(target);
        assert.ok(label.includes(visible), `${rule.id}: "${label}" must contain the visible text "${visible}"`);
        checked += 1;
      }
      // A name a person can read: words, not a test id or a slug.
      assert.match(label, /^[A-Z][A-Za-z0-9 ,.]+$/, `${rule.id}: "${label}" reads as words`);
      assert.ok(!/[-_]|testid|fixture/i.test(label), `${rule.id}: "${label}" is not an identifier`);
      assert.notEqual(label, rule.selector);
    }
    assert.ok(checked >= 7);
  });

  test('a rule adds no semantic its barrier page already has', async () => {
    // The author-correct fixture is the deliberate exception: its rule must collide.
    for (const rule of rules.filter((entry) => entry.id !== 'fixture-author-correct')) {
      const doc = await readPage(pageOf(rule));
      for (const target of doc.querySelectorAll(rule.selector)) {
        for (const key of Object.keys(rule.patch)) {
          if (key === 'keyboardActivation') continue;
          assert.equal(target.hasAttribute(key), false, `${rule.id}: the page already has ${key}`);
        }
        if ('role' in rule.patch) {
          assert.ok(!['button', 'a', 'input', 'select', 'textarea', 'summary', 'dialog'].includes(target.localName),
            `${rule.id}: never sets a role on a native control`);
        }
        if (rule.targetHasNativeRole) {
          assert.ok(['button', 'input'].includes(target.localName), `${rule.id}: the target has a native role`);
        }
      }
    }
  });
});

describe('expectations', () => {
  test('each actionable rule carries axRole, axName, a dom assertion, resources, and its action class', async () => {
    for (const [id, { actionClass, api }] of Object.entries(ACTIONABLE)) {
      const rule = byId(id);
      assert.ok(rule, `${id} exists`);
      assert.equal(typeof rule.expect.axRole, 'string', `${id}: axRole`);
      assert.equal(typeof rule.expect.axName, 'string', `${id}: axName`);
      assert.notEqual(rule.expect.axName, '', `${id}: axName`);
      assert.equal(typeof rule.expect.dom.selector, 'string', `${id}: dom.selector`);
      assert.notEqual(rule.expect.dom.textIncludes, '', `${id}: dom.textIncludes`);
      assert.deepEqual(rule.expect.resources, [{ path: api, initiatorType: 'fetch' }], `${id}: resources`);
      assert.ok(API_PATHS.includes(api));
      assert.deepEqual(rule.live, { actionClass }, `${id}: live.actionClass`);

      // The dom assertion names an element that exists and is not already true at load.
      const doc = await readPage(pageOf(rule));
      const [subject] = doc.querySelectorAll(rule.expect.dom.selector);
      assert.ok(subject, `${id}: ${rule.expect.dom.selector} exists in the page`);
      assert.ok(!subject.textContent.includes(rule.expect.dom.textIncludes), `${id}: the dom assertion is false before the action`);
    }
    // Every action class of the live subject has a fixture rule behind it.
    const used = new Set(rules.filter((rule) => rule.live).map((rule) => rule.live.actionClass));
    assert.deepEqual([...used].sort(), [...ACTION_CLASSES].sort());
    // Only the actionable rules name an action class or a resource.
    for (const rule of rules) {
      if (rule.id in ACTIONABLE) continue;
      assert.ok(!('live' in rule), `${rule.id} is not actionable`);
      assert.ok(!rule.expect || !('resources' in rule.expect), `${rule.id} has no API effect`);
    }
  });

  test('an expected name equals the name the patch gives or the page already shows', async () => {
    for (const rule of rules) {
      if (!rule.expect || !('axName' in rule.expect)) continue;
      const doc = await readPage(pageOf(rule));
      const [target] = doc.querySelectorAll(rule.selector);
      let name;
      if ('aria-label' in rule.patch) {
        name = rule.patch['aria-label'];
      } else if ('aria-labelledby' in rule.patch) {
        name = normalizeSpace(doc.getElementById(rule.patch['aria-labelledby']).textContent);
      } else if (target.localName === 'input') {
        const [label] = doc.querySelectorAll('label').filter((entry) => entry.getAttribute('for') === target.id);
        name = visibleText(label);
      } else {
        name = visibleText(target);
      }
      assert.equal(rule.expect.axName, name, rule.id);
    }
  });

  test('an expected role agrees with the role the control ends up with', async () => {
    // macOS role names. A button that states aria-pressed is a toggle button,
    // which both engines are expected to surface as AXCheckBox with a toggle
    // subrole; that pairing is a hypothesis until the first accessibility capture.
    const forRole = { button: 'AXButton', link: 'AXLink', dialog: 'AXGroup', alert: 'AXGroup', list: 'AXList' };
    const forTag = { button: 'AXButton', input: 'AXTextField', ul: 'AXList' };
    for (const rule of rules) {
      if (!rule.expect) continue;
      const doc = await readPage(pageOf(rule));
      const [target] = doc.querySelectorAll(rule.selector);
      const role = rule.patch.role ?? target.getAttribute('role');
      let expected = role ? forRole[role] : forTag[target.localName];
      if (role === 'button' && 'aria-pressed' in rule.patch) expected = 'AXCheckBox';
      assert.equal(rule.expect.axRole, expected, rule.id);
    }
  });
});

describe('per-fixture requirements', () => {
  test('fixture 1 and fixture 9 repair the price control as a named, focusable, keyboard-operable button', () => {
    for (const id of ['fixture-odds-cell', 'fixture-drift']) {
      assert.deepEqual(byId(id).patch, {
        role: 'button', 'aria-label': 'Home win, 2.10', tabindex: '0', keyboardActivation: true
      });
      assert.equal(byId(id).selector, "[data-testid='odds-home']");
    }
  });

  test('fixture 2 and fixture 3 only add a name to a native control', () => {
    assert.deepEqual(byId('fixture-remove-icon').patch, { 'aria-label': 'Remove Home win, 2.10' });
    assert.deepEqual(byId('fixture-stake-field').patch, { 'aria-label': 'Stake in play chips' });
    assert.ok(!('dom' in byId('fixture-stake-field').expect), 'the stake field has no effect to assert');
  });

  test('fixture 4 binds aria-invalid to the visible error, associates it, and makes it announce', () => {
    const field = byId('fixture-stake-error-field');
    assert.equal(field.selector, "[data-testid='stake']");
    // The state is on a real text field, and the rule says so: the core
    // checks the claim against the element before it writes anything.
    assert.equal(field.targetHasNativeRole, true);
    assert.deepEqual(field.patch['aria-invalid'], { bind: { selector: '#stake-error', when: 'visible' } });
    // The description points at the error's own text, inside the element the
    // other rule makes an alert. Measured: in WebKit a field described by an
    // element whose own role is alert or status gets no description at all
    // (docs/divergences.md, D11); described by the text inside it, it does.
    assert.equal(field.patch['aria-describedby'], 'stake-error-text');
    const message = byId('fixture-stake-error-message');
    assert.equal(message.selector, '#stake-error');
    assert.deepEqual(message.patch, { role: 'alert' });
  });

  test('fixture 5 names the dialog and repairs the close control, without aria-modal', () => {
    const dialog = byId('fixture-promo-dialog');
    assert.equal(dialog.selector, '#promo');
    assert.deepEqual(dialog.patch, { role: 'dialog', 'aria-labelledby': 'promo-title' });
    const close = byId('fixture-promo-close');
    assert.equal(close.selector, "[data-testid='promo-close']");
    assert.deepEqual(close.patch, { role: 'button', 'aria-label': 'Close offer', tabindex: '0', keyboardActivation: true });
    for (const rule of rules) assert.ok(!('aria-modal' in rule.patch), `${rule.id}: no rule sets aria-modal`);
    // No rule ever touches the claim control.
    for (const rule of rules) assert.ok(!rule.selector.includes('promo-claim'), rule.id);
  });

  test('fixture 6 makes the list a live region', () => {
    const rule = byId('fixture-live-odds');
    assert.equal(rule.selector, '#odds-list');
    assert.deepEqual(rule.patch, { 'aria-live': 'polite' });
  });

  test('fixture 7 binds aria-expanded to the visible panel and sets aria-controls', () => {
    const rule = byId('fixture-market-disclosure');
    assert.equal(rule.selector, "[data-testid='market-toggle']");
    assert.equal(rule.targetHasNativeRole, true, 'the state is on a real button, and the rule says so');
    assert.deepEqual(rule.patch, {
      'aria-expanded': { bind: { selector: '#market-panel', when: 'visible' } },
      'aria-controls': 'market-panel'
    });
  });

  test('fixture 8 repairs each control as a pressed-state button, not as a tab', () => {
    for (const [id, hook, label] of [
      ['fixture-slip-tabs-singles', 'tab-singles', 'Singles'],
      ['fixture-slip-tabs-parlay', 'tab-parlay', 'Parlay']
    ]) {
      const rule = byId(id);
      assert.equal(rule.selector, `[data-testid='${hook}']`);
      assert.deepEqual(rule.patch, {
        role: 'button',
        'aria-label': label,
        tabindex: '0',
        keyboardActivation: true,
        'aria-pressed': { bind: { selector: `[data-testid='${hook}']`, when: 'has-class', class: 'is-active' } }
      });
      assert.ok(!('aria-selected' in rule.patch));
    }
  });

  test('fixture 9 expects one match, so the late second match is drift', () => {
    const rule = byId('fixture-drift');
    assert.equal(rule.expectedMatches, 1);
    assert.equal(rule.scope.path, '/drift.html');
  });

  test('fixture 11 would overwrite what the author supplied', async () => {
    const rule = byId('fixture-author-correct');
    const doc = await readPage('author-correct.html');
    const [target] = doc.querySelectorAll(rule.selector);
    const collisions = Object.keys(rule.patch).filter((key) => target.hasAttribute(key));
    assert.deepEqual(collisions.sort(), ['aria-label', 'role', 'tabindex']);
    // It also carries one attribute the author did not set, so a wrong apply shows in the DOM.
    assert.equal(target.hasAttribute('aria-describedby'), false);
    assert.equal(rule.patch['aria-describedby'], 'match-title');
  });
});

describe('user script registry', () => {
  test('registers fixture-promo-focus for the promo overlay barrier page only', async () => {
    const registry = JSON.parse(await readFile(path.join(USERSCRIPTS_DIR, 'userscripts.json'), 'utf8'));
    assert.deepEqual(registry, {
      version: 1,
      scripts: [{
        id: 'fixture-promo-focus',
        enabled: true,
        scope: { origin: 'http://127.0.0.1:41731', pathname: '/promo-overlay.html', frame: 'top' },
        file: 'fixture-promo-focus.js',
        runAt: 'document_idle'
      }]
    });
    const [entry] = registry.scripts;
    assert.ok(allowlist.origins.includes(entry.scope.origin));
    assert.ok(existsSync(path.join(USERSCRIPTS_DIR, entry.file)));
    assert.ok(existsSync(path.join(PAGES_DIR, entry.scope.pathname.slice(1))));
  });
});
