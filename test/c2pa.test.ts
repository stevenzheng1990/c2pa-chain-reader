import assert from 'node:assert/strict';
import { test } from 'node:test';
import { aiDeclarations, findJumbf, jumbfFromApp11, manifestChain, readC2pa, readContentCredentials, readImageMetadata, sourceType } from '../src/index.ts';
import { EDITOR_LABEL, GENERATOR_LABEL, app11Segments, box, cborAssertion, concat, editorManifest, generatorManifest, jpeg, jsonAssertion, jumb, latin1, manifest, manifestStore, resavedStore, xlBox } from './helpers.ts';

test('reads a single manifest: generator, actions, source type and certificate names', () => {
  const info = readC2pa(manifestStore(generatorManifest()));
  assert.equal(info.error, undefined);
  assert.equal(info.manifests, 1);
  assert.deepEqual(info.earlier, []);
  const m = info.active;
  assert.ok(m);
  assert.equal(m.label, GENERATOR_LABEL);
  assert.equal(m.generator, 'Example Image Generator 2.1');
  assert.equal(m.title, 'image.png');
  assert.equal(m.format, 'image/png');
  assert.deepEqual(m.signer, { c: 'US', o: 'Example AI Lab', cn: 'Example AI Lab Signing' });
  assert.deepEqual(m.issuer, { o: 'Example Trust Services', cn: 'Example Issuing CA' });
  assert.equal(m.validFrom, '2026-03-01');
  assert.equal(m.validTo, '2027-03-01');
  assert.deepEqual(m.actions, [
    { action: 'c2pa.created', when: '2026-12-01T10:00:00Z', agent: 'Example Image Model', sourceType: 'http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia', description: undefined },
    { action: 'c2pa.converted', when: undefined, agent: undefined, sourceType: undefined, description: undefined },
  ]);
  assert.deepEqual(m.assertions, ['c2pa.actions.v2', 'c2pa.hash.data']);
});

test('a re-saved file keeps the original manifest: the active one alone hides the AI declaration', () => {
  const info = readC2pa(resavedStore());
  assert.equal(info.manifests, 2);

  // The active manifest is the editor's. Nothing in it says the picture was generated.
  const active = info.active;
  assert.ok(active);
  assert.equal(active.label, EDITOR_LABEL);
  assert.equal(active.generator, 'Example_Photo_Editor/27.0 c2pa-rs/0.40');
  assert.equal(active.signer?.o, 'Example Editor Corp');
  assert.deepEqual(active.actions.map((a) => a.action), ['c2pa.opened']);
  assert.equal(active.actions[0].description, 'Opened a pre-existing file');
  assert.ok(active.actions.every((a) => !a.sourceType));

  // Its ingredient points at the manifest of the file it was made from.
  assert.deepEqual(active.ingredients, [{ title: 'image.png', relationship: 'parentOf', format: 'image/png', manifest: GENERATOR_LABEL }]);

  // That manifest is still in the store, and it holds the generative AI source type.
  assert.equal(info.earlier.length, 1);
  const original = info.earlier[0];
  assert.equal(original.label, GENERATOR_LABEL);
  assert.equal(original.signer?.o, 'Example AI Lab');
  assert.equal(sourceType(original.actions[0].sourceType ?? '').ai, 'generated');

  assert.deepEqual(manifestChain(info).map((m) => m.label), [EDITOR_LABEL, GENERATOR_LABEL]);
});

test('aiDeclarations finds the declaration in the earlier manifest of a re-saved JPEG', async () => {
  const meta = await readImageMetadata(jpeg({ store: resavedStore() }));
  const found = aiDeclarations(meta);
  assert.equal(found.length, 1);
  const d = found[0];
  assert.equal(d.kind, 'c2pa');
  assert.ok(d.kind === 'c2pa');
  assert.equal(d.index, 1, 'index 1 is the first manifest behind the active one');
  assert.equal(d.manifest.label, GENERATOR_LABEL);
  assert.equal(d.action.action, 'c2pa.created');
  assert.deepEqual(d.sourceType, { code: 'trainedAlgorithmicMedia', label: 'Created using generative AI', ai: 'generated' });
});

test('manifests come back oldest first in `earlier` and newest first in the chain', () => {
  const a = 'urn:uuid:aaaaaaaa-0000-4000-8000-000000000001';
  const b = 'urn:uuid:bbbbbbbb-0000-4000-8000-000000000002';
  const c = 'urn:uuid:cccccccc-0000-4000-8000-000000000003';
  const info = readC2pa(manifestStore(generatorManifest(a), editorManifest(a, b), editorManifest(b, c)));
  assert.equal(info.manifests, 3);
  assert.equal(info.active?.label, c);
  assert.deepEqual(info.earlier.map((m) => m.label), [a, b]);
  assert.deepEqual(manifestChain(info).map((m) => m.label), [c, b, a]);
  assert.equal(info.active?.ingredients[0].manifest, b);
  assert.equal(info.earlier[1].ingredients[0].manifest, a);
});

