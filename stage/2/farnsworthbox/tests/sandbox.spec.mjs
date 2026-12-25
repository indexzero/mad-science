import { test, expect } from '@playwright/test';

async function open(page) {
  await page.goto('/');
  await page.evaluate(async () => {
    await customElements.whenDefined('washe-sandbox');
    await Promise.all([...document.querySelectorAll('washe-sandbox')].map((element) => element.ready));
  });
}
async function add(page, { id = 'probe', src = './notes.component.wasm', access = 'read-write' } = {}) {
  return page.evaluate(async ({ id, src, access }) => {
    const element = document.createElement('washe-sandbox');
    element.id = id;
    element.setAttribute('src', src);
    element.setAttribute('posture', 'confined');
    element.innerHTML = '<washe-store name="notes" access="' + access + '"></washe-store><washe-output target="shell"></washe-output>';
    element.testOutput = [];
    element.addEventListener('washe-output', (event) => element.testOutput.push(event.detail.text));
    document.body.append(element);
    try { await element.ready; return { state: element.state }; }
    catch (error) { return { state: element.state, error: error.message }; }
  }, { id, src, access });
}
async function run(page, id, verb, text = '') {
  return page.evaluate(async ({ id, verb, text }) => {
    const element = document.getElementById(id);
    try { await element.run(verb, text); return { state: element.state, output: element.testOutput }; }
    catch (error) { return { state: element.state, output: element.testOutput, error: error.message }; }
  }, { id, verb, text });
}
test.beforeEach(async ({ page }) => { await open(page); });

test('the exact declaration runs put/get through the real component and shell', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.locator('#note-a').fill('hello <b>from a component</b>');
  await page.locator('#panel-a [data-command="put"]').click();
  await expect(page.locator('#shell')).toContainText('Saved.');
  await page.locator('#panel-a [data-command="get"]').click();
  await expect(page.locator('#shell')).toContainText('hello <b>from a component</b>');
  expect(await page.locator('#shell b').count()).toBe(0);
  expect(errors).toEqual([]);
  expect(await page.evaluate(() => document.querySelector('#sandbox-a').grants.artifact.imports))
    .toEqual(['washe:farnsworthbox/output', 'washe:farnsworthbox/store']);
});

test('identical component URLs and mount names do not share store authority', async ({ page }) => {
  await run(page, 'sandbox-a', 'put', 'private A');
  await run(page, 'sandbox-b', 'get');
  await expect(page.locator('#shell')).toContainText('(empty)');
  await run(page, 'sandbox-b', 'put', 'private B');
  await run(page, 'sandbox-a', 'get');
  await run(page, 'sandbox-b', 'get');
  const lines = await page.locator('#shell p').allTextContents();
  expect(lines.slice(-2)).toEqual(['Aprivate A', 'Bprivate B']);
});

test('read-only storage denies writes without poisoning subsequent reads', async ({ page }) => {
  expect((await add(page, { access: 'read' })).state).toBe('active');
  const denied = await run(page, 'probe', 'put', 'cannot save');
  expect(denied.error).toMatch(/read-only/);
  expect(denied.state).toBe('active');
  expect(denied.output).toEqual(['Refused: Store is read-only']);
  expect((await run(page, 'probe', 'get')).output.at(-1)).toBe('(empty)');
});

test('invalid or incomplete declarations are refused before artifact fetch', async ({ page }) => {
  const requests = [];
  page.on('request', (request) => requests.push(request.url()));
  const refused = await page.evaluate(async () => {
    const good = '<washe-store name="notes" access="read-write"></washe-store><washe-output target="shell"></washe-output>';
    const variants = [
      ['', 'confined'],
      ['<washe-store name="notes" access="read-write"></washe-store>', 'confined'],
      [good + '<washe-store name="notes" access="read"></washe-store>', 'confined'],
      [good + '<washe-network></washe-network>', 'confined'],
      [good.replace('name="notes"', 'name="other"'), 'confined'],
      [good.replace('target="shell"', 'target="document"'), 'confined'],
      [good.replace('access="read-write"', 'access="admin"'), 'confined'],
      [good, 'unrestricted'],
      [good.replace('name="notes"', 'name="notes" allow="network"'), 'confined'],
    ];
    const results = [];
    for (const [children, posture] of variants) {
      const element = document.createElement('washe-sandbox');
      element.setAttribute('src', './notes.component.wasm');
      element.setAttribute('posture', posture);
      element.innerHTML = children;
      document.body.append(element);
      try { await element.ready; results.push('ADMITTED'); }
      catch { results.push(element.state); }
      element.remove();
    }
    return results;
  });
  expect(refused).toEqual(Array(9).fill('refused'));
  expect(requests).toEqual([]);
});

