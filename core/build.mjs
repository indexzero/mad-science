#!/usr/bin/env node
// Builds the remediation core and the owner user scripts.
//
//   node build.mjs [--rules <file>] [--allowlist <file>] [--userscripts <dir>]
//                  [--no-userscripts] [--outdir <dir>]
//
// Outputs, all deterministic:
//
//   <outdir>/fixer.iife.js               classic script, no imports, no exports
//   <outdir>/userscripts/<id>.iife.js    one per enabled user script
//   <outdir>/build.json                  hashes and the resolved user scripts
//
// Default inputs are ../rules/fixtures.rules.json, ../rules/allowlist.json,
// and ../userscripts. A default input that does not exist is skipped and the
// build says so; an input named on the command line must exist. Any rule,
// allowlist entry, registry entry, or site script that fails validation fails
// the build: nothing is written.

import { build, version as esbuildVersion } from 'esbuild';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { collectUserScripts, validateAllowlist, validateBundle } from './src/schema.ts';

// Real paths throughout: the bundler reports real paths for what it reads, and
// the import checks below compare against them.
const here = realpathSync(dirname(fileURLToPath(import.meta.url)));
const sourceRoot = join(here, 'src');
const launcher = join(sourceRoot, 'adapters', 'userscript.ts');
const REGISTRY_FILE = 'userscripts.json';
// A bundle cannot hold its own digest. Each user-script bundle is built with
// this placeholder where its hash goes, hashed, and then given the hash.
const HASH_PLACEHOLDER = '0'.repeat(64);
// Name of the generated entry of a user-script bundle; never a real file.
const ENTRY_NAME = '<user-script-entry>';
const SCRIPT_SPECIFIER = 'user-script:main';

class BuildError extends Error {}

function parseArguments(argv) {
  const options = { rules: null, allowlist: null, userscripts: null, noUserscripts: false, outdir: null };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === '--no-userscripts') {
      options.noUserscripts = true;
      continue;
    }
    const key = { '--rules': 'rules', '--allowlist': 'allowlist', '--userscripts': 'userscripts', '--outdir': 'outdir' }[flag];
    const next = argv[index + 1];
    if (key === undefined) throw new BuildError(`unknown argument ${flag}`);
    if (next === undefined || next.startsWith('--')) throw new BuildError(`${flag} needs a value`);
    options[key] = resolve(next);
    index += 1;
  }
  return options;
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

// JSON with object keys sorted at every level and no insignificant space.
function canonicalJson(input) {
  if (Array.isArray(input)) return `[${input.map(canonicalJson).join(',')}]`;
  if (input !== null && typeof input === 'object') {
    const keys = Object.keys(input).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(input[key])}`).join(',')}}`;
  }
  return JSON.stringify(input);
}

function readJson(path, what) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new BuildError(`${what} ${display(path)} is not readable JSON: ${error.message}`);
  }
}

function display(path) {
  const local = relative(process.cwd(), path);
  return local === '' ? '.' : local;
}

function isInside(directory, path) {
  const local = relative(directory, path);
  return local !== '' && !local.startsWith('..') && !isAbsolute(local);
}

// Resolves an input: the explicit path, which must exist, or the default
// path, which may be absent.
function locate(explicit, fallback, what) {
  if (explicit !== null) {
    if (!existsSync(explicit)) throw new BuildError(`${what} ${display(explicit)} does not exist`);
    return realpathSync(explicit);
  }
  return existsSync(fallback) ? realpathSync(fallback) : null;
}

// Only relative imports of local files are bundled: the core imports within
// src/, and a user script imports within its own directory.
function localImportsOnly(scriptRoot, scriptFile) {
  return {
    name: 'local-imports-only',
    setup(context) {
      context.onResolve({ filter: /.*/ }, (args) => {
        if (args.kind === 'entry-point') return null;
        // The generated entry of a user-script bundle imports the script and
        // the launcher by design. The script is handed over by absolute path,
        // because its file name may hold characters a module specifier
        // would reinterpret.
        if (scriptRoot !== null && args.importer === join(scriptRoot, ENTRY_NAME)) {
          return args.path === SCRIPT_SPECIFIER ? { path: join(scriptRoot, scriptFile) } : null;
        }
        const relativeImport = args.path.startsWith('./') || args.path.startsWith('../');
        if (!relativeImport) {
          return { errors: [{ text: `only relative local imports are allowed, not "${args.path}"` }] };
        }
        const target = resolve(args.resolveDir, args.path);
        const root = isInside(sourceRoot, args.importer) ? sourceRoot : scriptRoot;
        if (root === null || !isInside(root, target)) {
          return { errors: [{ text: `"${args.path}" resolves outside ${display(root ?? sourceRoot)}` }] };
        }
        return null;
      });
      // The check above reads the path as it is written. A symbolic link
      // inside an allowed directory can point anywhere, so every file is
      // checked once more by its real path at the moment it is read.
      context.onLoad({ filter: /.*/, namespace: 'file' }, (args) => {
        let real;
        try {
          real = realpathSync(args.path);
        } catch {
          return null;
        }
        if (isInside(sourceRoot, real) || (scriptRoot !== null && isInside(scriptRoot, real))) return null;
        return {
          errors: [
            {
              text: `"${display(args.path)}" is a link to ${display(real)}, outside ${display(scriptRoot ?? sourceRoot)}; a bundled file must be inside it`,
            },
          ],
        };
      });
    },
  };
}

