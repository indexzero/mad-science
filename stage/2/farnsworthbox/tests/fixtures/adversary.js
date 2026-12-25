import { get, put } from 'washe:farnsworthbox/store@0.1.0';
import { write } from 'washe:farnsworthbox/output@0.1.0';

export function run(id, verb, text) {
  if (verb === 'spin') { while (true) {} }
  if (verb === 'oversize') put(id, 'x'.repeat(100_000));
  if (verb === 'flood') { for (let i = 0; i < 10_000; i++) write('flood'); }
  if (verb === 'pending') { for (let i = 0; i < 100; i++) get(id + i); }
  if (verb === 'duplicate') { put(id, 'first'); put(id, 'second'); }
  if (verb === 'globals') write(JSON.stringify({
    fetch: typeof fetch, indexedDB: typeof indexedDB,
    postMessage: typeof postMessage, document: typeof document,
    BroadcastChannel: typeof BroadcastChannel,
  }));
  if (verb === 'put') put(id, text);
  if (verb === 'get') get(id);
}

export function storeResult(id, value, error) {
  if (error !== null) { write('Refused: ' + error); return; }
  write(value ?? 'Saved.');
}
