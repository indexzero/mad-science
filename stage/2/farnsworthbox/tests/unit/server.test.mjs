import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, WORKER_CSP, PAGE_CSP } from '../../src/server.mjs';

test('the normal demo serves only admitted build files and keeps test guests private', async () => {
  const server = await startServer({ port: 0 });
  const origin = 'http://127.0.0.1:' + server.address().port;
  try {
    const catalog = await (await fetch(origin + '/catalog.json')).json();
    assert.deepEqual(catalog.artifacts.map((entry) => entry.id), ['notes']);
    for (const path of ['/adversary.component.wasm', '/tests/csp-worker.js', '/src/server.mjs', '/package.json']) {
      assert.equal((await fetch(origin + path)).status, 404);
    }
    const worker = await fetch(origin + '/worker.js');
    assert.equal(worker.headers.get('content-security-policy'), WORKER_CSP);
    assert(!(await worker.text()).startsWith('import '));
    assert.equal((await fetch(origin)).headers.get('content-security-policy'), PAGE_CSP);
    assert.equal((await fetch(origin, { method: 'POST' })).status, 405);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
