// Existing-semantics detection. A patch is only applied where the author has
// supplied nothing it would overwrite, and only while what it declares still
// fits the element; these predicates decide that. They read structure and
// attributes. Text is tested for emptiness, and compared with one value only:
// the rule's own literal name.

import { ATTRIBUTE_NAMES, MODAL_ROLES, STATE_ATTRIBUTES, STATE_ROLES } from './schema.ts';
import type { Patch } from './schema.ts';

const HTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

// Roles whose accessible name may come from their own content.
const NAMED_FROM_CONTENT = [
  'button',
  'cell',
  'checkbox',
  'columnheader',
  'gridcell',
  'heading',
  'link',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'option',
  'radio',
  'row',
  'rowheader',
  'switch',
  'tab',
  'tooltip',
  'treeitem',
];

const BUTTON_INPUT_TYPES = ['button', 'submit', 'reset', 'image'];

// The implicit ARIA role of the HTML elements that have one worth keeping.
// Elements whose role is generic, or one of the text-level roles that take no
// name and hold no structure (a paragraph, emphasis, code, and the like), are
// absent: giving such an element a role fills a gap and overwrites nothing.
const IMPLICIT_ROLES: Readonly<Record<string, string>> = {
  address: 'group',
  article: 'article',
  aside: 'complementary',
  blockquote: 'blockquote',
  button: 'button',
  caption: 'caption',
  datalist: 'listbox',
  dd: 'definition',
  details: 'group',
  dfn: 'term',
  dialog: 'dialog',
  dt: 'term',
  fieldset: 'group',
  figure: 'figure',
  h1: 'heading',
  h2: 'heading',
  h3: 'heading',
  h4: 'heading',
  h5: 'heading',
  h6: 'heading',
  hgroup: 'group',
  hr: 'separator',
  li: 'listitem',
  main: 'main',
  math: 'math',
  menu: 'list',
  meter: 'meter',
  nav: 'navigation',
  ol: 'list',
  optgroup: 'group',
  option: 'option',
  output: 'status',
  progress: 'progressbar',
  search: 'search',
  summary: 'button',
  table: 'table',
  tbody: 'rowgroup',
  textarea: 'textbox',
  tfoot: 'rowgroup',
  th: 'columnheader',
  thead: 'rowgroup',
  tr: 'row',
  ul: 'list',
};

// Elements inside which a header or a footer is not a landmark.
const SECTIONING = 'article, aside, main, nav, section';

// How far a walk over one control's content goes before it gives up.
const MAX_TEXT_NODES = 512;

function htmlName(element: Element): string {
  return element.namespaceURI === HTML_NAMESPACE ? element.localName : '';
}

function filled(text: string | null): boolean {
  return text !== null && text.trim() !== '';
}

function inputType(element: Element): string {
  return (element.getAttribute('type') ?? 'text').trim().toLowerCase();
}

// True for elements that are interactive, focusable, or keyboard operable on
// their own. Such an element is never given a role, a tabindex, or a key
// listener.
export function hasNativeInteractiveRole(element: Element): boolean {
  switch (htmlName(element)) {
    case 'button':
    case 'select':
    case 'textarea':
    case 'summary':
    case 'details':
    case 'option':
    case 'label':
    case 'iframe':
    case 'embed':
    case 'object':
      return true;
    case 'a':
    case 'area':
      return element.hasAttribute('href');
    case 'input':
      return inputType(element) !== 'hidden';
    case 'audio':
    case 'video':
      return element.hasAttribute('controls');
    case 'img':
      return element.hasAttribute('usemap');
    default:
      break;
  }
  if (
    element.namespaceURI === SVG_NAMESPACE &&
    element.localName === 'a' &&
    (element.hasAttribute('href') || element.hasAttribute('xlink:href'))
  ) {
    return true;
  }
  const editable = element.getAttribute('contenteditable');
  return editable !== null && editable.trim().toLowerCase() !== 'false';
}

// True for a native link, which the keyboard activates with Enter alone.
export function isNativeLink(element: Element): boolean {
  const name = htmlName(element);
  return (name === 'a' || name === 'area') && element.hasAttribute('href');
}

