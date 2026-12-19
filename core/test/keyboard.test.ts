import assert from 'node:assert/strict';
import { test } from 'node:test';

import { startCore } from '../src/core.ts';
import type { Core } from '../src/core.ts';
import { ALLOWED, BUILD, FakeClock, compile, flush, oddsRule, page, recorder } from './support/dom.ts';
import type { Recorder } from './support/dom.ts';

type Keys = {
  core: Core;
  win: any;
  doc: Document;
  cell: HTMLElement;
  log: Recorder;
  clicks: () => number;
  // Dispatches one key event and returns it. The core decides what a key does
  // in a task of its own, Enter at the latest 100 ms after its keydown;
  // `decide` lets that time pass.
  key: (type: 'keydown' | 'keyup', key: string, init?: KeyboardEventInit, on?: Element) => KeyboardEvent;
  decide: () => void;
  settle: () => Promise<void>;
};

const CELL = '<div data-testid="odds-home"><span id="inner">2.10</span></div>';

// A clickable div repaired as a button, with a click counter standing in for
// the page's own action. `before` runs before the core starts, which is where
// a page's own listeners are registered.
async function repaired(
  markup = CELL,
  rule: Record<string, unknown> = oddsRule(),
  before: (doc: Document, cell: HTMLElement) => void = () => {},
): Promise<Keys> {
  const dom = await page(markup);
  const doc = dom.window.document;
  const cell = doc.querySelector('[data-testid="odds-home"]') as HTMLElement;
  let count = 0;
  cell.addEventListener('click', () => {
    count += 1;
  });
  before(doc, cell);
  const clock = new FakeClock();
  const log = recorder();
  const core = startCore({
    window: dom.window,
    host: log.host(compile(rule)),
    adapter: 'wkwebview',
    build: BUILD,
    allowlist: ALLOWED,
    clock,
  });
  return {
    core,
    win: dom.window,
    doc,
    cell,
    log,
    clicks: () => count,
    key(type, key, init = {}, on = cell) {
      const event = new dom.window.KeyboardEvent(type, { key, bubbles: true, cancelable: true, composed: true, ...init });
      on.dispatchEvent(event);
      return event;
    },
    decide: () => clock.advance(100),
    async settle() {
      await flush();
      clock.advance(60);
      await flush();
    },
  };
}

test('keyboard: Enter fires one click, decided after the keydown has been dispatched', async () => {
  const { clicks, key, decide } = await repaired();
  const down = key('keydown', 'Enter');
  assert.equal(clicks(), 0, 'nothing happens while the event is still being handled');
  decide();
  assert.equal(clicks(), 1);
  assert.equal(down.defaultPrevented, false);
  key('keyup', 'Enter');
  decide();
  assert.equal(clicks(), 1, 'keyup adds nothing');
});

test('keyboard: a held Enter fires once, not once per repeat', async () => {
  const { clicks, key, decide } = await repaired();
  key('keydown', 'Enter');
  for (let index = 0; index < 30; index += 1) key('keydown', 'Enter', { repeat: true });
  decide();
  assert.equal(clicks(), 1);
  // A repeat with no first press is no press either.
  key('keydown', 'Enter', { repeat: true });
  decide();
  assert.equal(clicks(), 1);
});

test('keyboard: Space fires on keyup and not on keydown', async () => {
  const { clicks, key, decide } = await repaired();
  const down = key('keydown', ' ');
  decide();
  assert.equal(clicks(), 0, 'nothing on keydown');
  assert.equal(down.defaultPrevented, true, 'the keydown default is prevented so the page does not scroll');
  const up = key('keyup', ' ');
  assert.equal(clicks(), 0, 'nothing while the keyup is still being handled');
  decide();
  assert.equal(clicks(), 1);
  assert.equal(up.defaultPrevented, false);
});

test('keyboard: held Space fires once', async () => {
  const { clicks, key, decide } = await repaired();
  key('keydown', ' ');
  for (let index = 0; index < 5; index += 1) {
    const repeat = key('keydown', ' ', { repeat: true });
    assert.equal(repeat.defaultPrevented, true);
  }
  decide();
  assert.equal(clicks(), 0);
  key('keyup', ' ');
  decide();
  assert.equal(clicks(), 1);
  key('keyup', ' ');
  decide();
  assert.equal(clicks(), 1, 'a second keyup without a keydown does nothing');
});

