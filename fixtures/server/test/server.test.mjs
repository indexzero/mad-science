import assert from 'node:assert/strict';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { after, before, beforeEach, describe, test } from 'node:test';

import { createFixtureServer, MAX_FIXER_BODY_BYTES, validateFixerEvent } from '../server.mjs';
import { API_PATHS, DEFAULT_PORT, FIXTURES, PAGE_FILES } from '../catalog.mjs';
import { parseDocument } from '../test-support/mini-dom.mjs';
import { rawRequest, readJournal, readPageSource, resetJournal, SERVER_FILE } from '../test-support/harness.mjs';

let fixture;
let base;

before(async () => {
  fixture = await createFixtureServer({ port: 0 });
  base = fixture.url;
});

after(async () => {
  await fixture.close();
});

beforeEach(async () => {
  await resetJournal(base);
});

const JSON_HEADERS = { 'Content-Type': 'application/json' };

function validEvent(extra = {}) {
  return { v: 1, kind: 'applied', t: 12.5, origin: 'http://127.0.0.1:41731', path: '/odds-cell.html', ...extra };
}

function postFixer(body, headers = JSON_HEADERS, options = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return rawRequest(base, { method: 'POST', path: '/__journal/fixer', headers, body: text, ...options });
}

describe('listener', () => {
  test('binds 127.0.0.1 and nothing else', () => {
    const address = fixture.server.address();
    assert.equal(address.address, '127.0.0.1');
    assert.equal(address.family, 'IPv4');
    assert.equal(base, `http://127.0.0.1:${address.port}`);
  });

  test('the default port is 41731', () => {
    assert.equal(DEFAULT_PORT, 41731);
  });

  test('createFixtureServer returns server, url, and close', () => {
    assert.deepEqual(Object.keys(fixture).sort(), ['close', 'server', 'url']);
    assert.equal(typeof fixture.close, 'function');
  });

  test('rejects a port that is not an integer in range', async () => {
    for (const port of [-1, 65536, 1.5, '41731', null]) {
      await assert.rejects(createFixtureServer({ port }), TypeError);
    }
  });

  test('close stops the listener and each server has its own journal', async () => {
    const other = await createFixtureServer({ port: 0 });
    const otherPort = other.server.address().port;
    await fetch(`${other.url}/api/slip/add`, { method: 'POST' });
    assert.equal((await readJournal(other.url)).length, 1);
    assert.equal((await readJournal(base)).length, 0);
    await other.close();

    const socket = net.connect({ host: '127.0.0.1', port: otherPort });
    const [error] = await once(socket, 'error');
    assert.equal(error.code, 'ECONNREFUSED');
  });
});