// True when an ancestor is interactive on its own. A control nested in one
// would be a second control inside the first.
export function insideNativeInteractive(element: Element): boolean {
  for (let node = element.parentElement; node !== null; node = node.parentElement) {
    if (hasNativeInteractiveRole(node)) return true;
  }
  return false;
}

// The concrete roles of WAI-ARIA 1.2. A token outside this list is no role.
const ARIA_ROLES: ReadonlySet<string> = new Set([
  'alert', 'alertdialog', 'application', 'article', 'banner', 'blockquote', 'button', 'caption', 'cell',
  'checkbox', 'code', 'columnheader', 'combobox', 'complementary', 'contentinfo', 'definition', 'deletion',
  'dialog', 'directory', 'document', 'emphasis', 'feed', 'figure', 'form', 'generic', 'grid', 'gridcell',
  'group', 'heading', 'img', 'insertion', 'link', 'list', 'listbox', 'listitem', 'log', 'main', 'marquee',
  'math', 'menu', 'menubar', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'meter', 'navigation', 'none',
  'note', 'option', 'paragraph', 'presentation', 'progressbar', 'radio', 'radiogroup', 'region', 'row',
  'rowgroup', 'rowheader', 'scrollbar', 'search', 'searchbox', 'separator', 'slider', 'spinbutton', 'status',
  'strong', 'subscript', 'superscript', 'switch', 'tab', 'table', 'tablist', 'tabpanel', 'term', 'textbox',
  'time', 'timer', 'toolbar', 'tooltip', 'tree', 'treegrid', 'treeitem',
]);

// Roles that say the element is nothing in particular. `generic` is the role
// of a plain div; a name on it is prohibited.
const NO_ROLES: readonly string[] = ['none', 'presentation', 'generic'];

// The first token of the role attribute that is an ARIA role, the way a list
// of fallback roles is read, or null.
function explicitRole(element: Element): string | null {
  for (const token of (element.getAttribute('role') ?? '').trim().toLowerCase().split(/\s+/)) {
    if (ARIA_ROLES.has(token)) return token;
  }
  return null;
}

function hasOwnName(element: Element): boolean {
  return (
    filled(element.getAttribute('aria-label')) ||
    filled(element.getAttribute('aria-labelledby')) ||
    filled(element.getAttribute('title'))
  );
}

function inputRole(element: Element): string | null {
  const type = inputType(element);
  if (type === 'hidden') return null;
  if (BUTTON_INPUT_TYPES.includes(type)) return 'button';
  if (type === 'checkbox') return 'checkbox';
  if (type === 'radio') return 'radio';
  if (type === 'range') return 'slider';
  if (type === 'number') return 'spinbutton';
  if (type === 'search') return element.hasAttribute('list') ? 'combobox' : 'searchbox';
  // Every other type is a field a person types or picks a value into.
  return element.hasAttribute('list') ? 'combobox' : 'textbox';
}

// The role the element has without any `role` attribute, or null when it has
// none worth keeping (see IMPLICIT_ROLES).
export function implicitRole(element: Element): string | null {
  const name = htmlName(element);
  switch (name) {
    case '':
      return null;
    case 'a':
    case 'area':
      return element.hasAttribute('href') ? 'link' : null;
    case 'input':
      return inputRole(element);
    case 'select':
      return element.hasAttribute('multiple') || Number(element.getAttribute('size')) > 1 ? 'listbox' : 'combobox';
    case 'img':
      // An image with an empty alternative is decoration and has no role.
      return element.getAttribute('alt') === '' ? null : 'img';
    case 'section':
      return hasOwnName(element) ? 'region' : null;
    case 'form':
      return hasOwnName(element) ? 'form' : null;
    case 'header':
      return element.closest(SECTIONING) === null ? 'banner' : null;
    case 'footer':
      return element.closest(SECTIONING) === null ? 'contentinfo' : null;
    case 'td': {
      const table = element.closest('table');
      const grid = table !== null && ['grid', 'treegrid'].includes(explicitRole(table) ?? '');
      return grid ? 'gridcell' : 'cell';
    }
    default:
      return Object.hasOwn(IMPLICIT_ROLES, name) ? IMPLICIT_ROLES[name] : null;
  }
}

// The role the element has today, explicit or native, or null.
export function currentRole(element: Element): string | null {
  return explicitRole(element) ?? implicitRole(element);
}

