/**
 * A conversion run whose page was cut after some of its records were written, and that is resumed, tells in its tally every record it converted
 * (bundle-446, D1: the drive of a 1500-record conversion stopped mid-page and resumed read `rewritten` 1446).
 *
 * ## What it prevents
 *
 * A page writes its records one at a time and stores the tally of the page with its cursor only after the last. A stop (or a page that fails) in
 * between leaves the records written and the tally without them, and the resume reads the page again from the saved cursor: the records are already
 * at the target fingerprint, so it skips them and nothing ever counts them. The run's status, and the audit row of its end, then say fewer
 * records changed than did. A record that lands is counted as it lands, and the status still reads done plus left as the type's record count.
 *
 * ## The case
 *
 * Twelve records stored in kg, the usual unit now g; the run's stamp step rewrites each. The first pass is cut by the test's `onRewrite` before
 * the eighth record (seven are written, no tally of the page was saved); the resume finishes the run. The run counts twelve rewritten.
 *
 * Run: node --test testing/standalone/a-run-cut-in-a-page-and-resumed-counts-every-record-it-converted-db.test.js (test Mongo, after `npm run build:server`)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openConvertDoor } from './_schema-convert.mjs';

const skip = await mongoSkipReason();
const qty = (unit) => ({ type: 'number', carries: { kind: 'quantity', unit } });
const productIn = (unit) => ({ validationMode: 'warn', typeSchemas: { entity: { Product: { propertySchemas: { weight: qty(unit) } } } } });
const STAMP = { op: 'stampUnit', kind: 'entity', type: 'Product', property: 'weight', unit: 'kg' };
const TYPES = [{ kind: 'entity', type: 'Product' }];
const RECORDS = 12;
const CUT_AT = 8;

describe('a run cut in a page and resumed counts every record it converted (real MongoDB)', { skip }, () => {
  let door, fpKg;
  before(async () => {
    door = await openConvertDoor({ name: 'b446cut', spaces: ['cut'], metaOf: () => productIn('kg') });
    fpKg = door.fp('cut');
    await door.snapshotKept('cut', fpKg);
  });
  after(async () => { (await door?.runModule().catch(() => null))?.stopSchemaConvertWatcher(); await door?.close(); });

  it('the tally of the resumed run equals the records rewritten, whichever page the stop cut', async () => {
    const ids = Array.from({ length: RECORDS }, (_, i) => `p-${String(i + 1).padStart(2, '0')}`);
    await door.seed('cut', 'entities', ids.map(id => ({ _id: id, name: id, type: 'Product', properties: { weight: 300 }, schemaFingerprint: fpKg })));
    door.setMeta('cut', productIn('g'));
    const run = await door.runModule();
    // F7: the metric of records converted counts them as they land too, so a page the stop cut still has them in it. Read as a difference: it is the process's.
    const metric = await import('../../server/dist/metrics/schema-convert-metrics.js');
    const rewrittenInMetric = async () => (await metric.schemaConvertRecordsTotal.get()).values.find(v => v.labels.outcome === 'rewritten')?.value ?? 0;
    const metricBefore = await rewrittenInMetric();
    let calls = 0;
    const started = await run.startSchemaConvertRun({ spaceId: 'cut', types: TYPES, steps: [STAMP], source: { kind: 'write' } },
      { onRewrite: () => { calls += 1; if (calls === CUT_AT) throw new Error('the stop'); } });
    assert.equal(started.ok, true, JSON.stringify(started));
    const cut = await door.runSettled('cut', 'the cut pass to end');
    assert.equal(cut.state, 'running', `the cut pass leaves the run to resume: ${JSON.stringify(cut)}`);
    const written = (await door.coll('cut', 'entities').find({ 'properties.weight@unit': 'kg' }).toArray()).length;
    assert.equal(written, CUT_AT - 1, 'the cut pass wrote the records before the cut');

    // Between the cut and the resume the status still reads one total: what the run counted plus what is left is the type's record count.
    const between = await run.schemaConvertStatus('cut');
    const doneOf = (c) => c.stamped + c.rewritten + c.unconverted + c.moved;
    assert.equal(doneOf(between.counts) + between.left, RECORDS, `done plus left after the cut: ${JSON.stringify(between)}`);

    const done = await door.driveToEnd('cut');
    assert.equal(done.state, 'complete', JSON.stringify(done));
    const rewritten = (await door.coll('cut', 'entities').find({ 'properties.weight@unit': 'kg' }).toArray()).length;
    assert.equal(rewritten, RECORDS, 'every record was rewritten once the run resumed');
    assert.equal(done.counts.rewritten, rewritten, `the tally says ${done.counts.rewritten} rewritten of the ${rewritten} records the run rewrote: ${JSON.stringify(done.counts)}`);
    assert.equal(await rewrittenInMetric() - metricBefore, rewritten, 'the metric of records converted is short of the records the run rewrote: the cut page\'s landed records never reached it');
  });
});