test('keyboard: a repeat with no first press does not arm Space', async () => {
  const { clicks, key, decide } = await repaired();
  key('keydown', ' ', { repeat: true });
  key('keyup', ' ');
  decide();
  assert.equal(clicks(), 0);
});

test('keyboard: a modifier does not fire', async () => {
  const { clicks, key, decide } = await repaired();
  for (const modifier of ['ctrlKey', 'altKey', 'metaKey', 'shiftKey']) {
    key('keydown', 'Enter', { [modifier]: true });
    const down = key('keydown', ' ', { [modifier]: true });
    assert.equal(down.defaultPrevented, false, `${modifier}+Space is left to the page`);
    key('keyup', ' ', { [modifier]: true });
    key('keyup', ' ');
    decide();
  }
  assert.equal(clicks(), 0);
  // A modifier that arrives between keydown and keyup cancels the press.
  key('keydown', ' ');
  key('keyup', ' ', { shiftKey: true });
  key('keyup', ' ');
  decide();
  assert.equal(clicks(), 0);
});

test('keyboard: composition input does not fire', async () => {
  const { clicks, key, decide } = await repaired();
  key('keydown', 'Enter', { isComposing: true });
  key('keydown', ' ', { isComposing: true });
  key('keyup', ' ', { isComposing: true });
  decide();
  assert.equal(clicks(), 0);
});

test('keyboard: an event from a child target does not fire', async () => {
  const { clicks, key, decide, doc } = await repaired();
  const inner = doc.getElementById('inner') as Element;
  const down = key('keydown', 'Enter', {}, inner);
  const space = key('keydown', ' ', {}, inner);
  key('keyup', ' ', {}, inner);
  decide();
  assert.equal(clicks(), 0);
  assert.equal(down.defaultPrevented, false);
  assert.equal(space.defaultPrevented, false);
  // Space pressed on the control but released on a child is not a press.
  key('keydown', ' ');
  key('keyup', ' ', {}, inner);
  key('keyup', ' ');
  decide();
  assert.equal(clicks(), 0);
});

test('keyboard: other keys do nothing', async () => {
  const { clicks, key, decide } = await repaired();
  for (const name of ['a', 'Tab', 'Escape', 'ArrowDown', 'Spacebar', 'NumpadEnter']) {
    const down = key('keydown', name);
    key('keyup', name);
    decide();
    assert.equal(down.defaultPrevented, false, name);
  }
  assert.equal(clicks(), 0);
});

test('keyboard: a key the page already handled on the control is not activated again', async () => {
  // The page's own handler, registered first, consumes the key.
  const { clicks, key, decide } = await repaired(CELL, oddsRule(), (_doc, cell) => {
    cell.addEventListener('keydown', (event) => event.preventDefault());
  });
  key('keydown', 'Enter');
  key('keydown', ' ');
  key('keyup', ' ');
  decide();
  assert.equal(clicks(), 0);
});

// M7. A page that handles keys by delegation, the way React and most
// frameworks register them, runs its listener after the control's own. The
// core used to act at the control, saw nothing cancelled yet, and added a
// second activation.
test('keyboard: a page that handles Enter and Space by delegation gets one activation, not two', async () => {
  const delegated = (doc: Document): void => {
    doc.addEventListener('keydown', (event: any) => {
      if (!event.target.matches('[data-testid="odds-home"]')) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        event.target.click();
      }
      if (event.key === ' ') event.preventDefault();
    });
    doc.addEventListener('keyup', (event: any) => {
      if (event.target.matches('[data-testid="odds-home"]') && event.key === ' ') {
        event.preventDefault();
        event.target.click();
      }
    });
  };
  const { clicks, key, decide } = await repaired(CELL, oddsRule(), delegated);
  key('keydown', 'Enter');
  decide();
  assert.equal(clicks(), 1, 'one Enter, one click: the page made it');
  key('keydown', ' ');
  key('keyup', ' ');
  decide();
  assert.equal(clicks(), 2, 'one Space, one more click: the page made it');
});

