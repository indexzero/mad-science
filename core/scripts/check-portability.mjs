#!/usr/bin/env node
// Static portability and forbidden-pattern check for the remediation core.
//
//   node scripts/check-portability.mjs [--root <dir>]
//
// Scans every file under <root>/src (default: the core directory) as raw text,
// comments included, and exits 1 on any violation. Every file, whatever its
// extension: the bundler follows an import to a .js or .json file as readily
// as to a .ts file, and a file that is bundled but not scanned is a hole.
//
// The check proves something only if it looked at the core. It therefore
// fails, instead of passing on nothing, when the tree holds no source file,
// when either bundle entry is missing, when an import leaves src or names a
// file that is not there, and when a file under src is a link to one outside
// it. The violations themselves:
//
// - outside src/adapters/: any mention of the host identifiers `webkit`,
//   `chrome`, or `browser`, and any import of an adapter. Two exemptions, both
//   narrow: src/events.ts may use `browser` strictly as the key of the closed
//   event schema, and src/entry.ts, the composition root, may import adapters;
// - everywhere: dynamic code, HTML sinks, node creation or removal, style or
//   class changes, network clients, prototype patching, page-world injection,
//   page-visible markers and globals, storage, form values, and any import
//   that is not a relative local file.

import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOST_GLOBALS = ['globalThis', 'window', 'self', 'top', 'parent', 'frames', 'this'];

