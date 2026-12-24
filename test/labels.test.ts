import assert from 'node:assert/strict';
import { test } from 'node:test';
import { aiDeclarations, aiToolIn, editorIn, isAiPngText, parseXmp, readImageMetadata, softwareFields, sourceType } from '../src/index.ts';
import { jpeg, png, pngText, tiff, xmpPacket } from './helpers.ts';

const NS = 'xmlns:Iptc4xmpExt="http://iptc.org/std/Iptc4xmpExt/2008-02-29/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:xmpMM="http://ns.adobe.com/xap/1.0/mm/" xmlns:stEvt="http://ns.adobe.com/xap/1.0/sType/ResourceEvent#" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/"';
const DST = 'http://cv.iptc.org/newscodes/digitalsourcetype/';

test('sourceType resolves URIs, prefixed codes and bare codes', () => {
  assert.deepEqual(sourceType(`${DST}trainedAlgorithmicMedia`), { code: 'trainedAlgorithmicMedia', label: 'Created using generative AI', ai: 'generated' });
  assert.deepEqual(sourceType(`${DST}compositeWithTrainedAlgorithmicMedia/`), { code: 'compositeWithTrainedAlgorithmicMedia', label: 'Edited using generative AI', ai: 'edited' });
  assert.equal(sourceType('digsrctype:compositeSynthetic').ai, 'edited');
  assert.equal(sourceType(' digitalCapture ').ai, undefined);
  assert.equal(sourceType('digitalCapture').label, 'Digital capture from real life (camera)');
  assert.deepEqual(sourceType(`${DST}somethingNew`), { code: 'somethingNew', label: 'somethingNew', ai: undefined });
});

test('parseXmp reads the IPTC digital source type written as an attribute or as an element', () => {
  const asAttribute = parseXmp(xmpPacket(`<rdf:Description rdf:about="" ${NS} Iptc4xmpExt:DigitalSourceType="${DST}trainedAlgorithmicMedia"/>`));
  const asElement = parseXmp(xmpPacket(`<rdf:Description rdf:about="" ${NS}><Iptc4xmpExt:DigitalSourceType>${DST}compositeWithTrainedAlgorithmicMedia</Iptc4xmpExt:DigitalSourceType></rdf:Description>`));
  assert.equal(sourceType(asAttribute.props.get('Iptc4xmpExt:DigitalSourceType') ?? '').ai, 'generated');
  assert.equal(sourceType(asElement.props.get('Iptc4xmpExt:DigitalSourceType') ?? '').ai, 'edited');
  assert.equal(asAttribute.props.has('rdf:about'), false);
});

test('parseXmp flattens lists, language alternatives and structures, and reads the edit history', () => {
  const xmp = parseXmp(
    xmpPacket(`<rdf:Description rdf:about="" ${NS} xmp:CreatorTool="Example Editor 27.0 (Windows)">
      <dc:subject><rdf:Bag><rdf:li>tree</rdf:li><rdf:li>winter &amp; snow</rdf:li></rdf:Bag></dc:subject>
      <dc:title><rdf:Alt><rdf:li xml:lang="x-default">A &lt;quiet&gt; morning</rdf:li></rdf:Alt></dc:title>
      <xmpMM:History><rdf:Seq>
        <rdf:li stEvt:action="created" stEvt:softwareAgent="Example Editor 27.0 (Windows)" stEvt:when="2026-12-01T10:00:00Z"/>
        <rdf:li rdf:parseType="Resource"><stEvt:action>saved</stEvt:action><stEvt:softwareAgent>Example Editor 27.0 (Windows)</stEvt:softwareAgent><stEvt:changed>/</stEvt:changed></rdf:li>
      </rdf:Seq></xmpMM:History>
      <photoshop:DocumentAncestors><rdf:Bag><rdf:li>xmp.did:1</rdf:li><rdf:li>xmp.did:2</rdf:li></rdf:Bag></photoshop:DocumentAncestors>
    </rdf:Description>`),
  );
  assert.equal(xmp.props.get('xmp:CreatorTool'), 'Example Editor 27.0 (Windows)');
  assert.equal(xmp.props.get('dc:subject'), 'tree; winter & snow');
  assert.equal(xmp.props.get('dc:title'), 'A <quiet> morning');
  assert.deepEqual(xmp.history, [
    { action: 'created', when: '2026-12-01T10:00:00Z', agent: 'Example Editor 27.0 (Windows)', changed: undefined },
    { action: 'saved', when: undefined, agent: 'Example Editor 27.0 (Windows)', changed: '/' },
  ]);
  assert.equal(xmp.ancestors, 2);
});

