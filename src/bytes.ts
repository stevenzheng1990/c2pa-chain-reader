// Low-level byte helpers used by the readers. Nothing here touches the network or the file system.

export const u16be = (b: Uint8Array, p: number) => (b[p] << 8) | b[p + 1];
export const u16le = (b: Uint8Array, p: number) => b[p] | (b[p + 1] << 8);
export const u32be = (b: Uint8Array, p: number) => ((b[p] << 24) >>> 0) + ((b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]);
export const u32le = (b: Uint8Array, p: number) => ((b[p + 3] << 24) >>> 0) + ((b[p + 2] << 16) | (b[p + 1] << 8) | b[p]);
export const u24le = (b: Uint8Array, p: number) => b[p] | (b[p + 1] << 8) | (b[p + 2] << 16);

const utf8Decoder = new TextDecoder('utf-8');
const utf16beDecoder = new TextDecoder('utf-16be');
const utf16leDecoder = new TextDecoder('utf-16le');

export function ascii(b: Uint8Array, start = 0, end = b.length): string {
  let s = '';
  const e = Math.min(end, b.length);
  for (let i = start; i < e; i++) s += String.fromCharCode(b[i]);
  return s;
}
export const utf8 = (b: Uint8Array, start = 0, end = b.length) => utf8Decoder.decode(b.subarray(start, Math.min(end, b.length)));
export const utf16be = (b: Uint8Array, start = 0, end = b.length) => utf16beDecoder.decode(b.subarray(start, Math.min(end, b.length)));
export const utf16le = (b: Uint8Array, start = 0, end = b.length) => utf16leDecoder.decode(b.subarray(start, Math.min(end, b.length)));

/** Text that may be UTF-8 or Latin-1; falls back to Latin-1 when UTF-8 decoding produces replacement characters. */
export function text(b: Uint8Array, start = 0, end = b.length): string {
  const s = utf8(b, start, end);
  return s.includes('�') ? ascii(b, start, end) : s;
}

export const bytesOf = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));

/** Index of `needle` in `hay` between `from` and `to`, or -1. */
export function find(hay: Uint8Array, needle: Uint8Array, from = 0, to = hay.length): number {
  const n = needle.length;
  const last = Math.min(to, hay.length) - n;
  const first = needle[0];
  outer: for (let i = Math.max(0, from); i <= last; i++) {
    if (hay[i] !== first) continue;
    for (let j = 1; j < n; j++) if (hay[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}

export const startsWith = (b: Uint8Array, p: number, s: string) => {
  if (p + s.length > b.length) return false;
  for (let i = 0; i < s.length; i++) if (b[p + i] !== s.charCodeAt(i)) return false;
  return true;
};

export async function inflate(data: Uint8Array, format: 'deflate' | 'deflate-raw' = 'deflate'): Promise<Uint8Array | null> {
  try {
    const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream(format));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    return null;
  }
}

export function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
