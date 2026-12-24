// EXIF / TIFF reader. Returns every readable tag with a human name and a formatted value.

import { ascii, u16be, u16le, u32be, u32le, utf16le, text } from './bytes.ts';

export type IfdName = 'IFD0' | 'Exif' | 'GPS' | 'IFD1' | 'Interop';
export interface ExifTag {
  ifd: IfdName;
  id: number;
  name: string;
  type: number;
  count: number;
  value: unknown;
}
export interface ExifResult {
  /** Every readable tag from IFD0, the Exif, GPS and Interop sub-IFDs, and IFD1 (the thumbnail). */
  tags: ExifTag[];
  /** Looks a tag up by name, ignoring the thumbnail's IFD1. */
  get: (name: string) => ExifTag | undefined;
  /** The embedded JPEG thumbnail, when there is one. */
  thumbnail?: Uint8Array;
  littleEndian: boolean;
}

const NAMES: Record<IfdName, Record<number, string>> = {
  IFD0: {
    0x0100: 'ImageWidth', 0x0101: 'ImageHeight', 0x0102: 'BitsPerSample', 0x0103: 'Compression', 0x0106: 'PhotometricInterpretation',
    0x010e: 'ImageDescription', 0x010f: 'Make', 0x0110: 'Model', 0x0112: 'Orientation', 0x0115: 'SamplesPerPixel',
    0x011a: 'XResolution', 0x011b: 'YResolution', 0x0128: 'ResolutionUnit', 0x0131: 'Software', 0x0132: 'DateTime',
    0x013b: 'Artist', 0x013c: 'HostComputer', 0x0213: 'YCbCrPositioning', 0x8298: 'Copyright', 0x4746: 'Rating',
    0x9c9b: 'XPTitle', 0x9c9c: 'XPComment', 0x9c9d: 'XPAuthor', 0x9c9e: 'XPKeywords', 0x9c9f: 'XPSubject',
    0xc612: 'DNGVersion', 0xc614: 'UniqueCameraModel', 0x8769: 'ExifIFD', 0x8825: 'GPSIFD', 0x02bc: 'ApplicationNotes',
    0x83bb: 'IPTC-NAA', 0x8773: 'ICCProfile', 0x927c: 'MakerNote', 0xa431: 'BodySerialNumber',
  },
  Exif: {
    0x829a: 'ExposureTime', 0x829d: 'FNumber', 0x8822: 'ExposureProgram', 0x8827: 'ISO', 0x8830: 'SensitivityType',
    0x9000: 'ExifVersion', 0x9003: 'DateTimeOriginal', 0x9004: 'CreateDate', 0x9010: 'OffsetTime', 0x9011: 'OffsetTimeOriginal',
    0x9012: 'OffsetTimeDigitized', 0x9101: 'ComponentsConfiguration', 0x9201: 'ShutterSpeedValue', 0x9202: 'ApertureValue',
    0x9203: 'BrightnessValue', 0x9204: 'ExposureCompensation', 0x9205: 'MaxApertureValue', 0x9206: 'SubjectDistance',
    0x9207: 'MeteringMode', 0x9208: 'LightSource', 0x9209: 'Flash', 0x920a: 'FocalLength', 0x9214: 'SubjectArea',
    0x927c: 'MakerNote', 0x9286: 'UserComment', 0x9290: 'SubSecTime', 0x9291: 'SubSecTimeOriginal', 0x9292: 'SubSecTimeDigitized',
    0xa000: 'FlashpixVersion', 0xa001: 'ColorSpace', 0xa002: 'PixelXDimension', 0xa003: 'PixelYDimension', 0xa005: 'InteropIFD',
    0xa20e: 'FocalPlaneXResolution', 0xa20f: 'FocalPlaneYResolution', 0xa210: 'FocalPlaneResolutionUnit',
    0xa217: 'SensingMethod', 0xa300: 'FileSource', 0xa301: 'SceneType', 0xa401: 'CustomRendered', 0xa402: 'ExposureMode',
    0xa403: 'WhiteBalance', 0xa404: 'DigitalZoomRatio', 0xa405: 'FocalLengthIn35mmFormat', 0xa406: 'SceneCaptureType',
    0xa407: 'GainControl', 0xa408: 'Contrast', 0xa409: 'Saturation', 0xa40a: 'Sharpness', 0xa40c: 'SubjectDistanceRange',
    0xa420: 'ImageUniqueID', 0xa430: 'CameraOwnerName', 0xa431: 'BodySerialNumber', 0xa432: 'LensSpecification',
    0xa433: 'LensMake', 0xa434: 'LensModel', 0xa435: 'LensSerialNumber', 0xa460: 'CompositeImage', 0x8832: 'RecommendedExposureIndex',
  },
  GPS: {
    0x00: 'GPSVersionID', 0x01: 'GPSLatitudeRef', 0x02: 'GPSLatitude', 0x03: 'GPSLongitudeRef', 0x04: 'GPSLongitude',
    0x05: 'GPSAltitudeRef', 0x06: 'GPSAltitude', 0x07: 'GPSTimeStamp', 0x08: 'GPSSatellites', 0x0c: 'GPSSpeedRef', 0x0d: 'GPSSpeed',
    0x0e: 'GPSTrackRef', 0x0f: 'GPSTrack', 0x10: 'GPSImgDirectionRef', 0x11: 'GPSImgDirection', 0x12: 'GPSMapDatum',
    0x17: 'GPSDestBearingRef', 0x18: 'GPSDestBearing', 0x1b: 'GPSProcessingMethod', 0x1d: 'GPSDateStamp', 0x1f: 'GPSHPositioningError',
  },
  IFD1: { 0x0103: 'ThumbnailCompression', 0x011a: 'XResolution', 0x011b: 'YResolution', 0x0128: 'ResolutionUnit', 0x0201: 'ThumbnailOffset', 0x0202: 'ThumbnailLength', 0x0100: 'ThumbnailWidth', 0x0101: 'ThumbnailHeight' },
  Interop: { 0x0001: 'InteropIndex', 0x0002: 'InteropVersion' },
};

