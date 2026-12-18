// A deliberately small HTML parser and DOM for the fixture tests.
//
// It exists so the tests can inspect the fixture pages structurally and run
// their classic script without a browser and without a dependency. It covers
// only what the fixture pages, their script, and the fixture user script use.
// It is strict where that helps the tests: unbalanced markup throws.
//
// It is test support, not a general-purpose DOM. A real browser remains the
// only judge of accessibility-tree and focus behaviour.

import vm from 'node:vm';

const VOID_ELEMENTS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr'
]);
const RAW_TEXT_ELEMENTS = new Set(['script', 'style']);
const ESCAPABLE_RAW_TEXT_ELEMENTS = new Set(['title', 'textarea']);
const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, body) => {
    if (body[0] === '#') {
      const code = body[1].toLowerCase() === 'x' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return String.fromCodePoint(code);
    }
    const named = NAMED_ENTITIES[body.toLowerCase()];
    return named === undefined ? whole : named;
  });
}

function escapeText(text) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

// ---------------------------------------------------------------------------
// Selectors: tag, #id, .class, [attr], [attr="v"], :not(compound), the
// descendant and child combinators, and comma lists.
// ---------------------------------------------------------------------------

const IDENT = /[A-Za-z0-9_-]+/y;

function readIdent(text, at) {
  IDENT.lastIndex = at;
  const match = IDENT.exec(text);
  if (!match) throw new SyntaxError(`selector: expected a name at ${at} in "${text}"`);
  return match[0];
}

