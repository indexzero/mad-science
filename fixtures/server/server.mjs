#!/usr/bin/env node
// Fixture server for the a11y-harness mock sportsbook.
//
//   node fixtures/server/server.mjs [--port <n>]
//
// It serves the static pages in fixtures/pages/, a mock play-money API, and an
// in-memory ground-truth journal. It binds 127.0.0.1 only. The journal records
// the method and pathname of API calls and nothing else: no body, query string,
// header, or cookie is ever stored.

import http from 'node:http';
import path from 'node:path';
import { readFile, realpath, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { API_PATHS, BRAND, DEFAULT_PORT, FIXTURES, HOST } from './catalog.mjs';

const PAGES_DIR = path.resolve(fileURLToPath(new URL('../pages/', import.meta.url)));

const CONTENT_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8'
});

// A servable name is one flat file name: no slash, no leading dot, no "..".
const STATIC_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const API_PATH_SET = new Set(API_PATHS);
export const MAX_FIXER_BODY_BYTES = 4096;
const MAX_STRING = 256;
const MAX_ATTRS = 16;

// ---------------------------------------------------------------------------
// Fixer event schema (closed). Mirrors the FixerEvent type in D-003 "Events".
// ---------------------------------------------------------------------------

const EVENT_KEYS = Object.freeze([
  'v', 'kind', 't', 'origin', 'path', 'ruleId', 'matchCount', 'attrs', 'reason',
  'resource', 'scriptId', 'hash', 'adapter', 'browser', 'build'
]);
const EVENT_KINDS = new Set([
  'ready', 'applied', 'skipped', 'drift', 'reverted', 'invalid-rule', 'resource',
  'userscript-ran', 'scope-left'
]);
const EVENT_REASONS = new Set([
  'count-mismatch', 'author-semantics', 'out-of-scope', 'frame', 'budget', 'schema'
]);
const EVENT_ADAPTERS = new Set(['wkwebview', 'webextension']);
// The patch keys a rule may set; these are the only names "attrs" may carry.
const EVENT_ATTRS = new Set([
  'role', 'aria-label', 'aria-labelledby', 'aria-describedby', 'aria-controls',
  'aria-live', 'aria-atomic', 'aria-modal', 'aria-expanded', 'aria-selected',
  'aria-pressed', 'aria-invalid', 'tabindex', 'keyboardActivation'
]);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isShortString(value) {
  return typeof value === 'string' && value.length <= MAX_STRING;
}

function isCleanPath(value) {
  return isShortString(value) && !value.includes('?') && !value.includes('#');
}

// Validates a closed sub-object whose keys are all required short strings.
// Returns a rebuilt copy, or a string naming the problem.
function closedStrings(name, value, keys, pathKey) {
  if (!isPlainObject(value)) return `${name} must be an object`;
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) return `unknown key: ${name}.${key}`;
  }
  const copy = {};
  for (const key of keys) {
    const field = Object.hasOwn(value, key) ? value[key] : undefined;
    const ok = key === pathKey ? isCleanPath(field) : isShortString(field);
    if (!ok) return `invalid ${name}.${key}`;
    copy[key] = field;
  }
  return copy;
}