// True when the element is a control or a structure in its own right: it has
// native interaction, an ARIA role that means something, or a native role.
// This is what a rule claims with `targetHasNativeRole`. `none`,
// `presentation`, `generic`, and a token that is no role do not meet it.
export function hasRole(element: Element): boolean {
  if (hasNativeInteractiveRole(element)) return true;
  const explicit = explicitRole(element);
  if (explicit !== null) return !NO_ROLES.includes(explicit);
  return implicitRole(element) !== null;
}

// True when the element is a native control: the page has a real control
// there, and no rule, not even a reviewed override, writes over it.
export function isNativeControl(element: Element): boolean {
  switch (htmlName(element)) {
    case 'button':
    case 'select':
    case 'textarea':
    case 'summary':
      return true;
    case 'a':
      return element.hasAttribute('href');
    case 'input':
      return inputType(element) !== 'hidden';
    default:
      return false;
  }
}

// True when the element sits where a list item may: directly in a list.
export function inListContext(element: Element): boolean {
  const parent = element.parentElement;
  return parent !== null && currentRole(parent) === 'list';
}

// The role the element has today: its explicit role, or the native role of
// the few elements whose name can come from content.
export function existingRole(element: Element): string | null {
  const explicit = explicitRole(element);
  if (explicit !== null) return explicit;
  const name = htmlName(element);
  switch (name) {
    case 'button':
    case 'summary':
      return 'button';
    case 'a':
    case 'area':
      return element.hasAttribute('href') ? 'link' : null;
    case 'option':
      return 'option';
    case 'td':
      return 'cell';
    case 'th':
      return 'columnheader';
    case 'input':
      return BUTTON_INPUT_TYPES.includes(inputType(element)) ? 'button' : null;
    default:
      return /^h[1-6]$/.test(name) ? 'heading' : null;
  }
}

function lookupFor(element: Element): any {
  const root: any = element.getRootNode();
  const lookup: any = typeof root.getElementById === 'function' ? root : element.ownerDocument;
  return lookup !== null && typeof lookup.getElementById === 'function' ? lookup : null;
}

function resolvesReference(element: Element, references: string): boolean {
  const lookup = lookupFor(element);
  if (lookup === null) return false;
  for (const id of references.trim().split(/\s+/)) {
    if (id !== '' && lookup.getElementById(id) !== null) return true;
  }
  return false;
}

// True when every id in the list names an element in the same tree. A
// relationship the patch declares is only true while its target exists.
export function resolvesEveryReference(element: Element, references: string): boolean {
  const lookup = lookupFor(element);
  if (lookup === null) return false;
  const ids = references.trim().split(/\s+/).filter((id) => id !== '');
  return ids.length > 0 && ids.every((id) => lookup.getElementById(id) !== null);
}

function hasContentName(element: Element): boolean {
  if (htmlName(element) === 'input') {
    const type = inputType(element);
    if (type === 'submit' || type === 'reset') return true;
    return filled(element.getAttribute(type === 'image' ? 'alt' : 'value'));
  }
  if (filled(element.textContent)) return true;
  return element.querySelector('img[alt]:not([alt=""])') !== null;
}

function childText(element: Element, name: string, namespace: string): boolean {
  for (const child of Array.from(element.children)) {
    if (child.localName === name && child.namespaceURI === namespace && filled(child.textContent)) return true;
  }
  return false;
}

// A name the host language gives the element: a text alternative, a title, or
// the caption element that belongs to it.
function hasNativeName(element: Element): boolean {
  if (filled(element.getAttribute('title'))) return true;
  if (element.namespaceURI === SVG_NAMESPACE) return childText(element, 'title', SVG_NAMESPACE);
  switch (htmlName(element)) {
    case 'img':
    case 'area':
      return filled(element.getAttribute('alt'));
    case 'input':
      return inputType(element) === 'image' && filled(element.getAttribute('alt'));
    case 'fieldset':
      return childText(element, 'legend', HTML_NAMESPACE);
    case 'table':
      return childText(element, 'caption', HTML_NAMESPACE);
    case 'figure':
      return childText(element, 'figcaption', HTML_NAMESPACE);
    default:
      return false;
  }
}

