// Reads C2PA Content Credentials (a JUMBF manifest store) far enough to show who signed each manifest
// and what it claims: the active manifest and every earlier manifest kept in the store.
// It does NOT validate signatures or hashes. Use a validator for that.

import { ascii, bytesOf, concat, find, u16be, u32be, utf16be, utf8 } from './bytes.ts';
import { decodeCbor, untag } from './cbor.ts';

export interface C2paAction {
  action: string;
  when?: string;
  agent?: string;
  sourceType?: string;
  description?: string;
}
export interface C2paName {
  o?: string;
  cn?: string;
  ou?: string;
  c?: string;
}
export interface C2paIngredient {
  title?: string;
  /** `parentOf`, `componentOf` or `inputTo`. */
  relationship?: string;
  format?: string;
  /** Label of the ingredient's own manifest, when the ingredient assertion points to one in this store. */
  manifest?: string;
}
export interface C2paTrainingEntry {
  /** For example `c2pa.ai_generative_training`. */
  entry: string;
  /** `allowed`, `notAllowed` or `constrained`. */
  use: string;
}
export interface C2paManifest {
  /** The manifest's JUMBF label, usually a `urn:uuid:` or `urn:c2pa:` identifier. */
  label: string;
  /** The claim generator: the app or SDK that wrote this manifest. */
  generator?: string;
  title?: string;
  format?: string;
  /** Subject of the signing certificate. Read from the certificate, not verified. */
  signer?: C2paName;
  /** Issuer of the signing certificate. */
  issuer?: C2paName;
  /** Start of the signing certificate's validity period, `YYYY-MM-DD`. */
  validFrom?: string;
  validTo?: string;
  actions: C2paAction[];
  ingredients: C2paIngredient[];
  authors: string[];
  training: C2paTrainingEntry[];
  /** Labels of every assertion in the manifest, in store order. */
  assertions: string[];
}
export type C2paErrorCode = 'unreadable' | 'damaged';
export interface C2paInfo {
  /** Size of the manifest store in bytes. */
  bytes: number;
  /** Number of manifests in the store. */
  manifests: number;
  /** The active manifest: the last one in the store, written by whichever app saved the file last. */
  active?: C2paManifest;
  /** The other manifests in the store, oldest first: records of the files this one was made from. */
  earlier: C2paManifest[];
  error?: string;
  errorCode?: C2paErrorCode;
}

interface Box {
  type: string;
  start: number;
  cs: number;
  end: number;
}

function boxes(b: Uint8Array, start: number, end: number): Box[] {
  const out: Box[] = [];
  let p = start;
  while (p + 8 <= end && out.length < 10000) {
    let len = u32be(b, p);
    const type = ascii(b, p + 4, p + 8);
    let hdr = 8;
    if (len === 1) {
      if (p + 16 > end) break;
      len = u32be(b, p + 8) * 2 ** 32 + u32be(b, p + 12);
      hdr = 16;
    } else if (len === 0) len = end - p;
    if (len < hdr || p + len > end) break;
    out.push({ type, start: p, cs: p + hdr, end: p + len });
    p += len;
  }
  return out;
}

interface Super {
  label: string;
  uuid: string;
  children: Box[];
}

function superbox(b: Uint8Array, box: Box): Super | null {
  if (box.type !== 'jumb') return null;
  const kids = boxes(b, box.cs, box.end);
  const d = kids[0];
  if (!d || d.type !== 'jumd' || d.end - d.cs < 17) return null;
  const uuid = ascii(b, d.cs, d.cs + 4);
  const toggles = b[d.cs + 16];
  let label = '';
  if (toggles & 0x02) {
    let e = d.cs + 17;
    while (e < d.end && b[e] !== 0) e++;
    label = utf8(b, d.cs + 17, e);
  }
  return { label, uuid, children: kids.slice(1) };
}

function content(b: Uint8Array, s: Super): unknown {
  for (const c of s.children) {
    try {
      if (c.type === 'cbor') return decodeCbor(b, c.cs, c.end);
      if (c.type === 'json') return JSON.parse(utf8(b, c.cs, c.end));
    } catch {
      return undefined;
    }
  }
  return undefined;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Uint8Array) ? (v as Record<string, unknown>) : {});

