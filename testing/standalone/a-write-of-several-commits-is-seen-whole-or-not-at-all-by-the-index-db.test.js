/**
 * A write that needs several commits (an unordered `bulkWrite`, an `insertMany`: one commit per document, outside a transaction) is seen whole or not at all
 * by an index answer, while it runs and the follower applies the commits the stream has read (Q-961 S15 fix round, review finding F9;
 * `server/src/rdf/triple-index/open-writes.ts`, `server/src/sync/record-position-stream.ts` `withLandingStamp`, `follow.ts` `followCommits`).
 *
 * ## The rule (ticket Q-961)
 *
 * Every acknowledged write is in every answer. A write committed and not yet acknowledged may be missing from an index answer, and is seen whole or not at all.
 * The rule is per write, not per commit: a transaction is one commit, so the follower's batch end (one tick below the stream position) keeps it whole, but a
 * write of several commits had its parts applied as they came, and a barrier that passed on "no event between the applied time and the read time" let an answer
 * show the commits applied so far.
 *
 * ## What the fix does
 *
 * A write of two or more rows outside a transaction (every positioned write passes `withLandingStamp`) writes an open-write marker into the space's `rdf_state`
 * for its span, removed at its end (expiring after a crash). The follower never ends an apply at a time a marker is open at: it cuts the end back to just below
 * the marker's first commit, so the index stands at a time no write is half done, and a verdict over a time inside the write finds the write's events after the
 * applied time and reads the records. The cost is two writes of one small document per write of several rows.
 *
 * ## The cases
 *
 * 1. **A write held between its commits.** An entity and a fact in one positioned write, the fact held back after the entity committed; the follower runs and
 *    the verdict is asked meanwhile. Whenever the verdict says `index`, the index holds the entity if and only if it holds the fact. Once the write ended the
 *    follower applies both.
 * 2. **An `insertMany` of many documents with catch-ups among its commits.** The follower runs back to back while the write runs; whenever the verdict says
 *    `index`, the index holds none or all of the write's documents.
 * 3. **An unordered `bulkWrite`**, the same.
 *
 * The cases fail on the code before the fix: the verdict said `index` over a prefix of the write.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/a-write-of-several-commits-is-seen-whole-or-not-at-all-by-the-index-db.test.js
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openStarSpace } from './_star-evaluator.mjs';
import { entityDoc, followUntilReady } from './_triple-index-read.mjs';
import { setStarPath, setSparql, rawCollection } from './_star-path.mjs';
import { elapse } from '../_shared/sleep.mjs';
import { inOwnRequest } from './_own-request.mjs';

const skip = await mongoSkipReason();
const S = 'q961-s15fix-whole';
/** A query's time. */
const TIMEOUT_MS = 4_000;
let sp;

const factDoc = (id, text) => ({ _id: id, spaceId: S, seq: 1, fact: text, tags: [], entityIds: [], createdAt: '2026-03-04T05:06:07.000Z', updatedAt: '2026-03-04T05:06:07.000Z',
  author: { instanceId: 'tix-author', instanceLabel: 'Tix' } });

/** A promise and its resolver. */
function gate() {
  let open;
  const shut = new Promise((resolve) => { open = resolve; });
  return { shut, open };
}

const follow = async () => (await import('../../server/dist/rdf/triple-index/follow.js')).followTripleIndexNow(S);
const verdict = async () => {
  const { formMetaOf } = await import('../../server/dist/rdf/triple-index/follow.js');
  const { indexVerdict } = await import('../../server/dist/rdf/triple-index/read.js');
  return indexVerdict(S, formMetaOf(S), Date.now() + TIMEOUT_MS);
};
/** How many records of the index's own table the ids `like` name (a record row exists for a record with statements). */
const indexed = (like) => sp.d.col(`${S}_rdf_records`).countDocuments({ _id: { $regex: like } });

/**
 * Run `write()` (the promise of a write of several commits) while this loop asks for the verdict, as a query that arrives during the write does: the first
 * look finds events after the applied time, the catch-up run applies what the stream has read, and the second look (under the first read time) passes. Every
 * verdict that says `index` must show none or all of the `n` documents `like` names. Answers what it saw.
 */
async function raced(write, like, n) {
  let done = false;
  const writing = write().finally(() => { done = true; });
  const seen = { index: 0, records: 0, partial: [] };
  while (!done) {
    const v = await verdict();
    if (v.read !== 'index') { seen.records++; continue; }
    seen.index++;
    const count = await indexed(like);
    if (count !== 0 && count !== n) seen.partial.push(count);
  }
  await writing;
  console.log(`# S15 fix F9: ${seen.index} index verdicts, ${seen.records} records verdicts, partial counts ${JSON.stringify(seen.partial)}`);
  return seen;
}

