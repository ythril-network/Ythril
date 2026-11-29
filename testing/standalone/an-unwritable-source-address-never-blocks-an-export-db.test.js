/**
 * A source address the export cannot write is never kept, and one that arrives from a peer never stops the space's export (Q-967, the review's finding 4).
 *
 * ## The defect it prevents
 *
 * The keep rule for a source address (`rdf/source-address.ts`) was weaker than the writer's (`isWritableIri`): `<http://ext.example/a\u0080b>` was
 * kept, `record-triples.ts` wrote it, and the export answered 409 `rdf_unwritable` for the WHOLE space. `<schema:x>` passed both rules and the JSON-LD
 * writer refused it (a declared prefix read as a compact name). One predicate now (`writableSourceAddress`) is asked where an address is kept (the
 * import, the Update) and where it is written (the export leaves a value it fails out and names it, as it does any value it cannot write); a peer's
 * value is stored whatever it holds (a replicated, hashed field: dropping it on one member would fork the members) and so never blocks the export.
 *
 * ## What this spec holds
 *
 * - The import's `owl:sameAs` of an unwritable address is not kept; the space exports in every format.
 * - An Update's `owl:sameAs` of one is not kept; the space exports in every format.
 * - A peer's push carrying both is accepted (never refused at the door), and the export answers 200 in every format, leaving the two values out and
 *   counting them in `Ythril-Skipped-Values`.
 *
 * Run: node --test testing/standalone/an-unwritable-source-address-never-blocks-an-export-db.test.js (server build and the test MongoDB)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openRdfImportDoors, baseOf } from './_rdf-import-doors.mjs';
import { build } from './_push-door.mjs';
import { shopMeta, update, recordAddress, holdToRecords, OWL_SAME_AS } from './_source-address-fixture.mjs';

const skip = await mongoSkipReason();
const S = 'srcaddrunwritable';
const BIG = 5_000_000;
const RDFS_LABEL = 'http://www.w3.org/2000/01/rdf-schema#label';
const C1 = 'http://ext.example/a\u0080b';
const SCHEME = 'schema:x';
const GOOD = 'http://ext.example/fine';
const OK = 'http://ext.example/ok';
const R1 = '5b0a3c1e-0000-4000-8000-0000000000e1';
const FORMATS = ['turtle', 'trig', 'nquads', 'jsonld'];

describe('an unwritable source address never blocks an export (real routes, real MongoDB)', { skip, timeout: 180_000 }, () => {
  let d, writer, admin;
  const entities = () => d.col(d.spaceCollection(S, 'entities'));
  before(async () => {
    d = await openRdfImportDoors({ suite: 'src_addr_unwritable', spaces: [{ id: S, meta: shopMeta(S) }] });
    writer = await d.mint('src-addr-unwritable-writer', { [S]: d.row({ knowledge: 'write', schema: 'read' }) });
    admin = await d.mint('src-addr-unwritable-admin', {}, { admin: true });
  });
  after(async () => { await d?.close(); });
  beforeEach(async () => { await entities().deleteMany({}); });

  const everyFormatExports = async (what) => {
    for (const format of FORMATS) {
      const r = await d.exportRest(admin.key, S, { format, maxChars: BIG });
      assert.equal(r.status, 200, `${what}, ${format}: the export is refused: ${r.status} ${r.text.slice(0, 300)}`);
    }
  };
  const kept = async () => (await entities().find({}).toArray()).flatMap(e => e.sourceAddresses ?? []);

  it('the import does not keep an unwritable owl:sameAs, and the space exports', async () => {
    const v = `${baseOf(S)}vocab/`;
    const file = `<${OK}> a <${v}entity/product> ; <${RDFS_LABEL}> "Ok" ; <${OWL_SAME_AS}> <${C1}>, <${SCHEME}>, <${GOOD}> .\n`;
    const r = await d.importRest(writer.key, S, file);
    assert.ok(['completed', 'refused'].includes(r.body?.status), r.text.slice(0, 400));
    const held = await kept();
    assert.ok(!held.includes(C1) && !held.includes(SCHEME), `an address the export cannot write was kept: ${JSON.stringify(held)}`);
    if (r.body.status === 'completed') assert.ok(held.includes(GOOD), 'the writable address was not kept');
    await everyFormatExports('after the import');
  });

  it('an Update does not keep an unwritable owl:sameAs, and the space exports', async () => {
    await d.seed(S, 'entity', [{ _id: R1, name: 'Alpha', type: 'product', seq: 1 }]);
    await holdToRecords(d, S);
    const r = await update(d, writer.key, S, `INSERT DATA { <${recordAddress(S, 'entity', R1)}> <${OWL_SAME_AS}> <${C1}>, <${SCHEME}> }`);
    const held = await kept();
    assert.ok(!held.includes(C1) && !held.includes(SCHEME), `an address the export cannot write was kept (${r.status}): ${JSON.stringify(held)}`);
    await everyFormatExports('after the Update');
  });

  it('a peer push carrying both is accepted, and the export leaves them out and counts them', async () => {
    const id = '5b0a3c1e-0000-4000-8000-0000000000e2';
    const r = await d.door.push('/batch-upsert', { entities: [build.entity(S, id, 1, { name: 'Peer', type: 'product', sourceAddresses: [C1, SCHEME, GOOD] })] }, { spaceId: S });
    assert.equal(r.code, 200, `the door refused a peer's value: ${JSON.stringify(r.body)}`);
    assert.equal((await entities().findOne({ _id: id }))?.name, 'Peer', 'the record did not land');
    for (const format of FORMATS) {
      const out = await d.exportRest(admin.key, S, { format, maxChars: BIG });
      assert.equal(out.status, 200, `${format}: the export is refused: ${out.status} ${out.text.slice(0, 300)}`);
      assert.equal(out.trailers['ythril-skipped-values'], '2', `${format}: the two values were not left out and counted`);
      assert.ok(out.text.includes(GOOD), `${format}: the writable address was left out too`);
    }
  });
});