function agentName(v: unknown): string | undefined {
  if (typeof v === 'string') return v;
  const o = obj(v);
  const name = str(o.name);
  if (!name) return undefined;
  const version = str(o.version);
  return version ? `${name} ${version}` : name;
}

// --- X.509 subject/issuer from DER ---------------------------------------------------------------

interface Der {
  tag: number;
  cs: number;
  end: number;
}
function der(b: Uint8Array, p: number, limit: number): Der | null {
  if (p + 2 > limit) return null;
  const tag = b[p];
  let len = b[p + 1];
  let cs = p + 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n < 1 || n > 4 || cs + n > limit) return null;
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + b[cs + i];
    cs += n;
  }
  if (cs + len > limit) return null;
  return { tag, cs, end: cs + len };
}
function derChildren(b: Uint8Array, node: Der): Der[] {
  const out: Der[] = [];
  let p = node.cs;
  while (p < node.end && out.length < 200) {
    const d = der(b, p, node.end);
    if (!d) break;
    out.push(d);
    p = d.end;
  }
  return out;
}
function derString(b: Uint8Array, d: Der): string {
  if (d.tag === 0x1e) return utf16be(b, d.cs, d.end);
  return utf8(b, d.cs, d.end);
}
function derName(b: Uint8Array, name: Der): C2paName {
  const out: C2paName = {};
  for (const set of derChildren(b, name)) {
    for (const atv of derChildren(b, set)) {
      const [oid, val] = derChildren(b, atv);
      if (!oid || !val || oid.tag !== 0x06 || oid.end - oid.cs !== 3) continue;
      if (b[oid.cs] !== 0x55 || b[oid.cs + 1] !== 0x04) continue;
      const k = b[oid.cs + 2];
      const s = derString(b, val);
      if (k === 0x03) out.cn = s;
      else if (k === 0x0a) out.o = s;
      else if (k === 0x0b) out.ou = s;
      else if (k === 0x06) out.c = s;
    }
  }
  return out;
}
function derTime(b: Uint8Array, d: Der): string | undefined {
  const s = ascii(b, d.cs, d.end);
  const m = d.tag === 0x17 ? /^(\d{2})(\d{2})(\d{2})/.exec(s) : /^(\d{4})(\d{2})(\d{2})/.exec(s);
  if (!m) return undefined;
  const y = d.tag === 0x17 ? (Number(m[1]) < 50 ? '20' : '19') + m[1] : m[1];
  return `${y}-${m[2]}-${m[3]}`;
}
function certInfo(cert: Uint8Array): { subject: C2paName; issuer: C2paName; from?: string; to?: string } | null {
  const top = der(cert, 0, cert.length);
  if (!top || top.tag !== 0x30) return null;
  const tbs = derChildren(cert, top)[0];
  if (!tbs || tbs.tag !== 0x30) return null;
  const f = derChildren(cert, tbs);
  let i = f[0]?.tag === 0xa0 ? 1 : 0;
  i += 2; // serial, signature algorithm
  const issuer = f[i];
  const validity = f[i + 1];
  const subject = f[i + 2];
  if (!issuer || !subject) return null;
  const times = validity ? derChildren(cert, validity) : [];
  return {
    subject: derName(cert, subject),
    issuer: derName(cert, issuer),
    from: times[0] ? derTime(cert, times[0]) : undefined,
    to: times[1] ? derTime(cert, times[1]) : undefined,
  };
}

function signerFromCose(v: unknown): ReturnType<typeof certInfo> {
  const arr = untag(v);
  if (!Array.isArray(arr) || arr.length < 3) return null;
  const headers: Record<string, unknown>[] = [];
  if (arr[0] instanceof Uint8Array && arr[0].length) {
    try {
      headers.push(obj(decodeCbor(arr[0])));
    } catch {
      /* ignore */
    }
  }
  headers.push(obj(arr[1]));
  for (const h of headers) {
    const chain = h['33'] ?? h['x5chain'];
    const first = Array.isArray(chain) ? chain[0] : chain;
    if (first instanceof Uint8Array) {
      const info = certInfo(first);
      if (info) return info;
    }
  }
  return null;
}

