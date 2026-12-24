import assert from 'node:assert/strict';
import { test } from 'node:test';
import { aiDeclarations, readC2pa, readImageMetadata } from '../src/index.ts';
import { avif, jpeg, latin1, png, pngChunk, pngText, pngXmp, prng, resavedStore, tiff, utf8, vp8x, webp, xmpPacket } from './helpers.ts';

// Files reach this reader straight from a file picker, so damaged and hostile input must end in a
// partial result, never in an exception or a hang.

const XMP = xmpPacket('<rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmp:CreatorTool="Example Tool"/>');
const EXIF = () => tiff({ ifd0: { 0x010f: 'Example', 0x0112: 6 }, exif: { 0x9003: '2026:05:01 13:22:10', 0x829a: [[1, 120]] }, gps: { 0x0001: 'N', 0x0002: [[43, 1], [39, 1], [1152, 100]] } });

const samples: [string, Uint8Array][] = [
  ['JPEG', jpeg({ exif: EXIF(), xmp: XMP, iptc: [[80, 'A. Photographer']], comment: 'note', store: resavedStore(), chunk: 300 })],
  ['PNG', png(pngChunk('caBX', resavedStore()), pngText('parameters', 'Steps: 20, Sampler: Euler'), pngXmp(XMP), pngChunk('eXIf', EXIF()))],
  ['WebP', webp(vp8x(), ['EXIF', EXIF()], ['XMP ', utf8(XMP)], ['C2PA', resavedStore()])],
  ['AVIF', avif(latin1('Exif\0\0'), EXIF(), utf8(XMP), resavedStore())],
  ['TIFF', EXIF()],
];

const read = async (bytes: Uint8Array) => aiDeclarations(await readImageMetadata(bytes));

for (const [name, file] of samples) {
  test(`${name}: every truncation is read without throwing`, async () => {
    for (let n = 0; n < file.length; n++) await read(file.subarray(0, n));
  });

  test(`${name}: corrupted bytes are read without throwing`, async () => {
    const random = prng(file.length);
    for (let round = 0; round < 400; round++) {
      const copy = file.slice();
      const flips = 1 + Math.floor(random() * 8);
      for (let i = 0; i < flips; i++) copy[Math.floor(random() * copy.length)] = Math.floor(random() * 256);
      await read(copy);
    }
  });
}

test('a manifest store survives truncation and corruption on its own', () => {
  const store = resavedStore();
  for (let n = 0; n < store.length; n++) assert.doesNotThrow(() => readC2pa(store.subarray(0, n)));
  const random = prng(7);
  for (let round = 0; round < 2000; round++) {
    const copy = store.slice();
    for (let i = 0; i < 4; i++) copy[Math.floor(random() * copy.length)] = Math.floor(random() * 256);
    assert.doesNotThrow(() => readC2pa(copy));
  }
});

test('random bytes are read without throwing', async () => {
  const random = prng(2026);
  for (let round = 0; round < 300; round++) {
    const bytes = Uint8Array.from({ length: Math.floor(random() * 600) }, () => Math.floor(random() * 256));
    await read(bytes);
  }
  // Signatures followed by noise reach the container walkers rather than the fallback scan.
  for (const magic of [[0xff, 0xd8, 0xff], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], [...latin1('RIFF'), 0xff, 0xff, 0xff, 0x7f, ...latin1('WEBP')], [0x49, 0x49, 0x2a, 0], [0x4d, 0x4d, 0, 0x2a], [...latin1('BM')], [...latin1('GIF89a')]]) {
    for (let round = 0; round < 200; round++) {
      const noise = Array.from({ length: Math.floor(random() * 300) }, () => Math.floor(random() * 256));
      await read(Uint8Array.from([...magic, ...noise]));
    }
  }
});
