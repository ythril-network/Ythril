/**
 * The background work the server holds is a gauge, `ythril_background_work_in_flight{kind}`, read at scrape (Q-1096, bundle-446).
 *
 * ## The finding
 *
 * The module that holds every piece of background work (`server/src/util/background-work.ts`) knew how much of it ran, and no operator could ask:
 * a sweep that hung, or a queue of audit rows that grew, showed only as the shutdown's warning at the end. The kinds are a closed list, so the
 * label set is bounded and one gauge per kind is cheap to read.
 *
 * ## What it holds
 *
 * 1. The gauge exists on the registry, with one series per kind of `BACKGROUND_KINDS`, each 0 while nothing of that kind runs.
 * 2. It counts the work held now, by kind: a job running raises its kind's series by one and leaves it when the job ends.
 * 3. The docs name it (`metric-docs-coverage.test.js` holds the table; this holds the row's words).
 *
 * ## Seen red
 *
 * Before the gauge: `register.getSingleMetric('ythril_background_work_in_flight')` is undefined, so every case fails naming it.
 *
 * Run: npm run build:server, then node --test testing/standalone/the-background-work-in-flight-is-a-gauge-per-kind.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { allDocsText } from './_docs.mjs';

const NAME = 'ythril_background_work_in_flight';
const { register } = await import('../../server/dist/metrics/registry.js');
const bg = await import('../../server/dist/util/background-work.js');

/** The gauge's series as `{ kind: value }`, read the way a scrape reads it. */
async function reading() {
  const gauge = register.getSingleMetric(NAME);
  assert.ok(gauge, `${NAME} is not on the registry`);
  const { values } = await gauge.get();
  return Object.fromEntries(values.map(v => [v.labels.kind, v.value]));
}

describe('ythril_background_work_in_flight', () => {
  it('has one series per kind, each 0 while nothing of that kind runs', async () => {
    const now = await reading();
    assert.deepEqual(Object.keys(now).sort(), [...bg.BACKGROUND_KINDS].sort());
    assert.ok(Object.values(now).every(n => n === 0), `work was running when the case began: ${JSON.stringify(now)}`);
  });

  it('counts the work held now by kind, and the series falls when the job ends', async () => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    bg.startInBackground('audit-row', 'gauge-a', () => gate);
    bg.holdInBackground('audit-row', 'gauge-b', gate);
    bg.startInBackground('ttl-index', 'gauge-a', () => gate);
    const during = await reading();
    assert.equal(during['audit-row'], 2);
    assert.equal(during['ttl-index'], 1);
    assert.equal(during['kg-snapshot'], 0);
    release();
    await bg.untilBackgroundSettled({ key: 'gauge-a' }, 2_000);
    await bg.untilBackgroundSettled({ key: 'gauge-b' }, 2_000);
    const after = await reading();
    assert.equal(after['audit-row'], 0);
    assert.equal(after['ttl-index'], 0);
  });

  it('is in the docs with its kind label', () => {
    const row = allDocsText().split('\n').find(l => l.startsWith(`| \`${NAME}\``));
    assert.ok(row, `no row of the metrics table names ${NAME}`);
    assert.match(row, /gauge/);
    assert.match(row, /`kind`/);
  });
});