// True when the element already has an accessible name from aria-label, a
// resolvable aria-labelledby, an associated label, a native naming mechanism
// (alt, title, legend, caption, figcaption, an SVG title), or, for a role that
// is named from content, non-empty content.
export function hasAccessibleName(element: Element): boolean {
  if (filled(element.getAttribute('aria-label'))) return true;
  const labelledby = element.getAttribute('aria-labelledby');
  if (labelledby !== null && resolvesReference(element, labelledby)) return true;
  const labels = (element as any).labels;
  if (labels !== undefined && labels !== null && labels.length > 0) return true;
  if (hasNativeName(element)) return true;
  const role = existingRole(element);
  return role !== null && NAMED_FROM_CONTENT.includes(role) && hasContentName(element);
}

// The attributes of the patch the element already carries with exactly the
// patch's value. Such an attribute is no conflict: the core does not write
// it, does not restore it, and does not remove it on revert.
export function sameAsPatch(element: Element, desired: readonly (readonly [string, string])[]): Set<string> {
  const same = new Set<string>();
  for (const [name, wanted] of desired) {
    if (element.getAttribute(name) === wanted) same.add(name);
  }
  return same;
}

// True when applying the patch would overwrite or contradict something the
// author already supplied on this element. `same` names the attributes the
// element already carries with the patch's own value (see sameAsPatch).
export function hasAuthorSemantics(element: Element, patch: Patch, same: ReadonlySet<string> = new Set()): boolean {
  for (const name of ATTRIBUTE_NAMES) {
    if (patch[name] !== undefined && !same.has(name) && filled(element.getAttribute(name))) return true;
  }
  const native = hasNativeInteractiveRole(element);
  if (patch.role !== undefined && native) return true;
  if (patch.tabindex !== undefined && native) return true;
  // A native role that is not generic is the author's semantics as much as a
  // role attribute is: a heading, a list, a landmark, a table.
  if (patch.role !== undefined && implicitRole(element) !== null) return true;
  // A control inside a native control would be operated twice.
  if ((patch.role !== undefined || patch.tabindex !== undefined) && insideNativeInteractive(element)) return true;
  // The author already made this element the patch's control. How it answers
  // the keyboard is the author's too: a second activation would double it.
  if (patch.keyboardActivation === true && same.has('role')) return true;
  if (
    (patch['aria-label'] !== undefined || patch['aria-labelledby'] !== undefined) &&
    hasNameBesides(element, same)
  ) {
    return true;
  }
  return false;
}

// True when the element has an accessible name other than the one the patch
// gives it. A naming attribute that already equals the patch's is the patch's
// own name, and it outranks every source below it.
function hasNameBesides(element: Element, same: ReadonlySet<string>): boolean {
  if (same.has('aria-labelledby')) return false;
  const labelledby = element.getAttribute('aria-labelledby');
  if (labelledby !== null && resolvesReference(element, labelledby)) return true;
  if (same.has('aria-label')) return false;
  return hasAccessibleName(element);
}

// True when the element's own role supports every state the patch sets. It is
// asked only of a patch with no role of its own; the loader has already held
// a patch role to the same table.
export function supportsPatchStates(element: Element, patch: Patch): boolean {
  const role = currentRole(element);
  for (const name of STATE_ATTRIBUTES) {
    if (patch[name] !== undefined && (role === null || !STATE_ROLES[name].includes(role))) return false;
  }
  if (patch['aria-modal'] !== undefined && (role === null || !MODAL_ROLES.includes(role))) return false;
  return true;
}

// Only a word with a letter or a digit says something. A glyph such as "×" or
// "▾" standing alone is not a label.
const SAYS_SOMETHING = /[\p{L}\p{N}]/u;
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/gu;

// A sign standing alone is part of the number after it: "+ 110", and "+" and
// "110" in two nodes, read as "+110", so a sign that flips is seen.
// Plus, hyphen-minus, minus sign (U+2212), plus-minus (U+00B1).
const LONE_SIGN = /^[+\-\u2212\u00b1]$/u;
const STARTS_NUMBER = /^\.?\p{N}/u;

