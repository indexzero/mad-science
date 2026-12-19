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

function explicitRole(element: Element): string | null {
  const explicit = (element.getAttribute('role') ?? '').trim().toLowerCase().split(/\s+/)[0];
  return explicit === '' ? null : explicit;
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
// an explicit role, a native role, or native interaction. This is what a rule
// claims with `targetHasNativeRole`.
export function hasRole(element: Element): boolean {
  return currentRole(element) !== null || hasNativeInteractiveRole(element);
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

// True when applying the patch would overwrite or contradict something the
// author already supplied on this element.
export function hasAuthorSemantics(element: Element, patch: Patch): boolean {
  for (const name of ATTRIBUTE_NAMES) {
    if (patch[name] !== undefined && filled(element.getAttribute(name))) return true;
  }
  const native = hasNativeInteractiveRole(element);
  if (patch.role !== undefined && native) return true;
  if (patch.tabindex !== undefined && native) return true;
  // A native role that is not generic is the author's semantics as much as a
  // role attribute is: a heading, a list, a landmark, a table.
  if (patch.role !== undefined && implicitRole(element) !== null) return true;
  // A control inside a native control would be operated twice.
  if ((patch.role !== undefined || patch.tabindex !== undefined) && insideNativeInteractive(element)) return true;
  if (
    (patch['aria-label'] !== undefined || patch['aria-labelledby'] !== undefined) &&
    hasAccessibleName(element)
  ) {
    return true;
  }
  return false;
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

// Removes case and all white space, so that text split across inline elements
// compares equal to the same words in a name.
function squeeze(text: string): string {
  return text.toLowerCase().replace(/\s+/g, '');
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

// True when a literal name still contains the text the control shows (WCAG
// 2.5.3), compared without case or white space. A control that shows no text,
// such as an icon, passes. So does an element whose role is not named from
// its content: a dialog or a region is not labelled by repeating everything
// inside it.
//
// `role` is the role the element has once the patch is applied. The walk is
// bounded: content longer than the name cannot be contained in it, and a
// control with more nodes than the limit fails.
export function nameContainsVisibleText(element: Element, name: string, role: string | null, win: any): boolean {
  if (role === null || !NAMED_FROM_CONTENT.includes(role)) return true;
  const tag = htmlName(element);
  if (tag === 'input' || tag === 'select' || tag === 'textarea') return true;
  const wanted = squeeze(name);
  let shown = '';
  let visited = 0;
  // Returns false as soon as the content can no longer fit in the name.
  const collect = (node: Node): boolean => {
    for (let child = node.firstChild; child !== null; child = child.nextSibling) {
      visited += 1;
      if (visited > MAX_TEXT_NODES) return false;
      if (child.nodeType === 3) {
        shown += squeeze((child as Text).data);
        if (shown.length > wanted.length) return false;
      } else if (child.nodeType === 1 && !skipsText(child as Element, win)) {
        if (!collect(child)) return false;
      }
    }
    return true;
  };
  return collect(element) && wanted.includes(shown);
}
