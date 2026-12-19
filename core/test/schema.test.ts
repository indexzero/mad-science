import assert from 'node:assert/strict';
import { test } from 'node:test';

import { validateAllowlist, validateBundle } from '../src/schema.ts';
import { ALLOWED, ALLOWLIST, LIVE_ORIGIN, ORIGIN, oddsRule } from './support/dom.ts';

const SCOPE = { scheme: 'http', host: '127.0.0.1', port: 41731, path: '/odds-cell.html', frame: 'top' };
const FULL_EXPECT = {
  axRole: 'AXButton',
  axName: 'Home win, 2.10',
  dom: { selector: '#slip-count', textIncludes: '1' },
  resources: [{ path: '/api/slip/add', initiatorType: 'fetch' }],
};

function load(...rules: unknown[]) {
  return validateBundle({ version: 1, rules }, ALLOWED);
}

// Asserts that one rule is rejected, and that the message says why.
function rejects(rule: unknown, why: RegExp, label: string): void {
  const result = load(rule);
  assert.equal(result.rules.length, 0, `${label}: the rule must not load`);
  assert.equal(result.invalid.length, 1, `${label}: the rule must be reported invalid`);
  assert.match(result.invalid[0].errors.join(' | '), why, label);
}

function accepts(rule: unknown, label: string): void {
  const result = load(rule);
  assert.deepEqual(
    result.invalid.map((entry) => entry.errors),
    [],
    label,
  );
  assert.equal(result.rules.length, 1, label);
}

test('schema: one fully valid bundle loads', () => {
  const result = load(
    oddsRule({ expect: FULL_EXPECT, live: { actionClass: 'add-selection' } }),
    {
      id: 'fixture-remove-icon',
      scope: { ...SCOPE, path: '/remove-icon.html' },
      selector: "[data-testid='remove-selection']",
      expectedMatches: 1,
      targetHasNativeRole: true,
      patch: { 'aria-label': 'Remove Home win, 2.10' },
      expect: { axRole: 'AXButton', axName: 'Remove Home win, 2.10' },
      live: { actionClass: 'remove-selection' },
    },
    {
      id: 'fixture-market-disclosure',
      scope: { ...SCOPE, path: '/market-disclosure.html' },
      selector: "[data-testid='market-toggle']",
      expectedMatches: 1,
      targetHasNativeRole: true,
      patch: {
        'aria-expanded': { bind: { selector: '#market-panel', when: 'visible' } },
        'aria-controls': 'market-panel',
      },
    },
    {
      id: 'fixture-slip-tab',
      scope: { ...SCOPE, path: '/slip-tabs.html' },
      selector: "[data-testid='tab-singles']",
      expectedMatches: 1,
      patch: {
        role: 'button',
        'aria-label': 'Singles',
        tabindex: '0',
        keyboardActivation: true,
        'aria-pressed': { bind: { selector: "[data-testid='tab-singles']", when: 'has-class', class: 'is-active' } },
      },
      expect: { axRole: 'AXCheckBox', axName: 'Singles' },
      live: { actionClass: 'switch-tab' },
    },
    {
      id: 'live:slip.region-1',
      scope: { scheme: 'https', host: 'sportsbook.example', pathname: '/event/:id', frame: { origin: LIVE_ORIGIN } },
      selector: '#slip',
      expectedMatches: 2,
      patch: {
        role: 'region',
        'aria-labelledby': 'slip-title slip-count',
        'aria-describedby': 'slip-help',
        'aria-controls': 'slip-list',
        'aria-live': 'polite',
        'aria-atomic': 'true',
        tabindex: '-1',
        keyboardActivation: false,
      },
      expect: { axRole: 'AXGroup' },
      live: {},
      override: true,
      overrideReviewed: 'Fixture author-wrong proves the page role is wrong; review R-12.',
    },
  );
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.invalid, []);
  assert.equal(result.ok, true);
  assert.deepEqual(
    result.rules.map((rule) => rule.id),
    ['fixture-odds-cell', 'fixture-remove-icon', 'fixture-market-disclosure', 'fixture-slip-tab', 'live:slip.region-1'],
  );
  const [odds, remove, , , live] = result.rules;
  assert.equal(odds.scope.origin, ORIGIN);
  assert.equal(odds.scope.path, '/odds-cell.html');
  assert.equal(odds.override, false);
  assert.equal(odds.targetHasNativeRole, false);
  assert.equal(remove.targetHasNativeRole, true);
  assert.equal(live.scope.origin, LIVE_ORIGIN);
  assert.equal(live.scope.port, 443);
  assert.equal(live.override, true);
  assert.deepEqual(live.scope.frame, { scheme: 'https', hostname: 'sportsbook.example', port: 443, origin: LIVE_ORIGIN });
});

