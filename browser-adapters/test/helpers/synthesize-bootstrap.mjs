#!/usr/bin/env node
// Prints the path of the bootstrap file for the repository's real rule data.
//
//   node browser-adapters/test/helpers/synthesize-bootstrap.mjs
//
// scripts/assemble.mjs owns core/dist/bootstrap.json. When that file exists
// this prints its path and writes nothing. When it does not, this writes an
// equivalent file to browser-adapters/test/tmp/bootstrap.json in the shared
// bootstrap format and prints that path, so the adapter build can be run
// with --bootstrap before the integration step exists.

import { realBootstrapFile } from './inputs.mjs';

const { file, synthesized } = await realBootstrapFile();
process.stderr.write(
  synthesized
    ? 'core/dist/bootstrap.json is absent; wrote an equivalent file in the shared format\n'
    : 'using the assembled core/dist/bootstrap.json\n',
);
process.stdout.write(`${file}\n`);
