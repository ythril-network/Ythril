/**
 * A held write whose rows the follower applied in part is seen whole or not at all, whether or not the barrier reads one of its rows
 * (Q-961, S13h fix 6; seventh review, finding 3; `server/src/rdf/triple-index/in-flight.ts` `passes`, `wholeOrNone`).
 *
 * ## The rule (ticket Q-961)
 *
 * Every acknowledged write is in every answer. A write committed and not yet acknowledged may be missing from an index answer, and is seen
 * whole or not at all.
 *
 * ## The defect
 *
 * `passes` judged only the writes that own a row the barrier read above `appliedPos`, and judged "all" by the rows read alone. The follower
 * reads each collection at its own moment (`follow.ts` `changesAfter`), so one batch can apply a part of a write that put its rows in
 * several collections, and a later write can take away the rows of the part not applied (it updates the same record).
 *
 * ## The cases
 *
 * 1. **The part applied is the only row standing.** W1 saves X (applied, acknowledged). The follower's first run R1 reads the entities and
 *    waits. W2, one write, updates X (a row in the entities) and inserts the fact Y (a row in the facts), commits, and is held in its own
 *    follower's run R2, which waits behind R1. W3 then updates X again and stays held, so the row of W2's update of X is gone, and R1, let
 *    go, reads the facts and applies Y alone. The barrier reads X at W3's position and Y at W2's: W2 owns one row read, and it was judged
 *    "all" of itself (Y is applied). The answer holds Y of W2 and X as W1 left it.
 * 2. **No row of the write is read.** The same, and W3 updates Y as well (after R1 read it), so the barrier reads two rows, both W3's: W2
 *    is not judged at all, and the index holds Y as W2 wrote it.
 *
 * Each case asks the star path on and off for X as W2 wrote it and for Y: both found or neither. R2 is held at its first find, so the index
 * stands as R1 left it for the whole of the case; the query's catch-up wait ends at its deadline and reads the records, which hold W2 and W3.
 *
 * ## Seen red
 *
 * Both cases on ae57ba9c3 (the head before S13h fix 6): see the fix round's return for the first failing lines.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/a-held-write-the-follower-applied-in-part-is-seen-whole-or-not-at-all-db.test.js
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openStarSpace } from './_star-evaluator.mjs';
import { entityDoc, followUntilReady } from './_triple-index-read.mjs';
import { setStarPath, setSparql, untilSnapshotCurrent, answered, rowsOf, landHeld, landHeldRows, startHeldRows, recordStatements } from './_star-path.mjs';

const skip = await mongoSkipReason();
const S = 'q961-s13h6-part';
/** A query's time: each catch-up wait is a quarter of what is left, so about a second. */
const TIMEOUT_MS = 4_000;
let sp;
let textIri;

const ask = () => sp.d.sparqlPost(sp.readKey, S, `SELECT ?s WHERE { ?s <${sp.iri.textual1}> "nobody at all" }`);
const current = () => untilSnapshotCurrent(sp.d, S, ask);

/** The entity `id` stating `textual1 = tag`, as `['entities', doc]`. */
const entity = (tag, id) => ['entities', entityDoc(S, id, `S13h6 ${id}`, 'product', { productPropertyTextual1: tag })];
/** The fact `id` stating `text`, as a stored row (the stamp is the writer's). */
const factDoc = (id, text) => ({ _id: id, spaceId: S, seq: 1, fact: text, tags: [], entityIds: [], createdAt: '2026-03-04T05:06:07.000Z', updatedAt: '2026-03-04T05:06:07.000Z',
  author: { instanceId: 'tix-author', instanceLabel: 'Tix' } });
const idsOf = (r) => rowsOf(r).map(([s]) => s.slice(s.lastIndexOf('/') + 1)).sort();

/** A promise and its resolver. */
function gate() {
  let open;
  const shut = new Promise((resolve) => { open = resolve; });
  return { shut, open };
}

/**
 * Hold the follower's runs at the finds of its positioned read (the patch is process-wide, the doors run in this process; `restore()` always,
 * in a `finally`): the first run waits AFTER its read of the entities (`entitiesRead`, let go by `letEntities()`), and AFTER its read of the
 * facts (`factsRead`, `letFacts()`); the second waits BEFORE its first read (`secondReached`, `letSecond()`). Every later run is not held.
 */
