// Runs one fixture page in jsdom the way a browser runs it with the extension
// loaded: content scripts from the manifest, in manifest order, at their
// declared run_at, before and around the page's own scripts.
//
// jsdom has one JavaScript world, so the content scripts and the page share
// it here. That is enough for conformance: the same core bytes, the same
// rules, and the same page are run once per host, and the hosts differ only
// in which reporting API the world provides.
//
// Nothing reaches the network. Every subresource request is answered from
// fixtures/pages on disk, or with a 404 that is recorded as a failure.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import vm from 'node:vm';

import { JSDOM, VirtualConsole, requestInterceptor } from 'jsdom';

const CONTENT_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

const plain = (value) => JSON.parse(JSON.stringify(value));

// Implements the match patterns this build can emit: scheme://host/*. Ports
// are not part of a pattern, exactly as in the browsers.
export function matchesPattern(pattern, url) {
  const parts = /^(https?):\/\/([^/*]+)\/\*$/.exec(pattern);
  if (parts === null) throw new Error(`unsupported match pattern in a test: ${pattern}`);
  const parsed = new URL(url);
  return parsed.protocol === `${parts[1]}:` && parsed.hostname === parts[2];
}

// Reads the content scripts a manifest declares, grouped by run_at, keeping
// manifest order. Only the top frame is loaded here, so all_frames does not
// change which entries apply.
export async function contentScriptsFor(extensionDir, manifest, url) {
  const groups = { document_start: [], document_end: [], document_idle: [] };
  for (const entry of manifest.content_scripts) {
    if (!entry.matches.some((pattern) => matchesPattern(pattern, url))) continue;
    for (const file of entry.js) {
      groups[entry.run_at].push({ name: file, code: await readFile(path.join(extensionDir, file), 'utf8') });
    }
  }
  return groups;
}

function installHost(window, host, record) {
  const receive = (message) => {
    record.messages.push(plain(message));
    record.lastActivity = performance.now();
    return Promise.resolve(undefined);
  };
  const runtime = { id: 'conformance-extension', sendMessage: receive };
  if (host === 'chrome') window.chrome = { runtime };
  if (host === 'browser') window.browser = { runtime };
  if (host === 'webkit') window.webkit = { messageHandlers: { fixer: { postMessage: receive } } };
  // jsdom has no sendBeacon. The stand-in records the request and sends
  // nothing, so a test can assert where the journal copy would have gone.
  Object.defineProperty(window.navigator, 'sendBeacon', {
    configurable: true,
    value(url, body) {
      record.beacons.push({ url: String(url), type: body?.type ?? null });
      return true;
    },
  });
}

function runScripts(window, scripts, record) {
  for (const script of scripts) {
    try {
      new vm.Script(script.code, { filename: script.name }).runInContext(window);
    } catch (error) {
      record.errors.push(`content script ${script.name} threw: ${error?.message ?? error}`);
    }
  }
}

// Loads one page and returns what the host saw.
//   host: 'chrome' | 'browser' | 'webkit' | 'none'
//   scripts: { document_start, document_end, document_idle } arrays of { name, code }
//
// The fixtures act on fixed delays of up to 500 ms after load (the overlay,
// the late duplicate). The run ends once at least `minMs` have passed since
// load and the page has then been quiet (no DOM mutation, no reported event)
// for `quietMs`, so a slow machine waits longer instead of cutting a run short.
export async function runPage({ pagesDir, origin, pathname, host, scripts, minMs = 700, quietMs = 250, maxMs = 5000 }) {
  const record = { messages: [], beacons: [], errors: [], requests: [], lastActivity: 0 };
  const html = await readFile(path.join(pagesDir, pathname), 'utf8');

  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (error) => {
    record.errors.push(`jsdom: ${error?.message ?? error}`);
  });

  const serveFromDisk = requestInterceptor(async (request) => {
    const url = new URL(request.url);
    record.requests.push(url.href);
    const file = path.join(pagesDir, decodeURIComponent(url.pathname));
    if (url.origin !== origin || path.relative(pagesDir, file).startsWith('..')) {
      record.errors.push(`request outside the fixture origin: ${url.href}`);
      return new Response('', { status: 404 });
    }
    try {
      const bytes = await readFile(file);
      const type = CONTENT_TYPES[path.extname(file)] ?? 'application/octet-stream';
      return new Response(bytes, { headers: { 'Content-Type': type } });
    } catch {
      record.errors.push(`missing fixture resource: ${url.href}`);
      return new Response('', { status: 404 });
    }
  });

  const dom = new JSDOM(html, {
    url: `${origin}${pathname}`,
    contentType: 'text/html',
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    resources: { interceptors: [serveFromDisk] },
    virtualConsole,
    beforeParse(window) {
      installHost(window, host, record);
      // document_start: the document exists and holds no node yet.
      runScripts(window, scripts.document_start, record);
      window.document.addEventListener('DOMContentLoaded', () => {
        runScripts(window, scripts.document_end, record);
      });
      window.addEventListener('load', () => {
        runScripts(window, scripts.document_idle, record);
      });
    },
  });

  const { window } = dom;
  if (window.document.readyState !== 'complete') {
    await new Promise((resolve) => window.addEventListener('load', resolve, { once: true }));
  }

  const loaded = performance.now();
  record.lastActivity = loaded;
  const watcher = new window.MutationObserver(() => {
    record.lastActivity = performance.now();
  });
  watcher.observe(window.document, { subtree: true, childList: true, attributes: true, characterData: true });
  for (;;) {
    await delay(25);
    const now = performance.now();
    if (now - loaded >= maxMs) break;
    if (now - loaded >= minMs && now - record.lastActivity >= quietMs) break;
  }
  watcher.disconnect();

  const active = window.document.activeElement;
  const result = {
    events: record.messages,
    beacons: record.beacons,
    errors: record.errors,
    requests: record.requests,
    html: window.document.documentElement.outerHTML,
    activeElement: active === null ? null : `${active.localName}#${active.id}`,
    hasBootstrapGlobal: Object.hasOwn(window, '__A11Y_FIXER_BOOTSTRAP__'),
  };
  window.close();
  return result;
}
