// Trusted test-only probe: checks the Worker response policy separately from
// the absence of browser globals in the untrusted QuickJS guest.
const blocked = async (action) => {
  try { await action(); return false; }
  catch { return true; }
};
self.onmessage = async ({ data }) => {
  if (data === 'child') { postMessage('ran'); return; }
  const results = {
    sameOriginFetch: await blocked(() => fetch('/catalog.json')),
    crossOriginFetch: await blocked(() => fetch('https://example.com/')),
    stringEvaluation: await blocked(() => new Function('return 1')()),
    childWorker: await blocked(() => new Promise((resolve, reject) => {
      const worker = new Worker('/tests/csp-worker.js', { type: 'module' });
      worker.onerror = (event) => { event.preventDefault(); worker.terminate(); reject(new Error('blocked')); };
      worker.onmessage = () => { worker.terminate(); resolve(); };
      worker.postMessage('child');
    })),
    wasmCompilation: !await blocked(() => WebAssembly.compile(new Uint8Array([0,97,115,109,1,0,0,0]))),
    // These APIs remain present in the trusted native Worker realm.
    nativeFetch: typeof fetch,
    nativeIndexedDB: typeof indexedDB,
    nativeBroadcastChannel: typeof BroadcastChannel,
  };
  postMessage(results);
};
