// Gives each control in a visual grid the context a sighted user reads from
// its position: the row it sits in and the column it sits under.
//
// The barrier this repairs was measured on a live sportsbook: every price
// control was named by its price alone. A data table would announce "row
// header, column header, cell". This writes that same reading into each
// control's accessible name, and nothing else.
//
// It is a shared helper, not a site script: a site script passes the
// selectors for one site. It adds only `aria-label`, never touches a control
// that already has a name it did not write, and takes back what it wrote.
//
// It fails closed, and it takes back as well as leaving alone. On every pass
// a control keeps a name from this helper only if, in that pass:
//
//   - it is in a group whose control count is exactly rows times columns;
//   - no unrecognised header sits between that group's row headers and its
//     controls;
//   - where the page has a layout to measure, it is on its row header's line
//     and under its column header.
//
// A control that was named in an earlier pass and no longer meets all of
// that (its group lost a control, it moved, its class changed, it left the
// page) has the name removed. A stale name on a price is worse than none.

const collapse = (text) => text.replace(/\s+/g, ' ').trim();

// Text a user cannot see is not part of what a control says.
function isHidden(element) {
  if (element.hasAttribute('hidden') || element.getAttribute('aria-hidden') === 'true') return true;
  const view = element.ownerDocument.defaultView;
  if (!view || typeof view.getComputedStyle !== 'function') return false;
  const style = view.getComputedStyle(element);
  return style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse';
}

// Every piece of text an element shows, in order: its text nodes, the text
// alternative of an image, and a descendant's own label in place of that
// descendant's content. Hidden subtrees are skipped.
function textParts(element) {
  const parts = [];
  (function visit(node) {
    for (const child of node.childNodes) {
      if (child.nodeType === 3) {
        const text = collapse(child.nodeValue ?? '');
        if (text) parts.push(text);
      } else if (child.nodeType === 1) {
        if (isHidden(child)) continue;
        const label = collapse(child.getAttribute('aria-label') ?? '');
        if (label) {
          parts.push(label);
          continue;
        }
        const tag = child.localName;
        if (tag === 'img') {
          const alt = collapse(child.getAttribute('alt') ?? '');
          if (alt) parts.push(alt);
          continue;
        }
        if (tag === 'script' || tag === 'style' || tag === 'template') continue;
        visit(child);
      }
    }
  })(element);
  return parts;
}

/** The visible text of an element, joined by single spaces. */
export function visibleText(element) {
  return textParts(element).join(' ');
}

/**
 * A row header's words: its visible text pieces that contain a letter. A
 * score or a ranking sitting beside a team name is a bare number and is left
 * out.
 */
export function headerWords(element) {
  return textParts(element).filter((text) => /\p{L}/u.test(text)).join(' ');
}

// 'control', 'row', 'column', or 'other' for an element that has a row
// header's selector and is not one (another kind of link in the same grid).
function kindOf(element, config) {
  const is = (spec) => element.matches(spec.selector) && (!spec.test || spec.test(element));
  if (is(config.control)) return 'control';
  if (is(config.rowHeader)) return 'row';
  if (is(config.columnHeader)) return 'column';
  if (element.matches(config.rowHeader.selector)) return 'other';
  return null;
}

const box = (element) => {
  const rect = typeof element.getBoundingClientRect === 'function' ? element.getBoundingClientRect() : null;
  return rect && (rect.width > 0 || rect.height > 0) ? rect : null;
};

// How far a control may sit off its header's line and still belong to it.
const SLACK = 8;

/**
 * Whether a group's controls sit where its headers say: each on its row
 * header's line, under its column header. 'unmeasurable' when the page has
 * no layout (nothing has a size).
 */
export function alignment(group) {
  const boxes = [...group.rows, ...group.columns].map((header) => box(header.element));
  const controls = group.controls.map(box);
  if ([...boxes, ...controls].every((rect) => rect === null)) return 'unmeasurable';
  if ([...boxes, ...controls].some((rect) => rect === null)) return 'misaligned';
  const columns = group.columns.length;
  for (let index = 0; index < controls.length; index += 1) {
    const control = controls[index];
    const row = box(group.rows[Math.floor(index / columns)].element);
    const column = box(group.columns[index % columns].element);
    const centerY = control.top + control.height / 2;
    const centerX = control.left + control.width / 2;
    if (centerY < row.top - SLACK || centerY > row.bottom + SLACK) return 'misaligned';
    const columnCenter = column.left + column.width / 2;
    if (Math.abs(centerX - columnCenter) > Math.max(control.width, column.width) / 2 + SLACK) return 'misaligned';
  }
  return 'aligned';
}

/**
 * Reads one container and returns its groups in document order.
 *
 * A group is the controls of one event with the row headers that precede
 * them and the most recent run of column headers. `ok` says whether the
 * group may be named, and `reason` says why not.
 */