test('schema: a loaded rule keeps only known keys', () => {
  const [rule] = load(oddsRule({ expect: FULL_EXPECT })).rules;
  assert.deepEqual(Object.keys(rule).sort(), [
    'expect',
    'expectedMatches',
    'id',
    'override',
    'patch',
    'scope',
    'selector',
    'targetHasNativeRole',
  ]);
});

test('schema: unknown keys are rejected at every level', () => {
  rejects(oddsRule({ note: 'x' }), /rule has unknown key "note"/, 'rule');
  rejects(oddsRule({ scope: { ...SCOPE, urlPattern: '*' } }), /scope has unknown key "urlPattern"/, 'scope');
  rejects(oddsRule({ scope: { ...SCOPE, frame: { origin: LIVE_ORIGIN, extra: 1 } } }), /scope\.frame/, 'frame');
  rejects(oddsRule({ patch: { role: 'button', title: 'x' } }), /disallowed attribute "title"/, 'patch');
  rejects(
    oddsRule({ patch: { 'aria-expanded': { bind: { selector: '#p', when: 'visible' }, literal: 'true' } } }),
    /patch\.aria-expanded has unknown key "literal"/,
    'binding',
  );
  rejects(
    oddsRule({ patch: { 'aria-expanded': { bind: { selector: '#p', when: 'visible', negate: true } } } }),
    /bind has unknown key "negate"/,
    'bind',
  );
  rejects(oddsRule({ expect: { axRole: 'AXButton', axValue: '1' } }), /expect has unknown key "axValue"/, 'expect');
  rejects(
    oddsRule({ expect: { dom: { selector: '#s', textIncludes: '1', textExcludes: '2' } } }),
    /expect\.dom has unknown key "textExcludes"/,
    'expect.dom',
  );
  rejects(
    oddsRule({ expect: { resources: [{ path: '/api/slip/add', initiatorType: 'fetch', method: 'POST' }] } }),
    /expect\.resources\[0\] has unknown key "method"/,
    'expect.resources',
  );
  rejects(oddsRule({ live: { actionClass: 'add-selection', confirm: false } }), /rule\.live has unknown key/, 'live');

  const bundle = validateBundle({ version: 1, rules: [], allowlist: [] }, ALLOWED);
  assert.equal(bundle.ok, false);
  assert.match(bundle.errors.join(' '), /bundle has unknown key "allowlist"/);
});

test('schema: an empty, missing, malformed, or duplicate id is rejected', () => {
  rejects(oddsRule({ id: '' }), /rule\.id must be a non-empty string/, 'empty');
  rejects(oddsRule({ id: undefined }), /rule\.id must be a non-empty string/, 'missing');
  rejects(oddsRule({ id: 7 }), /rule\.id must be a non-empty string/, 'number');
  rejects(oddsRule({ id: 'has space' }), /rule\.id may use only/, 'space');
  rejects(oddsRule({ id: 'x'.repeat(129) }), /rule\.id may use only/, 'too long');

  const result = load(oddsRule(), oddsRule({ selector: '#other' }), oddsRule({ id: 'unique' }));
  assert.deepEqual(
    result.rules.map((rule) => rule.id),
    ['unique'],
  );
  assert.equal(result.invalid.length, 2);
  for (const entry of result.invalid) {
    assert.equal(entry.id, 'fixture-odds-cell');
    assert.match(entry.errors.join(' '), /duplicate/);
  }
});

