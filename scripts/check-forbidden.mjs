#!/usr/bin/env node
// Repo-wide static check for mechanisms this harness must never contain.
//
//   node scripts/check-forbidden.mjs [--root <dir>] [--list-rules]
//
// Exit status: 0 clean, 1 at least one violation, 64 usage error.
//
// What is read
// - Every file under the root is read, except the paths in SKIPPED below.
//   Generated output is skipped only where this repository generates it
//   (core/dist, browser-adapters/dist); a directory that merely happens to be
//   called `dist` is read like any other.
// - A symbolic link to a file is read through, under the link's own path. A
//   link to a directory, or one that cannot be read, is a violation
//   (TREE-SYMLINK): the walk does not follow it, so what it leads to would
//   otherwise go unchecked.
// - A file that holds a NUL byte in its first 8 KB is taken for binary and
//   named in the summary. If it has a source extension it is a violation
//   (TREE-UNREADABLE-SOURCE) and its text is checked anyway.
//
// What counts as code
// - A line that is only a comment is not code and is not checked. A line
//   that begins with `*` is a comment only inside a block comment that
//   opened at the start of an earlier line.
//
// Test code and product code
// - Each rule has two pattern sets: `anywhere` (a use, checked in every file)
//   and `product` (any mention, checked outside test code).
// - Test code may NAME a forbidden thing as data, because that is how a test
//   proves the product refuses it. Test code is a file under a `test`,
//   `tests`, `Tests`, `__tests__`, or `test-support` directory, or a
//   `*.test.*` / `*.spec.*` script. A Swift file is test code only under a
//   `Tests` directory. Nothing under PRODUCT_ROOTS is ever test code,
//   whatever it is called.
// - The static checkers listed by path in STATIC_CHECKERS are read like test
//   code, because a checker has to name what it refuses. A file is not a
//   checker because of its name.
// - Test code may not USE a forbidden mechanism where a use can be told from
//   a mention: importing or spawning a driver, a quoted remote-debugging or
//   user-agent switch, reading a DevTools socket address, assigning a user
//   agent, a URLProtocol subclass, proxy configuration, a service-worker
//   fetch handler, a page content world, AppleScript `do JavaScript`.
// - The rules with no `anywhere` set look at product code only, and
//   `--list-rules` marks each one. In test code these things are test
//   machinery or planted data and cannot be told from a misuse: the core's
//   tests load the built bundle into a jsdom window with `window.eval`, jsdom
//   has no `fetch` so tests install a double, and a test proves a refusal by
//   planting `'eval('`, a MAIN world, or a wildcard host. So eval, the
//   Function constructor, remote script sources, fetch and XMLHttpRequest
//   wrapping, MAIN-world injection, request interception, and wildcard hosts
//   are NOT refused in test code.
//
// What this check cannot see
// - A host pattern or a script source assembled at run time by string
//   concatenation. The generated manifests are checked for that by the
//   browser-adapters tests and the Safari check, and scripts/assemble.mjs
//   refuses a wildcard however the JSON spells it.

import { lstatSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// --- what is skipped ---------------------------------------------------------

export const SKIPPED = Object.freeze({
  // Directory names skipped at any depth.
  directoryNames: Object.freeze({
    '.git': 'version control data',
    node_modules: 'installed third-party packages; the manifests and lockfiles that pin them are checked',
  }),
  // Directory name suffixes skipped at any depth.
  directorySuffixes: Object.freeze({
    '.xcodeproj': 'XcodeGen output, regenerated from project.yml, which is checked',
  }),
  // Paths skipped relative to the root.
  rootPaths: Object.freeze({
    var: 'gitignored local evidence and build products',
    stage: 'earlier research code, outside these gates',
    hack: 'unrelated experiments, outside these gates',
    docs: 'prose that names the forbidden things in order to forbid them',
    'core/dist': 'generated bundles of the core; their sources under core/src are checked',
    'browser-adapters/dist': 'generated extension directories; their sources and the generator are checked',
    'scripts/check-forbidden.mjs': 'this checker: its rules name what they forbid',
    'scripts/test/check-forbidden.test.mjs': "this checker's own tests",
    'scripts/test/fixtures/forbidden/planted': "this checker's planted violations, one directory per rule",
  }),
  // File name suffixes skipped at any depth.
  fileSuffixes: Object.freeze({
    '.md': 'prose, for the same reason as docs/',
  }),
});

// --- how a path is classified --------------------------------------------------

const TEST_DIRECTORIES = new Set(['test', 'tests', 'Tests', '__tests__', 'test-support']);

// Source that is compiled into an app or shipped to a browser. Nothing under
// these roots is test code, whatever a file or a directory there is called.
export const PRODUCT_ROOTS = Object.freeze([
  'app/Sources/',
  'probe/Sources/',
  'core/src/',
  'browser-adapters/webext/',
  'fixtures/pages/',
]);

export function isTestPath(relative) {
  if (PRODUCT_ROOTS.some((root) => relative.startsWith(root))) return false;
  const parts = relative.split('/');
  const name = parts.pop();
  // A Swift file is test code by where it is, never by what it is called.
  if (/\.swift$/.test(name)) return parts.includes('Tests');
  if (parts.some((part) => TEST_DIRECTORIES.has(part))) return true;
  return /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(name);
}

// The static checkers of this repository, by exact path. Each one has to
// name what it refuses. A new checker is added here on purpose, with a
// reason; a file does not become one by being called `check-*`.
export const STATIC_CHECKERS = Object.freeze({
  'core/scripts/check-portability.mjs': 'names the host APIs that core modules must not mention',
  'browser-adapters/safari/check.mjs': 'names the manifest patterns and permissions the Safari extension must not have',
  'scripts/lib/check-test-host.mjs': 'names the test-host build setting the generated project must not define',
});

export function isCheckerPath(relative) {
  return Object.hasOwn(STATIC_CHECKERS, relative);
}

/** Files that may name a forbidden thing as data but may not use one. */
export const mayNameForbidden = (relative) => isTestPath(relative) || isCheckerPath(relative);

const isNative = (relative) => /\.(?:swift|m|mm|h)$/.test(relative);
const isScript = (relative) => /\.(?:js|mjs|cjs|jsx|ts|mts|cts|tsx|html|htm)$/.test(relative);
const isScriptOrNative = (relative) => isScript(relative) || isNative(relative);
const isScriptOrJson = (relative) => isScript(relative) || /\.json$/.test(relative);
const anyFile = () => true;

/** Manifest templates, their generators, rule packs, and the allowlist. */
export function isHostPatternFile(relative) {
  if (mayNameForbidden(relative)) return false;
  const name = relative.split('/').pop();
  return relative.startsWith('rules/')
    || relative === 'userscripts/userscripts.json'
    || relative.startsWith('browser-adapters/')
    || /manifest/i.test(name)
    || /\.rules\.json$/.test(name)
    || /allowlist/i.test(name);
}

/** Code that runs inside a page's isolated world. */
const isIsolatedWorldSource = (relative) => isScript(relative)
  && (relative.startsWith('core/src/') || relative.startsWith('browser-adapters/') || relative.startsWith('userscripts/'));

function commentStyle(relative) {
  const name = relative.split('/').pop();
  if (/\.(?:swift|m|mm|h|js|mjs|cjs|jsx|ts|mts|cts|tsx|css)$/.test(name)) return 'slash';
  if (/\.(?:sh|bash|zsh|yml|yaml|rb|py|toml)$/.test(name) || /^(?:Gemfile|Brewfile|Makefile|\.gitignore)$/.test(name)) {
    return 'hash';
  }
  if (/\.(?:html|htm|xml|plist|svg|entitlements)$/.test(name)) return 'markup';
  return 'none';
}

/**
 * For each line, whether it is only a comment.
 *
 * A block comment is followed only when it opens at the start of a line, and
 * inside it only lines that begin with `*` count as comment. So a line such
 * as `* eval(code);` that continues an expression is code, and so is prose
 * inside a block comment that does not carry the leading `*`: when in doubt
 * a line is checked.
 */
export function commentOnlyLines(lines, style) {
  if (style === 'hash') return lines.map((line) => line.trim().startsWith('#'));
  if (style === 'markup') {
    return lines.map((line) => {
      const text = line.trim();
      return text.startsWith('<!--') && text.endsWith('-->');
    });
  }
  if (style !== 'slash') return lines.map(() => false);

  const comment = [];
  let inBlock = false;
  for (const line of lines) {
    const text = line.trim();
    if (inBlock) {
      const close = text.indexOf('*/');
      if (close === -1) {
        comment.push(text.startsWith('*'));
      } else {
        inBlock = false;
        // Code after the comment closes on the same line is still code.
        comment.push(text.startsWith('*') && text.slice(close + 2).trim() === '');
      }
    } else if (text.startsWith('//')) {
      comment.push(true);
    } else if (text.startsWith('/*')) {
      const close = text.indexOf('*/', 2);
      if (close === -1) {
        inBlock = true;
        comment.push(true);
      } else {
        comment.push(text.slice(close + 2).trim() === '');
      }
    } else {
      comment.push(false);
    }
  }
  return comment;
}

// --- rule helpers --------------------------------------------------------------

const QUOTE = '["\'`]';
const NOT_QUOTE = '[^"\'`]';

/** A module specifier in an import, a dynamic import, or a require. */
function moduleUse(names) {
  return new RegExp(
    `(?:\\bfrom\\s*|\\bimport\\s*\\(?\\s*|\\brequire(?:\\.resolve)?\\s*\\(\\s*)${QUOTE}${NOT_QUOTE}*(?:${names})${NOT_QUOTE}*${QUOTE}`,
    'i');
}

/** A string literal that is exactly an executable name or a path to it. */
function executableLiteral(names) {
  return new RegExp(`${QUOTE}(?:[^"'\`\\s]*/)?(?:${names})${QUOTE}`, 'i');
}

/** Index just past the string literal that opens at `start`. */
function skipSwiftString(text, start) {
  if (text.startsWith('"""', start)) {
    const close = text.indexOf('"""', start + 3);
    return close === -1 ? text.length : close + 3;
  }
  let index = start + 1;
  while (index < text.length && text[index] !== '"' && text[index] !== '\n') {
    if (text[index] === '\\' && text[index + 1] === '(') {
      index = skipParenthesized(text, index + 1);
    } else if (text[index] === '\\') {
      index += 2;
    } else {
      index += 1;
    }
  }
  return index + 1;
}

/** Index just past the `)` that closes the `(` at `open`. */
function skipParenthesized(text, open) {
  let depth = 0;
  let index = open;
  while (index < text.length) {
    const character = text[index];
    if (character === '"') {
      index = skipSwiftString(text, index);
      continue;
    }
    if (character === '/' && text[index + 1] === '/') {
      const end = text.indexOf('\n', index);
      index = end === -1 ? text.length : end;
      continue;
    }
    if (character === '(') depth += 1;
    if (character === ')') {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
    index += 1;
  }
  return text.length;
}

/** `text` with the contents of every string literal removed. */
function withoutSwiftStrings(text) {
  let result = '';
  let index = 0;
  while (index < text.length) {
    if (text[index] === '"') {
      index = skipSwiftString(text, index);
      result += '""';
    } else {
      result += text[index];
      index += 1;
    }
  }
  return result;
}

/**
 * Calls matching `opener`, as { line, args } with a zero-based line index.
 * `args` has its string literals emptied, so an argument label that only
 * appears inside a string is not mistaken for a real one.
 */
function swiftCalls(text, opener) {
  const calls = [];
  const pattern = new RegExp(opener.source, 'g');
  for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
    const open = match.index + match[0].length - 1;
    const end = skipParenthesized(text, open);
    calls.push({
      line: text.slice(0, match.index).split('\n').length - 1,
      args: withoutSwiftStrings(text.slice(open + 1, end - 1)),
    });
  }
  return calls;
}

// document.createElement('script'), or createElementNS(namespace, 'script').
const CREATES_SCRIPT_ELEMENT = new RegExp(
  `createElement(?:NS)?\\(\\s*(?:${QUOTE}${NOT_QUOTE}*${QUOTE}\\s*,\\s*)?${QUOTE}script${QUOTE}`, 'i');
// setAttribute('onclick', ...): an inline handler runs in the page world.
const SETS_INLINE_HANDLER = new RegExp(`setAttribute(?:NS)?\\(\\s*(?:null\\s*,\\s*)?${QUOTE}on[a-z]+${QUOTE}`, 'i');
// A 'javascript:' URL written into the page runs in the page world.
const JAVASCRIPT_URL = new RegExp(`${QUOTE}\\s*javascript:`, 'i');

const mentionsWebKit = (text) => /\bimport\s+WebKit\b|\bWK(?:ContentWorld|UserScript|WebView|UserContentController)\b/.test(text);
const count = (text, pattern) => (text.match(new RegExp(pattern.source, 'g')) ?? []).length;

// --- the rules -----------------------------------------------------------------

export const RULES = Object.freeze([
  {
    id: 'WK-PAGE-WORLD',
    reason: 'The fixer runs only in the named content world a11y-fixer; nothing is injected into the page world.',
    files: isNative,
    anywhere: [
      /\b(?:in|contentWorld)\s*:\s*(?:WKContentWorld\s*)?\.\s*page\b/,
      /(?<![=!<>])=\s*WKContentWorld\s*\.\s*page\b/,
      /\bWKContentWorld\b[^=\n]*(?<![=!<>])=\s*\.page\b/,
    ],
    product: [/\bWKContentWorld\s*\.\s*page\b/, /\bpageWorld\b/],
    scan({ text, lines, test }) {
      // A bare `.page` member in product code that works with WebKit.
      if (test || !mentionsWebKit(text)) return [];
      const found = [];
      lines.forEach((line, index) => {
        if (/(?<![\w.)\]"'`])\.page\b(?!\s*\()/.test(line)) found.push(index);
      });
      return found;
    },
  },
  {
    id: 'WK-IMPLICIT-PAGE-WORLD',
    reason: 'A WebKit call that names no content world runs in the page world; every script, handler, and evaluation names the a11y-fixer world.',
    files: (relative) => /\.swift$/.test(relative),
    scansTests: true,
    scan({ text }) {
      if (!mentionsWebKit(text)) return [];
      const found = [];
      for (const call of swiftCalls(text, /\bWKUserScript\s*\(/)) {
        if (!/\bin\s*:/.test(call.args)) found.push(call.line);
      }
      for (const call of swiftCalls(text, /\.\s*(?:evaluateJavaScript|callAsyncJavaScript)\s*\(/)) {
        if (!/\bcontentWorld\s*:/.test(call.args) && count(call.args, /\bin\s*:/) < 2) found.push(call.line);
      }
      for (const call of swiftCalls(text, /\.\s*add\s*\(/)) {
        if (/\bname\s*:/.test(call.args) && !/\bcontentWorld\s*:/.test(call.args)) found.push(call.line);
      }
      for (const call of swiftCalls(text, /\.\s*addScriptMessageHandler\s*\(/)) {
        if (!/\bcontentWorld\s*:/.test(call.args)) found.push(call.line);
      }
      return found;
    },
  },
  {
    id: 'EXT-MAIN-WORLD',
    reason: 'Extension content scripts stay in the isolated world; none is declared for, or injected into, the MAIN world.',
    files: isScriptOrJson,
    product: [
      new RegExp(`["']?world["']?\\s*:\\s*${QUOTE}MAIN${QUOTE}`),
      /\bExecutionWorld\s*\.\s*MAIN\b/,
    ],
    scan({ rel, lines, test }) {
      // A script element, an inline event handler, or a javascript: URL
      // written from the isolated world runs in the page.
      if (test || !isIsolatedWorldSource(rel)) return [];
      const found = [];
      lines.forEach((line, index) => {
        if (CREATES_SCRIPT_ELEMENT.test(line) || SETS_INLINE_HANDLER.test(line) || JAVASCRIPT_URL.test(line)) {
          found.push(index);
        }
      });
      return found;
    },
  },
  {
    id: 'SAFARI-DO-JAVASCRIPT',
    reason: 'No AppleScript "do JavaScript": it evaluates text in the page world of a Safari tab, outside the isolated world.',
    files: anyFile,
    anywhere: [/\bdo\s+JavaScript\b/i],
  },
  {
    id: 'UA-OVERRIDE',
    reason: 'Every host sends its own default user agent; nothing presents as another browser.',
    files: anyFile,
    anywhere: [
      /\b(?:customUserAgent|applicationNameForUserAgent)\s*=(?!=)/,
      /\bset(?:CustomUserAgent|ApplicationNameForUserAgent)\b/,
      /forKey(?:Path)?\s*:\s*"(?:customUserAgent|applicationNameForUserAgent)"/,
      // A user-agent request header set on a request, in Swift or JavaScript.
      /forHTTPHeaderField\s*:\s*"user-agent"/i,
      new RegExp(`\\[\\s*${QUOTE}user-agent${QUOTE}\\s*\\]\\s*=(?!=)`, 'i'),
      new RegExp(`\\.\\s*(?:set|append|setRequestHeader)\\(\\s*${QUOTE}user-agent${QUOTE}\\s*,`, 'i'),
      // The switch as an argument handed to a browser, with its value.
      new RegExp(`${QUOTE}--user-agent=`),
    ],
    product: [
      /\b(?:customUserAgent|applicationNameForUserAgent)\b/,
      /--user-agent\b/,
      /\buser-agent:\s*\S/i,
      /\bsetUserAgentOverride\b/,
      new RegExp(`\\bdefineProperty\\(\\s*(?:\\w+\\s*\\.\\s*)?navigator\\s*,`),
      new RegExp(`${QUOTE}user-agent${QUOTE}\\s*:`, 'i'),
    ],
  },
  {
    id: 'NET-URLPROTOCOL',
    reason: 'No URLProtocol subclass or registration: the harness does not intercept or rewrite network loads.',
    files: isNative,
    anywhere: [/\b(?:NS)?URLProtocol\b/, /\bprotocolClasses\b/],
  },
  {
    id: 'NET-PROXY',
    reason: 'No proxy configuration: browser traffic is never routed through the harness.',
    files: anyFile,
    anywhere: [
      /\bproxyConfigurations\b/,
      /\bProxyConfiguration\b/,
      /\bconnectionProxyDictionary\b/,
      /\bkCF(?:Network)?Prox\w+/,
      /\bNE\w*Proxy\w*/,
      /\bnw_proxy_\w+/,
      /--proxy-(?:server|pac-url|bypass-list|auto-detect)\b/,
      /\bnetworksetup\b.*-set\w*proxy/i,
      /\b(?:https?|all|no)_proxy\s*=/i,
      /\bmitm(?:proxy|dump|web)\b/i,
    ],
    product: [
      /\b(?:chrome|browser)\s*\.\s*proxy\b/,
      /["']proxy["']/,
    ],
  },
  {
    id: 'NET-CONTENT-RULES',
    reason: 'No WebKit content rule list: the shell does not block or rewrite page requests.',
    files: isNative,
    anywhere: [/\bWKContentRuleList(?:Store)?\b/],
  },
  {
    id: 'EXT-NET-INTERCEPT',
    reason: 'No extension request interception: webRequest and declarativeNetRequest are never requested or called.',
    files: isScriptOrJson,
    product: [
      /\b(?:chrome|browser)\s*\.\s*(?:webRequest|declarativeNetRequest)\b/,
      /["'](?:webRequest\w*|declarativeNetRequest\w*)["']/,
    ],
  },
  {
    id: 'NET-FETCH-EVENT',
    reason: 'No service-worker fetch handler: requests are observed by PerformanceObserver only, never intercepted.',
    files: isScript,
    anywhere: [
      new RegExp(`addEventListener\\(\\s*${QUOTE}fetch${QUOTE}`),
      /\bonfetch\s*=(?!=)/,
    ],
  },
  {
    id: 'NET-WRAP-FETCH',
    reason: 'fetch is never wrapped, replaced, or captured; the core only calls plain DOM APIs.',
    files: isScriptOrNative,
    product: [
      new RegExp(`(?<![\\w$])(?:window|globalThis|self|global|unsafeWindow)\\s*(?:\\.\\s*fetch|\\[\\s*${QUOTE}fetch${QUOTE}\\s*\\])\\s*=(?!=)`),
      /(?<![\w$.?&-])fetch\s*=(?![=>])/,
      new RegExp(`\\bdefineProperty\\(\\s*(?:window|globalThis|self|global)\\s*,\\s*${QUOTE}fetch${QUOTE}`),
      /\bnew\s+Proxy\(\s*(?:(?:window|globalThis|self)\s*\.\s*)?fetch\b/,
      /(?<![=!<>])=(?!=)\s*(?:(?:window|globalThis|self)\s*\.\s*)?fetch\s*(?:[;,)]|$)/,
      /(?<![\w$])fetch\s*\.\s*(?:bind|call|apply)\s*\(/,
    ],
  },
  {
    id: 'NET-WRAP-XHR',
    reason: 'XMLHttpRequest is never wrapped, replaced, subclassed, or patched.',
    files: isScriptOrNative,
    product: [
      /\bXMLHttpRequest\s*=(?!=)/,
      new RegExp(`\\[\\s*${QUOTE}XMLHttpRequest${QUOTE}\\s*\\]\\s*=(?!=)`),
      /\bXMLHttpRequest\s*\.\s*prototype\b/,
      /\bextends\s+XMLHttpRequest\b/,
      new RegExp(`\\bdefineProperty\\(\\s*(?:window|globalThis|self|global)\\s*,\\s*${QUOTE}XMLHttpRequest${QUOTE}`),
      /\bnew\s+Proxy\(\s*(?:(?:window|globalThis|self)\s*\.\s*)?XMLHttpRequest\b/,
      /(?<![=!<>])=(?!=)\s*(?:(?:window|globalThis|self)\s*\.\s*)?XMLHttpRequest\s*(?:[;,)]|$)/,
    ],
  },
  {
    id: 'DRV-CDP',
    reason: 'No Chrome DevTools Protocol: no debugger permission, no chrome.debugger call, no remote-debugging switch.',
    files: anyFile,
    anywhere: [
      /\bchrome\s*\.\s*debugger\s*\.\s*\w+\s*\(/,
      moduleUse('chrome-remote-interface'),
      // The switch as an argument handed to a browser.
      new RegExp(`${QUOTE}--remote-debugging-(?:port|pipe|address)\\b`),
      // Reading the DevTools socket address is the first step of a session.
      /\.\s*webSocketDebuggerUrl\b/,
      new RegExp(`\\[\\s*${QUOTE}webSocketDebuggerUrl${QUOTE}\\s*\\]`),
    ],
    product: [
      /\bchrome\s*\.\s*debugger\b/,
      /--remote-debugging\b/,
      /--remote-allow-origins\b/,
      /["']debugger["']/,
      /\bchrome-remote-interface\b/,
      /\bDevToolsActivePort\b/,
      /\bwebSocketDebuggerUrl\b/,
    ],
  },
  {
    id: 'DRV-SAFARIDRIVER',
    reason: 'No safaridriver: Safari is observed and operated from outside through macOS accessibility only.',
    files: anyFile,
    anywhere: [
      moduleUse('safaridriver'),
      executableLiteral('safaridriver'),
      // A command string that starts with the driver: 'safaridriver --enable'.
      new RegExp(`${QUOTE}(?:[^"'\`\\s]*/)?safaridriver\\s`, 'i'),
    ],
    product: [/safaridriver/i],
  },
  {
    id: 'DRV-WEBDRIVER',
    reason: 'No WebDriver: no driver binary, no Selenium client, no WebDriver session.',
    files: anyFile,
    anywhere: [
      moduleUse('webdriver|selenium|chromedriver|geckodriver|msedgedriver'),
      executableLiteral('chromedriver|geckodriver|msedgedriver'),
    ],
    product: [/webdriver/i, /\b(?:chromedriver|geckodriver|msedgedriver)\b/i, /\bselenium\b/i],
  },
  {
    id: 'DRV-PUPPETEER',
    reason: 'No Puppeteer: it drives the browser over CDP.',
    files: anyFile,
    anywhere: [moduleUse('puppeteer')],
    product: [/puppeteer/i],
  },
  {
    id: 'DRV-PLAYWRIGHT',
    reason: 'No Playwright: it drives the browser over a debugging protocol.',
    files: anyFile,
    anywhere: [moduleUse('playwright')],
    product: [/playwright/i],
  },
  {
    id: 'JS-EVAL',
    reason: 'No eval in product code: scripts are local files, never text evaluated at run time.',
    files: isScriptOrNative,
    product: [
      /(?<![\w$])eval\s*\(/,
      /,\s*eval\s*\)\s*\(/,
      new RegExp(`\\[\\s*${QUOTE}eval${QUOTE}\\s*\\]`),
      new RegExp(`\\bset(?:Timeout|Interval)\\(\\s*${QUOTE}`),
    ],
  },
  {
    id: 'JS-NEW-FUNCTION',
    reason: 'No Function constructor in product code: it is eval by another name.',
    files: isScriptOrNative,
    product: [/\bnew\s+Function\b/, /(?<![\w$.])Function\s*\(/],
  },
  {
    id: 'JS-REMOTE-CODE',
    reason: 'No remote code: every script is a local file in this repository.',
    files: isScriptOrJson,
    product: [
      /<script\b[^>]*\bsrc\s*=\s*["']?(?:https?:)?\/\//i,
      new RegExp(`\\bimport\\s*\\(\\s*${QUOTE}https?://`, 'i'),
      new RegExp(`\\b(?:from|import)\\s*${QUOTE}https?://`, 'i'),
      new RegExp(`\\bimportScripts\\(\\s*${QUOTE}https?://`, 'i'),
    ],
  },
  {
    id: 'HOST-WILDCARD',
    reason: 'No wildcard host: manifests and rules name the loopback fixture host and exact allowlisted origins only.',
    files: isHostPatternFile,
    product: [
      /<all_urls>/,
      new RegExp(`${QUOTE}\\*://`),
      /[a-z][a-z0-9+.-]*:\/\/[^/\s"'`]*\*/i,
      new RegExp(`["']?(?:host|hostname|hosts|origin|origins)["']?\\s*:\\s*\\[?\\s*${QUOTE}${NOT_QUOTE}*\\*`),
      // file:///* has no host to pin: it is every local file.
      new RegExp(`${QUOTE}file://${NOT_QUOTE}*\\*`, 'i'),
    ],
    scan({ rel, lines, test }) {
      // In JSON, a string that is `*` or starts with `*.` is a host wildcard.
      if (test || !/\.json$/.test(rel)) return [];
      const found = [];
      lines.forEach((line, index) => {
        if (/"\*(?:\.[^"/]*)?"/.test(line)) found.push(index);
      });
      return found;
    },
  },
  {
    id: 'HTTP-IMPERSONATION',
    reason: 'No HTTP client that impersonates a browser, and no stealth or fingerprint-spoofing library.',
    files: anyFile,
    anywhere: [
      moduleUse(
        'curl[-_]impersonate|curl_cffi|tls[-_]client|cycletls|got-scraping|azuretls|noble-tls|hrequests|cloudscraper'
        + '|undetected[-_]chromedriver|puppeteer-extra|playwright-extra|stealth|fake[-_]useragent|random-useragent'
        + '|header-generator|fingerprint-(?:generator|injector)|nodriver|zendriver|patchright|rebrowser|camoufox|botasaurus'),
      new RegExp(`(?:\\bfrom\\s*|\\bimport\\s*\\(?\\s*|\\brequire\\s*\\(\\s*)${QUOTE}(?:impit|rnet|primp|user-agents)(?:/${NOT_QUOTE}*)?${QUOTE}`),
      /--impersonate\b/,
    ],
    product: [
      new RegExp(
        '(?<![\\w-])(?:curl[-_]impersonate|curl_cffi|curl_(?:chrome|safari|firefox|ff|edge)\\d*|tls[-_]client|cycletls'
        + '|got-scraping|azuretls(?:-client)?|noble-tls|hrequests|cloudscraper|undetected[-_]chromedriver'
        + '|puppeteer-extra|playwright-extra|fake[-_]useragent|random-useragent|user-agents|header-generator'
        + '|fingerprint-(?:generator|injector)|nodriver|zendriver|patchright|rebrowser[\\w-]*|camoufox|botasaurus)(?![\\w-])',
        'i'),
      /stealth/i,
      /\bimpersonate\s*[=:(]/i,
      /["'](?:impit|rnet|primp)["']\s*:/,
      /^\s*['"]?\/?(?:impit|rnet|primp)@\d/,
    ],
  },
]);

// --- rules about the tree itself ---------------------------------------------------

// Violations that are about a file as a whole, not a line in it.
export const TREE_RULES = Object.freeze([
  Object.freeze({
    id: 'TREE-SYMLINK',
    reason: 'A symbolic link the walk cannot read through: what it leads to would go unchecked. Replace it with the file or directory.',
  }),
  Object.freeze({
    id: 'TREE-UNREADABLE-SOURCE',
    reason: 'A source file that holds a NUL byte looks binary to tools and reviewers; source files are plain text.',
  }),
]);

const treeRule = (id) => TREE_RULES.find((rule) => rule.id === id);

/** A rule with no `anywhere` pattern looks at product code only. */
export const isProductOnly = (rule) => (rule.anywhere ?? []).length === 0 && rule.scansTests !== true;

/** File names whose content is source text, which is never skipped as binary. */
export function isTextSource(relative) {
  return /\.(?:[cm]?js|jsx|[cm]?ts|tsx|html?|json|swift|mm?|h|sh|bash|zsh|ya?ml|plist|entitlements|xml|css|svg|toml|rb|py|txt|lock|template|xcconfig)$/i
    .test(relative);
}

// --- reviewed exceptions ---------------------------------------------------------

// One exact line in one file that a rule would otherwise report. An entry is
// a decision made on purpose: it excuses that line in that file and nothing
// else, it is printed by `--list-rules`, and every run names the exceptions
// it applied. An entry that matches nothing does nothing.
export const EXCEPTIONS = Object.freeze([
  Object.freeze({
    rule: 'SAFARI-DO-JAVASCRIPT',
    file: 'probe/Sources/CLI/A11yProbeMain.swift',
    line: 'do JavaScript "\'a11y-harness-permissions\'" in current tab of front window',
    reason: 'the permission check that predates this rule: it evaluates one constant string and reads nothing from the page; whether it stays is the supervisor\'s decision',
  }),
]);

// --- scanning ------------------------------------------------------------------

/**
 * Checks one file's text. Returns { hits, excepted }: the violations, as
 * { file, line, rule, reason, excerpt }, and the lines a reviewed exception
 * excused, in the same shape.
 */
export function scanFile(relative, text) {
  const lines = text.split(/\r?\n/);
  const comment = commentOnlyLines(lines, commentStyle(relative));
  const test = mayNameForbidden(relative);
  const hits = [];
  const excepted = [];
  for (const rule of RULES) {
    if (!rule.files(relative)) continue;
    const patterns = [...(rule.anywhere ?? []), ...(test ? [] : rule.product ?? [])];
    const flagged = new Set();
    if (patterns.length > 0) {
      lines.forEach((line, index) => {
        if (!comment[index] && patterns.some((pattern) => pattern.test(line))) flagged.add(index);
      });
    }
    if (rule.scan) {
      for (const index of rule.scan({ rel: relative, text, lines, test })) {
        if (!comment[index]) flagged.add(index);
      }
    }
    for (const index of [...flagged].sort((a, b) => a - b)) {
      const line = lines[index].trim();
      const hit = { file: relative, line: index + 1, rule: rule.id, reason: rule.reason, excerpt: line.slice(0, 160) };
      const excused = EXCEPTIONS.some((entry) => entry.rule === rule.id && entry.file === relative && entry.line === line);
      (excused ? excepted : hits).push(hit);
    }
  }
  return { hits, excepted };
}

/** Violations in one file's text, as { file, line, rule, reason, excerpt }. */
export function scanText(relative, text) {
  return scanFile(relative, text).hits;
}

function isSkippedDirectory(relative, name) {
  return Object.hasOwn(SKIPPED.directoryNames, name)
    || Object.keys(SKIPPED.directorySuffixes).some((suffix) => name.endsWith(suffix))
    || Object.hasOwn(SKIPPED.rootPaths, relative);
}

function isSkippedFile(relative, name) {
  // In a git worktree `.git` is a file, not a directory.
  return Object.hasOwn(SKIPPED.directoryNames, name)
    || Object.hasOwn(SKIPPED.rootPaths, relative)
    || Object.keys(SKIPPED.fileSuffixes).some((suffix) => name.endsWith(suffix));
}

/**
 * Walks `root`. Returns { files, unfollowed }: every file to check, as
 * sorted root-relative paths, and every symbolic link that cannot be read
 * through, as { relative, why }.
 */
export function walkTree(root) {
  const files = [];
  const unfollowed = [];
  const walk = (directory, prefix) => {
    let entries;
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch (error) {
      // A scratch directory removed while the walk ran holds nothing to check.
      if (prefix !== '' && error.code === 'ENOENT') return;
      throw error;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
      const full = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) {
        // A link is skipped only where a file or directory of its name would be.
        if (isSkippedDirectory(relative, entry.name) || isSkippedFile(relative, entry.name)) continue;
        let target = null;
        try {
          target = statSync(full);
        } catch {
          // A link removed after it was listed holds nothing to check.
          if (lstatSync(full, { throwIfNoEntry: false }) === undefined) continue;
        }
        if (target === null) unfollowed.push({ relative, why: 'it points at nothing that can be read' });
        else if (target.isFile()) files.push(relative);
        else if (target.isDirectory()) unfollowed.push({ relative, why: 'it points at a directory, and the walk does not follow directory links' });
        else unfollowed.push({ relative, why: 'it does not point at a regular file' });
      } else if (entry.isDirectory()) {
        if (!isSkippedDirectory(relative, entry.name)) walk(full, relative);
      } else if (entry.isFile() && !isSkippedFile(relative, entry.name)) {
        files.push(relative);
      }
    }
  };
  walk(root, '');
  return { files, unfollowed };
}

/** Every checked file under `root`, as sorted root-relative paths. */
export function listFiles(root) {
  return walkTree(root).files;
}

/**
 * Scans the tree. Returns { hits, scanned, binary, excepted }: `binary` is
 * the files not read because they are not text, by path.
 */
export function scanTree(root) {
  const { files, unfollowed } = walkTree(root);
  const hits = [];
  const excepted = [];
  const binary = [];
  let scanned = 0;
  for (const link of unfollowed) {
    const rule = treeRule('TREE-SYMLINK');
    hits.push({ file: link.relative, line: 1, rule: rule.id, reason: rule.reason, excerpt: `symbolic link: ${link.why}` });
  }
  for (const relative of files) {
    let bytes;
    try {
      bytes = readFileSync(path.join(root, relative));
    } catch (error) {
      // A scratch file removed after it was listed holds nothing to check.
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    if (bytes.subarray(0, 8192).includes(0)) {
      if (!isTextSource(relative)) {
        binary.push(relative);
        continue;
      }
      // A source file is never waved through as binary: it is reported, and
      // its text is checked like any other.
      const rule = treeRule('TREE-UNREADABLE-SOURCE');
      hits.push({ file: relative, line: 1, rule: rule.id, reason: rule.reason, excerpt: 'NUL byte in the first 8 KB' });
    }
    scanned += 1;
    const result = scanFile(relative, bytes.toString('utf8'));
    hits.push(...result.hits);
    excepted.push(...result.excepted);
  }
  // Stable, so the hits of one file keep their order.
  hits.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  return { hits, scanned, binary, excepted };
}

// --- command line ----------------------------------------------------------------

const USAGE = 'usage: node scripts/check-forbidden.mjs [--root <dir>] [--list-rules]';

function main(argv) {
  let root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  let listRules = false;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--root' && index + 1 < argv.length && argv[index + 1].length > 0) {
      index += 1;
      root = path.resolve(argv[index]);
    } else if (argument === '--list-rules') {
      listRules = true;
    } else if (argument === '--help' || argument === '-h') {
      console.log(USAGE);
      return 0;
    } else {
      console.error(USAGE);
      return 64;
    }
  }

  if (listRules) {
    for (const rule of RULES) {
      console.log(`${rule.id}\t${rule.reason}${isProductOnly(rule) ? '\t(product code only)' : ''}`);
    }
    for (const rule of TREE_RULES) console.log(`${rule.id}\t${rule.reason}`);
    console.log('\nSkipped paths:');
    for (const [name, why] of Object.entries(SKIPPED.directoryNames)) console.log(`  ${name}/ (any depth)\t${why}`);
    for (const [suffix, why] of Object.entries(SKIPPED.directorySuffixes)) console.log(`  *${suffix}/ (any depth)\t${why}`);
    for (const [where, why] of Object.entries(SKIPPED.rootPaths)) console.log(`  ${where}\t${why}`);
    for (const [suffix, why] of Object.entries(SKIPPED.fileSuffixes)) console.log(`  *${suffix}\t${why}`);
    console.log('\nNever test code (product roots):');
    for (const where of PRODUCT_ROOTS) console.log(`  ${where}`);
    console.log('\nStatic checkers, read like test code:');
    for (const [where, why] of Object.entries(STATIC_CHECKERS)) console.log(`  ${where}\t${why}`);
    console.log('\nReviewed exceptions:');
    for (const entry of EXCEPTIONS) console.log(`  ${entry.file}\t${entry.rule}\t${entry.line}\t${entry.reason}`);
    return 0;
  }

  let result;
  try {
    result = scanTree(root);
  } catch (error) {
    console.error(`check-forbidden: cannot read ${root}: ${error.message}`);
    return 1;
  }
  for (const hit of result.hits) {
    console.log(`${hit.file}:${hit.line}: ${hit.rule}: ${hit.reason}`);
    console.log(`    ${hit.excerpt}`);
  }
  // Nothing is left out without being named.
  for (const relative of result.binary) console.log(`check-forbidden: not read (binary): ${relative}`);
  for (const hit of result.excepted) {
    console.log(`check-forbidden: reviewed exception: ${hit.file}:${hit.line}: ${hit.rule}`);
  }
  const rules = RULES.length + TREE_RULES.length;
  const notes = `${result.binary.length > 0 ? `, ${result.binary.length} binary file(s) not read` : ''}`
    + `${result.excepted.length > 0 ? `, ${result.excepted.length} reviewed exception(s)` : ''}`;
  if (result.hits.length > 0) {
    const files = new Set(result.hits.map((hit) => hit.file)).size;
    console.log(
      `check-forbidden: FAIL: ${result.hits.length} violation(s) in ${files} file(s) `
      + `(${result.scanned} file(s) checked against ${rules} rules${notes})`);
    return 1;
  }
  console.log(`check-forbidden: OK: ${result.scanned} file(s) checked against ${rules} rules, no violation${notes}`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