/** Plain-English labels for the tag names in `ExifTag.name`. */
export const EXIF_LABELS: Record<string, string> = {
  ImageDescription: 'Description', Make: 'Camera make', Model: 'Camera model', Orientation: 'Orientation', Software: 'Software',
  DateTime: 'File modified (by camera or software)', Artist: 'Artist', HostComputer: 'Host computer', Copyright: 'Copyright',
  XPTitle: 'Title (Windows)', XPComment: 'Comment (Windows)', XPAuthor: 'Author (Windows)', XPKeywords: 'Keywords (Windows)', XPSubject: 'Subject (Windows)',
  ExposureTime: 'Shutter speed', FNumber: 'Aperture', ExposureProgram: 'Exposure program', ISO: 'ISO', ExifVersion: 'EXIF version',
  DateTimeOriginal: 'Taken', CreateDate: 'Digitised', OffsetTime: 'Time zone (modified)', OffsetTimeOriginal: 'Time zone (taken)',
  OffsetTimeDigitized: 'Time zone (digitised)', ExposureCompensation: 'Exposure compensation', MeteringMode: 'Metering mode',
  LightSource: 'Light source', Flash: 'Flash', FocalLength: 'Focal length', FocalLengthIn35mmFormat: 'Focal length (35 mm equivalent)',
  UserComment: 'User comment', ColorSpace: 'Colour space', PixelXDimension: 'Width (recorded)', PixelYDimension: 'Height (recorded)',
  ExposureMode: 'Exposure mode', WhiteBalance: 'White balance', DigitalZoomRatio: 'Digital zoom', SceneCaptureType: 'Scene type',
  ImageUniqueID: 'Image unique ID', CameraOwnerName: 'Camera owner', BodySerialNumber: 'Camera serial number', LensSpecification: 'Lens specification',
  LensMake: 'Lens make', LensModel: 'Lens', LensSerialNumber: 'Lens serial number', CompositeImage: 'Composite image',
  GPSLatitude: 'Latitude', GPSLongitude: 'Longitude', GPSAltitude: 'Altitude', GPSTimeStamp: 'GPS time (UTC)', GPSDateStamp: 'GPS date',
  GPSImgDirection: 'Camera direction', GPSSpeed: 'Speed', GPSHPositioningError: 'Position accuracy', GPSMapDatum: 'Map datum',
  GPSProcessingMethod: 'Positioning method', SubSecTimeOriginal: 'Sub-second (taken)', SensingMethod: 'Sensor type', SceneType: 'Scene',
  FileSource: 'File source', Contrast: 'Contrast', Saturation: 'Saturation', Sharpness: 'Sharpness', BrightnessValue: 'Brightness',
  ShutterSpeedValue: 'Shutter speed (APEX)', ApertureValue: 'Aperture (APEX)', MaxApertureValue: 'Max aperture', SubjectDistance: 'Subject distance',
  XResolution: 'Horizontal resolution', YResolution: 'Vertical resolution', ResolutionUnit: 'Resolution unit', Rating: 'Rating',
  ImageWidth: 'Width', ImageHeight: 'Height', DNGVersion: 'DNG version', UniqueCameraModel: 'Camera model (DNG)', MakerNote: 'Maker note',
  CustomRendered: 'Custom rendering', GainControl: 'Gain control', SensitivityType: 'Sensitivity type', RecommendedExposureIndex: 'Recommended exposure index',
  SubjectArea: 'Subject area', SubSecTime: 'Sub-second (modified)', SubSecTimeDigitized: 'Sub-second (digitised)', FlashpixVersion: 'FlashPix version',
  YCbCrPositioning: 'YCbCr positioning', GPSTrack: 'Direction of travel', GPSDestBearing: 'Bearing to subject', GPSSatellites: 'Satellites',
  FocalPlaneXResolution: 'Focal plane X resolution', FocalPlaneYResolution: 'Focal plane Y resolution', FocalPlaneResolutionUnit: 'Focal plane resolution unit',
  SubjectDistanceRange: 'Subject distance range', ThumbnailWidth: 'Thumbnail width', ThumbnailHeight: 'Thumbnail height', ThumbnailCompression: 'Thumbnail compression',
  BitsPerSample: 'Bits per sample', Compression: 'Compression', PhotometricInterpretation: 'Colour model', SamplesPerPixel: 'Samples per pixel',
};