describe('a write of several commits is seen whole or not at all by the index', { skip }, () => {
  before(async () => {
    sp = await openStarSpace('q961-s15fix-whole', S);
    setStarPath(sp.d, 'on');
    setSparql(sp.d, { timeoutMs: TIMEOUT_MS });
  });
  after(async () => { await sp?.d.close(); });
  beforeEach(async () => { await followUntilReady(sp.d, S); });

  it('(1) an entity and a fact in one write, the fact held back after the entity committed: the verdict says index only with both rows or neither', async () => {
    const stream = await import('../../server/dist/sync/record-position-stream.js');
    const hold = gate();
    const entityIn = gate();
    const X = 'f9-held-x';
    const Y = 'f9-held-y';
    const write = inOwnRequest(() => stream.withLandingStamp(S, [stream.localRow(1, X, null), stream.localRow(1, Y, null)], async (patches) => {
      await rawCollection(sp.d, sp.d.spaceCollection(S, 'entities')).insertOne({ ...entityDoc(S, X, 'F9 held X', 'product', { productPropertyTextual1: 'f9-held' }), ...patches[0] });
      entityIn.open();
      await hold.shut;
      await rawCollection(sp.d, sp.d.spaceCollection(S, 'facts')).insertOne({ ...factDoc(Y, 'F9 held fact'), ...patches[1] });
    }, 'q961.s15fix'));
    try {
      await entityIn.shut;
      // The follower runs with the entity committed and the fact not: whatever the verdict says over the half-written write, the index shows none or both.
      for (let i = 0; i < 3; i++) {
        await follow();
        const v = await verdict();
        if (v.read === 'index') {
          const x = await indexed(`^entity:${X}$`);
          const y = await indexed(`^fact:${Y}$`);
          assert.equal(x, y, `the verdict said index over a write in part: the entity's row ${x === 1 ? 'is' : 'is not'} in the index, the fact's ${y === 1 ? 'is' : 'is not'} (verdict ${JSON.stringify(v)})`);
        }
      }
    } finally {
      hold.open();
      await write;
    }
    await followUntilReady(sp.d, S);
    assert.equal(await indexed(`^entity:${X}$`), 1, 'the index holds the entity once the write ended');
    assert.equal(await indexed(`^fact:${Y}$`), 1, 'the index holds the fact once the write ended');
  });

  /**
   * One write of `N` documents as a door writes a big one: a command of `PER_COMMAND` documents at a time (`writeInOneCommands` chunks by the bytes it may
   * send), `PAUSE_MS` apart, as a slow store or a long write would space them. Every command commits its documents one by one; the follower's catch-up lands
   * between them.
   */
  const N = 3_000;
  const PER_COMMAND = 150;
  const PAUSE_MS = 150;
  const manyCommands = (prefix, run) => async () => {
    const stream = await import('../../server/dist/sync/record-position-stream.js');
    const docs = Array.from({ length: N }, (_, i) => factDoc(`${prefix}${i}`, `F9 ${prefix}${i}`));
    return inOwnRequest(() => stream.withLandingStamp(S, docs.map(d => stream.localRow(1, d._id, null)), async (patches) => {
      for (let at = 0; at < N; at += PER_COMMAND) {
        if (at > 0) await elapse(PAUSE_MS, 'simulated latency: the write\'s commands are this far apart');
        await run(docs.slice(at, at + PER_COMMAND).map((d, i) => ({ ...d, ...patches[at + i] })));
      }
    }, 'q961.s15fix'));
  };

  it('(2) an insertMany of 3 000 facts in commands of 150, follower runs among them: every verdict that says index shows none or all of them', async () => {
    const seen = await raced(manyCommands('f9-many-', (part) => rawCollection(sp.d, sp.d.spaceCollection(S, 'facts')).insertMany(part)), '^fact:f9-many-', N);
    assert.deepEqual(seen.partial, [], `a verdict said index while the index held part of the write (counts ${seen.partial.join(', ')} of ${N}; ${seen.index} index verdicts, ${seen.records} records)`);
    await followUntilReady(sp.d, S);
    assert.equal(await indexed('^fact:f9-many-'), N, 'the index holds every document once the write ended');
  });

  it('(3) an unordered bulkWrite of 3 000 facts in commands of 150, follower runs among them: every verdict that says index shows none or all of them', async () => {
    const seen = await raced(manyCommands('f9-bulk-', (part) => rawCollection(sp.d, sp.d.spaceCollection(S, 'facts'))
      .bulkWrite(part.map(document => ({ insertOne: { document } })), { ordered: false })), '^fact:f9-bulk-', N);
    assert.deepEqual(seen.partial, [], `a verdict said index while the index held part of the write (counts ${seen.partial.join(', ')} of ${N}; ${seen.index} index verdicts, ${seen.records} records)`);
    await followUntilReady(sp.d, S);
    assert.equal(await indexed('^fact:f9-bulk-'), N, 'the index holds every document once the write ended');
  });
});
