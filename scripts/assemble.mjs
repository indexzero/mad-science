#!/usr/bin/env node
// Assembles core/dist/bootstrap.json from the built core, the rule packs, the
// origin allowlist, and the user scripts: the registry's enabled entries and
// every site script (a *.js file in userscripts/ that no entry names).
//
//   node scripts/assemble.mjs [--no-userscripts] [--root <dir>]
//
// Every rule pack, the allowlist, and the user-scripts directory are judged by
// the core's own loaders from core/src/, so what is written here is what the
// core will accept in the page. Every user script the core build recorded in
// core/dist/build.json is carried into the output, or the run fails.
//
// Exit status: 0 written, 1 an input failed a check (nothing is written),
// 64 usage error.

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { AssembleError, PATHS, assembleBootstrap, writeBootstrap } from './lib/assemble-bootstrap.mjs';

const USAGE = 'usage: node scripts/assemble.mjs [--no-userscripts] [--root <dir>]';

function parseArguments(argv) {
  const options = {
    root: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
    userscripts: true,
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--no-userscripts') {
      options.userscripts = false;
    } else if (argument === '--root') {
      index += 1;
      if (index >= argv.length || argv[index].length === 0) return null;
      options.root = path.resolve(argv[index]);
    } else if (argument === '--help' || argument === '-h') {
      options.help = true;
    } else {
      return null;
    }
  }
  return options;
}

const options = parseArguments(process.argv.slice(2));
if (options === null) {
  console.error(USAGE);
  process.exit(64);
}
if (options.help) {
  console.log(USAGE);
  process.exit(0);
}

try {
  const { bootstrap, text, ruleFiles } = assembleBootstrap(options);
  writeBootstrap(options.root, text);
  const scripts = bootstrap.userscripts.map((script) => script.id);
  console.log(`assemble: wrote ${PATHS.output}`);
  console.log(`  rules:       ${bootstrap.bundle.rules.length} from ${ruleFiles.join(', ')}`);
  console.log(`  origins:     ${bootstrap.allowlist.origins.join(', ') || '(none)'}`);
  console.log(
    `  userscripts: ${options.userscripts ? scripts.join(', ') || '(none enabled)' : '(off: --no-userscripts)'}`);
  console.log(`  coreHash:    ${bootstrap.build.coreHash}`);
  console.log(`  rulesHash:   ${bootstrap.build.rulesHash}`);
} catch (error) {
  if (error instanceof AssembleError) {
    console.error(`assemble: ${error.code}: ${error.message}`);
    console.error(`assemble: nothing was written to ${PATHS.output}`);
    process.exit(1);
  }
  throw error;
}
