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
//
// The helper does not forget a name it wrote. A copy of a named control,
// made when a page re-parses its own markup, carries a label this helper
// wrote: it is renamed and cleared like the original. A control the page
// later names its own way (`aria-labelledby`) has this helper's label taken
// off at once. Stopping clears every label it wrote, on originals and copies
// alike. The one thing it will not touch is a label it never wrote.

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
 * header's line and nearer to it than to any other row header of the group,
 * and under its column header and nearer to it than to any other column.
 * 'unmeasurable' when the page has no layout (nothing has a size).
 */
export function alignment(group) {
  const rows = group.rows.map((header) => box(header.element));
  const columns = group.columns.map((header) => box(header.element));
  const controls = group.controls.map(box);
  const all = [...rows, ...columns, ...controls];
  if (all.every((rect) => rect === null)) return 'unmeasurable';
  // Some sized and some not is a layout this helper cannot read.
  if (all.some((rect) => rect === null)) return 'misaligned';
  const middleY = (rect) => rect.top + rect.height / 2;
  const middleX = (rect) => rect.left + rect.width / 2;
  // The index of the one nearest value, or -1 when two are equally near.
  const nearest = (value, candidates) => {
    const distances = candidates.map((candidate) => Math.abs(value - candidate));
    const least = Math.min(...distances);
    return distances.filter((distance) => distance === least).length === 1 ? distances.indexOf(least) : -1;
  };
  for (let index = 0; index < controls.length; index += 1) {
    const control = controls[index];
    const rowIndex = Math.floor(index / columns.length);
    const columnIndex = index % columns.length;
    const row = rows[rowIndex];
    const column = columns[columnIndex];
    const y = middleY(control);
    const x = middleX(control);
    if (y < row.top - SLACK || y > row.bottom + SLACK) return 'misaligned';
    if (nearest(y, rows.map(middleY)) !== rowIndex) return 'misaligned';
    if (Math.abs(x - middleX(column)) > Math.max(control.width, column.width) / 2 + SLACK) return 'misaligned';
    if (nearest(x, columns.map(middleX)) !== columnIndex) return 'misaligned';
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

// The label strings a ledger's helper has written, newest last. A control
// that carries one of them and is not in the ledger is a copy of a control
// this helper named (the page re-parsed its markup): it is this helper's to
// rename and to clear, not a name someone else wrote.
const LABELS = new WeakMap();
const LABEL_LIMIT = 4096;
function labelsOf(written) {
  let labels = LABELS.get(written);
  if (!labels) {
    labels = new Set();
    LABELS.set(written, labels);
  }
  return labels;
}
function remember(labels, label) {
  labels.delete(label);
  labels.add(label);
  if (labels.size > LABEL_LIMIT) labels.delete(labels.values().next().value);
}

/**
 * Names every control in every well-formed group under `root`, and takes
 * this helper's name back from every control that carries one and is not in
 * a well-formed group now.
 *
 * `written` is a Map the caller keeps between passes: control to the exact
 * label this helper wrote. A control whose label someone else has set or
 * changed is never overwritten and never cleared. A control the page has
 * since named another way (`aria-labelledby`) loses this helper's label
 * rather than keeping one that would go stale behind it.
 */
export function nameGridControls(root, config, written) {
  const result = { named: 0, renamed: 0, unchanged: 0, removed: 0, skippedGroups: 0, misplacedGroups: 0, foreignLabels: 0 };
  const labels = labelsOf(written);
  const wanted = new Map();
  const containers = [...root.querySelectorAll(config.container)];
  // A site script may say when the page is the one it was written for.
  const active = typeof config.active !== 'function' || config.active(root) === true;
  if (active) {
    for (const container of containers) {
      for (const group of planGrid(container, config)) {
        if (!group.ok) {
          if (group.reason === 'count-mismatch') result.skippedGroups += 1;
          else result.misplacedGroups += 1;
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
  }

  // Take back first: a name this helper wrote on a control that is not in a
  // well-formed group in this pass.
  for (const [control, mine] of written) {
    if (wanted.has(control)) continue;
    if (control.getAttribute('aria-label') === mine) {
      control.removeAttribute('aria-label');
      // A node that has left the document is cleaned and not counted: the
      // count is of names taken off the page.
      if (control.isConnected) result.removed += 1;
    }
    written.delete(control);
  }
  // And from copies of such controls, which the ledger never held.
  for (const container of containers) {
    for (const element of container.querySelectorAll('[aria-label]')) {
      if (!wanted.has(element) && labels.has(element.getAttribute('aria-label'))) {
        element.removeAttribute('aria-label');
        result.removed += 1;
      }
    }
  }

  for (const [control, label] of wanted) {
    const current = control.getAttribute('aria-label');
    const mine = written.get(control);
    const own = current !== null && (current === mine || (mine === undefined && labels.has(current)));
    if (control.hasAttribute('aria-labelledby')) {
      // The page names it another way now.
      if (own) {
        control.removeAttribute('aria-label');
        result.removed += 1;
      }
      written.delete(control);
      result.foreignLabels += 1;
      continue;
    }
    if (current !== null && !own) {
      // Someone else named it, or changed the name after it was written.
      result.foreignLabels += 1;
      written.delete(control);
      continue;
    }
    if (current === label) {
      written.set(control, label);
      result.unchanged += 1;
      continue;
    }
    control.setAttribute('aria-label', label);
    remember(labels, label);
    written.set(control, label);
    if (current === null) result.named += 1;
    else result.renamed += 1;
  }
  return result;
}

/**
 * Removes every label this helper wrote and still owns: from every control
 * it named, wherever that control is now and whatever it matches now, and
 * from every copy of one anywhere under `root`.
 */
export function unnameGridControls(root, config, written) {
  let removed = 0;
  const labels = labelsOf(written);
  for (const [control, mine] of written) {
    if (control.getAttribute('aria-label') === mine) {
      control.removeAttribute('aria-label');
      if (control.isConnected) removed += 1;
    }
  }
  written.clear();
  for (const element of root.querySelectorAll('[aria-label]')) {
    if (labels.has(element.getAttribute('aria-label'))) {
      element.removeAttribute('aria-label');
      removed += 1;
    }
  }
  labels.clear();
  return removed;
}

/**
 * Keeps the names current while the page changes: prices update, rows are
 * replaced, a market locks. One observer, debounced, with a ceiling on
 * passes per second. It watches children, text, and the attributes that
 * change what a control is, whether it shows, or how the page names it,
 * never `aria-label`, so its own writes do not wake it. Returns a function
 * that stops it and takes its labels back.
 *
 * What it reports: `applied` when controls that had no name are named (not
 * when a name follows a price), `reverted` when names are taken back, and
 * `skipped` when the number of groups it had to leave alone changes:
 * `count-mismatch` for a group that is not rows times columns, `schema` for
 * a group whose headers or placement are not what the script declares.
 */
export function watchGrid({ document, window, report, signal }, config) {
  const written = new Map();
  const MIN_INTERVAL_MS = 200;
  let timer = null;
  let lastPass = 0;
  let lastSkipped = '0/0';
  let stopped = false;

  const pass = () => {
    timer = null;
    if (stopped) return;
    lastPass = window.performance.now();
    const result = nameGridControls(document, config, written);
    if (result.removed > 0) report({ kind: 'reverted', matchCount: result.removed, attrs: ['aria-label'] });
    if (result.named > 0) report({ kind: 'applied', matchCount: result.named, attrs: ['aria-label'] });
    // Report skipped groups when their number changes, not on every pass.
    const skipped = `${result.skippedGroups}/${result.misplacedGroups}`;
    if (skipped !== lastSkipped) {
      if (result.skippedGroups > 0) report({ kind: 'skipped', matchCount: result.skippedGroups, reason: 'count-mismatch' });
      if (result.misplacedGroups > 0) report({ kind: 'skipped', matchCount: result.misplacedGroups, reason: 'schema' });
    }
    lastSkipped = skipped;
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
    attributeFilter: ['class', 'hidden', 'aria-hidden', 'aria-labelledby', 'style', 'alt', 'id'],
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
