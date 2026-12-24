// Walks an image container and collects everything the file says about itself: C2PA Content
// Credentials, EXIF, XMP, IPTC, ICC and PNG text. Works on bytes already in memory; nothing is sent
// anywhere.

import { ascii, bytesOf, find, inflate, startsWith, text, u16be, u24le, u32be, u32le, utf16be, utf8 } from './bytes.ts';
import { findJumbf, jumbfFromApp11, readC2pa, type C2paInfo } from './c2pa.ts';
import { parseTiff, type ExifResult } from './exif.ts';
import { parseIrb, type IptcField } from './iptc.ts';
import { jpegFrame } from './jpeg.ts';
import { parseXmp, type Xmp } from './xmp.ts';

export type Format = 'JPEG' | 'PNG' | 'WebP' | 'HEIF' | 'AVIF' | 'GIF' | 'TIFF' | 'BMP' | 'Unknown';

export interface PngText {
  key: string;
  value: string;
}

export interface ImageMetadata {
  format: Format;
  /** File size in bytes. */
  size: number;
  width?: number;
  height?: number;
  /** C2PA Content Credentials: the active manifest and every earlier manifest kept in the store. */
  c2pa?: C2paInfo;
  exif?: ExifResult;
  /** The parsed XMP packet. `xmp.props.get('Iptc4xmpExt:DigitalSourceType')` holds the IPTC AI label. */
  xmp?: Xmp;
  /** The XMP packet as stored. */
  xmpPacket?: string;
  /** True when a JPEG also carries extended XMP segments, which are not read. */
  xmpExtended: boolean;
  /** IPTC IIM fields from a JPEG's Photoshop (APP13) segment. */
  iptc: IptcField[];
  /** IDs of the Photoshop image resource blocks found in a JPEG. */
  photoshopResources: number[];
  /** The embedded ICC colour profile. */
  icc?: Uint8Array;
  /** The profile's description, for example `Display P3`. */
  iccDescription?: string;
  /** The profile name a PNG gives in its iCCP chunk. */
  iccProfileName?: string;
  /** PNG tEXt, zTXt and iTXt entries (other than XMP). Stable Diffusion front ends store prompts here. */
  pngText: PngText[];
  /** The PNG tIME chunk, as `YYYY-MM-DD HH:MM:SS UTC`. */
  pngTime?: string;
  jpegComments: string[];
  /** Estimated JPEG quality setting, 1 to 100. */
  jpegQuality?: number;
  progressive: boolean;
  animated: boolean;
  /** A Photoshop "Save for Web" (Ducky) segment is present. */
  saveForWeb: boolean;
  /** A multi-picture (MPF) segment is present: extra images such as a depth or HDR gain map. */
  multiPicture: boolean;
  /** A Facebook processing marker (FBMD) is present. */
  facebookMarker: boolean;
  /** False when the file carries no EXIF, XMP, IPTC, PNG text, JPEG comment or Content Credentials. */
  hasMetadata: boolean;
}

/** Bytes, or anything that holds them: an `ArrayBuffer`, or a `Blob` such as the `File` from a file input. */
export type ImageInput = Uint8Array | ArrayBuffer | Blob;

export function detectFormat(b: Uint8Array): Format {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'JPEG';
  if (b[0] === 0x89 && startsWith(b, 1, 'PNG')) return 'PNG';
  if (startsWith(b, 0, 'RIFF') && startsWith(b, 8, 'WEBP')) return 'WebP';
  if (startsWith(b, 4, 'ftyp')) {
    const brands = ascii(b, 8, Math.min(b.length, 8 + Math.max(8, u32be(b, 0) - 8)));
    if (/avif|avis/.test(brands)) return 'AVIF';
    if (/hei[cxms]|hev[cx]|mif1|msf1/.test(brands)) return 'HEIF';
    return 'Unknown';
  }
  if (startsWith(b, 0, 'GIF8')) return 'GIF';
  if ((b[0] === 0x49 && b[1] === 0x49 && b[2] === 0x2a && b[3] === 0) || (b[0] === 0x4d && b[1] === 0x4d && b[2] === 0 && b[3] === 0x2a)) return 'TIFF';
  if (b[0] === 0x42 && b[1] === 0x4d) return 'BMP';
  return 'Unknown';
}

