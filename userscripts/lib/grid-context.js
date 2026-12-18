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
// Fail closed: within one group of controls, the number of controls must
// equal rows times columns exactly. If it does not, that group is left alone.

const collapse = (text) => text.replace(/\s+/g, ' ').trim();

/** The visible text of an element: its text nodes, joined by single spaces. */
export function visibleText(element) {
  const parts = [];
  const walker = element.ownerDocument.createTreeWalker(element, 4 /* NodeFilter.SHOW_TEXT */);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = collapse(node.nodeValue ?? '');
    if (text) parts.push(text);
  }
  return parts.join(' ');
}

/**
 * A row header's words: its text nodes that contain a letter. A score or a
 * ranking sitting beside a team name is a bare number and is left out.
 */
export function headerWords(element) {
  const parts = [];
  const walker = element.ownerDocument.createTreeWalker(element, 4);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = collapse(node.nodeValue ?? '');
    if (text && /\p{L}/u.test(text)) parts.push(text);
  }
  return parts.join(' ');
}

function kindOf(element, config) {
  const is = (spec) => element.matches(spec.selector) && (!spec.test || spec.test(element));
  if (is(config.control)) return 'control';
  if (is(config.rowHeader)) return 'row';
  if (is(config.columnHeader)) return 'column';
  return null;
}

/**
 * Reads one container and returns its groups in document order.
 *
 * A group is the controls of one event with the row headers that precede
 * them and the most recent run of column headers.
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
      const expected = rows.length * columns.length;
      const ok = rows.length > 0 && columns.length > 0 && controls.length === expected;
      groups.push({ rows: rows.slice(), columns: columns.slice(), controls: controls.slice(), ok });
    }
    controls = [];
  };

  for (const element of container.querySelectorAll(union)) {
    const kind = kindOf(element, config);
    if (!kind) continue;
    if (kind === 'control') {
      controls.push(element);
      inColumnRun = false;
    } else {
      // A header after controls starts the next group.
      if (lastKind === 'control') {
        flush();
        rows = [];
      }
      if (kind === 'row') {
        const words = headerWords(element);
        if (words) rows.push(words);
        inColumnRun = false;
      } else {
        // A fresh run of column headers replaces the previous run.
        if (!inColumnRun) columns = [];
        const words = visibleText(element);
        if (words) columns.push(words);
        inColumnRun = true;
      }
    }
    lastKind = kind;
  }
  flush();
  return groups;
}

/**
 * Names every control in every well-formed group under `root`.
 *
 * `written` is a WeakMap the caller keeps between passes. It remembers the
 * exact label this helper wrote, so a control whose label someone else has
 * set or changed is never overwritten.
 */
export function nameGridControls(root, config, written) {
  const result = { named: 0, unchanged: 0, skippedGroups: 0, foreignLabels: 0 };
  for (const container of root.querySelectorAll(config.container)) {
    for (const group of planGrid(container, config)) {
      if (!group.ok) {
        result.skippedGroups += 1;
        continue;
      }
      group.controls.forEach((control, index) => {
        const row = group.rows[Math.floor(index / group.columns.length)];
        const column = group.columns[index % group.columns.length];
        const own = visibleText(control);
        // The control's own visible text stays in the name, unchanged and last.
        const label = [row, column, own].filter(Boolean).join(', ');
        const current = control.getAttribute('aria-label');
        if (current !== null && current !== written.get(control)) {
          result.foreignLabels += 1;
          return;
        }
        if (control.hasAttribute('aria-labelledby')) {
          result.foreignLabels += 1;
          return;
        }
        if (current === label) {
          result.unchanged += 1;
          return;
        }
        control.setAttribute('aria-label', label);
        written.set(control, label);
        result.named += 1;
      });
    }
  }
  return result;
}

/** Removes every label this helper wrote and still owns. */
export function unnameGridControls(root, config, written) {
  let removed = 0;
  for (const control of root.querySelectorAll(config.control.selector)) {
    const mine = written.get(control);
    if (mine !== undefined && control.getAttribute('aria-label') === mine) {
      control.removeAttribute('aria-label');
      removed += 1;
    }
    written.delete(control);
  }
  return removed;
}

/**
 * Keeps the names current while the page changes: prices update, rows are
 * replaced. One observer, debounced, with a ceiling on passes per second.
 * It watches children and text only, so its own attribute writes do not
 * wake it. Returns a function that stops it and takes its labels back.
 */
export function watchGrid({ document, window, report, signal }, config) {
  const written = new WeakMap();
  const MIN_INTERVAL_MS = 200;
  let timer = null;
  let lastPass = 0;
  let lastReported = '';
  let stopped = false;

  const pass = () => {
    timer = null;
    if (stopped) return;
    lastPass = window.performance.now();
    const result = nameGridControls(document, config, written);
    const summary = `${result.named}/${result.skippedGroups}`;
    // Report when something was written, or when the skipped count changes.
    if (result.named > 0) report({ kind: 'applied', matchCount: result.named, attrs: ['aria-label'] });
    if (result.skippedGroups > 0 && summary !== lastReported) {
      report({ kind: 'skipped', matchCount: result.skippedGroups, reason: 'count-mismatch' });
    }
    lastReported = summary;
  };

  const schedule = () => {
    if (stopped || timer !== null) return;
    const wait = Math.max(50, MIN_INTERVAL_MS - (window.performance.now() - lastPass));
    timer = window.setTimeout(pass, wait);
  };

  const observer = new window.MutationObserver(schedule);
  observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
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
