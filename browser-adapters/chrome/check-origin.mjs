#!/usr/bin/env node
// The origin check behind launch.sh, kept in Node so it can be unit-tested.
//
//   node browser-adapters/chrome/check-origin.mjs --allowlist <file> -- <url>
//
// Prints the normalized URL and exits 0 when the URL's origin is exactly one
// of the allowlist's origins. Prints the reason on stderr and exits 1
// otherwise. launch.sh hands Chrome the printed URL, never its raw argument.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { BuildError, parseExactOrigin } from '../build.mjs';

// Reads rules/allowlist.json and returns its exact origins. Each one goes
// through the same origin parser the extension build uses.
export function readAllowlistOrigins(data) {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new BuildError('the allowlist must be an object');
  }
  for (const key of Object.keys(data)) {
    if (key !== 'version' && key !== 'origins') throw new BuildError(`the allowlist has unknown key "${key}"`);
  }
  if (data.version !== 1) throw new BuildError('the allowlist version must be 1');
  if (!Array.isArray(data.origins)) throw new BuildError('the allowlist origins must be an array');
  return data.origins.map((origin) => parseExactOrigin(origin).origin);
}

// Decides whether Chrome may be started on `input`. The URL is parsed, and
// its serialized origin (scheme, host, and port) must equal an allowlist
// origin exactly. Nothing is compared as a string prefix.
export function checkLaunchUrl(input, origins) {
  if (typeof input !== 'string' || input === '') return { ok: false, reason: 'a URL is required' };
  // A leading "-" would reach Chrome as a switch, not as a URL.
  if (input.startsWith('-')) return { ok: false, reason: 'the URL must not start with "-"' };
  if (/[\s\\\u0000-\u001f\u007f]/.test(input)) {
    return { ok: false, reason: 'the URL must not contain whitespace, a backslash, or a control character' };
  }
  let url;
  try {
    url = new URL(input);
  } catch {
    return { ok: false, reason: 'the URL does not parse as an absolute URL' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, reason: `the URL scheme ${url.protocol} is not http or https` };
  }
  if (url.username !== '' || url.password !== '') {
    return { ok: false, reason: 'the URL must not carry user-info' };
  }
  if (!origins.includes(url.origin)) {
    return { ok: false, reason: `the origin ${url.origin} is not in rules/allowlist.json` };
  }
  return { ok: true, url: url.href, origin: url.origin };
}

const USAGE = 'usage: node browser-adapters/chrome/check-origin.mjs --allowlist <file> -- <url>';

async function main(argv) {
  if (argv.length !== 4 || argv[0] !== '--allowlist' || argv[2] !== '--') {
    process.stderr.write(`${USAGE}\n`);
    return 64;
  }
  let origins;
  try {
    origins = readAllowlistOrigins(JSON.parse(await readFile(argv[1], 'utf8')));
  } catch (error) {
    process.stderr.write(`refused: cannot read the allowlist ${argv[1]}: ${error.message}\n`);
    return 1;
  }
  const verdict = checkLaunchUrl(argv[3], origins);
  if (!verdict.ok) {
    process.stderr.write(`refused: ${verdict.reason}\n`);
    return 1;
  }
  process.stdout.write(`${verdict.url}\n`);
  return 0;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
