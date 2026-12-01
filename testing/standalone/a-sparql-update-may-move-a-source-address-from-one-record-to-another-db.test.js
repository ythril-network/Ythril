/**
 * An Update that moves a source address from the record that holds it to another record lands (Q-967, the second review's finding F2).
 *
 * ## The defect it prevents
 *
 * The second-holder guard of an Update (`rdf/sparql-update-plan.ts`) counted the stored holder of an added address as an OTHER holder even when the same
 * change set takes the address away from it: `DELETE { <R1> owl:sameAs <Z> } INSERT { <R2> owl:sameAs <Z> } WHERE {}` was refused 422, though the
 * state it writes has one holder. A holder whose operation in the change set drops the address is no holder of the result.
 *
 * ## What this spec holds (real doors, real MongoDB)
 *
 * - The move lands: R2 holds Z, R1 does not, and exactly one record holds it.
 * - Controls: adding Z to R2 without taking it from R1 is still refused (two holders), and a move whose DELETE names an address R1 does not hold
 *   is still refused, so a stale DELETE does not open the door to a second holder.
 *
 * Run: node --test testing/standalone/a-sparql-update-may-move-a-source-address-from-one-record-to-another-db.test.js (server build and the test MongoDB)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openRdfImportDoors } from './_rdf-import-doors.mjs';
import { shopMeta, update, recordAddress, holdToRecords, OWL_SAME_AS, P1, P2 } from './_source-address-fixture.mjs';

const skip = await mongoSkipReason();
const S = 'srcaddrmove';
const Z = 'http://other.example.org/things/zed';
const R1 = '5b0a3c1e-0000-4000-8000-0000000000b1';
const R2 = '5b0a3c1e-0000-4000-8000-0000000000b2';

describe('an Update may move a source address from one record to another (real doors, real MongoDB)', { skip, timeout: 120_000 }, () => {
  let d, writer;
  const entities = () => d.col(d.spaceCollection(S, 'entities'));
  const at = (id) => `<${recordAddress(S, 'entity', id)}>`;
  const holders = async () => (await entities().find({ sourceAddresses: Z }).toArray()).map(e => e._id);
  before(async () => {
    d = await openRdfImportDoors({ suite: 'src_addr_move', spaces: [{ id: S, meta: shopMeta(S) }] });
    writer = await d.mint('src-addr-move-writer', { [S]: d.row({ knowledge: 'write', schema: 'read' }) });
  });
  after(async () => { await d?.close(); });
  beforeEach(async () => {
    await entities().deleteMany({});
    await d.seed(S, 'entity', [
      { _id: R1, name: 'Alpha', type: 'product', sourceAddresses: [P1, Z], seq: 1 },
      { _id: R2, name: 'Beta', type: 'product', sourceAddresses: [P2], seq: 2 },
    ]);
    await holdToRecords(d, S);
  });

  it('DELETE the address from its holder and INSERT it on another record lands, and one record holds it', async () => {
    const r = await update(d, writer.key, S, `DELETE { ${at(R1)} <${OWL_SAME_AS}> <${Z}> } INSERT { ${at(R2)} <${OWL_SAME_AS}> <${Z}> } WHERE {}`);
    assert.equal(r.status, 200, r.text.slice(0, 500));
    assert.deepEqual(await holders(), [R2]);
    assert.deepEqual((await entities().findOne({ _id: R1 })).sourceAddresses, [P1], 'the first record kept the moved address');
  });

  it('control: adding the address to a second record without taking it from the first is refused', async () => {
    const r = await update(d, writer.key, S, `INSERT DATA { ${at(R2)} <${OWL_SAME_AS}> <${Z}> }`);
    assert.equal(r.status, 422, r.text.slice(0, 500));
    assert.deepEqual(await holders(), [R1]);
  });

  it('control: a move whose DELETE names an address the first record does not hold is still refused', async () => {
    const r = await update(d, writer.key, S, `DELETE { ${at(R1)} <${OWL_SAME_AS}> <http://other.example.org/things/not-held> } INSERT { ${at(R2)} <${OWL_SAME_AS}> <${Z}> } WHERE {}`);
    assert.equal(r.status, 422, r.text.slice(0, 500));
    assert.deepEqual(await holders(), [R1]);
  });
});
