/**
 * A write REQUEST is seen whole or not at all by an index answer, however many stamps, commands or write paths it uses (Q-961 S15 fix round 3, second
 * barrier review F1 and F2; `server/src/rdf/triple-index/write-request.ts`, `server/src/rdf/triple-index/open-writes.ts`, `server/src/db/record-write-observer.ts`).
 *
 * ## The rule (ticket Q-961)
 *
 * Every acknowledged write is in every answer. A write committed and not yet acknowledged may be missing from an index answer, and is then seen whole or not at
 * all. The unit is the request the door answers once. The round before held a write whole within one `withLandingStamp` only; a request that runs several stamps
 * (`commitPlans`: one per kind, then the link reconcile) or a path with no stamp at all (`retyped-entity-edges.ts`) was seen in part between them.
 *
 * ## The cases
 *
 * 1. **F1: a save_bulk of an entity and an edge, the follower running between the two kinds.** The edge's commit is held at the database door; the entity has
 *    committed. Whenever the verdict says `index` meanwhile, the index holds the entity only if it holds the edge, and the edge is not stored yet: so not the
 *    entity. Once the request ended the index holds both.
 * 2. **F2: a retype whose edges' unstamp is a write with no stamp.** The entity's new type has committed and the `updateMany` that takes the stamp off its edges
 *    is held at the door. Whenever the verdict says `index`, the index holds the retyped entity only if its edges have lost their stamp.
 *
 * The cases fail on 0ae31e954: the verdict said `index` over the entity alone (a one-row stamp opens no marker, and the unstamp has none).
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/a-write-request-is-seen-whole-by-the-index-across-its-stamps-and-writes-db.test.js
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openStarSpace } from './_star-evaluator.mjs';
import { edgeDoc, followUntilReady, landAll } from './_triple-index-read.mjs';
import { recordStatements, termKeys } from './_star-path.mjs';
import { raceDeadline } from '../_shared/sleep.mjs';

const skip = await mongoSkipReason();
const S = 'q961-r3-request';
const TIMEOUT_MS = 4_000;
let sp;
let writeKey;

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
const indexed = (like) => sp.d.col(`${S}_rdf_records`).countDocuments({ _id: { $regex: like } });

/**
 * Hold the next write of `method` on collection `name` at the database door, before it reaches the store (the journal is asked first and the write waits for
 * its answer, `record-write-observer.ts`). Answers `{ reached, release }`; the real journal still runs once released.
 */
async function holdAtDoor(name, methods) {
  const { recordWriteJournal } = await import('../../server/dist/rdf/triple-index/journal.js');
  const { setRecordWriteJournal } = await import('../../server/dist/db/record-write-observer.js');
  const real = recordWriteJournal(() => { void follow().catch(() => undefined); });
  const reached = gate();
  const hold = gate();
  let armed = true;
  setRecordWriteJournal({
    wants: (n) => real.wants(n),
    before: (n, method, args) => {
      if (!armed || n !== name || !methods.includes(method)) return real.before(n, method, args);
      armed = false;
      return (async () => { reached.open(); await hold.shut; return real.before(n, method, args); })();
    },
    after: (ticket) => real.after(ticket),
  });
  return { reached: reached.shut, release: hold.open, restore: () => setRecordWriteJournal(real) };
}

/** Wait until the door holds the write, and say what the call answered when it answered first (a refused call would never reach the held write). */
async function reachedOrAnswered(held, call) {
  const first = await raceDeadline(Promise.race([held.reached.then(() => 'held'), call]), 30_000, 'race timeout: the door held the write the case waits for',
    () => { throw new Error('the request neither reached the held write nor answered'); });
  assert.equal(first, 'held', `the request was answered before its write was held: ${first?.text}`);
}