test('reads the certificate from either COSE header and the v3 ingredient reference', () => {
  const inProtected = readC2pa(manifestStore(manifest({ label: 'urn:uuid:p', signer: { o: 'Org P' }, certIn: 'protected' })));
  const inUnprotected = readC2pa(manifestStore(manifest({ label: 'urn:uuid:u', signer: { o: 'Org U' }, certIn: 'unprotected' })));
  assert.equal(inProtected.active?.signer?.o, 'Org P');
  assert.equal(inUnprotected.active?.signer?.o, 'Org U');

  const v3 = readC2pa(manifestStore(manifest({ label: 'urn:c2pa:x', assertions: [cborAssertion('c2pa.ingredient.v3', { title: 'parent.jpg', format: 'image/jpeg', relationship: 'parentOf', activeManifest: { url: 'self#jumbf=/c2pa/urn:c2pa:parent', hash: new Uint8Array(32) } })] })));
  assert.deepEqual(v3.active?.ingredients, [{ title: 'parent.jpg', relationship: 'parentOf', format: 'image/jpeg', manifest: 'urn:c2pa:parent' }]);
});

test('reads authors, training-and-mining entries, JSON assertions and numbered assertion labels', () => {
  const info = readC2pa(
    manifestStore(
      manifest({
        label: 'urn:uuid:assertions',
        claim: { claim_generator: 'Example Camera App/1.0' },
        assertions: [
          jsonAssertion('stds.schema-org.CreativeWork', { '@type': 'CreativeWork', author: [{ '@type': 'Person', name: 'A. Photographer' }] }),
          cborAssertion('cawg.training-mining', { entries: { 'cawg.ai_generative_training': { use: 'notAllowed' }, 'cawg.data_mining': { use: 'allowed' } } }),
          cborAssertion('c2pa.actions', { actions: [{ action: 'c2pa.created', digitalSourceType: 'http://cv.iptc.org/newscodes/digitalsourcetype/digitalCapture' }] }),
          cborAssertion('c2pa.ingredient__1', { 'dc:title': 'second.jpg', relationship: 'componentOf' }),
        ],
      }),
    ),
  );
  const m = info.active;
  assert.ok(m);
  assert.equal(m.generator, 'Example Camera App/1.0');
  assert.deepEqual(m.authors, ['A. Photographer']);
  assert.deepEqual(m.training, [
    { entry: 'cawg.ai_generative_training', use: 'notAllowed' },
    { entry: 'cawg.data_mining', use: 'allowed' },
  ]);
  assert.deepEqual(m.assertions, ['stds.schema-org.CreativeWork', 'cawg.training-mining', 'c2pa.actions', 'c2pa.ingredient']);
  assert.deepEqual(m.ingredients, [{ title: 'second.jpg', relationship: 'componentOf', format: undefined, manifest: undefined }]);
  assert.equal(m.signer, undefined, 'an unsigned manifest simply has no signer');
  assert.equal(sourceType(m.actions[0].sourceType ?? '').ai, undefined, 'a camera capture is not an AI declaration');
});

test('reassembles a store split across JPEG APP11 segments, in any order', async () => {
  const store = resavedStore();
  const one = await readContentCredentials(jpeg({ store }));
  const many = await readContentCredentials(jpeg({ store, chunk: 200 }));
  assert.ok(one && many);
  assert.equal(many.bytes, store.length);
  assert.deepEqual(many, one);

  const payloads = app11Segments(store, 150).map((s) => s.subarray(4));
  assert.ok(payloads.length > 3);
  assert.deepEqual(jumbfFromApp11([...payloads].reverse()), store);

  // An unrelated JUMBF box in another APP11 box instance does not get mixed in.
  const other = app11Segments(jumb('json', 'other-box', box('json', latin1('{}'))), 150, 2).map((s) => s.subarray(4));
  assert.deepEqual(jumbfFromApp11([...other, ...payloads]), store);
  assert.equal(jumbfFromApp11(other), null);
});

test('finds a store by scanning, including one whose box uses a 64-bit length', () => {
  const store = resavedStore();
  const file = concat(latin1('leading bytes jumb that are not a store'), store, latin1('trailing bytes'));
  assert.deepEqual(findJumbf(file), store);

  const inner = store.subarray(8);
  const big = xlBox('jumb', inner);
  const info = readC2pa(big);
  assert.equal(info.manifests, 2);
  assert.equal(info.active?.label, EDITOR_LABEL);
  assert.equal(findJumbf(latin1('no credentials here')), null);
});

test('reports unreadable stores without throwing', () => {
  const notC2pa = readC2pa(jumb('json', 'something-else', box('json', latin1('{}'))));
  assert.equal(notC2pa.errorCode, 'unreadable');
  assert.equal(notC2pa.active, undefined);
  assert.deepEqual(manifestChain(notC2pa), []);
  assert.deepEqual(manifestChain(undefined), []);

  assert.equal(readC2pa(new Uint8Array(0)).errorCode, 'unreadable');
  assert.equal(readC2pa(latin1('garbage that is not a box at all')).errorCode, 'unreadable');

  const empty = readC2pa(manifestStore());
  assert.equal(empty.manifests, 0);
  assert.equal(empty.active, undefined);
  assert.equal(empty.error, undefined);
});

test('a damaged earlier manifest does not hide the active one', () => {
  const broken = jumb('c2ma', 'urn:uuid:broken', jumb('c2as', 'c2pa.assertions', jumb('cbor', 'c2pa.actions', box('cbor', [0xa1, 0x67]))));
  const info = readC2pa(manifestStore(broken, editorManifest()));
  assert.equal(info.active?.label, EDITOR_LABEL);
  assert.equal(info.earlier.length, 1);
  assert.equal(info.earlier[0].label, 'urn:uuid:broken');
  assert.deepEqual(info.earlier[0].actions, []);
});