async function holdFollower() {
  const { Collection } = await import('mongodb');
  const original = Collection.prototype.find;
  const entities = sp.d.spaceCollection(S, 'entities');
  const facts = sp.d.spaceCollection(S, 'facts');
  const afterEntities = gate();
  const afterFacts = gate();
  const beforeSecond = gate();
  const entitiesRead = gate();
  const factsRead = gate();
  const secondReached = gate();
  let runs = 0;
  let factsHeld = false;
  Collection.prototype.find = function find(filter, options, ...rest) {
    const cursor = original.call(this, filter, options, ...rest);
    const positioned = options?.sort?.pos === 1 && options?.limit === 500 && filter?.pos?.$gt !== undefined;
    if (!positioned) return cursor;
    const toArray = cursor.toArray.bind(cursor);
    if (this.collectionName === entities) {
      const run = ++runs;
      cursor.toArray = async () => {
        if (run === 2) { secondReached.open(); await beforeSecond.shut; }
        const rows = await toArray();
        if (run === 1) { entitiesRead.open(); await afterEntities.shut; }
        return rows;
      };
    } else if (this.collectionName === facts && runs === 1 && !factsHeld) {
      factsHeld = true;
      cursor.toArray = async () => { const rows = await toArray(); factsRead.open(); await afterFacts.shut; return rows; };
    }
    return cursor;
  };
  return {
    entitiesRead: entitiesRead.shut, factsRead: factsRead.shut, secondReached: secondReached.shut,
    letEntities: afterEntities.open, letFacts: afterFacts.open, letSecond: beforeSecond.open,
    restore() { Collection.prototype.find = original; afterEntities.open(); afterFacts.open(); beforeSecond.open(); },
  };
}

/**
 * One case: X and the held write W2 of X and the fact Y, a follower run that applies Y alone, and a later held write W3 that takes the row
 * of W2's update of X away (and, with `w3Fact`, the row of Y). Asks X as W2 wrote it and Y, with the star path on and off.
 */
async function scenario({ tag, w3Fact }) {
  const { followTripleIndexNow } = await import('../../server/dist/rdf/triple-index/follow.js');
  const X = `s13h6-${tag}-x`;
  const Y = `s13h6-${tag}-y`;
  const oldTag = `${tag}-old`;
  const newTag = `${tag}-new`;
  const text = `S13h6 ${tag} fact`;
  await landHeld(sp.d, S, [entity(oldTag, X)]);
  await followUntilReady(sp.d, S);
  await current();
  const hold = await holdFollower();
  let r1;
  let w2;
  let w3;
  try {
    r1 = followTripleIndexNow(S);
    await hold.entitiesRead;
    // W2: one write, two collections. It commits, lands, and waits in its settled hook for the follower's second run (held below).
    const rowsIn = gate();
    w2 = landHeldRows(sp.d, S, [{ collection: 'entities', id: X, set: { 'properties.productPropertyTextual1': newTag } }, { collection: 'facts', id: Y, doc: factDoc(Y, text) }],
      async (step) => { if (step === 'after') rowsIn.open(); });
    await rowsIn.shut;
    hold.letEntities();
    await hold.factsRead;
    // W3 updates X again (the row of W2's update of X moves to W3's position), and Y too in the second case; it commits and stays held.
    const rows3 = [{ collection: 'entities', id: X, set: { 'properties.productPropertyTextual2': 'w3' } }];
    if (w3Fact) rows3.push({ collection: 'facts', id: Y, set: { tags: ['w3'] } });
    w3 = startHeldRows(sp.d, S, rows3);
    await w3.rowsIn;
    hold.letFacts();
    await r1;
    await hold.secondReached;
    const stated = JSON.stringify(await recordStatements(sp.d, S, 'entity', X));
    assert.ok(!stated.includes(newTag), `the index holds X as W1 left it, not W2's update: ${stated}`);
    assert.ok(await sp.d.col(`${S}_rdf_records`).findOne({ _id: `fact:${Y}` }), 'the index holds Y of W2: the follower applied part of the write');

    for (const door of ['on', 'off']) {
      setStarPath(sp.d, door);
      const x = await answered(sp.d, sp.readKey, S, `SELECT ?s WHERE { ?s <${sp.iri.textual1}> "${newTag}" }`);
      const y = await answered(sp.d, sp.readKey, S, `SELECT ?s WHERE { ?s <${textIri}> "${text}" }`);
      const seenX = idsOf(x).includes(X);
      const seenY = idsOf(y).includes(Y);
      assert.equal(seenX, seenY, `star path ${door}: the answer holds both rows of the held write (X as it wrote it, and Y) or neither, not X ${seenX} and Y ${seenY} (${x.headers['server-timing']}; ${y.headers['server-timing']})`);
    }
  } finally {
    setStarPath(sp.d, 'on');
    hold.restore();
    w3?.open();
    await r1?.catch(() => undefined);
    await w2?.catch(() => undefined);
    await w3?.write.catch(() => undefined);
  }
}

describe('a held write the follower applied in part is seen whole or not at all, whether or not the barrier reads a row of it', { skip }, () => {
  before(async () => {
    sp = await openStarSpace('q961-s13h6', S);
    setStarPath(sp.d, 'on');
    setSparql(sp.d, { timeoutMs: TIMEOUT_MS });
    const { stdIri } = await import('../../server/dist/rdf/literals.js');
    textIri = stdIri('schema', 'text').value;
  });
  after(async () => { await sp?.d.close(); });
  beforeEach(async () => { await followUntilReady(sp.d, S); await current(); });

  it('(1) the follower applied the fact of a held write of an entity and a fact, and a later write took the entity\'s row away: the answer holds both or neither', async () => {
    await scenario({ tag: 'one', w3Fact: false });
  });

  it('(2) a later write took the rows of both away, so the barrier reads no row of the held write: the answer holds both or neither', async () => {
    await scenario({ tag: 'two', w3Fact: true });
  });
});
