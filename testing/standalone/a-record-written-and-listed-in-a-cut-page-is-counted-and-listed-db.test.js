/**
 * A conversion run whose page was cut after a record was written and listed unconverted tells that record in its tally and its items
 * (bundle-446 fix round, finding F14).
 *
 * ## What it prevents
 *
 * A record whose change the run refuses still has the units it was stored in written alone (Q5), and is then listed unconverted for the rest. That
 * write moves it onto the target fingerprint, and a page the cut ended before its last record reads it as converted at the resume and skips it. The
 * tally of a landed record (D1, `onLanded`) was made for `rewritten` and `stamped` only: a record written and listed was counted, and its item
 * written, only at the end of the page, so a page that was cut lost both. The run completed with `unconverted` 0 and no item for a record that is
 * still unconverted.
 *
 * ## The case
 *
 * Two records of one type: the first has a rename the schema refuses (its value is too long for the new property) beside a unit stamp that is
 * written alone, the second converts. The second's rewrite fails once (the test's `onRewrite`), which cuts the page after the first was written
 * and listed. The first is counted unconverted, and has its item, at the cut and at the end of the resumed run.
 *
 * Run: node --test testing/standalone/a-record-written-and-listed-in-a-cut-page-is-counted-and-listed-db.test.js (test Mongo, after `npm run build:server`)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openConvertDoor } from './_schema-convert.mjs';

const skip = await mongoSkipReason();
const S = 'listedcut';
const qty = (unit) => ({ type: 'number', carries: { kind: 'quantity', unit } });
const BEFORE = { validationMode: 'warn', typeSchemas: { entity: { Product: { propertySchemas: { weight: qty('kg'), nick: { type: 'string' } } } } } };
const AFTER = { validationMode: 'warn', typeSchemas: { entity: { Product: { propertySchemas: { weight: qty('g'), nick: { type: 'string' }, alias: { type: 'string', pattern: '^(..?)?$' } } } } } };
const STEPS = [
  { op: 'stampUnit', kind: 'entity', type: 'Product', property: 'weight', unit: 'kg' },
  { op: 'renameProperty', kind: 'entity', type: 'Product', from: 'nick', to: 'alias' },
];

describe('a record written and listed in a cut page is counted and listed (real MongoDB)', { skip }, () => {
  let door;
  before(async () => {
    door = await openConvertDoor({ name: 'b446listedcut', spaces: [S], metaOf: () => BEFORE });
    await door.snapshotKept(S, door.fp(S));
  });
  after(async () => { (await door?.runModule().catch(() => null))?.stopSchemaConvertWatcher(); await door?.close(); });

  it('the record stamped alone and listed, in a page cut by a later record, is in the counts and the items after the cut and after the resume', async () => {
    const fpBefore = door.fp(S);
    await door.seed(S, 'entities', [
      { _id: 'a-long', name: 'Long', type: 'Product', properties: { weight: 300, nick: 'toolong' }, schemaFingerprint: fpBefore },
      { _id: 'b-ok', name: 'Ok', type: 'Product', properties: { weight: 300, nick: 'ok' }, schemaFingerprint: fpBefore },
    ]);
    door.setMeta(S, AFTER);
    const run = await door.runModule();
    let cut = false;
    const started = await run.startSchemaConvertRun({ spaceId: S, types: [{ kind: 'entity', type: 'Product' }], steps: STEPS, source: { kind: 'write' } },
      { onRewrite: (_kind, record) => { if (record._id === 'b-ok' && !cut) { cut = true; throw new Error('the stop'); } } });
    assert.equal(started.ok, true, JSON.stringify(started));
    const atCut = await door.runSettled(S, 'the cut pass to end');
    assert.equal(cut, true, 'the second record was never rewritten: the page was not cut');
    assert.equal(atCut.state, 'running', `the cut pass leaves the run to resume: ${JSON.stringify(atCut)}`);
    const first = await door.coll(S, 'entities').findOne({ _id: 'a-long' });
    assert.equal(first.schemaFingerprint, door.fp(S), 'the first record was not written alone: the case does not reach what it asks');
    assert.equal(atCut.counts.unconverted, 1, `the cut page lost the record it wrote and listed: ${JSON.stringify(atCut.counts)}`);
    assert.deepEqual((await door.itemRows(S)).map(i => i.recordId), ['a-long'], 'the cut page lost the item of the record it wrote and listed');

    const done = await door.driveToEnd(S);
    assert.equal(done.state, 'complete', JSON.stringify(done));
    assert.equal(done.counts.unconverted, 1, `the resumed run's tally lost the record: ${JSON.stringify(done.counts)}`);
    assert.equal(done.counts.rewritten, 1, JSON.stringify(done.counts));
    assert.deepEqual((await door.itemRows(S)).map(i => [i.recordId, i.reason]), [['a-long', 'not_conforming']]);
  });
});
