// IPTC: the digital source type vocabulary (the field that carries "made with AI" labels in both XMP
// and C2PA), and the older IIM records that Photoshop stores in a JPEG's APP13 segment.

import { startsWith, text, u16be, u32be } from './bytes.ts';

export interface SourceType {
  /** The last segment of the IPTC URI, for example `trainedAlgorithmicMedia`. */
  code: string;
  /** Plain-English meaning, or the code itself when it is not in the vocabulary. */
  label: string;
  /** Set when the type declares generative AI: fully generated, or edited with it. */
  ai?: 'generated' | 'edited';
}

/** IPTC digital source types (cv.iptc.org/newscodes/digitalsourcetype). */
export const SOURCE_TYPES: Record<string, { label: string; ai?: 'generated' | 'edited' }> = {
  digitalCapture: { label: 'Digital capture from real life (camera)' },
  computationalCapture: { label: 'Multi-frame computational capture from real life' },
  negativeFilm: { label: 'Scanned from a negative' },
  positiveFilm: { label: 'Scanned from a slide' },
  print: { label: 'Scanned from a print' },
  minorHumanEdits: { label: 'Original with minor human edits' },
  humanEdits: { label: 'Human-edited media' },
  compositeWithTrainedAlgorithmicMedia: { label: 'Edited using generative AI', ai: 'edited' },
  algorithmicallyEnhanced: { label: 'Algorithmically altered' },
  softwareImage: { label: 'Created by software' },
  digitalArt: { label: 'Digital art' },
  digitalCreation: { label: 'Digital creation' },
  dataDrivenMedia: { label: 'Data-driven media' },
  trainedAlgorithmicMedia: { label: 'Created using generative AI', ai: 'generated' },
  algorithmicMedia: { label: 'Pure algorithmic media' },
  screenCapture: { label: 'Screen capture' },
  virtualRecording: { label: 'Virtual event recording' },
  composite: { label: 'Composite of elements' },
  compositeCapture: { label: 'Composite of captured elements' },
  compositeSynthetic: { label: 'Composite including generative AI elements', ai: 'edited' },
};

/** Resolves a digital source type given as a full IPTC URI, a `prefix:code` or a bare code. */
export function sourceType(v: string): SourceType {
  const code = v.trim().replace(/\/$/, '').split(/[/:]/).pop() ?? v;
  const t = SOURCE_TYPES[code];
  return { code, label: t?.label ?? code, ai: t?.ai };
}

export interface IptcField {
  /** IIM record 2 dataset number, for example 80 for the by-line. */
  dataset: number;
  label: string;
  /** Repeated datasets (such as keywords) are joined with `; `. */
  value: string;
}

const IIM: Record<number, string> = {
  5: 'Object name', 25: 'Keywords', 40: 'Special instructions', 55: 'Date created', 60: 'Time created', 62: 'Digital creation date',
  65: 'Originating program', 70: 'Program version', 80: 'By-line (creator)', 85: 'By-line title', 90: 'City', 92: 'Sub-location',
  95: 'Province or state', 100: 'Country code', 101: 'Country', 103: 'Transmission reference', 105: 'Headline', 110: 'Credit',
  115: 'Source', 116: 'Copyright notice', 118: 'Contact', 120: 'Caption', 122: 'Caption writer',
};

/** Reads Photoshop image resource blocks (`8BIM`), returning the IPTC IIM fields and the resource IDs seen. */
export function parseIrb(b: Uint8Array, s: number, e: number): { iptc: IptcField[]; resources: number[] } {
  const iptc: IptcField[] = [];
  const resources: number[] = [];
  let p = s;
  while (p + 12 <= e && startsWith(b, p, '8BIM')) {
    const id = u16be(b, p + 4);
    const nameLen = b[p + 6];
    let q = p + 7 + nameLen;
    if ((nameLen + 1) % 2) q++;
    const size = u32be(b, q);
    const ds = q + 4;
    const de = ds + size;
    if (de > e) break;
    resources.push(id);
    if (id === 0x0404) {
      let r = ds;
      const merged = new Map<number, string[]>();
      while (r + 5 <= de && b[r] === 0x1c) {
        const rec = b[r + 1];
        const set = b[r + 2];
        let len = u16be(b, r + 3);
        let vs = r + 5;
        if (len & 0x8000) {
          const n = len & 0x7fff;
          len = 0;
          for (let i = 0; i < n; i++) len = len * 256 + b[vs + i];
          vs += n;
        }
        if (vs + len > de) break;
        if (rec === 2 && IIM[set]) {
          const list = merged.get(set) ?? [];
          list.push(text(b, vs, vs + len).trim());
          merged.set(set, list);
        }
        r = vs + len;
      }
      for (const [set, vals] of merged) iptc.push({ dataset: set, label: IIM[set], value: vals.filter(Boolean).join('; ') });
    }
    p = de + (size % 2);
  }
  return { iptc: iptc.filter((f) => f.value), resources };
}
