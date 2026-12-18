#!/usr/bin/env node
// Static portability and forbidden-pattern check for the remediation core.
//
//   node scripts/check-portability.mjs [--root <dir>]
//
// Scans every .ts file under <root>/src (default: the core directory) as raw
// text, comments included, and exits 1 on any violation:
//
// - outside src/adapters/: any mention of the host identifiers `webkit`,
//   `chrome`, or `browser`, and any import of an adapter. Two exemptions, both
//   narrow: src/events.ts may use `browser` strictly as the key of the closed
//   event schema, and src/entry.ts, the composition root, may import adapters;
// - everywhere: dynamic code, HTML sinks, node creation or removal, style or
//   class changes, network clients, prototype patching, page-world injection,
//   page-visible markers and globals, storage, form values, and any import
//   that is not a relative local file.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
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

function listSources(directory) {
  const found = [];
  for (const name of readdirSync(directory).sort()) {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) found.push(...listSources(path));
    else if (name.endsWith('.ts')) found.push(path);
  }
  return found;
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
  const violations = [];
  let files = 0;
  for (const path of listSources(sourceRoot)) {
    const file = relative(root, path).split(sep).join('/');
    violations.push(...checkFile(file, readFileSync(path, 'utf8')));
    files += 1;
  }
  return { files, violations };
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
