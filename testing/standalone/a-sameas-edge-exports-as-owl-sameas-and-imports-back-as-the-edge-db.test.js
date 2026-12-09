/**
 * A sameAs or differentFrom edge exports as an owl:sameAs or owl:differentFrom triple and imports back as the edge, beside the other use of
 * owl:sameAs, a record's source address (bundle-277, Q-1098; design shared groundwork, amendments A1, A10, A12, A21; Q-967 for the address).
 *
 * ## The rule
 *
 * - **Export.** The fixed labels are OWL's own properties: a stored `sameAs` edge between two records is `<a> owl:sameAs <b>`, a
 *   `differentFrom` edge `<a> owl:differentFrom <c>`, beside `<a> owl:sameAs <foreign>` for a kept source address. No statement uses the
 *   vocabulary's edge/sameAs or edge/differentFrom, and with reification no reifier is typed owl:sameAs (a property used as a class).
 * - **Import.** An owl:sameAs whose object is a record address (recordOfAddress: this space's base, or `<sourceBase>entity/<id>`) is the edge;
 *   any other object stays a source address, with today's reasons (A12: a foreign subject of the same file too). The file imported twice
 *   converges (one edge each), a re-import stating the symmetric edge reversed keeps one edge (A10), and one file stating both orientations
 *   lands one edge (A21). An owl:sameAs to the subject's own address is no edge: it stays a source address with today's reason, which a
 *   strict space refuses (A1; its own case, since the refusal takes the whole file).
 * - **Strict.** The target is a strict space: the fixed labels are part of its resolved schema while RDF is on, so every edge lands.
 *
 * ## Seen red
 *
 * Expected on 05fb57eb7: the export writes `<a> <vocab/edge/sameAs> <b>`, and an import reads every owl:sameAs as a source address, so no
 * edge lands (probe p2: the foreign object is lost as edge-end-unknown).
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/a-sameas-edge-exports-as-owl-sameas-and-imports-back-as-the-edge-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openRdfImportDoors, rdfMeta, baseOf } from './_rdf-import-doors.mjs';
import { parseRdf } from './_rdf-export-doors.mjs';
import { exportText } from './_rdf-source-fixture.mjs';
import { entityNamed, recordAddress, OWL_SAME_AS, P1 } from './_source-address-fixture.mjs';

const skip = await mongoSkipReason();
const OWL_DIFFERENT_FROM = 'http://www.w3.org/2002/07/owl#differentFrom';
const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
const RDFS_LABEL = 'http://www.w3.org/2000/01/rdf-schema#label';
const FOREIGN = 'http://foreign.example.org/people/F';
const SRC = 'sameas-src';
const T = { twice: 'sameas-twice', both: 'sameas-both', ends: 'sameas-ends', own: 'sameas-own', reimport: 'sameas-reimport' };
const strictMeta = (id) => rdfMeta(id, { validationMode: 'strict', typeSchemas: { entity: { Person: {} } } });
const src = (id) => recordAddress(SRC, 'entity', id);
const person = (id, name) => `<${src(id)}> a <${baseOf(SRC)}vocab/entity/Person> ; <${RDFS_LABEL}> "${name}" .`;

let d, writer;
const fmt = (r) => `${r.status} ${r.body?.code ?? ''} reasons ${JSON.stringify(r.body?.report?.reasons ?? r.body?.reasons ?? []).slice(0, 1500)} ${(r.text ?? '').slice(0, 300)}`;
/** The edges of `space` with `label`, as `fromName -> toName`. */
async function edgesOf(space, label) {
  const names = new Map((await d.records(space, 'entities')).map(e => [e._id, e.name]));
  return (await d.records(space, 'edges')).filter(e => e.label === label).map(e => `${names.get(e.from)} -> ${names.get(e.to)}`).sort();
}
/** One import with the source's base as `sourceBase`, asserted completed. */
async function importDone(space, text, format = 'turtle', sourceBase = baseOf(SRC)) {
  const r = await d.importRest(writer.key, space, text, { format, params: { sourceBase } });
  assert.equal(r.status, 200, fmt(r));
  assert.equal(r.body?.status, 'completed', fmt(r));
  return r.body;
}

