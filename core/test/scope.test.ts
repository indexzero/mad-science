import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  compilePathPattern,
  compileRuleScope,
  compileScriptScope,
  matchPathPattern,
  matchScope,
  parseOrigin,
  readContext,
} from '../src/scope.ts';
import type { CompiledScope } from '../src/scope.ts';
import { ALLOWED, LIVE_ORIGIN, ORIGIN, page } from './support/dom.ts';

const EXACT = { scheme: 'http', host: '127.0.0.1', port: 41731, path: '/odds-cell.html', frame: 'top' };

function scope(input: unknown): CompiledScope {
  const compiled = compileRuleScope(input, ALLOWED);
  assert.ok(compiled.ok, compiled.ok ? '' : compiled.errors.join('; '));
  return compiled.scope;
}

// Matches a scope against a document URL, as a top-level document by default.
function matches(input: unknown, href: string, frame: { isTop?: boolean; top?: string } = {}) {
  const location: Record<string, unknown> = { href };
  if (frame.top !== undefined) location.ancestorOrigins = [frame.top];
  const win: Record<string, unknown> = { location };
  win.top = frame.isTop === false ? {} : win;
  const context = readContext(win);
  assert.notEqual(context, null);
  return matchScope(scope(input), context as NonNullable<typeof context>);
}

test('scope: an exact URL matches', () => {
  assert.deepEqual(matches(EXACT, `${ORIGIN}/odds-cell.html`), { match: true });
});

test('scope: a query string and a fragment do not affect the match', () => {
  assert.deepEqual(matches(EXACT, `${ORIGIN}/odds-cell.html?token=abc#slip`), { match: true });
});

test('scope: a different port does not match', () => {
  assert.deepEqual(matches(EXACT, 'http://127.0.0.1:41732/odds-cell.html'), { match: false, reason: 'out-of-scope' });
  assert.deepEqual(matches(EXACT, 'http://127.0.0.1/odds-cell.html'), { match: false, reason: 'out-of-scope' });
  assert.deepEqual(matches(EXACT, 'http://127.0.0.1:4173/odds-cell.html'), { match: false, reason: 'out-of-scope' });
});

test('scope: a lookalike host does not match', () => {
  for (const href of [
    'http://127.0.0.1.evil.example:41731/odds-cell.html',
    'http://evil.example:41731/odds-cell.html',
    'http://localhost:41731/odds-cell.html',
    'http://127.0.0.10:41731/odds-cell.html',
  ]) {
    assert.deepEqual(matches(EXACT, href), { match: false, reason: 'out-of-scope' }, href);
  }
});

test('scope: user-info never matches', () => {
  // The real host is evil.example; the user-info only looks like the fixture.
  assert.deepEqual(matches(EXACT, 'http://127.0.0.1:41731@evil.example/odds-cell.html'), {
    match: false,
    reason: 'out-of-scope',
  });
  // Even on the right host, a URL carrying credentials is refused.
  assert.deepEqual(matches(EXACT, 'http://user:secret@127.0.0.1:41731/odds-cell.html'), {
    match: false,
    reason: 'out-of-scope',
  });
});

test('scope: a different scheme does not match', () => {
  assert.deepEqual(matches(EXACT, 'https://127.0.0.1:41731/odds-cell.html'), { match: false, reason: 'out-of-scope' });
  const live = { scheme: 'https', host: 'sportsbook.example', path: '/event', frame: 'top' };
  assert.deepEqual(matches(live, 'https://sportsbook.example/event'), { match: true });
  assert.deepEqual(matches(live, 'http://sportsbook.example/event'), { match: false, reason: 'out-of-scope' });
  assert.deepEqual(matches(live, 'https://sportsbook.example:8443/event'), { match: false, reason: 'out-of-scope' });
});

test('scope: a path sharing a string prefix does not match', () => {
  for (const path of ['/odds-cell.html.bak', '/odds-cell.htmlx', '/odds-cell.htm', '/odds-cell', '/x/odds-cell.html']) {
    assert.deepEqual(matches(EXACT, `${ORIGIN}${path}`), { match: false, reason: 'out-of-scope' }, path);
  }
});

test('scope: a trailing slash does not match', () => {
  assert.deepEqual(matches(EXACT, `${ORIGIN}/odds-cell.html/`), { match: false, reason: 'out-of-scope' });
});

