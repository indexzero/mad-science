import assert from 'node:assert/strict';
import { test } from 'node:test';

import { startCore } from '../src/core.ts';
import { BUILD, FakeClock, compile, flush, oddsRule, page, recorder } from './support/dom.ts';

type Keys = {
  doc: Document;
  cell: HTMLElement;
  clicks: () => number;
  key: (type: 'keydown' | 'keyup', key: string, init?: KeyboardEventInit, on?: Element) => KeyboardEvent;
  settle: () => Promise<void>;
};

// A clickable div repaired as a button, with a click counter standing in for
// the page's own action.
async function repaired(markup = '<div data-testid="odds-home">2.10<span id="inner">odds</span></div>'): Promise<Keys> {
  const dom = await page(markup);
  const doc = dom.window.document;
  const cell = doc.querySelector('[data-testid="odds-home"]') as HTMLElement;
  let count = 0;
  cell.addEventListener('click', () => {
    count += 1;
  });
  const clock = new FakeClock();
  startCore({
    window: dom.window,
    host: recorder().host(compile(oddsRule())),
    adapter: 'wkwebview',
    build: BUILD,
    clock,
  });
  return {
    doc,
    cell,
    clicks: () => count,
    key(type, key, init = {}, on = cell) {
      const event = new dom.window.KeyboardEvent(type, { key, bubbles: true, cancelable: true, ...init });
      on.dispatchEvent(event);
      return event;
    },
    async settle() {
      await flush();
      clock.advance(60);
      await flush();
    },
  };
}

test('keyboard: Enter fires one click on keydown', async () => {
  const { clicks, key } = await repaired();
  const down = key('keydown', 'Enter');
  assert.equal(clicks(), 1);
  assert.equal(down.defaultPrevented, false);
  key('keyup', 'Enter');
  assert.equal(clicks(), 1, 'keyup adds nothing');
});

test('keyboard: Enter repeats while held, as a native button does', async () => {
  const { clicks, key } = await repaired();
  key('keydown', 'Enter');
  key('keydown', 'Enter', { repeat: true });
  key('keydown', 'Enter', { repeat: true });
  assert.equal(clicks(), 3);
});

test('keyboard: Space fires on keyup and not on keydown', async () => {
  const { clicks, key } = await repaired();
  const down = key('keydown', ' ');
  assert.equal(clicks(), 0, 'nothing on keydown');
  assert.equal(down.defaultPrevented, true, 'the keydown default is prevented so the page does not scroll');
  key('keyup', ' ');
  assert.equal(clicks(), 1);
});

test('keyboard: held Space fires once', async () => {
  const { clicks, key } = await repaired();
  key('keydown', ' ');
  for (let index = 0; index < 5; index += 1) {
    const repeat = key('keydown', ' ', { repeat: true });
    assert.equal(repeat.defaultPrevented, true);
  }
  assert.equal(clicks(), 0);
  key('keyup', ' ');
  assert.equal(clicks(), 1);
  key('keyup', ' ');
  assert.equal(clicks(), 1, 'a second keyup without a keydown does nothing');
});

test('keyboard: a repeat with no first press does not arm Space', async () => {
  const { clicks, key } = await repaired();
  key('keydown', ' ', { repeat: true });
  key('keyup', ' ');
  assert.equal(clicks(), 0);
});

test('keyboard: a modifier does not fire', async () => {
  const { clicks, key } = await repaired();
  for (const modifier of ['ctrlKey', 'altKey', 'metaKey', 'shiftKey']) {
    key('keydown', 'Enter', { [modifier]: true });
    const down = key('keydown', ' ', { [modifier]: true });
    assert.equal(down.defaultPrevented, false, `${modifier}+Space is left to the page`);
    key('keyup', ' ', { [modifier]: true });
    key('keyup', ' ');
  }
  assert.equal(clicks(), 0);
  // A modifier that arrives between keydown and keyup cancels the press.
  key('keydown', ' ');
  key('keyup', ' ', { shiftKey: true });
  key('keyup', ' ');
  assert.equal(clicks(), 0);
});

test('keyboard: composition input does not fire', async () => {
  const { clicks, key } = await repaired();
  key('keydown', 'Enter', { isComposing: true });
  key('keydown', ' ', { isComposing: true });
  key('keyup', ' ', { isComposing: true });
  assert.equal(clicks(), 0);
});

test('keyboard: an event from a child target does not fire', async () => {
  const { clicks, key, doc } = await repaired();
  const inner = doc.getElementById('inner') as Element;
  const down = key('keydown', 'Enter', {}, inner);
  key('keydown', ' ', {}, inner);
  key('keyup', ' ', {}, inner);
  assert.equal(clicks(), 0);
  assert.equal(down.defaultPrevented, false);
  // Space pressed on the control but released on a child is not a press.
  key('keydown', ' ');
  key('keyup', ' ', {}, inner);
  key('keyup', ' ');
  assert.equal(clicks(), 0);
});

test('keyboard: other keys do nothing', async () => {
  const { clicks, key } = await repaired();
  for (const name of ['a', 'Tab', 'Escape', 'ArrowDown', 'Spacebar']) {
    const down = key('keydown', name);
    key('keyup', name);
    assert.equal(down.defaultPrevented, false, name);
  }
  assert.equal(clicks(), 0);
});