const TYPE_SIZE: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 13: 4 };

/** Reads a TIFF structure (the body of an EXIF block, or a whole TIFF file) between `start` and `end`. */
export function parseTiff(b: Uint8Array, start: number, end = b.length): ExifResult | null {
  if (end - start < 8) return null;
  const le = b[start] === 0x49 && b[start + 1] === 0x49;
  const be = b[start] === 0x4d && b[start + 1] === 0x4d;
  if (!le && !be) return null;
  const r16 = (o: number) => (le ? u16le(b, start + o) : u16be(b, start + o));
  const r32 = (o: number) => (le ? u32le(b, start + o) : u32be(b, start + o));
  if (r16(2) !== 42) return null;
  const size = end - start;
  const tags: ExifTag[] = [];
  const seen = new Set<number>();
  let thumbOffset = 0;
  let thumbLength = 0;

  const readValue = (type: number, count: number, off: number): unknown => {
    const unit = TYPE_SIZE[type];
    if (!unit || off < 0 || off + unit * count > size) return undefined;
    const at = (i: number) => off + i * unit;
    switch (type) {
      case 2: {
        let s = ascii(b, start + off, start + off + count);
        const z = s.indexOf('\0');
        if (z >= 0) s = s.slice(0, z);
        const bytes = b.subarray(start + off, start + off + (z >= 0 ? z : count));
        return text(bytes).trim();
      }
      case 1:
      case 7:
        return b.slice(start + off, start + off + Math.min(count, 65536));
      case 6: {
        const out = [];
        for (let i = 0; i < Math.min(count, 1024); i++) out.push((b[start + off + i] << 24) >> 24);
        return count === 1 ? out[0] : out;
      }
      case 3:
      case 8: {
        const out = [];
        for (let i = 0; i < Math.min(count, 4096); i++) {
          const v = r16(at(i));
          out.push(type === 8 ? (v << 16) >> 16 : v);
        }
        return count === 1 ? out[0] : out;
      }
      case 4:
      case 9:
      case 13: {
        const out = [];
        for (let i = 0; i < Math.min(count, 4096); i++) {
          const v = r32(at(i));
          out.push(type === 9 ? v | 0 : v);
        }
        return count === 1 ? out[0] : out;
      }
      case 5:
      case 10: {
        const out: [number, number][] = [];
        for (let i = 0; i < Math.min(count, 1024); i++) {
          let n = r32(at(i));
          let d = r32(at(i) + 4);
          if (type === 10) {
            n |= 0;
            d |= 0;
          }
          out.push([n, d]);
        }
        return count === 1 ? out[0] : out;
      }
      case 11: {
        const dv = new DataView(b.buffer, b.byteOffset + start + off, 4 * count);
        const out = [];
        for (let i = 0; i < Math.min(count, 1024); i++) out.push(dv.getFloat32(i * 4, le));
        return count === 1 ? out[0] : out;
      }
      case 12: {
        const dv = new DataView(b.buffer, b.byteOffset + start + off, 8 * count);
        const out = [];
        for (let i = 0; i < Math.min(count, 1024); i++) out.push(dv.getFloat64(i * 8, le));
        return count === 1 ? out[0] : out;
      }
    }
    return undefined;
  };

  const readIfd = (off: number, ifd: IfdName): number => {
    if (off <= 0 || off + 2 > size || seen.has(off) || seen.size > 16) return 0;
    seen.add(off);
    const n = r16(off);
    if (n > 1000 || off + 2 + n * 12 > size) return 0;
    for (let i = 0; i < n; i++) {
      const e = off + 2 + i * 12;
      const id = r16(e);
      const type = r16(e + 2);
      const count = r32(e + 4);
      const unit = TYPE_SIZE[type];
      if (!unit || count > 10_000_000) continue;
      const bytes = unit * count;
      const valueOff = bytes <= 4 ? e + 8 : r32(e + 8);
      if (ifd !== 'IFD1' && (id === 0x8769 || id === 0x8825 || id === 0xa005)) {
        const sub = r32(e + 8);
        if (id === 0x8769) readIfd(sub, 'Exif');
        else if (id === 0x8825) readIfd(sub, 'GPS');
        else readIfd(sub, 'Interop');
        continue;
      }
      if (ifd === 'IFD1' && id === 0x0201) thumbOffset = r32(e + 8);
      if (ifd === 'IFD1' && id === 0x0202) thumbLength = r32(e + 8);
      const name = NAMES[ifd][id] ?? `Tag 0x${id.toString(16).padStart(4, '0')}`;
      const value = id === 0x927c ? b.subarray(start + valueOff, start + Math.min(size, valueOff + 16)) : readValue(type, count, valueOff);
      if (value === undefined) continue;
      tags.push({ ifd, id, name, type, count, value });
    }
    const next = off + 2 + n * 12;
    return next + 4 <= size ? r32(next) : 0;
  };

  const ifd1 = readIfd(r32(4), 'IFD0');
  if (ifd1) readIfd(ifd1, 'IFD1');

  let thumbnail: Uint8Array | undefined;
  if (thumbOffset && thumbLength && thumbOffset + thumbLength <= size && thumbLength < 2_000_000) {
    const t = b.subarray(start + thumbOffset, start + thumbOffset + thumbLength);
    if (t[0] === 0xff && t[1] === 0xd8) thumbnail = t;
  }
  return { tags, get: (name) => tags.find((t) => t.name === name && t.ifd !== 'IFD1'), thumbnail, littleEndian: le };
}

