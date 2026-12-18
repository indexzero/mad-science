import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { canonicalJson } from './canonical-json.mjs';

/** SHA-256 of bytes, or of a string's UTF-8 encoding, as lowercase hex. */
export function sha256Hex(data) {
  const hash = createHash('sha256');
  if (typeof data === 'string') hash.update(data, 'utf8');
  else hash.update(data);
  return hash.digest('hex');
}

/** SHA-256 of a file's exact bytes, as lowercase hex. */
export function sha256File(file) {
  return sha256Hex(readFileSync(file));
}

/** SHA-256 of a value's canonical JSON text, as lowercase hex. */
export function canonicalHash(value) {
  return sha256Hex(canonicalJson(value));
}

export function isSha256Hex(value) {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}
