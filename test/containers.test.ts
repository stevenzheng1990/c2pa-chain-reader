import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { aiDeclarations, detectFormat, readContentCredentials, readImageMetadata } from '../src/index.ts';
import { EDITOR_LABEL, GENERATOR_LABEL, avif, be32, concat, generatorManifest, jpeg, latin1, le16, le32, manifestStore, png, pngChunk, pngText, pngXmp, resavedStore, tiff, utf8, vp8x, webp, xmpPacket } from './helpers.ts';

const AI_XMP = xmpPacket('<rdf:Description rdf:about="" xmlns:Iptc4xmpExt="http://iptc.org/std/Iptc4xmpExt/2008-02-29/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" Iptc4xmpExt:DigitalSourceType="http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia" xmp:CreatorTool="Example Tool 1.0"/>');
const CAMERA_EXIF = () => tiff({ ifd0: { 0x010f: 'Example', 0x0110: 'Example Phone 9', 0x0112: 6, 0x0131: 'Phone OS 19.1' }, exif: { 0x9003: '2026:05:01 13:22:10' } });

test('detects formats from their signatures', () => {
  assert.equal(detectFormat(jpeg()), 'JPEG');
  assert.equal(detectFormat(png()), 'PNG');
  assert.equal(detectFormat(webp(vp8x())), 'WebP');
  assert.equal(detectFormat(avif()), 'AVIF');
  assert.equal(detectFormat(concat(be32(24), latin1('ftypheic'), be32(0), latin1('mif1heic'))), 'HEIF');
  assert.equal(detectFormat(latin1('GIF89a')), 'GIF');
  assert.equal(detectFormat(tiff({})), 'TIFF');
  assert.equal(detectFormat(latin1('BM')), 'BMP');
  assert.equal(detectFormat(latin1('plain text')), 'Unknown');
  assert.equal(detectFormat(new Uint8Array(0)), 'Unknown');
});

test('JPEG: reads Content Credentials, EXIF, XMP, IPTC and the comment from one file', async () => {
  const file = jpeg({ exif: CAMERA_EXIF(), xmp: AI_XMP, iptc: [[80, 'A. Photographer'], [25, 'tree'], [25, 'winter'], [116, '© Example']], comment: 'made for a test', store: resavedStore() });
  const meta = await readImageMetadata(file);
  assert.equal(meta.format, 'JPEG');
  assert.equal(meta.size, file.length);
  assert.equal(meta.width, 4);
  assert.equal(meta.height, 3);
  assert.equal(typeof meta.jpegQuality, 'number');
  assert.equal(meta.progressive, false);
  assert.equal(meta.hasMetadata, true);

  assert.equal(meta.c2pa?.manifests, 2);
  assert.equal(meta.c2pa?.active?.label, EDITOR_LABEL);
  assert.equal(meta.c2pa?.earlier[0].label, GENERATOR_LABEL);

  assert.equal(meta.exif?.get('Model')?.value, 'Example Phone 9');
  assert.equal(meta.exif?.get('Orientation')?.value, 6);
  assert.equal(meta.exif?.get('DateTimeOriginal')?.value, '2026:05:01 13:22:10');

  assert.equal(meta.xmp?.props.get('xmp:CreatorTool'), 'Example Tool 1.0');
  assert.equal(meta.xmpPacket, AI_XMP);

  assert.deepEqual(meta.iptc, [
    { dataset: 80, label: 'By-line (creator)', value: 'A. Photographer' },
    { dataset: 25, label: 'Keywords', value: 'tree; winter' },
    { dataset: 116, label: 'Copyright notice', value: '© Example' },
  ]);
  assert.deepEqual(meta.photoshopResources, [0x0404]);
  assert.deepEqual(meta.jpegComments, ['made for a test']);

  assert.deepEqual(aiDeclarations(meta).map((d) => d.kind), ['iptc', 'c2pa']);
});

test('JPEG: notes Save for Web, multi-picture and Facebook markers', async () => {
  const seg = (marker: number, body: string) => concat([0xff, marker], [0, body.length + 2], latin1(body));
  const meta = await readImageMetadata(jpeg({ extra: [seg(0xec, 'Ducky\0\0\0'), seg(0xe2, 'MPF\0MM\0*'), seg(0xed, 'Photoshop 3.0\x008BIM\x04\x04\0\0\0\0\0\0FBMD0123')] }));
  assert.equal(meta.saveForWeb, true);
  assert.equal(meta.multiPicture, true);
  assert.equal(meta.facebookMarker, true);
  assert.equal(meta.c2pa, undefined);
});

