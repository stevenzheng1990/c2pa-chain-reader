import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EXIF_LABELS, dmsToDecimal, exifDate, formatTag, gpsCoordinates, jpegFrame, parseTiff, qualityFromTable, readImageMetadata } from '../src/index.ts';
import { concat, jpeg, latin1, tiff } from './helpers.ts';

const PHOTO = (littleEndian: boolean) =>
  tiff({
    littleEndian,
    ifd0: { 0x010f: 'Example', 0x0110: 'Example Phone 9', 0x0112: 6, 0x0131: 'Phone OS 19.1', 0x0132: '2026:05:01 13:22:10' },
    exif: { 0x829a: [[1, 120]], 0x829d: [[18, 10]], 0x8827: 64, 0x9003: '2026:05:01 13:22:10', 0x9011: '-04:00', 0x9209: 16, 0x920a: [[686, 100]], 0x9286: concat(latin1('ASCII\0\0\0'), latin1('Screenshot')), 0xa434: 'Example back camera 6.86mm f/1.8' },
    gps: { 0x0001: 'N', 0x0002: [[43, 1], [39, 1], [1152, 100]], 0x0003: 'W', 0x0004: [[79, 1], [23, 1], [600, 100]], 0x0006: [[765, 10]] },
  });

for (const littleEndian of [true, false]) {
  test(`parses IFD0, Exif and GPS tags (${littleEndian ? 'little' : 'big'}-endian)`, () => {
    const exif = parseTiff(PHOTO(littleEndian), 0);
    assert.ok(exif);
    assert.equal(exif.littleEndian, littleEndian);
    assert.equal(exif.get('Make')?.value, 'Example');
    assert.equal(exif.get('Model')?.ifd, 'IFD0');
    assert.equal(exif.get('ISO')?.value, 64);
    assert.equal(exif.get('ISO')?.ifd, 'Exif');
    assert.deepEqual(exif.get('ExposureTime')?.value, [1, 120]);
    assert.equal(exif.get('GPSLatitudeRef')?.ifd, 'GPS');
    assert.deepEqual(exif.get('GPSLatitude')?.value, [[43, 1], [39, 1], [1152, 100]]);

    const show = (name: string) => {
      const tag = exif.get(name);
      assert.ok(tag, `${name} is present`);
      return formatTag(tag, exif);
    };
    assert.equal(show('ExposureTime'), '1/120 s');
    assert.equal(show('FNumber'), 'f/1.8');
    assert.equal(show('FocalLength'), '6.9 mm');
    assert.equal(show('Orientation'), 'Rotated 90° clockwise');
    assert.equal(show('DateTimeOriginal'), '2026-05-01 13:22:10');
    assert.equal(show('Flash'), 'Did not fire');
    assert.equal(show('UserComment'), 'Screenshot');
    assert.equal(show('LensModel'), 'Example back camera 6.86mm f/1.8');
    assert.equal(show('GPSLatitude'), '43.6532°');
    assert.equal(show('GPSLongitude'), '-79.385°');
    assert.equal(show('GPSAltitude'), '76.5 m above sea level');
    assert.equal(EXIF_LABELS.DateTimeOriginal, 'Taken');

    const gps = gpsCoordinates(exif);
    assert.ok(gps);
    assert.ok(Math.abs(gps.lat - 43.6532) < 1e-6);
    assert.ok(Math.abs(gps.lon + 79.385) < 1e-6);
  });
}

test('gpsCoordinates rejects missing, zeroed and out-of-range positions', () => {
  assert.equal(gpsCoordinates(undefined), undefined);
  assert.equal(gpsCoordinates(parseTiff(tiff({ ifd0: { 0x010f: 'Example' } }), 0) ?? undefined), undefined);
  const zero = parseTiff(tiff({ gps: { 0x0001: 'N', 0x0002: [[0, 1], [0, 1], [0, 1]], 0x0003: 'E', 0x0004: [[0, 1], [0, 1], [0, 1]] } }), 0);
  assert.equal(gpsCoordinates(zero ?? undefined), undefined);
  const far = parseTiff(tiff({ gps: { 0x0001: 'N', 0x0002: [[95, 1], [0, 1], [0, 1]], 0x0003: 'E', 0x0004: [[10, 1], [0, 1], [0, 1]] } }), 0);
  assert.equal(gpsCoordinates(far ?? undefined), undefined);
  assert.equal(dmsToDecimal([[10, 1], [30, 1]], 'S'), -10.5);
  assert.equal(dmsToDecimal('not a list', 'N'), undefined);
});

test('exifDate normalises EXIF timestamps and rejects empty ones', () => {
  assert.equal(exifDate('2024:05:01 13:22:10'), '2024-05-01 13:22:10');
  assert.equal(exifDate('2024-05-01T13:22'), '2024-05-01 13:22');
  assert.equal(exifDate('0000:00:00 00:00:00'), undefined);
  assert.equal(exifDate(42), undefined);
});

test('parseTiff refuses non-TIFF data and survives offsets that point outside the block', () => {
  assert.equal(parseTiff(latin1('not a tiff header'), 0), null);
  assert.equal(parseTiff(Uint8Array.of(0x49, 0x49, 0x2a), 0), null);
  const good = PHOTO(true);
  const truncated = good.subarray(0, 60);
  const exif = parseTiff(truncated, 0);
  assert.ok(exif === null || Array.isArray(exif.tags));
  // An IFD that points back at itself must not loop forever.
  const loop = good.slice();
  const count = loop[8] | (loop[9] << 8);
  const next = 8 + 2 + count * 12;
  loop.set([8, 0, 0, 0], next);
  assert.ok(parseTiff(loop, 0));
});

test('reads EXIF from a JPEG and exposes the frame size and quality estimate', async () => {
  const file = jpeg({ exif: PHOTO(false) });
  const meta = await readImageMetadata(file);
  assert.equal(meta.exif?.get('Make')?.value, 'Example');
  assert.ok(gpsCoordinates(meta.exif));
  const frame = jpegFrame(file);
  assert.equal(frame.width, 4);
  assert.equal(frame.height, 3);
  assert.equal(frame.progressive, false);
  assert.equal(frame.quality, meta.jpegQuality);
});

test('qualityFromTable maps the standard tables to their quality settings', () => {
  const std = [16, 11, 12, 14, 12, 10, 16, 14, 13, 14, 18, 17, 16, 19, 24, 40, 26, 24, 22, 22, 24, 49, 35, 37, 29, 40, 58, 51, 61, 60, 57, 51, 56, 55, 64, 72, 92, 78, 64, 68, 87, 69, 55, 56, 80, 109, 81, 87, 95, 98, 103, 104, 103, 62, 77, 113, 121, 112, 100, 120, 92, 101, 103, 99];
  assert.equal(qualityFromTable(std), 50);
  assert.equal(qualityFromTable(std.map((x) => Math.max(1, Math.round(x / 2.5)))), 80);
  assert.equal(qualityFromTable(new Array(64).fill(1)), 100);
});
