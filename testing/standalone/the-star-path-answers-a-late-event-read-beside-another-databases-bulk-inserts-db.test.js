/**
 * The star path answers a read whose commit event is late while another database on the same Mongo takes bulk inserts faster than this process's
 * commit stream reads them (Q-961, fix round 19; the cases are `_star-path.mjs` `lateEventCases`'s, the rules in
 * `the-star-path-answers-a-read-whose-commit-event-is-late-db.test.js`).
 *
 * ## The cause this holds
 *
 * Database shard 8 failed the late-event spec twice. A probe in that spec's process, sampling every 250 ms (logs E:/TMP/Ythril/log/q961/s15-fix19/,
 * samples-shard8-probe2.jsonl, analyse-probe2.txt), saw one getMore of the commit stream held on the server for up to 22.3 s, the stream's position up to
 * 23 s behind a time read now, the process's event loop free (timer drift at most 441 ms), and every other test process's change stream held alike,
 * while a neighbour file (`a-star-snapshot-answers-as-its-stored-index-db.test.js`, the 1.3 M statement seed: unordered insertMany calls of 20 000 rows)
 * wrote into its own database. The store answers a change stream's getMore only once its scan reaches the end of the oplog: beside inserts faster than
 * that scan, no getMore answers until the load ends, so no time read now is certified, and every read of the cases fell back as `lagging`, or failed the
 * old precondition that the stream had passed a time read now. Measured apart (getmore-exp.mjs, exp3.log, exp4.log): 20 000-row insertMany calls held a
 * getMore 19 s, with or without a tick write; 1 000-row batches at 67 000 entries a second held one at most 1.9 s.
 *
 * The stream's pace beside such a load is the store's, and the design's rule C says what follows for a spec not about the barrier: it pins its reads to
 * the index (design-timing return: "C1 picked (specs not about the barrier pin index reads ...)"). This file runs the cases beside the load, made here: a
 * second database takes unordered insertMany calls of 20 000 rows for as long as the cases run, and each case checks that the load ran meanwhile.
 *
 * ## Seen red
 *
 * On d1b7e5715's cases (reading the barrier, with the stream precondition), moved unchanged into one shared suite: every case fails at
 * `waitFor timed out after 120000ms — the star snapshot of q961-late-bulk is not current: held at none, the index at 7` (log
 * E:/TMP/Ythril/log/q961/s15-fix19/red1.log): beside the inserts no read was judged `index`, so no snapshot was loaded. Green with the reads pinned
 * and each late event held until the read waited or answered (green1.log, 12.3 s).
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/the-star-path-answers-a-late-event-read-beside-another-databases-bulk-inserts-db.test.js
 */
import { mongoSkipReason, openFixtureMongo } from './_mongo-harness.mjs';
import { describe, it, before, after } from 'node:test';
import { lateEventCases } from './_star-path.mjs';
import assert from 'node:assert/strict';

const skip = await mongoSkipReason();
/** One insertMany of the neighbour: the 1.3 M statement seed's own call size. */
const ROWS = 20_000;
/** The neighbour's collection is dropped after this many calls, so its database stays small. */
const CALLS_PER_DROP = 10;

let neighbour;
let writing = false;
let writer;
let calls = 0;
let callsAtCheck = 0;

const bulkInserts = {
  async start() {
    neighbour = await openFixtureMongo('q961-late-bulk-neighbour');
    writing = true;
    writer = (async () => {
      let n = 0;
      while (writing) {
        const rows = Array.from({ length: ROWS }, (_, i) => ({ s: n + i, p: 7, o: i, nK: 1, nF: 0 }));
        await neighbour.col('n').insertMany(rows, { ordered: false });
        n += ROWS;
        calls++;
        if (calls % CALLS_PER_DROP === 0) await neighbour.col('n').drop().catch(() => undefined);
      }
    })();
  },
  async stop() {
    writing = false;
    await writer?.catch(() => undefined);
    await neighbour?.getDb().dropDatabase().catch(() => undefined);
    await neighbour?.close();
  },
  /** The floor: a case the neighbour wrote nothing beside proves nothing about the load. */
  check() {
    assert.ok(calls > callsAtCheck, `the neighbour inserted ${ROWS} rows at least once while the case ran (${calls} calls in all)`);
    callsAtCheck = calls;
  },
};

const late = lateEventCases({ suite: 'q961-late-bulk', space: 'q961-late-bulk', beside: bulkInserts });

describe('the star path answers a read whose commit event is late, beside another database\'s bulk inserts', { skip }, () => {
  before(late.before);
  after(late.after);
  for (const c of late.cases) it(c.name, c.fn);
});
