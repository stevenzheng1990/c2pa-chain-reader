// JPEG frame header and quantisation tables: dimensions and an estimate of the quality setting.

import { u16be } from './bytes.ts';

const STD_LUMA = [
  16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24,
  35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99,
];
const ZIGZAG = [
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30,
  37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
];

/** Estimates the libjpeg quality setting (1 to 100) from a luminance quantisation table in zigzag order. */
export function qualityFromTable(q: number[]): number {
  if (q.every((x) => x <= 1)) return 100;
  let sq = 0;
  let st = 0;
  for (let k = 0; k < 64; k++) {
    sq += q[k];
    st += STD_LUMA[ZIGZAG[k]];
  }
  const scale = (sq * 100) / st;
  const quality = scale <= 100 ? (200 - scale) / 2 : 5000 / scale;
  return Math.max(1, Math.min(100, Math.round(quality)));
}

export interface JpegFrame {
  width?: number;
  height?: number;
  /** Estimated quality setting, from the luminance quantisation table. */
  quality?: number;
  progressive?: boolean;
}

/** Width, height and estimated quality of a JPEG byte stream (a whole file or an embedded thumbnail). */
export function jpegFrame(b: Uint8Array): JpegFrame {
  const out: JpegFrame = {};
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
    if (m === 0xdb) {
      let q = s;
      while (q < e) {
        const pq = b[q] >> 4;
        const tq = b[q] & 15;
        const tbl: number[] = [];
        for (let i = 0; i < 64; i++) tbl.push(pq ? u16be(b, q + 1 + i * 2) : b[q + 1 + i]);
        if (tq === 0 && out.quality === undefined) out.quality = qualityFromTable(tbl);
        q += 1 + 64 * (pq ? 2 : 1);
      }
    } else if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      out.height = u16be(b, s + 1);
      out.width = u16be(b, s + 3);
      out.progressive = m === 0xc2 || m === 0xc6 || m === 0xca || m === 0xce;
    }
    p = e;
  }
  return out;
}