test('scope: an encoded path is compared as parsed, never decoded', () => {
  for (const path of ['/odds%2Dcell.html', '/odds-cell%2Ehtml', '/%6Fdds-cell.html', '/odds-cell.html%3F']) {
    assert.deepEqual(matches(EXACT, `${ORIGIN}${path}`), { match: false, reason: 'out-of-scope' }, path);
  }
  // A dot segment is resolved by the parser before the comparison.
  assert.deepEqual(matches(EXACT, `${ORIGIN}/a/../odds-cell.html`), { match: true });
  // A rule may name an encoded path; the parser encodes the space the same way.
  const spaced = { ...EXACT, path: '/odds%20cell.html' };
  assert.deepEqual(matches(spaced, `${ORIGIN}/odds cell.html`), { match: true });
});

test('scope: a child frame does not match a top rule', () => {
  assert.deepEqual(matches(EXACT, `${ORIGIN}/odds-cell.html`, { isTop: false, top: ORIGIN }), {
    match: false,
    reason: 'frame',
  });
});

test('scope: a child frame in a real document reads as not top', async () => {
  const dom = await page('<iframe id="child"></iframe>');
  const child = (dom.window.document.getElementById('child') as HTMLIFrameElement).contentWindow;
  const context = readContext(child);
  assert.equal(context?.isTop, false);
  assert.equal(readContext(dom.window)?.isTop, true);
  assert.deepEqual(context?.top, { scheme: 'http', hostname: '127.0.0.1', port: 41731 });
});

test('scope: a frame rule matches only a child frame under the named top origin', () => {
  const framed = { ...EXACT, frame: { origin: LIVE_ORIGIN } };
  const href = `${ORIGIN}/odds-cell.html`;
  assert.deepEqual(matches(framed, href, { isTop: false, top: LIVE_ORIGIN }), { match: true });
  assert.deepEqual(matches(framed, href, { isTop: false, top: 'https://sportsbook.example:443' }), { match: true });
  assert.deepEqual(matches(framed, href), { match: false, reason: 'frame' });
  assert.deepEqual(matches(framed, href, { isTop: false, top: 'https://evil.example' }), {
    match: false,
    reason: 'frame',
  });
  assert.deepEqual(matches(framed, href, { isTop: false, top: 'http://sportsbook.example' }), {
    match: false,
    reason: 'frame',
  });
  assert.deepEqual(matches(framed, href, { isTop: false, top: 'https://sportsbook.example.evil.example' }), {
    match: false,
    reason: 'frame',
  });
});

test('scope: an https origin off the allowlist is rejected by the loader', () => {
  const off = compileRuleScope({ scheme: 'https', host: 'elsewhere.example', path: '/', frame: 'top' }, ALLOWED);
  assert.equal(off.ok, false);
  assert.match((off as { errors: string[] }).errors.join(' '), /not on the allowlist/);
  const offPort = compileRuleScope(
    { scheme: 'https', host: 'sportsbook.example', port: 8443, path: '/', frame: 'top' },
    ALLOWED,
  );
  assert.equal(offPort.ok, false);
  const on = compileRuleScope({ scheme: 'https', host: 'sportsbook.example', port: 443, path: '/', frame: 'top' }, ALLOWED);
  assert.equal(on.ok, true);
  const offFrame = compileRuleScope({ ...EXACT, frame: { origin: 'https://elsewhere.example' } }, ALLOWED);
  assert.equal(offFrame.ok, false);
});

