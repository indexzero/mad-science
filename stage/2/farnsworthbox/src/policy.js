export const IMPORTS = Object.freeze([
  'washe:farnsworthbox/output',
  'washe:farnsworthbox/store',
]);

export const LIMITS = Object.freeze({
  startupMs: 8_000,
  commandMs: 1_500,
  textBytes: 16_384,
  storeBytes: 16_384,
  outputBytes: 32_768,
  outputMessages: 64,
  pendingCalls: 8,
  callsPerCommand: 16,
});

export const bytesOf = (value) => new TextEncoder().encode(value).byteLength;
export const validId = (value) => Number.isInteger(value) && value > 0 && value <= 0xffffffff;
export const check = (condition, message) => { if (!condition) throw new Error(message); };

export function checkShape(value, required, optional = []) {
  check(value !== null && typeof value === 'object' && !Array.isArray(value), 'Invalid message');
  check(required.every((key) => Object.hasOwn(value, key)), 'Missing message field');
  check(Object.keys(value).every((key) => required.includes(key) || optional.includes(key)),
    'Unknown message field (instance identity comes from the port)');
}

export function checkText(text, max = LIMITS.textBytes) {
  check(typeof text === 'string', 'Expected text');
  check(text.length <= max && bytesOf(text) <= max, 'Text limit exceeded');
}

export function admit(declaration, catalog, baseURL, policy = {}) {
  const allowedArtifacts = policy.artifacts ?? ['notes'];
  check(declaration.posture === 'confined', 'Unsupported posture: ' + declaration.posture);
  const url = new URL(declaration.src, baseURL);
  check(url.origin === new URL(baseURL).origin && !url.search && !url.hash,
    'Source must be a catalog artifact on this origin');
  const artifact = catalog.artifacts.find((entry) => new URL(entry.url, baseURL).href === url.href);
  check(artifact && allowedArtifacts.includes(artifact.id), 'Artifact is not admitted by host policy');
  check(artifact.imports.length === IMPORTS.length &&
    IMPORTS.every((name) => artifact.imports.includes(name)), 'Component imports are not permitted');
  check(['run', 'storeResult'].every((name) =>
    artifact.exports.some(([key, kind]) => key === name && kind === 'function')), 'Component contract mismatch');
  check(declaration.stores.length === 1, 'Declare exactly one store');
  check(declaration.outputs.length === 1, 'Declare exactly one output');
  const store = declaration.stores[0];
  const output = declaration.outputs[0];
  check(store.name === 'notes', 'Host policy permits only the notes mount');
  check(['read', 'read-write'].includes(store.access), 'Unsupported store access');
  check(!policy.readOnly || store.access === 'read', 'Host policy requires read-only storage');
  check(output.target === 'shell', 'Host policy permits only shell output');
  return Object.freeze({
    artifact, src: url.href, posture: 'confined',
    store: Object.freeze({ ...store }),
    output: Object.freeze({ ...output }),
  });
}