test('keyboard: a delegated handler that clicks without cancelling the key is not doubled', async () => {
  const delegated = (doc: Document): void => {
    doc.addEventListener('keydown', (event: any) => {
      if (event.key === 'Enter') event.target.click();
    });
    doc.addEventListener('keyup', (event: any) => {
      if (event.key === ' ') event.target.click();
    });
  };
  const { clicks, key, decide } = await repaired(CELL, oddsRule(), delegated);
  const down = key('keydown', 'Enter');
  decide();
  assert.equal(down.defaultPrevented, false);
  assert.equal(clicks(), 1, 'the click that reached the control during the event stands in for the core’s');
  key('keydown', ' ');
  key('keyup', ' ');
  decide();
  assert.equal(clicks(), 2);
});

test('keyboard: a page handler that answers from a timer of its own is not doubled', async () => {
  // The page clicks from a zero-delay timer set while it handles the key. The
  // core queues its decision again at the end of the event, behind that timer.
  const dom = await page(CELL);
  const doc = dom.window.document;
  const cell = doc.querySelector('[data-testid="odds-home"]') as HTMLElement;
  const clock = new FakeClock();
  let count = 0;
  cell.addEventListener('click', () => {
    count += 1;
  });
  doc.addEventListener('keydown', (event: any) => {
    if (event.key === 'Enter') clock.setTimeout(() => event.target.click(), 0);
  });
  startCore({ window: dom.window, host: recorder().host(compile(oddsRule())), adapter: 'wkwebview', build: BUILD, allowlist: ALLOWED, clock });
  cell.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  clock.advance(100);
  assert.equal(count, 1);
});

test('keyboard: a cancel from an ancestor is respected, as a native button respects it', async () => {
  const cancelling = (doc: Document): void => {
    (doc.querySelector('main') as Element).addEventListener('keydown', (event) => event.preventDefault());
  };
  const { clicks, key, decide } = await repaired(`<main>${CELL}</main>`, oddsRule(), cancelling);
  key('keydown', 'Enter');
  decide();
  assert.equal(clicks(), 0, 'Enter cancelled by an ancestor does not activate');
  key('keydown', ' ');
  key('keyup', ' ');
  decide();
  assert.equal(clicks(), 0, 'Space whose keydown an ancestor cancelled does not activate');
});

test('keyboard: a cancel of the Space keyup from an ancestor is respected', async () => {
  const cancelling = (doc: Document): void => {
    doc.addEventListener('keyup', (event) => event.preventDefault());
  };
  const { clicks, key, decide } = await repaired(CELL, oddsRule(), cancelling);
  key('keydown', ' ');
  key('keyup', ' ');
  decide();
  assert.equal(clicks(), 0);
});

test('keyboard: a page that stops the key from propagating still gets one activation', async () => {
  // Stopping propagation is not cancelling: a native button still activates.
  const stopping = (doc: Document): void => {
    (doc.querySelector('main') as Element).addEventListener('keydown', (event) => event.stopPropagation());
    (doc.querySelector('main') as Element).addEventListener('keyup', (event) => event.stopPropagation());
  };
  const { clicks, key, decide } = await repaired(`<main>${CELL}</main>`, oddsRule(), stopping);
  key('keydown', 'Enter');
  decide();
  assert.equal(clicks(), 1);
  key('keydown', ' ');
  key('keyup', ' ');
  decide();
  assert.equal(clicks(), 2);
});

// N1. Space armed on one control used to stay armed after it was released
// somewhere else, and after focus left.
test('keyboard: Space released on another element, or after blur, leaves nothing armed', async () => {
  const { clicks, key, decide, doc, win } = await repaired(`${CELL}<button id="other">other</button>`);
  const other = doc.getElementById('other') as Element;
  key('keydown', ' ');
  key('keyup', ' ', {}, other);
  decide();
  assert.equal(clicks(), 0, 'released on another element');
  // Later: Space goes down on the other element and comes up on the control.
  key('keydown', ' ', {}, other);
  key('keyup', ' ');
  decide();
  assert.equal(clicks(), 0, 'a keyup with no keydown on the control is not a press');
  // Focus leaves between keydown and keyup.
  const { cell } = { cell: doc.querySelector('[data-testid="odds-home"]') as Element };
  key('keydown', ' ');
  cell.dispatchEvent(new win.FocusEvent('blur'));
  key('keyup', ' ');
  decide();
  assert.equal(clicks(), 0, 'blur disarms');
  // D-011 N1: another key coming up between Space down and Space up, as when
  // Tab is released after Space went down, does not disarm the press.
  key('keydown', ' ');
  key('keyup', 'Tab');
  key('keyup', ' ');
  decide();
  assert.equal(clicks(), 1, 'a rolled key does not cost the press');
});