test('schema: a disallowed attribute or role is rejected', () => {
  rejects(oddsRule({ patch: { role: 'button', 'aria-hidden': 'true' } }), /disallowed attribute "aria-hidden"/, 'aria-hidden');
  rejects(oddsRule({ patch: { role: 'button', class: 'x' } }), /disallowed attribute "class"/, 'class');
  rejects(oddsRule({ patch: { role: 'button', style: 'display:none' } }), /disallowed attribute "style"/, 'style');
  rejects(oddsRule({ patch: { role: 'button', onclick: 'x()' } }), /disallowed attribute "onclick"/, 'onclick');
  rejects(oddsRule({ patch: { role: 'button', 'aria-checked': 'true' } }), /disallowed attribute/, 'aria-checked');
  for (const role of ['tab', 'checkbox', 'presentation', 'none', 'Button', 'button link', '', 7]) {
    rejects(oddsRule({ patch: { role } }), /patch\.role is not an allowed role/, `role ${String(role)}`);
  }
  for (const role of ['button', 'link', 'dialog', 'alert', 'status', 'region', 'group', 'list', 'listitem']) {
    accepts(oddsRule({ patch: { role } }), `role ${role}`);
  }
  rejects(oddsRule({ patch: {} }), /at least one attribute/, 'empty patch');
  rejects(oddsRule({ patch: 'role=button' }), /patch must be an object/, 'patch type');
  rejects(oddsRule({ patch: undefined }), /patch must be an object/, 'missing patch');
});

test('schema: attribute values are restricted', () => {
  rejects(oddsRule({ patch: { role: 'button', tabindex: '1' } }), /tabindex must be "0" or "-1"/, 'positive tabindex');
  rejects(oddsRule({ patch: { role: 'button', tabindex: 0 } }), /tabindex must be "0" or "-1"/, 'numeric tabindex');
  accepts(oddsRule({ patch: { role: 'button', tabindex: '-1' } }), 'tabindex -1');
  rejects(oddsRule({ patch: { role: 'button', 'aria-label': '   ' } }), /aria-label must be a non-empty string/, 'blank label');
  rejects(oddsRule({ patch: { role: 'button', 'aria-label': 5 } }), /aria-label must be a non-empty string/, 'label type');
  rejects(oddsRule({ patch: { role: 'group', 'aria-labelledby': 'a  b' } }), /aria-labelledby must be/, 'idrefs spacing');
  rejects(oddsRule({ patch: { role: 'group', 'aria-describedby': '' } }), /aria-describedby must be/, 'empty idrefs');
  rejects(oddsRule({ patch: { role: 'group', 'aria-controls': 3 } }), /aria-controls must be/, 'idrefs type');
  rejects(oddsRule({ patch: { 'aria-live': 'rude' } }), /aria-live must be/, 'aria-live');
  rejects(oddsRule({ patch: { 'aria-atomic': true } }), /aria-atomic must be "true" or "false"/, 'aria-atomic');
  rejects(oddsRule({ patch: { role: 'dialog', 'aria-modal': 'yes' } }), /aria-modal must be "true" or "false"/, 'aria-modal');
});

// A state is only loadable on a role that supports it, so each case below
// declares a native role, which is checked against the element on apply.
const onNative = (patch: Record<string, unknown>) => oddsRule({ patch, targetHasNativeRole: true });

