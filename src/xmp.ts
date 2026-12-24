// Flattens an XMP packet into a property map, and pulls out the edit history that Adobe apps record.

import { parseXml, walk, type XNode } from './xml.ts';

export interface XmpHistoryEvent {
  /** For example `created`, `saved`, `converted` or `derived`. */
  action?: string;
  when?: string;
  /** The app that performed the step, as it names itself. */
  agent?: string;
  changed?: string;
}
export interface Xmp {
  /** Every property, keyed by its prefixed name (`xmp:CreatorTool`, `Iptc4xmpExt:DigitalSourceType`). Lists are joined with `; `. */
  props: Map<string, string>;
  /** `xmpMM:History`, oldest first. */
  history: XmpHistoryEvent[];
  /** Number of entries in `photoshop:DocumentAncestors`. */
  ancestors: number;
}

const childText = (n: XNode): string => (n.text + n.children.map(childText).join(' ')).replace(/\s+/g, ' ').trim();

function liValues(container: XNode): string[] {
  const out: string[] = [];
  for (const li of container.children.filter((c) => c.name === 'rdf:li')) {
    const attrs = Object.entries(li.attrs).filter(([k]) => !k.startsWith('xml') && !k.startsWith('rdf:'));
    if (attrs.length) out.push(attrs.map(([k, v]) => `${k.split(':').pop()}=${v}`).join(', '));
    else out.push(childText(li));
  }
  return out.filter(Boolean);
}

export function parseXmp(src: string): Xmp {
  const props = new Map<string, string>();
  const history: Xmp['history'] = [];
  let ancestors = 0;
  const root = parseXml(src);
  const put = (k: string, v: string) => {
    const val = v.trim();
    if (!val || k.startsWith('xmlns') || k === 'rdf:about' || k === 'rdf:parseType' || k === 'xml:lang') return;
    props.set(k, props.has(k) ? `${props.get(k)}; ${val}` : val);
  };
  const readProp = (p: XNode, prefix = '') => {
    const key = prefix + p.name;
    if (p.name === 'xmpMM:History') {
      for (const li of walk(p)) {
        if (li.name !== 'rdf:li') continue;
        const ev: XmpHistoryEvent = {};
        const get = (k: string) => li.attrs[`stEvt:${k}`] ?? li.children.find((c) => c.name === `stEvt:${k}`)?.text.trim();
        ev.action = get('action');
        ev.when = get('when');
        ev.agent = get('softwareAgent');
        ev.changed = get('changed');
        if (ev.action || ev.agent) history.push(ev);
      }
      return;
    }
    if (p.name === 'photoshop:DocumentAncestors') {
      ancestors += [...walk(p)].filter((x) => x.name === 'rdf:li').length;
      return;
    }
    const container = p.children.find((c) => c.name === 'rdf:Seq' || c.name === 'rdf:Bag' || c.name === 'rdf:Alt');
    if (container) {
      const vals = liValues(container);
      if (vals.length) put(key, vals.slice(0, 20).join('; ') + (vals.length > 20 ? ` (+${vals.length - 20} more)` : ''));
      return;
    }
    const nested = p.attrs['rdf:parseType'] === 'Resource' ? p : p.children.find((c) => c.name === 'rdf:Description');
    if (nested) {
      for (const [k, v] of Object.entries(nested.attrs)) put(`${key}/${k}`, v);
      for (const c of nested.children) readProp(c, `${key}/`);
      return;
    }
    if (p.attrs['rdf:resource']) return put(key, p.attrs['rdf:resource']);
    const attrs = Object.entries(p.attrs).filter(([k]) => !k.startsWith('xmlns') && !k.startsWith('rdf:') && !k.startsWith('xml:'));
    if (attrs.length && !p.children.length && !p.text.trim()) {
      for (const [k, v] of attrs) put(`${key}/${k}`, v);
      return;
    }
    put(key, childText(p));
  };
  for (const d of walk(root)) {
    if (d.name !== 'rdf:Description') continue;
    for (const [k, v] of Object.entries(d.attrs)) put(k, v);
    for (const c of d.children) readProp(c);
  }
  return { props, history, ancestors };
}