// --- Formatting ----------------------------------------------------------------------------------

const rat = (v: unknown): number | undefined => {
  if (Array.isArray(v) && v.length === 2 && typeof v[0] === 'number' && typeof v[1] === 'number') return v[1] ? v[0] / v[1] : undefined;
  if (typeof v === 'number') return v;
  return undefined;
};
const round = (n: number, d = 2) => String(Math.round(n * 10 ** d) / 10 ** d);

export const ORIENTATION: Record<number, string> = {
  1: 'Normal', 2: 'Mirrored horizontally', 3: 'Rotated 180°', 4: 'Mirrored vertically', 5: 'Mirrored and rotated 90° counter-clockwise',
  6: 'Rotated 90° clockwise', 7: 'Mirrored and rotated 90° clockwise', 8: 'Rotated 90° counter-clockwise',
};
const ENUMS: Record<string, Record<number, string>> = {
  ExposureProgram: { 0: 'Not defined', 1: 'Manual', 2: 'Program (auto)', 3: 'Aperture priority', 4: 'Shutter priority', 5: 'Creative', 6: 'Action', 7: 'Portrait', 8: 'Landscape' },
  MeteringMode: { 0: 'Unknown', 1: 'Average', 2: 'Centre-weighted', 3: 'Spot', 4: 'Multi-spot', 5: 'Multi-segment', 6: 'Partial', 255: 'Other' },
  LightSource: { 0: 'Unknown', 1: 'Daylight', 2: 'Fluorescent', 3: 'Tungsten', 4: 'Flash', 9: 'Fine weather', 10: 'Cloudy', 11: 'Shade', 17: 'Standard light A', 20: 'D55', 21: 'D65', 255: 'Other' },
  ColorSpace: { 1: 'sRGB', 2: 'Adobe RGB', 65535: 'Uncalibrated' },
  ExposureMode: { 0: 'Auto', 1: 'Manual', 2: 'Auto bracket' },
  WhiteBalance: { 0: 'Auto', 1: 'Manual' },
  SceneCaptureType: { 0: 'Standard', 1: 'Landscape', 2: 'Portrait', 3: 'Night' },
  ResolutionUnit: { 1: 'None', 2: 'inches', 3: 'cm' },
  SensingMethod: { 1: 'Not defined', 2: 'One-chip colour area', 3: 'Two-chip colour area', 4: 'Three-chip colour area', 5: 'Colour sequential area', 7: 'Trilinear', 8: 'Colour sequential linear' },
  CustomRendered: { 0: 'Normal', 1: 'Custom', 2: 'HDR (no original saved)', 3: 'HDR (original saved)', 4: 'Original (for HDR)', 6: 'Panorama', 7: 'Portrait HDR', 8: 'Portrait' },
  CompositeImage: { 0: 'Unknown', 1: 'Not a composite', 2: 'General composite', 3: 'Composite captured while shooting' },
  Contrast: { 0: 'Normal', 1: 'Low', 2: 'High' },
  Saturation: { 0: 'Normal', 1: 'Low', 2: 'High' },
  Sharpness: { 0: 'Normal', 1: 'Soft', 2: 'Hard' },
  GainControl: { 0: 'None', 1: 'Low gain up', 2: 'High gain up', 3: 'Low gain down', 4: 'High gain down' },
  YCbCrPositioning: { 1: 'Centred', 2: 'Co-sited' },
  Compression: { 1: 'Uncompressed', 6: 'JPEG (old-style)', 7: 'JPEG', 8: 'Deflate', 32773: 'PackBits', 34892: 'Lossy JPEG' },
  ThumbnailCompression: { 1: 'Uncompressed', 6: 'JPEG' },
};

