import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { transpile, componentWit, parse, componentEmbed, componentNew } from '@bytecodealliance/jco';

const root = fileURLToPath(new URL('../', import.meta.url));
const generated = join(root, 'generated');
const cli = join(dirname(fileURLToPath(import.meta.resolve('@bytecodealliance/jco'))), 'jco.js');
const exec = promisify(execFile);
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const catalog = { version: 1, toolchain: 'jco 1.39.0 / QuickJS', artifacts: [] };
await mkdir(generated, { recursive: true });
await rm(join(generated, 'catalog.json'), { force: true });
// Keep the trusted Worker entry self-contained. Some engines apply worker-src
// to its static module dependencies, which conflicts with worker-src 'none'.
// Both inputs are host source, never a guest-provided module or string.
const policySource = (await readFile(join(root, 'src/policy.js'), 'utf8')).replace(/^export /gm, '');
const workerSource = (await readFile(join(root, 'src/worker.js'), 'utf8'))
  .replace(/^import .* from '\/src\/policy\.js';\n/, '');
assert(!workerSource.startsWith('import '), 'Unexpected Worker dependency');
await writeFile(join(generated, 'worker.js'), policySource + '\n' + workerSource);

async function compile(id, source, wit, world) {
  const out = join(generated, id + '.component.wasm');
  try {
    await exec(process.execPath, [cli, 'componentize', join(root, source),
      '--backend', 'quickjs', '--backend-qjs-disable-async', '--backend-qjs-stub-wasi',
      '--wit', join(root, wit), '--world-name', world, '-o', out],
    { cwd: root, timeout: 60_000, maxBuffer: 4 * 1024 * 1024 });
  } catch (error) {
    throw new Error(error.stderr || error.stdout || error.message);
  }
  return readFile(out);
}

async function packageComponent(id, bytes, testOnly = false) {
  assert.deepEqual([...bytes.subarray(0, 8)], [0, 97, 115, 109, 13, 0, 1, 0]);
  const result = await transpile(bytes, {
    name: id, instantiation: 'async', wasiShim: false,
    nodejsCompat: false, base64Cutoff: 0, noTypescript: true,
  });
  const dir = join(generated, id);
  await mkdir(dir, { recursive: true });
  const files = [];
  for (const [name, content] of Object.entries(result.files)) {
    if (name.endsWith('.d.ts')) continue;
    assert(/^[a-zA-Z0-9._-]+$/.test(name), 'Unexpected generated file path');
    await writeFile(join(dir, name), content);
    files.push({ name, url: '/artifacts/' + id + '/' + name, sha256: hash(content), size: content.byteLength });
  }
  const wit = await componentWit(bytes);
  await writeFile(join(dir, 'component.wit'), wit);
  await writeFile(join(generated, id + '.component.wasm'), bytes);
  const entry = {
    id, testOnly, url: '/' + id + '.component.wasm', sha256: hash(bytes),
    size: bytes.byteLength, imports: result.imports, exports: result.exports,
    glue: id + '.js', files, wit,
  };
  catalog.artifacts.push(entry);
  console.log(id + ': ' + bytes.byteLength + ' bytes; imports ' + JSON.stringify(entry.imports));
}

await packageComponent('notes', await compile('notes', 'guest/notes.js', 'wit/notes.wit', 'notes'));
await packageComponent('adversary', await compile('adversary', 'tests/fixtures/adversary.js', 'wit/notes.wit', 'notes'), true);
await packageComponent('network', await compile('network', 'tests/fixtures/network.js', 'tests/fixtures/network.wit', 'forbidden'), true);
const startup = await componentNew(await componentEmbed({
  binary: await parse(await readFile(join(root, 'tests/fixtures/startup.wat'), 'utf8')),
  witSource: await readFile(join(root, 'wit/notes.wit'), 'utf8'),
  world: 'notes', stringEncoding: 'utf8',
}));
await packageComponent('startup', startup, true);

// Exercise the actual compiled notes guest before publishing the build catalog.
const { instantiate } = await import(pathToFileURL(join(generated, 'notes/notes.js')).href);
let stored;
let reply;
const output = [];
const guest = await instantiate(async (name) =>
  WebAssembly.compile(await readFile(join(generated, 'notes', name))), {
  'washe:farnsworthbox/store': {
    get: (id) => { reply = [id, stored, undefined]; },
    put: (id, value) => { stored = value; reply = [id, undefined, undefined]; },
  },
  'washe:farnsworthbox/output': { write: (text) => output.push(text) },
});
guest.run(1, 'put', 'hello');
guest.storeResult(...reply);
guest.run(2, 'get', '');
guest.storeResult(...reply);
assert.deepEqual(output, ['Saved.', 'hello']);
await writeFile(join(generated, 'catalog.json'), JSON.stringify(catalog, null, 2) + '\n');
console.log('Compiled notes put/get passed; catalog ready.');
