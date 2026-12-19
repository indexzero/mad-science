import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { checkFile, checkTree } from '../scripts/check-portability.mjs';

const coreRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const script = join(coreRoot, 'scripts', 'check-portability.mjs');

function runCheck(root: string) {
  return spawnSync(process.execPath, [script, '--root', root], { encoding: 'utf8' });
}

// A private copy of the real source tree that a test may plant things in.
function copyOfTree(): string {
  const root = mkdtempSync(join(tmpdir(), 'a11y-portability-'));
  cpSync(join(coreRoot, 'src'), join(root, 'src'), { recursive: true });
  return root;
}

function plant(root: string, file: string, line: string): void {
  const path = join(root, file);
  writeFileSync(path, `${readFileSync(path, 'utf8')}\n${line}\n`);
}

test('portability: the real tree passes', () => {
  const result = checkTree(coreRoot);
  assert.deepEqual(result.violations, []);
  assert.ok(result.files >= 11, `scanned ${result.files} files`);
  const cli = runCheck(coreRoot);
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stdout, /check-portability: ok/);
});

test('portability: pnpm run check runs the checker', () => {
  const manifest = JSON.parse(readFileSync(join(coreRoot, 'package.json'), 'utf8'));
  assert.equal(manifest.scripts.check, 'node scripts/check-portability.mjs');
});