function iccDescription(b: Uint8Array): string | undefined {
  if (b.length < 132) return undefined;
  const n = u32be(b, 128);
  for (let i = 0; i < Math.min(n, 100); i++) {
    const t = 132 + i * 12;
    if (t + 12 > b.length) break;
    if (ascii(b, t, t + 4) !== 'desc') continue;
    const off = u32be(b, t + 4);
    const size = u32be(b, t + 8);
    if (off + size > b.length) return undefined;
    const type = ascii(b, off, off + 4);
    if (type === 'desc') {
      const len = u32be(b, off + 8);
      return ascii(b, off + 12, off + 12 + len).replace(/\0+$/, '').trim();
    }
    if (type === 'mluc') {
      const recs = u32be(b, off + 8);
      if (!recs) return undefined;
      const len = u32be(b, off + 20);
      const o = u32be(b, off + 24);
      return utf16be(b, off + o, off + o + len).replace(/\0+$/, '').trim();
    }
  }
  return undefined;
}

async function toBytes(input: ImageInput): Promise<Uint8Array> {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  return new Uint8Array(await input.arrayBuffer());
}

/**
 * Reads everything an image file says about itself. JPEG, PNG and WebP containers are parsed; HEIF,
 * AVIF, TIFF and unrecognised files are scanned for EXIF, XMP and a C2PA manifest store.
 *
 * A damaged or truncated file gives a partial result, not an exception: what cannot be read is left out.
 */
