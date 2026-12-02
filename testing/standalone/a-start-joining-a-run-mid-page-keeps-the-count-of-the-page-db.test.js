/**
 * A second start that joins a run while a page of it is being converted does not lose the count of that page (Q-1002, Full run 46947495474:
 * `a-unit-change-carried-by-a-vote-converges-without-forks` read `{"stamped":0,"rewritten":0}` for a record the run had stamped).
 *
 * ## What it prevents
 *
 * A unit change on a networked space is started twice on the instance that proposes it: by the round that passed on its own yes (source `round`)
 * and by the follower of the meta change (source `write`, `unit-stamp-start.ts`). The second joins the first's run if it is still unfinished, and
 * a join is a restart in place: the generation moves. A pass that was converting a page when the generation moved still wrote the records of that
 * page (the store has them), but its write of the cursor and counts matched the old generation only, so the count of those records was dropped, and
 * the restarted run, finding nothing left to convert, completed with every count at 0. The record was stamped and the run said it rewrote nothing.
 *
 * Counts accumulate across a restart in place (the restarted document keeps them), so the page that was converted when it happened is counted in
 * the run it belongs to: the run of the same start (`startedAt`), whatever its generation.
 *
 * ## The case
 *
 * One record stored in kg-era with no unit, the usual unit now g. A run starts with the stamp step and is held while it converts the record
 * (the test's `onRewrite`); a second start with the same step joins it as a round; the first pass is let go. The run completes, holds the stamp,
 * names both sources and counts the one record it rewrote.
 *
 * Run: node --test testing/standalone/a-start-joining-a-run-mid-page-keeps-the-count-of-the-page-db.test.js (test Mongo, after `npm run build:server`)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openConvertDoor } from './_schema-convert.mjs';
import { waitForReading, waitForValue } from '../_shared/wait-for.mjs';

const skip = await mongoSkipReason();
const qty = (unit) => ({ type: 'number', carries: { kind: 'quantity', unit } });
const productIn = (unit) => ({ validationMode: 'warn', typeSchemas: { entity: { Product: { propertySchemas: { weight: qty(unit) } } } } });
const STAMP = { op: 'stampUnit', kind: 'entity', type: 'Product', property: 'weight', unit: 'kg' };
const TYPES = [{ kind: 'entity', type: 'Product' }];

describe('a start joining a run mid-page keeps the count of the page (real MongoDB)', { skip }, () => {
  let door, fpKg;
  before(async () => {
    door = await openConvertDoor({ name: 'b392join', spaces: ['join'], metaOf: () => productIn('kg') });
    fpKg = door.fp('join');
    await waitForValue(() => door.mongo.col(door.spaceCollection('join', 'schemaSnapshots')).findOne({ _id: fpKg }), 10_000, 50, undefined, { what: 'the kg snapshot' });
  });
  after(async () => { (await door?.runModule().catch(() => null))?.stopSchemaConvertWatcher(); await door?.close(); });

  it('the run that a second start joined while it converted a record counts that record', async () => {
    await door.seed('join', 'entities', [{ _id: 'one', name: 'One', type: 'Product', properties: { weight: 300 }, schemaFingerprint: fpKg }]);
    door.setMeta('join', productIn('g'));
    const run = await door.runModule();
    let release;
    const gate = new Promise(r => { release = r; });
    let entered;
    const inPage = new Promise(r => { entered = r; });
    const first = await run.startSchemaConvertRun({ spaceId: 'join', types: TYPES, steps: [STAMP], source: { kind: 'write' } },
      { onRewrite: async () => { entered(); await gate; } });
    assert.equal(first.ok, true, JSON.stringify(first));
    await inPage;   // the background pass holds the lease and is converting the record
    let doc;
    try {
      const second = await run.startSchemaConvertRun({ spaceId: 'join', types: TYPES, steps: [STAMP], source: { kind: 'round', roundId: 'r1' } });
      assert.equal(second.ok && second.state, 'restarted', `the second start joins the unfinished run: ${JSON.stringify(second)}`);
    } finally { release(); }
    doc = await waitForReading(() => door.runDoc('join'), d => d?.state === 'complete', 20_000, 50, { what: 'the joined run to complete' });
    assert.deepEqual(doc.sources.map(s => s.kind), ['write', 'round']);
    assert.deepEqual((await door.coll('join', 'entities').findOne({ _id: 'one' })).properties, { weight: 300, 'weight@unit': 'kg' });
    assert.equal(doc.counts.rewritten, 1, `the record the run stamped is counted: ${JSON.stringify(doc.counts)}`);
  });
});
