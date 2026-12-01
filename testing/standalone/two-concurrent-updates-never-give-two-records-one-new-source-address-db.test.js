/**
 * Two Updates planned at once never give two records one new source address (Q-967, the sweep's data-integrity residual and the review's suspicion).
 *
 * ## The defect it prevents
 *
 * The Update's second-holder check (`secondHoldersOf`, `rdf/sparql-update-plan.ts`) runs while the change set is planned, outside the commit. Two Updates
 * that each add the same address to a DIFFERENT record both pass it (nobody holds the address yet), write different records, and so conflict on nothing:
 * both commit, and two records hold the address (every later import and Update naming it is refused whole). The holders are read again under the
 * space's source-address section, which every Update that adds an address enters before it commits and leaves after, so the second sees the first's
 * address and is refused; the first is never refused.
 *
 * ## What this spec holds (real doors, real MongoDB)
 *
 * - Both Updates are held after their plans (`afterPlan`) until both have planned, then released together: exactly one lands, the other is 422
 *   `sparql_update_refused` naming a source-address-held reason, and one record holds the address.
 * - Control: the same two Updates one after the other: one lands and one is refused.
 *
 * Run: node --test testing/standalone/two-concurrent-updates-never-give-two-records-one-new-source-address-db.test.js (server build and the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openRdfImportDoors } from './_rdf-import-doors.mjs';
import { shopMeta, update, recordAddress, holdToRecords, OWL_SAME_AS, P1, P2 } from './_source-address-fixture.mjs';

const skip = await mongoSkipReason();
const S = 'srcaddrrace';
const Z = 'http://other.example.org/things/zed';
const A = '5b0a3c1e-0000-4000-8000-0000000000a1';
const B = '5b0a3c1e-0000-4000-8000-0000000000a2';

describe('two concurrent Updates never give two records one new source address (real doors, real MongoDB)', { skip, timeout: 180_000 }, () => {
  let d, writer, writer2, act;
  const entities = () => d.col(d.spaceCollection(S, 'entities'));
  const adding = (id) => `INSERT DATA { <${recordAddress(S, 'entity', id)}> <${OWL_SAME_AS}> <${Z}> }`;
  const holders = async () => (await entities().find({ sourceAddresses: Z }).toArray()).map(e => e._id);
  before(async () => {
    d = await openRdfImportDoors({ suite: 'src_addr_race', spaces: [{ id: S, meta: shopMeta(S) }] });
    writer = await d.mint('src-addr-race-writer', { [S]: d.row({ knowledge: 'write', schema: 'read' }) });
    writer2 = await d.mint('src-addr-race-writer-two', { [S]: d.row({ knowledge: 'write', schema: 'read' }) });
    act = await import('../../server/dist/spaces/sparql-update-act.js');
  });
  after(async () => { act.setSparqlUpdateKnobsForTest(null); await d?.close(); });
  const reset = async () => {
    act.setSparqlUpdateKnobsForTest(null);
    await entities().deleteMany({});
    await d.seed(S, 'entity', [
      { _id: A, name: 'Alpha', type: 'product', sourceAddresses: [P1], seq: 1 },
      { _id: B, name: 'Beta', type: 'product', sourceAddresses: [P2], seq: 2 },
    ]);
    await holdToRecords(d, S);
  };

  it('both planned before either commits: exactly one lands, the other is refused, and one record holds the address', async () => {
    await reset();
    let planned = 0;
    let release;
    const both = new Promise(resolve => { release = resolve; });
    act.setSparqlUpdateKnobsForTest({
      afterPlan: async (plans) => { if (++planned === 2) release(); await both; return plans; },
    });
    const [one, two] = await Promise.all([update(d, writer.key, S, adding(A)), update(d, writer2.key, S, adding(B))]);
    assert.equal(planned >= 2, true, 'the two Updates did not plan at once');
    const statuses = [one.status, two.status].sort();
    assert.deepEqual(statuses, [200, 422], `${one.status} ${one.text.slice(0, 200)} / ${two.status} ${two.text.slice(0, 200)}`);
    assert.match([one, two].find(r => r.status === 422).text, /source-address-held/);
    assert.equal((await holders()).length, 1, `${JSON.stringify(await holders())} hold the address`);
  });

  it('control: one after the other, one lands and one is refused', async () => {
    await reset();
    const one = await update(d, writer.key, S, adding(A));
    const two = await update(d, writer.key, S, adding(B));
    assert.deepEqual([one.status, two.status], [200, 422], `${one.text.slice(0, 200)} / ${two.text.slice(0, 200)}`);
    assert.deepEqual(await holders(), [A]);
  });
});
