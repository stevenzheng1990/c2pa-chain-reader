// Collects every place a file declares generative AI: the IPTC digital source type in XMP, the
// source types in each C2PA manifest (including the earlier ones), Stable Diffusion style PNG text,
// and software fields that name a generator.

import { manifestChain, type C2paAction, type C2paManifest } from './c2pa.ts';
import { formatTag } from './exif.ts';
import { sourceType, type SourceType } from './iptc.ts';
import type { ImageMetadata, PngText } from './read.ts';

// Names that, when they appear in a software or generator field, point to a generative AI tool.
const AI_TOOLS: [RegExp, string][] = [
  [/midjourney/i, 'Midjourney'],
  [/dall[·\-\s]?e/i, 'DALL·E'],
  [/chatgpt|openai|gpt-?4o|gpt-image/i, 'OpenAI (ChatGPT)'],
  [/firefly/i, 'Adobe Firefly'],
  [/imagen|gemini|nano banana/i, 'Google Gemini / Imagen'],
  [/stable[\s-]?diffusion|sdxl|automatic1111|comfyui|forge/i, 'Stable Diffusion'],
  [/novelai/i, 'NovelAI'],
  [/leonardo\.?ai/i, 'Leonardo.Ai'],
  [/ideogram/i, 'Ideogram'],
  [/flux\.?1|black forest labs/i, 'FLUX'],
  [/bing image creator|microsoft designer|copilot/i, 'Microsoft Designer / Copilot'],
  [/runway/i, 'Runway'],
  [/krea/i, 'Krea'],
  [/invokeai/i, 'InvokeAI'],
  [/grok|xai|aurora/i, 'Grok (xAI)'],
  [/meta ai|imagine with meta/i, 'Meta AI'],
];
const EDITORS: [RegExp, string][] = [
  [/photoshop/i, 'Adobe Photoshop'],
  [/lightroom/i, 'Adobe Lightroom'],
  [/camera raw/i, 'Adobe Camera Raw'],
  [/gimp/i, 'GIMP'],
  [/affinity/i, 'Affinity Photo'],
  [/snapseed/i, 'Snapseed'],
  [/picsart/i, 'Picsart'],
  [/canva/i, 'Canva'],
  [/pixelmator/i, 'Pixelmator'],
  [/capture one/i, 'Capture One'],
  [/darktable/i, 'darktable'],
  [/luminar/i, 'Luminar'],
  [/facetune/i, 'Facetune'],
  [/meitu|beautycam/i, 'Meitu'],
  [/photopea/i, 'Photopea'],
  [/paint\.net/i, 'Paint.NET'],
  [/vsco/i, 'VSCO'],
  [/fotor/i, 'Fotor'],
];

/** The generative AI tool a software or generator string names, if any. */
export const aiToolIn = (s: string): string | undefined => AI_TOOLS.find(([re]) => re.test(s))?.[1];
/** The image editor a software string names, if any. */
export const editorIn = (s: string): string | undefined => EDITORS.find(([re]) => re.test(s))?.[1];

const AI_PNG_KEYS = new Set(['parameters', 'prompt', 'workflow', 'invokeai_metadata', 'sd-metadata', 'Dream', 'negative_prompt', 'generation_data', 'sd_metadata']);

/** True for PNG text entries that hold AI generation settings (AUTOMATIC1111, ComfyUI, InvokeAI, NovelAI). */
export function isAiPngText(t: PngText): boolean {
  return AI_PNG_KEYS.has(t.key) || /Steps: \d+.*Sampler:/s.test(t.value) || (t.key === 'Software' && /novelai/i.test(t.value));
}

export type AiDeclaration =
  | {
      /** The IPTC digital source type in the file's XMP. */
      kind: 'iptc';
      sourceType: SourceType;
    }
  | {
      /** An action in a C2PA manifest whose digital source type declares generative AI. */
      kind: 'c2pa';
      sourceType: SourceType;
      manifest: C2paManifest;
      action: C2paAction;
      /** Position in `manifestChain()`: 0 is the active manifest, higher numbers are earlier manifests. */
      index: number;
    }
  | {
      /** Generation settings stored as PNG text. */
      kind: 'png-text';
      keys: string[];
      /** The checkpoint named in an AUTOMATIC1111-style `parameters` entry. */
      model?: string;
    }
  | {
      /** A software, creator-tool or claim-generator field that names a generative AI tool. */
      kind: 'software';
      tool: string;
      /** The field's value as stored. */
      value: string;
    };

/**
 * Every explicit AI declaration in the file, in a fixed order: the IPTC source type in XMP, the C2PA
 * manifests, PNG generation settings, then software fields. At most one `c2pa` entry is returned per
 * manifest, in chain order, so the first `c2pa` entry is the one nearest the active manifest.
 *
 * An empty result does not mean the image is not AI: most AI images carry no label, and labels are
 * lost when a file is screenshotted or re-encoded.
 */
export function aiDeclarations(meta: ImageMetadata): AiDeclaration[] {
  const out: AiDeclaration[] = [];

  const dst = meta.xmp?.props.get('Iptc4xmpExt:DigitalSourceType');
  if (dst) {
    const st = sourceType(dst);
    if (st.ai) out.push({ kind: 'iptc', sourceType: st });
  }

  manifestChain(meta.c2pa).forEach((manifest, index) => {
    for (const action of manifest.actions) {
      const st = action.sourceType ? sourceType(action.sourceType) : undefined;
      if (st?.ai) {
        out.push({ kind: 'c2pa', sourceType: st, manifest, action, index });
        break;
      }
    }
  });

  const aiPng = meta.pngText.filter(isAiPngText);
  if (aiPng.length) {
    const params = aiPng.find((t) => t.key === 'parameters')?.value ?? '';
    const model = /Model: ([^,\n]+)/.exec(params)?.[1]?.trim();
    out.push({ kind: 'png-text', keys: aiPng.map((t) => t.key), model: model || undefined });
  }

  const seen = new Set<string>();
  for (const value of softwareFields(meta)) {
    const tool = aiToolIn(value);
    if (tool && !seen.has(tool)) {
      seen.add(tool);
      out.push({ kind: 'software', tool, value });
    }
  }
  return out;
}

/** The free-text fields in which an app names itself: EXIF Software, XMP CreatorTool, C2PA generators, XMP history, PNG text. */
export function softwareFields(meta: ImageMetadata): string[] {
  const software = meta.exif?.get('Software');
  return [
    software ? formatTag(software, meta.exif) : undefined,
    meta.xmp?.props.get('xmp:CreatorTool'),
    meta.c2pa?.active?.generator,
    ...(meta.c2pa?.earlier ?? []).flatMap((e) => [e.generator, ...e.actions.map((a) => a.agent)]),
    ...(meta.xmp?.history.map((h) => h.agent) ?? []),
    ...meta.pngText.filter((t) => ['Software', 'Source', 'Comment', 'Description', 'Title'].includes(t.key)).map((t) => t.value.slice(0, 300)),
  ].filter((x): x is string => !!x);
}