// N1. A key typed in a field inside the patched element's shadow root is
// retargeted to the host on its way out. It is the field's key.
test('keyboard: a key typed inside the control’s shadow root is not the control’s', async () => {
  const { clicks, key, decide, cell, doc } = await repaired(
    '<div data-testid="odds-home"></div>',
    oddsRule({ patch: { role: 'button', tabindex: '0', keyboardActivation: true } }),
  );
  const root = cell.attachShadow({ mode: 'open' });
  const input = doc.createElement('input');
  root.append(input);
  const down = key('keydown', ' ', {}, input);
  key('keyup', ' ', {}, input);
  key('keydown', 'Enter', {}, input);
  decide();
  assert.equal(clicks(), 0);
  assert.equal(down.defaultPrevented, false, 'Space still types a space in the field');
  // The host itself still answers.
  key('keydown', 'Enter');
  decide();
  assert.equal(clicks(), 1);
});

test('keyboard: a patch without keyboardActivation answers no key', async () => {
  const rule = oddsRule({ patch: { role: 'button', 'aria-label': 'Home win, 2.10', tabindex: '0' } });
  const { cell, clicks, key, decide } = await repaired(CELL, rule);
  assert.equal(cell.getAttribute('role'), 'button');
  const down = key('keydown', ' ');
  key('keyup', ' ');
  key('keydown', 'Enter');
  decide();
  assert.equal(clicks(), 0);
  assert.equal(down.defaultPrevented, false);
});

// Counts listeners added to one target, by watching its addEventListener.
function listenerSpy(target: any): () => string[] {
  const added: string[] = [];
  const original = target.addEventListener.bind(target);
  target.addEventListener = (type: string, listener: EventListener, options?: boolean | AddEventListenerOptions) => {
    added.push(type);
    original(type, listener, options);
  };
  return () => added;
}

test('keyboard: a native control is never made to answer a key it already answers', async () => {
  // Without override the rule is skipped outright.
  const plain = await repaired('<button data-testid="odds-home"></button>');
  assert.deepEqual(plain.log.kinds(), ['ready', 'skipped']);
  plain.key('keydown', ' ');
  plain.key('keyup', ' ');
  plain.key('keydown', 'Enter');
  plain.decide();
  assert.equal(plain.clicks(), 0);

  // D-011 M5: not even a reviewed override is applied to a native control.
  // The page has a real control there, so the rule is skipped and nothing is
  // written or answered.
  for (const markup of [
    '<button data-testid="odds-home"></button>',
    '<input type="button" data-testid="odds-home">',
    '<details><summary data-testid="odds-home"></summary></details>',
    '<a href="/slip" data-testid="odds-home"></a>',
    '<select data-testid="odds-home"><option>a</option></select>',
    '<textarea data-testid="odds-home"></textarea>',
  ]) {
    const rule = oddsRule({ override: true, overrideReviewed: 'Reviewed for the listener test.' });
    const { log, doc, clicks, key, decide } = await repaired(markup, rule, (_doc, cell) => {
      // Keep jsdom from following a link when it is clicked.
      cell.addEventListener('click', (event) => event.preventDefault());
    });
    const before = doc.documentElement.outerHTML;
    assert.deepEqual(log.kinds(), ['ready', 'skipped'], markup);
    assert.equal(log.events[1].reason, 'author-semantics', markup);
    const down = key('keydown', ' ');
    key('keyup', ' ');
    key('keydown', 'Enter');
    decide();
    assert.equal(clicks(), 0, `${markup}: the core synthesized no click`);
    assert.equal(down.defaultPrevented, false, `${markup}: the key is left to the element`);
    assert.equal(doc.documentElement.outerHTML, before, `${markup}: nothing was written`);
  }
});

