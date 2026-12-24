/**
 * A merge whose commit LANDED but was reported as failed is answered as merged, and still runs everything that
 * follows a merge (bundle-30 plan §A4 and §B2: `inHeldTransaction` reads back inside the hold on a commit error).
 *
 * ## The defect
 *
 * `executeMerge` (`brain/merge.ts`) runs the relink in one transaction and, only after `withTransaction` returns,
 * queues the re-keyed edges for embedding and emits `entity.merged` / `entity.updated` / `entity.deleted`. A commit
 * that applies and is then reported as an error — `maxCommitTimeMS` firing after the commit applied, which the plan
 * adds as a bound, or a reply lost on the wire — throws out of `withTransaction` past all of that. The caller is
 * told the merge failed over a store in which it happened: the absorbed entity is gone, its edges moved, and
 *
 *  - the re-keyed edges are never queued, so they keep no vector and rank by nothing;
 *  - no webhook says the absorbed entity was deleted, so a subscriber mirroring the graph keeps it for ever;
 *  - and the operator, told "failed", retries a merge of an entity that no longer exists.
 *
 * ## The rule
 *
 * On a commit error the writer reads back what it wrote, inside the hold, before releasing it; **a merge that
 * landed is answered merged, and its post-commit effects run** — the embed jobs and the `entity.merged` event.
 *
 * ## The fault (`_write-faults.mjs loseNextCommitReply`)
 *
 * The next `commitTransaction` really commits; then the caller is handed the error a `MaxTimeMSExpired` commit
 * gives (`MongoServerError` 50, which `withTransaction` does not retry). The one built error in the fault module, and
 * why is written there: no store condition gives "committed, reported failed" on demand.
 *
 * Asked at `executeMerge`, which every merge door calls (REST, `POST /api/duplicates/:id/merge`, MCP `graph_merge`,
 * automerge). The survivor carries the record-tier suppression mark so the merge's inline survivor embed is skipped
 * (no model is loaded); the space is not suppressed, so the re-keyed edge's job is queued as it would be.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/a-merge-whose-commit-reply-is-lost-is-answered-merged-db.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { loseNextCommitReply } from './_write-faults.mjs';

const skip = await mongoSkipReason();

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-merge-lost-commit-'));
process.env['CONFIG_PATH'] = path.join(tmpDir, 'config.json');
process.env['DATA_ROOT'] = path.join(tmpDir, 'data');

const SPACE = 'general';
const SURVIVOR = 'aaaaaaaa-0000-4000-8000-0000000000a1';
const ABSORBED = 'aaaaaaaa-0000-4000-8000-0000000000a2';
const OTHER = 'aaaaaaaa-0000-4000-8000-0000000000a3';
const EDGE = 'cccccccc-0000-4000-8000-0000000000c1';
const AUTHOR = { instanceId: 'merge-lost-commit-test', instanceLabel: 'test' };
const ACTOR = { tokenId: 'tok', tokenLabel: 'merge test' };

let mongo, merge, events, unsubscribe, gone, queue, linkIdFor, positions;
const seen = [];
const coll = (n) => mongo.col(`${SPACE}_${n}`);

describe('a merge whose commit reply is lost is answered merged', { skip }, () => {
  before(async () => {
    mongo = await openTestMongo('mergelostcommit');
    fs.writeFileSync(process.env['CONFIG_PATH'], JSON.stringify({
      instanceId: 'merge-lost-commit-test', instanceLabel: 'test', tokens: [], networks: [],
      spaces: [{ id: SPACE, label: 'General', builtIn: true, folders: [], meta: {} }],
    }, null, 2), { mode: 0o600 });
    (await import('../../server/dist/config/loader.js')).loadConfig();
    merge = await import('../../server/dist/brain/merge.js');
    gone = await import('../../server/dist/brain/gone-entity-references.js');
    queue = await import('../../server/dist/brain/embed-queue.js');
    ({ linkIdFor } = await import('../../server/dist/brain/link-id.js'));
    positions = await import('../../server/dist/sync/record-position-stream.js');
    events = await import('../../server/dist/brain/brain-events.js');
    unsubscribe = events.subscribeBrainChanges(SPACE, ev => { seen.push(ev); });
  });
  after(async () => {
    unsubscribe?.();
    await closeTestMongo();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best effort */ }
  });
  beforeEach(async () => {
    for (const c of ['entities', 'edges', 'tombstones', 'embed_jobs', 'links', 'files']) await coll(c).deleteMany({});
    await coll('entities').insertMany([
      { _id: SURVIVOR, spaceId: SPACE, name: 'Ada', type: 'person', tags: [], properties: {}, author: AUTHOR, seq: 1, suppressEmbeddings: true },
      { _id: ABSORBED, spaceId: SPACE, name: 'Ada L.', type: 'person', tags: [], properties: {}, author: AUTHOR, seq: 2 },
      { _id: OTHER, spaceId: SPACE, name: 'Babbage', type: 'person', tags: [], properties: {}, author: AUTHOR, seq: 3 },
    ]);
    // The absorbed entity's edge is re-keyed onto the survivor: a post-commit embed job is owed for its new id.
    await coll('edges').insertOne({ _id: EDGE, spaceId: SPACE, from: ABSORBED, to: OTHER, fromKind: 'entity', toKind: 'entity',
      label: 'worked_with', tags: [], author: AUTHOR, seq: 4 });
    seen.length = 0;
  });

  it('control: a merge whose commit is answered queues the re-keyed edge and emits entity.merged', async () => {
    await merge.executeMerge(SPACE, await coll('entities').findOne({ _id: SURVIVOR }), await coll('entities').findOne({ _id: ABSORBED }), {}, ACTOR);
    const moved = await coll('edges').findOne({ from: SURVIVOR, label: 'worked_with' });
    assert.ok(moved, 'the edge was not relinked onto the survivor');
    assert.ok(await coll('embed_jobs').findOne({ _id: `edge:${moved._id}` }), 'the control queued no job for the re-keyed edge');
    assert.ok(seen.some(e => e.event === 'entity.merged'), 'the control emitted no entity.merged');
  });

  it('a commit that landed and was reported failed: answered merged, the edge queued, entity.merged emitted', async () => {
    const lost = await loseNextCommitReply(mongo);
    let outcome;
    try {
      outcome = await merge.executeMerge(SPACE, await coll('entities').findOne({ _id: SURVIVOR }),
        await coll('entities').findOne({ _id: ABSORBED }), {}, ACTOR).then(v => ({ value: v }), e => ({ error: e }));
    } finally {
      lost.restore();
    }
    assert.ok(lost.fired(), 'fixture: no commit was made, so no reply was lost');
    assert.equal(await coll('entities').findOne({ _id: ABSORBED }), null, 'fixture: the commit did not land — the absorbed entity is still here');
    const moved = await coll('edges').findOne({ from: SURVIVOR, label: 'worked_with' });
    assert.ok(moved, 'fixture: the commit did not land — the edge was not relinked');

    assert.equal(outcome.error, undefined,
      `a merge that LANDED was answered as failed (${outcome.error?.message}): the absorbed entity is gone and its edge moved, `
      + 'and the caller is told to retry a merge of an entity that no longer exists');
    assert.ok(await coll('embed_jobs').findOne({ _id: `edge:${moved._id}` }),
      'the re-keyed edge was never queued for embedding: the post-commit step did not run after a commit that landed');
    assert.ok(seen.some(e => e.event === 'entity.merged'),
      `no entity.merged was emitted for a merge that landed (events: ${JSON.stringify(seen.map(e => e.event))})`);
  });

  /*
   * The merge's SECOND transaction (Q-1141): what was written to the absorbed entity while the merge ran moves to the survivor in one of its own
   * (`settleReferencesToRemovedEntity`). Its error is a warning, so nothing but the skipped embed work showed that a landed commit was read as failed.
   */
  describe('the settle that follows a merge', () => {
    const FACT = 'dddddddd-0000-4000-8000-0000000000d1';
    /** What was written late: an edge with an embed job that failed for good, or a link alone. */
    const LATE = {
      edge: async () => {
        await queue.enqueueEmbedJob(SPACE, 'edge', EDGE, { priority: queue.EMBED_PRIORITY.write });
        await coll('embed_jobs').updateOne({ recordId: EDGE }, { $set: { status: 'failed' } });
      },
      link: async () => {
        await coll('edges').deleteMany({});
        await LATE.linkToo();
      },
      linkToo: async () => {
        await coll('links').insertOne({ _id: linkIdFor(FACT, 'fact', ABSORBED, 'entity'), spaceId: SPACE, from: FACT, fromKind: 'fact', to: ABSORBED,
          toKind: 'entity', author: AUTHOR, seq: 5 });
      },
    };
    const namingAbsorbed = async () => await coll('edges').countDocuments({ $or: [{ from: ABSORBED }, { to: ABSORBED }] }) + await coll('links').countDocuments({ to: ABSORBED });
    async function settleWith(fault) {
      // The merge itself has committed: only an entity that is gone is settled.
      await coll('entities').deleteOne({ _id: ABSORBED });
      const lost = await loseNextCommitReply(mongo, fault);
      try {
        return await gone.settleReferencesToRemovedEntity(SPACE, ABSORBED, { survivorId: SURVIVOR, maxRelinks: 10 }).then(value => ({ value }), error => ({ error }));
      } finally {
        lost.restore();
        assert.ok(lost.fired(), 'fixture: no commit was made, so no reply was lost');
      }
    }

    for (const what of ['edge', 'link']) {
      it(`a late ${what}, the commit landed and was reported failed: settled, and the embed work follows`, async () => {
        await LATE[what]();
        const { value, error } = await settleWith({});
        assert.equal(await namingAbsorbed(), 0, 'fixture: the commit did not land');
        assert.equal(error, undefined, `a settle that landed was answered as failed: ${error?.message}`);
        assert.equal(value.relinked, what === 'edge' ? 1 : 0);
        const now = (await coll('edges').find({ from: SURVIVOR }).toArray()).map(e => e._id);
        assert.deepEqual((await coll('embed_jobs').find({ recordType: 'edge' }).toArray()).map(j => j.recordId), now,
          'the moved edge is queued by nobody, or the job of its old id outlives it');
      });

      it(`a late ${what}, the commit failed and did not land: still a failure, and nothing moved`, async () => {
        await LATE[what]();
        const { error } = await settleWith({ lands: false });
        assert.equal(await namingAbsorbed(), 1, 'fixture: the commit landed');
        assert.ok(error, 'a settle that stored nothing was answered as done');
      });
    }

    it('a late edge and a late link, the commit did not land, and the edge\'s writer took it back meanwhile: still a failure, for the link has not moved', async () => {
      await LATE.linkToo();
      const { error } = await settleWith({ lands: false, meanwhile: async () => { await coll('edges').deleteOne({ _id: EDGE }); } });
      assert.equal(await namingAbsorbed(), 1, 'fixture: the link moved');
      assert.ok(error, 'a settle that stored nothing was answered as done');
    });

    it('the settle counts as an open write until its commit has ended, so a wipe of the space waits for it', async () => {
      const { spaceTransfersRunning } = await import('../../server/dist/sync/space-transfer-fence.js');
      let open;
      const { error } = await settleWith({ meanwhile: async () => { open = spaceTransfersRunning(SPACE); } });
      assert.equal(error, undefined);
      assert.ok(open > 0, 'the settle did not count as open at its commit: what it moved would land in a space that a wipe had emptied');
      assert.equal(spaceTransfersRunning(SPACE), 0, 'the finished settle still counts as open');
    });

    it('the commit did not land, and the edge arrived from its author meanwhile at the version the settle had given it: still a failure', async () => {
      // An edge a peer wrote is changed in place, so the settle and the peer's next edit can give one id the same version.
      await coll('edges').updateOne({ _id: EDGE }, { $set: { author: { instanceId: 'a-peer', instanceLabel: 'Peer' }, seq: 900 } });
      let given;
      const { error } = await settleWith({
        lands: false,
        when: async (session) => { given = (await coll('edges').findOne({ _id: EDGE }, { session })).seq; return true; },
        meanwhile: () => positions.withLandingStamp(SPACE, [positions.arrivalRow(given)],
          ([patch]) => coll('edges').updateOne({ _id: EDGE }, { $set: { seq: given, description: 'edited by the peer', ...patch } }), 'test.arrival'),
      });
      assert.ok(given > 900, 'fixture: the settle gave the edge no version of its own');
      assert.equal((await coll('edges').findOne({ _id: EDGE })).seq, given, 'fixture: the arrival is not stored at the version the settle gave');
      assert.equal(await namingAbsorbed(), 1, 'fixture: the edge moved');
      assert.ok(error, 'a settle that stored nothing was answered as done, because a peer\'s edit has the same version');
    });
  });
});
