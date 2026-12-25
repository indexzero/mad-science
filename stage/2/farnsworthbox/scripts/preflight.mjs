import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { chromium, firefox, webkit } from '@playwright/test';
import { firefoxChannel } from './browsers.mjs';

const exec = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));
const cli = join(dirname(fileURLToPath(import.meta.resolve('@bytecodealliance/jco'))), 'jco.js');
const mode = process.argv[2];
assert(process.argv.length <= 3 && [undefined, '--toolchain-only', '--browsers-only'].includes(mode),
  'Usage: pnpm preflight [--toolchain-only | --browsers-only]');

async function runJco(...args) {
  try {
    return await exec(process.execPath, [cli, ...args], {
      cwd: root,
      timeout: 60_000,
      maxBuffer: 4 * 1024 * 1024,
    });
  } catch (error) {
    throw new Error(`jco ${args[0]} failed:\n${error.stderr || error.stdout || error.message}`, { cause: error });
  }
}

assert(Number(process.versions.node.split('.')[0]) >= 24, 'Node 24 or newer is required');
console.log(`Node ${process.versions.node}`);
if (mode !== '--browsers-only') {
  console.log(`jco ${(await runJco('--version')).stdout.trim()}`);

  await runJco('guest-types', 'wit/notes.wit', '--world-name', 'notes', '-o', 'generated/types');
  console.log('Notes WIT: declarations generated');

  // Compile a disposable toolchain probe, not the notes application. Its runtime
  // success says nothing about admission/broker guarantees.
  const probeDir = await mkdtemp(join(tmpdir(), 'farnsworthbox-preflight-'));
  try {
    const wit = join(probeDir, 'probe.wit');
    const source = join(probeDir, 'probe.js');
    const wasm = join(probeDir, 'probe.component.wasm');
    const output = join(probeDir, 'transpiled');
    await writeFile(join(probeDir, 'package.json'), '{"type":"module"}\n');
    await writeFile(wit, 'package farnsworthbox:preflight;\nworld probe { export ping: func(value: string) -> string; }\n');
    await writeFile(source, 'export function ping(value) { return value; }\n');
    await runJco('componentize', source, '--backend', 'quickjs',
      '--backend-qjs-disable-async', '--backend-qjs-stub-wasi',
      '--wit', wit, '--world-name', 'probe', '-o', wasm);
    const bytes = await readFile(wasm);
    assert.deepEqual([...bytes.subarray(0, 8)], [0, 97, 115, 109, 13, 0, 1, 0]);
    await runJco('transpile', wasm, '--name', 'probe', '--instantiation', 'async',
      '--no-wasi-shim', '--no-nodejs-compat', '--base64-cutoff', '0', '-o', output);
    const { instantiate } = await import(pathToFileURL(join(output, 'probe.js')).href);
    const guest = await instantiate(async (name) => WebAssembly.compile(await readFile(join(output, name))), {});
    assert.equal(guest.ping('farnsworthbox'), 'farnsworthbox');
    console.log(`QuickJS component: built and executed (${bytes.byteLength} bytes)`);
  } finally {
    await rm(probeDir, { recursive: true, force: true });
  }
}

if (mode !== '--toolchain-only') {
  for (const [name, launcher, options] of [
    ['chromium', chromium, {}],
    ['firefox', firefox, { channel: firefoxChannel }],
    ['webkit', webkit, {}],
  ]) {
    const browser = await launcher.launch({ headless: true, timeout: 15_000, ...options });
    try {
      const page = await browser.newPage();
      assert.equal(await page.evaluate(() => 6 * 7), 42);
      console.log(`${name}: ${browser.version()} available`);
    } finally {
      await browser.close();
    }
  }
}

console.log(mode === '--toolchain-only'
  ? 'Toolchain preflight passed; browser launch was not checked.'
  : mode === '--browsers-only'
    ? 'Browser availability preflight passed; the compiler was not checked.'
    : 'Tooling preflight passed.');
console.log('Run pnpm test for the actual sandbox acceptance checks.');