// A name that looks like a script: a JavaScript or TypeScript extension,
// possibly followed by one more suffix, as in ".jsx" or ".js.bak".
const SCRIPT_LIKE = /\.(?:[cm]?[jt]sx?)(?:\.[^/]*)?$/i;
// Subdirectories that hold what scripts import and their tests, not scripts.
const HELPER_DIRECTORIES = new Set(['lib', 'test']);
const MAX_DEPTH = 8;

// Every entry below `directory` that looks like a script, as paths relative
// to the user-scripts directory. A link is listed, never followed.
function scriptsBelow(directory, prefix, depth = 0) {
  const found = [];
  if (depth > MAX_DEPTH) return found;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const relative = `${prefix}/${entry.name}`;
    if (SCRIPT_LIKE.test(entry.name)) found.push(relative);
    if (entry.isDirectory()) found.push(...scriptsBelow(join(directory, entry.name), relative, depth + 1));
  }
  return found;
}

// Entries of the user-scripts directory that look like scripts and that the
// build does not use, each with the reason: top-level files it cannot use,
// directories named like scripts, and scripts in any subdirectory but lib/
// and test/. A file left out without a word looks the same as a script that
// was built and did nothing.
function skippedScripts(scriptsPath, entries, registry) {
  const named = new Set();
  if (registry !== null && typeof registry === 'object' && Array.isArray(registry.scripts)) {
    for (const entry of registry.scripts) {
      if (entry !== null && typeof entry === 'object' && typeof entry.file === 'string') named.add(entry.file);
    }
  }
  const skipped = [];
  for (const entry of entries) {
    const name = entry.name;
    if (entry.isDirectory()) {
      if (HELPER_DIRECTORIES.has(name)) continue;
      if (SCRIPT_LIKE.test(name)) skipped.push([name, 'it is a directory, and a script is one file']);
      for (const inner of scriptsBelow(join(scriptsPath, name), name)) {
        skipped.push([inner, 'it is in a subdirectory, and only files at the top level are built']);
      }
      continue;
    }
    if (!SCRIPT_LIKE.test(name)) continue;
    if (!entry.isFile()) {
      skipped.push([name, entry.isSymbolicLink() ? 'it is a symbolic link, and a link is never followed' : 'it is not a regular file']);
    } else if (named.has(name)) {
      continue;
    } else if (name.startsWith('.')) {
      skipped.push([name, 'its name starts with a dot']);
    } else if (!name.endsWith('.js')) {
      skipped.push([name, 'a site script must end with ".js", and no registry entry names this file']);
    }
  }
  return skipped.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
}

async function bundle(options, scriptRoot, scriptFile) {
  let result;
  try {
    result = await build({
      absWorkingDir: here,
      bundle: true,
      format: 'iife',
      platform: 'browser',
      target: 'es2022',
      write: false,
      minify: false,
      sourcemap: false,
      legalComments: 'none',
      logLevel: 'silent',
      plugins: [localImportsOnly(scriptRoot, scriptFile)],
      ...options,
    });
  } catch (error) {
    const messages = (error.errors ?? []).map((entry) => {
      const where = entry.location ? `${entry.location.file}:${entry.location.line}: ` : '';
      return `${where}${entry.text}`;
    });
    throw new BuildError(messages.length > 0 ? messages.join('\n') : error.message);
  }
  return result.outputFiles[0].text;
}

async function buildUserScript(script, directory, allowlist) {
  const definition = {
    id: script.id,
    hash: HASH_PLACEHOLDER,
    scope: script.scope,
    runAt: script.runAt,
    allowlist,
  };
  const contents = [
    `import run from ${JSON.stringify(SCRIPT_SPECIFIER)};`,
    `import { launchUserScript } from ${JSON.stringify(launcher)};`,
    `launchUserScript(${JSON.stringify(definition)}, run);`,
    '',
  ].join('\n');
  let text;
  try {
    text = await bundle(
      { stdin: { contents, resolveDir: directory, sourcefile: ENTRY_NAME, loader: 'js' } },
      directory,
      script.file,
    );
  } catch (error) {
    throw new BuildError(`user script "${script.file}": ${error.message}`);
  }
  if (text.split(HASH_PLACEHOLDER).length !== 2) {
    throw new BuildError(`user script "${script.file}": its text must not contain 64 zeros in a row`);
  }
  const hash = sha256(Buffer.from(text, 'utf8'));
  return { hash, text: text.replace(HASH_PLACEHOLDER, hash) };
}