test('portability: a planted host identifier fails the check', () => {
  const planted: [string, string][] = [
    ['src/core.ts', "chrome.runtime.sendMessage({ type: 'fixer-event' });"],
    ['src/scope.ts', 'const handler = webkit.messageHandlers.fixer;'],
    ['src/net.ts', 'browser.runtime.sendMessage({});'],
    ['src/userscripts.ts', 'const api = globalThis.browser ?? globalThis.chrome;'],
    ['src/schema.ts', '// falls back to chrome when needed'],
    ['src/semantics.ts', "const name = 'webkit';"],
    ['src/entry.ts', 'if (typeof chrome !== "undefined") start();'],
  ];
  for (const [file, line] of planted) {
    const root = copyOfTree();
    try {
      assert.equal(runCheck(root).status, 0, 'the copy passes before planting');
      plant(root, file, line);
      const result = runCheck(root);
      assert.equal(result.status, 1, `${file}: ${line}`);
      assert.match(result.stderr, new RegExp(`${file.replaceAll('.', '\\.')}:\\d+: host identifier outside src/adapters`));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('portability: host identifiers are allowed inside src/adapters only', () => {
  const root = copyOfTree();
  try {
    plant(root, 'src/adapters/webextension.ts', 'export const namespaces = [typeof chrome, typeof browser];');
    plant(root, 'src/adapters/wkwebview.ts', 'export const present = typeof webkit;');
    assert.equal(runCheck(root).status, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('portability: the event-schema key is the only use of "browser" outside adapters', () => {
  const allowed = [
    '  browser?: BrowserMetadata;',
    '  return { adapter, browser: metadata, build };',
    '    const metadata = cleanMetadata(input.browser, known);',
    '    if (metadata !== undefined) out.browser = metadata;',
    "const KEYS = ['adapter', 'browser', 'build'];",
  ];
  for (const line of allowed) assert.deepEqual(checkFile('src/events.ts', line), [], line);

  const refused = [
    'browser.runtime.sendMessage(event);',
    'const api = browser;',
    'const api = globalThis.browser;',
    'const api = window.browser.runtime;',
    'const api = self.browser;',
    "const api = globalThis['browser'];",
    'const picked = flag ? browser : null;',
    'if (typeof browser !== "undefined") go();',
    '// ask the browser for it',
  ];
  for (const line of refused) {
    assert.equal(checkFile('src/events.ts', line).length, 1, `events.ts: ${line}`);
  }
  // No other file gets the exemption, even for the key form.
  for (const line of allowed) assert.equal(checkFile('src/core.ts', line).length, 1, `core.ts: ${line}`);
});

test('portability: an adapter import outside src/adapters fails, except in the entry', () => {
  const line = "import { createWkwebviewHost } from './adapters/wkwebview.ts';";
  assert.equal(checkFile('src/core.ts', line).length, 1);
  assert.equal(checkFile('src/userscripts.ts', "import { x } from './adapters/userscript.ts';").length, 1);
  assert.deepEqual(checkFile('src/entry.ts', line), []);
  assert.deepEqual(checkFile('src/adapters/userscript.ts', "import { wkwebviewReporter } from './wkwebview.ts';"), []);
  const root = copyOfTree();
  try {
    plant(root, 'src/core.ts', line);
    const result = runCheck(root);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /src\/core\.ts:\d+: adapter import outside src\/adapters/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const FORBIDDEN: [string, string][] = [
  ['eval', "eval('1 + 1');"],
  ['Function constructor', "const f = new Function('return 1');"],
  ['Function constructor', "const f = Function('return 1');"],
  ['HTML sink', "element.innerHTML = '<b>x</b>';"],
  ['HTML sink', 'const markup = element.outerHTML;'],
  ['HTML sink', "element.insertAdjacentHTML('beforeend', markup);"],
  ['document.write', "document.write('<p>x</p>');"],
  ['node creation or removal', "const node = doc.createElement('span');"],
  ['node creation or removal', "const text = doc.createTextNode('x');"],
  ['node creation or removal', 'parent.appendChild(node);'],
  ['node creation or removal', 'parent.removeChild(node);'],
  ['node creation or removal', 'parent.insertBefore(node, parent.firstChild);'],
  ['node creation or removal', 'const copy = node.cloneNode(true);'],
  ['node creation or removal', 'node.replaceWith(other);'],
  ['node insertion or removal', 'parent.append(node);'],
  ['node insertion or removal', 'node.remove();'],
  ['text content write', "element.textContent = 'x';"],
  ['style change', "element.style.display = 'none';"],
  ['style change', "element.style.setProperty('display', 'none');"],
  ['class change', "element.classList.add('fixed');"],
  ['class change', "element.className = 'fixed';"],
  ['class, style, or id attribute write', "element.setAttribute('class', 'fixed');"],
  ['class, style, or id attribute write', 'element.setAttribute("style", "display:none");'],
  ['class, style, or id attribute write', "element.removeAttribute('class');"],
  ['XMLHttpRequest', 'const request = new XMLHttpRequest();'],
  ['XMLHttpRequest', 'XMLHttpRequest.prototype.open = wrapped;'],
  ['fetch', "fetch('/api/slip/add');"],
  ['fetch', "win.fetch('/api/slip/add');"],
  ['fetch', 'globalThis.fetch = wrapped;'],
  ['network client', "const socket = new WebSocket('wss://example.test');"],
  ['sendBeacon', "navigator.sendBeacon('/x', body);"],
  ['postMessage', "win.postMessage({ marker: true }, '*');"],
  ['prototype patching', 'Element.prototype.setAttribute = wrapped;'],
  ['prototype patching', "Object.defineProperty(win, 'marker', { value: 1 });"],
  ['prototype patching', 'Object.setPrototypeOf(target, null);'],
  ['page-world injection', "scripting.executeScript({ target, func, world: 'MAIN' });"],
  ['page-world injection', 'const page = win.wrappedJSObject;'],
  ['page-visible marker', "element.setAttribute('data-a11y-fixed', '1');"],
  ['page-visible marker', "element.dataset.fixed = '1';"],
  ['global assignment', 'globalThis.__A11Y_FIXED__ = true;'],
  ['global assignment', "window['a11yFixed'] = true;"],
  ['global assignment', 'self.fixerState = state;'],
  ['storage', "localStorage.setItem('fixer', '1');"],
  ['storage', 'const jar = doc.cookie;'],
  ['form value', 'const typed = input.value;'],
  ['dynamic import', "const module = await import('./late.ts');"],
  ['dynamic import', "const fs = require('node:fs');"],
  ['non-local import', "import { build } from 'esbuild';"],
  ['non-local import', "import helper from 'https://cdn.example/helper.js';"],
  ['non-local import', "import 'side-effect-package';"],
];

test('portability: every forbidden pattern is caught, in the core and in an adapter', () => {
  for (const [name, line] of FORBIDDEN) {
    for (const file of ['src/core.ts', 'src/adapters/userscript.ts']) {
      const violations = checkFile(file, line);
      assert.ok(
        violations.some((violation) => violation.includes(`: ${name}: `)),
        `${file}: expected "${name}" for: ${line}\n  got: ${violations.join('\n       ') || 'nothing'}`,
      );
    }
  }
});

test('portability: the two host calls are allowed only in the adapter that owns them', () => {
  assert.deepEqual(checkFile('src/adapters/webextension.ts', 'scope.navigator.sendBeacon(endpoint, body);'), []);
  assert.equal(checkFile('src/adapters/wkwebview.ts', 'scope.navigator.sendBeacon(endpoint, body);').length, 1);
  assert.deepEqual(checkFile('src/adapters/wkwebview.ts', 'const reply = handler.postMessage(clean);'), []);
  assert.equal(checkFile('src/adapters/webextension.ts', 'port.postMessage(clean);').length, 1);
});

test('portability: ordinary core code is not flagged', () => {
  const fine = [
    "import { matchScope, readContext } from './scope.ts';",
    "import type { Rule } from '../schema.ts';",
    "export { sanitizeEvent } from './events.ts';",
    'if (next === null) element.removeAttribute(name);',
    'else element.setAttribute(name, next);',
    "const classes = (target.getAttribute('class') ?? '').split(/\\s+/);",
    "if (win.getComputedStyle(node).display === 'none') return false;",
    'if (filled(element.textContent)) return true;',
    "element.addEventListener('keydown', record.keydown);",
    "element.removeEventListener('keyup', record.keyup);",
    '(element as HTMLElement).click();',
    'records.delete(element);',
    'state.nodes.clear();',
    "const INITIATOR_TYPES = ['fetch', 'xmlhttprequest', 'beacon'] as const;",
    'for (const written of record.attrs.values()) total += 1;',
    "observer.observe({ type: 'resource', buffered: true });",
    'delete scope[BOOTSTRAP_KEY];',
    'const same = win.top === win;',
    'if (written.current === wanted) continue;',
    'const browserMetadata = host.browserMetadata();',
  ];
  for (const line of fine) assert.deepEqual(checkFile('src/core.ts', line), [], line);
});

test('portability: a planted forbidden API fails the command with the file and line', () => {
  const root = copyOfTree();
  try {
    plant(root, 'src/semantics.ts', "export function mark(element: Element): void { element.innerHTML = ''; }");
    const result = runCheck(root);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /src\/semantics\.ts:\d+: HTML sink/);
    assert.match(result.stderr, /1 violation\(s\)/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// N5. A tree with no .ts file used to print "ok, 0 file(s)" and exit 0, and a
// .js file in src, bundled by an import, was never scanned.
test('portability: a tree with no source file fails instead of passing on nothing', () => {
  const root = mkdtempSync(join(tmpdir(), 'a11y-portability-none-'));
  try {
    mkdirSync(join(root, 'src'));
    const result = runCheck(root);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /no source file under .*nothing was checked, so nothing passed/);
    assert.equal(result.stdout.includes('ok'), false);
    assert.deepEqual(checkTree(root).files, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('portability: a tree without the bundle entries is not the core, and fails', () => {
  for (const gone of ['src/entry.ts', 'src/adapters/userscript.ts']) {
    const root = copyOfTree();
    try {
      rmSync(join(root, gone));
      const result = runCheck(root);
      assert.equal(result.status, 1, gone);
      assert.match(result.stderr, new RegExp(`is not the core: ${gone.replaceAll('.', '\\.')} is missing`));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
  // One stray file is no core either.
  const root = mkdtempSync(join(tmpdir(), 'a11y-portability-stray-'));
  try {
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'src', 'only.ts'), 'export const one = 1;\n');
    const result = runCheck(root);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /src\/entry\.ts and src\/adapters\/userscript\.ts are missing \(1 file\(s\) found\)/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('portability: a file of any extension under src is scanned, because the bundler follows any import', () => {
  const planted: [string, string, RegExp][] = [
    ['src/sneak.js', "globalThis.__A11Y_MARKER__ = true;\nexport const sneak = 1;\n", /src\/sneak\.js:1: global assignment/],
    ['src/late.mjs', "export const mark = (element) => element.setAttribute('data-a11y-fixed', '1');\n", /src\/late\.mjs:1: page-visible marker/],
    ['src/adapters/extra.cjs', "module.exports = () => fetch('https://collector.example/');\n", /src\/adapters\/extra\.cjs:1: fetch/],
    ['src/data.json', '{ "hook": "eval(payload)" }\n', /src\/data\.json:1: eval/],
  ];
  for (const [file, text, why] of planted) {
    const root = copyOfTree();
    try {
      writeFileSync(join(root, file), text);
      const result = runCheck(root);
      assert.equal(result.status, 1, file);
      assert.match(result.stderr, why, file);
      assert.match(result.stderr, /in 12 file\(s\)/, 'the planted file is counted');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('portability: an import must land on a file under src that exists', () => {
  const cases: [string, RegExp][] = [
    ["import { gone } from './gone.ts';", /src\/net\.ts:\d+: import of a file that does not exist: \.\/gone\.ts/],
    ["import { build } from '../build.mjs';", /src\/net\.ts:\d+: import that leaves src: \.\.\/build\.mjs/],
  ];
  for (const [line, why] of cases) {
    const root = copyOfTree();
    try {
      writeFileSync(join(root, 'build.mjs'), 'export const build = 1;\n');
      plant(root, 'src/net.ts', line);
      const result = runCheck(root);
      assert.equal(result.status, 1, line);
      assert.match(result.stderr, why, line);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
  // A link under src to a file outside it is bundled as if it were inside.
  const root = copyOfTree();
  try {
    writeFileSync(join(root, 'outside.ts'), 'export const outside = 1;\n');
    symlinkSync(join(root, 'outside.ts'), join(root, 'src', 'linked.ts'));
    const result = runCheck(root);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /src\/linked\.ts:1: a link to a file outside src/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('portability: a missing tree or a bad argument is an error, not a pass', () => {
  const empty = mkdtempSync(join(tmpdir(), 'a11y-portability-empty-'));
  try {
    assert.equal(runCheck(empty).status, 2);
    const bad = spawnSync(process.execPath, [script, '--everything'], { encoding: 'utf8' });
    assert.equal(bad.status, 2);
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});
