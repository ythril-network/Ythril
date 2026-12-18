/**
 * The star path answers a read whose write's commit event is late, by waiting a bounded time for it (Q-961, slice S13i, change 3;
 * `server/src/rdf/star/engine.ts` `starReadiness`, `server/src/rdf/star/overlay.ts` `reached`).
 *
 * ## The rules
 *
 * The index barrier gives a read the counter W of the last commit; the overlay serves only counters its events reached. When the commit
 * landed and its event has not (`ahead`), the read waits up to `STAR_AHEAD_WAIT_MS` (250 ms), or until the query's deadline if that comes
 * first, for the overlay to reach W, and answers at W; past the wait it falls back as before (`ahead`). Either way its answer holds the
 * write (the owner's rule: every acknowledged write is in every answer).
 *
 * 1. **A short delay.** An event 60 ms after the read began to wait for it (the event is held until the read waits, `untilWaitingOnAhead`; timed from the
 *    commit it could be announced before the read reached the overlay): the star path answers (its `star` phase), the answer holds the write, no `ahead` fallback is
 *    counted and one wait is counted `served`.
 * 2. **A long delay.** An event held until the read answered (past the wait, inside the 2 s after which the overlay is closed as silent): the
 *    existing engine answers, the answer holds the write, one `ahead` fallback and one `timeout` wait are counted; after the event the star path answers.
 * 3. **The deadline bounds the wait.** With `sparql.timeoutMs` 1 000 and the verdict's read of the state row held until about 150 ms of it are left
 *    (`holdStateRead`), an event held until the read answered: the wait ends by the deadline (its observed time under 200 ms, not the wait's 250) and
 *    is counted `timeout`.
 *
 * The cases are not about the barrier, so the space's reads are pinned to its index (`pinIndexReads`; Q-961 rule C, design-timing return: "C1 picked
 * (specs not about the barrier pin index reads ...)"), and every late event is held until the read waits for it or answered, not timed from the commit.
 * Fix round 19 measured why: beside another database's bulk inserts the store answered no getMore of the commit stream for up to 22 s, so the barrier
 * judged every read `lagging` (database shard 8, twice). The same cases run beside such a load in
 * `the-star-path-answers-a-late-event-read-beside-another-databases-bulk-inserts-db.test.js`.
 *
 * ## Seen red
 *
 * On 7007b6bb2 rule 1 fails at `an event 60 ms late: the star path answers` (every `ahead` read fell back); rules 2 and 3 fail at their
 * first read of `ythril_sparql_star_ahead_waits_total` (no such series).
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/the-star-path-answers-a-read-whose-commit-event-is-late-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { lateEventCases } from './_star-path.mjs';

const skip = await mongoSkipReason();
// The cases are `_star-path.mjs` `lateEventCases`'s, shared with the file that runs them beside another database's bulk inserts.
const late = lateEventCases({ suite: 'q961-late-event', space: 'q961-late-event' });

describe('the star path answers a read whose commit event is late', { skip }, () => {
  before(late.before);
  after(late.after);
  for (const c of late.cases) it(c.name, c.fn);
});