export function dmsToDecimal(v: unknown, ref: unknown): number | undefined {
  if (!Array.isArray(v) || v.length < 2) return undefined;
  const parts = (v as unknown[]).map(rat);
  if (parts.some((x) => x === undefined || !Number.isFinite(x))) return undefined;
  const [d, m, s = 0] = parts as number[];
  let dec = d + m / 60 + s / 3600;
  if (ref === 'S' || ref === 'W') dec = -dec;
  return dec;
}

/** Decimal GPS position from the EXIF GPS tags, or undefined when it is missing, zeroed or out of range. */
export function gpsCoordinates(exif: ExifResult | undefined): { lat: number; lon: number } | undefined {
  if (!exif) return undefined;
  const lat = dmsToDecimal(exif.get('GPSLatitude')?.value, exif.get('GPSLatitudeRef')?.value);
  const lon = dmsToDecimal(exif.get('GPSLongitude')?.value, exif.get('GPSLongitudeRef')?.value);
  if (lat === undefined || lon === undefined || !Number.isFinite(lat) || !Number.isFinite(lon)) return undefined;
  if ((lat === 0 && lon === 0) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return undefined;
  return { lat, lon };
}

function bytesToAsciiVersion(v: unknown): string | undefined {
  if (!(v instanceof Uint8Array) || v.length !== 4) return undefined;
  const s = ascii(v);
  if (!/^\d{4}$/.test(s)) return undefined;
  return `${Number(s.slice(0, 2))}.${s.slice(2)}`;
}

function userComment(v: unknown): string | undefined {
  if (!(v instanceof Uint8Array) || v.length < 8) return undefined;
  const code = ascii(v, 0, 8);
  const body = v.subarray(8);
  let s = '';
  if (code.startsWith('ASCII')) s = ascii(body);
  else if (code.startsWith('UNICODE')) s = body[0] === 0 ? new TextDecoder('utf-16be').decode(body) : utf16le(body);
  else s = text(body);
  s = s.replace(/\0+$/g, '').trim();
  return s || undefined;
}

/** A tag's value as a person would write it: `f/1.8`, `1/120 s`, `2026-05-01 13:22:10`. */
export function formatTag(t: ExifTag, all?: ExifResult): string {
  const v = t.value;
  const n = rat(v);
  switch (t.name) {
    case 'DateTime':
    case 'DateTimeOriginal':
    case 'CreateDate':
      return exifDate(v) ?? (typeof v === 'string' ? v : '');
    case 'GPSDateStamp':
      return typeof v === 'string' ? v.replace(/:/g, '-') : '';
    case 'Orientation':
      return typeof v === 'number' ? ORIENTATION[v] ?? String(v) : String(v);
    case 'ExposureTime':
      if (n === undefined) break;
      return n >= 1 ? `${round(n, 1)} s` : `1/${Math.round(1 / n)} s`;
    case 'FNumber':
    case 'MaxApertureValue':
      if (n === undefined) break;
      return t.name === 'FNumber' ? `f/${round(n, 1)}` : `f/${round(Math.SQRT2 ** n, 1)}`;
    case 'ApertureValue':
      return n === undefined ? '' : `f/${round(Math.SQRT2 ** n, 1)}`;
    case 'ShutterSpeedValue':
      return n === undefined ? '' : `1/${Math.round(2 ** n)} s`;
    case 'FocalLength':
      return n === undefined ? '' : `${round(n, 1)} mm`;
    case 'FocalLengthIn35mmFormat':
      return `${v} mm`;
    case 'ExposureCompensation':
      return n === undefined ? '' : `${n > 0 ? '+' : ''}${round(n, 2)} EV`;
    case 'SubjectDistance':
      return n === undefined ? '' : `${round(n, 2)} m`;
    case 'DigitalZoomRatio':
      return n === undefined ? '' : n === 0 ? 'Not used' : `${round(n, 2)}×`;
    case 'Flash':
      if (typeof v !== 'number') break;
      return v & 1 ? 'Fired' : 'Did not fire';
    case 'ExifVersion':
    case 'FlashpixVersion':
      return bytesToAsciiVersion(v) ?? '';
    case 'UserComment':
      return userComment(v) ?? '';
    case 'XPTitle':
    case 'XPComment':
    case 'XPAuthor':
    case 'XPKeywords':
    case 'XPSubject': {
      const bytes = v instanceof Uint8Array ? v : Array.isArray(v) ? Uint8Array.from(v as number[]) : null;
      return bytes ? utf16le(bytes).replace(/\0+$/g, '') : String(v);
    }
    case 'LensSpecification': {
      if (!Array.isArray(v) || v.length !== 4) break;
      const [a, b2, c, d] = (v as unknown[]).map(rat);
      if (a === undefined || b2 === undefined) break;
      const fl = a === b2 ? `${round(a, 1)} mm` : `${round(a, 1)}–${round(b2, 1)} mm`;
      const ap = c && d ? (c === d ? ` f/${round(c, 1)}` : ` f/${round(c, 1)}–${round(d, 1)}`) : '';
      return fl + ap;
    }
    case 'GPSLatitude':
    case 'GPSLongitude': {
      const ref = all?.get(t.name + 'Ref')?.value;
      const dec = dmsToDecimal(v, ref);
      return dec === undefined ? '' : `${round(dec, 6)}°`;
    }
    case 'GPSAltitude': {
      if (n === undefined) break;
      const below = all?.get('GPSAltitudeRef')?.value;
      const isBelow = below instanceof Uint8Array ? below[0] === 1 : below === 1;
      return `${round(n, 1)} m ${isBelow ? 'below' : 'above'} sea level`;
    }
    case 'GPSTimeStamp': {
      if (!Array.isArray(v)) break;
      const [h, m, s] = (v as unknown[]).map(rat);
      if (h === undefined) break;
      return [h, m ?? 0, Math.floor(s ?? 0)].map((x) => String(Math.floor(x)).padStart(2, '0')).join(':');
    }
    case 'GPSImgDirection':
    case 'GPSTrack':
    case 'GPSDestBearing':
      return n === undefined ? '' : `${round(n, 1)}°`;
    case 'GPSHPositioningError':
      return n === undefined ? '' : `±${round(n, 1)} m`;
    case 'GPSSpeed':
      return n === undefined ? '' : round(n, 1);
    case 'GPSVersionID':
      return v instanceof Uint8Array ? Array.from(v).join('.') : String(v);
    case 'GPSProcessingMethod':
      return userComment(v) ?? '';
    case 'XResolution':
    case 'YResolution':
      return n === undefined ? '' : round(n, 0);
    case 'ComponentsConfiguration':
    case 'FileSource':
    case 'SceneType':
    case 'MakerNote':
      return t.name === 'MakerNote' ? 'Present (manufacturer data)' : '';
  }
  const en = ENUMS[t.name];
  if (en && typeof v === 'number') return en[v] ?? String(v);
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  if (n !== undefined && !Array.isArray((v as unknown[])[0])) return round(n, 4);
  if (v instanceof Uint8Array) return v.length <= 16 ? Array.from(v, (x) => x.toString(16).padStart(2, '0')).join(' ') : `${v.length} bytes of binary data`;
  if (Array.isArray(v)) {
    if (v.length > 16) return `${v.length} values`;
    return (v as unknown[]).map((x) => (Array.isArray(x) ? round(rat(x) ?? 0, 4) : String(x))).join(', ');
  }
  return String(v);
}

/** EXIF date "2024:05:01 13:22:10" to ISO-like "2024-05-01 13:22:10". */
export function exifDate(s: unknown): string | undefined {
  if (typeof s !== 'string') return undefined;
  const m = /^(\d{4})[:-](\d{2})[:-](\d{2})[ T](\d{2}):(\d{2}):?(\d{2})?/.exec(s.trim());
  if (!m || m[1] === '0000') return undefined;
  return `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}${m[6] ? ':' + m[6] : ''}`;
}