test('schema: a state attribute takes a binding, never a literal', () => {
  for (const name of ['aria-expanded', 'aria-selected', 'aria-pressed', 'aria-invalid']) {
    rejects(onNative({ [name]: 'true' }), /must be a binding/, `${name} literal`);
    rejects(onNative({ [name]: true }), /must be a binding/, `${name} boolean`);
    rejects(onNative({ [name]: {} }), /bind must be an object/, `${name} empty`);
    rejects(onNative({ [name]: { bind: { when: 'visible' } } }), /bind\.selector/, `${name} no selector`);
    rejects(onNative({ [name]: { bind: { selector: '#p', when: 'hidden' } } }), /bind\.when/, `${name} when`);
    rejects(
      onNative({ [name]: { bind: { selector: '#p', when: 'has-class' } } }),
      /bind\.class must be one class name/,
      `${name} has-class without class`,
    );
    rejects(
      onNative({ [name]: { bind: { selector: '#p', when: 'has-class', class: 'a b' } } }),
      /bind\.class must be one class name/,
      `${name} two classes`,
    );
    rejects(
      onNative({ [name]: { bind: { selector: '#p', when: 'visible', class: 'open' } } }),
      /bind\.class is only allowed/,
      `${name} stray class`,
    );
    accepts(onNative({ [name]: { bind: { selector: '#p', when: 'present' } } }), `${name} present`);
    accepts(onNative({ [name]: { bind: { selector: '#p', when: 'has-class', class: 'open' } } }), `${name} has-class`);
  }
});

// M5. Each of these loaded before: a state the control cannot have.
test('schema: a state needs a role, and a role that supports it', () => {
  const bound = { bind: { selector: '#p', when: 'visible' } };
  for (const name of ['aria-expanded', 'aria-selected', 'aria-pressed', 'aria-invalid']) {
    rejects(oddsRule({ patch: { [name]: bound } }), /a state attribute needs a role/, `${name} on an element with no role`);
    rejects(
      oddsRule({ patch: { [name]: bound }, targetHasNativeRole: false }),
      /a state attribute needs a role/,
      `${name}, native role denied`,
    );
  }
  rejects(oddsRule({ patch: { 'aria-modal': 'true' } }), /a state attribute needs a role/, 'aria-modal on no role');

  // The small role-to-state table: of the roles a patch may set, a button
  // can be pressed or expanded, a link can be expanded, and nothing else
  // takes any of the four.
  const supported: Record<string, string[]> = { button: ['aria-expanded', 'aria-pressed'], link: ['aria-expanded'] };
  for (const role of ['button', 'link', 'dialog', 'alert', 'status', 'region', 'group', 'list', 'listitem']) {
    for (const name of ['aria-expanded', 'aria-selected', 'aria-pressed', 'aria-invalid']) {
      const rule = oddsRule({ patch: { role, [name]: bound } });
      if ((supported[role] ?? []).includes(name)) accepts(rule, `${name} on ${role}`);
      else rejects(rule, new RegExp(`patch\\.${name} is not supported on role "${role}"`), `${name} on ${role}`);
    }
    const modal = oddsRule({ patch: { role, 'aria-modal': 'true' } });
    if (role === 'dialog') accepts(modal, 'aria-modal on dialog');
    else rejects(modal, new RegExp(`patch\\.aria-modal is not supported on role "${role}"`), `aria-modal on ${role}`);
  }
});

test('schema: one binding cannot give several matches one state', () => {
  const bound = { bind: { selector: '#p1', when: 'visible' } };
  rejects(
    oddsRule({ selector: '.toggle', expectedMatches: 3, patch: { 'aria-expanded': bound }, targetHasNativeRole: true }),
    /a state binding needs "expectedMatches": 1/,
    'three toggles, one panel',
  );
  rejects(
    oddsRule({ selector: '.tab', expectedMatches: 2, patch: { role: 'button', 'aria-pressed': bound } }),
    /a state binding needs "expectedMatches": 1/,
    'two buttons, one state',
  );
  accepts(oddsRule({ expectedMatches: 1, patch: { 'aria-expanded': bound }, targetHasNativeRole: true }), 'one toggle');
  // Attributes that are not states may still go to several matches.
  accepts(oddsRule({ selector: '.cell', expectedMatches: 3, patch: { role: 'listitem' } }), 'three list items');
});

