import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { admit, IMPORTS } from '../../src/policy.js';

const origin = 'http://127.0.0.1:8791/';
const catalog = JSON.parse(await readFile(new URL('../../generated/catalog.json', import.meta.url)));
const declaration = () => ({ src: './notes.component.wasm', posture: 'confined',
  stores: [{ name: 'notes', access: 'read-write' }], outputs: [{ target: 'shell' }] });

test('the compiled component and every executable derivative match the trusted catalog', async () => {
  for (const artifact of catalog.artifacts) {
    const bytes = await readFile(new URL('../../generated/' + artifact.id + '.component.wasm', import.meta.url));
    assert.deepEqual([...bytes.subarray(0, 8)], [0, 97, 115, 109, 13, 0, 1, 0]);
    assert.equal(bytes.length, artifact.size);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), artifact.sha256);
    for (const file of artifact.files) {
      const derived = await readFile(new URL('../../generated/' + artifact.id + '/' + file.name, import.meta.url));
      assert.equal(derived.length, file.size);
      assert.equal(createHash('sha256').update(derived).digest('hex'), file.sha256);
    }
  }
  assert.deepEqual(catalog.artifacts.find((item) => item.id === 'notes').imports, IMPORTS);
  assert.deepEqual(catalog.artifacts.find((item) => item.id === 'network').imports,
    ['washe:farnsworthbox/network']);
});

test('host policy admits the exact declaration and can further restrict it', () => {
  const plan = admit(declaration(), catalog, origin);
  assert.equal(plan.store.access, 'read-write');
  assert.throws(() => admit(declaration(), catalog, origin, { readOnly: true }), /Host policy requires/);
  const read = declaration();
  read.stores[0].access = 'read';
  assert.equal(admit(read, catalog, origin, { readOnly: true }).store.access, 'read');
  assert.throws(() => admit(read, catalog, origin, { artifacts: [] }), /not admitted/);
});

test('missing, duplicate, unknown, and remote grants fail closed', () => {
  const cases = [
    (d) => { d.stores = []; }, (d) => { d.outputs = []; },
    (d) => { d.stores.push(d.stores[0]); }, (d) => { d.outputs.push(d.outputs[0]); },
    (d) => { d.stores[0].name = 'someone-else'; },
    (d) => { d.stores[0].access = 'all'; },
    (d) => { d.outputs[0].target = 'document'; },
    (d) => { d.posture = 'unrestricted'; },
    (d) => { d.src = 'https://example.com/notes.component.wasm'; },
    (d) => { d.src += '?override=1'; },
  ];
  for (const mutate of cases) {
    const d = declaration();
    mutate(d);
    assert.throws(() => admit(d, catalog, origin));
  }
});

test('allowlisting an artifact does not authorize its unexpected imports', () => {
  const d = declaration();
  d.src = '/network.component.wasm';
  assert.throws(() => admit(d, catalog, origin, { artifacts: ['network'] }), /imports are not permitted/);
});
