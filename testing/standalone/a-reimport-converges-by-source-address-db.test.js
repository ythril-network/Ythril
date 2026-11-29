/**
 * A second import of a file converges onto the records the first made, by their source addresses (Q-967, design §5 T4, D5).
 *
 * ## The defect
 *
 * Each import minted every foreign subject afresh, so importing a file twice doubled every record, and a second file that named a record
 * of the first only as an edge's end could not land the edge (`edge-end-unknown`).
 *
 * ## What this spec holds
 *
 * - The same file imported twice: the record counts are equal, and the second report counts every record converged, none inserted.
 * - A second file that states only the offer and names the product (from the first file) as its edge's end lands the edge onto that product.
 *
 * Run: node --test testing/standalone/a-reimport-converges-by-source-address-db.test.js (server build and the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openRdfImportDoors, baseOf } from './_rdf-import-doors.mjs';
import { shopMeta, shopTurtle, entityNamed, P1, P2, F1, O1 } from './_source-address-fixture.mjs';

const skip = await mongoSkipReason();
const S = 'srcaddrre';
const T = 'srcaddrre2';

describe('a re-import converges by source address (real routes, real MongoDB)', { skip, timeout: 180_000 }, () => {
  let d, writer;
  const count = (space, c) => d.col(d.spaceCollection(space, c)).countDocuments({});
  before(async () => {
    d = await openRdfImportDoors({ suite: 'src_addr_re', spaces: [{ id: S, meta: shopMeta(S) }, { id: T, meta: shopMeta(T) }] });
    writer = await d.mint('src-addr-re-writer', { [S]: d.row({ knowledge: 'write', schema: 'read' }), [T]: d.row({ knowledge: 'write', schema: 'read' }) });
  });
  after(async () => { await d?.close(); });

  it('the same file imported twice converges: equal counts, the second report converges every record and inserts none', async () => {
    const first = await d.importRest(writer.key, S, shopTurtle(S));
    assert.equal(first.body?.status, 'completed', first.text.slice(0, 500));
    const counts = { entities: await count(S, 'entities'), edges: await count(S, 'edges') };
    assert.deepEqual(counts, { entities: 4, edges: 3 });
    const second = await d.importRest(writer.key, S, shopTurtle(S));
    assert.equal(second.body?.status, 'completed', second.text.slice(0, 500));
    assert.deepEqual({ entities: await count(S, 'entities'), edges: await count(S, 'edges') }, counts, 'nothing was doubled');
    assert.equal(second.body.kinds.entity.inserted, 0, JSON.stringify(second.body.kinds));
    assert.equal(second.body.kinds.entity.converged, 4, JSON.stringify(second.body.kinds));
  });

  it('a second file naming a record of the first only as an edge\'s end lands the edge onto it', async () => {
    const products = await d.importRest(writer.key, T, shopTurtle(T, { skip: [O1] }));
    assert.equal(products.body?.status, 'completed', products.text.slice(0, 500));
    const v = `${baseOf(T)}vocab/`;
    const offerOnly = `<${O1}> a <${v}entity/offer> ; <http://www.w3.org/2000/01/rdf-schema#label> "Offer one" .\n<${O1}> <${v}edge/offers> <${P1}> .\n`;
    const r = await d.importRest(writer.key, T, offerOnly);
    assert.equal(r.body?.status, 'completed', r.text.slice(0, 500));
    assert.deepEqual((r.body.reasons ?? []).map(x => x.code), [], 'no end is unknown');
    const offer = await entityNamed(d, T, 'Offer one');
    const product = await entityNamed(d, T, 'Alpha');
    const edge = await d.col(d.spaceCollection(T, 'edges')).findOne({ label: 'offers' });
    assert.ok(edge, 'the edge landed');
    assert.deepEqual([edge.from, edge.to], [offer._id, product._id], 'onto the product the first file brought');
    assert.equal(await count(T, 'entities'), 4, `the product was not minted again (${[P2, F1].length + 2} records)`);
  });
});