test('schema: a binding to an element that is always there is a literal, and is rejected', () => {
  for (const selector of ['html', 'body', ':root', '*', ' HTML ', 'Body', '#panel, html', '*, #panel']) {
    for (const when of ['present', 'visible']) {
      rejects(
        onNative({ 'aria-pressed': { bind: { selector, when } } }),
        /bind\.selector must name an element that can change/,
        `${selector} ${when}`,
      );
    }
    rejects(
      onNative({ 'aria-pressed': { bind: { selector, when: 'has-class', class: 'open' } } }),
      /bind\.selector must name an element that can change/,
      `${selector} has-class`,
    );
  }
  // A class on the body is written as a selector that can stop matching.
  accepts(onNative({ 'aria-expanded': { bind: { selector: 'body.menu-open', when: 'present' } } }), 'body.menu-open');
  accepts(onNative({ 'aria-expanded': { bind: { selector: 'html > body > #panel', when: 'visible' } } }), 'a descendant');
});

test('schema: a naming attribute needs a role', () => {
  rejects(oddsRule({ patch: { 'aria-label': 'Home win, 2.10' } }), /naming attribute needs a role/, 'aria-label alone');
  rejects(oddsRule({ patch: { 'aria-labelledby': 'title' } }), /naming attribute needs a role/, 'aria-labelledby alone');
  rejects(
    oddsRule({ patch: { 'aria-label': 'Home win, 2.10', tabindex: '0' }, targetHasNativeRole: false }),
    /naming attribute needs a role/,
    'explicit false',
  );
  rejects(
    oddsRule({ patch: { 'aria-label': 'Home win, 2.10' }, targetHasNativeRole: 'yes' }),
    /targetHasNativeRole must be a boolean/,
    'wrong type',
  );
  accepts(oddsRule({ patch: { 'aria-label': 'Home win, 2.10' }, targetHasNativeRole: true }), 'native role declared');
  accepts(oddsRule({ patch: { role: 'group', 'aria-labelledby': 'title' } }), 'role in the patch');
  // A description is not a name and needs no role.
  accepts(oddsRule({ patch: { 'aria-describedby': 'hint' } }), 'description only');
});

test('schema: expectedMatches must be a positive integer', () => {
  for (const expectedMatches of [0, -1, 1.5, '1', null, undefined, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 60]) {
    rejects(oddsRule({ expectedMatches }), /expectedMatches must be a positive integer/, String(expectedMatches));
  }
  accepts(oddsRule({ expectedMatches: 3 }), 'three');
});

test('schema: keyboardActivation needs a role the keyboard activates, and a place in the tab order', () => {
  for (const role of ['dialog', 'alert', 'status', 'region', 'group', 'list', 'listitem']) {
    rejects(
      oddsRule({ patch: { role, tabindex: '0', keyboardActivation: true } }),
      /keyboardActivation requires patch\.role "button" or "link"/,
      `role ${role}`,
    );
  }
  rejects(
    oddsRule({ patch: { tabindex: '0', keyboardActivation: true } }),
    /keyboardActivation requires patch\.role "button" or "link"/,
    'no role',
  );
  rejects(
    oddsRule({ patch: { 'aria-label': 'Go', tabindex: '0', keyboardActivation: true }, targetHasNativeRole: true }),
    /keyboardActivation requires patch\.role "button" or "link"/,
    'native role only',
  );
  rejects(oddsRule({ patch: { role: 'button', keyboardActivation: 'true' } }), /must be a boolean/, 'string');
  accepts(oddsRule({ patch: { role: 'link', keyboardActivation: false } }), 'false needs no role');

  // M5. A control that answers keys it can never receive.
  rejects(
    oddsRule({ patch: { role: 'button', keyboardActivation: true } }),
    /keyboardActivation requires patch\.tabindex "0"/,
    'no tabindex',
  );
  rejects(
    oddsRule({ patch: { role: 'button', tabindex: '-1', keyboardActivation: true } }),
    /keyboardActivation requires patch\.tabindex "0"/,
    'tabindex -1',
  );
  accepts(oddsRule({ patch: { role: 'button', tabindex: '0', keyboardActivation: true } }), 'button in the tab order');
  // A link is activated by Enter; see the keyboard tests.
  accepts(oddsRule({ patch: { role: 'link', tabindex: '0', keyboardActivation: true } }), 'link in the tab order');
});