test('keyboard: a key the page already handled is not activated again', async () => {
  const dom = await page('<div data-testid="odds-home">2.10</div>');
  const cell = dom.window.document.querySelector('[data-testid="odds-home"]') as HTMLElement;
  let count = 0;
  cell.addEventListener('click', () => {
    count += 1;
  });
  // The page's own handler, registered first, consumes the key.
  cell.addEventListener('keydown', (event) => event.preventDefault());
  startCore({
    window: dom.window,
    host: recorder().host(compile(oddsRule())),
    adapter: 'wkwebview',
    build: BUILD,
    clock: new FakeClock(),
  });
  cell.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  cell.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
  cell.dispatchEvent(new dom.window.KeyboardEvent('keyup', { key: ' ', bubbles: true, cancelable: true }));
  assert.equal(count, 0);
});

test('keyboard: a patch without keyboardActivation adds no listener', async () => {
  const dom = await page('<div data-testid="odds-home">2.10</div>');
  const cell = dom.window.document.querySelector('[data-testid="odds-home"]') as HTMLElement;
  let count = 0;
  cell.addEventListener('click', () => {
    count += 1;
  });
  const rule = oddsRule({ patch: { role: 'button', 'aria-label': 'Home win, 2.10', tabindex: '0' } });
  startCore({
    window: dom.window,
    host: recorder().host(compile(rule)),
    adapter: 'wkwebview',
    build: BUILD,
    clock: new FakeClock(),
  });
  assert.equal(cell.getAttribute('role'), 'button');
  cell.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  assert.equal(count, 0);
});

// Counts key listeners the core adds, by watching addEventListener on one node.
function listenerSpy(element: Element): () => string[] {
  const added: string[] = [];
  const original = element.addEventListener.bind(element);
  element.addEventListener = ((type: string, listener: EventListener, options?: boolean | AddEventListenerOptions) => {
    added.push(type);
    original(type, listener, options);
  }) as typeof element.addEventListener;
  return () => added;
}

test('keyboard: a native button is never given a listener', async () => {
  // Without override the rule is skipped outright.
  const plain = await page('<button data-testid="odds-home"></button>');
  const plainButton = plain.window.document.querySelector('button') as HTMLButtonElement;
  const plainAdded = listenerSpy(plainButton);
  const plainLog = recorder();
  startCore({
    window: plain.window,
    host: plainLog.host(compile(oddsRule())),
    adapter: 'wkwebview',
    build: BUILD,
    clock: new FakeClock(),
  });
  assert.deepEqual(plainLog.kinds(), ['ready', 'skipped']);
  assert.deepEqual(plainAdded(), []);

  // Even a reviewed override, which does write the attributes, adds no key
  // listener to an element that is already keyboard operable.
  for (const markup of [
    '<button data-testid="odds-home"></button>',
    '<a href="/slip" data-testid="odds-home"></a>',
    '<input type="button" data-testid="odds-home">',
    '<details><summary data-testid="odds-home"></summary></details>',
  ]) {
    const dom = await page(markup);
    const control = dom.window.document.querySelector('[data-testid="odds-home"]') as HTMLElement;
    const added = listenerSpy(control);
    let clicks = 0;
    control.addEventListener('click', (event) => {
      event.preventDefault();
      clicks += 1;
    });
    const log = recorder();
    const rule = oddsRule({ override: true, overrideReviewed: 'Reviewed for the listener test.' });
    startCore({ window: dom.window, host: log.host(compile(rule)), adapter: 'wkwebview', build: BUILD, clock: new FakeClock() });
    assert.deepEqual(log.kinds(), ['ready', 'applied'], markup);
    assert.equal(control.getAttribute('aria-label'), 'Home win, 2.10', markup);
    assert.deepEqual(added(), ['click'], `${markup}: only the test's own click listener was added`);
    control.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
    control.dispatchEvent(new dom.window.KeyboardEvent('keyup', { key: ' ', bubbles: true, cancelable: true }));
    assert.equal(clicks, 0, `${markup}: the core synthesized no click`);
  }
});

test('keyboard: a repaired div gets exactly one keydown and one keyup listener', async () => {
  const dom = await page('<div data-testid="odds-home">2.10</div>');
  const cell = dom.window.document.querySelector('[data-testid="odds-home"]') as HTMLElement;
  const added = listenerSpy(cell);
  const core = startCore({
    window: dom.window,
    host: recorder().host(compile(oddsRule())),
    adapter: 'wkwebview',
    build: BUILD,
    clock: new FakeClock(),
  });
  core.evaluate();
  core.evaluate();
  assert.deepEqual(added(), ['keydown', 'keyup'], 'listeners are attached once, not once per evaluation');
});

test('keyboard: activation stops if the role is no longer button', async () => {
  const { cell, clicks, key } = await repaired();
  cell.setAttribute('role', 'link');
  key('keydown', 'Enter');
  key('keydown', ' ');
  key('keyup', ' ');
  assert.equal(clicks(), 0);
});

test('keyboard: listeners are removed when the rule is reverted', async () => {
  const { cell, clicks, key, doc, settle } = await repaired();
  const extra = doc.createElement('div');
  extra.setAttribute('data-testid', 'odds-home');
  (doc.body as Element).append(extra);
  await settle();
  assert.equal(cell.getAttribute('role'), null);
  key('keydown', 'Enter');
  const down = key('keydown', ' ');
  key('keyup', ' ');
  assert.equal(clicks(), 0);
  assert.equal(down.defaultPrevented, false);
});