test('PNG: reads the caBX store, text chunks, XMP, EXIF and tIME', async () => {
  const file = png(
    pngChunk('caBX', manifestStore(generatorManifest())),
    pngText('parameters', 'a lighthouse at dusk\nSteps: 30, Sampler: Euler a, CFG scale: 7, Seed: 1, Model: exampleCheckpoint_v2, Version: v1.9'),
    pngChunk('zTXt', latin1('Comment'), [0, 0], deflateSync(latin1('compressed note'))),
    pngXmp(AI_XMP),
    pngChunk('eXIf', CAMERA_EXIF()),
    pngChunk('tIME', [0x07, 0xea, 12, 24, 9, 5, 7]),
  );
  const meta = await readImageMetadata(file);
  assert.equal(meta.format, 'PNG');
  assert.equal(meta.width, 4);
  assert.equal(meta.height, 3);
  assert.equal(meta.c2pa?.active?.label, GENERATOR_LABEL);
  assert.equal(meta.pngText.length, 2);
  assert.equal(meta.pngText[0].key, 'parameters');
  assert.deepEqual(meta.pngText[1], { key: 'Comment', value: 'compressed note' });
  assert.equal(meta.xmp?.props.get('Iptc4xmpExt:DigitalSourceType'), 'http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia');
  assert.equal(meta.exif?.get('Make')?.value, 'Example');
  assert.equal(meta.pngTime, '2026-12-24 09:05:07 UTC');

  const found = aiDeclarations(meta);
  assert.deepEqual(found.map((d) => d.kind), ['iptc', 'c2pa', 'png-text']);
  const text = found[2];
  assert.ok(text.kind === 'png-text');
  assert.deepEqual(text.keys, ['parameters']);
  assert.equal(text.model, 'exampleCheckpoint_v2');
});

test('WebP: reads the C2PA, EXIF and XMP chunks and the canvas size', async () => {
  const meta = await readImageMetadata(webp(vp8x(), ['EXIF', CAMERA_EXIF()], ['XMP ', utf8(AI_XMP)], ['C2PA', resavedStore()]));
  assert.equal(meta.format, 'WebP');
  assert.equal(meta.width, 4);
  assert.equal(meta.height, 3);
  assert.equal(meta.c2pa?.manifests, 2);
  assert.equal(meta.exif?.get('Software')?.value, 'Phone OS 19.1');
  assert.equal(meta.xmp?.props.get('xmp:CreatorTool'), 'Example Tool 1.0');
});

test('AVIF, HEIF and unknown containers: scans for the store, EXIF and XMP', async () => {
  const meta = await readImageMetadata(avif(latin1('Exif\0\0'), CAMERA_EXIF(), utf8(AI_XMP), resavedStore()));
  assert.equal(meta.format, 'AVIF');
  assert.equal(meta.c2pa?.manifests, 2);
  assert.equal(meta.exif?.get('Model')?.value, 'Example Phone 9');
  assert.equal(meta.xmp?.props.get('xmp:CreatorTool'), 'Example Tool 1.0');

  const unknown = await readContentCredentials(concat(latin1('some other container '), resavedStore()));
  assert.equal(unknown?.active?.label, EDITOR_LABEL);
});

test('TIFF: reads the file itself as EXIF, and takes its size from the tags', async () => {
  const meta = await readImageMetadata(tiff({ ifd0: { 0x0100: 640, 0x0101: 480, 0x010f: 'Example' }, littleEndian: false }));
  assert.equal(meta.format, 'TIFF');
  assert.equal(meta.width, 640);
  assert.equal(meta.height, 480);
  assert.equal(meta.exif?.littleEndian, false);
});

test('GIF and BMP: reads the dimensions', async () => {
  const gif = await readImageMetadata(concat(latin1('GIF89a'), le16(320), le16(200), [0, 0, 0]));
  assert.deepEqual([gif.format, gif.width, gif.height], ['GIF', 320, 200]);
  const bmp = await readImageMetadata(concat(latin1('BM'), new Uint8Array(16), le32(100), le32(-50 >>> 0), new Uint8Array(8)));
  assert.deepEqual([bmp.format, bmp.width, bmp.height], ['BMP', 100, 50]);
});

test('accepts a Uint8Array, an ArrayBuffer or a Blob', async () => {
  const bytes = jpeg({ store: resavedStore() });
  const copy = bytes.slice();
  const fromBuffer = await readContentCredentials(copy.buffer);
  const fromBlob = await readContentCredentials(new Blob([copy]));
  const fromBytes = await readContentCredentials(bytes);
  assert.ok(fromBytes);
  assert.deepEqual(fromBuffer, fromBytes);
  assert.deepEqual(fromBlob, fromBytes);
});

test('reads a view into a larger buffer correctly', async () => {
  const file = jpeg({ exif: CAMERA_EXIF(), store: resavedStore() });
  const padded = concat(new Uint8Array(7), file, new Uint8Array(5));
  const view = padded.subarray(7, 7 + file.length);
  const meta = await readImageMetadata(view);
  assert.equal(meta.c2pa?.manifests, 2);
  assert.equal(meta.exif?.get('Model')?.value, 'Example Phone 9');
});

test('a file with nothing in it reports no metadata and no AI declarations', async () => {
  for (const file of [jpeg(), png(), webp(vp8x()), new Uint8Array(0)]) {
    const meta = await readImageMetadata(file);
    assert.equal(meta.hasMetadata, false);
    assert.equal(meta.c2pa, undefined);
    assert.equal(await readContentCredentials(file), undefined);
    assert.deepEqual(aiDeclarations(meta), []);
  }
});