export async function readImageMetadata(input: ImageInput): Promise<ImageMetadata> {
  const b = await toBytes(input);
  const format = detectFormat(b);
  const meta: ImageMetadata = {
    format,
    size: b.length,
    xmpExtended: false,
    iptc: [],
    photoshopResources: [],
    pngText: [],
    jpegComments: [],
    progressive: false,
    animated: false,
    saveForWeb: false,
    multiPicture: false,
    facebookMarker: false,
    hasMetadata: false,
  };
  let width: number | undefined;
  let height: number | undefined;
  let store: Uint8Array | null | undefined;

  if (format === 'JPEG') {
    const app11: Uint8Array[] = [];
    const icc: { seq: number; data: Uint8Array }[] = [];
    let p = 2;
    while (p + 4 <= b.length) {
      if (b[p] !== 0xff) break;
      const m = b[p + 1];
      if (m === 0xff) {
        p++;
        continue;
      }
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
        p += 2;
        continue;
      }
      if (m === 0xd9 || m === 0xda) break;
      const len = u16be(b, p + 2);
      const s = p + 4;
      const e = p + 2 + len;
      if (e > b.length || len < 2) break;
      if (m === 0xe1 && startsWith(b, s, 'Exif\0')) meta.exif = parseTiff(b, s + 6, e) ?? meta.exif;
      else if (m === 0xe1 && startsWith(b, s, 'http://ns.adobe.com/xap/1.0/\0')) meta.xmpPacket = utf8(b, s + 29, e);
      else if (m === 0xe1 && startsWith(b, s, 'http://ns.adobe.com/xmp/extension/\0')) meta.xmpExtended = true;
      else if (m === 0xe2 && startsWith(b, s, 'ICC_PROFILE\0')) icc.push({ seq: b[s + 12], data: b.subarray(s + 14, e) });
      else if (m === 0xe2 && startsWith(b, s, 'MPF\0')) meta.multiPicture = true;
      else if (m === 0xeb) app11.push(b.subarray(s, e));
      else if (m === 0xec && startsWith(b, s, 'Ducky')) meta.saveForWeb = true;
      else if (m === 0xed && startsWith(b, s, 'Photoshop 3.0\0')) {
        const irb = parseIrb(b, s + 14, e);
        meta.iptc.push(...irb.iptc);
        meta.photoshopResources.push(...irb.resources);
        if (find(b, bytesOf('FBMD'), s, e) >= 0) meta.facebookMarker = true;
      } else if (m === 0xfe) {
        const c = text(b, s, e).replace(/\0+$/, '').trim();
        if (c) meta.jpegComments.push(c);
      }
      p = e;
    }
    if (icc.length) {
      icc.sort((a, c) => a.seq - c.seq);
      const total = icc.reduce((n, x) => n + x.data.length, 0);
      const all = new Uint8Array(total);
      let o = 0;
      for (const x of icc) {
        all.set(x.data, o);
        o += x.data.length;
      }
      meta.icc = all;
    }
    store = app11.length ? jumbfFromApp11(app11) : null;
    const f = jpegFrame(b);
    width = f.width;
    height = f.height;
    meta.jpegQuality = f.quality;
    meta.progressive = !!f.progressive;
  } else if (format === 'PNG') {
    let p = 8;
    while (p + 12 <= b.length) {
      const len = u32be(b, p);
      const type = ascii(b, p + 4, p + 8);
      const s = p + 8;
      const e = s + len;
      if (e + 4 > b.length) break;
      if (type === 'IHDR') {
        width = u32be(b, s);
        height = u32be(b, s + 4);
      } else if (type === 'tEXt') {
        const z = b.indexOf(0, s);
        if (z > s && z < e) meta.pngText.push({ key: ascii(b, s, z), value: text(b, z + 1, e) });
      } else if (type === 'zTXt') {
        const z = b.indexOf(0, s);
        if (z > s && z + 2 <= e) {
          const data = await inflate(b.subarray(z + 2, e));
          if (data) meta.pngText.push({ key: ascii(b, s, z), value: text(data) });
        }
      } else if (type === 'iTXt') {
        const z = b.indexOf(0, s);
        if (z > s && z + 3 <= e) {
          const key = ascii(b, s, z);
          const compressed = b[z + 1] === 1;
          let q = b.indexOf(0, z + 3); // end of language tag
          q = q < 0 || q >= e ? e : b.indexOf(0, q + 1); // end of translated keyword
          if (q > 0 && q < e) {
            const body = b.subarray(q + 1, e);
            const data = compressed ? await inflate(body) : body;
            if (data) {
              const value = utf8(data);
              if (key === 'XML:com.adobe.xmp') meta.xmpPacket = value;
              else meta.pngText.push({ key, value });
            }
          }
        }
      } else if (type === 'eXIf') meta.exif = parseTiff(b, s, e) ?? meta.exif;
      else if (type === 'iCCP') {
        const z = b.indexOf(0, s);
        if (z > s && z + 2 <= e) {
          meta.iccProfileName = ascii(b, s, z);
          const data = await inflate(b.subarray(z + 2, e));
          if (data) meta.icc = data;
        }
      } else if (type === 'tIME' && len === 7) {
        meta.pngTime = `${u16be(b, s)}-${String(b[s + 2]).padStart(2, '0')}-${String(b[s + 3]).padStart(2, '0')} ${String(b[s + 4]).padStart(2, '0')}:${String(b[s + 5]).padStart(2, '0')}:${String(b[s + 6]).padStart(2, '0')} UTC`;
      } else if (type === 'caBX') store = b.subarray(s, e);
      else if (type === 'acTL') meta.animated = true;
      else if (type === 'IEND') break;
      p = e + 4;
    }
  } else if (format === 'WebP') {
    let p = 12;
    const end = Math.min(b.length, 8 + u32le(b, 4));
    while (p + 8 <= end) {
      const type = ascii(b, p, p + 4);
      const len = u32le(b, p + 4);
      const s = p + 8;
      const e = s + len;
      if (e > b.length) break;
      if (type === 'VP8X') {
        width = 1 + u24le(b, s + 4);
        height = 1 + u24le(b, s + 7);
        if (b[s] & 0x02) meta.animated = true;
      } else if (type === 'VP8 ' && width === undefined) {
        width = (b[s + 6] | (b[s + 7] << 8)) & 0x3fff;
        height = (b[s + 8] | (b[s + 9] << 8)) & 0x3fff;
      } else if (type === 'VP8L' && width === undefined) {
        const bits = u32le(b, s + 1);
        width = (bits & 0x3fff) + 1;
        height = ((bits >>> 14) & 0x3fff) + 1;
      } else if (type === 'EXIF') meta.exif = parseTiff(b, startsWith(b, s, 'Exif\0\0') ? s + 6 : s, e) ?? meta.exif;
      else if (type === 'XMP ') meta.xmpPacket = utf8(b, s, e);
      else if (type === 'ICCP') meta.icc = b.subarray(s, e);
      else if (type === 'C2PA') store = b.subarray(s, e);
      p = e + (len % 2);
    }
  } else if (format === 'TIFF') {
    meta.exif = parseTiff(b, 0, b.length) ?? undefined;
  } else if (format === 'GIF') {
    width = b[6] | (b[7] << 8);
    height = b[8] | (b[9] << 8);
  } else if (format === 'BMP' && b.length >= 26) {
    width = Math.abs(new DataView(b.buffer, b.byteOffset).getInt32(18, true));
    height = Math.abs(new DataView(b.buffer, b.byteOffset).getInt32(22, true));
  }

  if (format === 'HEIF' || format === 'AVIF' || format === 'Unknown') {
    // ISOBMFF: rely on robust scans instead of a full box parser.
    const ex = bytesOf('Exif\0\0');
    let i = 0;
    while ((i = find(b, ex, i)) >= 0) {
      const t = parseTiff(b, i + 6, b.length);
      if (t) {
        meta.exif = t;
        break;
      }
      i += 6;
    }
    if (!meta.exif) {
      // Some HEIF writers store the TIFF header right after a 4-byte offset, without an Exif prefix.
      for (const sig of [Uint8Array.of(0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8), Uint8Array.of(0x49, 0x49, 0x2a, 0, 8, 0, 0, 0)]) {
        let k = 0;
        let tries = 0;
        while (!meta.exif && (k = find(b, sig, k)) >= 0 && tries++ < 20) {
          const t = parseTiff(b, k, b.length);
          if (t && t.tags.some((x) => x.name === 'Make' || x.name === 'DateTimeOriginal')) meta.exif = t;
          k += 8;
        }
      }
    }
    const ispe = bytesOf('ispe');
    let j = 0;
    let best = 0;
    while ((j = find(b, ispe, j)) >= 0 && j < 2_000_000) {
      const w = u32be(b, j + 8);
      const h = u32be(b, j + 12);
      if (w * h > best && w < 100000 && h < 100000) {
        best = w * h;
        width = w;
        height = h;
      }
      j += 4;
    }
  }
  if (!meta.xmpPacket) {
    const s = find(b, bytesOf('<x:xmpmeta'));
    if (s >= 0) {
      const e = find(b, bytesOf('</x:xmpmeta>'), s);
      if (e > s) meta.xmpPacket = utf8(b, s, e + 12);
    }
  }
  if (!store && format !== 'JPEG' && format !== 'PNG' && format !== 'WebP') store = findJumbf(b);

  if (meta.xmpPacket) {
    try {
      meta.xmp = parseXmp(meta.xmpPacket);
    } catch {
      meta.xmp = undefined;
    }
  }
  if (meta.icc) meta.iccDescription = iccDescription(meta.icc);
  if (store) meta.c2pa = readC2pa(store);

  const w = width ?? meta.exif?.get('ImageWidth')?.value;
  const h = height ?? meta.exif?.get('ImageHeight')?.value;
  meta.width = typeof w === 'number' ? w : undefined;
  meta.height = typeof h === 'number' ? h : undefined;
  meta.hasMetadata = !!(meta.exif?.tags.length || meta.xmp?.props.size || meta.iptc.length || meta.pngText.length || store || meta.jpegComments.length);
  return meta;
}

/**
 * Reads only the C2PA Content Credentials of an image: the active manifest plus every earlier manifest
 * kept in the store. Resolves to `undefined` when the file has none.
 */
export async function readContentCredentials(input: ImageInput): Promise<C2paInfo | undefined> {
  return (await readImageMetadata(input)).c2pa;
}
