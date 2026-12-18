#!/usr/bin/env node
// Prints the first of the named scripts that a package.json defines.
//
//   node scripts/lib/package-script.mjs <package.json> <script> [<script> ...]
//
// Exit status: 0 and the script name on stdout when one exists, 1 when the
// file is missing or defines none of them, 64 usage error. The verifier uses
// this to tell "the step does not exist yet" (SKIPPED) from "the step ran".

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The first candidate that `file` defines as a non-empty script, or null. */
export function findPackageScript(file, candidates) {
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
  const scripts = manifest !== null && typeof manifest === 'object' ? manifest.scripts : undefined;
  if (scripts === null || typeof scripts !== 'object' || Array.isArray(scripts)) return null;
  for (const name of candidates) {
    if (Object.hasOwn(scripts, name) && typeof scripts[name] === 'string' && scripts[name].trim() !== '') {
      return name;
    }
  }
  return null;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [file, ...candidates] = process.argv.slice(2);
  if (!file || candidates.length === 0) {
    console.error('usage: node scripts/lib/package-script.mjs <package.json> <script> [<script> ...]');
    process.exit(64);
  }
  const found = findPackageScript(file, candidates);
  if (found === null) process.exit(1);
  console.log(found);
}
