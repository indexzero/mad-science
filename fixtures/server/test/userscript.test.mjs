// Exercises the fixture user script against the real promo-overlay page and its
// real page script, in the mini DOM. The declarative repair is stood in for by
// applying the literal attributes of the promo rules from the real rule file.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';

import run from '../../../userscripts/fixture-promo-focus.js';
import { createFixtureServer } from '../server.mjs';
import { createWindow, MiniEvent, normalizeSpace, parseDocument } from '../test-support/mini-dom.mjs';
import { openPage, readJournal, resetJournal, RULES_DIR, USERSCRIPTS_DIR } from '../test-support/harness.mjs';

let fixture;
let base;
let promoRules;

before(async () => {
  fixture = await createFixtureServer({ port: 0 });
  base = fixture.url;
  const bundle = JSON.parse(await readFile(path.join(RULES_DIR, 'fixtures.rules.json'), 'utf8'));
  promoRules = bundle.rules.filter((rule) => rule.scope.path === '/promo-overlay.html');
});

after(async () => {
  await fixture.close();
});

beforeEach(async () => {
  await resetJournal(base);
});

// Applies the literal attributes the promo rules would add. Keyboard
// activation is the core's job and is not needed to test focus handling.
function applyPromoRules(document) {
  assert.equal(promoRules.length, 2);
  for (const rule of promoRules) {
    for (const target of document.querySelectorAll(rule.selector)) {
      for (const [name, value] of Object.entries(rule.patch)) {
        if (typeof value === 'string') target.setAttribute(name, value);
      }
    }
  }
}

async function openPromo({ repaired = true } = {}) {
  const page = await openPage(base, 'promo-overlay.html');
  if (repaired) applyPromoRules(page.document);
  const controller = new AbortController();
  const reports = [];
  const start = () => run({
    document: page.document,
    window: page.window,
    report: (event) => reports.push(event),
    signal: controller.signal
  });
  const el = (id) => page.document.getElementById(id);
  return { ...page, controller, reports, start, el, close: el('promo-close'), promo: el('promo'), pageRoot: el('page') };
}

const statusText = (ctx) => normalizeSpace(ctx.el('status').textContent);