test('schema: a malformed or contradictory expect is rejected', () => {
  rejects(oddsRule({ expect: { ...FULL_EXPECT, axRole: 'AXLink' } }), /contradictory.*cannot surface as AXLink/, 'button as link');
  rejects(oddsRule({ expect: { axRole: 'AXCheckBox' } }), /contradictory/, 'button without aria-pressed as a checkbox');
  rejects(oddsRule({ patch: { role: 'link' }, expect: { axRole: 'AXButton' } }), /contradictory/, 'link as button');
  rejects(oddsRule({ patch: { role: 'list' }, expect: { axRole: 'AXGroup' } }), /contradictory/, 'list as group');
  rejects(oddsRule({ patch: { role: 'dialog' }, expect: { axRole: 'AXButton' } }), /contradictory/, 'dialog as button');
  rejects(
    oddsRule({ expect: { ...FULL_EXPECT, axName: 'Away win, 3.40' } }),
    /contradictory.*axName differs from patch\.aria-label/,
    'name differs from the label',
  );
  rejects(
    oddsRule({
      expect: {
        resources: [
          { path: '/api/slip/add', initiatorType: 'fetch' },
          { path: '/api/slip/add', initiatorType: 'xmlhttprequest' },
        ],
      },
    }),
    /contradictory.*repeats a path/,
    'one path, two initiators',
  );
  accepts(oddsRule({ patch: { role: 'dialog', 'aria-labelledby': 'promo-title' }, expect: { axRole: 'AXGroup' } }), 'dialog');
  accepts(
    oddsRule({ patch: { role: 'group', 'aria-label': 'Slip', 'aria-labelledby': 'slip-title' }, expect: { axName: 'Bet slip' } }),
    'aria-labelledby wins over aria-label, so the name may differ',
  );
  accepts(oddsRule({ expect: { axName: '  Home   win,  2.10 ' } }), 'whitespace is collapsed');

  rejects(oddsRule({ expect: 'AXButton' }), /expect must be an object/, 'type');
  rejects(oddsRule({ expect: { axRole: 'button' } }), /expect\.axRole must be/, 'not an AX role');
  rejects(oddsRule({ expect: { axName: '' } }), /expect\.axName must be a non-empty string/, 'empty name');
  rejects(oddsRule({ expect: { dom: { selector: '#s' } } }), /textIncludes must be a non-empty string/, 'dom without text');
  rejects(oddsRule({ expect: { dom: { textIncludes: '1' } } }), /expect\.dom\.selector/, 'dom without selector');
  rejects(oddsRule({ expect: { resources: {} } }), /expect\.resources must be an array/, 'resources type');
  rejects(
    oddsRule({ expect: { resources: [{ path: '/api/slip/add?id=1', initiatorType: 'fetch' }] } }),
    /path must be an exact pathname/,
    'resource query',
  );
  rejects(
    oddsRule({ expect: { resources: [{ path: 'api/slip/add', initiatorType: 'fetch' }] } }),
    /path must be an exact pathname/,
    'relative resource',
  );
  rejects(
    oddsRule({ expect: { resources: [{ path: '/api/slip/add', initiatorType: 'FETCH' }] } }),
    /initiatorType must be/,
    'initiator type',
  );
});