// The words of `text` that say something. `sign` carries a lone sign from one
// call to the next, for a sign and its number in two nodes.
function words(text: string, sign = { pending: '' }): string[] {
  const found: string[] = [];
  for (const token of text.split(/\s+/)) {
    if (token === '') continue;
    if (LONE_SIGN.test(token)) {
      sign.pending = token;
      continue;
    }
    if (SAYS_SOMETHING.test(token)) found.push(STARTS_NUMBER.test(token) ? sign.pending + token : token);
    sign.pending = '';
  }
  return found;
}

function skipsText(element: Element, win: any): boolean {
  if (element.hasAttribute('hidden')) return true;
  if ((element.getAttribute('aria-hidden') ?? '').trim().toLowerCase() === 'true') return true;
  if (element.namespaceURI === SVG_NAMESPACE) return element.localName === 'title' || element.localName === 'desc';
  switch (htmlName(element)) {
    case 'script':
    case 'style':
    case 'template':
    case 'noscript':
    case 'select':
    case 'textarea':
    case 'datalist':
      return true;
    default:
      break;
  }
  const style = win.getComputedStyle(element);
  return style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse';
}

// True when a literal name is held to the text the element shows: its role,
// once the patch is applied, is named from content, and it is not a form
// field, whose content is a value. A dialog or a region is not labelled by
// repeating everything inside it.
export function nameFollowsContent(element: Element, role: string | null): boolean {
  if (role === null || !NAMED_FROM_CONTENT.includes(role)) return false;
  const tag = htmlName(element);
  return tag !== 'input' && tag !== 'select' && tag !== 'textarea';
}

// The text the element shows, lower case, with no white space, made of the
// words that have a letter or a digit, a lone sign joined to the number after
// it, even in another node; '' when it shows none. Hidden,
// `aria-hidden`, and not-displayed elements are skipped, an image gives its
// `alt`, and an element with its own `aria-label` gives that label in place of
// its content. Null when the walk passes `limit` characters or the node limit:
// such content cannot be contained in a name of that length.
export function shownText(element: Element, win: any, limit: number): string | null {
  let shown = '';
  let visited = 0;
  const sign = { pending: '' };
  const add = (text: string): boolean => {
    for (const word of words(text, sign)) shown += word.toLowerCase();
    return shown.length <= limit;
  };
  const collect = (node: Node): boolean => {
    for (let child = node.firstChild; child !== null; child = child.nextSibling) {
      visited += 1;
      if (visited > MAX_TEXT_NODES) return false;
      if (child.nodeType === 3) {
        if (!add((child as Text).data)) return false;
        continue;
      }
      if (child.nodeType !== 1 || skipsText(child as Element, win)) continue;
      const own = (child as Element).getAttribute('aria-label');
      if (filled(own)) {
        if (!add(own as string)) return false;
      } else if (htmlName(child as Element) === 'img') {
        if (!add((child as Element).getAttribute('alt') ?? '')) return false;
      } else if (!collect(child)) {
        return false;
      }
    }
    return true;
  };
  return collect(element) ? shown : null;
}

// True when `shown` (from shownText) is part of the name on the name's own
// token boundaries. The name is compared the same way, lower case and with no
// white space, but a match must begin where a word of the name begins and
// end where one ends: "2.1" and "10" are not in "Home win, 2.10", and
// "Harbor" split across two inline elements still is. Punctuation at the edge
// of a word may be left out: "Home win" is in "Home win, 2.10".
export function nameContainsShown(name: string, shown: string): boolean {
  if (shown === '') return true;
  let squeezed = '';
  const starts = new Set<number>();
  const ends = new Set<number>();
  for (const word of words(name)) {
    const lower = word.toLowerCase();
    const inner = Array.from(lower.matchAll(LETTER_OR_DIGIT));
    const first = inner[0].index as number;
    const last = (inner[inner.length - 1].index as number) + inner[inner.length - 1][0].length;
    starts.add(squeezed.length);
    starts.add(squeezed.length + first);
    ends.add(squeezed.length + last);
    ends.add(squeezed.length + lower.length);
    squeezed += lower;
  }
  for (let at = squeezed.indexOf(shown); at !== -1; at = squeezed.indexOf(shown, at + 1)) {
    if (starts.has(at) && ends.has(at + shown.length)) return true;
  }
  return false;
}
