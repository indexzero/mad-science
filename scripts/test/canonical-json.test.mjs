import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';

import { canonicalJson } from '../lib/canonical-json.mjs';
import { canonicalHash, isSha256Hex, sha256Hex } from '../lib/hash.mjs';

test('canonicalJson sorts object keys at every depth', () => {
  const value = { b: 1, a: { d: [{ z: 1, y: 2 }], c: null }, aa: true };
  assert.equal(canonicalJson(value), '{"a":{"c":null,"d":[{"y":2,"z":1}]},"aa":true,"b":1}');
});

test('canonicalJson writes no insignificant whitespace', () => {
  const text = canonicalJson({ list: [1, 2, { k: 'v w' }], nested: { deep: { deeper: [] } } });
  assert.equal(text, '{"list":[1,2,{"k":"v w"}],"nested":{"deep":{"deeper":[]}}}');
  // The only space is the one inside the string value.
  assert.equal(text.replace('"v w"', '').search(/\s/), -1);
});

test('canonicalJson keeps array order, because order is data', () => {
  assert.equal(canonicalJson([3, 1, 2]), '[3,1,2]');
  assert.notEqual(canonicalJson({ rules: ['a', 'b'] }), canonicalJson({ rules: ['b', 'a'] }));
});

test('canonicalJson gives one text for equal data in any key order or spacing', () => {
  const first = JSON.parse('{ "scope": { "scheme": "http", "host": "127.0.0.1", "port": 41731 }, "id": "x" }');
  const second = JSON.parse('{"id":"x","scope":{"port":41731,"host":"127.0.0.1","scheme":"http"}}');
  assert.equal(canonicalJson(first), canonicalJson(second));
  assert.equal(canonicalHash(first), canonicalHash(second));
});

test('canonicalJson orders keys by code unit, not by locale', () => {
  // Upper case sorts before lower case, and non-ASCII after ASCII.
  assert.equal(canonicalJson({ a: 1, B: 2, é: 3, _: 4, 10: 5, 9: 6 }), '{"10":5,"9":6,"B":2,"_":4,"a":1,"é":3}');
});

test('canonicalJson writes scalars the way JSON.stringify does', () => {
  assert.equal(canonicalJson(null), 'null');
  assert.equal(canonicalJson(true), 'true');
  assert.equal(canonicalJson(false), 'false');
  assert.equal(canonicalJson(0), '0');
  assert.equal(canonicalJson(-0), '0');
  assert.equal(canonicalJson(1.5), '1.5');
  assert.equal(canonicalJson(1e21), '1e+21');
  assert.equal(canonicalJson('quote " slash \\ newline \n tab \t'), '"quote \\" slash \\\\ newline \\n tab \\t"');
  assert.equal(canonicalJson({}), '{}');
  assert.equal(canonicalJson([]), '[]');
});

test('canonicalJson leaves non-ASCII text unescaped, and the hash is over UTF-8', () => {
  const value = { label: 'Singles – einzeln' };
  const text = canonicalJson(value);
  assert.equal(text, '{"label":"Singles – einzeln"}');
  const expected = createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
  assert.equal(canonicalHash(value), expected);
  // The en dash is three bytes in UTF-8, so a UTF-16 or Latin-1 hash differs.
  assert.notEqual(canonicalHash(value), createHash('sha256').update(Buffer.from(text, 'latin1')).digest('hex'));
});

test('canonicalJson refuses values JSON cannot hold', () => {
  assert.throws(() => canonicalJson(undefined), TypeError);
  assert.throws(() => canonicalJson({ a: undefined }), /\$\.a/);
  assert.throws(() => canonicalJson([() => 1]), /\$\[0\]/);
  assert.throws(() => canonicalJson(Number.NaN), /finite/);
  assert.throws(() => canonicalJson({ n: Infinity }), /finite/);
  assert.throws(() => canonicalJson(10n), TypeError);
  assert.throws(() => canonicalJson(new Date(0)), /plain object/);
  assert.throws(() => canonicalJson(new Map()), /plain object/);
});

test('sha256Hex matches the published SHA-256 test vectors', () => {
  assert.equal(sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(sha256Hex(Buffer.from('abc')), sha256Hex('abc'));
});

test('canonicalHash of a known value is stable', () => {
  // sha256 of the 7 bytes {"a":1}
  assert.equal(canonicalHash({ a: 1 }), sha256Hex('{"a":1}'));
  assert.equal(canonicalHash({ a: 1 }), '015abd7f5cc57a2dd94b7590f04ad8084273905ee33ec5cebeae62276a97f862');
});

test('isSha256Hex accepts only 64 lowercase hex digits', () => {
  assert.equal(isSha256Hex('a'.repeat(64)), true);
  assert.equal(isSha256Hex('A'.repeat(64)), false);
  assert.equal(isSha256Hex('a'.repeat(63)), false);
  assert.equal(isSha256Hex('g'.repeat(64)), false);
  assert.equal(isSha256Hex(undefined), false);
});