// --- Locating the store --------------------------------------------------------------------------

/** Reassembles JUMBF from JPEG APP11 segments (payload after the 2-byte length). */
export function jumbfFromApp11(segments: Uint8Array[]): Uint8Array | null {
  const groups = new Map<number, { z: number; data: Uint8Array }[]>();
  for (const s of segments) {
    if (s.length < 16 || s[0] !== 0x4a || s[1] !== 0x50) continue;
    const en = u16be(s, 2);
    const z = u32be(s, 4);
    const list = groups.get(en) ?? [];
    list.push({ z, data: s.subarray(8) });
    groups.set(en, list);
  }
  for (const list of groups.values()) {
    list.sort((a, b) => a.z - b.z);
    const parts = list.map((x, i) => {
      if (i === 0) return x.data;
      const hdr = u32be(x.data, 0) === 1 ? 16 : 8;
      return x.data.subarray(hdr);
    });
    const all = concat(parts);
    if (find(all, bytesOf('c2pa'), 0, 64) >= 0) return all;
  }
  return null;
}

const JUMB = bytesOf('jumb');
/** Finds a C2PA manifest store anywhere in a file (used for HEIF, AVIF, TIFF and unknown containers). */
export function findJumbf(b: Uint8Array): Uint8Array | null {
  let i = 0;
  while ((i = find(b, JUMB, i)) >= 0) {
    if (i >= 4 && b[i + 8] === 0x6a && b[i + 9] === 0x75 && b[i + 10] === 0x6d && b[i + 11] === 0x64 && b[i + 12] === 0x63 && b[i + 13] === 0x32 && b[i + 14] === 0x70 && b[i + 15] === 0x61) {
      const start = i - 4;
      let len = u32be(b, start);
      if (len === 1) len = u32be(b, start + 8) * 2 ** 32 + u32be(b, start + 12);
      if (len === 0) len = b.length - start;
      if (start + len <= b.length && len > 16) return b.subarray(start, start + len);
    }
    i += 4;
  }
  return null;
}

// --- Reading the store ---------------------------------------------------------------------------

// The active manifest is the last one in the store; the others are the records of its ingredients,
// e.g. the generator's or camera's original record inside a file that an editor re-saved.
export function readC2pa(store: Uint8Array): C2paInfo {
  const info: C2paInfo = { bytes: store.length, manifests: 0, earlier: [] };
  try {
    const top = boxes(store, 0, store.length)[0];
    const s = top && superbox(store, top);
    if (!s || s.label !== 'c2pa') {
      info.error = 'The Content Credentials block could not be read.';
      info.errorCode = 'unreadable';
      return info;
    }
    const manifests = s.children.map((c) => superbox(store, c)).filter((x): x is Super => !!x);
    info.manifests = manifests.length;
    const m = manifests[manifests.length - 1];
    if (!m) return info;
    info.active = readManifest(store, m);
    for (const e of manifests.slice(0, -1).slice(-20)) {
      try {
        info.earlier.push(readManifest(store, e));
      } catch {
        /* an unreadable earlier record does not hide the active one */
      }
    }
  } catch {
    info.error = 'The Content Credentials block is damaged or uses a format this reader does not support.';
    info.errorCode = 'damaged';
  }
  return info;
}

/**
 * Every manifest in the store, newest first: the active manifest, then the earlier ones in reverse
 * store order. For a file that was generated, then opened and re-saved by an editor, index 0 is the
 * editor's manifest and the generator's original manifest comes after it.
 */
export function manifestChain(info: C2paInfo | undefined): C2paManifest[] {
  if (!info?.active) return [];
  return [info.active, ...[...info.earlier].reverse()];
}

/** The manifest label inside a hashed URI such as `self#jumbf=/c2pa/urn:uuid:1234`. */
function manifestLabelOf(uri: string | undefined): string | undefined {
  return uri ? /jumbf=\/?c2pa\/([^/]+)/.exec(uri)?.[1] : undefined;
}