describe('fixture-promo-focus', () => {
  test('does nothing while the overlay is hidden', async () => {
    const ctx = await openPromo();
    const before = ctx.document.documentElement.outerHTML;
    ctx.start();
    ctx.advance(299);
    await ctx.settle();
    assert.equal(ctx.document.documentElement.outerHTML, before);
    assert.equal(ctx.document.activeElement, ctx.document.body);
  });

  test('on open: sets inert on #page and moves focus to the close control', async () => {
    const ctx = await openPromo();
    ctx.start();
    ctx.advance(300);
    await ctx.settle();
    assert.equal(ctx.promo.hidden, false);
    assert.equal(ctx.pageRoot.hasAttribute('inert'), true);
    assert.equal(ctx.document.activeElement, ctx.close);
    // inert is set on #page only: the overlay and the status line stay live.
    assert.deepEqual(ctx.document.querySelectorAll('[inert]').map((element) => element.id), ['page']);
  });

  test('on close with nothing focused before: removes inert and focuses the h1', async () => {
    const ctx = await openPromo();
    const heading = ctx.document.querySelector('h1');
    ctx.start();
    ctx.advance(300);
    await ctx.settle();

    ctx.close.click();
    await ctx.settle();

    assert.equal(ctx.promo.hidden, true);
    assert.equal(ctx.pageRoot.hasAttribute('inert'), false);
    assert.equal(heading.getAttribute('tabindex'), '-1');
    assert.equal(ctx.document.activeElement, heading);

    // The tabindex was only for this focus move and goes when focus moves on.
    ctx.el('refresh-fixtures').focus();
    assert.equal(ctx.document.activeElement, ctx.el('refresh-fixtures'));
    assert.equal(heading.hasAttribute('tabindex'), false);
  });

  test('on close: returns focus to the element that had it when the overlay opened', async () => {
    const ctx = await openPromo();
    const remembered = ctx.el('refresh-fixtures');
    remembered.focus();
    ctx.start();
    ctx.advance(300);
    await ctx.settle();
    assert.equal(ctx.document.activeElement, ctx.close);
    remembered.focus();
    assert.equal(ctx.document.activeElement, ctx.close, 'the background cannot take focus while #page is inert');

    ctx.close.click();
    await ctx.settle();

    assert.equal(ctx.pageRoot.hasAttribute('inert'), false);
    assert.equal(ctx.document.activeElement, remembered);
    assert.equal(ctx.document.querySelector('h1').hasAttribute('tabindex'), false, 'the h1 is not touched');
  });

  test('handles an overlay that is already open when the script starts', async () => {
    const ctx = await openPromo();
    ctx.advance(300);
    await ctx.settle();
    assert.equal(ctx.pageRoot.hasAttribute('inert'), false);
    ctx.start();
    assert.equal(ctx.pageRoot.hasAttribute('inert'), true);
    assert.equal(ctx.document.activeElement, ctx.close);
  });

  test('focuses the close control when it becomes focusable a moment after opening', async () => {
    const ctx = await openPromo({ repaired: false });
    ctx.start();
    ctx.advance(300);
    await ctx.settle();
    assert.equal(ctx.pageRoot.hasAttribute('inert'), true);
    assert.equal(ctx.document.activeElement, ctx.document.body, 'an unrepaired div cannot take focus');

    applyPromoRules(ctx.document);
    await ctx.settle();
    assert.equal(ctx.document.activeElement, ctx.close);
  });

  test('does not pull focus out of the overlay once it is inside', async () => {
    const ctx = await openPromo();
    ctx.start();
    ctx.advance(300);
    await ctx.settle();
    ctx.el('promo-claim').focus();
    ctx.promo.classList.add('seen');
    await ctx.settle();
    assert.equal(ctx.document.activeElement, ctx.el('promo-claim'));
  });

  test('never activates the close control or the claim control', async () => {
    const ctx = await openPromo();
    let clicks = 0;
    for (const id of ['promo-close', 'promo-claim']) {
      ctx.el(id).addEventListener('click', () => {
        clicks += 1;
      });
    }
    ctx.start();
    ctx.advance(300);
    await ctx.settle();
    ctx.advance(600000);
    await ctx.settle();

    assert.equal(clicks, 0);
    assert.equal(ctx.promo.hidden, false, 'the overlay is still open');
    assert.equal(statusText(ctx), 'No action yet');
    assert.deepEqual(await readJournal(base), [], 'the script made no API call');
    assert.deepEqual(ctx.reports, []);

    const source = await readFile(path.join(USERSCRIPTS_DIR, 'fixture-promo-focus.js'), 'utf8');
    for (const banned of ['.click(', 'dispatchEvent', 'fetch(', 'XMLHttpRequest', 'sendBeacon', 'eval(', 'innerHTML', 'promo-claim']) {
      assert.ok(!source.includes(banned), `the user script must not use ${banned}`);
    }
    assert.ok(!/https?:\/\//.test(source), 'the user script names no URL');
  });

  test('stops observing when the signal aborts and takes back what it added', async () => {
    const ctx = await openPromo();
    ctx.start();
    ctx.advance(300);
    await ctx.settle();
    assert.equal(ctx.pageRoot.hasAttribute('inert'), true);

    ctx.controller.abort();
    assert.equal(ctx.pageRoot.hasAttribute('inert'), false, 'inert is removed on abort');

    // After the abort the script reacts to nothing.
    ctx.close.click();
    await ctx.settle();
    assert.equal(ctx.promo.hidden, true);
    assert.equal(ctx.document.querySelector('h1').hasAttribute('tabindex'), false);
    ctx.promo.hidden = false;
    await ctx.settle();
    assert.equal(ctx.pageRoot.hasAttribute('inert'), false);
  });

  test('does nothing when the signal is already aborted', async () => {
    const ctx = await openPromo();
    ctx.controller.abort();
    ctx.start();
    ctx.advance(300);
    await ctx.settle();
    assert.equal(ctx.pageRoot.hasAttribute('inert'), false);
    assert.equal(ctx.document.activeElement, ctx.document.body);
  });

  test('a full open and close leaves the page as it would be without the script', async () => {
    const scripted = await openPromo();
    scripted.start();
    const control = await openPromo();
    for (const ctx of [scripted, control]) {
      ctx.advance(300);
      await ctx.settle();
      ctx.close.click();
      await ctx.settle();
    }
    // Move focus off the h1 so the borrowed tabindex is released.
    scripted.el('refresh-fixtures').focus();
    assert.equal(scripted.document.documentElement.outerHTML, control.document.documentElement.outerHTML);
    assert.equal((await readJournal(base)).length, 2, 'one close call per page, both made by the test');
  });

  test('never throws into the page', () => {
    assert.doesNotThrow(() => run());
    assert.doesNotThrow(() => run(null));
    assert.doesNotThrow(() => run({}));
    assert.doesNotThrow(() => run({ document: {}, window: {} }));

    // A page with none of the fixture's elements.
    const bare = parseDocument('<!doctype html><html lang="en"><head><title>Bare</title></head><body><p>Nothing here</p></body></html>');
    const { window } = createWindow(bare);
    assert.doesNotThrow(() => run({ document: bare, window, report() {}, signal: new AbortController().signal }));

    // An overlay with no close control, no #page, and no h1.
    const partial = parseDocument('<!doctype html><html lang="en"><head><title>Partial</title></head><body><div id="promo"></div></body></html>');
    const partialWindow = createWindow(partial).window;
    assert.doesNotThrow(() => run({ document: partial, window: partialWindow, report() {}, signal: new AbortController().signal }));
    assert.doesNotThrow(() => partial.getElementById('promo').toggleAttribute('hidden'));

    // A window whose APIs throw.
    const hostile = parseDocument('<!doctype html><html lang="en"><head><title>Hostile</title></head><body><div id="promo"></div></body></html>');
    const hostileWindow = createWindow(hostile).window;
    hostileWindow.getComputedStyle = () => {
      throw new Error('boom');
    };
    assert.doesNotThrow(() => run({ document: hostile, window: hostileWindow, signal: new AbortController().signal }));
  });

  test('a later failure inside the observer does not reach the page', async () => {
    const ctx = await openPromo();
    ctx.start();
    ctx.window.getComputedStyle = () => {
      throw new Error('boom');
    };
    const failures = [];
    const onFailure = (error) => failures.push(error);
    process.on('uncaughtException', onFailure);
    process.on('unhandledRejection', onFailure);
    try {
      ctx.advance(300);
      await ctx.settle();
      ctx.promo.dispatchEvent(new MiniEvent('transitionend'));
      await ctx.settle();
    } finally {
      process.off('uncaughtException', onFailure);
      process.off('unhandledRejection', onFailure);
    }
    assert.deepEqual(failures, []);
  });
});