test('parseXmp does not expand entity declarations and tolerates broken markup', () => {
  const hostile = parseXmp(`<!DOCTYPE x [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;">]><x:xmpmeta><rdf:RDF><rdf:Description dc:title="&b;"/></rdf:RDF></x:xmpmeta>`);
  assert.equal(hostile.props.get('dc:title'), '&b;');
  assert.doesNotThrow(() => parseXmp('<x:xmpmeta><rdf:RDF><rdf:Description dc:title="unterminated'));
  assert.doesNotThrow(() => parseXmp(''));
});

test('names generators and editors from software strings', () => {
  assert.equal(aiToolIn('Midjourney v7'), 'Midjourney');
  assert.equal(aiToolIn('ChatGPT'), 'OpenAI (ChatGPT)');
  assert.equal(aiToolIn('Adobe Firefly 3'), 'Adobe Firefly');
  assert.equal(aiToolIn('ComfyUI'), 'Stable Diffusion');
  assert.equal(aiToolIn('Adobe Photoshop 27.0 (Windows)'), undefined);
  assert.equal(editorIn('Adobe Photoshop 27.0 (Windows)'), 'Adobe Photoshop');
  assert.equal(editorIn('GIMP 3.0'), 'GIMP');
  assert.equal(editorIn('Example Phone OS 19'), undefined);
});

test('aiDeclarations reports PNG generation settings and software fields', async () => {
  const sd = await readImageMetadata(png(pngText('parameters', 'a harbour\nNegative prompt: blurry\nSteps: 20, Sampler: DPM++ 2M, Model: someCheckpoint'), pngText('Software', 'ComfyUI')));
  assert.equal(sd.pngText.filter(isAiPngText).length, 1);
  assert.deepEqual(aiDeclarations(sd), [
    { kind: 'png-text', keys: ['parameters'], model: 'someCheckpoint' },
    { kind: 'software', tool: 'Stable Diffusion', value: 'ComfyUI' },
  ]);

  const exifOnly = await readImageMetadata(jpeg({ exif: tiff({ ifd0: { 0x0131: 'Midjourney' } }) }));
  assert.deepEqual(softwareFields(exifOnly), ['Midjourney']);
  assert.deepEqual(aiDeclarations(exifOnly), [{ kind: 'software', tool: 'Midjourney', value: 'Midjourney' }]);

  const camera = await readImageMetadata(jpeg({ exif: tiff({ ifd0: { 0x010f: 'Example', 0x0131: 'Phone OS 19.1' } }) }));
  assert.deepEqual(aiDeclarations(camera), []);
});

test('aiDeclarations separates "generated" from "edited with AI" in XMP', async () => {
  const edited = await readImageMetadata(jpeg({ xmp: xmpPacket(`<rdf:Description rdf:about="" ${NS} Iptc4xmpExt:DigitalSourceType="${DST}compositeWithTrainedAlgorithmicMedia"/>`) }));
  const found = aiDeclarations(edited);
  assert.equal(found.length, 1);
  assert.ok(found[0].kind === 'iptc');
  assert.equal(found[0].sourceType.ai, 'edited');

  const capture = await readImageMetadata(jpeg({ xmp: xmpPacket(`<rdf:Description rdf:about="" ${NS} Iptc4xmpExt:DigitalSourceType="${DST}digitalCapture"/>`) }));
  assert.deepEqual(aiDeclarations(capture), []);
});
