// Builders for synthetic test files. Every fixture is assembled in memory from the structures the
// specifications define, so the test suite ships no image files and no third-party content.
// The signatures and certificates are placeholders: the reader extracts names from them and never
// verifies them, so they only need to be well-formed.

import { crc32 } from 'node:zlib';

const enc = new TextEncoder();
export const utf8 = (s: string) => enc.encode(s);
export const latin1 = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));

export function concat(...parts: (Uint8Array | number[])[]): Uint8Array {
  const arrays = parts.map((p) => (p instanceof Uint8Array ? p : Uint8Array.from(p)));
  const out = new Uint8Array(arrays.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of arrays) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export const be16 = (n: number) => [(n >> 8) & 255, n & 255];
export const be32 = (n: number) => [(n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255];
export const le16 = (n: number) => [n & 255, (n >> 8) & 255];
export const le32 = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255];

// --- CBOR ----------------------------------------------------------------------------------------

export class Tag {
  tag: number;
  value: unknown;
  constructor(tag: number, value: unknown) {
    this.tag = tag;
    this.value = value;
  }
}

function head(major: number, n: number): number[] {
  const m = major << 5;
  if (n < 24) return [m | n];
  if (n < 0x100) return [m | 24, n];
  if (n < 0x10000) return [m | 25, ...be16(n)];
  return [m | 26, ...be32(n)];
}

/** Encodes plain values as CBOR. A `Map` keeps non-string keys (COSE headers use integers). */
export function cbor(v: unknown): Uint8Array {
  if (v === null) return Uint8Array.of(0xf6);
  if (v === undefined) return Uint8Array.of(0xf7);
  if (v === true) return Uint8Array.of(0xf5);
  if (v === false) return Uint8Array.of(0xf4);
  if (typeof v === 'number') return Uint8Array.from(v >= 0 ? head(0, v) : head(1, -1 - v));
  if (typeof v === 'string') {
    const b = utf8(v);
    return concat(head(3, b.length), b);
  }
  if (v instanceof Uint8Array) return concat(head(2, v.length), v);
  if (v instanceof Tag) return concat(head(6, v.tag), cbor(v.value));
  if (Array.isArray(v)) return concat(head(4, v.length), ...v.map(cbor));
  const entries = v instanceof Map ? [...v.entries()] : Object.entries(v as Record<string, unknown>);
  return concat(head(5, entries.length), ...entries.flatMap(([k, x]) => [cbor(k), cbor(x)]));
}

// --- JUMBF ---------------------------------------------------------------------------------------

export function box(type: string, ...content: (Uint8Array | number[])[]): Uint8Array {
  const body = concat(...content);
  return concat(be32(body.length + 8), latin1(type), body);
}

/** A box that states its length in the 64-bit XLBox field, as large boxes do. */
export function xlBox(type: string, ...content: (Uint8Array | number[])[]): Uint8Array {
  const body = concat(...content);
  return concat(be32(1), latin1(type), be32(0), be32(body.length + 16), body);
}

const UUID_TAIL = [0x00, 0x11, 0x00, 0x10, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71];

/** A JUMBF superbox: a description box (type, label) followed by its children. */
export function jumb(type: string, label: string, ...children: Uint8Array[]): Uint8Array {
  return box('jumb', box('jumd', latin1(type), UUID_TAIL, [0x03], utf8(label), [0]), ...children);
}

export const cborAssertion = (label: string, value: unknown) => jumb('cbor', label, box('cbor', cbor(value)));
export const jsonAssertion = (label: string, value: unknown) => jumb('json', label, box('json', utf8(JSON.stringify(value))));

// --- X.509 and COSE ------------------------------------------------------------------------------

function der(tag: number, ...content: (Uint8Array | number[])[]): Uint8Array {
  const body = concat(...content);
  const len = body.length < 0x80 ? [body.length] : body.length < 0x100 ? [0x81, body.length] : [0x82, ...be16(body.length)];
  return concat([tag], len, body);
}

export interface Name {
  o?: string;
  cn?: string;
  ou?: string;
  c?: string;
}

function derName(n: Name): Uint8Array {
  const attr = (oid: number, value: string | undefined) => (value === undefined ? [] : [der(0x31, der(0x30, der(0x06, [0x55, 0x04, oid]), der(0x0c, utf8(value))))]);
  return der(0x30, ...attr(0x06, n.c), ...attr(0x0a, n.o), ...attr(0x0b, n.ou), ...attr(0x03, n.cn));
}

/** A structurally valid X.509 certificate with a placeholder key and signature. Dates are `YYMMDD`. */
export function certificate(subject: Name, issuer: Name, from = '260101', to = '270101'): Uint8Array {
  const algorithm = der(0x30, der(0x06, [0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02]));
  const time = (d: string) => der(0x17, latin1(`${d}000000Z`));
  const tbs = der(0x30, der(0xa0, der(0x02, [2])), der(0x02, [0x01, 0x23]), algorithm, derName(issuer), der(0x30, time(from), time(to)), derName(subject), der(0x30, algorithm, der(0x03, [0, 1, 2, 3, 4])));
  return der(0x30, tbs, algorithm, der(0x03, [0, 9, 9, 9, 9]));
}

/** A COSE_Sign1 structure carrying the certificate chain; `where` picks the header that holds it. */
export function coseSign1(cert: Uint8Array, where: 'protected' | 'unprotected' = 'unprotected'): Uint8Array {
  const chain = new Map<unknown, unknown>([[33, [cert]]]);
  const alg = new Map<unknown, unknown>([[1, -7]]);
  const protectedHeader = where === 'protected' ? new Map<unknown, unknown>([...alg, ...chain]) : alg;
  const unprotected = where === 'protected' ? new Map<unknown, unknown>() : chain;
  return cbor(new Tag(18, [cbor(protectedHeader), unprotected, null, new Uint8Array(64)]));
}

// --- Manifests -----------------------------------------------------------------------------------

export interface ManifestSpec {
  label: string;
  claim?: Record<string, unknown>;
  /** Label of the claim box: `c2pa.claim` (v1) or `c2pa.claim.v2`. */
  claimLabel?: string;
  assertions?: Uint8Array[];
  signer?: Name;
  issuer?: Name;
  validity?: [string, string];
  certIn?: 'protected' | 'unprotected';
}

export function manifest(spec: ManifestSpec): Uint8Array {
  const parts = [jumb('c2as', 'c2pa.assertions', ...(spec.assertions ?? [])), jumb('c2cl', spec.claimLabel ?? 'c2pa.claim', box('cbor', cbor(spec.claim ?? {})))];
  if (spec.signer) {
    const cert = certificate(spec.signer, spec.issuer ?? spec.signer, ...(spec.validity ?? []));
    parts.push(jumb('c2cs', 'c2pa.signature', box('cbor', coseSign1(cert, spec.certIn))));
  }
  return jumb('c2ma', spec.label, ...parts);
}

/** A C2PA manifest store. The last manifest is the active one. */
export const manifestStore = (...manifests: Uint8Array[]) => jumb('c2pa', 'c2pa', ...manifests);

const SOURCE = 'http://cv.iptc.org/newscodes/digitalsourcetype/';

export const GENERATOR_LABEL = 'urn:uuid:11111111-1111-4111-8111-111111111111';
export const EDITOR_LABEL = 'urn:uuid:22222222-2222-4222-8222-222222222222';

/** What an image generator writes: one `c2pa.created` action declared as generative AI. */
export function generatorManifest(label = GENERATOR_LABEL): Uint8Array {
  return manifest({
    label,
    claimLabel: 'c2pa.claim.v2',
    claim: { claim_generator_info: [{ name: 'Example Image Generator', version: '2.1' }], 'dc:title': 'image.png', 'dc:format': 'image/png' },
    assertions: [
      cborAssertion('c2pa.actions.v2', {
        actions: [
          { action: 'c2pa.created', softwareAgent: { name: 'Example Image Model' }, digitalSourceType: `${SOURCE}trainedAlgorithmicMedia`, when: '2026-12-01T10:00:00Z' },
          { action: 'c2pa.converted' },
        ],
      }),
      cborAssertion('c2pa.hash.data', { name: 'jumbf manifest', alg: 'sha256', hash: new Uint8Array(32) }),
    ],
    signer: { o: 'Example AI Lab', cn: 'Example AI Lab Signing', c: 'US' },
    issuer: { o: 'Example Trust Services', cn: 'Example Issuing CA' },
    validity: ['260301', '270301'],
  });
}

/** What an editor writes when it opens that file and saves it: `c2pa.opened`, with the original as its parent ingredient. */
export function editorManifest(parent = GENERATOR_LABEL, label = EDITOR_LABEL): Uint8Array {
  return manifest({
    label,
    claim: { claim_generator: 'Example_Photo_Editor/27.0 c2pa-rs/0.40', 'dc:title': 'image-edited.jpg', 'dc:format': 'image/jpeg' },
    assertions: [
      cborAssertion('c2pa.actions', { actions: [{ action: 'c2pa.opened', softwareAgent: 'Example Photo Editor 27.0', parameters: { description: 'Opened a pre-existing file' } }] }),
      cborAssertion('c2pa.ingredient.v2', { 'dc:title': 'image.png', 'dc:format': 'image/png', relationship: 'parentOf', c2pa_manifest: { url: `self#jumbf=/c2pa/${parent}`, hash: new Uint8Array(32) } }),
      cborAssertion('c2pa.hash.data', { name: 'jumbf manifest', alg: 'sha256', hash: new Uint8Array(32) }),
    ],
    signer: { o: 'Example Editor Corp', cn: 'Example Editor Signing' },
    certIn: 'protected',
  });
}

/** The store inside a generated image that an editor has opened and saved again. */
export const resavedStore = () => manifestStore(generatorManifest(), editorManifest());

// --- EXIF ----------------------------------------------------------------------------------------

export type ExifValue = string | number | [number, number][] | Uint8Array;
export interface IfdSpec {
  [tag: number]: ExifValue;
}

/** A TIFF structure with IFD0, an Exif sub-IFD and a GPS sub-IFD. */
export function tiff(spec: { ifd0?: IfdSpec; exif?: IfdSpec; gps?: IfdSpec; littleEndian?: boolean }): Uint8Array {
  const le = spec.littleEndian ?? true;
  const w16 = (n: number) => (le ? le16(n) : be16(n));
  const w32 = (n: number) => (le ? le32(n) : be32(n));
  const encode = (v: ExifValue): { type: number; count: number; data: number[] } => {
    if (typeof v === 'string') return { type: 2, count: v.length + 1, data: [...latin1(v), 0] };
    if (typeof v === 'number') return { type: 3, count: 1, data: w16(v) };
    if (v instanceof Uint8Array) return { type: 7, count: v.length, data: [...v] };
    return { type: 5, count: v.length, data: v.flatMap(([n, d]) => [...w32(n), ...w32(d)]) };
  };
  const ifdSize = (s: IfdSpec, extra: number) => 2 + (Object.keys(s).length + extra) * 12 + 4;
  const ifd0 = spec.ifd0 ?? {};
  const pointers = (spec.exif ? 1 : 0) + (spec.gps ? 1 : 0);
  const ifd0At = 8;
  const exifAt = ifd0At + ifdSize(ifd0, pointers);
  const gpsAt = exifAt + (spec.exif ? ifdSize(spec.exif, 0) : 0);
  let dataAt = gpsAt + (spec.gps ? ifdSize(spec.gps, 0) : 0);
  const data: number[] = [];
  const build = (s: IfdSpec, links: [number, number][]): number[] => {
    const entries: [number, number[]][] = [];
    for (const [tag, value] of Object.entries(s)) {
      const e = encode(value);
      let field: number[];
      if (e.data.length <= 4) field = [...e.data, 0, 0, 0, 0].slice(0, 4);
      else {
        field = w32(dataAt + data.length);
        data.push(...e.data);
        if (data.length % 2) data.push(0);
      }
      entries.push([Number(tag), [...w16(Number(tag)), ...w16(e.type), ...w32(e.count), ...field]]);
    }
    for (const [tag, offset] of links) entries.push([tag, [...w16(tag), ...w16(4), ...w32(1), ...w32(offset)]]);
    entries.sort((a, b) => a[0] - b[0]);
    return [...w16(entries.length), ...entries.flatMap((e) => e[1]), ...w32(0)];
  };
  const links: [number, number][] = [];
  if (spec.exif) links.push([0x8769, exifAt]);
  if (spec.gps) links.push([0x8825, gpsAt]);
  const body = [...build(ifd0, links), ...(spec.exif ? build(spec.exif, []) : []), ...(spec.gps ? build(spec.gps, []) : [])];
  return concat(le ? [0x49, 0x49, 0x2a, 0x00] : [0x4d, 0x4d, 0x00, 0x2a], w32(8), body, data);
}

// --- XMP -----------------------------------------------------------------------------------------

export function xmpPacket(body: string): string {
  return `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">${body}</rdf:RDF></x:xmpmeta><?xpacket end="w"?>`;
}

// --- Containers ----------------------------------------------------------------------------------

const segment = (marker: number, ...payload: (Uint8Array | number[])[]) => {
  const body = concat(...payload);
  return concat([0xff, marker], be16(body.length + 2), body);
};

/** Splits a JUMBF store across JPEG APP11 segments the way C2PA does, repeating the box header in each. */
export function app11Segments(store: Uint8Array, chunk = 60000, boxInstance = 1): Uint8Array[] {
  const header = store.subarray(0, 8);
  const body = store.subarray(8);
  const out: Uint8Array[] = [];
  for (let at = 0, z = 1; at < body.length || z === 1; at += chunk, z++) {
    out.push(segment(0xeb, latin1('JP'), be16(boxInstance), be32(z), header, body.subarray(at, at + chunk)));
  }
  return out;
}

export interface JpegParts {
  exif?: Uint8Array;
  xmp?: string;
  iptc?: [number, string][];
  comment?: string;
  store?: Uint8Array;
  /** Size of each APP11 payload piece; small values force a multi-segment store. */
  chunk?: number;
  /** Extra raw segments placed before the image data. */
  extra?: Uint8Array[];
}

/** A baseline JPEG header: metadata segments, a quantisation table, a 4 x 3 frame, then end of image. */
export function jpeg(parts: JpegParts = {}): Uint8Array {
  const out: Uint8Array[] = [Uint8Array.of(0xff, 0xd8), segment(0xe0, latin1('JFIF\0'), [1, 1, 0, 0, 1, 0, 1, 0, 0])];
  if (parts.exif) out.push(segment(0xe1, latin1('Exif\0\0'), parts.exif));
  if (parts.xmp) out.push(segment(0xe1, latin1('http://ns.adobe.com/xap/1.0/\0'), utf8(parts.xmp)));
  if (parts.iptc) {
    const iim = concat(...parts.iptc.map(([set, value]) => concat([0x1c, 2, set], be16(utf8(value).length), utf8(value))));
    const pad = iim.length % 2 ? [0] : [];
    out.push(segment(0xed, latin1('Photoshop 3.0\0'), latin1('8BIM'), be16(0x0404), [0, 0], be32(iim.length), iim, pad));
  }
  if (parts.store) out.push(...app11Segments(parts.store, parts.chunk));
  if (parts.comment) out.push(segment(0xfe, utf8(parts.comment)));
  if (parts.extra) out.push(...parts.extra);
  out.push(segment(0xdb, [0], new Uint8Array(64).fill(2)));
  out.push(segment(0xc0, [8], be16(3), be16(4), [1, 1, 0x11, 0]));
  out.push(Uint8Array.of(0xff, 0xd9));
  return concat(...out);
}

export function pngChunk(type: string, ...data: (Uint8Array | number[])[]): Uint8Array {
  const body = concat(latin1(type), ...data);
  return concat(be32(body.length - 4), body, be32(crc32(body)));
}

/** A PNG with a 4 x 3 header, the given chunks, and no image data (the reader never decodes pixels). */
export function png(...chunks: Uint8Array[]): Uint8Array {
  return concat([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], pngChunk('IHDR', be32(4), be32(3), [8, 6, 0, 0, 0]), ...chunks, pngChunk('IEND'));
}

export const pngText = (key: string, value: string) => pngChunk('tEXt', latin1(key), [0], latin1(value));
export const pngXmp = (packet: string) => pngChunk('iTXt', latin1('XML:com.adobe.xmp'), [0, 0, 0, 0, 0], utf8(packet));

export function webp(...chunks: [string, Uint8Array][]): Uint8Array {
  const body = concat(
    ...chunks.map(([type, data]) => concat(latin1(type), le32(data.length), data, data.length % 2 ? [0] : [])),
  );
  return concat(latin1('RIFF'), le32(body.length + 4), latin1('WEBP'), body);
}

/** A VP8X header for a 4 x 3 canvas. */
export const vp8x = (): [string, Uint8Array] => ['VP8X', Uint8Array.of(0x0c, 0, 0, 0, 3, 0, 0, 2, 0, 0)];

/** A minimal ISO base media file with an `avif` brand and the given bytes in an `mdat`-like box. */
export function avif(...payload: Uint8Array[]): Uint8Array {
  return concat(box('ftyp', latin1('avif'), be32(0), latin1('avifmif1')), box('free', ...payload));
}

/** A small deterministic pseudo-random generator, so the robustness tests are repeatable. */
export function prng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
