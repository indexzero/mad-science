// Existing-semantics detection. A patch is only applied where the author has
// supplied nothing it would overwrite; these predicates decide that. They read
// structure and attributes, and test text only for emptiness.

import { ATTRIBUTE_NAMES } from './schema.ts';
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

// The role the element has today: its explicit role, or the native role of
// the few elements whose name can come from content.
export function existingRole(element: Element): string | null {
  const explicit = (element.getAttribute('role') ?? '').trim().toLowerCase().split(/\s+/)[0];
  if (explicit !== '') return explicit;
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

function resolvesReference(element: Element, references: string): boolean {
  const root: any = element.getRootNode();
  const lookup: any = typeof root.getElementById === 'function' ? root : element.ownerDocument;
  if (lookup === null || typeof lookup.getElementById !== 'function') return false;
  for (const id of references.trim().split(/\s+/)) {
    if (id !== '' && lookup.getElementById(id) !== null) return true;
  }
  return false;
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

// True when the element already has an accessible name from aria-label, a
// resolvable aria-labelledby, an associated label, or, for a role that is
// named from content, non-empty content.
export function hasAccessibleName(element: Element): boolean {
  if (filled(element.getAttribute('aria-label'))) return true;
  const labelledby = element.getAttribute('aria-labelledby');
  if (labelledby !== null && resolvesReference(element, labelledby)) return true;
  const labels = (element as any).labels;
  if (labels !== undefined && labels !== null && labels.length > 0) return true;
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
  if (
    (patch['aria-label'] !== undefined || patch['aria-labelledby'] !== undefined) &&
    hasAccessibleName(element)
  ) {
    return true;
  }
  return false;
}
