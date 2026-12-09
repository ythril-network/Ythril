/**
 * The fixed labels sameAs and differentFrom resolve to owl:sameAs and owl:differentFrom, and an own term that already claims one of those
 * IRIs keeps it while the fixed label falls back to its vocabulary IRI, so no two terms share an IRI (bundle-277, Q-1098; design shared
 * groundwork F3, F4; amendments A4, A21, A25).
 *
 * ## The rule
 *
 * - `resolveTermIri(meta, 'edge', 'sameAs')` is owl:sameAs and `differentFrom` owl:differentFrom, for a meta with RDF on whose fixed labels
 *   are resolved in (withRdfFixedDefinitions); the fixed definitions themselves carry no `iri` (F3: the fingerprint does not change).
 * - An own edge label whose `iri` is owl:sameAs keeps it; the fixed label sameAs then answers its vocabulary IRI (F4), and termClashes finds
 *   no clash. An unrelated edit to that schema (a type added) changes neither answer (A21).
 * - The IRIs own terms claim are computed once per resolved meta (A4, a WeakMap on the meta, A25), never scanned per triple: across hundreds
 *   of resolutions the type maps are enumerated at most once each.
 *
 * ## Seen red
 *
 * Expected on 05fb57eb7: term-iri.ts has no fixed-term row, so the fixed labels resolve to `<vocab>edge/sameAs` and `<vocab>edge/differentFrom`.
 *
 * Run: node --test testing/standalone/an-own-term-at-owl-sameas-keeps-it-and-the-fixed-label-falls-back.test.js (after the server and schema builds)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const schemaPackage = await import('../../schema/dist/index.js');
const termIri = await import('../../server/dist/rdf/term-iri.js').catch(() => ({}));

const OWL_SAME_AS = 'http://www.w3.org/2002/07/owl#sameAs';
const OWL_DIFFERENT_FROM = 'http://www.w3.org/2002/07/owl#differentFrom';
const BASE = 'https://rdf.example.org/ld/fixedterms/';
const VOCAB = `${BASE}vocab/`;

/** A meta with RDF on, `edge` as its own labels, the fixed labels resolved in as the export and the fingerprint resolve them. */
const metaWith = (edge, entity = { Person: {} }) => schemaPackage.withRdfFixedDefinitions({
  rdf: { enabled: true, base: BASE, vocab: VOCAB, baseEpoch: 0 }, typeSchemas: { entity, edge },
});
function resolve(meta, label) {
  assert.equal(typeof termIri.resolveTermIri, 'function', 'resolveTermIri is not exported by server/src/rdf/term-iri.ts');
  return termIri.resolveTermIri(meta, 'edge', label);
}

