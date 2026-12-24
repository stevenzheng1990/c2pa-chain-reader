# c2pa-chain-reader

Read an image's **full C2PA Content Credentials history**, its IPTC AI labels and its EXIF, in the browser or in Node. The file never leaves the device, and the package has no dependencies.

Most readers show the *active* manifest, the one written by whichever app saved the file last. This one reads every manifest in the store, so an AI label written by the generator is still found after an editor has re-saved the file and added a manifest of its own.

- **Live demo:** <https://aiphotoreal.com/check-photo-metadata> runs this package in your browser. Drop a file on it.
- **Background:** [What C2PA is](https://aiphotoreal.com/what-is-c2pa) explains manifests, ingredients and what a record does and does not prove, with three real files opened.

```ts
import { readImageMetadata, aiDeclarations } from 'c2pa-chain-reader';

const meta = await readImageMetadata(file); // a File, Blob, ArrayBuffer or Uint8Array
const declared = aiDeclarations(meta);      // every place the file says "made with AI"
```

## What it reads

| | |
|---|---|
| **C2PA Content Credentials** | Every manifest in the store: claim generator, actions and their digital source types, ingredients and the manifest each one points to, authors, training-and-mining entries, and the subject, issuer and validity dates of the signing certificate |
| **IPTC** | The digital source type in XMP (`trainedAlgorithmicMedia` and the rest of the vocabulary), plus IIM fields from a JPEG's Photoshop segment |
| **EXIF** | All tags in IFD0, the Exif, GPS and Interop sub-IFDs and the thumbnail IFD, with formatted values and decimal GPS coordinates |
| **XMP** | A flat property map, the `xmpMM:History` edit history and the Photoshop ancestor count |
| **Other** | PNG text chunks (where Stable Diffusion front ends store prompts), ICC profile name, JPEG quality estimate, dimensions |

Containers: JPEG (APP11 JUMBF, including stores split across segments), PNG (`caBX`), WebP (`C2PA` chunk). HEIF, AVIF, TIFF and unrecognised files are scanned for a manifest store, EXIF and XMP.

## What it does not do

It **does not validate signatures or content hashes.** It tells you what a manifest claims and whose certificate signed it, not whether the signature is valid, the signer is trusted, or the pixels still match. For that, use a validator such as [Content Credentials Verify](https://contentcredentials.org/verify) or the [c2pa-rs](https://github.com/contentauth/c2pa-rs) SDK. It also makes no network requests, so manifests stored remotely are not fetched.

A file with no AI declaration is not thereby a real photograph. Most AI images carry no label at all, and a screenshot or a re-encode removes the ones that exist.

## Install

```sh
npm install c2pa-chain-reader
```

ESM only. Works in current browsers and in Node 18 or later. TypeScript types are included.

## Usage

### In the browser

```ts
import { readImageMetadata, aiDeclarations, manifestChain } from 'c2pa-chain-reader';

input.addEventListener('change', async () => {
  const file = input.files?.[0];
  if (!file) return;

  const meta = await readImageMetadata(file);

  for (const manifest of manifestChain(meta.c2pa)) {
    console.log(manifest.signer?.o, manifest.generator, manifest.actions.map((a) => a.action));
  }

  for (const d of aiDeclarations(meta)) {
    if (d.kind === 'c2pa') console.log(`manifest ${d.index}: ${d.sourceType.label}`);
    if (d.kind === 'iptc') console.log(`XMP: ${d.sourceType.label}`);
  }
});
```

The file is read with `file.arrayBuffer()` and parsed in memory. Nothing is uploaded.

### In Node

```ts
import { readFile } from 'node:fs/promises';
import { readContentCredentials } from 'c2pa-chain-reader';

const credentials = await readContentCredentials(await readFile('photo.jpg'));
console.log(credentials?.manifests ?? 0, 'manifests');
```

## Why the newest manifest is not enough

Take a picture made in ChatGPT, open it in Photoshop and save it. Ask most tools whether the result is labelled as AI, and the answer is no. The label is still in the file. It is just not where they look.

A C2PA manifest store is a list. When an app saves a file that already has Content Credentials, the specification has it keep the existing manifests as the history of its *ingredient* and append a new manifest of its own. The **active manifest is the last one in the store**, so after the save it is the editor's manifest, and the editor only records what the editor did.

Here is that file. [`Christmas tree by ChatGPT-2026 01.jpg`](https://commons.wikimedia.org/wiki/File:Christmas_tree_by_ChatGPT-2026_01.jpg) on Wikimedia Commons is a ChatGPT image that was opened and saved in Photoshop 27.11. Its store holds two manifests (output from this package, read on 24 December 2026):

```text
manifest store, 39,329 bytes
│
├─ [earlier]  urn:c2pa:646ac6cc-…           signed by: OpenAI OpCo, LLC
│     claim generator: OpenAI Media Service API
│     c2pa.created              agent: ChatGPT gpt-image
│                               digitalSourceType: trainedAlgorithmicMedia   ← the AI label
│     c2pa.converted
│     c2pa.watermarked.unbound
│
└─ [active]   urn:c2pa:ec2f7adb-…           signed by: a self-signed local certificate
      claim generator: Adobe Photoshop 27.11.0
      c2pa.opened               (no digitalSourceType)
      ingredient: xtree.png, parentOf  →  urn:c2pa:646ac6cc-…
```

Everything a typical check looks at points away from AI. The EXIF `Software` tag and the XMP `CreatorTool` both say `Adobe Photoshop 27.11 (Windows)`, the XMP has no IPTC digital source type, and the active manifest has one action, `c2pa.opened`, with no source type:

```ts
import { readContentCredentials } from 'c2pa-chain-reader';

const credentials = await readContentCredentials(file);

// Reading only the active manifest:
const active = credentials?.active;
active?.generator;                                  // 'Adobe Photoshop 27.11.0'
active?.actions.map((a) => a.action);               // ['c2pa.opened']
active?.actions.some((a) => a.sourceType);          // false: nothing here mentions AI
```

The generator's manifest is one step back, and the active manifest's ingredient names it:

```ts
import { aiDeclarations, manifestChain, readImageMetadata } from 'c2pa-chain-reader';

const meta = await readImageMetadata(file);

// Newest first: the active manifest, then every earlier one.
const [editor, original] = manifestChain(meta.c2pa);

editor.ingredients[0];
// { title: 'xtree.png', relationship: 'parentOf', format: 'image/png',
//   manifest: 'urn:c2pa:646ac6cc-0c17-491c-a2b2-469771f4a13c' }

original.label;                                     // 'urn:c2pa:646ac6cc-0c17-491c-a2b2-469771f4a13c'
original.signer?.o;                                 // 'OpenAI OpCo, LLC'
original.actions[0];
// { action: 'c2pa.created', agent: 'ChatGPT gpt-image',
//   sourceType: 'http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia' }

// Or let the package walk the chain:
const [found] = aiDeclarations(meta);
// { kind: 'c2pa', index: 1, sourceType: { code: 'trainedAlgorithmicMedia',
//   label: 'Created using generative AI', ai: 'generated' }, manifest: {…}, action: {…} }
```

`index: 1` says the declaration sits one manifest behind the active one. A reader that stops at index 0 reports this file as an ordinary Photoshop export.

The same structure shows up without any AI involved. A Pixel 10 photo that was re-encoded after capture holds the camera's manifest (`c2pa.created`, `computationalCapture`) behind a newer one (`c2pa.opened`, `c2pa.transcoded`), and the capture record is only in the earlier manifest. The [guide to C2PA](https://aiphotoreal.com/what-is-c2pa) opens one such file.

Two limits on what this shows. The earlier manifest survives only when the editor writes Content Credentials on save; an editor or platform that does not support C2PA drops the whole store, and then there is nothing to read. And since this package does not verify signatures, treat what it finds as the file's own claim until a validator has checked it.

## API

### Reading a file

```ts
readImageMetadata(input: Uint8Array | ArrayBuffer | Blob): Promise<ImageMetadata>
readContentCredentials(input): Promise<C2paInfo | undefined>
detectFormat(bytes: Uint8Array): 'JPEG' | 'PNG' | 'WebP' | 'HEIF' | 'AVIF' | 'GIF' | 'TIFF' | 'BMP' | 'Unknown'
```

`readImageMetadata` returns everything in one object:

| Field | Type | |
|---|---|---|
| `format`, `size`, `width`, `height` | | Container, byte size and pixel dimensions |
| `c2pa` | `C2paInfo` | Content Credentials, when the file has a manifest store |
| `exif` | `ExifResult` | `tags`, `get(name)`, `thumbnail` |
| `xmp` | `Xmp` | `props` (a `Map`), `history`, `ancestors` |
| `xmpPacket` | `string` | The XMP packet as stored |
| `iptc` | `IptcField[]` | IIM fields from a JPEG's Photoshop segment |
| `pngText` | `{ key, value }[]` | PNG `tEXt`, `zTXt` and `iTXt` entries |
| `icc`, `iccDescription`, `iccProfileName` | | The colour profile and its name |
| `jpegQuality`, `progressive`, `jpegComments` | | JPEG details |
| `saveForWeb`, `multiPicture`, `facebookMarker`, `animated`, `xmpExtended` | `boolean` | Markers found while walking the container |
| `hasMetadata` | `boolean` | False when the file carries none of the above |

A damaged or truncated file gives a partial result, not an exception.

### Content Credentials

```ts
interface C2paInfo {
  bytes: number;              // size of the manifest store
  manifests: number;          // how many manifests it holds
  active?: C2paManifest;      // the last manifest in the store
  earlier: C2paManifest[];    // the others, oldest first
  error?: string;             // set when the store could not be parsed
  errorCode?: 'unreadable' | 'damaged';
}

interface C2paManifest {
  label: string;              // the manifest's URN
  generator?: string;         // claim generator: the app or SDK that wrote it
  title?: string;
  format?: string;
  signer?: C2paName;          // { o, cn, ou, c } from the signing certificate's subject
  issuer?: C2paName;
  validFrom?: string;         // certificate validity, YYYY-MM-DD
  validTo?: string;
  actions: C2paAction[];      // { action, when, agent, sourceType, description }
  ingredients: C2paIngredient[]; // { title, relationship, format, manifest }
  authors: string[];
  training: { entry: string; use: string }[];
  assertions: string[];       // every assertion label in the manifest
}
```

- `manifestChain(info)` returns every manifest newest first: the active one, then the earlier ones in reverse store order. Up to 20 earlier manifests are read.
- `C2PA_ACTIONS` maps action codes such as `c2pa.transcoded` to plain English.
- `readC2pa(store)` parses a JUMBF manifest store you already hold. `jumbfFromApp11(segments)` reassembles one from JPEG APP11 payloads, and `findJumbf(bytes)` scans any byte buffer for one.

### AI declarations

```ts
aiDeclarations(meta: ImageMetadata): AiDeclaration[]
```

Returns every explicit declaration, in this order:

| `kind` | Source | Extra fields |
|---|---|---|
| `iptc` | `Iptc4xmpExt:DigitalSourceType` in XMP | `sourceType` |
| `c2pa` | An action's digital source type, at most one entry per manifest, in chain order | `sourceType`, `manifest`, `action`, `index` |
| `png-text` | Generation settings in PNG text (AUTOMATIC1111, ComfyUI, InvokeAI, NovelAI) | `keys`, `model` |
| `software` | A software, creator-tool or claim-generator field that names a generative AI tool | `tool`, `value` |

`sourceType(value)` resolves an IPTC digital source type given as a URI, a prefixed code or a bare code to `{ code, label, ai }`, where `ai` is `'generated'` for `trainedAlgorithmicMedia`, `'edited'` for `compositeWithTrainedAlgorithmicMedia` and `compositeSynthetic`, and `undefined` otherwise. `SOURCE_TYPES` is the vocabulary. `aiToolIn(text)` and `editorIn(text)` name the generator or editor a software string mentions.

### EXIF, XMP and the rest

- `parseTiff(bytes, start, end?)` reads a raw EXIF block. `formatTag(tag, exif)` turns a value into text (`f/1.8`, `1/120 s`), `gpsCoordinates(exif)` returns decimal `{ lat, lon }`, `exifDate(value)` normalises timestamps, and `EXIF_LABELS` gives plain-English tag names.
- `parseXmp(packet)` flattens an XMP packet. The XML reader resolves only the five predefined entities, so entity-expansion input is inert.
- `jpegFrame(bytes)` returns width, height and a quality estimate from the quantisation table.
- `decodeCbor(bytes)` is the CBOR decoder used for assertions.
- `c2pa-chain-reader/bytes` exports the byte helpers the readers are built on (`find`, `concat`, `u32be` and so on).

## Design notes

- **No dependencies.** The package uses only platform APIs (`TextDecoder`, `DecompressionStream`, `Blob`).
- **Built for untrusted input.** Files arrive straight from a file picker. The parsers cap lengths, nesting depth and loop counts, and the test suite reads every truncation of its sample files plus several thousand corrupted copies without an exception.
- **Tests ship no image files.** Every fixture is assembled in memory from the JUMBF, CBOR, COSE, X.509, TIFF and container structures, so the suite carries no third-party content and no real certificates.

## Development

```sh
npm install
npm test           # node --test, runs the TypeScript sources directly (Node 22.18 or later)
npm run typecheck
npm run build      # emits dist/ with .js, .d.ts and source maps
```

## License

MIT