describe('mock API', () => {
  for (const apiPath of API_PATHS) {
    test(`POST ${apiPath} journals one entry with method and pathname only`, async () => {
      const response = await rawRequest(base, {
        method: 'POST',
        path: `${apiPath}?token=SECRET-QUERY&stake=999`,
        headers: {
          ...JSON_HEADERS,
          Cookie: 'session=SECRET-COOKIE',
          Authorization: 'Bearer SECRET-HEADER',
          'X-Trace': 'SECRET-HEADER'
        },
        body: JSON.stringify({ stake: 'SECRET-BODY', selection: 'home-win' })
      });
      assert.equal(response.status, 200);
      assert.match(response.headers['content-type'], /^application\/json/);
      assert.equal(response.headers['cache-control'], 'no-store');
      assert.ok(response.body.length < 200, 'the API answers with a small body');
      assert.deepEqual(JSON.parse(response.body), { ok: true });

      const entries = await readJournal(base);
      assert.deepEqual(entries, [{ seq: 1, kind: 'api', method: 'POST', path: apiPath }]);
      const serialized = JSON.stringify(entries);
      for (const secret of ['SECRET', 'token', '999', 'home-win', 'session', 'Bearer', '?']) {
        assert.ok(!serialized.includes(secret), `the journal must not contain ${secret}`);
      }
    });
  }

  test('seq counts up across calls', async () => {
    for (const apiPath of API_PATHS) {
      await fetch(`${base}${apiPath}`, { method: 'POST' });
    }
    const entries = await readJournal(base);
    assert.deepEqual(entries.map((entry) => entry.seq), [1, 2, 3, 4, 5, 6]);
    assert.deepEqual(entries.map((entry) => entry.path), [...API_PATHS]);
  });

  test('a wrong method on an API path answers 405 and is not journaled', async () => {
    for (const method of ['GET', 'HEAD', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      for (const apiPath of API_PATHS) {
        const response = await rawRequest(base, { method, path: apiPath });
        assert.equal(response.status, 405, `${method} ${apiPath}`);
        assert.equal(response.headers.allow, 'POST');
      }
    }
    assert.deepEqual(await readJournal(base), []);
  });

  test('an unknown path answers 404 and is not journaled', async () => {
    const unknown = [
      '/api', '/api/', '/api/slip', '/api/slip/unknown', '/api/slip/add/', '/api/slip/add/extra',
      '/API/SLIP/ADD', '/api/slip/%61dd', '/api/promo/claim', '/nope.html', '/__journal/other', '/__nope'
    ];
    for (const method of ['GET', 'POST']) {
      for (const requestPath of unknown) {
        const response = await rawRequest(base, { method, path: requestPath });
        assert.equal(response.status, 404, `${method} ${requestPath}`);
      }
    }
    assert.deepEqual(await readJournal(base), []);
  });
});

describe('journal', () => {
  test('GET /__journal returns only an entries array', async () => {
    const response = await fetch(`${base}/__journal`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { entries: [] });
  });

  test('reset clears the journal and restarts seq at 1', async () => {
    await fetch(`${base}/api/slip/add`, { method: 'POST' });
    await fetch(`${base}/api/slip/remove`, { method: 'POST' });
    assert.equal((await readJournal(base)).length, 2);

    const reset = await fetch(`${base}/__journal/reset`, { method: 'POST' });
    assert.equal(reset.status, 200);
    assert.deepEqual(await readJournal(base), []);

    await fetch(`${base}/api/slip/tab`, { method: 'POST' });
    assert.deepEqual(await readJournal(base), [{ seq: 1, kind: 'api', method: 'POST', path: '/api/slip/tab' }]);
  });

  test('journal endpoints refuse the wrong method and change nothing', async () => {
    await fetch(`${base}/api/slip/add`, { method: 'POST' });
    assert.equal((await rawRequest(base, { method: 'GET', path: '/__journal/reset' })).status, 405);
    assert.equal((await rawRequest(base, { method: 'DELETE', path: '/__journal' })).status, 405);
    assert.equal((await rawRequest(base, { method: 'POST', path: '/__journal' })).status, 405);
    assert.equal((await rawRequest(base, { method: 'GET', path: '/__journal/fixer' })).status, 405);
    assert.equal((await rawRequest(base, { method: 'POST', path: '/__health' })).status, 405);
    assert.equal((await readJournal(base)).length, 1);
  });

  test('reading the journal, the health check, and static files are not journaled', async () => {
    await fetch(`${base}/__journal`);
    await fetch(`${base}/__health`);
    await fetch(`${base}/`);
    await fetch(`${base}/odds-cell.html`);
    await fetch(`${base}/sportsbook.js`);
    assert.deepEqual(await readJournal(base), []);
  });
});

describe('fixer events', () => {
  test('accepts a valid event and journals it', async () => {
    const event = validEvent({ ruleId: 'fixture-odds-cell', matchCount: 1, attrs: ['role', 'aria-label', 'tabindex'] });
    const response = await postFixer(event);
    assert.equal(response.status, 200);
    assert.deepEqual(await readJournal(base), [{ seq: 1, kind: 'fixer', event }]);
  });

  test('accepts every optional key of the closed schema', async () => {
    const event = validEvent({
      kind: 'resource',
      ruleId: 'fixture-odds-cell',
      matchCount: 2,
      attrs: ['role', 'keyboardActivation'],
      reason: 'count-mismatch',
      resource: { origin: 'http://127.0.0.1:41731', pathname: '/api/slip/add', initiatorType: 'fetch' },
      scriptId: 'fixture-promo-focus',
      hash: 'a'.repeat(64),
      adapter: 'webextension',
      browser: { product: 'Safari', version: '26.2', engine: 'WebKit' },
      build: { coreHash: 'b'.repeat(64), rulesHash: 'c'.repeat(64) }
    });
    assert.equal((await postFixer(event, { 'Content-Type': 'application/json; charset=utf-8' })).status, 200);
    assert.deepEqual((await readJournal(base))[0].event, event);
  });

  test('api and fixer entries share one seq', async () => {
    await fetch(`${base}/api/slip/add`, { method: 'POST' });
    await postFixer(validEvent({ kind: 'ready' }));
    await fetch(`${base}/api/slip/remove`, { method: 'POST' });
    const entries = await readJournal(base);
    assert.deepEqual(entries.map((entry) => [entry.seq, entry.kind]), [[1, 'api'], [2, 'fixer'], [3, 'api']]);
  });

  test('rejects an unknown key at any level', async () => {
    const bad = [
      validEvent({ extra: 1 }),
      validEvent({ text: 'page text' }),
      validEvent({ resource: { origin: 'o', pathname: '/p', initiatorType: 'fetch', query: 'x' } }),
      validEvent({ browser: { product: 'p', version: 'v', engine: 'e', profile: 'x' } }),
      validEvent({ build: { coreHash: 'a', rulesHash: 'b', extra: 'c' } })
    ];
    for (const event of bad) {
      const response = await postFixer(event);
      assert.equal(response.status, 400, JSON.stringify(event));
      assert.match(JSON.parse(response.body).error, /unknown key/);
    }
    assert.deepEqual(await readJournal(base), []);
  });

  test('rejects a body over 4 KB and accepts one of exactly 4 KB', async () => {
    assert.equal(MAX_FIXER_BODY_BYTES, 4096);
    const json = JSON.stringify(validEvent());
    // Trailing spaces keep the JSON valid, so only the size can be the reason.
    const atLimit = json + ' '.repeat(MAX_FIXER_BODY_BYTES - Buffer.byteLength(json));
    const overLimit = `${atLimit} `;

    assert.equal((await postFixer(overLimit)).status, 413);
    assert.equal((await postFixer(json + ' '.repeat(6000))).status, 413);
    assert.equal((await postFixer(overLimit, JSON_HEADERS, { chunked: true })).status, 413);
    assert.deepEqual(await readJournal(base), []);

    assert.equal((await postFixer(atLimit)).status, 200);
    assert.equal((await readJournal(base)).length, 1);
  });

  test('rejects a wrong or missing content type', async () => {
    const body = JSON.stringify(validEvent());
    for (const headers of [
      { 'Content-Type': 'text/plain' },
      { 'Content-Type': 'application/x-www-form-urlencoded' },
      { 'Content-Type': 'application/jsonp' },
      { 'Content-Type': 'text/json' },
      {}
    ]) {
      const response = await postFixer(body, headers);
      assert.equal(response.status, 415, JSON.stringify(headers));
    }
    assert.deepEqual(await readJournal(base), []);
  });

  test('rejects malformed JSON and values outside the schema', async () => {
    const bad = [
      '{not json',
      '',
      '[]',
      'null',
      '"applied"',
      JSON.stringify([validEvent()]),
      JSON.stringify(validEvent({ v: 2 })),
      JSON.stringify(validEvent({ kind: 'clicked' })),
      JSON.stringify(validEvent({ t: 'now' })),
      JSON.stringify(validEvent({ t: -1 })),
      JSON.stringify(validEvent({ origin: '' })),
      JSON.stringify(validEvent({ path: '/odds-cell.html?token=abc' })),
      JSON.stringify(validEvent({ path: '/odds-cell.html#slip' })),
      JSON.stringify(validEvent({ path: 42 })),
      JSON.stringify(validEvent({ ruleId: 'r'.repeat(257) })),
      JSON.stringify(validEvent({ ruleId: null })),
      JSON.stringify(validEvent({ matchCount: 1.5 })),
      JSON.stringify(validEvent({ matchCount: -1 })),
      JSON.stringify(validEvent({ attrs: 'role' })),
      JSON.stringify(validEvent({ attrs: ['onclick'] })),
      JSON.stringify(validEvent({ attrs: ['style'] })),
      JSON.stringify(validEvent({ attrs: Array(17).fill('role') })),
      JSON.stringify(validEvent({ reason: 'because' })),
      JSON.stringify(validEvent({ adapter: 'webdriver' })),
      JSON.stringify(validEvent({ resource: { origin: 'o', pathname: '/api/slip/add?x=1', initiatorType: 'fetch' } })),
      JSON.stringify(validEvent({ resource: { origin: 'o', pathname: '/api/slip/add' } })),
      JSON.stringify(validEvent({ resource: 'fetch' })),
      JSON.stringify(validEvent({ browser: { product: 'p', version: 'v' } })),
      JSON.stringify(validEvent({ build: { coreHash: 'a' } })),
      JSON.stringify({ kind: 'applied', t: 1, origin: 'o', path: '/p' }),
      JSON.stringify({ v: 1, t: 1, origin: 'o', path: '/p' }),
      JSON.stringify({ v: 1, kind: 'applied', origin: 'o', path: '/p' }),
      JSON.stringify({ v: 1, kind: 'applied', t: 1, path: '/p' }),
      JSON.stringify({ v: 1, kind: 'applied', t: 1, origin: 'o' })
    ];
    for (const body of bad) {
      const response = await postFixer(body);
      assert.equal(response.status, 400, body);
    }
    assert.deepEqual(await readJournal(base), []);
  });

  test('validateFixerEvent rebuilds the event from the closed key set', () => {
    const input = validEvent({ ruleId: 'fixture-odds-cell', attrs: ['role'] });
    const result = validateFixerEvent(input);
    assert.equal(result.ok, true);
    assert.deepEqual(result.event, input);
    assert.notEqual(result.event, input);
    assert.notEqual(result.event.attrs, input.attrs);

    // Keys inherited from a prototype are not part of the event.
    const inherited = Object.create({ secret: 'cookie' });
    Object.assign(inherited, validEvent());
    assert.deepEqual(validateFixerEvent(inherited).event, validEvent());
  });
});

describe('static files', () => {
  test('serves every fixture page with its content type and no-store', async () => {
    for (const file of PAGE_FILES) {
      const response = await fetch(`${base}/${file}`);
      assert.equal(response.status, 200, file);
      assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8');
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(await response.text(), await readPageSource(file), file);
    }
  });

  test('serves the shared stylesheet and script with their content types', async () => {
    const css = await fetch(`${base}/sportsbook.css`);
    assert.equal(css.status, 200);
    assert.equal(css.headers.get('content-type'), 'text/css; charset=utf-8');
    assert.equal(css.headers.get('cache-control'), 'no-store');
    assert.equal(await css.text(), await readPageSource('sportsbook.css'));

    const js = await fetch(`${base}/sportsbook.js`);
    assert.equal(js.status, 200);
    assert.equal(js.headers.get('content-type'), 'text/javascript; charset=utf-8');
    assert.equal(js.headers.get('cache-control'), 'no-store');
    assert.equal(await js.text(), await readPageSource('sportsbook.js'));
  });

  test('a query string does not change which file is served', async () => {
    const response = await fetch(`${base}/odds-cell.html?cache=1`);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), await readPageSource('odds-cell.html'));
  });

  test('HEAD answers with headers and no body', async () => {
    const response = await rawRequest(base, { method: 'HEAD', path: '/odds-cell.html' });
    assert.equal(response.status, 200);
    assert.equal(response.body, '');
    assert.equal(Number(response.headers['content-length']), Buffer.byteLength(await readPageSource('odds-cell.html')));
  });

  test('a write method on a static file answers 405 and is not journaled', async () => {
    for (const method of ['POST', 'PUT', 'DELETE']) {
      const response = await rawRequest(base, { method, path: '/odds-cell.html' });
      assert.equal(response.status, 405, method);
      assert.equal(response.headers.allow, 'GET, HEAD');
    }
    assert.deepEqual(await readJournal(base), []);
  });

  test('refuses path traversal and anything outside fixtures/pages', async () => {
    const attempts = [
      '/../server/server.mjs',
      '/../server/catalog.mjs',
      '/..%2fserver%2fserver.mjs',
      '/..%2Fserver%2Fserver.mjs',
      '/%2e%2e/server/server.mjs',
      '/%2e%2e%2fserver%2fserver.mjs',
      '/..%5cserver%5cserver.mjs',
      '/..\\server\\server.mjs',
      '/pages/../../server/server.mjs',
      '/sportsbook.css/../../server/server.mjs',
      '/odds-cell.html/../../server/server.mjs',
      '/./../server/server.mjs',
      '/....//server/server.mjs',
      '/..',
      '/../',
      '/../../../../../../etc/passwd',
      '/%2e%2e%2f%2e%2e%2f%2e%2e%2fetc%2fpasswd',
      '//etc/passwd',
      '/etc/passwd',
      '/server.mjs',
      '/catalog.mjs',
      '/server/server.mjs',
      '/.gitignore',
      '/.hidden.html',
      '/odds-cell.html%00.css',
      '/%00',
      '/%zz',
      '/pages/odds-cell.html',
      '/./odds-cell.html',
      '/odds-cell.html/',
      '/odds-cell.html/..',
      '/sportsbook.css.map',
      '/odds-cell'
    ];
    for (const requestPath of attempts) {
      for (const method of ['GET', 'HEAD', 'POST']) {
        const response = await rawRequest(base, { method, path: requestPath });
        assert.equal(response.status, 404, `${method} ${requestPath}`);
        assert.ok(!response.body.includes('createFixtureServer'), requestPath);
        assert.ok(!response.body.includes('root:'), requestPath);
      }
    }
    assert.deepEqual(await readJournal(base), []);
  });
});

