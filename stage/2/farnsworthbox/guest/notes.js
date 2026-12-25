import { get, put } from 'washe:farnsworthbox/store@0.1.0';
import { write } from 'washe:farnsworthbox/output@0.1.0';

const pending = new Map();

export function run(requestId, verb, text) {
  if (verb !== 'put' && verb !== 'get') throw new Error('Use put <text> or get');
  pending.set(requestId, verb);
  if (verb === 'put') put(requestId, text);
  else get(requestId);
}

export function storeResult(requestId, value, error) {
  const verb = pending.get(requestId);
  if (!verb) throw new Error('Unknown store reply');
  pending.delete(requestId);
  // componentize-qjs represents option::none as null inside the JS guest.
  if (error !== null) { write('Refused: ' + error); return; }
  write(verb === 'put' ? 'Saved.' : value ?? '(empty)');
}