test('scope: the loader rejects every malformed scope', () => {
  const bad: [string, unknown][] = [
    ['not an object', 'http://127.0.0.1:41731/'],
    ['unknown key', { ...EXACT, urlPattern: 'http://127.0.0.1/*' }],
    ['unknown scheme', { ...EXACT, scheme: 'file' }],
    ['http on a public host', { ...EXACT, host: 'sportsbook.example' }],
    ['http without a port', { scheme: 'http', host: '127.0.0.1', path: '/', frame: 'top' }],
    ['http on another IP literal', { ...EXACT, host: '127.0.0.2' }],
    ['http on an IPv6 literal', { ...EXACT, host: '[::1]' }],
    ['user-info in the host', { ...EXACT, host: 'user@127.0.0.1' }],
    ['wildcard host', { scheme: 'https', host: '*.sportsbook.example', path: '/', frame: 'top' }],
    ['bare wildcard host', { scheme: 'https', host: '*', path: '/', frame: 'top' }],
    ['empty host', { scheme: 'https', host: '', path: '/', frame: 'top' }],
    ['https IP literal', { scheme: 'https', host: '203.0.113.7', path: '/', frame: 'top' }],
    ['https hex IP literal', { scheme: 'https', host: '0x7f.1', path: '/', frame: 'top' }],
    ['non-ASCII host', { scheme: 'https', host: 'bücher.example', path: '/', frame: 'top' }],
    ['uppercase host', { scheme: 'https', host: 'Sportsbook.example', path: '/', frame: 'top' }],
    ['host with a port inside', { scheme: 'https', host: 'sportsbook.example:443', path: '/', frame: 'top' }],
    ['host with a path inside', { scheme: 'https', host: 'sportsbook.example/x', path: '/', frame: 'top' }],
    ['port zero', { ...EXACT, port: 0 }],
    ['port too large', { ...EXACT, port: 65536 }],
    ['port as a string', { ...EXACT, port: '41731' }],
    ['fractional port', { ...EXACT, port: 41731.5 }],
    ['both path and pathname', { ...EXACT, pathname: '/*' }],
    ['neither path nor pathname', { scheme: 'http', host: '127.0.0.1', port: 41731, frame: 'top' }],
    ['relative path', { ...EXACT, path: 'odds-cell.html' }],
    ['path with a query', { ...EXACT, path: '/odds-cell.html?x=1' }],
    ['path with a fragment', { ...EXACT, path: '/odds-cell.html#x' }],
    ['path with a dot segment', { ...EXACT, path: '/a/../odds-cell.html' }],
    ['path with a raw space', { ...EXACT, path: '/odds cell.html' }],
    ['missing frame', { scheme: 'http', host: '127.0.0.1', port: 41731, path: '/' }],
    ['unknown frame policy', { ...EXACT, frame: 'any' }],
    ['frame with an extra key', { ...EXACT, frame: { origin: LIVE_ORIGIN, path: '/' } }],
    ['frame origin with a path', { ...EXACT, frame: { origin: `${LIVE_ORIGIN}/` } }],
    ['frame origin wildcard', { ...EXACT, frame: { origin: 'https://*.example' } }],
  ];
  for (const [label, input] of bad) {
    assert.equal(compileRuleScope(input, ALLOWED).ok, false, label);
  }
});

test('scope: punycode hosts are accepted when allowlisted', () => {
  const allowlist = ['https://xn--bcher-kva.example'];
  const compiled = compileRuleScope({ scheme: 'https', host: 'xn--bcher-kva.example', path: '/', frame: 'top' }, allowlist);
  assert.equal(compiled.ok, true);
});

test('scope: parseOrigin accepts exact origins only', () => {
  assert.deepEqual(parseOrigin(ORIGIN), {
    ok: true,
    origin: { scheme: 'http', hostname: '127.0.0.1', port: 41731, origin: ORIGIN },
  });
  const explicit = parseOrigin('https://sportsbook.example:443');
  assert.equal(explicit.ok && explicit.origin.origin, 'https://sportsbook.example');
  for (const input of [
    'https://sportsbook.example/',
    'https://sportsbook.example/path',
    'https://sportsbook.example?x',
    'https://sportsbook.example#x',
    'https://user@sportsbook.example',
    'https://*.sportsbook.example',
    'https://',
    'http://127.0.0.1',
    'http://sportsbook.example:80',
    'http://[::1]:8080',
    'ftp://sportsbook.example',
    'sportsbook.example',
    'https://sportsbook.example:0',
    'https://sportsbook.example:99999',
    'https://sportsbook.example:08',
    ' https://sportsbook.example',
    42,
    null,
  ]) {
    assert.equal(parseOrigin(input).ok, false, String(input));
  }
});

const PATTERNS = [
  '/',
  '/*',
  '/odds-cell.html',
  '/event',
  '/event/',
  '/event/*',
  '/event/:id',
  '/event/:id/',
  '/event/:id/markets',
  '/event/:id/*',
  '/:sport/:league',
  '/a%20b/:id',
  "/it's;here=1,2@x/$&!",
  '/~user/file_name.v2.html',
];

const PATHS = [
  '/',
  '/odds-cell.html',
  '/odds-cell.html.bak',
  '/odds-cell.htmlx',
  '/odds-cell.html/',
  '/event',
  '/event/',
  '/event/42',
  '/event/42/',
  '/event/42/markets',
  '/event/42/markets/',
  '/event/42/markets/extra',
  '/event//markets',
  '/events',
  '/events/42',
  '/Event/42',
  '/nfl/afc',
  '/nfl/afc/east',
  '/nfl',
  '/a%20b/7',
  '/a b/7',
  "/it's;here=1,2@x/$&!",
  '/~user/file_name.v2.html',
  '/event/a%2Fb',
  '/event/%E2%9C%93',
];