// M9. A resource is expected on the document's own origin unless the rule
// names another, which must be one exact origin.
test('schema: a resource may name the one exact origin that serves it', () => {
  const [rule] = load(
    oddsRule({
      expect: {
        resources: [
          { path: '/api/slip/add', initiatorType: 'fetch' },
          { path: '/api/slip/add', initiatorType: 'fetch', origin: 'https://api.sportsbook.example' },
          { path: '/v1/odds', initiatorType: 'fetch', origin: 'https://api.sportsbook.example:443' },
        ],
      },
    }),
  ).rules;
  assert.deepEqual(rule.expect?.resources, [
    { path: '/api/slip/add', initiatorType: 'fetch' },
    { path: '/api/slip/add', initiatorType: 'fetch', origin: 'https://api.sportsbook.example' },
    { path: '/v1/odds', initiatorType: 'fetch', origin: 'https://api.sportsbook.example' },
  ]);
  for (const origin of ['https://*.sportsbook.example', 'https://api.sportsbook.example/', 'api.sportsbook.example', 'http://api.sportsbook.example', 7, null]) {
    rejects(
      oddsRule({ expect: { resources: [{ path: '/api/slip/add', initiatorType: 'fetch', origin }] } }),
      /expect\.resources\[0\]\.origin/,
      `origin ${String(origin)}`,
    );
  }
  rejects(
    oddsRule({
      expect: {
        resources: [
          { path: '/api/slip/add', initiatorType: 'fetch', origin: 'https://api.sportsbook.example' },
          { path: '/api/slip/add', initiatorType: 'beacon', origin: 'https://api.sportsbook.example:443' },
        ],
      },
    }),
    /contradictory.*repeats a path/,
    'one origin and path, twice',
  );
});

test('schema: a scope that breaks the scope rules is rejected', () => {
  rejects(oddsRule({ scope: { ...SCOPE, host: 'sportsbook.example' } }), /http scope must use host/, 'http public host');
  rejects(oddsRule({ scope: { scheme: 'http', host: '127.0.0.1', path: '/', frame: 'top' } }), /explicit port/, 'no port');
  rejects(
    oddsRule({ scope: { scheme: 'https', host: 'elsewhere.example', path: '/', frame: 'top' } }),
    /not on the allowlist/,
    'off allowlist',
  );
  rejects(oddsRule({ scope: { ...SCOPE, host: 'user@127.0.0.1' } }), /user-info/, 'user-info');
  rejects(
    oddsRule({ scope: { scheme: 'https', host: '*.sportsbook.example', path: '/', frame: 'top' } }),
    /wildcard/,
    'wildcard',
  );
  rejects(oddsRule({ scope: { ...SCOPE, pathname: '/*' } }), /exactly one of/, 'path and pathname');
  rejects(oddsRule({ scope: { ...SCOPE, path: undefined, pathname: '/event/:id?' } }), /scope\.pathname/, 'pattern');
  rejects(oddsRule({ scope: { ...SCOPE, frame: 'any' } }), /scope\.frame/, 'frame');
  rejects(oddsRule({ scope: undefined }), /scope must be an object/, 'missing scope');
});

test('schema: override needs a review note', () => {
  rejects(oddsRule({ override: true }), /override requires "overrideReviewed"/, 'no note');
  rejects(oddsRule({ override: true, overrideReviewed: '' }), /overrideReviewed must be a non-empty note/, 'empty note');
  rejects(oddsRule({ override: true, overrideReviewed: '   ' }), /overrideReviewed must be a non-empty note/, 'blank note');
  rejects(oddsRule({ override: true, overrideReviewed: 7 }), /overrideReviewed must be a non-empty note/, 'note type');
  rejects(oddsRule({ override: false }), /override requires "overrideReviewed"/, 'false still needs the note');
  rejects(oddsRule({ override: 'yes', overrideReviewed: 'Reviewed in R-3.' }), /override must be a boolean/, 'type');
  accepts(oddsRule({ override: true, overrideReviewed: 'Reviewed in R-3.' }), 'with note');
});

test('schema: live.actionClass is one of the six allowed classes', () => {
  for (const actionClass of [
    'add-selection',
    'remove-selection',
    'toggle-section',
    'switch-tab',
    'enter-stake',
    'dismiss-overlay',
  ]) {
    accepts(oddsRule({ live: { actionClass } }), actionClass);
  }
  for (const actionClass of ['place-bet', 'log-in', 'deposit', '', 3]) {
    rejects(oddsRule({ live: { actionClass } }), /not an allowed action class/, String(actionClass));
  }
  rejects(oddsRule({ live: 'add-selection' }), /rule\.live must be an object/, 'type');
});