describe('a write request is seen whole or not at all by the index, across its stamps and its write paths', { skip }, () => {
  before(async () => {
    sp = await openStarSpace('q961-r3-request', S);
    writeKey = (await sp.d.mint('q961-r3-request-writer', { [S]: sp.d.row({ knowledge: 'write' }) })).key;
  });
  after(async () => { await sp?.d.close(); });
  beforeEach(async () => { await followUntilReady(sp.d, S); });

  it('(1) F1: a save_bulk of an entity and an edge, the edge held after the entity committed: the verdict says index only without the entity', async () => {
    const held = await holdAtDoor(`${S}_edges`, ['insertOne', 'insertMany', 'bulkWrite']);
    const call = sp.d.toolCall(writeKey, 'save_bulk', {
      space: S, entities: [{ $ref: 'r3a', name: 'R3 request entity', type: 'product' }, { $ref: 'r3b', name: 'R3 request entity two', type: 'product' }],
      edges: [{ from: '$ref:r3a', to: '$ref:r3b', label: 'r3-request-edge' }],
    });
    try {
      await reachedOrAnswered(held, call);
      const entity = await sp.d.col(`${S}_entities`).findOne({ name: 'R3 request entity' });
      assert.ok(entity, 'the entity of the request has committed while its edge is held');
      assert.equal(await sp.d.col(`${S}_edges`).countDocuments({ label: 'r3-request-edge' }), 0, 'the edge of the request is not stored yet');
      for (let i = 0; i < 2; i++) {
        await follow();
        const v = await verdict();
        if (v.read === 'index') {
          assert.equal(await indexed(`^entity:${entity._id}$`), 0, `the verdict said index over a request in part: the index holds its entity and the request's edge is not stored (verdict ${JSON.stringify(v)})`);
        }
      }
    } finally {
      held.release();
      held.restore();
    }
    const done = await call;
    assert.ok(!done.isError, `the save_bulk was answered: ${done.text}`);
    await followUntilReady(sp.d, S);
    const entity = await sp.d.col(`${S}_entities`).findOne({ name: 'R3 request entity' });
    const edge = await sp.d.col(`${S}_edges`).findOne({ label: 'r3-request-edge' });
    assert.equal(await indexed(`^entity:${entity._id}$`), 1, 'the index holds the entity once the request ended');
    assert.equal(await indexed(`^edge:${edge._id}$`), 1, 'the index holds the edge once the request ended');
  });

  it('(2) F2: a retype whose edges\' unstamp is held after the entity committed: the verdict says index only with the entity as it was', async () => {
    const stamped = ['r3-stamped-1', 'r3-stamped-2'].map((id, i) => edgeDoc(S, id, 'prod-3', `feat-${i + 1}`, `r3Stamped${i}`, { schemaFingerprint: 'sf-r3' }));
    await landAll(sp.d, S, stamped.map(doc => ['edges', doc]));
    await followUntilReady(sp.d, S);
    const { keyOf } = await termKeys(sp.d, S);
    const conformsTo = async (id) => (await recordStatements(sp.d, S, 'edge', id)).filter(st => String(keyOf.get(st[1]) ?? st[1]).includes('conformsTo')).length;
    assert.deepEqual([await conformsTo('r3-stamped-1'), await conformsTo('r3-stamped-2')], [1, 1], 'both edges are stamped in the index');
    const entityBefore = JSON.stringify(await recordStatements(sp.d, S, 'entity', 'prod-3'));

    const held = await holdAtDoor(`${S}_edges`, ['updateMany']);
    const call = sp.d.toolCall(writeKey, 'update_entity', { space: S, id: 'prod-3', type: 'r3-retyped' });
    try {
      await reachedOrAnswered(held, call);
      const stored =await sp.d.col(`${S}_entities`).findOne({ _id: 'prod-3' });
      assert.equal(stored.type, 'r3-retyped', 'the entity has its new type while the unstamp of its edges is held');
      for (let i = 0; i < 2; i++) {
        await follow();
        const v = await verdict();
        if (v.read !== 'index') continue;
        const entityNow = JSON.stringify(await recordStatements(sp.d, S, 'entity', 'prod-3'));
        const stamps = (await conformsTo('r3-stamped-1')) + (await conformsTo('r3-stamped-2'));
        assert.ok(entityNow === entityBefore || stamps === 0,
          `the verdict said index over a retype in part: the index holds the retyped entity and ${stamps} of the 2 edges still stamped (verdict ${JSON.stringify(v)})`);
      }
    } finally {
      held.release();
      held.restore();
    }
    const done = await call;
    assert.ok(!done.isError, `the update_entity was answered: ${done.text}`);
    await followUntilReady(sp.d, S);
    assert.deepEqual([await conformsTo('r3-stamped-1'), await conformsTo('r3-stamped-2')], [0, 0], 'the index holds both edges without their stamp once the request ended');
    assert.notEqual(JSON.stringify(await recordStatements(sp.d, S, 'entity', 'prod-3')), entityBefore, 'the index holds the retyped entity once the request ended');
  });
});
