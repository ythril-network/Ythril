/**
 * A unit-stamp run whose start failed is owed until it runs, and a start over the steps bound refuses the excess where it can be read (Q-1002, bundle-392
 * lens sweep B S-B5 and S-B7).
 *
 * ## What it prevents
 *
 * - **S-B5.** The change follower started its run fire-and-forget (`void startSchemaConvertInTurn(...)`): a start that failed (the store down at that moment,
 *   the run module not yet wired) left no mark and no retry, so the rows with no snapshot of their own were never stamped and read in the new unit. A passed
 *   round's run is owed by `convertOwed`, which the boot resume and the watcher's tick read. The follower marks its start owed in the space's run collection
 *   (`owedStamps`: the steps, the types and the marks the steps read of the schema before), clears it once the start was taken, and the resume and the tick
 *   start every space still owed.
 * - **S-B7.** A new run took every step it was given, 50 stamps and more in one document, while only a restart refused the excess (`too_many_steps`).
 *   A new run holds at most `CONVERSION_STEPS_MAX` steps and lists the rest as refused with that reason, so the answer and the Review say what was not applied.
 *
 * ## What is held (no run wiring is loaded at first, so the follower's start fails)
 *
 * - `startUnitStampsOfChange` of a kg to g change leaves `owedStamps` holding the stamp; after the wiring loads and the boot resume runs, the run holds
 *   `stampUnit kg` and the marker is gone.
 * - A start with `CONVERSION_STEPS_MAX + 3` stamps holds `CONVERSION_STEPS_MAX` of them and refuses the other three as `too_many_steps`.
 *
 * Seen red on b8de31675, first red lines: no `owedStamps` document after the failed start; the run holds every one of the stamps.
 *
 * Run: node --test testing/standalone/a-unit-stamp-start-that-failed-is-owed-until-it-runs-db.test.js (test Mongo, after `npm run build:server`)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openConvertDoor } from './_schema-convert.mjs';
import { conversionSettled } from './_conversion-settled.mjs';

const skip = await mongoSkipReason();
const { CONVERSION_STEPS_MAX } = await import('../../schema/dist/internal.js');
const qty = (unit) => ({ type: 'number', carries: { kind: 'quantity', unit } });
const metaIn = (unit) => ({ typeSchemas: { entity: { Product: { propertySchemas: { weight: qty(unit) } } } } });
const STAMP_KG = { op: 'stampUnit', kind: 'entity', type: 'Product', property: 'weight', unit: 'kg' };

describe('a unit-stamp start that failed is owed until it runs (real MongoDB)', { skip }, () => {
  let door;
  before(async () => {
    door = await openConvertDoor({ name: 'b392owed', spaces: ['owed', 'many'], metaOf: () => ({}) });
  });
  after(async () => { (await door?.runModule().catch(() => null))?.stopSchemaConvertWatcher(); await door?.close(); });

  const runs = (space) => door.mongo.col(door.spaceCollection(space, 'schemaConvertRun'));

  it('S-B5: a start that failed leaves the stamp owed, and the boot resume starts it', async () => {
    const start = await import('../../server/dist/spaces/unit-stamp-start.js');
    // Nothing wired the run module into governance (api/spaces.js is not loaded): the start fails, as a store that is down does.
    assert.equal(start.startUnitStampsOfChange('owed', metaIn('kg'), metaIn('g')), 1);
    await conversionSettled('owed', { what: 'the owed marker of the failed start' });
    const owed = await runs('owed').findOne({ _id: 'owedStamps' });
    assert.ok(owed, 'no owed marker once the failed start settled');
    assert.deepEqual(owed.steps.filter(s => s.op === 'stampUnit'), [STAMP_KG]);
    assert.equal(await runs('owed').findOne({ _id: 'run' }), null, 'a run exists although the start failed: the premise (a failed start) is gone');

    await import('../../server/dist/api/spaces.js');
    door.setMeta('owed', metaIn('g'));
    const run = await door.runModule();
    await run.resumeSchemaConvertRuns();
    await conversionSettled('owed', { what: 'the run the resume starts for the owed stamp' });
    const started = await runs('owed').findOne({ _id: 'run' });
    assert.ok(started?.steps?.some(s => s.op === 'stampUnit'), `the resume started no run that stamps once its work settled: ${JSON.stringify(started)}`);
    assert.deepEqual(started.steps.filter(s => s.op === 'stampUnit'), [STAMP_KG]);
    assert.equal(await runs('owed').findOne({ _id: 'owedStamps' }), null, 'the owed marker is not cleared once the start was taken and its work settled');
  });

  it('S-B7: a new run holds at most the steps bound and refuses the excess as too_many_steps', async () => {
    const run = await door.runModule();
    const steps = Array.from({ length: CONVERSION_STEPS_MAX + 3 }, (_, i) => ({ ...STAMP_KG, property: `weight${i}` }));
    const started = await run.startSchemaConvertRun({ spaceId: 'many', types: [{ kind: 'entity', type: 'Product' }], source: { kind: 'write' }, steps });
    assert.equal(started.ok, true, JSON.stringify(started));
    const doc = await runs('many').findOne({ _id: 'run' });
    assert.equal(doc.steps.length, CONVERSION_STEPS_MAX, `the run holds ${doc.steps.length} steps: the bound is ${CONVERSION_STEPS_MAX}`);
    assert.deepEqual(doc.stepsRefused.map(r => r.reason), ['too_many_steps', 'too_many_steps', 'too_many_steps']);
  });
});