test('scope: the pathname matcher agrees with URLPattern on the supported subset', () => {
  let compared = 0;
  for (const source of PATTERNS) {
    const compiled = compilePathPattern(source);
    assert.ok(compiled.ok, `${source} should compile`);
    const reference = new URLPattern({ pathname: source });
    for (const path of PATHS) {
      const pathname = new URL(`${ORIGIN}${path}`).pathname;
      assert.equal(
        matchPathPattern(compiled.pattern, pathname),
        reference.test({ pathname }),
        `pattern ${source} against ${pathname}`,
      );
      compared += 1;
    }
  }
  assert.equal(compared, PATTERNS.length * PATHS.length);
});

test('scope: the pathname matcher agrees with URLPattern on whole URLs', () => {
  for (const source of PATTERNS) {
    const compiled = compilePathPattern(source);
    assert.ok(compiled.ok);
    const reference = new URLPattern({ protocol: 'http', hostname: '127.0.0.1', port: '41731', pathname: source });
    for (const path of PATHS) {
      const url = new URL(`${ORIGIN}${path}?q=1#f`);
      assert.equal(matchPathPattern(compiled.pattern, url.pathname), reference.test(url.href), `${source} vs ${path}`);
    }
  }
});

test('scope: every other pattern construct is rejected', () => {
  for (const source of [
    '',
    'event/*',
    '*',
    '/event/:id?',
    '/event/:id+',
    '/event/:id*',
    '/event/:id(\\d+)',
    '/event/(\\d+)',
    '/event/{a,b}',
    '/event{/:id}?',
    '/event*',
    '/*/markets',
    '/event/**',
    '/event/*/',
    '/event/:id.html',
    '/event/x:id',
    '/event/:',
    '/event/:1x',
    '/:id/:id',
    '/event?x=1',
    '/event#x',
    '/event\\x',
    '/event//markets',
    '/event/../x',
    '/event/./x',
    '/event/%2e%2e/x',
    '/event/%zz',
    '/event/a b',
    '/event/café',
    '/event/a+b',
    `/${'a'.repeat(600)}`,
    42,
    null,
  ]) {
    assert.equal(compilePathPattern(source).ok, false, String(source));
  }
});

test('scope: a pathname rule scope uses the pattern, not a prefix', () => {
  const pattern = { scheme: 'http', host: '127.0.0.1', port: 41731, pathname: '/event/:id', frame: 'top' };
  assert.deepEqual(matches(pattern, `${ORIGIN}/event/42`), { match: true });
  assert.deepEqual(matches(pattern, `${ORIGIN}/event/42/markets`), { match: false, reason: 'out-of-scope' });
  assert.deepEqual(matches(pattern, `${ORIGIN}/event/`), { match: false, reason: 'out-of-scope' });
  const subtree = { ...pattern, pathname: '/event/*' };
  assert.deepEqual(matches(subtree, `${ORIGIN}/event/42/markets`), { match: true });
  assert.deepEqual(matches(subtree, `${ORIGIN}/events/42`), { match: false, reason: 'out-of-scope' });
  assert.deepEqual(matches(subtree, `${ORIGIN}/event`), { match: false, reason: 'out-of-scope' });
});

test('scope: a user-script scope needs an allowlisted exact origin and a valid pattern', () => {
  const good = compileScriptScope({ origin: ORIGIN, pathname: '/promo-overlay.html', frame: 'top' }, ALLOWED);
  assert.ok(good.ok);
  assert.equal(good.scope.origin, ORIGIN);
  assert.equal(good.scope.frame, 'top');
  // The frame defaults to top.
  const defaulted = compileScriptScope({ origin: ORIGIN, pathname: '/*' }, ALLOWED);
  assert.ok(defaulted.ok && defaulted.scope.frame === 'top');
  for (const input of [
    { origin: 'https://elsewhere.example', pathname: '/*', frame: 'top' },
    { origin: 'https://*.sportsbook.example', pathname: '/*', frame: 'top' },
    { origin: `${ORIGIN}/`, pathname: '/*', frame: 'top' },
    { origin: ORIGIN, pathname: '/event/:id?', frame: 'top' },
    { origin: ORIGIN, pathname: '/*', frame: 'all' },
    { origin: ORIGIN, pathname: '/*', frame: 'top', host: '127.0.0.1' },
    { origin: ORIGIN, frame: 'top' },
  ]) {
    assert.equal(compileScriptScope(input, ALLOWED).ok, false, JSON.stringify(input));
  }
});