test('a compiled network import is refused even when the artifact is in the host catalog', async ({ page }) => {
  const requests = [];
  page.on('request', (request) => requests.push(request.url()));
  const result = await add(page, { src: './network.component.wasm' });
  expect(result.state).toBe('refused');
  expect(result.error).toMatch(/imports are not permitted/);
  expect(requests).toEqual([]);
});

for (const target of ['component', 'glue', 'core']) {
  test('modified ' + target + ' bytes fail integrity before execution', async ({ page }) => {
    const pattern = target === 'component' ? '**/notes.component.wasm' :
      target === 'glue' ? '**/artifacts/notes/notes.js' : '**/artifacts/notes/notes.core.wasm';
    await page.route(pattern, async (route) => {
      const response = await route.fetch();
      const body = Buffer.from(await response.body());
      body[body.length - 1] ^= 1;
      await route.fulfill({ response, body });
    });
    const result = await add(page);
    expect(result.state).toBe('refused');
    expect(result.error).toMatch(/integrity mismatch/);
  });
}

test('removal cancels a pending write, and reinsertion never revives an old handle', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const element = document.querySelector('#sandbox-a');
    const mount = element.parentNode;
    const handle = element.handle;
    const output = [];
    element.addEventListener('washe-output', (event) => output.push(event.detail.text));
    element.addEventListener('washe-request', () => element.remove(), { once: true });
    const pendingError = await handle.run('put', 'too late').then(() => 'accepted', (error) => error.message);
    const state = element.state;
    mount.append(element);
    await element.ready;
    const oldError = await handle.run('get').then(() => 'accepted', (error) => error.message);
    await element.run('get');
    return { pendingError, state, oldError, output, fresh: element.state };
  });
  expect(result.pendingError).toMatch(/removed/i);
  expect(result.state).toBe('disposed');
  expect(result.oldError).toMatch(/inactive|revoked/);
  expect(result.output).toEqual(['(empty)']);
  expect(result.fresh).toBe('active');
});

test('changing grants revokes immediately and requires a fresh admission', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const element = document.querySelector('#sandbox-a');
    const old = element.handle;
    element.querySelector('washe-store').setAttribute('access', 'read');
    const immediate = await old.run('put', 'too late').then(() => 'accepted', (error) => error.message);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const state = element.state;
    await element.restart();
    const denied = await element.run('put', 'still forbidden').then(() => 'accepted', (error) => error.message);
    const access = element.grants.store.access;
    // A caller can edit and explicitly restart in the same JavaScript task.
    element.querySelector('washe-store').setAttribute('access', 'read-write');
    await element.restart();
    await element.run('put', 'fresh grant');
    return { immediate, state, denied, active: element.state, access };
  });
  expect(result.immediate).toMatch(/inactive|revoked/);
  expect(result.state).toBe('revoked');
  expect(result.denied).toMatch(/read-only/);
  expect(result.active).toBe('active');
  expect(result.access).toBe('read');
});

test('removal discards output already queued on the old MessagePort', async ({ page }) => {
  expect((await add(page, { src: './adversary.component.wasm' })).state).toBe('active');
  const result = await page.evaluate(async () => {
    const element = document.getElementById('probe');
    element.addEventListener('washe-output', () => element.remove(), { once: true });
    const error = await element.run('flood').then(() => 'accepted', (failure) => failure.message);
    // Let the closed port's queued tasks and any stale broker replies run.
    await new Promise((resolve) => setTimeout(resolve, 80));
    return { error, output: element.testOutput, state: element.state };
  });
  expect(result.error).toMatch(/removed/i);
  expect(result.output).toEqual(['flood']);
  expect(result.state).toBe('disposed');
});