describe('index and health', () => {
  test('GET / is an accessible index that links every fixture page', async () => {
    const response = await fetch(`${base}/`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const html = await response.text();
    assert.match(html, /^<!doctype html>/);
    assert.ok(!/https?:\/\//.test(html), 'the index references no absolute URL');

    const doc = parseDocument(html);
    assert.equal(doc.documentElement.getAttribute('lang'), 'en');
    assert.notEqual(doc.title.trim(), '');
    assert.equal(doc.querySelectorAll('h1').length, 1);
    assert.equal(doc.querySelectorAll('main').length, 1);
    assert.equal(doc.querySelectorAll('table caption').length, 1);
    assert.equal(doc.querySelectorAll('thead th').length, 5);
    for (const th of doc.querySelectorAll('th')) {
      assert.ok(['col', 'row'].includes(th.getAttribute('scope')), 'every header cell has a scope');
    }
    assert.equal(doc.querySelectorAll('tbody tr').length, FIXTURES.length);

    const links = doc.querySelectorAll('main a').map((a) => a.getAttribute('href'));
    assert.deepEqual([...links].sort(), PAGE_FILES.map((file) => `/${file}`).sort());
    for (const a of doc.querySelectorAll('main a')) {
      assert.equal(`/${a.textContent}`, a.getAttribute('href'), 'each link is named for its page');
    }
  });

  test('GET /__health reports ok, the port, and the fixtures', async () => {
    const response = await fetch(`${base}/__health`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      ok: true,
      port: fixture.server.address().port,
      fixtures: FIXTURES.map((entry) => entry.name)
    });
  });
});

describe('command line', () => {
  test('--port starts a server that stops cleanly on SIGTERM', async () => {
    const child = spawn(process.execPath, [SERVER_FILE, '--port', '0'], { stdio: ['ignore', 'pipe', 'pipe'] });
    try {
      const [chunk] = await once(child.stdout, 'data');
      const match = /listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(chunk.toString());
      assert.ok(match, `unexpected output: ${chunk}`);
      const health = await (await fetch(`${match[1]}/__health`)).json();
      assert.equal(health.ok, true);
      assert.equal(`http://127.0.0.1:${health.port}`, match[1]);
    } finally {
      child.kill('SIGTERM');
    }
    const [code] = await once(child, 'exit');
    assert.equal(code, 0);
  });

  test('a bad argument exits with a usage error', async () => {
    for (const args of [['--port'], ['--port', 'abc'], ['--port', '70000'], ['--host', '0.0.0.0']]) {
      const child = spawn(process.execPath, [SERVER_FILE, ...args], { stdio: ['ignore', 'ignore', 'pipe'] });
      let stderr = '';
      child.stderr.on('data', (chunk) => {
        stderr += chunk;
      });
      const [code] = await once(child, 'exit');
      assert.equal(code, 2, args.join(' '));
      assert.match(stderr, /usage:/);
    }
  });
});
