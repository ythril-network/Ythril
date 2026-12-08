/**
 * A rewrite of one record that ends as the write conflict (`WriteConflict`: the record was changed by another write, or the schema was saved, while
 * the write was being applied; nothing was written; retry it) is a record that moved, never a listed item `functional_taken` (bundle-276 final
 * review, SU4).
 *
 * ## What it prevents
 *
 * The converter classed `WriteConflict` as `functional_taken`, so a record a concurrent writer kept moving was an item that says its functional slot
 * is taken: the operator is told to free a slot that nobody holds, and the item never goes away on its own. The conflict is the single doors' 409 and
 * the bulk path's row reason (the same sentence); a convert item holds no sentence (its words are the client's), so it is answered as the record the
 * write did not reach, `moved`: nothing is written, and a later pass reads the record again, as it does for a lost race (`RecordWriteRaceLost`).
 *
 * ## What holds (the rewrite of one record is made to conflict once, on cue; everything else is production's)
 *
 * - the run completes and no item is listed: the record the conflict met is one that moved, which a later run reads again.
 *
 * Run: node --test testing/standalone/a-conversion-write-conflict-is-a-moved-record-not-a-taken-slot-db.test.js (test stack up, after `npm run build:server`)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openConvertDoor, CONVERT_META } from './_schema-convert.mjs';
import { waitForValue } from '../_shared/wait-for.mjs';

const skip = await mongoSkipReason();
const RENAMED = structuredClone(CONVERT_META);
RENAMED.typeSchemas.entity.person.propertySchemas = { age: { type: 'number' }, handle: { type: 'string' } };
const STEP = { op: 'renameProperty', kind: 'entity', type: 'person', from: 'nick', to: 'handle' };

describe('a conversion write conflict is a moved record, not a taken slot (real MongoDB)', { skip }, () => {
  let door, run, plan;
  before(async () => {
    door = await openConvertDoor({ name: 'b276conflict', spaces: ['conflicts'] });
    run = await door.runModule();
    plan = await import('../../server/dist/brain/write-plan/types.js');
  });
  after(async () => { run?.stopSchemaConvertWatcher(); await door?.close(); });

  it('a WriteConflict from the rewrite of one record lists no item, and the run completes', async () => {
    const space = 'conflicts';
    await door.seed(space, 'entities', Array.from({ length: 5 }, (_, i) => ({ _id: `p-${i}`, name: `P${i}`, type: 'person', properties: { nick: `n${i}` } })));
    door.setMeta(space, RENAMED);
    let conflicts = 0;
    const onRewrite = (_kind, record) => {
      if (record._id === 'p-2' && conflicts === 0) { conflicts++; throw new plan.WriteConflict('entity', record._id); }
    };
    run.stopSchemaConvertWatcher();
    const started = await run.startSchemaConvertRun({ spaceId: space, types: [{ kind: 'entity', type: 'person' }], steps: [STEP], source: { kind: 'act' } }, { onRewrite });
    assert.equal(started.ok, true, JSON.stringify(started));
    run.stopSchemaConvertWatcher();
    let done;
    for (let pass = 0; pass < 10 && !done; pass++) {
      const doc = await waitForValue(async () => { const d = await door.runDoc(space); return d && (d.state !== 'running' || d.sweepLeaseAt === 0) ? d : null; },
        10_000, 50, async () => `the pass did not let go: ${JSON.stringify(await door.runDoc(space))}`, { what: 'a pass to end' });
      if (doc.state !== 'running') { done = doc; break; }
      await run.driveSchemaConvertRun(space, { onRewrite });
    }
    done ??= await door.runDoc(space);
    assert.equal(conflicts, 1, 'the conflict was never raised');
    assert.equal(done.state, 'complete', `the run did not complete: ${JSON.stringify(done)}`);
    const items = await door.itemRows(space);
    assert.deepEqual(items.map(i => [i.recordId, i.reason]), [], `a write conflict was listed as an item: ${JSON.stringify(items)}`);
  });
});
