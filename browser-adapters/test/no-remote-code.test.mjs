// No remote code, checked on the built extensions themselves:
// browser-adapters/dist/chrome and browser-adapters/dist/safari.
//
// Every script the extension can run is a file in its own directory, nothing
// in those files turns a string into code, and no emitted file names a
// network location that is not on the allowlist. The scans themselves are in
// helpers/scan.mjs and are tested first, below.

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { before, describe, test } from 'node:test';

import { JSDOM } from 'jsdom';

import { parseExactOrigin } from '../build.mjs';
import { loadDist } from './helpers/dist.mjs';
import { TARGET_NAMES, scratch } from './helpers/inputs.mjs';
import {
  BANNED_IN_SCRIPT,
  bannedIn,
  hasLiteralHost,
  isJsonAssignment,
  isNamespaceLiteral,
  namedLocations,
  refusal,
} from './helpers/scan.mjs';

const scratchDir = await scratch('no-remote-code');

// The two scripts the build generates as data, and the global each assigns.
const GENERATED_DATA = {
  'bootstrap.generated.js': '__A11Y_FIXER_BOOTSTRAP__',
  'diagnostics-data.generated.js': '__A11Y_FIXER_DIAGNOSTICS__',
};

describe('the scanner itself flags what it must', () => {
  const origins = [parseExactOrigin('http://127.0.0.1:41731'), parseExactOrigin('https://sportsbook.example')];
  // One entry per location the text names: true when it is refused.
  const verdict = (text) => namedLocations(text).map((location) => refusal(location, origins, text) !== null);
  const reasons = (text) => namedLocations(text).map((location) => refusal(location, origins, text));

  test('the namespace exemption covers the exact identifier and nothing near it', () => {
    assert.deepEqual(verdict('var HTML_NAMESPACE = "http://www.w3.org/1999/xhtml";'), [false]);
    assert.deepEqual(verdict("ns === 'http://www.w3.org/2000/svg'"), [false]);
    assert.deepEqual(verdict('"http://www.w3.org/1999/xhtml/extra.js"'), [true]);
    assert.deepEqual(verdict('"http://www.w3.org/2000/svg?x=1"'), [true]);
    assert.deepEqual(verdict('"https://www.w3.org/1999/xhtml"'), [true]);
    assert.deepEqual(verdict('fetch("http://www.w3.org/")'), [true]);
    assert.deepEqual(verdict('// see http://www.w3.org/1999/xhtml'), [true]);
    assert.deepEqual(verdict('"HTTP://www.w3.org/1999/xhtml"'), [true]);
  });

  test('a location is allowed only on an allowlisted host, and on the exact origin where a port is written', () => {
    assert.deepEqual(verdict('fetch("https://cdn.example/lib.js")'), [true]);
    assert.deepEqual(verdict('"http://127.0.0.1:41731/__journal/fixer"'), [false]);
    assert.deepEqual(verdict('"http://127.0.0.1:41731"'), [false]);
    assert.deepEqual(verdict('"http://127.0.0.1/*"'), [false]);
    assert.deepEqual(verdict('"http://127.0.0.1:9999/x"'), [true]);
    assert.deepEqual(verdict('"http://127.0.0.1:80/x"'), [true], 'a default port written out is still a port');
    assert.deepEqual(verdict('"http://127.0.0.1.evil.example:41731/x"'), [true]);
    assert.deepEqual(verdict('"http://127.0.0.1.evil.example/x"'), [true]);
    assert.deepEqual(verdict('`http://127.0.0.1:${port}/x`'), [false]);
    assert.deepEqual(verdict('`http://127.0.0.1${path}`'), [false]);
    assert.deepEqual(verdict('"https://sportsbook.example/event/1"'), [false]);
    assert.deepEqual(verdict('"https://sportsbook.example:443/event/1"'), [false]);
    assert.deepEqual(verdict('"https://sportsbook.example:8443/event/1"'), [true]);
    assert.deepEqual(verdict('"http://sportsbook.example/event/1"'), [true]);
    assert.deepEqual(verdict('"https://www.sportsbook.example/"'), [true]);
    assert.deepEqual(verdict('see https://cdn.example/lib.js for more'), [true], 'outside a quoted literal too');
    assert.deepEqual(verdict('<a href=https://cdn.example/x>'), [true]);
    // No literal host: code completes the location at run time.
    assert.deepEqual(verdict('"https://" + host'), [false]);
    assert.deepEqual(verdict('`https://${host}/x`'), [false]);
    assert.deepEqual(verdict('`https://cdn.${domain}/x`'), [true]);
    assert.deepEqual(namedLocations('"https://" + host').map(hasLiteralHost), [false]);
    assert.deepEqual(namedLocations('"http://127.0.0.1:41731"').map(hasLiteralHost), [true]);
    // Two locations in one text are judged one by one.
    assert.deepEqual(verdict('["http://127.0.0.1:41731", "https://cdn.example"]'), [false, true]);
  });

  // The forms the review planted in webext/diagnostics.js. Each one passed
  // the scan this file used to carry.
  test('an allowlisted origin used as user-info is refused: the real host follows the "@"', () => {
    assert.deepEqual(verdict('const planted = "http://127.0.0.1:41731@evil.example/x.js";'), [true]);
    assert.match(reasons('"http://127.0.0.1:41731@evil.example/x.js"')[0], /user-info/);
    assert.deepEqual(verdict('"http://127.0.0.1@evil.example/"'), [true]);
    assert.deepEqual(verdict('"https://sportsbook.example:pw@evil.example/"'), [true]);
    // User-info is refused on an allowlisted host as well.
    assert.deepEqual(verdict('"http://owner:secret@127.0.0.1:41731/"'), [true]);
    assert.deepEqual(verdict('"http://@127.0.0.1:41731/"'), [true]);
  });

  test('the literal is read through to its closing quote, so nothing after the host is skipped', () => {
    const [location] = namedLocations('load("http://127.0.0.1:41731@evil.example/x.js?a=1#b", 2)');
    assert.equal(location.text, 'http://127.0.0.1:41731@evil.example/x.js?a=1#b');
    assert.equal(location.quote, '"');
    assert.deepEqual(verdict("'https://sportsbook.example/a b'"), [false], 'a space inside the quotes is part of the literal');
    assert.deepEqual(verdict("'https://sportsbook.example .evil.example/'"), [true]);
    assert.match(reasons("'https://sportsbook.example .evil.example/'")[0], /does not parse/);
    // An escape can stand for "@" or "/", so a literal that holds one is refused.
    assert.deepEqual(verdict('"http://127.0.0.1:41731\\@evil.example/"'), [true]);
    assert.deepEqual(verdict('"http://127.0.0.1:41731\\x40evil.example/"'), [true]);
    assert.deepEqual(verdict('"https://sportsbook.example\\u002eevil.example/"'), [true]);
  });

  test('the scheme is matched in either case and with escaped slashes', () => {
    assert.deepEqual(verdict('const planted = "HTTPS://evil.example/x.js";'), [true]);
    assert.deepEqual(verdict('"Http://Evil.Example/x.js"'), [true]);
    assert.deepEqual(verdict('const planted = "https:\\/\\/evil.example\\/x.js";'), [true]);
    assert.deepEqual(verdict('"https:\\/\\/evil.example"'), [true]);
    assert.deepEqual(verdict('"https:/\\/evil.example/"'), [true]);
    // The same spellings of an allowlisted location stay allowed.
    assert.deepEqual(verdict('"HTTP://127.0.0.1:41731/x"'), [false]);
    assert.deepEqual(verdict('"http:\\/\\/127.0.0.1:41731\\/x"'), [false]);
    assert.deepEqual(verdict('"HTTPS://SPORTSBOOK.EXAMPLE/x"'), [false]);
  });

  test('a protocol-relative literal is refused, whatever its host', () => {
    assert.deepEqual(verdict('const planted = "//evil.example/x.js";'), [true]);
    assert.deepEqual(verdict("'//evil.example'"), [true]);
    assert.deepEqual(verdict('`//evil.example/p?${query}`'), [true]);
    assert.deepEqual(verdict('"\\/\\/evil.example\\/x.js"'), [true]);
    assert.deepEqual(verdict('"//127.0.0.1:41731/x.js"'), [true]);
    assert.match(reasons('"//evil.example/x.js"')[0], /protocol-relative/);
    // Not locations: a comment, an empty pair of slashes, a path.
    assert.deepEqual(verdict('const a = 1; // evil.example is not named here'), []);
    assert.deepEqual(verdict('if (text.startsWith("//")) return null;'), []);
    assert.deepEqual(verdict('"/api/slip/add"'), []);
  });

  test('a scheme other than http or https is refused, whatever its host', () => {
    assert.deepEqual(verdict('const planted = "wss://evil.example/socket";'), [true]);
    assert.deepEqual(verdict('"ws://127.0.0.1:41731/socket"'), [true]);
    assert.deepEqual(verdict('"WSS://sportsbook.example/"'), [true]);
    assert.deepEqual(verdict('"ftp://evil.example/x"'), [true]);
    assert.deepEqual(verdict('"file:///etc/hosts"'), [true]);
    assert.match(reasons('"wss://evil.example/socket"')[0], /the scheme wss: is not http or https/);
  });

  test('eval, Function, and a called constructor are refused however they are reached', () => {
    for (const [name, pattern] of BANNED_IN_SCRIPT) assert.ok(pattern instanceof RegExp, name);
    const refused = [
      ['x = eval("1")', 'eval('],
      ['a=b-eval(c)', 'eval('],
      ['globalThis.eval("1")', 'eval('],
      // The review's plants: none of these is a plain call or a `new`.
      ['(0, eval)("1");', 'a reference to eval'],
      ['const run = eval; run("1");', 'a reference to eval'],
      ['globalThis["eval"]("1")', 'a reference to eval'],
      ['new Function("return 1")', 'new Function'],
      ['const f = Function("return 1")', 'Function('],
      ['globalThis.Function("return 1")();', 'a reference to Function'],
      ['window["Function"]("return 1")', 'a reference to Function'],
      ['const F = Function; F("return 1")', 'a reference to Function'],
      ['(() => {}).constructor("return 1")();', 'a called constructor property'],
      ['f.constructor.constructor("return 1")', 'a called constructor property'],
      ['f["constructor"]("return 1")', 'a constructor reached by name'],
      ['importScripts("https://cdn.example/x.js")', 'importScripts('],
      ['await import("./x.js")', 'dynamic import('],
      ['setTimeout("run()", 0)', 'a string passed to setTimeout'],
    ];
    for (const [text, name] of refused) {
      assert.ok(bannedIn(text).includes(name), `${JSON.stringify(text)} must be refused as ${name}; got ${JSON.stringify(bannedIn(text))}`);
    }
    for (const text of [
      'typeof x === "function" && isFunction(x)',
      'class Gate { constructor(scope) { this.scope = scope; } }',
      'if (value.constructor === Object) return value;',
      'const result = evaluate(rule); retrieval(); medieval();',
      'function onMessage(message, sender, sendResponse) { return true; }',
      'important("x"); reimport (y);',
      // Rule and script IDs written into a script as data.
      'var vocabulary = { ids: ["fixture-eval-cell", "site-Function-room", "eval-one", "two-eval"] };',
    ]) {
      assert.deepEqual(bannedIn(text), [], `${JSON.stringify(text)} is ordinary code`);
    }
  });

  test('a bare word is not a reference in a file that is proven to be one JSON value, and only there', () => {
    const data = 'globalThis.__A11Y_FIXER_BOOTSTRAP__ = {\n  "label": "Function room, eval period"\n};\n';
    assert.equal(isJsonAssignment(data, '__A11Y_FIXER_BOOTSTRAP__'), true);
    assert.deepEqual(bannedIn(data, { data: true }), []);
    // The same words in a script that is not proven to be data are refused.
    assert.deepEqual(bannedIn(data), ['a reference to eval', 'a reference to Function']);
    // A call is refused in data too: no pattern but the two word patterns is relaxed.
    const calling = 'globalThis.__A11Y_FIXER_BOOTSTRAP__ = {\n  "label": "eval(1) new Function(2) import(3)"\n};\n';
    assert.equal(isJsonAssignment(calling, '__A11Y_FIXER_BOOTSTRAP__'), true);
    assert.deepEqual(bannedIn(calling, { data: true }), ['eval(', 'new Function', 'Function(', 'dynamic import(']);

    // Anything that is not exactly one JSON assignment is not data.
    for (const notData of [
      'globalThis.__A11Y_FIXER_BOOTSTRAP__ = { "a": 1 };\n(0, eval)("1");\n',
      'globalThis.__A11Y_FIXER_BOOTSTRAP__ = { a: eval };\n',
      'globalThis.__A11Y_FIXER_BOOTSTRAP__ = { "a": (0, eval)("1") };\n',
      'globalThis.__A11Y_FIXER_BOOTSTRAP__ = { "a": 1 }; globalThis.x = eval;\n',
      'globalThis.__SOMETHING_ELSE__ = { "a": 1 };\n',
      '(0, eval)("1");\nglobalThis.__A11Y_FIXER_BOOTSTRAP__ = { "a": 1 };\n',
      'globalThis.__A11Y_FIXER_BOOTSTRAP__ = { "a": 1 };',
    ]) {
      assert.equal(isJsonAssignment(notData, '__A11Y_FIXER_BOOTSTRAP__'), false, JSON.stringify(notData));
    }
  });
});

