import { LIMITS, bytesOf, check, checkText, validId } from '/src/policy.js';

// Trusted adapter. Guest code executes only inside the component's core Wasm.
let port;
let guest;
let active = false;
let job;
let fault;
const guarded = (operation) => (...args) => {
  try { return operation(...args); }
  catch (error) { fault = error.message; throw error; }
};

function effect() {
  check(active && job, 'Guest effect refused before activation');
}
function storeCall(op, id, value) {
  effect();
  check(validId(id) && !job.seen.has(id), 'Invalid or duplicate request ID');
  check(job.pending.size < LIMITS.pendingCalls && job.seen.size < LIMITS.callsPerCommand,
    'Outstanding call budget exceeded');
  if (op === 'store.put') checkText(value, LIMITS.storeBytes);
  job.seen.add(id);
  job.pending.add(id);
  const message = { type: 'call', command: job.id, op, id };
  if (op === 'store.put') message.value = value;
  port.postMessage(message);
}
function output(text) {
  effect();
  checkText(text);
  job.outputs++;
  job.bytes += bytesOf(text);
  check(job.outputs <= LIMITS.outputMessages && job.bytes <= LIMITS.outputBytes, 'Output budget exceeded');
  port.postMessage({ type: 'output', command: job.id, text });
}
function finish() {
  if (job?.pending.size === 0) {
    port.postMessage({ type: 'done', command: job.id });
    job = undefined;
  }
}
function receive({ data }) {
  fault = undefined;
  try {
    if (data.type === 'activate') {
      check(guest && !active, 'Invalid activation');
      active = true;
      port.postMessage({ type: 'active' });
    } else if (data.type === 'invoke') {
      check(active && !job && validId(data.command), 'Invalid invocation');
      checkText(data.text);
      job = { id: data.command, pending: new Set(), seen: new Set(), outputs: 0, bytes: 0 };
      guest.run(data.command, data.verb, data.text);
      finish();
    } else if (data.type === 'reply') {
      check(job?.id === data.command && job.pending.has(data.id), 'Unexpected broker reply');
      job.pending.delete(data.id);
      guest.storeResult(data.id, data.value, data.error);
      if (data.error) {
        port.postMessage({ type: 'failed', command: job.id, message: data.error, fatal: false });
        job = undefined;
        return;
      }
      finish();
    } else throw new Error('Unknown host message');
  } catch (error) {
    port.postMessage({ type: 'failed', command: job?.id, message: String(fault || error.message).slice(0, 512), fatal: true });
    job = undefined;
  }
}

self.onmessage = async ({ data }) => {
  self.onmessage = null;
  port = data.port;
  port.onmessage = receive;
  const cores = new Map(data.cores.map(({ name, bytes }) => [name, bytes]));
  let url;
  try {
    url = URL.createObjectURL(new Blob([data.glue], { type: 'text/javascript' }));
    const { instantiate } = await import(url);
    guest = await instantiate((name) => {
      check(cores.has(name), 'Unknown core module');
      return WebAssembly.compile(cores.get(name));
    }, {
      'washe:farnsworthbox/store': {
        get: guarded((id) => storeCall('store.get', id)),
        put: guarded((id, value) => storeCall('store.put', id, value)),
      },
      'washe:farnsworthbox/output': { write: guarded(output) },
    });
    port.postMessage({ type: 'ready' });
  } catch (error) {
    port.postMessage({ type: 'startup-error', message: String(fault || error.message).slice(0, 512) });
  } finally {
    if (url) URL.revokeObjectURL(url);
  }
};
