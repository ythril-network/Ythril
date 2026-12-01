/**
 * The lookup of the records that hold a source address reads by its index and returns a bounded list (Q-967, the sweep's performance rows).
 *
 * ## The defect it prevents
 *
 * An address planted on N records through sync (a peer can) gave `holdersOf` N rows, a `/ld/?sourceAddress=` body of N statements and N `VALUES` rows in
 * the SPARQL rewrite, none bounded by anything. The list of holders one address returns is capped at {@link MAX_HOLDERS_LISTED} (a second holder is
 * already a refusal, so the cap changes no decision), and a find reads a bounded number of rows. The partial index `source_addresses` is what a `$in`
 * over the field must use, never a scan: pinned by the plan of the very filter the reader sends.
 *
 * ## What this spec holds (real MongoDB)
 *
 * - 120 records holding one address: `holdersOf` lists at most the cap, never none, and an address next to it in the same ask is still answered.
 * - The `/ld/?sourceAddress=` body for it names at most the cap's statements, answered 300.
 * - The plan of the holders' find over each kind uses the `source_addresses` index.
 *
 * Run: node --test testing/standalone/the-holders-of-a-source-address-are-read-by-the-index-and-bounded-db.test.js (server build and the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openRdfImportDoors } from './_rdf-import-doors.mjs';
import { parseRdf } from './_rdf-export-doors.mjs';
import { shopMeta, OWL_SAME_AS, P1 } from './_source-address-fixture.mjs';

const skip = await mongoSkipReason();
const S = 'srcaddrbound';
const PLANTED = 'http://planted.example.org/things/everywhere';
const PLANTED_ON = 120;
/** The most holders one address lists: the bound this spec holds the lookup to (a number the docs state: a second holder is already refused). */
const CAP = 50;
const PUBLIC = 'https://rdf.example.org';
const previousPublic = process.env['PUBLIC_BASE_URL'];

describe('the holders of a source address are read by the index and bounded (real MongoDB)', { skip, timeout: 180_000 }, () => {
  let d, reader, holdersOf, chosen;
  before(async () => {
    process.env['PUBLIC_BASE_URL'] = PUBLIC;
    d = await openRdfImportDoors({ suite: 'src_addr_bound', spaces: [{ id: S, meta: shopMeta(S) }] });
    reader = await d.mint('src-addr-bound-reader', { [S]: d.row({ knowledge: 'read', schema: 'read' }) });
    ({ holdersOf } = await import('../../server/dist/rdf/source-address.js'));
    ({ CHOSEN_VERSION_ROWS: chosen } = await import('../../server/dist/brain/chosen-versions.js'));
    await d.seed(S, 'entity', [
      ...Array.from({ length: PLANTED_ON }, (_, i) => ({ _id: `planted-${String(i).padStart(3, '0')}`, name: `Planted ${i}`, type: 'product', sourceAddresses: [PLANTED], seq: 1 })),
      { _id: 'single', name: 'Single', type: 'product', sourceAddresses: [P1], seq: 1 },
    ]);
  });
  after(async () => {
    await d?.close();
    if (previousPublic === undefined) delete process.env['PUBLIC_BASE_URL']; else process.env['PUBLIC_BASE_URL'] = previousPublic;
  });

  it('an address planted on 120 records lists at most the cap, and the address beside it in the same ask is still answered', async () => {
    const found = await holdersOf(S, [PLANTED, P1]);
    const planted = found.get(PLANTED) ?? [];
    assert.ok(planted.length >= 2 && planted.length <= CAP, `the planted address lists ${planted.length} holders`);
    assert.deepEqual((found.get(P1) ?? []).map(h => h.id), ['single'], 'the address beside it was starved by the planted one');
  });

  it('the /ld/ lookup of the planted address is 300 with at most the cap\'s statements', async () => {
    const r = await fetch(`${d.server.url}/ld/${S}/?sourceAddress=${encodeURIComponent(PLANTED)}`, {
      headers: { Accept: 'application/n-quads', Authorization: `Bearer ${reader.key}` }, redirect: 'manual', signal: AbortSignal.timeout(60_000),
    });
    const text = await r.text();
    assert.equal(r.status, 300, `${r.status} ${text.slice(0, 200)}`);
    const quads = (await parseRdf('nquads', text)).filter(q => q.predicate.value === OWL_SAME_AS);
    assert.ok(quads.length >= 2 && quads.length <= CAP, `the body holds ${quads.length} statements`);
  });

  it('the plan of the holders\' find uses the source_addresses index on every kind', async () => {
    for (const part of ['entities', 'facts', 'chrono', 'edges']) {
      const plan = await d.col(d.spaceCollection(S, part)).find({ sourceAddresses: { $in: [PLANTED, P1] }, ...chosen }).explain('queryPlanner');
      assert.match(JSON.stringify(plan), /"indexName":"source_addresses"/, `${part}: ${JSON.stringify(plan.queryPlanner?.winningPlan).slice(0, 300)}`);
    }
  });
});