export function planGrid(container, config) {
  const union = [config.rowHeader.selector, config.columnHeader.selector, config.control.selector].join(', ');
  const groups = [];
  let rows = [];
  let columns = [];
  let controls = [];
  let inColumnRun = false;
  let lastKind = null;

  const flush = () => {
    if (controls.length > 0) {
      const group = { rows: rows.slice(), columns: columns.slice(), controls: controls.slice(), ok: false, reason: '' };
      if (rows.length === 0 || columns.length === 0) group.reason = 'no-header';
      else if (controls.length !== rows.length * columns.length) group.reason = 'count-mismatch';
      else {
        const placed = alignment(group);
        // A site script may insist on a layout to measure.
        if (placed === 'misaligned' || (placed === 'unmeasurable' && config.layout === 'required')) group.reason = 'misaligned';
        else group.ok = true;
      }
      groups.push(group);
    }
    controls = [];
  };

  for (const element of container.querySelectorAll(union)) {
    const kind = kindOf(element, config);
    if (!kind || isHidden(element)) continue;
    if (kind === 'control') {
      controls.push(element);
      inColumnRun = false;
    } else {
      // Anything that is not a control ends the group before it.
      if (lastKind === 'control') {
        flush();
        rows = [];
      }
      if (kind === 'other') {
        // Row headers followed by something else that looks like one, with
        // no control in between, were headers of an event with no controls.
        // They are not the next event's headers.
        rows = [];
        inColumnRun = false;
      } else if (kind === 'row') {
        const words = headerWords(element);
        if (words) rows.push({ element, words });
        inColumnRun = false;
      } else {
        // A fresh run of column headers replaces the previous run.
        if (!inColumnRun) columns = [];
        const words = visibleText(element);
        if (words) columns.push({ element, words });
        inColumnRun = true;
      }
    }
    lastKind = kind;
  }
  flush();
  return groups;
}

/**
 * Names every control in every well-formed group under `root`, and takes
 * this helper's name back from every control it named before that is not in
 * one now.
 *
 * `written` is a Map the caller keeps between passes: control to the exact
 * label this helper wrote. A control whose label someone else has set or
 * changed is never overwritten and never cleared.
 */
export function nameGridControls(root, config, written) {
  const result = { named: 0, unchanged: 0, removed: 0, skippedGroups: 0, foreignLabels: 0 };
  const wanted = new Map();
  for (const container of root.querySelectorAll(config.container)) {
    for (const group of planGrid(container, config)) {
      if (!group.ok) {
        result.skippedGroups += 1;
        continue;
      }
      group.controls.forEach((control, index) => {
        const row = group.rows[Math.floor(index / group.columns.length)].words;
        const column = group.columns[index % group.columns.length].words;
        // The control's own visible text stays in the name, unchanged and last.
        wanted.set(control, [row, column, visibleText(control)].filter(Boolean).join(', '));
      });
    }
  }

  // Take back first: a name this helper wrote on a control that is not in a
  // well-formed group in this pass.
  for (const [control, mine] of written) {
    if (wanted.has(control)) continue;
    if (control.getAttribute('aria-label') === mine) {
      control.removeAttribute('aria-label');
      result.removed += 1;
    }
    written.delete(control);
  }

  for (const [control, label] of wanted) {
    const current = control.getAttribute('aria-label');
    if ((current !== null && current !== written.get(control)) || control.hasAttribute('aria-labelledby')) {
      // Someone else named it, or changed the name after it was written.
      result.foreignLabels += 1;
      written.delete(control);
      continue;
    }
    if (current === label) {
      result.unchanged += 1;
      continue;
    }
    control.setAttribute('aria-label', label);
    written.set(control, label);
    result.named += 1;
  }
  return result;
}

/**
 * Removes every label this helper wrote and still owns, from every control
 * it named, wherever that control is now and whatever it matches now.
 */
export function unnameGridControls(root, config, written) {
  let removed = 0;
  for (const [control, mine] of written) {
    if (control.getAttribute('aria-label') === mine) {
      control.removeAttribute('aria-label');
      removed += 1;
    }
  }
  written.clear();
  return removed;
}

/**
 * Keeps the names current while the page changes: prices update, rows are
 * replaced, a market locks. One observer, debounced, with a ceiling on
 * passes per second. It watches children, text, and the attributes that
 * change what a control is or whether it shows, never `aria-label`, so its
 * own writes do not wake it. Returns a function that stops it and takes its
 * labels back.
 */
export function watchGrid({ document, window, report, signal }, config) {
  const written = new Map();
  const MIN_INTERVAL_MS = 200;
  let timer = null;
  let lastPass = 0;
  let lastSkipped = 0;
  let stopped = false;

  const pass = () => {
    timer = null;
    if (stopped) return;
    lastPass = window.performance.now();
    const result = nameGridControls(document, config, written);
    if (result.removed > 0) report({ kind: 'reverted', matchCount: result.removed, attrs: ['aria-label'] });
    if (result.named > 0) report({ kind: 'applied', matchCount: result.named, attrs: ['aria-label'] });
    // Report skipped groups when their number changes, not on every pass.
    if (result.skippedGroups > 0 && result.skippedGroups !== lastSkipped) {
      report({ kind: 'skipped', matchCount: result.skippedGroups, reason: 'count-mismatch' });
    }
    lastSkipped = result.skippedGroups;
  };

  const schedule = () => {
    if (stopped || timer !== null) return;
    const wait = Math.max(50, MIN_INTERVAL_MS - (window.performance.now() - lastPass));
    timer = window.setTimeout(pass, wait);
  };

  const observer = new window.MutationObserver(schedule);
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['class', 'hidden', 'aria-hidden', 'style', 'alt'],
  });
  pass();

  const stop = () => {
    if (stopped) return;
    stopped = true;
    observer.disconnect();
    if (timer !== null) window.clearTimeout(timer);
    const removed = unnameGridControls(document, config, written);
    if (removed > 0) report({ kind: 'reverted', matchCount: removed, attrs: ['aria-label'] });
  };
  signal.addEventListener('abort', stop, { once: true });
  return stop;
}
