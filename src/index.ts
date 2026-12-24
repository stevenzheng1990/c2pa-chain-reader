// c2pa-chain-reader: reads an image's full C2PA Content Credentials history, its IPTC AI labels and
// its EXIF, from bytes already in memory. No upload, no dependencies.

export { readImageMetadata, readContentCredentials, detectFormat } from './read.ts';
export type { Format, ImageInput, ImageMetadata, PngText } from './read.ts';

export { readC2pa, manifestChain, findJumbf, jumbfFromApp11, C2PA_ACTIONS } from './c2pa.ts';
export type { C2paAction, C2paErrorCode, C2paInfo, C2paIngredient, C2paManifest, C2paName, C2paTrainingEntry } from './c2pa.ts';

export { aiDeclarations, softwareFields, aiToolIn, editorIn, isAiPngText } from './ai.ts';
export type { AiDeclaration } from './ai.ts';

export { sourceType, parseIrb, SOURCE_TYPES } from './iptc.ts';
export type { IptcField, SourceType } from './iptc.ts';

export { parseTiff, formatTag, exifDate, dmsToDecimal, gpsCoordinates, EXIF_LABELS, ORIENTATION } from './exif.ts';
export type { ExifResult, ExifTag, IfdName } from './exif.ts';

export { parseXmp } from './xmp.ts';
export type { Xmp, XmpHistoryEvent } from './xmp.ts';

export { jpegFrame, qualityFromTable } from './jpeg.ts';
export type { JpegFrame } from './jpeg.ts';

export { decodeCbor, CborError } from './cbor.ts';
export type { Tagged } from './cbor.ts';
