// The action popup: a read-only view of what this extension was built from
// and what its content scripts have reported in this browser session.
//
// It reads two things: the data file the build generated beside it, and the
// record the service worker keeps in storage.session. It sends nothing to any
// page and makes no network request. All text is written with textContent.

(() => {
  'use strict';

  const STATE_KEY = 'fixer.diagnostics';
  const NOTICE_DELAY_MS = 1000;

  const packaged = globalThis.__A11Y_FIXER_DIAGNOSTICS__;
  // Prefers the portable `browser` namespace and falls back to `chrome`.
  const api = globalThis.browser ?? globalThis.chrome;

  const byId = (id) => document.getElementById(id);

  function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }

  function setStatus(text) {
    byId('status').textContent = text;
  }

  function cell(tag, text, scope) {
    const element = document.createElement(tag);
    if (scope !== undefined) element.setAttribute('scope', scope);
    element.textContent = text;
    return element;
  }

  function codeCell(text) {
    const element = document.createElement('td');
    const code = document.createElement('code');
    code.textContent = text;
    element.append(code);
    return element;
  }

  function row(...cells) {
    const element = document.createElement('tr');
    element.append(...cells);
    return element;
  }

  function plural(count, one, many) {
    return `${count} ${count === 1 ? one : many}`;
  }

  // The newest `ready` event names the core and rules a page actually ran.
  // After a rebuild the browser keeps running the old content scripts until
  // the extension is reloaded, and this is where that shows.
  function describeHandshake(events) {
    const ready = events.findLast((event) => event.kind === 'ready' && isRecord(event.build));
    if (ready === undefined) return 'No page has reported ready in this browser session.';
    const same =
      ready.build.coreHash === packaged.build.coreHash && ready.build.rulesHash === packaged.build.rulesHash;
    return same
      ? `Matches this build (${ready.origin}${ready.path}).`
      : `Differs from this build (${ready.origin}${ready.path}). Reload the extension, then reload the page.`;
  }

  function renderBuild(events) {
    const manifest = api.runtime.getManifest();
    byId('build-target').textContent = `${packaged.target} (${packaged.adapter})`;
    byId('build-version').textContent = `${manifest.name} ${manifest.version}`;
    byId('build-rule-count').textContent = plural(packaged.ruleCount, 'rule', 'rules');
    byId('build-core-hash').textContent = packaged.build.coreHash;
    byId('build-rules-hash').textContent = packaged.build.rulesHash;
    byId('build-handshake').textContent = describeHandshake(events);
  }

  // Asks the browser whether the pattern is granted right now. Safari grants
  // site access per site and the person can withhold or revoke it.
  async function siteAccess(pattern) {
    try {
      if (typeof api.permissions?.contains !== 'function') return 'Unknown';
      return (await api.permissions.contains({ origins: [pattern] }))
        ? 'Granted'
        : 'Not granted. Allow this site in the extension settings of the browser.';
    } catch {
      return 'Unknown';
    }
  }

  async function renderHosts() {
    const rows = [];
    for (const host of packaged.hosts) {
      rows.push(row(cell('th', host.origin, 'row'), codeCell(host.pattern), cell('td', await siteAccess(host.pattern))));
    }
    byId('hosts').replaceChildren(...rows);

    // The manifest the browser loaded is the effective grant. It is re-read
    // only when the extension is reloaded, so it can lag a rebuild.
    const loaded = [...(api.runtime.getManifest().host_permissions ?? [])].sort();
    const built = [...packaged.matchPatterns].sort();
    const warning = byId('hosts-warning');
    const differs = loaded.length !== built.length || loaded.some((pattern, index) => pattern !== built[index]);
    warning.hidden = !differs;
    warning.textContent = differs
      ? `The loaded manifest grants ${loaded.join(', ') || 'no host'}, which differs from this build. Reload the extension.`
      : '';
  }

  // A user script has two hashes. `hash` is the SHA-256 of its packaged file.
  // `eventHash` is the value the script reports in its own events, which the
  // build read from that file; the Detail column of a `userscript-ran` event
  // shows the same value. It is null for a file that carries no hash of its
  // own, and no event from such a script is recorded.
  function renderUserscripts() {
    const scripts = packaged.userscripts;
    byId('userscripts-empty').hidden = scripts.length !== 0;
    byId('userscripts-table').hidden = scripts.length === 0;
    byId('userscripts').replaceChildren(
      ...scripts.map((script) =>
        row(
          cell('th', script.id, 'row'),
          cell('td', script.runAt),
          cell('td', script.scope.origin),
          cell('td', script.scope.pathname),
          codeCell(script.hash),
          typeof script.eventHash === 'string' ? codeCell(script.eventHash) : cell('td', 'Not known'),
        ),
      ),
    );
  }

  // Every field shown here is a name or a count the core's sanitizer allows.
  function describeEvent(event) {
    const parts = [];
    if (typeof event.matchCount === 'number') parts.push(`matches ${event.matchCount}`);
    if (typeof event.reason === 'string') parts.push(`reason ${event.reason}`);
    if (Array.isArray(event.attrs) && event.attrs.length > 0) parts.push(`attributes ${event.attrs.join(', ')}`);
    if (isRecord(event.resource)) {
      parts.push(`resource ${event.resource.initiatorType} ${event.resource.origin}${event.resource.pathname}`);
    }
    if (typeof event.adapter === 'string') parts.push(`adapter ${event.adapter}`);
    if (isRecord(event.browser)) {
      parts.push(`browser ${event.browser.product} ${event.browser.version} (${event.browser.engine})`);
    }
    if (typeof event.hash === 'string') parts.push(`hash ${event.hash}`);
    return parts.join('; ');
  }

  function renderEvents(state) {
    // The worker writes a count for every kind the core defines, so this view
    // never needs its own list of kinds. Before the first event there is no
    // record at all, and the paragraph says so in place of two empty tables.
    const kinds = Object.keys(state.counts);
    const untouched = kinds.length === 0 && state.total === 0 && state.dropped === 0;
    byId('events-empty').hidden = !untouched;
    byId('counts-table').hidden = untouched;
    byId('counts').replaceChildren(
      ...kinds.map((kind) => row(cell('th', kind, 'row'), cell('td', String(state.counts[kind])))),
    );
    // The worker drops a message that is malformed, and one that names a
    // rule, script, hash, browser, or host this build does not declare.
    byId('counts-caption').textContent =
      `Events by kind in this browser session: ${state.total} accepted, ` +
      `${state.dropped} dropped as malformed or not declared by this build`;

    const events = state.events;
    byId('events-table').hidden = events.length === 0;
    byId('events-caption').textContent =
      `Recent events, newest first: ${events.length} of ${state.total} recorded`;
    const first = state.total - events.length + 1;
    byId('events').replaceChildren(
      ...events
        .map((event, index) =>
          row(
            cell('th', String(first + index), 'row'),
            cell('td', event.kind),
            cell('td', event.ruleId ?? event.scriptId ?? ''),
            cell('td', event.origin),
            cell('td', event.path),
            cell('td', describeEvent(event)),
          ),
        )
        .reverse(),
    );
  }

  // The worker validates every event before it stores it. This view still
  // reads the record defensively, because a missing key is the normal state
  // of a fresh browser session.
  async function readState() {
    const stored = (await api.storage.session.get(STATE_KEY))[STATE_KEY];
    const state = { total: 0, dropped: 0, counts: {}, events: [] };
    if (!isRecord(stored)) return state;
    if (Number.isSafeInteger(stored.total)) state.total = stored.total;
    if (Number.isSafeInteger(stored.dropped)) state.dropped = stored.dropped;
    if (isRecord(stored.counts)) {
      for (const [kind, value] of Object.entries(stored.counts)) {
        if (Number.isSafeInteger(value)) state.counts[kind] = value;
      }
    }
    if (Array.isArray(stored.events)) state.events = stored.events.filter(isRecord);
    return state;
  }

  // New events do not redraw the tables under a reader's cursor. They post
  // one polite notice, at most once a second, and Refresh shows them.
  let notice = null;

  function cancelNotice() {
    if (notice !== null) clearTimeout(notice);
    notice = null;
  }

  async function render(announcement) {
    cancelNotice();
    try {
      const state = await readState();
      renderBuild(state.events);
      renderUserscripts();
      renderEvents(state);
      await renderHosts();
      setStatus(announcement ?? `Showing ${plural(state.events.length, 'event', 'events')}.`);
    } catch {
      setStatus('Diagnostics could not be read from the extension.');
    }
  }

  byId('refresh').addEventListener('click', () => {
    render();
  });

  byId('clear').addEventListener('click', async () => {
    try {
      await api.storage.session.remove(STATE_KEY);
      await render('Recorded events cleared.');
    } catch {
      setStatus('Recorded events could not be cleared.');
    }
  });

  api.storage.onChanged.addListener((changes, area) => {
    if (area !== 'session' || !Object.hasOwn(changes, STATE_KEY) || notice !== null) return;
    if (changes[STATE_KEY].newValue === undefined) return;
    notice = setTimeout(() => {
      notice = null;
      setStatus('New events were recorded. Activate Refresh to show them.');
    }, NOTICE_DELAY_MS);
  });

  render();
})();
