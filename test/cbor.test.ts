import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CborError, decodeCbor } from '../src/index.ts';
import { Tag, cbor } from './helpers.ts';

const hex = (s: string) => Uint8Array.from(s.match(/../g) ?? [], (h) => parseInt(h, 16));

test('decodes the RFC 8949 examples for integers, strings and containers', () => {
  assert.equal(decodeCbor(hex('00')), 0);
  assert.equal(decodeCbor(hex('17')), 23);
  assert.equal(decodeCbor(hex('1818')), 24);
  assert.equal(decodeCbor(hex('1903e8')), 1000);
  assert.equal(decodeCbor(hex('1a000f4240')), 1000000);
  assert.equal(decodeCbor(hex('1b000000e8d4a51000')), 1000000000000);
  assert.equal(decodeCbor(hex('20')), -1);
  assert.equal(decodeCbor(hex('3903e7')), -1000);
  assert.equal(decodeCbor(hex('6449455446')), 'IETF');
  assert.equal(decodeCbor(hex('62c3bc')), 'ü');
  assert.deepEqual(decodeCbor(hex('4401020304')), Uint8Array.of(1, 2, 3, 4));
  assert.deepEqual(decodeCbor(hex('83010203')), [1, 2, 3]);
  assert.deepEqual(decodeCbor(hex('8301820203820405')), [1, [2, 3], [4, 5]]);
  assert.deepEqual(decodeCbor(hex('a26161016162820203')), { a: 1, b: [2, 3] });
  assert.deepEqual(decodeCbor(hex('a201020304')), { '1': 2, '3': 4 });
});

test('decodes simple values and floats', () => {
  assert.equal(decodeCbor(hex('f4')), false);
  assert.equal(decodeCbor(hex('f5')), true);
  assert.equal(decodeCbor(hex('f6')), null);
  assert.equal(decodeCbor(hex('f7')), undefined);
  assert.equal(decodeCbor(hex('f93c00')), 1);
  assert.equal(decodeCbor(hex('f93e00')), 1.5);
  assert.equal(decodeCbor(hex('f97c00')), Infinity);
  assert.equal(decodeCbor(hex('fa47c35000')), 100000);
  assert.equal(decodeCbor(hex('fb3ff199999999999a')), 1.1);
});

test('decodes indefinite-length strings, arrays and maps', () => {
  assert.equal(decodeCbor(hex('7f657374726561646d696e67ff')), 'streaming');
  assert.deepEqual(decodeCbor(hex('5f42010243030405ff')), Uint8Array.of(1, 2, 3, 4, 5));
  assert.deepEqual(decodeCbor(hex('9f018202039f0405ffff')), [1, [2, 3], [4, 5]]);
  assert.deepEqual(decodeCbor(hex('bf61610161629f0203ffff')), { a: 1, b: [2, 3] });
});

test('returns tags as { tag, value }', () => {
  assert.deepEqual(decodeCbor(hex('c074323031332d30332d32315432303a30343a30305a')), { tag: 0, value: '2013-03-21T20:04:00Z' });
  assert.deepEqual(decodeCbor(cbor(new Tag(18, [1, 'two']))), { tag: 18, value: [1, 'two'] });
});

test('reads a slice of a larger buffer and copies byte strings out of it', () => {
  const b = hex('ffff4401020304ffff');
  const out = decodeCbor(b, 2, 7);
  assert.deepEqual(out, Uint8Array.of(1, 2, 3, 4));
  b[3] = 9;
  assert.deepEqual(out, Uint8Array.of(1, 2, 3, 4));
});

test('throws CborError on truncated or hostile input instead of reading past the end', () => {
  assert.throws(() => decodeCbor(hex('')), CborError);
  assert.throws(() => decodeCbor(hex('19 03'.replace(/ /g, ''))), CborError);
  assert.throws(() => decodeCbor(hex('6449')), CborError);
  assert.throws(() => decodeCbor(hex('8301')), CborError);
  assert.throws(() => decodeCbor(hex('9f01')), CborError);
  assert.throws(() => decodeCbor(hex('9affffffff')), CborError, 'a huge declared array length is refused');
  assert.throws(() => decodeCbor(hex('81'.repeat(100) + '00')), CborError, 'nesting deeper than 64 levels is refused');
});
