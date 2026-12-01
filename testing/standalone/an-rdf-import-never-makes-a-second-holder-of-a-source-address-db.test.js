/**
 * An RDF import never gives a second record an address another record holds (Q-967, the review's finding 2).
 *
 * ## The defect it prevents
 *
 * The translation took any `owl:sameAs` object as a source address of its subject without asking who holds it. A file whose subject states
 * `owl:sameAs <P1>` while a stored record already holds P1 (or while another subject of the same file is P1) made two holders of one address, and
 * every later import naming it answered 409 `source-address-held-twice` while SPARQL expanded the address to both records. The guard is inside the
 * translation, so no file reaches the store with it.
 *
 * ## What this spec holds
 *
 * - `<Q> owl:sameAs <P1>` with P1 held by a stored record: the import is refused 409 `source-address-held-twice`, naming the holder, writing nothing.
 * - `<X1> ...` and `<Y> owl:sameAs <X1>` in one file: refused the same way; nothing is written.
 * - Controls: a subject restating its own held address converges; an address nobody holds is kept.
 *
 * Run: node --test testing/standalone/an-rdf-import-never-makes-a-second-holder-of-a-source-address-db.test.js (server build and the test MongoDB)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openRdfImportDoors, baseOf } from './_rdf-import-doors.mjs';
import { shopMeta, holdToRecords, OWL_SAME_AS, P1 } from './_source-address-fixture.mjs';

const skip = await mongoSkipReason();
const S = 'srcaddrsecond';
const RDFS_LABEL = 'http://www.w3.org/2000/01/rdf-schema#label';
const R1 = '5b0a3c1e-0000-4000-8000-0000000000c1';
const X1 = 'http://ext.example.org/things/X1';
const Y = 'http://ext.example.org/things/Y';
const Q = 'http://ext.example.org/things/Q';
const FRESH = 'http://ext.example.org/things/Fresh';

describe('an RDF import never makes a second holder of a source address (real routes, real MongoDB)', { skip, timeout: 120_000 }, () => {
  let d, writer;
  const entities = () => d.col(d.spaceCollection(S, 'entities'));
  const product = () => `<${baseOf(S)}vocab/entity/product>`;
  const holdersOf = async (address) => (await entities().find({ sourceAddresses: address }).toArray()).map(e => e._id).sort();
  before(async () => {
    d = await openRdfImportDoors({ suite: 'src_addr_second', spaces: [{ id: S, meta: shopMeta(S, { validationMode: 'strict' }) }] });
    writer = await d.mint('src-addr-second-writer', { [S]: d.row({ knowledge: 'write', schema: 'read' }) });
  });
  after(async () => { await d?.close(); });
  beforeEach(async () => {
    await entities().deleteMany({});
    await d.seed(S, 'entity', [{ _id: R1, name: 'Alpha', type: 'product', sourceAddresses: [P1], seq: 1 }]);
    await holdToRecords(d, S);
  });

  const reasonOf = (r) => ((r.body?.report ?? r.body)?.reasons ?? []).find(x => x.code === 'source-address-held-by-another');

  it('a new subject stating owl:sameAs of an address a stored record holds is refused, naming the holder, and nothing is written', async () => {
    const r = await d.importRest(writer.key, S, `<${Q}> a ${product()} ; <${RDFS_LABEL}> "q" ; <${OWL_SAME_AS}> <${P1}> .\n`);
    const reason = reasonOf(r);
    assert.ok(reason, `no source-address-held-by-another: ${r.status} ${r.text.slice(0, 500)}`);
    assert.equal(r.status, 409);
    assert.deepEqual(reason.records, [R1], 'the refusal names the holder');
    assert.equal(await entities().countDocuments({ name: 'q' }), 0, 'the record was written');
    assert.deepEqual(await holdersOf(P1), [R1], 'a second record holds the address');
  });

  it('a subject stating owl:sameAs of another subject of the same file is refused, and nothing is written', async () => {
    const file = `<${X1}> a ${product()} ; <${RDFS_LABEL}> "x1" .\n<${Y}> a ${product()} ; <${RDFS_LABEL}> "y" ; <${OWL_SAME_AS}> <${X1}> .\n`;
    const r = await d.importRest(writer.key, S, file);
    const reason = reasonOf(r);
    assert.ok(reason, `no source-address-held-by-another: ${r.status} ${r.text.slice(0, 500)}`);
    assert.equal(r.status, 409);
    assert.equal(await entities().countDocuments({ name: { $in: ['x1', 'y'] } }), 0, 'a record was written');
    assert.deepEqual(await holdersOf(X1), [], 'the address is held');
  });

  it('control: a subject restating its own held address converges, and an address nobody holds is kept', async () => {
    const file = `<${P1}> a ${product()} ; <${RDFS_LABEL}> "Alpha two" ; <${OWL_SAME_AS}> <${P1}>, <${FRESH}> .\n`;
    const r = await d.importRest(writer.key, S, file);
    assert.equal(r.body?.status, 'completed', r.text.slice(0, 500));
    assert.deepEqual(await holdersOf(FRESH), [R1], 'the free address was not kept on the converged record');
    assert.deepEqual(await holdersOf(P1), [R1]);
  });
});