// Returns { ok: true, event } with the event rebuilt from the closed key set,
// or { ok: false, error }.
export function validateFixerEvent(raw) {
  const fail = (error) => ({ ok: false, error });
  if (!isPlainObject(raw)) return fail('event must be a JSON object');
  // Copy own keys only, so nothing inherited is ever read as part of an event.
  const input = Object.create(null);
  for (const key of Object.keys(raw)) {
    if (!EVENT_KEYS.includes(key)) return fail(`unknown key: ${key}`);
    input[key] = raw[key];
  }
  if (input.v !== 1) return fail('invalid v');
  if (!EVENT_KINDS.has(input.kind)) return fail('invalid kind');
  if (typeof input.t !== 'number' || !Number.isFinite(input.t) || input.t < 0) return fail('invalid t');
  if (!isShortString(input.origin) || input.origin === '') return fail('invalid origin');
  if (!isCleanPath(input.path)) return fail('invalid path');

  const event = { v: 1, kind: input.kind, t: input.t, origin: input.origin, path: input.path };

  for (const key of ['ruleId', 'scriptId', 'hash']) {
    if (key in input && !isShortString(input[key])) return fail(`invalid ${key}`);
  }
  if ('ruleId' in input) event.ruleId = input.ruleId;
  if ('matchCount' in input) {
    if (!Number.isInteger(input.matchCount) || input.matchCount < 0) return fail('invalid matchCount');
    event.matchCount = input.matchCount;
  }
  if ('attrs' in input) {
    const attrs = input.attrs;
    if (!Array.isArray(attrs) || attrs.length > MAX_ATTRS) return fail('invalid attrs');
    for (const name of attrs) {
      if (!EVENT_ATTRS.has(name)) return fail('invalid attrs entry');
    }
    event.attrs = [...attrs];
  }
  if ('reason' in input) {
    if (!EVENT_REASONS.has(input.reason)) return fail('invalid reason');
    event.reason = input.reason;
  }
  if ('resource' in input) {
    const resource = closedStrings('resource', input.resource, ['origin', 'pathname', 'initiatorType'], 'pathname');
    if (typeof resource === 'string') return fail(resource);
    event.resource = resource;
  }
  if ('scriptId' in input) event.scriptId = input.scriptId;
  if ('hash' in input) event.hash = input.hash;
  if ('adapter' in input) {
    if (!EVENT_ADAPTERS.has(input.adapter)) return fail('invalid adapter');
    event.adapter = input.adapter;
  }
  if ('browser' in input) {
    const browser = closedStrings('browser', input.browser, ['product', 'version', 'engine']);
    if (typeof browser === 'string') return fail(browser);
    event.browser = browser;
  }
  if ('build' in input) {
    const build = closedStrings('build', input.build, ['coreHash', 'rulesHash']);
    if (typeof build === 'string') return fail(build);
    event.build = build;
  }
  return { ok: true, event };
}

// ---------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------

function send(req, res, status, contentType, body, extraHeaders = {}) {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8');
  res.writeHead(status, {
    'Content-Type': contentType,
    'Content-Length': payload.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders
  });
  res.end(req.method === 'HEAD' ? undefined : payload);
  // Discard any request body that was not read, so the connection stays usable.
  req.resume();
}

function sendJson(req, res, status, value, extraHeaders) {
  send(req, res, status, 'application/json; charset=utf-8', `${JSON.stringify(value)}\n`, extraHeaders);
}

function notFound(req, res) {
  sendJson(req, res, 404, { ok: false, error: 'not found' });
}

function methodNotAllowed(req, res, allow) {
  sendJson(req, res, 405, { ok: false, error: 'method not allowed' }, { Allow: allow });
}

