/**
 * The type statistics' newest and last changed record are each read from an index in order, never by sorting the type (Q-1050).
 *
 * ## Why
 *
 * The whole-type pass grouped every record of the type to find its two ends (`$top`): on 200 000 entities that took 0.9 to 2.3 s on
 * 2 CPUs (bundle-429 measurement), over the 1 s the ticket allows. The agreed fallback is an index per end, `{ type, createdAt, _id }`
 * and `{ type, updatedAt, _id }`, declared in `spaces/space-indexes.ts` and built with the space, so each end is one sorted `find` with
 * `limit(1)` that walks the index from its newest key: its plan is an index scan with no SORT stage, whatever the type's size.
 *
 * The query below is the one `spaces/entity-type-stats.ts` asks (`typeEndQuery`): the filter its other passes use (`type` exactly, the
 * chosen versions only) and the sort with the lower `_id` winning a tie. The answer's ends on the same records are asserted beside it,
 * so the plan read here is the plan of the rows the answer names.
 *
 * ## Seen red at e6291b59d
 *
 * Both plan cases: no index serves the sort, so the plan holds a SORT stage over the `{ type, pos, _id }` scan.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), npm run build:server, then
 *      node --test testing/standalone/a-type-stats-ends-ride-an-index-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openPushDoor, build } from './_push-door.mjs';

const skip = await mongoSkipReason();

const SPACE = 'tstat-index';
const TYPE = 'Book';
const day = (d) => `2026-01-${String(d).padStart(2, '0')}T00:00:00.000Z`;
/** Records of the type, a fork row newer than all of them and a record of another type newer still: neither may be named. */
const ROWS = [
  ...Array.from({ length: 40 }, (_, i) => build.entity(SPACE, `${SPACE}-b${i}`, 0, { type: TYPE, createdAt: day(1 + (i % 20)), updatedAt: day(1 + ((i * 7) % 25)) })),
  build.entity(SPACE, `${SPACE}-fork`, 0, { type: TYPE, forkOf: `${SPACE}-b1`, createdAt: '2026-02-01T00:00:00.000Z', updatedAt: '2026-02-01T00:00:00.000Z' }),
  build.entity(SPACE, `${SPACE}-paper`, 0, { type: 'Paper', createdAt: '2026-03-01T00:00:00.000Z', updatedAt: '2026-03-01T00:00:00.000Z' }),
];

let door, CHOSEN_VERSION_ROWS, entityTypeStatsAnswer, typeEndQuery, typeCountQueries;

/** Every stage name of a plan, outermost first. */
function stagesOf(plan) {
  const out = [];
  const walk = (s) => { if (!s) return; out.push(s.stage); walk(s.inputStage); (s.inputStages ?? []).forEach(walk); };
  walk(plan);
  return out;
}

describe('the type statistics read their ends from an index', { skip }, () => {
  before(async () => {
    door = await openPushDoor({ suite: 'type_stats_index', spaces: [{ id: SPACE, label: SPACE, folders: [], meta: { suppressEmbeddings: true } }] });
    ({ CHOSEN_VERSION_ROWS } = await import('../../server/dist/brain/chosen-versions.js'));
    ({ entityTypeStatsAnswer, typeEndQuery, typeCountQueries } = await import('../../server/dist/spaces/entity-type-stats.js'));
    await door.coll(SPACE, 'entities').insertMany(ROWS);
  });
  after(async () => { await door?.close(); });

  for (const [end, field] of [['newest', 'createdAt'], ['lastChanged', 'updatedAt']]) {
    it(`${end}: one sorted find, an index scan with no SORT stage`, async () => {
      assert.deepEqual(typeEndQuery(TYPE, field), { filter: { type: TYPE, ...CHOSEN_VERSION_ROWS }, sort: { [field]: -1, _id: 1 } },
        'the module asks another query than the one whose plan is read here');
      const cursor = door.coll(SPACE, 'entities').find({ type: TYPE, ...CHOSEN_VERSION_ROWS }).sort({ [field]: -1, _id: 1 }).limit(1);
      const ex = await cursor.explain('executionStats');
      const stages = stagesOf(ex.queryPlanner.winningPlan);
      const keyPatterns = JSON.stringify(ex.queryPlanner.winningPlan).match(/"keyPattern":\{[^}]*\}/g);
      assert.ok(stages.includes('IXSCAN'), `no index scan: ${stages.join(' < ')}`);
      assert.ok(!stages.includes('SORT'), `the plan sorts the type in memory: ${stages.join(' < ')} (${keyPatterns?.join(', ')})`);
      assert.ok(keyPatterns?.some(p => p.includes(`"type":1,"${field}":-1,"_id":1`)), `the plan does not ride { type, ${field}, _id }: ${keyPatterns?.join(', ')}`);
      const [row] = await door.coll(SPACE, 'entities').find({ type: TYPE, ...CHOSEN_VERSION_ROWS }).sort({ [field]: -1, _id: 1 }).limit(1).toArray();
      const answer = await entityTypeStatsAnswer(SPACE, [SPACE], TYPE);
      assert.equal(answer.members[0][end]?.id, row._id, `the answer's ${end} is not the row the indexed query reads`);
    });
  }

  // The count read every record of the type, since `forkOf` is in no type index: 410-669 ms of the answer's budget on 200 000 (bundle-429,
  // measure after fix round 1). Counting the type on its index and taking off its fork rows (few, on `forkOf_1`) reads no record.
  it('count: the type is counted on its index with no record fetched, and its fork rows are taken off', async () => {
    const { all, forks } = typeCountQueries(TYPE);
    assert.deepEqual(forks, { type: TYPE, forkOf: { $ne: null } }, 'the fork count asks another filter');
    const ex = await door.coll(SPACE, 'entities').aggregate([{ $match: all }, { $limit: 1_001 }, { $count: 'n' }]).explain('executionStats');
    const plan = JSON.stringify(ex);
    assert.ok(/"stage":"(?:COUNT_SCAN|IXSCAN)"/.test(plan), `the count does not ride an index: ${plan.slice(0, 400)}`);
    assert.ok(!/"stage":"FETCH"/.test(plan), `the count fetches records: ${plan.slice(0, 400)}`);
    const answer = await entityTypeStatsAnswer(SPACE, [SPACE], TYPE);
    assert.equal(answer.members[0].count, 40, 'the fork row is counted, or a record of the type is missed');
  });
});