async function main(argv) {
  const options = parseArguments(argv);
  const outdir = options.outdir ?? join(here, 'dist');
  const notes = [];

  const allowlistPath = locate(options.allowlist, resolve(here, '../rules/allowlist.json'), 'allowlist');
  const rulesPath = locate(options.rules, resolve(here, '../rules/fixtures.rules.json'), 'rules file');
  const scriptsPath = options.noUserscripts
    ? null
    : locate(options.userscripts, resolve(here, '../userscripts'), 'user-scripts directory');

  const problems = [];

  let allowlist = [];
  if (allowlistPath === null) {
    notes.push('allowlist: none found; no rule and no user script can validate without one');
  } else {
    const result = validateAllowlist(readJson(allowlistPath, 'allowlist'));
    for (const error of result.errors) problems.push(`${display(allowlistPath)}: ${error}`);
    allowlist = result.origins;
    notes.push(`allowlist: ${display(allowlistPath)}, ${allowlist.length} origin(s)`);
  }

  let rulesHash = null;
  if (rulesPath === null) {
    notes.push('rules: none found; built the core alone');
  } else {
    const content = readJson(rulesPath, 'rules file');
    const result = validateBundle(content, allowlist);
    for (const error of result.errors) problems.push(`${display(rulesPath)}: ${error}`);
    for (const entry of result.invalid) {
      const label = entry.id !== undefined ? `rule "${entry.id}"` : `rule #${entry.index}`;
      for (const error of entry.errors) problems.push(`${display(rulesPath)}: ${label}: ${error}`);
    }
    rulesHash = sha256(Buffer.from(canonicalJson(content), 'utf8'));
    notes.push(`rules: ${display(rulesPath)}, ${result.rules.length} valid, rulesHash ${rulesHash}`);
  }

  let scripts = [];
  if (options.noUserscripts) {
    notes.push('userscripts: none (--no-userscripts)');
  } else if (scriptsPath === null) {
    notes.push('userscripts: no directory found; none built');
  } else {
    if (!statSync(scriptsPath).isDirectory()) {
      throw new BuildError(`user-scripts directory ${display(scriptsPath)} is not a directory`);
    }
    const entries = readdirSync(scriptsPath, { withFileTypes: true });
    const files = entries
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .sort();
    const registryPath = join(scriptsPath, REGISTRY_FILE);
    const registry = files.includes(REGISTRY_FILE) ? readJson(registryPath, 'registry') : null;
    for (const [name, why] of skippedScripts(scriptsPath, entries, registry)) {
      notes.push(`userscripts: skipped "${name}": ${why}`);
    }
    const result = collectUserScripts({ registry, files, allowlist });
    for (const error of result.errors) problems.push(`${display(scriptsPath)}: ${error}`);
    scripts = result.scripts.filter((script) => script.enabled);
  }

  if (problems.length > 0) {
    throw new BuildError(`${problems.length} validation problem(s); nothing was written\n  ${problems.join('\n  ')}`);
  }

  const core = await bundle({ entryPoints: ['src/entry.ts'] }, null, null);
  const built = [];
  for (const script of scripts) {
    const output = await buildUserScript(script, scriptsPath, allowlist);
    built.push({ script, ...output });
  }

  const scriptsOut = join(outdir, 'userscripts');
  mkdirSync(outdir, { recursive: true });
  rmSync(scriptsOut, { recursive: true, force: true });
  const coreBytes = Buffer.from(core, 'utf8');
  writeFileSync(join(outdir, 'fixer.iife.js'), coreBytes);
  if (built.length > 0) mkdirSync(scriptsOut, { recursive: true });
  for (const entry of built) {
    writeFileSync(join(scriptsOut, `${entry.script.id}.iife.js`), Buffer.from(entry.text, 'utf8'));
  }
  const manifest = {
    coreHash: sha256(coreBytes),
    rulesHash,
    userscripts: built.map((entry) => ({
      id: entry.script.id,
      hash: entry.hash,
      scope: entry.script.scope,
      runAt: entry.script.runAt,
    })),
    esbuild: esbuildVersion,
  };
  writeFileSync(join(outdir, 'build.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  console.log(`core: ${display(join(outdir, 'fixer.iife.js'))}, ${coreBytes.length} bytes, coreHash ${manifest.coreHash}`);
  for (const note of notes) console.log(note);
  for (const entry of built) {
    const { script } = entry;
    console.log(
      `userscript: ${script.id} (${script.source}, ${script.file}) -> ${script.scope.origin}${script.scope.pathname}, hash ${entry.hash}`,
    );
  }
  if (!options.noUserscripts && scriptsPath !== null && built.length === 0) {
    console.log(`userscripts: ${display(scriptsPath)}, none enabled`);
  }
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  if (!(error instanceof BuildError)) throw error;
  console.error(`build: ${error.message}`);
  process.exitCode = 1;
}