// M5. A link is activated by Enter alone.
test('keyboard: a control repaired as a link answers Enter and not Space', async () => {
  const rule = oddsRule({ patch: { role: 'link', 'aria-label': 'Home win, 2.10', tabindex: '0', keyboardActivation: true } });
  const { cell, clicks, key, decide } = await repaired(CELL, rule);
  assert.equal(cell.getAttribute('role'), 'link');
  const down = key('keydown', ' ');
  key('keyup', ' ');
  decide();
  assert.equal(clicks(), 0);
  assert.equal(down.defaultPrevented, false, 'Space on a link scrolls the page, as on a native link');
  key('keydown', 'Enter');
  decide();
  assert.equal(clicks(), 1);
});

// N1. Only the element itself used to be checked, so a span inside a native
// control became a second control inside the first.
for (const [label, markup] of [
  ['a button', '<button id="outer"><span data-testid="odds-home">2.10</span></button>'],
  ['a link', '<a href="/slip" id="outer"><span data-testid="odds-home">2.10</span></a>'],
  ['a label', '<label for="f"><span data-testid="odds-home">2.10</span></label><input id="f" type="checkbox">'],
]) {
  test(`keyboard: an element inside ${label} is not made a second control`, async () => {
    const { log, cell, clicks, key, decide } = await repaired(markup);
    assert.deepEqual(log.kinds(), ['ready', 'skipped']);
    assert.equal(log.events[1].reason, 'author-semantics');
    assert.equal(cell.getAttribute('role'), null);
    assert.equal(cell.getAttribute('tabindex'), null);
    key('keydown', 'Enter');
    decide();
    assert.equal(clicks(), 0);
  });
}

test('keyboard: a patched element gets no listener; the window gets them once', async () => {
  const dom = await page(CELL);
  const cell = dom.window.document.querySelector('[data-testid="odds-home"]') as HTMLElement;
  const onCell = listenerSpy(cell);
  const onWindow = listenerSpy(dom.window);
  const core = startCore({
    window: dom.window,
    host: recorder().host(compile(oddsRule())),
    adapter: 'wkwebview',
    build: BUILD,
    allowlist: ALLOWED,
    clock: new FakeClock(),
  });
  core.evaluate();
  core.evaluate();
  assert.deepEqual(onCell(), [], 'nothing is attached to the page’s own element');
  assert.deepEqual(
    onWindow().filter((type) => type.startsWith('key') || type === 'click' || type === 'blur').sort(),
    ['blur', 'click', 'keydown', 'keydown', 'keyup', 'keyup'],
    'attached once, not once per evaluation',
  );
});

test('keyboard: activation stops if the role is no longer button', async () => {
  const { cell, clicks, key, decide } = await repaired();
  cell.setAttribute('role', 'link');
  key('keydown', 'Enter');
  key('keydown', ' ');
  key('keyup', ' ');
  decide();
  assert.equal(clicks(), 0);
});

test('keyboard: a reverted rule answers no key, and a key in flight when it reverts is dropped', async () => {
  const { core, cell, clicks, key, decide, doc, settle } = await repaired();
  // A press is still undecided when the rule is taken back.
  key('keydown', 'Enter');
  const extra = doc.createElement('div');
  extra.setAttribute('data-testid', 'odds-home');
  (doc.body as Element).append(extra);
  core.evaluate();
  assert.equal(cell.getAttribute('role'), null);
  decide();
  assert.equal(clicks(), 0, 'the pending press did not click a control that is no longer a button');
  await settle();
  key('keydown', 'Enter');
  const down = key('keydown', ' ');
  key('keyup', ' ');
  decide();
  assert.equal(clicks(), 0);
  assert.equal(down.defaultPrevented, false);
});

