// Minimal CBOR (RFC 8949) decoder for reading C2PA manifests. Tags are returned as { tag, value }.

export interface Tagged {
  tag: number;
  value: unknown;
}

export class CborError extends Error {}

export function decodeCbor(b: Uint8Array, start = 0, end = b.length): unknown {
  let p = start;
  let depth = 0;
  const need = (n: number) => {
    if (p + n > end) throw new CborError('truncated');
  };
  const readArg = (info: number): number => {
    if (info < 24) return info;
    if (info === 24) {
      need(1);
      return b[p++];
    }
    if (info === 25) {
      need(2);
      const v = (b[p] << 8) | b[p + 1];
      p += 2;
      return v;
    }
    if (info === 26) {
      need(4);
      const v = ((b[p] << 24) >>> 0) + ((b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]);
      p += 4;
      return v;
    }
    if (info === 27) {
      need(8);
      let v = 0;
      for (let i = 0; i < 8; i++) v = v * 256 + b[p + i];
      p += 8;
      return v;
    }
    throw new CborError('bad length');
  };
  const half = (h: number) => {
    const s = h & 0x8000 ? -1 : 1;
    const e = (h >> 10) & 0x1f;
    const f = h & 0x3ff;
    if (e === 0) return s * 2 ** -14 * (f / 1024);
    if (e === 31) return f ? NaN : s * Infinity;
    return s * 2 ** (e - 15) * (1 + f / 1024);
  };
  const item = (): unknown => {
    if (++depth > 64) throw new CborError('too deep');
    need(1);
    const ib = b[p++];
    const major = ib >> 5;
    const info = ib & 31;
    let out: unknown;
    if (major === 7) {
      if (info === 20) out = false;
      else if (info === 21) out = true;
      else if (info === 22) out = null;
      else if (info === 23) out = undefined;
      else if (info === 25) {
        need(2);
        out = half((b[p] << 8) | b[p + 1]);
        p += 2;
      } else if (info === 26) {
        need(4);
        out = new DataView(b.buffer, b.byteOffset + p, 4).getFloat32(0);
        p += 4;
      } else if (info === 27) {
        need(8);
        out = new DataView(b.buffer, b.byteOffset + p, 8).getFloat64(0);
        p += 8;
      } else if (info < 24) out = undefined;
      else if (info === 24) {
        need(1);
        p++;
        out = undefined;
      } else throw new CborError('bad simple');
    } else if (info === 31 && (major === 2 || major === 3)) {
      const parts: Uint8Array[] = [];
      while (true) {
        need(1);
        if (b[p] === 0xff) {
          p++;
          break;
        }
        const part = item();
        if (part instanceof Uint8Array) parts.push(part);
        else if (typeof part === 'string') parts.push(new TextEncoder().encode(part));
      }
      const all = new Uint8Array(parts.reduce((n, x) => n + x.length, 0));
      let o = 0;
      for (const x of parts) {
        all.set(x, o);
        o += x.length;
      }
      out = major === 2 ? all : new TextDecoder().decode(all);
    } else if (info === 31 && (major === 4 || major === 5)) {
      if (major === 4) {
        const arr: unknown[] = [];
        while (true) {
          need(1);
          if (b[p] === 0xff) {
            p++;
            break;
          }
          arr.push(item());
        }
        out = arr;
      } else {
        const obj: Record<string, unknown> = {};
        while (true) {
          need(1);
          if (b[p] === 0xff) {
            p++;
            break;
          }
          const k = item();
          obj[String(k)] = item();
        }
        out = obj;
      }
    } else {
      const n = readArg(info);
      if (major === 0) out = n;
      else if (major === 1) out = -1 - n;
      else if (major === 2) {
        need(n);
        out = b.slice(p, p + n);
        p += n;
      } else if (major === 3) {
        need(n);
        out = new TextDecoder().decode(b.subarray(p, p + n));
        p += n;
      } else if (major === 4) {
        if (n > 100000) throw new CborError('array too long');
        const arr: unknown[] = [];
        for (let i = 0; i < n; i++) arr.push(item());
        out = arr;
      } else if (major === 5) {
        if (n > 100000) throw new CborError('map too long');
        const obj: Record<string, unknown> = {};
        for (let i = 0; i < n; i++) {
          const k = item();
          obj[String(k)] = item();
        }
        out = obj;
      } else if (major === 6) {
        out = { tag: n, value: item() } satisfies Tagged;
      }
    }
    depth--;
    return out;
  };
  return item();
}

export const untag = (v: unknown): unknown => (v && typeof v === 'object' && 'tag' in (v as object) && 'value' in (v as object) ? (v as Tagged).value : v);