test('a startup function cannot exercise imports before activation', async ({ page }) => {
  const result = await add(page, { src: './startup.component.wasm' });
  expect(result.state).toBe('failed');
  expect(result.error).toMatch(/before activation/);
  expect(await page.evaluate(() => document.querySelector('#probe').testOutput)).toEqual([]);
});

test('the compiled guest has no ambient browser or transport globals', async ({ page }) => {
  expect((await add(page, { src: './adversary.component.wasm' })).state).toBe('active');
  const result = await run(page, 'probe', 'globals');
  expect(JSON.parse(result.output[0])).toEqual({
    fetch: 'undefined', indexedDB: 'undefined', postMessage: 'undefined',
    document: 'undefined', BroadcastChannel: 'undefined',
  });
});

for (const [verb, reason] of [
  ['oversize', /Text limit/], ['flood', /Output budget/],
  ['pending', /Outstanding call budget/], ['duplicate', /duplicate request ID/],
]) {
  test('the ' + verb + ' guest is revoked within its enforced budget', async ({ page }) => {
    const admission = await add(page, { src: './adversary.component.wasm' });
    expect(admission, admission.error).toEqual({ state: 'active' });
    const result = await run(page, 'probe', verb);
    expect(result.state).toBe('revoked');
    expect(result.error).toMatch(reason);
    expect(result.output.length).toBeLessThanOrEqual(64);
    expect((await run(page, 'sandbox-b', 'get')).state).toBe('active');
  });
}

test('the host watchdog terminates a spinning guest while another sandbox stays responsive', async ({ page }) => {
  await add(page, { src: './adversary.component.wasm' });
  const start = Date.now();
  const pending = run(page, 'probe', 'spin');
  expect((await run(page, 'sandbox-b', 'get')).state).toBe('active');
  const result = await pending;
  expect(result.state).toBe('revoked');
  expect(result.error).toMatch(/deadline/);
  expect(Date.now() - start).toBeLessThan(8_000);
});

test('Worker CSP blocks network and JS evaluation while permitting Wasm', async ({ page, request }) => {
  const [documentResponse, workerResponse] = await Promise.all([request.get('/'), request.get('/worker.js')]);
  expect(documentResponse.headers()['content-security-policy']).toContain("script-src 'self'");
  expect(documentResponse.headers()['content-security-policy']).not.toContain('wasm-unsafe-eval');
  expect(workerResponse.headers()['content-security-policy']).toContain("connect-src 'none'");
  const probe = await page.evaluate(() => new Promise((resolve, reject) => {
    const worker = new Worker('/tests/csp-worker.js', { type: 'module' });
    const timer = setTimeout(() => { worker.terminate(); reject(new Error('CSP probe timed out')); }, 5_000);
    worker.onmessage = (event) => { clearTimeout(timer); worker.terminate(); resolve(event.data); };
    worker.onerror = (event) => { clearTimeout(timer); worker.terminate(); reject(new Error(event.message)); };
    worker.postMessage('probe');
  }));
  expect(probe).toEqual({
    sameOriginFetch: true, crossOriginFetch: true, stringEvaluation: true,
    childWorker: true, wasmCompilation: true, nativeFetch: 'function',
    nativeIndexedDB: 'object', nativeBroadcastChannel: 'function',
  });
});

test('the demo fits narrow screens and its removal controls re-admit a fresh instance', async ({ page }, testInfo) => {
  await run(page, 'sandbox-a', 'put', 'A little room for an idea.');
  await run(page, 'sandbox-a', 'get');
  await run(page, 'sandbox-b', 'get');
  await page.screenshot({ path: testInfo.outputPath('desktop.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.locator('#panel-a [data-action="toggle"]').click();
  await expect(page.locator('#panel-a .state')).toHaveText('disposed');
  await page.locator('#panel-a [data-action="toggle"]').click();
  await expect(page.locator('#panel-a .state')).toHaveText('active');
  await page.screenshot({ path: testInfo.outputPath('mobile.png'), fullPage: true });
});