function parseCompound(text, start) {
  const compound = { tag: null, id: null, classes: [], attrs: [], nots: [] };
  let i = start;
  for (;;) {
    const ch = text[i];
    if (ch === '*') {
      i += 1;
    } else if (ch === '#') {
      compound.id = readIdent(text, i + 1);
      i += 1 + compound.id.length;
    } else if (ch === '.') {
      const name = readIdent(text, i + 1);
      compound.classes.push(name);
      i += 1 + name.length;
    } else if (ch === '[') {
      const end = text.indexOf(']', i);
      if (end === -1) throw new SyntaxError(`selector: unclosed [ in "${text}"`);
      const body = text.slice(i + 1, end).trim();
      const eq = body.indexOf('=');
      if (eq === -1) {
        compound.attrs.push({ name: body });
      } else {
        const raw = body.slice(eq + 1).trim();
        const quoted = /^(["'])(.*)\1$/.exec(raw);
        compound.attrs.push({ name: body.slice(0, eq).trim(), value: quoted ? quoted[2] : raw });
      }
      i = end + 1;
    } else if (ch === ':') {
      if (!text.startsWith(':not(', i)) throw new SyntaxError(`selector: unsupported pseudo-class in "${text}"`);
      const inner = parseCompound(text, i + 5);
      if (text[inner.end] !== ')') throw new SyntaxError(`selector: unclosed :not( in "${text}"`);
      compound.nots.push(inner.compound);
      i = inner.end + 1;
    } else if (ch !== undefined && /[A-Za-z]/.test(ch)) {
      if (i !== start) throw new SyntaxError(`selector: unexpected name at ${i} in "${text}"`);
      compound.tag = readIdent(text, i).toLowerCase();
      i += compound.tag.length;
    } else {
      break;
    }
  }
  if (i === start) throw new SyntaxError(`selector: empty compound at ${start} in "${text}"`);
  return { compound, end: i };
}

function parseSelectorList(text) {
  const list = [];
  let i = 0;
  let steps = [];
  let combinator = null;
  const skipSpace = () => {
    let moved = false;
    while (text[i] === ' ' || text[i] === '\n' || text[i] === '\t') {
      i += 1;
      moved = true;
    }
    return moved;
  };
  skipSpace();
  while (i < text.length) {
    const parsed = parseCompound(text, i);
    steps.push({ combinator, compound: parsed.compound });
    i = parsed.end;
    const spaced = skipSpace();
    if (i >= text.length) break;
    if (text[i] === ',') {
      list.push(steps);
      steps = [];
      combinator = null;
      i += 1;
      skipSpace();
    } else if (text[i] === '>') {
      combinator = '>';
      i += 1;
      skipSpace();
    } else if (spaced) {
      combinator = ' ';
    } else {
      throw new SyntaxError(`selector: unexpected "${text[i]}" in "${text}"`);
    }
  }
  if (steps.length === 0) throw new SyntaxError(`selector: empty selector in "${text}"`);
  list.push(steps);
  return list;
}

function matchesCompound(element, compound) {
  if (compound.tag && element.localName !== compound.tag) return false;
  if (compound.id !== null && element.getAttribute('id') !== compound.id) return false;
  for (const name of compound.classes) {
    if (!element.classList.contains(name)) return false;
  }
  for (const attr of compound.attrs) {
    if (!element.hasAttribute(attr.name)) return false;
    if (attr.value !== undefined && element.getAttribute(attr.name) !== attr.value) return false;
  }
  for (const not of compound.nots) {
    if (matchesCompound(element, not)) return false;
  }
  return true;
}

function matchesSteps(element, steps, index = steps.length - 1) {
  if (!matchesCompound(element, steps[index].compound)) return false;
  if (index === 0) return true;
  const combinator = steps[index].combinator;
  let ancestor = element.parentElement;
  if (combinator === '>') return ancestor !== null && matchesSteps(ancestor, steps, index - 1);
  while (ancestor) {
    if (matchesSteps(ancestor, steps, index - 1)) return true;
    ancestor = ancestor.parentElement;
  }
  return false;
}

function matchesSelector(element, selector) {
  return parseSelectorList(selector).some((steps) => matchesSteps(element, steps));
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

export class MiniEvent {
  constructor(type, init = {}) {
    this.type = type;
    this.bubbles = Boolean(init.bubbles);
    this.cancelable = Boolean(init.cancelable);
    this.key = init.key;
    this.altKey = Boolean(init.altKey);
    this.ctrlKey = Boolean(init.ctrlKey);
    this.metaKey = Boolean(init.metaKey);
    this.shiftKey = Boolean(init.shiftKey);
    this.isComposing = Boolean(init.isComposing);
    this.repeat = Boolean(init.repeat);
    this.defaultPrevented = false;
    this.target = null;
    this.currentTarget = null;
    this.stopped = false;
  }

  preventDefault() {
    if (this.cancelable) this.defaultPrevented = true;
  }

  stopPropagation() {
    this.stopped = true;
  }
}

class MiniEventTarget {
  #listeners = new Map();

  addEventListener(type, listener, options) {
    const once = typeof options === 'object' && options !== null && Boolean(options.once);
    const list = this.#listeners.get(type) ?? [];
    if (!list.some((entry) => entry.listener === listener)) list.push({ listener, once });
    this.#listeners.set(type, list);
  }

  removeEventListener(type, listener) {
    const list = this.#listeners.get(type) ?? [];
    this.#listeners.set(type, list.filter((entry) => entry.listener !== listener));
  }

  // Runs this target's own listeners for the event.
  invokeListeners(event) {
    const list = this.#listeners.get(event.type) ?? [];
    for (const entry of [...list]) {
      if (entry.once) this.removeEventListener(event.type, entry.listener);
      event.currentTarget = this;
      entry.listener.call(this, event);
    }
  }
}

// ---------------------------------------------------------------------------
// Nodes
// ---------------------------------------------------------------------------

class MiniNode extends MiniEventTarget {
  constructor(ownerDocument) {
    super();
    this.ownerDocument = ownerDocument;
    this.parentNode = null;
  }

  get parentElement() {
    return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null;
  }

  get isConnected() {
    let node = this;
    while (node.parentNode) node = node.parentNode;
    return node.nodeType === 9;
  }

  contains(other) {
    for (let node = other; node; node = node.parentNode) {
      if (node === this) return true;
    }
    return false;
  }

  remove() {
    if (!this.parentNode) return;
    const parent = this.parentNode;
    parent.spliceChildren(parent.childNodes.indexOf(this), 1, []);
  }

  replaceWith(...items) {
    const parent = this.parentNode;
    if (!parent) return;
    parent.spliceChildren(parent.childNodes.indexOf(this), 1, items);
  }

  dispatchEvent(event) {
    event.target = this;
    const path = [this];
    if (event.bubbles) {
      for (let node = this.parentNode; node; node = node.parentNode) path.push(node);
    }
    for (const node of path) {
      node.invokeListeners(event);
      if (event.stopped) break;
    }
    return !event.defaultPrevented;
  }
}

class MiniText extends MiniNode {
  nodeType = 3;

  constructor(ownerDocument, data) {
    super(ownerDocument);
    this.data = data;
  }

  get textContent() {
    return this.data;
  }

  get outerHTML() {
    return escapeText(this.data);
  }
}

class MiniComment extends MiniNode {
  nodeType = 8;

  constructor(ownerDocument, data) {
    super(ownerDocument);
    this.data = data;
  }

  get textContent() {
    return '';
  }

  get outerHTML() {
    return `<!--${this.data}-->`;
  }
}

class MiniContainer extends MiniNode {
  childNodes = [];

  get documentNode() {
    return this.nodeType === 9 ? this : this.ownerDocument;
  }

  // The one place children change. Reports a childList mutation.
  spliceChildren(index, deleteCount, items) {
    const doc = this.documentNode;
    const added = items.map((item) => (typeof item === 'string' ? new MiniText(doc, item) : item));
    for (const node of added) {
      if (node.parentNode) node.remove();
    }
    const at = Math.min(index < 0 ? this.childNodes.length : index, this.childNodes.length);
    const removed = this.childNodes.splice(at, deleteCount, ...added);
    for (const node of removed) node.parentNode = null;
    for (const node of added) node.parentNode = this;
    doc.notifyMutation({ type: 'childList', target: this, addedNodes: added, removedNodes: removed });
  }

  append(...items) {
    this.spliceChildren(this.childNodes.length, 0, items);
  }

  appendChild(node) {
    this.append(node);
    return node;
  }

  replaceChildren(...items) {
    this.spliceChildren(0, this.childNodes.length, items);
  }

  get children() {
    return this.childNodes.filter((node) => node.nodeType === 1);
  }

  get firstElementChild() {
    return this.children[0] ?? null;
  }

  get textContent() {
    return this.childNodes.map((node) => node.textContent).join('');
  }

  set textContent(value) {
    const text = String(value);
    this.replaceChildren(...(text === '' ? [] : [text]));
  }

  // Every descendant element, in document order.
  descendants() {
    const found = [];
    const walk = (node) => {
      for (const child of node.childNodes) {
        if (child.nodeType !== 1) continue;
        found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }

  querySelectorAll(selector) {
    const list = parseSelectorList(selector);
    return this.descendants().filter((element) => list.some((steps) => matchesSteps(element, steps)));
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

function isFocusable(element) {
  if (!element.isConnected) return false;
  for (let node = element; node && node.nodeType === 1; node = node.parentNode) {
    if (node.hasAttribute('hidden') || node.hasAttribute('inert')) return false;
    if (node.localName === 'dialog' && !node.hasAttribute('open')) return false;
  }
  const modal = element.ownerDocument.modalDialog;
  if (modal && !modal.contains(element)) return false;
  if (element.hasAttribute('tabindex')) return true;
  if (element.hasAttribute('disabled')) return false;
  switch (element.localName) {
    case 'button':
    case 'select':
    case 'textarea':
    case 'summary':
      return true;
    case 'input':
      return element.getAttribute('type') !== 'hidden';
    case 'a':
      return element.hasAttribute('href');
    default:
      return false;
  }
}

class MiniElement extends MiniContainer {
  nodeType = 1;
  #attrs = new Map();
  #value;
  #returnFocus = null;

  constructor(ownerDocument, localName) {
    super(ownerDocument);
    this.localName = localName;
  }

  get tagName() {
    return this.localName.toUpperCase();
  }

  // Attributes ------------------------------------------------------------

  // Used by the parser: sets an attribute without reporting a mutation.
  initAttribute(name, value) {
    this.#attrs.set(name, value);
  }

  getAttributeNames() {
    return [...this.#attrs.keys()];
  }

  hasAttribute(name) {
    return this.#attrs.has(name);
  }

  getAttribute(name) {
    return this.#attrs.has(name) ? this.#attrs.get(name) : null;
  }

  setAttribute(name, value) {
    const oldValue = this.getAttribute(name);
    this.#attrs.set(name, String(value));
    this.ownerDocument.notifyMutation({ type: 'attributes', target: this, attributeName: name, oldValue });
  }

  removeAttribute(name) {
    if (!this.#attrs.has(name)) return;
    const oldValue = this.#attrs.get(name);
    this.#attrs.delete(name);
    this.ownerDocument.notifyMutation({ type: 'attributes', target: this, attributeName: name, oldValue });
  }

  toggleAttribute(name, force) {
    const want = force === undefined ? !this.hasAttribute(name) : Boolean(force);
    if (want && !this.hasAttribute(name)) this.setAttribute(name, '');
    if (!want) this.removeAttribute(name);
    return want;
  }

  get id() {
    return this.getAttribute('id') ?? '';
  }

  set id(value) {
    this.setAttribute('id', value);
  }

  get className() {
    return this.getAttribute('class') ?? '';
  }

  set className(value) {
    this.setAttribute('class', value);
  }

  get classList() {
    const element = this;
    const read = () => element.className.split(/\s+/).filter(Boolean);
    const write = (names) => element.setAttribute('class', names.join(' '));
    return {
      contains: (name) => read().includes(name),
      add: (name) => {
        if (!read().includes(name)) write([...read(), name]);
      },
      remove: (name) => {
        if (read().includes(name)) write(read().filter((entry) => entry !== name));
      },
      toggle(name, force) {
        const want = force === undefined ? !this.contains(name) : Boolean(force);
        if (want) this.add(name);
        else this.remove(name);
        return want;
      }
    };
  }

  get dataset() {
    const element = this;
    const attrName = (key) => `data-${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`;
    return new Proxy({}, {
      get: (target, key) => (typeof key === 'string' ? element.getAttribute(attrName(key)) ?? undefined : undefined),
      set: (target, key, value) => {
        element.setAttribute(attrName(key), value);
        return true;
      }
    });
  }

  get hidden() {
    return this.hasAttribute('hidden');
  }

  set hidden(value) {
    this.toggleAttribute('hidden', Boolean(value));
  }

  get inert() {
    return this.hasAttribute('inert');
  }

  set inert(value) {
    this.toggleAttribute('inert', Boolean(value));
  }

  get open() {
    return this.hasAttribute('open');
  }

  set open(value) {
    this.toggleAttribute('open', Boolean(value));
  }

  get value() {
    return this.#value ?? this.getAttribute('value') ?? '';
  }

  set value(text) {
    this.#value = String(text);
  }

  // Tree helpers ----------------------------------------------------------

  matches(selector) {
    return matchesSelector(this, selector);
  }

  closest(selector) {
    for (let node = this; node && node.nodeType === 1; node = node.parentNode) {
      if (matchesSelector(node, selector)) return node;
    }
    return null;
  }

  get outerHTML() {
    const attrs = [...this.#attrs].map(([name, value]) => (
      value === '' ? ` ${name}` : ` ${name}="${escapeText(value).replaceAll('"', '&quot;')}"`
    )).join('');
    const open = `<${this.localName}${attrs}>`;
    if (VOID_ELEMENTS.has(this.localName)) return open;
    const raw = RAW_TEXT_ELEMENTS.has(this.localName);
    const inner = this.childNodes.map((node) => (raw ? node.textContent : node.outerHTML)).join('');
    return `${open}${inner}</${this.localName}>`;
  }

  // Focus -----------------------------------------------------------------

  focus() {
    const doc = this.ownerDocument;
    if (!isFocusable(this) || doc.focused === this) return;
    const previous = doc.focused;
    doc.focused = this;
    if (previous) previous.dispatchEvent(new MiniEvent('blur'));
    this.dispatchEvent(new MiniEvent('focus'));
  }

  blur() {
    const doc = this.ownerDocument;
    if (doc.focused !== this) return;
    doc.focused = null;
    this.dispatchEvent(new MiniEvent('blur'));
  }

  // Activation ------------------------------------------------------------

  // Dispatches a click, then runs the default action a browser would run for
  // the three native controls the fixtures use: a submit button, a button in
  // a method="dialog" form, and a summary.
  click() {
    const event = new MiniEvent('click', { bubbles: true, cancelable: true });
    this.dispatchEvent(event);
    if (event.defaultPrevented) return;

    const actor = this.closest('button, summary');
    if (!actor || actor.hasAttribute('disabled')) return;

    if (actor.localName === 'summary') {
      const details = actor.parentElement;
      if (details && details.localName === 'details') {
        details.open = !details.open;
        details.dispatchEvent(new MiniEvent('toggle'));
      }
      return;
    }

    if ((actor.getAttribute('type') ?? 'submit').toLowerCase() !== 'submit') return;
    const form = actor.closest('form');
    if (!form) return;
    if ((form.getAttribute('method') ?? '').toLowerCase() === 'dialog') {
      const dialog = form.closest('dialog');
      if (dialog) dialog.close();
      return;
    }
    const submit = new MiniEvent('submit', { bubbles: true, cancelable: true });
    form.dispatchEvent(submit);
    if (!submit.defaultPrevented) {
      this.ownerDocument.navigations.push({
        method: (form.getAttribute('method') ?? 'get').toLowerCase(),
        action: form.getAttribute('action') ?? ''
      });
    }
  }

  // Dialog ----------------------------------------------------------------

  showModal() {
    if (this.localName !== 'dialog') throw new TypeError('showModal is only defined on dialog');
    if (this.hasAttribute('open')) throw new Error('InvalidStateError: the dialog is already open');
    const doc = this.ownerDocument;
    this.#returnFocus = doc.focused;
    this.setAttribute('open', '');
    doc.modalDialog = this;
    const target = this.querySelector('[autofocus]') ?? this.descendants().find(isFocusable) ?? null;
    if (target) {
      target.focus();
    } else if (doc.focused) {
      doc.focused.blur();
    }
  }

  close() {
    if (this.localName !== 'dialog') throw new TypeError('close is only defined on dialog');
    if (!this.hasAttribute('open')) return;
    const doc = this.ownerDocument;
    this.removeAttribute('open');
    if (doc.modalDialog === this) doc.modalDialog = null;
    const back = this.#returnFocus;
    this.#returnFocus = null;
    if (doc.focused && this.contains(doc.focused)) doc.focused = null;
    if (back) back.focus();
    this.dispatchEvent(new MiniEvent('close'));
  }
}

class MiniDocument extends MiniContainer {
  nodeType = 9;
  doctype = null;
  focused = null;
  modalDialog = null;
  navigations = [];
  readyState = 'complete';
  defaultView = null;
  #registrations = [];

  constructor(url) {
    super(null);
    this.URL = url;
  }

  get documentElement() {
    return this.children.find((element) => element.localName === 'html') ?? null;
  }

  get head() {
    return this.documentElement?.children.find((element) => element.localName === 'head') ?? null;
  }

  get body() {
    return this.documentElement?.children.find((element) => element.localName === 'body') ?? null;
  }

  get title() {
    return this.querySelector('title')?.textContent ?? '';
  }

  get activeElement() {
    return this.focused ?? this.body;
  }

  createElement(localName) {
    return new MiniElement(this, String(localName).toLowerCase());
  }

  createTextNode(data) {
    return new MiniText(this, String(data));
  }

  getElementById(id) {
    return this.descendants().find((element) => element.getAttribute('id') === id) ?? null;
  }

  // Mutation observers ----------------------------------------------------

  addRegistration(registration) {
    this.#registrations.push(registration);
  }

  dropRegistrations(observer) {
    this.#registrations = this.#registrations.filter((entry) => entry.observer !== observer);
  }

  notifyMutation(record) {
    for (const { observer, target, options } of this.#registrations) {
      const inScope = record.target === target || (options.subtree && target.contains(record.target));
      if (!inScope) continue;
      if (record.type === 'attributes') {
        if (!options.attributes && !options.attributeFilter) continue;
        if (options.attributeFilter && !options.attributeFilter.includes(record.attributeName)) continue;
      } else if (!options.childList) {
        continue;
      }
      observer.enqueue(record);
    }
  }
}

function createMutationObserverClass(doc) {
  return class MiniMutationObserver {
    #callback;
    #records = [];
    #scheduled = false;

    constructor(callback) {
      this.#callback = callback;
    }

    observe(target, options = {}) {
      doc.addRegistration({ observer: this, target, options });
    }

    disconnect() {
      doc.dropRegistrations(this);
      this.#records = [];
    }

    takeRecords() {
      const records = this.#records;
      this.#records = [];
      return records;
    }

    enqueue(record) {
      this.#records.push(record);
      if (this.#scheduled) return;
      this.#scheduled = true;
      queueMicrotask(() => {
        this.#scheduled = false;
        const records = this.takeRecords();
        if (records.length > 0) this.#callback(records, this);
      });
    }
  };
}

// ---------------------------------------------------------------------------
// Parser
// ---------------------------------------------------------------------------

const TAG_OPEN = /<([A-Za-z][A-Za-z0-9-]*)/y;
const ATTRIBUTE = /\s+([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/y;
const TAG_END = /\s*(\/?)>/y;

// Parses a complete HTML document. Every element must be closed explicitly
// (void elements and self-closed SVG elements aside); anything else throws.
export function parseDocument(html, { url = 'http://127.0.0.1:41731/' } = {}) {
  const doc = new MiniDocument(url);
  const stack = [doc];
  const top = () => stack[stack.length - 1];
  const addChild = (node) => {
    node.parentNode = top();
    top().childNodes.push(node);
  };
  const lineAt = (index) => html.slice(0, index).split('\n').length;
  let i = 0;

  while (i < html.length) {
    if (html.startsWith('<!--', i)) {
      const end = html.indexOf('-->', i + 4);
      if (end === -1) throw new SyntaxError(`unclosed comment at line ${lineAt(i)}`);
      addChild(new MiniComment(doc, html.slice(i + 4, end)));
      i = end + 3;
      continue;
    }
    if (/^<!doctype/i.test(html.slice(i, i + 9))) {
      const end = html.indexOf('>', i);
      doc.doctype = html.slice(i, end + 1);
      i = end + 1;
      continue;
    }
    if (html.startsWith('</', i)) {
      const end = html.indexOf('>', i);
      const name = html.slice(i + 2, end).trim().toLowerCase();
      if (top().localName !== name) {
        throw new SyntaxError(`line ${lineAt(i)}: </${name}> closes <${top().localName ?? '#document'}>`);
      }
      stack.pop();
      i = end + 1;
      continue;
    }
    TAG_OPEN.lastIndex = i;
    const open = TAG_OPEN.exec(html);
    if (open) {
      const element = new MiniElement(doc, open[1].toLowerCase());
      let at = TAG_OPEN.lastIndex;
      for (;;) {
        ATTRIBUTE.lastIndex = at;
        const attr = ATTRIBUTE.exec(html);
        if (!attr) break;
        if (element.hasAttribute(attr[1])) {
          throw new SyntaxError(`line ${lineAt(i)}: duplicate attribute ${attr[1]}`);
        }
        element.initAttribute(attr[1], decodeEntities(attr[2] ?? attr[3] ?? attr[4] ?? ''));
        at = ATTRIBUTE.lastIndex;
      }
      TAG_END.lastIndex = at;
      const close = TAG_END.exec(html);
      if (!close) throw new SyntaxError(`line ${lineAt(i)}: malformed <${element.localName}> tag`);
      i = TAG_END.lastIndex;
      addChild(element);

      const raw = RAW_TEXT_ELEMENTS.has(element.localName);
      if (raw || ESCAPABLE_RAW_TEXT_ELEMENTS.has(element.localName)) {
        const endTag = `</${element.localName}>`;
        const end = html.toLowerCase().indexOf(endTag, i);
        if (end === -1) throw new SyntaxError(`line ${lineAt(i)}: unclosed <${element.localName}>`);
        const text = html.slice(i, end);
        if (text !== '') {
          const node = new MiniText(doc, raw ? text : decodeEntities(text));
          node.parentNode = element;
          element.childNodes.push(node);
        }
        i = end + endTag.length;
      } else if (close[1] !== '/' && !VOID_ELEMENTS.has(element.localName)) {
        stack.push(element);
      }
      continue;
    }
    const next = html.indexOf('<', i + 1);
    const end = next === -1 ? html.length : next;
    addChild(new MiniText(doc, decodeEntities(html.slice(i, end))));
    i = end;
  }

  if (stack.length !== 1) throw new SyntaxError(`unclosed <${top().localName}> at end of document`);
  return doc;
}

// ---------------------------------------------------------------------------
// Window with a manual clock
// ---------------------------------------------------------------------------

// Gives the document a window whose timers only run when `advance` is called,
// so tests of fixed delays are exact.
export function createWindow(doc, { fetch } = {}) {
  const timers = [];
  let now = 0;
  let nextId = 1;

  const window = {
    document: doc,
    location: new URL(doc.URL),
    MutationObserver: createMutationObserverClass(doc),
    fetch,
    setTimeout(callback, delay = 0) {
      const id = nextId;
      nextId += 1;
      timers.push({ id, at: now + Math.max(0, Number(delay) || 0), callback });
      return id;
    },
    clearTimeout(id) {
      const index = timers.findIndex((timer) => timer.id === id);
      if (index !== -1) timers.splice(index, 1);
    },
    getComputedStyle(element) {
      const closedDialog = element.localName === 'dialog' && !element.hasAttribute('open');
      return {
        display: element.hasAttribute('hidden') || closedDialog ? 'none' : 'block',
        visibility: 'visible'
      };
    }
  };
  window.window = window;
  doc.defaultView = window;

  const advance = (ms) => {
    const end = now + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at || a.id - b.id);
      const next = timers[0];
      if (!next || next.at > end) break;
      timers.shift();
      now = next.at;
      next.callback();
    }
    now = end;
  };

  return { window, advance, pendingTimers: () => timers.length };
}

// Runs a classic script against a mini window, as a page's <script> would.
export function runClassicScript(window, source, filename) {
  const run = vm.compileFunction(
    source,
    ['window', 'document', 'fetch', 'setTimeout', 'clearTimeout'],
    { filename }
  );
  run.call(window, window, window.document, window.fetch, window.setTimeout, window.clearTimeout);
}

// ---------------------------------------------------------------------------
// Text helpers for the tests
// ---------------------------------------------------------------------------

export function normalizeSpace(text) {
  return text.replace(/\s+/g, ' ').trim();
}

// The text a sighted person reads on an element: its text content without
// anything that is aria-hidden, hidden, or visually hidden, or (for an input)
// its placeholder.
export function visibleText(element) {
  if (element.localName === 'input') return normalizeSpace(element.getAttribute('placeholder') ?? '');
  const read = (node) => {
    if (node.nodeType === 3) return node.data;
    if (node.nodeType !== 1) return '';
    if (node.getAttribute('aria-hidden') === 'true' || node.hasAttribute('hidden')) return '';
    if (node.classList.contains('visually-hidden') || node.localName === 'svg') return '';
    return node.childNodes.map(read).join('');
  };
  return normalizeSpace(read(element));
}