describe('the fixed labels resolve to OWL\'s own properties', () => {
  it('sameAs is owl:sameAs and differentFrom owl:differentFrom, and the fixed definitions carry no iri', () => {
    const meta = metaWith({ knows: {} });
    assert.ok(meta.typeSchemas.edge.sameAs && meta.typeSchemas.edge.differentFrom, 'the resolved meta holds the fixed labels (a floor)');
    for (const label of ['sameAs', 'differentFrom']) assert.equal(schemaPackage.RDF_FIXED_DEFINITIONS[label].iri, undefined, `${label}'s fixed definition carries an iri (F3)`);
    assert.equal(resolve(meta, 'differentFrom'), OWL_DIFFERENT_FROM, 'differentFrom resolves to its vocab IRI, not owl:differentFrom');
    assert.equal(resolve(meta, 'sameAs'), OWL_SAME_AS);
    assert.equal(resolve(meta, 'knows'), `${VOCAB}edge/knows`, 'an own label keeps its vocabulary IRI (a control)');
  });

  it('an own term at owl:sameAs keeps it, the fixed label falls back to its vocabulary IRI, and nothing clashes', () => {
    const meta = metaWith({ related: { iri: OWL_SAME_AS } });
    assert.equal(resolve(meta, 'related'), OWL_SAME_AS, 'the own term lost the IRI it declares');
    assert.equal(resolve(meta, 'sameAs'), `${VOCAB}edge/sameAs`, 'the fixed label shares an IRI with an own term');
    assert.equal(resolve(meta, 'differentFrom'), OWL_DIFFERENT_FROM, 'the other fixed label falls back though nothing claims its IRI');
    assert.equal(typeof termIri.termClashes, 'function', 'termClashes is not exported by server/src/rdf/term-iri.ts');
    assert.deepEqual(termIri.termClashes(meta), [], 'the fixed label and the own term clash');
  });

  it('an unrelated edit to that schema changes neither answer (A21)', () => {
    const edited = metaWith({ related: { iri: OWL_SAME_AS }, likes: {} }, { Person: {}, Org: { description: 'added' } });
    assert.equal(resolve(edited, 'related'), OWL_SAME_AS);
    assert.equal(resolve(edited, 'sameAs'), `${VOCAB}edge/sameAs`);
    assert.equal(resolve(edited, 'differentFrom'), OWL_DIFFERENT_FROM);
    assert.deepEqual(termIri.termClashes(edited), []);
  });

  it('the IRIs own terms claim are read once per resolved meta, never per resolution (A4)', () => {
    const meta = metaWith({ related: { iri: OWL_SAME_AS }, knows: {}, likes: {} }, { Person: {}, Org: {} });
    let enumerations = 0;
    const counted = (target) => new Proxy(target, { ownKeys(t) { enumerations++; return Reflect.ownKeys(t); } });
    const typeSchemas = Object.fromEntries(Object.entries(meta.typeSchemas).map(([kind, types]) => [kind, counted(types)]));
    const watched = { ...meta, typeSchemas: counted(typeSchemas) };
    for (let i = 0; i < 300; i++) for (const label of ['sameAs', 'differentFrom', 'related', 'knows', 'likes']) resolve(watched, label);
    assert.equal(resolve(watched, 'differentFrom'), OWL_DIFFERENT_FROM, 'the fixed row answers on the watched meta too');
    const kinds = Object.keys(typeSchemas).length + 1;
    assert.ok(enumerations <= kinds, `1 500 resolutions enumerated the type maps ${enumerations} times (at most ${kinds}: once per resolved meta)`);
  });

  // L5 (fix round 1): the resolved meta is the key of every per-meta cache (the type closure, the label readings, the claimed term addresses),
  // so the same input meta must give the same resolved object, or each request rebuilds them.
  it('the same input meta resolves to the same object, and an edited meta to a fresh one (L5)', () => {
    const input = { rdf: { enabled: true, base: BASE, vocab: VOCAB, baseEpoch: 0 }, typeSchemas: { entity: { Person: {} }, edge: { knows: {} } } };
    const first = schemaPackage.withRdfFixedDefinitions(input);
    assert.ok(first.typeSchemas.edge.sameAs, 'the fixed labels are merged in');
    assert.equal(schemaPackage.withRdfFixedDefinitions(input), first, 'two calls with one meta returned two objects, so every cache keyed on the result is rebuilt per call');
    const edited = { ...input, typeSchemas: { ...input.typeSchemas, edge: { knows: {}, likes: {} } } };
    const second = schemaPackage.withRdfFixedDefinitions(edited);
    assert.notEqual(second, first);
    assert.ok(second.typeSchemas.edge.likes && second.typeSchemas.edge.sameAs, 'an edited meta is merged afresh');
    assert.equal(first.typeSchemas.edge.likes, undefined, 'the first answer was not changed by the second');
    const own = { ...input, typeSchemas: { ...input.typeSchemas, edge: { sameAs: { description: 'mine' } } } };
    assert.equal(schemaPackage.withRdfFixedDefinitions(own).typeSchemas.edge.sameAs.description, 'mine', 'an own definition is never overwritten');
  });

  // L8 (fix round 1): the fixed-term row is derived from the list of fixed labels, so the two name the same labels.
  it('the fixed-term row names exactly the fixed labels (L8)', () => {
    assert.deepEqual(Object.keys(termIri.FIXED_TERM_IRIS).sort(), [...schemaPackage.RDF_FIXED_LABELS].sort(), 'FIXED_TERM_IRIS and RDF_FIXED_LABELS name different labels');
    assert.equal(termIri.FIXED_TERM_IRIS.sameAs, OWL_SAME_AS);
    assert.equal(termIri.FIXED_TERM_IRIS.differentFrom, OWL_DIFFERENT_FROM);
  });
});
