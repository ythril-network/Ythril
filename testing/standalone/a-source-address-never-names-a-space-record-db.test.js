/**
 * A source address never names a record of a space on this instance (Q-967, design §5 T8, Q8, D3).
 *
 * ## The defect it prevents
 *
 * A record's own Ythril address is its identity here. Kept as another record's source address, it would make a query or a link by that
 * address answer the wrong record, and across spaces it would read a record of a space the caller was never resolved into.
 *
 * ## What this spec holds
 *
 * - A file whose subjects are another space's record addresses imports and keeps no value (that space's export: its addresses are identities
 *   there, left out without a reason per record); an `owl:sameAs` the file states naming such an address is recorded,
 *   `source-address-names-a-space-record`, and not kept.
 * - A query naming another space's record address never resolves it into a record that holds it (a value a peer synced in): the resolver drops
 *   every address under a base of this instance before it reads.
 *
 * Run: node --test testing/standalone/a-source-address-never-names-a-space-record-db.test.js (server build and the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openRdfImportDoors, baseOf } from './_rdf-import-doors.mjs';
import { shopMeta, select, valuesOf, holdToRecords, recordAddress, OWL_SAME_AS } from './_source-address-fixture.mjs';

const skip = await mongoSkipReason();
const S = 'srcaddrown';
const OTHER = 'srcaddroth';
const RDFS = 'http://www.w3.org/2000/01/rdf-schema#';

describe('a source address never names a space record (real routes, real MongoDB)', { skip, timeout: 120_000 }, () => {
  let d, writer;
  before(async () => {
    d = await openRdfImportDoors({ suite: 'src_addr_own', spaces: [{ id: S, meta: shopMeta(S) }, { id: OTHER, meta: shopMeta(OTHER) }] });
    writer = await d.mint('src-addr-own-writer', { [S]: d.row({ knowledge: 'write', schema: 'read' }), [OTHER]: d.row({ knowledge: 'read', schema: 'read' }) });
  });
  after(async () => { await d?.close(); });

  it('a subject or an owl:sameAs naming another space\'s record is recorded and never kept', async () => {
    const v = `${baseOf(S)}vocab/`;
    const otherRecord = recordAddress(OTHER, 'entity', 'theirs');
    const turtle = [
      `<${otherRecord}> a <${v}entity/product> ; <${RDFS}label> "Borrowed" .`,
      `<http://bsbm.example.org/instances/P9> a <${v}entity/product> ; <${RDFS}label> "Nine" ; <${OWL_SAME_AS}> <${recordAddress(OTHER, 'entity', 'also-theirs')}> .`,
      '',
    ].join('\n');
    const r = await d.importRest(writer.key, S, turtle);
    assert.equal(r.status, 200, r.text.slice(0, 500));
    // The owl:sameAs is a statement the file made, so it is answered; the subject under another space's base is that space's own export, whose
    // addresses are left as identities there, silently (an import of one space's export into another names no reason per record).
    const codes = (r.body.reasons ?? []).filter(x => x.code === 'source-address-names-a-space-record');
    assert.equal(codes.length, 1, `the stated owl:sameAs is recorded: ${JSON.stringify(r.body.reasons).slice(0, 500)}`);
    assert.equal(codes[0].outcome, 'recorded', 'recorded, never refused');
    assert.equal(codes[0].statements[0]?.predicate, OWL_SAME_AS, 'the reason names the owl:sameAs statement');
    const borrowed = await d.col(d.spaceCollection(S, 'entities')).findOne({ name: 'Borrowed' });
    assert.ok(borrowed, 'the subject was imported');
    assert.equal(borrowed.sourceAddresses, undefined, 'the other space\'s address is not kept');
    const nine = await d.col(d.spaceCollection(S, 'entities')).findOne({ name: 'Nine' });
    assert.deepEqual(nine.sourceAddresses, ['http://bsbm.example.org/instances/P9'], 'only its own foreign address is kept');
  });

  it('a query naming another space\'s record address never resolves into a record that holds it', async () => {
    const theirs = recordAddress(OTHER, 'entity', 'synced-in');
    await d.seed(S, 'entity', [
      { _id: '5b0a3c1e-0000-4000-8000-0000000000c3', name: 'Holds a space address', type: 'product', sourceAddresses: [theirs] },
      { _id: '5b0a3c1e-0000-4000-8000-0000000000c4', name: 'Holds a foreign address', type: 'product', sourceAddresses: ['http://bsbm.example.org/instances/P7'] },
    ]);
    await holdToRecords(d, S);
    const foreign = await select(d, writer.key, S, `SELECT ?l WHERE { <http://bsbm.example.org/instances/P7> <${RDFS}label> ?l }`);
    assert.deepEqual(valuesOf(foreign, 'l'), ['Holds a foreign address'], 'a foreign address resolves (the control)');
    const a = await select(d, writer.key, S, `SELECT ?l WHERE { <${theirs}> <${RDFS}label> ?l }`);
    assert.equal(a.status, 200, a.text.slice(0, 300));
    assert.deepEqual(valuesOf(a, 'l'), [], 'the space address is never resolved through a source address');
  });
});