// Patterns forbidden in every source file. `except` lists the one file where
// the contract requires the API.
const FORBIDDEN = [
  { name: 'eval', pattern: /\beval\s*\(/ },
  { name: 'Function constructor', pattern: /\bnew\s+Function\b|\bFunction\s*\(/ },
  {
    name: 'HTML sink',
    pattern:
      /\b(?:innerHTML|outerHTML|insertAdjacentHTML|insertAdjacentElement|insertAdjacentText|setHTMLUnsafe|setHTML|parseHTMLUnsafe|DOMParser|createContextualFragment)\b/,
  },
  { name: 'document.write', pattern: /\bdocument\s*\.\s*(?:write|writeln|open)\b/ },
  {
    name: 'node creation or removal',
    pattern:
      /\b(?:createElement|createElementNS|createTextNode|createComment|createDocumentFragment|createAttribute|cloneNode|importNode|adoptNode|appendChild|insertBefore|replaceChild|removeChild|replaceChildren|replaceWith|attachShadow)\b/,
  },
  { name: 'node insertion or removal', pattern: /\.\s*(?:append|prepend|before|after|remove)\s*\(/ },
  { name: 'text content write', pattern: /\b(?:textContent|innerText|outerText|nodeValue)\s*=(?!=)/ },
  { name: 'style change', pattern: /\.\s*style\b|\b(?:styleSheets|adoptedStyleSheets|cssText|insertRule)\b/ },
  { name: 'class change', pattern: /\b(?:classList|className)\b/ },
  {
    name: 'class, style, or id attribute write',
    pattern: /\b(?:set|remove|toggle)Attribute(?:NS)?\s*\(\s*['"`](?:class|style|id)['"`]/,
  },
  { name: 'XMLHttpRequest', pattern: /\bXMLHttpRequest\b/ },
  { name: 'fetch', pattern: /\bfetch\s*\(|\.\s*fetch\b|\bfetch\s*=(?!=)/ },
  { name: 'network client', pattern: /\b(?:WebSocket|EventSource|importScripts|RTCPeerConnection)\b/ },
  { name: 'sendBeacon', pattern: /\bsendBeacon\b/, except: 'src/adapters/webextension.ts' },
  { name: 'postMessage', pattern: /\bpostMessage\b/, except: 'src/adapters/wkwebview.ts' },
  {
    name: 'prototype patching',
    pattern:
      /\.\s*prototype\b|\b(?:__proto__|setPrototypeOf|defineProperty|defineProperties|__defineGetter__|__defineSetter__)\b/,
  },
  { name: 'page-world injection', pattern: /\b(?:wrappedJSObject|executeScript|cloneInto|exportFunction)\b|\bworld\s*:/ },
  { name: 'page-visible marker', pattern: /\bdataset\b|['"`]data-/ },
  {
    name: 'global assignment',
    pattern: /\b(?:globalThis|window|self)\s*(?:\.\s*[A-Za-z_$][\w$]*|\[[^\]]*\])\s*=(?!=)/,
  },
  { name: 'storage', pattern: /\b(?:localStorage|sessionStorage|indexedDB|cookieStore|cookie)\b/ },
  { name: 'form value', pattern: /\.\s*value\b/ },
  { name: 'dynamic import', pattern: /\bimport\s*\(|\brequire\s*\(/ },
  { name: 'non-local import', pattern: /\bfrom\s+['"`](?!\.{1,2}\/)|\bimport\s+['"`](?!\.{1,2}\/)/ },
];

// The two files the build bundles from: the core's entry, and the launcher
// compiled into every user-script bundle. A tree without them is not the core.
export const ENTRIES = ['src/entry.ts', 'src/adapters/userscript.ts'];

// What the bundler tries, in order, for a specifier with no file of its own.
const RESOLUTIONS = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json', '/index.ts', '/index.js'];

function listSources(directory) {
  const found = [];
  for (const name of readdirSync(directory).sort()) {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) found.push(...listSources(path));
    else found.push(path);
  }
  return found;
}

function isInside(directory, path) {
  const local = relative(directory, path);
  return local !== '' && !local.startsWith('..') && !isAbsolute(local);
}

// The file a relative import names, as the bundler would find it, or null.
function resolveImport(importer, specifier) {
  const base = resolve(dirname(importer), specifier);
  const candidates = RESOLUTIONS.map((suffix) => `${base}${suffix}`);
  // A TypeScript source may name its sibling by the .js it would compile to.
  if (/\.[cm]?js$/.test(base)) candidates.push(base.replace(/js$/, 'ts'));
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

// True when this mention of `browser` is the event-schema key and nothing
// else: a property key, a quoted key, or a member of a local object.
function isSchemaKey(line, index) {
  const before = line.slice(0, index);
  const after = line.slice(index + 'browser'.length);
  if (/^\??\s*:/.test(after) && !/\?\s*$/.test(before)) return true;
  const quote = before.slice(-1);
  if ((quote === "'" || quote === '"') && after.startsWith(quote)) return !/\[\s*$/.test(before.slice(0, -1));
  const member = /([A-Za-z_$][\w$]*)\s*\.\s*$/.exec(before);
  return member !== null && !HOST_GLOBALS.includes(member[1]);
}

export function checkFile(file, text) {
  const violations = [];
  const inAdapters = file.startsWith('src/adapters/');
  const lines = text.split('\n');
  lines.forEach((line, offset) => {
    const at = `${file}:${offset + 1}`;
    for (const rule of FORBIDDEN) {
      if (rule.except === file) continue;
      if (rule.pattern.test(line)) violations.push(`${at}: ${rule.name}: ${line.trim()}`);
    }
    if (inAdapters) return;
    if (/\b(?:webkit|chrome)\b/.test(line)) {
      violations.push(`${at}: host identifier outside src/adapters: ${line.trim()}`);
    }
    for (const mention of line.matchAll(/\bbrowser\b/g)) {
      if (file === 'src/events.ts' && isSchemaKey(line, mention.index)) continue;
      violations.push(`${at}: host identifier outside src/adapters: ${line.trim()}`);
    }
    if (file !== 'src/entry.ts' && /['"`][^'"`]*adapters\/[^'"`]*['"`]/.test(line)) {
      violations.push(`${at}: adapter import outside src/adapters: ${line.trim()}`);
    }
  });
  return violations;
}

export function checkTree(root) {
  const sourceRoot = join(root, 'src');
  const realRoot = realpathSync(sourceRoot);
  const violations = [];
  const sources = listSources(sourceRoot);
  for (const path of sources) {
    const file = relative(root, path).split(sep).join('/');
    const text = readFileSync(path, 'utf8');
    violations.push(...checkFile(file, text));
    // A link out of the tree is bundled as if it were part of it.
    const real = realpathSync(path);
    if (!isInside(realRoot, real)) violations.push(`${file}:1: a link to a file outside src: ${real}`);
    // Every import must land on a file this run scans.
    text.split('\n').forEach((line, offset) => {
      for (const found of line.matchAll(/\b(?:from|import)\s+['"`](\.{1,2}\/[^'"`]*)['"`]/g)) {
        const target = resolveImport(path, found[1]);
        if (target === null) {
          violations.push(`${file}:${offset + 1}: import of a file that does not exist: ${found[1]}`);
        } else if (!isInside(realRoot, realpathSync(target))) {
          violations.push(`${file}:${offset + 1}: import that leaves src: ${found[1]}`);
        }
      }
    });
  }
  const scanned = new Set(sources.map((path) => relative(root, path).split(sep).join('/')));
  const missing = ENTRIES.filter((entry) => !scanned.has(entry));
  return { files: sources.length, violations, missing };
}

function main(argv) {
  let root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--root' && argv[index + 1] !== undefined) {
      root = resolve(argv[index + 1]);
      index += 1;
    } else {
      console.error(`check-portability: unknown argument ${argv[index]}`);
      return 2;
    }
  }
  let result;
  try {
    result = checkTree(root);
  } catch (error) {
    console.error(`check-portability: cannot read ${join(root, 'src')}: ${error.message}`);
    return 2;
  }
  const where = relative(process.cwd(), join(root, 'src')) || '.';
  if (result.files === 0) {
    console.error(`check-portability: no source file under ${where}; nothing was checked, so nothing passed`);
    return 1;
  }
  if (result.missing.length > 0) {
    console.error(
      `check-portability: ${where} is not the core: ${result.missing.join(' and ')} ${result.missing.length === 1 ? 'is' : 'are'} missing (${result.files} file(s) found)`,
    );
    return 1;
  }
  if (result.violations.length > 0) {
    for (const violation of result.violations) console.error(violation);
    console.error(`check-portability: ${result.violations.length} violation(s) in ${result.files} file(s)`);
    return 1;
  }
  console.log(`check-portability: ok, ${result.files} file(s) under ${relative(process.cwd(), join(root, 'src')) || '.'}`);
  return 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
