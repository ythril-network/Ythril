/**
 * Two records of one source address (Q-967, design §5 T5, Q5, D5): two members of a view that each imported a file, or two peers that each
 * imported it and synced, hold one address twice. The store allows it (a peer's write is applied here); the readers and writers say so.
 *
 * ## What this spec holds
 *
 * - An import naming an address two records hold refuses that subject (`source-address-held-twice`), naming both records.
 * - A SPARQL constant two records hold expands to both (OWL: each is the same as the address): a pattern answers both, `!=` excludes both.
 * - An Update that would give a third record the address (`INSERT DATA { <R> owl:sameAs <X> }`) is refused, naming the holders' code.
 *
 * Run: node --test testing/standalone/two-records-of-one-source-address-db.test.js (server build and the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openRdfImportDoors, baseOf } from './_rdf-import-doors.mjs';
import { shopMeta, select, valuesOf, update, holdToRecords, recordAddress, P1, P2 } from './_source-address-fixture.mjs';

const skip = await mongoSkipReason();
const S = 'srcaddrtwo';
const RDFS = 'http://www.w3.org/2000/01/rdf-schema#';
const OWL_SAME_AS = 'http://www.w3.org/2002/07/owl#sameAs';

describe('two records of one source address (real routes, real MongoDB)', { skip, timeout: 120_000 }, () => {
  let d, writer;
  before(async () => {
    d = await openRdfImportDoors({ suite: 'src_addr_two', spaces: [{ id: S, meta: shopMeta(S, { validationMode: 'strict' }) }] });
    writer = await d.mint('src-addr-two-writer', { [S]: d.row({ knowledge: 'write', schema: 'read' }) });
    await d.seed(S, 'entity', [
      { _id: '5b0a3c1e-0000-4000-8000-000000000001', name: 'Alpha here', type: 'product', sourceAddresses: [P1], seq: 1 },
      { _id: '5b0a3c1e-0000-4000-8000-000000000002', name: 'Alpha synced', type: 'product', sourceAddresses: [P1], seq: 2 },
      { _id: '5b0a3c1e-0000-4000-8000-000000000003', name: 'Beta', type: 'product', sourceAddresses: [P2], seq: 3 },
    ]);
    await holdToRecords(d, S);
  });
  after(async () => { await d?.close(); });

  it('an import naming an address two records hold refuses that subject, naming both records', async () => {
    const v = `${baseOf(S)}vocab/`;
    const r = await d.importRest(writer.key, S, `<${P1}> a <${v}entity/product> ; <${RDFS}label> "Alpha again" .\n`);
    const report = r.body?.report ?? r.body;
    const reason = (report?.reasons ?? []).find(x => x.code === 'source-address-held-twice');
    assert.ok(reason, `the subject is refused by its own code: ${r.status} ${JSON.stringify(report?.reasons).slice(0, 500)}`);
    assert.equal(r.status, 409, 'a refused subject refuses the import whole');
    assert.equal(reason.outcome, 'refused');
    assert.deepEqual([...reason.records].sort(), ['5b0a3c1e-0000-4000-8000-000000000001', '5b0a3c1e-0000-4000-8000-000000000002'], 'the refusal names both holders');
    assert.equal(await d.col(d.spaceCollection(S, 'entities')).countDocuments({ name: 'Alpha again' }), 0, 'no third record');
  });

  it('a SPARQL constant two records hold expands to both', async () => {
    const both = await select(d, writer.key, S, `SELECT ?l WHERE { <${P1}> <${RDFS}label> ?l }`);
    assert.equal(both.status, 200, both.text.slice(0, 300));
    assert.deepEqual(valuesOf(both, 'l'), ['Alpha here', 'Alpha synced']);
    // Typed as products, so the agent's own label (every record states its author) is not among the answers.
    const neither = await select(d, writer.key, S, `SELECT ?l WHERE { ?p a <${baseOf(S)}vocab/entity/product> ; <${RDFS}label> ?l . FILTER (?p != <${P1}>) }`);
    assert.deepEqual(valuesOf(neither, 'l'), ['Beta'], '!= excludes both holders');
    const values = await select(d, writer.key, S, `SELECT ?l WHERE { VALUES ?p { <${P1}> } ?p <${RDFS}label> ?l }`);
    assert.deepEqual(valuesOf(values, 'l'), ['Alpha here', 'Alpha synced'], 'a VALUES row expands too');
  });

  it('an Update that would make a third holder is refused', async () => {
    const beta = recordAddress(S, 'entity', '5b0a3c1e-0000-4000-8000-000000000003');
    const r = await update(d, writer.key, S, `INSERT DATA { <${beta}> <${OWL_SAME_AS}> <${P1}> }`);
    assert.notEqual(r.status, 200, r.text.slice(0, 400));
    assert.match(r.text, /source-address-held-twice/);
    const stored = await d.col(d.spaceCollection(S, 'entities')).findOne({ _id: '5b0a3c1e-0000-4000-8000-000000000003' });
    assert.deepEqual(stored.sourceAddresses, [P2], 'the record keeps what it held');
  });
});