test('schema: selector must be a non-empty string', () => {
  rejects(oddsRule({ selector: '' }), /rule\.selector/, 'empty');
  rejects(oddsRule({ selector: undefined }), /rule\.selector/, 'missing');
  rejects(oddsRule({ selector: ['#a'] }), /rule\.selector/, 'array');
});

test('schema: one bad rule invalidates only itself', () => {
  const result = load(
    oddsRule(),
    oddsRule({ id: 'bad-role', patch: { role: 'tab' } }),
    'not a rule',
    oddsRule({ id: 'also-good', selector: '#b' }),
  );
  assert.equal(result.ok, true);
  assert.deepEqual(
    result.rules.map((rule) => rule.id),
    ['fixture-odds-cell', 'also-good'],
  );
  assert.deepEqual(
    result.invalid.map((entry) => [entry.index, entry.id]),
    [
      [1, 'bad-role'],
      [2, undefined],
    ],
  );
});

test('schema: a malformed bundle loads nothing', () => {
  for (const input of [null, 'rules', [], { rules: [] }, { version: 2, rules: [] }, { version: 1 }, { version: 1, rules: {} }]) {
    const result = validateBundle(input, ALLOWED);
    assert.equal(result.ok, false, JSON.stringify(input));
    assert.deepEqual(result.rules, []);
    assert.ok(result.errors.length > 0);
  }
});

test('schema: the allowlist holds exact origins only', () => {
  assert.deepEqual(validateAllowlist(ALLOWLIST), { ok: true, origins: [ORIGIN, LIVE_ORIGIN], errors: [] });
  assert.deepEqual(validateAllowlist({ version: 1, origins: [] }), { ok: true, origins: [], errors: [] });
  assert.deepEqual(validateAllowlist({ version: 1, origins: ['https://sportsbook.example:443'] }).origins, [LIVE_ORIGIN]);
  for (const input of [
    null,
    [],
    { origins: [ORIGIN] },
    { version: 2, origins: [ORIGIN] },
    { version: 1, origins: ORIGIN },
    { version: 1, origins: [ORIGIN], hosts: [] },
    { version: 1, origins: ['https://*.sportsbook.example'] },
    { version: 1, origins: ['https://sportsbook.example/'] },
    { version: 1, origins: ['https://user@sportsbook.example'] },
    { version: 1, origins: ['http://sportsbook.example:8080'] },
    { version: 1, origins: ['http://127.0.0.1'] },
    { version: 1, origins: ['sportsbook.example'] },
    { version: 1, origins: [LIVE_ORIGIN, 'https://sportsbook.example:443'] },
    { version: 1, origins: [42] },
  ]) {
    const result = validateAllowlist(input);
    assert.equal(result.ok, false, JSON.stringify(input));
    assert.deepEqual(result.origins, [], 'an invalid allowlist yields no origins at all');
  }
});

// D-011 N3. An alert that is never announced is not an alert.
test('schema: role alert with aria-live off is rejected; aria-modal needs a dialog', () => {
  rejects(oddsRule({ patch: { role: 'alert', 'aria-live': 'off' } }), /aria-live "off" contradicts role "alert"/, 'alert, off');
  accepts(oddsRule({ patch: { role: 'alert', 'aria-live': 'assertive' } }), 'alert, assertive');
  accepts(oddsRule({ patch: { role: 'status', 'aria-live': 'off' } }), 'status, off');
  rejects(oddsRule({ patch: { role: 'region', 'aria-label': 'Slip', 'aria-modal': 'true' } }), /aria-modal is not supported on role "region"/, 'modal region');
  rejects(oddsRule({ patch: { 'aria-modal': 'true' } }), /a state attribute needs a role/, 'modal with no role');
});
