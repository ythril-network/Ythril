/**
 * A star snapshot load refused by a memory limit is tried again when a limit changes or after a back-off, never only when the index
 * changes; and the default per-space limit admits the BSBM 4 641 snapshot (Q-961, slice S7; `server/src/rdf/star/engine.ts`,
 * `server/src/config/sparql-limits.ts`).
 *
 * ## The rules
 *
 * 1. **The default fits.** `sparql.memoryPerSpaceBytes`'s default is at least the estimate the S6 run's BSBM 4 641 load was refused at
 *    (556 MB, E:/TMP/Ythril/scratch/q961/s6b-note.md: 4 651 765 rows and the dictionary), and at most the default total.
 * 2. **A raised limit is tried at once.** With `sparql.memoryPerSpaceBytes` set live below a snapshot's base size the load is refused and nothing is held; with the
 *    limit raised and the index unchanged, the next query starts a load and the snapshot is brought current.
 * 3. **The same limits are tried again after a back-off.** {@link starLoadMayStart}: after a refusal at one build, counter and limits, no
 *    load is started before the back-off has passed, one is after it; the back-off doubles with each refusal up to its cap; a changed index
 *    or changed limits start one at once; a load that is running or succeeded is not started again at the same state.
 *
 * ## Seen red
 *
 * On e9cc78fe3: rule 1 fails (the default is 256 MiB); rule 2 fails at its wait (the load is never started again at the same build and
 * counter); rule 3 fails at its import (`starLoadMayStart` is not exported).
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/a-star-snapshot-load-refused-by-a-limit-is-tried-again-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openStarSpace, RDFS_LABEL } from './_star-evaluator.mjs';
import { setStarPath, setSparql, untilSnapshotCurrent, starEngine } from './_star-path.mjs';

const skip = await mongoSkipReason();
const S = 'q961-load-again';
/** A per-space limit below every snapshot's base size: set live, past the bounds a loaded config is held to. */
const TOO_SMALL = 1_000;
/** The estimate the S6 run's BSBM 4 641 load was refused at (bytes, rounded up). */
const BSBM_4641_ESTIMATE = 556_000_000;
let sp;

const ask = () => sp.d.sparqlPost(sp.readKey, S, `SELECT ?s WHERE { ?s <${RDFS_LABEL}> "nobody at all" }`);

describe('a star snapshot load refused by a limit is tried again', { skip }, () => {
  // The door opens first: the server's modules read the config path it sets when they load.
  before(async () => {
    sp = await openStarSpace('q961-load-again', S);
    setStarPath(sp.d, 'on');
  });
  after(async () => { await sp?.d.close(); });

  it('the default per-space limit admits the BSBM 4 641 snapshot, within the default total', async () => {
    const { SPARQL_LIMIT_DEFAULTS } = await import('../../server/dist/config/sparql-limits.js');
    assert.ok(SPARQL_LIMIT_DEFAULTS.memoryPerSpaceBytes >= BSBM_4641_ESTIMATE,
      `the per-space default ${SPARQL_LIMIT_DEFAULTS.memoryPerSpaceBytes} refuses the 4 641 estimate ${BSBM_4641_ESTIMATE}`);
    assert.ok(SPARQL_LIMIT_DEFAULTS.memoryPerSpaceBytes <= SPARQL_LIMIT_DEFAULTS.memoryTotalBytes, 'the per-space default is within the total');
  });

  it('after a refusal, the same state and limits wait out a doubling back-off; a changed index or limit does not', async () => {
    const { starLoadMayStart, STAR_LOAD_RETRY_MS, STAR_LOAD_RETRY_MAX_MS } = await starEngine();
    const t0 = 1_000_000;
    assert.equal(starLoadMayStart(undefined, 'b:1', 'L', t0), true, 'nothing started: start');
    const running = { at: 'b:1', limits: 'L', failures: 0, failedAt: null };
    assert.equal(starLoadMayStart(running, 'b:1', 'L', t0), false, 'started at this state and not refused: not again');
    const refused = { at: 'b:1', limits: 'L', failures: 1, failedAt: t0 };
    assert.equal(starLoadMayStart(refused, 'b:1', 'L', t0 + STAR_LOAD_RETRY_MS - 1), false, 'within the back-off: no load');
    assert.equal(starLoadMayStart(refused, 'b:1', 'L', t0 + STAR_LOAD_RETRY_MS), true, 'the back-off passed: a load');
    const twice = { ...refused, failures: 2 };
    assert.equal(starLoadMayStart(twice, 'b:1', 'L', t0 + STAR_LOAD_RETRY_MS), false, 'a second refusal doubles the back-off');
    assert.equal(starLoadMayStart(twice, 'b:1', 'L', t0 + 2 * STAR_LOAD_RETRY_MS), true);
    const many = { ...refused, failures: 60 };
    assert.equal(starLoadMayStart(many, 'b:1', 'L', t0 + STAR_LOAD_RETRY_MAX_MS), true, 'the back-off stops at its cap');
    assert.equal(starLoadMayStart(refused, 'b:2', 'L', t0), true, 'the index changed: a load at once');
    assert.equal(starLoadMayStart(refused, 'b:1', 'L2', t0), true, 'a limit changed: a load at once');
  });

  it('a load refused by the per-space limit is started again once the limit is raised, the index unchanged', async () => {
    const { heldStarSnapshot, starSnapshotLoading } = await starEngine();
    // Set on the loaded config itself: a reload (`setSparql`) holds the key to its bounds, and every snapshot here is under the lowest.
    const config = (await import('../../server/dist/config/loader.js')).getConfig();
    config.sparql = { ...(config.sparql ?? {}), memoryPerSpaceBytes: TOO_SMALL };
    // The refusal comes at the load's admission, often before the query that started it has answered: what is held after says it.
    await ask();
    await starSnapshotLoading(S)?.catch(() => undefined);
    assert.equal(heldStarSnapshot(S), undefined, 'the load at a limit below its base is refused');
    await ask();
    assert.equal(starSnapshotLoading(S), undefined, 'at the same limits, no load is started again at once');
    assert.equal(heldStarSnapshot(S), undefined, 'nothing is held');
    setSparql(sp.d, { memoryPerSpaceBytes: undefined });
    await untilSnapshotCurrent(sp.d, S, ask, 30_000);
  });
});