// D-011 N1. A control that is gone, disabled, hidden, or not taking pointer
// events is not activated by the core.
test('keyboard: no activation for a node that is detached, disabled, not displayed, or takes no pointer events', async () => {
  const cases: [string, (doc: Document, cell: HTMLElement) => void, string?][] = [
    ['detached', (_doc, cell) => cell.remove()],
    ['aria-disabled', (_doc, cell) => cell.setAttribute('aria-disabled', 'true')],
    ['display none', (_doc, cell) => cell.setAttribute('style', 'display: none')],
    ['inside a hidden parent', (doc) => (doc.querySelector('main') as Element).setAttribute('hidden', '')],
    ['pointer-events none', (_doc, cell) => cell.setAttribute('style', 'pointer-events: none')],
    ['pointer-events none on an ancestor', (doc) => (doc.querySelector('main') as Element).setAttribute('style', 'pointer-events: none')],
  ];
  for (const [label, disable] of cases) {
    const { clicks, key, decide, doc, cell } = await repaired(`<main>${CELL}</main>`);
    assert.equal(cell.getAttribute('role'), 'button', label);
    // The press starts on a working control; by the time it is decided the
    // page has taken the control away.
    key('keydown', 'Enter');
    disable(doc, cell);
    decide();
    key('keydown', ' ');
    key('keyup', ' ');
    disable(doc, cell);
    decide();
    assert.equal(clicks(), 0, label);
  }
});

test('keyboard: a key whose target is a native control inside the repaired element is not the element’s', async () => {
  const { clicks, key, decide, cell, doc } = await repaired();
  cell.innerHTML = '<button id="nested">2.10</button>';
  const nested = doc.getElementById('nested') as Element;
  key('keydown', 'Enter', {}, nested);
  key('keyup', 'Enter', {}, nested);
  key('keydown', ' ', {}, nested);
  key('keyup', ' ', {}, nested);
  decide();
  assert.equal(clicks(), 0);
});

test('keyboard: Enter is decided at its keyup, or 100 ms after its keydown, whichever is first', async () => {
  const { clicks, key, decide } = await repaired();
  key('keydown', 'Enter');
  key('keyup', 'Enter');
  decide();
  assert.equal(clicks(), 1, 'decided at the keyup');
  key('keydown', 'Enter');
  decide();
  assert.equal(clicks(), 2, 'decided 100 ms after the keydown with no keyup');
  key('keyup', 'Enter');
  decide();
  assert.equal(clicks(), 2, 'the late keyup adds nothing');
});

test('keyboard: a page that clicks on the Enter keyup, or from a short timer, is not doubled', async () => {
  // KB: the page clicks at the keyup.
  const onKeyup = (doc: Document): void => {
    doc.addEventListener('keyup', (event: any) => {
      if (event.key === 'Enter') event.target.click();
    });
  };
  const kb = await repaired(CELL, oddsRule(), onKeyup);
  kb.key('keydown', 'Enter');
  kb.key('keyup', 'Enter');
  kb.decide();
  assert.equal(kb.clicks(), 1);

  // KC: the page clicks from a 16 ms timer set at the keydown.
  const dom = await page(CELL);
  const doc = dom.window.document;
  const cell = doc.querySelector('[data-testid="odds-home"]') as HTMLElement;
  const clock = new FakeClock();
  let count = 0;
  cell.addEventListener('click', () => {
    count += 1;
  });
  doc.addEventListener('keydown', (event: any) => {
    if (event.key === 'Enter') clock.setTimeout(() => event.target.click(), 16);
  });
  startCore({ window: dom.window, host: recorder().host(compile(oddsRule())), adapter: 'wkwebview', build: BUILD, allowlist: ALLOWED, clock });
  cell.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  clock.advance(100);
  assert.equal(count, 1);
});

test('keyboard: a cancelled Enter keyup is no press, and a copy of the keydown is not a second one', async () => {
  const cancelling = (doc: Document): void => {
    doc.addEventListener('keyup', (event) => {
      if ((event as KeyboardEvent).key === 'Enter') event.preventDefault();
    });
  };
  const cancelled = await repaired(CELL, oddsRule(), cancelling);
  cancelled.key('keydown', 'Enter');
  cancelled.key('keyup', 'Enter');
  cancelled.decide();
  assert.equal(cancelled.clicks(), 0);

  // KD: the page dispatches a copy of the keydown on the control.
  const copying = (doc: Document, cell: HTMLElement): void => {
    let copying = false;
    cell.addEventListener('keydown', (event) => {
      if (copying || (event as KeyboardEvent).key !== 'Enter') return;
      copying = true;
      cell.dispatchEvent(new (doc.defaultView as any).KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      copying = false;
    });
  };
  const copied = await repaired(CELL, oddsRule(), copying);
  copied.key('keydown', 'Enter');
  copied.key('keyup', 'Enter');
  copied.decide();
  assert.equal(copied.clicks(), 1);
});