function escapeHtml(text) {
  return String(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function renderIndex() {
  const rows = FIXTURES.map((fixture) => {
    const [barrierPage, nativePage] = fixture.pages;
    const nativeCell = nativePage
      ? `<a href="/${escapeHtml(nativePage)}">${escapeHtml(nativePage)}</a>`
      : 'None';
    return [
      '        <tr>',
      `          <td>${fixture.number}</td>`,
      `          <th scope="row">${escapeHtml(fixture.title)}</th>`,
      `          <td>${escapeHtml(fixture.barrier)}</td>`,
      `          <td><a href="/${escapeHtml(barrierPage)}">${escapeHtml(barrierPage)}</a></td>`,
      `          <td>${nativeCell}</td>`,
      '        </tr>'
    ].join('\n');
  }).join('\n');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Fixture index | ${escapeHtml(BRAND)}</title>
  <link rel="icon" href="data:,">
  <link rel="stylesheet" href="/sportsbook.css">
</head>
<body>
  <header class="site-header">
    <p class="brand">${escapeHtml(BRAND)}</p>
    <p class="play-note">Play money only. Play chips have no cash value and nothing here is a real wager.</p>
  </header>
  <main>
    <h1>Accessibility fixtures</h1>
    <p>Each fixture is an invented sportsbook page. The barrier page has exactly one named barrier and works with a pointer. The native reference does the same task with native HTML.</p>
    <table class="fixture-table">
      <caption>Fixture pages served by this local server</caption>
      <thead>
        <tr>
          <th scope="col">Number</th>
          <th scope="col">Fixture</th>
          <th scope="col">Barrier</th>
          <th scope="col">Barrier page</th>
          <th scope="col">Native reference</th>
        </tr>
      </thead>
      <tbody>
${rows}
      </tbody>
    </table>
  </main>
  <footer class="site-footer">
    <p>${escapeHtml(BRAND)} is an invented sportsbook for accessibility testing. Its teams, odds, and offers are made up.</p>
  </footer>
</body>
</html>
`;
}

// ---------------------------------------------------------------------------
// Static files
// ---------------------------------------------------------------------------

// Maps a raw request pathname to a file inside PAGES_DIR, or null. Anything
// that is not one flat, known-type file name is refused, which is what stops
// path traversal: there is no way to name a parent directory.
async function resolveStaticFile(rawPathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(rawPathname);
  } catch {
    return null;
  }
  if (!decoded.startsWith('/')) return null;
  const name = decoded.slice(1);
  if (!STATIC_NAME.test(name) || name.includes('..')) return null;
  const contentType = CONTENT_TYPES[path.extname(name).toLowerCase()];
  if (!contentType) return null;

  const filePath = path.resolve(PAGES_DIR, name);
  if (path.dirname(filePath) !== PAGES_DIR) return null;
  try {
    const [realFile, realRoot] = await Promise.all([realpath(filePath), realpath(PAGES_DIR)]);
    if (path.dirname(realFile) !== realRoot) return null;
    const info = await stat(realFile);
    if (!info.isFile()) return null;
    return { filePath: realFile, contentType };
  } catch {
    return null;
  }
}

async function existingFixtureNames() {
  const names = [];
  for (const fixture of FIXTURES) {
    if (await resolveStaticFile(`/${fixture.pages[0]}`)) names.push(fixture.name);
  }
  return names;
}

// ---------------------------------------------------------------------------
// Request bodies
// ---------------------------------------------------------------------------

// Reads at most `limit` bytes. Resolves { tooLarge: true } as soon as the body
// is known to be larger, without buffering the rest.
function readLimitedBody(req, limit) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > limit) {
      resolve({ tooLarge: true });
      return;
    }
    const chunks = [];
    let size = 0;
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      req.off('data', onData);
      resolve(value);
    };
    const onData = (chunk) => {
      size += chunk.length;
      if (size > limit) {
        finish({ tooLarge: true });
        return;
      }
      chunks.push(chunk);
    };
    req.on('data', onData);
    req.on('end', () => finish({ tooLarge: false, body: Buffer.concat(chunks) }));
    req.on('error', (error) => {
      if (!settled) {
        settled = true;
        reject(error);
      }
    });
  });
}

function isJsonContentType(req) {
  const header = req.headers['content-type'];
  if (typeof header !== 'string') return false;
  return header.split(';')[0].trim().toLowerCase() === 'application/json';
}

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------

function pathnameOf(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.startsWith('/')) return null;
  let end = rawUrl.length;
  for (const mark of ['?', '#']) {
    const at = rawUrl.indexOf(mark);
    if (at !== -1 && at < end) end = at;
  }
  return rawUrl.slice(0, end);
}

function createHandler(state) {
  const journal = (entry) => {
    const seq = state.nextSeq;
    state.nextSeq += 1;
    state.entries.push({ seq, ...entry });
    return seq;
  };

  return async function handle(req, res) {
    const method = req.method;
    // The pathname is the only part of the request target that is ever kept.
    const pathname = pathnameOf(req.url);
    if (pathname === null) return notFound(req, res);

    if (pathname === '/') {
      if (method !== 'GET' && method !== 'HEAD') return methodNotAllowed(req, res, 'GET, HEAD');
      return send(req, res, 200, CONTENT_TYPES['.html'], renderIndex());
    }

    if (pathname === '/__health') {
      if (method !== 'GET') return methodNotAllowed(req, res, 'GET');
      return sendJson(req, res, 200, { ok: true, port: state.port, fixtures: await existingFixtureNames() });
    }

    if (pathname === '/__journal') {
      if (method !== 'GET') return methodNotAllowed(req, res, 'GET');
      return sendJson(req, res, 200, { entries: state.entries });
    }

    if (pathname === '/__journal/reset') {
      if (method !== 'POST') return methodNotAllowed(req, res, 'POST');
      state.entries = [];
      state.nextSeq = 1;
      return sendJson(req, res, 200, { ok: true });
    }

    if (pathname === '/__journal/fixer') {
      if (method !== 'POST') return methodNotAllowed(req, res, 'POST');
      if (!isJsonContentType(req)) {
        return sendJson(req, res, 415, { ok: false, error: 'content type must be application/json' });
      }
      const read = await readLimitedBody(req, MAX_FIXER_BODY_BYTES);
      if (read.tooLarge) {
        return sendJson(req, res, 413, { ok: false, error: `body exceeds ${MAX_FIXER_BODY_BYTES} bytes` });
      }
      let parsed;
      try {
        parsed = JSON.parse(read.body.toString('utf8'));
      } catch {
        return sendJson(req, res, 400, { ok: false, error: 'body is not valid JSON' });
      }
      const result = validateFixerEvent(parsed);
      if (!result.ok) return sendJson(req, res, 400, { ok: false, error: result.error });
      const seq = journal({ kind: 'fixer', event: result.event });
      return sendJson(req, res, 200, { ok: true, seq });
    }

    if (API_PATH_SET.has(pathname)) {
      if (method !== 'POST') return methodNotAllowed(req, res, 'POST');
      // Method and pathname only. The body is discarded unread by send().
      journal({ kind: 'api', method, path: pathname });
      return sendJson(req, res, 200, { ok: true });
    }

    const file = await resolveStaticFile(pathname);
    if (!file) return notFound(req, res);
    if (method !== 'GET' && method !== 'HEAD') return methodNotAllowed(req, res, 'GET, HEAD');
    return send(req, res, 200, file.contentType, await readFile(file.filePath));
  };
}

// Starts a fixture server on 127.0.0.1 and resolves once it is listening.
// `port: 0` asks the system for a free port; read it back from `url`.
export async function createFixtureServer({ port = DEFAULT_PORT } = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new TypeError(`port must be an integer from 0 to 65535, got ${String(port)}`);
  }
  const state = { entries: [], nextSeq: 1, port };
  const handle = createHandler(state);
  const server = http.createServer((req, res) => {
    handle(req, res).catch(() => {
      if (res.headersSent) {
        res.destroy();
      } else {
        sendJson(req, res, 500, { ok: false, error: 'internal error' });
      }
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen({ port, host: HOST, exclusive: true }, () => {
      server.off('error', reject);
      resolve();
    });
  });
  state.port = server.address().port;

  let closing = null;
  const close = () => {
    closing ??= new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
    return closing;
  };

  return { server, url: `http://${HOST}:${state.port}`, close };
}

// ---------------------------------------------------------------------------
// Command line
// ---------------------------------------------------------------------------

function parsePort(argv) {
  let port = DEFAULT_PORT;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    let value;
    if (arg === '--port') {
      i += 1;
      value = argv[i];
    } else if (arg.startsWith('--port=')) {
      value = arg.slice('--port='.length);
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
    if (value === undefined || !/^[0-9]{1,5}$/.test(value) || Number(value) > 65535) {
      throw new Error('--port needs an integer from 0 to 65535');
    }
    port = Number(value);
  }
  return port;
}

async function main() {
  let port;
  try {
    port = parsePort(process.argv.slice(2));
  } catch (error) {
    console.error(`${error.message}\nusage: node fixtures/server/server.mjs [--port <n>]`);
    process.exit(2);
  }

  let fixture;
  try {
    fixture = await createFixtureServer({ port });
  } catch (error) {
    console.error(`fixture server could not listen on ${HOST}:${port}: ${error.message}`);
    process.exit(1);
  }
  console.log(`fixture server listening on ${fixture.url}`);

  const stop = () => {
    fixture.close().then(() => process.exit(0));
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

if (import.meta.main) {
  await main();
}