for (const target of TARGET_NAMES) {
  describe(`dist/${target}`, () => {
    let ext;
    let origins;
    const texts = new Map();

    before(async () => {
      ext = await loadDist(target, scratchDir);
      origins = ext.bootstrap.allowlist.origins.map(parseExactOrigin);
      for (const file of ext.files) texts.set(file, await readFile(path.join(ext.dir, file), 'utf8'));
    });

    test('the directory holds only scripts, pages, styles, and the two JSON files', () => {
      for (const file of ext.files) {
        assert.match(file, /^[A-Za-z0-9._/-]+\.(js|html|css|json)$/, `unexpected file ${file}`);
      }
      assert.deepEqual(ext.files.filter((file) => file.endsWith('.json')), ['build-info.json', 'manifest.json']);
      assert.ok(ext.files.includes('fixer.iife.js'));
      assert.ok(ext.files.includes('service-worker.js'));
    });

    test('no script turns a string into code or loads code from elsewhere', () => {
      const scripts = ext.files.filter((file) => file.endsWith('.js'));
      assert.ok(scripts.length >= 5);
      let scannedAsCode = 0;
      for (const file of scripts) {
        // A generated file counts as data only while it is proven, here and
        // now, to be one JSON assignment. Every other script is code.
        const data = Object.hasOwn(GENERATED_DATA, file) && isJsonAssignment(texts.get(file), GENERATED_DATA[file]);
        if (!data) scannedAsCode += 1;
        for (const [name, pattern, where] of BANNED_IN_SCRIPT) {
          if (data && where === 'code') continue;
          const hit = pattern.exec(texts.get(file));
          assert.equal(hit, null, `${file} contains ${name}: ${hit?.[0]}`);
        }
      }
      // The core, the worker, and the popup script are always scanned in full.
      assert.ok(scannedAsCode >= 3);
      for (const file of ['fixer.iife.js', 'service-worker.js', 'diagnostics.js']) {
        assert.equal(Object.hasOwn(GENERATED_DATA, file), false);
        assert.deepEqual(bannedIn(texts.get(file)), [], `${file} holds a banned construct`);
      }
    });

    test('no emitted file names a network location that is off the allowlist', () => {
      let literalHosts = 0;
      for (const [file, text] of texts) {
        for (const location of namedLocations(text)) {
          if (hasLiteralHost(location)) literalHosts += 1;
          const context = text
            .slice(Math.max(0, location.index - 30), location.index + location.text.length + 30)
            .replaceAll('\n', ' ');
          const reason = refusal(location, origins, text);
          assert.equal(reason, null, `${file} names ${location.text}: ${reason}. In context: ${context}`);
        }
      }
      // The allowlist origin itself is in the bootstrap, so the scan saw URLs.
      assert.ok(literalHosts > 0);
    });

    test('the namespace exemption is used by the core bundle only', () => {
      for (const [file, text] of texts) {
        const exempt = namedLocations(text).filter((location) => isNamespaceLiteral(location, text));
        if (file !== 'fixer.iife.js' && !file.startsWith('userscripts/')) {
          assert.deepEqual(exempt.map((location) => location.text), [], `${file} relies on the namespace exemption`);
        }
      }
    });

    test('every page loads packaged scripts and styles only, with nothing inline', () => {
      const pages = ext.files.filter((file) => file.endsWith('.html'));
      assert.deepEqual(pages, ['diagnostics.html']);
      for (const page of pages) {
        const { document } = new JSDOM(texts.get(page)).window;
        const scripts = [...document.querySelectorAll('script')];
        assert.ok(scripts.length > 0);
        for (const script of scripts) {
          const src = script.getAttribute('src');
          assert.ok(src, `${page} has an inline script`);
          assert.equal(script.textContent, '', `${page} has script text beside src="${src}"`);
          assert.match(src, /^[A-Za-z0-9._-]+\.js$/, `${page} script src "${src}" is not a packaged file name`);
          assert.ok(existsSync(path.join(ext.dir, src)), `${page} loads ${src}, which is not in the extension`);
          assert.ok(ext.info.files.some((entry) => entry.path === src), `${src} is not in build-info.json`);
          for (const attribute of ['type', 'integrity', 'crossorigin', 'nonce']) {
            assert.equal(script.hasAttribute(attribute), false, `${page} script ${src} sets ${attribute}`);
          }
        }
        for (const link of document.querySelectorAll('link')) {
          assert.equal(link.getAttribute('rel'), 'stylesheet');
          const href = link.getAttribute('href');
          assert.match(href, /^[A-Za-z0-9._-]+\.css$/);
          assert.ok(existsSync(path.join(ext.dir, href)));
        }
        for (const element of document.querySelectorAll('*')) {
          for (const attribute of element.attributes) {
            assert.equal(/^on/i.test(attribute.name), false, `${page} has an inline handler ${attribute.name}`);
            assert.equal(/javascript:/i.test(attribute.value), false, `${page} has a javascript: URL`);
            assert.notEqual(attribute.name, 'style', `${page} has an inline style`);
            assert.notEqual(attribute.name, 'srcdoc');
          }
        }
        for (const banned of ['iframe', 'frame', 'object', 'embed', 'base', 'style', 'form', 'a[href]', 'img', 'meta[http-equiv]']) {
          assert.equal(document.querySelector(banned), null, `${page} has a <${banned}> element`);
        }
      }
    });

    test('the stylesheet pulls in nothing', () => {
      const css = texts.get('diagnostics.css');
      assert.equal(/@import|url\s*\(|expression\s*\(/i.test(css), false);
    });

    test('the manifest keeps extension pages to packaged code and grants no page-world or scripting access', () => {
      const manifest = ext.manifest;
      assert.deepEqual(Object.keys(manifest.content_security_policy), ['extension_pages']);
      const policy = manifest.content_security_policy.extension_pages;
      assert.match(policy, /(^|;\s*)default-src 'none'(;|$)/);
      assert.match(policy, /(^|;\s*)script-src 'self'(;|$)/);
      for (const banned of ['unsafe-eval', 'unsafe-inline', 'wasm-unsafe-eval', 'http:', 'https:', 'blob:', 'data:', '*']) {
        assert.equal(policy.includes(banned), false, `the extension page policy allows ${banned}`);
      }
      assert.deepEqual(manifest.permissions, ['storage']);
      const text = texts.get('manifest.json');
      for (const banned of ['"MAIN"', '"world"', 'scripting', 'userScripts', 'debugger', 'webRequest', 'declarativeNetRequest', 'nativeMessaging', 'externally_connectable', 'web_accessible_resources', 'sandbox', 'update_url']) {
        assert.equal(text.includes(banned), false, `the manifest holds ${banned}`);
      }
      assert.equal(manifest.background.service_worker, 'service-worker.js');
      assert.equal(Object.hasOwn(manifest.background, 'type'), false, 'the worker is a classic script with no imports');
    });

    test('the service worker and the popup make no network request and act on no page', () => {
      for (const file of ['service-worker.js', 'diagnostics.js', 'diagnostics-data.generated.js']) {
        for (const pattern of [
          /\bfetch\s*\(/, /XMLHttpRequest/, /WebSocket/, /EventSource/, /sendBeacon/, /\.tabs\b/, /\.windows\b/,
          /\.webNavigation\b/, /\.cookies\b/, /innerHTML|outerHTML|insertAdjacentHTML/, /\blocation\s*(\.href)?\s*=/,
          /\bwindow\.open\b/,
        ]) {
          assert.equal(pattern.test(texts.get(file)), false, `${file} matches ${pattern}`);
        }
      }
    });

    test('the two generated scripts are data: one assignment of a JSON object each', () => {
      for (const [file, name] of Object.entries(GENERATED_DATA)) {
        const statement = new RegExp(`^globalThis\\.${name} = (\\{[\\s\\S]*\\});\\n$`).exec(texts.get(file));
        assert.notEqual(statement, null, `${file} is not one assignment statement`);
        assert.doesNotThrow(() => JSON.parse(statement[1]), `${file} assigns something that is not JSON`);
        assert.equal(isJsonAssignment(texts.get(file), name), true);
      }
      // These two, and no other script, are generated data.
      assert.deepEqual(
        ext.files.filter((file) => file.endsWith('.generated.js')).sort(),
        Object.keys(GENERATED_DATA).sort(),
      );
    });
  });
}