function readManifest(store: Uint8Array, m: Super): C2paManifest {
  const out: C2paManifest = { label: m.label, actions: [], ingredients: [], authors: [], training: [], assertions: [] };
  for (const child of m.children) {
    const part = superbox(store, child);
    if (!part) continue;
    if (part.label.startsWith('c2pa.claim')) {
      const claim = obj(content(store, part));
      const gens: string[] = [];
      const cgi = claim['claim_generator_info'];
      for (const g of Array.isArray(cgi) ? cgi : cgi ? [cgi] : []) {
        const n = agentName(g);
        if (n) gens.push(n);
      }
      out.generator = gens[0] ?? str(claim['claim_generator']);
      out.title = str(claim['dc:title']);
      out.format = str(claim['dc:format']);
    } else if (part.label === 'c2pa.signature') {
      for (const c of part.children) {
        if (c.type !== 'cbor') continue;
        try {
          const sig = signerFromCose(decodeCbor(store, c.cs, c.end));
          if (sig) {
            out.signer = sig.subject;
            out.issuer = sig.issuer;
            out.validFrom = sig.from;
            out.validTo = sig.to;
          }
        } catch {
          /* unreadable signature */
        }
      }
    } else if (part.label === 'c2pa.assertions') {
      for (const ac of part.children) {
        const a = superbox(store, ac);
        if (!a) continue;
        const label = a.label.replace(/__\d+$/, '');
        out.assertions.push(label);
        if (label.startsWith('c2pa.actions')) {
          const list = obj(content(store, a))['actions'];
          if (Array.isArray(list)) {
            for (const raw of list.slice(0, 50)) {
              const x = obj(raw);
              const params = obj(x['parameters']);
              out.actions.push({
                action: str(x['action']) ?? 'unknown',
                when: str(x['when']),
                agent: agentName(x['softwareAgent']),
                sourceType: str(x['digitalSourceType']) ?? str(params['digitalSourceType']),
                description: str(x['description']) ?? str(params['description']),
              });
            }
          }
        } else if (label.startsWith('c2pa.ingredient')) {
          const x = obj(content(store, a));
          const ref = obj(x['activeManifest'] ?? x['c2pa_manifest']);
          out.ingredients.push({ title: str(x['dc:title']) ?? str(x['title']), relationship: str(x['relationship']), format: str(x['dc:format']) ?? str(x['format']), manifest: manifestLabelOf(str(ref['url'])) });
        } else if (label === 'stds.schema-org.CreativeWork') {
          const x = obj(content(store, a));
          const auth = x['author'];
          for (const p of Array.isArray(auth) ? auth : auth ? [auth] : []) {
            const n = str(obj(p)['name']);
            if (n) out.authors.push(n);
          }
        } else if (label.endsWith('training-mining')) {
          const entries = obj(obj(content(store, a))['entries']);
          for (const [k, v] of Object.entries(entries)) {
            const use = str(obj(v)['use']);
            if (use) out.training.push({ entry: k, use });
          }
        }
      }
    }
  }
  return out;
}

/** Plain-English names for the C2PA action vocabulary. */
export const C2PA_ACTIONS: Record<string, string> = {
  'c2pa.created': 'Created',
  'c2pa.opened': 'Opened an existing file',
  'c2pa.placed': 'Placed another image into it',
  'c2pa.edited': 'Edited',
  'c2pa.edited.metadata': 'Edited metadata',
  'c2pa.color_adjustments': 'Colour or tone adjusted',
  'c2pa.cropped': 'Cropped',
  'c2pa.resized': 'Resized',
  'c2pa.filtered': 'Filter applied',
  'c2pa.drawing': 'Drawn on',
  'c2pa.orientation': 'Rotated or flipped',
  'c2pa.converted': 'Converted to another format',
  'c2pa.transcoded': 'Re-encoded',
  'c2pa.repackaged': 'Repackaged',
  'c2pa.published': 'Published',
  'c2pa.removed': 'Content removed',
  'c2pa.redacted': 'Redacted',
  'c2pa.watermarked': 'Watermarked',
  'c2pa.watermarked.bound': 'Invisible watermark added, linked to this record',
  'c2pa.watermarked.unbound': 'Invisible watermark added',
  'c2pa.unknown': 'Unknown edits',
};