describe('a sameAs edge exports as owl:sameAs and imports back as the edge (real routes, real MongoDB)', { skip, timeout: 240_000 }, () => {
  before(async () => {
    d = await openRdfImportDoors({ suite: 'b277_sameas', spaces: [{ id: SRC, meta: rdfMeta(SRC, { typeSchemas: { entity: { Person: {} } } }) }, ...Object.values(T).map(id => ({ id, meta: strictMeta(id) }))] });
    writer = await d.mint('sameas-writer', Object.fromEntries([SRC, ...Object.values(T)].map(s => [s, d.row({ knowledge: 'write', schema: 'read' })])));
    await d.seed(SRC, 'entity', [
      { _id: 'a', name: 'Ada', type: 'Person', properties: {}, sourceAddresses: [P1] },
      { _id: 'b', name: 'Bea', type: 'Person', properties: {} },
      { _id: 'c', name: 'Cy', type: 'Person', properties: {} },
    ]);
    await d.seed(SRC, 'edge', [{ _id: 'e-same', from: 'a', to: 'b', label: 'sameAs' }, { _id: 'e-diff', from: 'a', to: 'c', label: 'differentFrom' }]);
  });
  after(async () => { await d?.close(); });

  for (const format of ['turtle', 'nquads', 'jsonld']) {
    it(`${format}: the edges are owl:sameAs and owl:differentFrom triples beside the source address, and no vocabulary predicate states them`, async () => {
      const quads = await parseRdf(format, await exportText(d, writer.key, SRC, format));
      const said = (p) => quads.filter(q => q.predicate.value === p).map(q => `${q.subject.value} ${q.object.value}`).sort();
      assert.ok(said(OWL_SAME_AS).includes(`${src('a')} ${src('b')}`), `${format}: no <a> owl:sameAs <b> triple: ${JSON.stringify(said(OWL_SAME_AS))}`);
      assert.ok(said(OWL_SAME_AS).includes(`${src('a')} ${P1}`), `${format}: the source address is no longer stated`);
      assert.deepEqual(said(OWL_DIFFERENT_FROM), [`${src('a')} ${src('c')}`], `${format}: the differentFrom edge`);
      const vocabulary = quads.filter(q => /\/vocab\/edge\/(sameAs|differentFrom)$/.test(q.predicate.value)).length;
      assert.equal(vocabulary, 0, `${format}: ${vocabulary} statements use the vocabulary's edge/sameAs or edge/differentFrom`);
    });
  }

  it('with reification, no reifier is typed owl:sameAs or owl:differentFrom (a property is no class)', async () => {
    const quads = await parseRdf('nquads', await exportText(d, writer.key, SRC, 'nquads', { edgeDetails: 'reification' }));
    const typedAsProperty = quads.filter(q => q.predicate.value === RDF_TYPE && [OWL_SAME_AS, OWL_DIFFERENT_FROM].includes(q.object.value));
    assert.deepEqual(typedAsProperty.map(q => q.subject.value), []);
    assert.ok(quads.some(q => q.predicate.value === OWL_SAME_AS && q.object.value === src('b')), 'the reified export states the sameAs edge');
  });

  it('into an empty strict space, imported twice: one edge each, kept beside the source address', async () => {
    // A re-import finds each record by the address the first import kept for it (Q-967), and an address under a base of this instance is never kept
    // (source-address-names-a-space-record): the export of the instance's own space SRC would be minted afresh each time and refused as a second holder of
    // P1. So the file is read as another instance's export: the same text under a base that is no space's here.
    const FB = 'https://elsewhere.example.org/ld/sameas-src/';
    const text = (await exportText(d, writer.key, SRC, 'turtle')).replaceAll(baseOf(SRC), FB);
    const fsrc = (id) => `${FB}entity/${id}`;
    await importDone(T.twice, text, 'turtle', FB);
    assert.deepEqual(await edgesOf(T.twice, 'sameAs'), ['Ada -> Bea'], 'the owl:sameAs between two records did not land as the edge');
    assert.deepEqual(await edgesOf(T.twice, 'differentFrom'), ['Ada -> Cy']);
    assert.ok(((await entityNamed(d, T.twice, 'Ada'))?.sourceAddresses ?? []).includes(P1), 'the foreign owl:sameAs is no longer a source address');
    await importDone(T.twice, text, 'turtle', FB);
    assert.deepEqual(await edgesOf(T.twice, 'sameAs'), ['Ada -> Bea'], 'a re-import lost or doubled the edge');
    assert.deepEqual(await edgesOf(T.twice, 'differentFrom'), ['Ada -> Cy']);
    // A10: the symmetric edge stated the other way round is the same relationship.
    await importDone(T.twice, `<${fsrc('b')}> <${OWL_SAME_AS}> <${fsrc('a')}> .\n<${fsrc('c')}> <${OWL_DIFFERENT_FROM}> <${fsrc('a')}> .\n`, 'turtle', FB);
    assert.equal((await edgesOf(T.twice, 'sameAs')).length, 1, `a reversed re-import made a second sameAs edge: ${JSON.stringify(await edgesOf(T.twice, 'sameAs'))}`);
    assert.equal((await edgesOf(T.twice, 'differentFrom')).length, 1, 'a reversed re-import made a second differentFrom edge');
  });

  it('the export of a space of this instance, imported twice into another, mints new records the first time and is refused the second, naming the first import\'s record (V2, K6)', async () => {
    // An address under a base of this instance is never kept as a source address, so the second import cannot converge onto what the first one
    // made: it mints afresh, and the `owl:sameAs <P1>` the export states would make a second holder of P1, which a strict space refuses.
    const text = await exportText(d, writer.key, SRC, 'turtle');
    await importDone(T.reimport, text, 'turtle', baseOf(SRC));
    const entities = async () => (await d.records(T.reimport, 'entities')).map(e => e._id).sort();
    const first = await entities();
    assert.equal(first.length, 3, 'the first import did not mint the three records');
    const holders = (await d.records(T.reimport, 'entities')).filter(e => (e.sourceAddresses ?? []).includes(P1)).map(e => e._id);
    assert.equal(holders.length, 1, 'the fixture: the first import keeps P1 on one record');
    const again = await d.importRest(writer.key, T.reimport, text, { format: 'turtle', params: { sourceBase: baseOf(SRC) } });
    const reasons = again.body?.report?.reasons ?? again.body?.reasons ?? [];
    assert.equal(again.status, 409, fmt(again));
    const held = reasons.find(x => x.code === 'source-address-held-by-another');
    assert.ok(held, `no source-address-held-by-another: ${fmt(again)}`);
    assert.deepEqual(held.records, holders, 'the refusal names the record that holds P1');
    assert.deepEqual(await entities(), first, 'a refused import wrote records');
  });

  it('one file stating both orientations of one symmetric edge lands one edge (A21)', async () => {
    await importDone(T.both, [
      person('a', 'Ada'), person('b', 'Bea'),
      `<${src('a')}> <${OWL_SAME_AS}> <${src('b')}> .`, `<${src('b')}> <${OWL_SAME_AS}> <${src('a')}> .`,
    ].join('\n'));
    assert.deepEqual(await edgesOf(T.both, 'sameAs'), ['Ada -> Bea'], 'both orientations did not land as one edge');
  });

  // Amendment 1: an object that resolves to the subject's own record stays a source address, with today's reason (the address lies under a base of
  // this instance), which refuses in a strict space. The file is its own case: it must not share an import with a file that has to complete.
  it('an owl:sameAs to the subject\'s own address is no edge: it keeps today\'s reason, source-address-names-a-space-record, and a strict import refuses it (A1)', async () => {
    const r = await d.importRest(writer.key, T.own, [person('a', 'Ada'), `<${src('a')}> <${OWL_SAME_AS}> <${src('a')}> .`].join('\n'), { params: { sourceBase: baseOf(SRC) } });
    assert.equal(r.status, 409, `a self owl:sameAs is a source address naming a space record, refused in strict: ${fmt(r)}`);
    assert.ok((r.body?.report?.reasons ?? r.body?.reasons ?? []).some(x => x.code === 'source-address-names-a-space-record'), `the reason is today's, not a new one: ${fmt(r)}`);
    assert.equal((await d.records(T.own, 'edges')).length, 0, 'the refused file wrote an edge');
    assert.equal((await d.records(T.own, 'entities')).length, 0, 'the refused file wrote a record');
  });

  it('an object that is a record address is the edge; a foreign subject of the same file stays a source address (A12), refused as held', async () => {
    await importDone(T.ends, [person('x', 'Xavier'), person('z', 'Zoe'), `<${src('x')}> <${OWL_SAME_AS}> <${src('z')}> .`].join('\n'));
    assert.deepEqual(await edgesOf(T.ends, 'sameAs'), ['Xavier -> Zoe'], 'an owl:sameAs to a record address did not land as the edge');
    const held = await d.importRest(writer.key, T.ends, [
      `<${FOREIGN}> a <${baseOf(SRC)}vocab/entity/Person> ; <${RDFS_LABEL}> "Foreign" .`, person('y', 'Yan'), `<${src('y')}> <${OWL_SAME_AS}> <${FOREIGN}> .`,
    ].join('\n'), { params: { sourceBase: baseOf(SRC) } });
    assert.equal(held.status, 409, `a foreign subject of the same file is no record address: ${fmt(held)}`);
    assert.ok((held.body?.report?.reasons ?? held.body?.reasons ?? []).some(r => r.code === 'source-address-held-by-another'), fmt(held));
    assert.deepEqual(await edgesOf(T.ends, 'sameAs'), ['Xavier -> Zoe'], 'the refused file wrote an edge');
  });
});
