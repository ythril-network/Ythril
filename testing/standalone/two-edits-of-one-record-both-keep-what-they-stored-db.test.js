/**
 * Two edits of one record at the same moment both keep what they stored (bundle-497, Q-1207).
 *
 * ## The defect
 *
 * An edit read the record, merged the sent properties (for an entity and an edge the tags too) into what it had read, and only then read the
 * version it wrote above. A write that landed in between was inside the version the filter accepted, so the older merge replaced it, and both
 * callers were answered with success. A miss that was tried again took a new version and wrote the same old merge.
 *
 * ## The rule
 *
 * What an edit stores is made from the row its write lands on. The other edit lands at each of the two places it can (`WINDOWS`), through the
 * product's own update, and afterwards the record holds what BOTH said. That goes for every kind, for a file's details, for a removal
 * (`deleteFields` names one key, so it takes one key), for a relabel, which moves the edge onto another id, and for what the schema check
 * judged. A merge of two entities writes only over the two records it read: when one moved, it reads both again and decides anew.
 *
 * "The row it was made from" is more than its `seq`. A sync that settles two bodies at one version, a soft delete and the clearing of a lapsed
 * chrono entry all change a row and leave its `seq` as it was.
 *
 * With `If-Match` nothing changes: the edit names one version, and a write of another version in between refuses it. What touches the row and
 * leaves its version (a cleared text, another body at the same version) does not.
 *
 * A fork's kept version is written over the parent that was read, so a text the retention pass cleared meanwhile stays cleared.
 *
 * ## Seen red
 *
 * On 6.5.10 (2b2362b1d): 57 of the 74 cases it had then; three of the merge that meets an edit came later. The other 17 hold there and have to go on holding: a plain `If-Match`, a cleared text, an upload that a
 * delete overtook, an edge a peer wrote, and the edits that change nothing of the record's own.
 *
 * Run: node --test testing/standalone/two-edits-of-one-record-both-keep-what-they-stored-db.test.js  (a server build and the test MongoDB)
 */
import { describe, it, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { build, openPushDoor } from './_push-door.mjs';
import { parkWrites } from './_write-faults.mjs';

const skip = await mongoSkipReason();
const S = 'b495-edits';
/** A space that refuses an entity of the type `owned` without its `owner`. */
const STRICT = 'b495-strict';
const STRICT_META = { validationMode: 'strict', typeSchemas: { entity: { owned: { propertySchemas: { owner: { type: 'string', required: true } } } } } };

/** Each kind: its collection, its row, the product's own update, and whether its tags are joined (a fact's and an entry's are replaced, by contract). */
const KINDS = {
  entity: { part: 'entities', row: build.entity, module: 'brain/entities.js', update: 'updateEntityById', joinsTags: true },
  fact: { part: 'facts', row: build.fact, module: 'brain/fact.js', update: 'updateFact', joinsTags: false },
  chrono: { part: 'chrono', row: build.chrono, module: 'brain/chrono.js', update: 'updateChrono', joinsTags: false },
  edge: { part: 'edges', row: build.edge, module: 'brain/edges.js', update: 'updateEdgeById', joinsTags: true },
};

let door, proto, merge, files, storage, retention, forkKeep, fill, registry, ours;
/** What a case put on the driver's prototype; taken off again after it. */
let undo = [];

const coll = (kind, space = S) => door.coll(space, KINDS[kind].part);
const stored = (kind, id, space = S) => coll(kind, space).findOne({ _id: id });
/** `update(kind, id, updates, deleteFields, ifMatchSeq)`: the product's own edit of one record. */
const update = (kind, id, updates, deleteFields, { ifMatchSeq, space = S } = {}) =>
  KINDS[kind].edit(space, id, updates, deleteFields, undefined, undefined, ifMatchSeq);

async function seed(kind, extra = {}, space = S) {
  const id = randomUUID();
  // Written here (`author`): a relabel moves only an edge this instance wrote.
  await coll(kind, space).insertOne(KINDS[kind].row(space, id, 5, { properties: { old: 'kept' }, tags: ['old'], description: 'as seeded', pos: 5, posAtSeq: 5, author: ours, ...extra }));
  return id;
}

/** How many edits of `part` were refused because of their `If-Match`, as the metric says. */
const refusedCount = async (part) => (await registry.getSingleMetric('ythril_brain_write_seq_total').get()).values
  .filter(v => v.labels.collection === part && v.labels.outcome === 'refused').reduce((n, v) => n + v.value, 0);

const fileRow = (path) => door.coll(S, 'files').findOne({ _id: path });
async function seedFile(extra = {}) {
  const path = `notes/${randomUUID()}.md`;
  await door.coll(S, 'files').insertOne(build.filemeta(S, path, 5, { properties: { old: 'kept' }, sizeBytes: 1, pos: 5, posAtSeq: 5, author: ours, ...extra }));
  return path;
}

/**
 * The two places another edit can land while one is on its way. Each runs `other` once, there, and answers whether it ran.
 *
 *  - after the edit's first read of the row, before anything else of it;
 *  - when the edit's first write of the row is about to be sent: it has its version, and the write misses.
 */
const WINDOWS = {
  'after the read': (collName, id, other) => {
    const orig = proto.findOne;
    let ran = false;
    proto.findOne = async function readThenOther(...args) {
      const row = await orig.apply(this, args);
      if (ran || this.collectionName !== collName || args[0]?._id !== id) return row;
      ran = true;
      await other();
      return row;
    };
    undo.push(() => { proto.findOne = orig; });
    return () => ran;
  },
  'before the write': (collName, _id, other) => {
    const park = parkWrites(proto);
    undo.push(() => park.restore());
    const { reached, release } = park.arm(collName);
    let ran = false;
    void reached.then(async () => { ran = true; try { await other(); } finally { release(); } });
    return () => ran;
  },
};

/** Run `edit` with `other` landing in `window`; both have to be accepted. Answers the edit's own answer. */
async function meet(window, collName, id, edit, other) {
  let otherOutcome;
  const landed = WINDOWS[window](collName, id, async () => { otherOutcome = await other().then(value => ({ value }), error => ({ error })); });
  const answer = await edit();
  assert.ok(landed(), `fixture: the edit never reached the place "${window}", so nothing met`);
  assert.ifError(otherOutcome.error);
  assert.ok(otherOutcome.value, 'fixture: the other edit stored nothing');
  return answer;
}

/** A peer's copy of the stored row, at the row's own version and with these properties, arrives. */
async function pushBody(kind, id, properties) {
  const { part, row } = KINDS[kind];
  const { _id, seq, spaceId, pos, posAtSeq, ...body } = await stored(kind, id);
  await door.push('/batch-upsert', { [part]: [row(S, id, seq, { ...body, properties })] }, { spaceId: S });
}

/**
 * A row that another body at its own version takes the place of. Of two bodies at one version every member stores the same one, and which one is
 * the server's to say: so one is pushed onto the other, and the row is put back with the one that lost. Answers `swap`, the arrival of the other.
 */
async function seedReplaceable(kind) {
  const bodies = [{ old: 'kept' }, { arrived: 1 }];
  const id = await seed(kind, { properties: bodies[0], author: { instanceId: 'a-peer', instanceLabel: 'Peer' } });
  const seeded = await stored(kind, id);
  await pushBody(kind, id, bodies[1]);
  const winner = (await stored(kind, id)).properties;
  const loser = bodies.find(b => !isDeepStrictEqual(b, winner));
  await coll(kind).deleteMany({ $or: [{ _id: id }, { forkOf: id }] });
  await coll(kind).insertOne({ ...seeded, properties: loser });
  return { id, arrived: winner, swap: async () => {
    await pushBody(kind, id, winner);
    assert.deepEqual((await stored(kind, id)).properties, winner, 'fixture: the other body did not take the row\'s place');
    return true;
  } };
}

describe('two edits of one record both keep what they stored', { skip }, () => {
  before(async () => {
    door = await openPushDoor({ suite: 'b495_edits', spaces: [{ id: S, label: 'Edits', folders: [], meta: {} }, { id: STRICT, label: 'Strict', folders: [], meta: STRICT_META }] });
    for (const kind of Object.values(KINDS)) kind.edit = (await import(`../../server/dist/${kind.module}`))[kind.update];
    merge = await import('../../server/dist/brain/merge.js');
    files = await import('../../server/dist/files/file-meta.js');
    storage = await import('../../server/dist/files/files.js');
    retention = await import('../../server/dist/brain/chrono-redaction.js');
    forkKeep = await import('../../server/dist/brain/fork-keep.js');
    fill = await import('../../server/dist/sync/fill-file-meta.js');
    ({ register: registry } = await import('../../server/dist/metrics/registry.js'));
    ours = (await import('../../server/dist/config/author.js')).authorRef();
    proto = Object.getPrototypeOf(door.mongo.col('probe'));
  });
  afterEach(() => { for (const f of undo.reverse()) f(); undo = []; });
  after(async () => { await door?.close(); });

  for (const [kind, { part, joinsTags }] of Object.entries(KINDS)) {
    for (const window of Object.keys(WINDOWS)) {
      it(`${kind}, the other edit lands ${window}: both properties are stored, and the answer says so`, async () => {
        const id = await seed(kind);
        const answer = await meet(window, `${S}_${part}`, id,
          () => update(kind, id, { properties: { mine: 1 } }), () => update(kind, id, { properties: { theirs: 2 } }));
        const row = await stored(kind, id);
        assert.deepEqual(row.properties, { old: 'kept', mine: 1, theirs: 2 });
        assert.deepEqual(answer.properties, row.properties, 'the answer describes another record than the stored one');
        assert.equal(answer.seq, row.seq);
      });

      it(`${kind}, the other edit lands ${window}: removing one property removes that one only`, async () => {
        const id = await seed(kind, { properties: { old: 'kept', gone: true } });
        await meet(window, `${S}_${part}`, id,
          () => update(kind, id, {}, ['properties.gone']), () => update(kind, id, { properties: { theirs: 2 }, description: 'theirs' }));
        const row = await stored(kind, id);
        assert.deepEqual({ properties: row.properties, description: row.description }, { properties: { old: 'kept', theirs: 2 }, description: 'theirs' });
      });

      if (joinsTags) {
        it(`${kind}, the other edit lands ${window}: both tags are stored, and the answer says so`, async () => {
          const id = await seed(kind);
          const answer = await meet(window, `${S}_${part}`, id, () => update(kind, id, { tags: ['mine'] }), () => update(kind, id, { tags: ['theirs'] }));
          const row = await stored(kind, id);
          assert.deepEqual([...row.tags].sort(), ['mine', 'old', 'theirs']);
          assert.deepEqual([...answer.tags].sort(), [...row.tags].sort(), 'the answer describes another record than the stored one');
        });
      }

      it(`${kind}, the other edit lands ${window}: an edit with If-Match is refused and changes nothing`, async () => {
        const id = await seed(kind);
        const refused = await refusedCount(part);
        const answer = await meet(window, `${S}_${part}`, id,
          () => update(kind, id, { properties: { mine: 1 } }, undefined, { ifMatchSeq: 5 }), () => update(kind, id, { properties: { theirs: 2 } }));
        assert.equal(answer, null, 'an edit of a version that is gone was accepted');
        assert.equal(await refusedCount(part), refused + 1, 'the refused edit is not counted once');
        assert.deepEqual((await stored(kind, id)).properties, { old: 'kept', theirs: 2 });
      });
    }

    it(`${kind}: six edits at once are all accepted and all stored`, async () => {
      const id = await seed(kind);
      const keys = Array.from({ length: 6 }, (_, n) => `k${n}`);
      const outcomes = await Promise.allSettled(keys.map(key => update(kind, id, { properties: { [key]: true } })));
      // An edit that answers `null` stored nothing and says "not found": refused as well, never counted as accepted.
      const refused = outcomes.filter(o => !o.value).map(o => o.reason ?? new Error('answered null ("not found") for a record that is there'));
      assert.equal(refused.length, 0, `${refused.length} of 6 were refused: ${refused[0]?.stack}`);
      assert.deepEqual(Object.keys((await stored(kind, id)).properties).filter(k => k !== 'old').sort(), keys, 'what was accepted is not what is stored');
    });

    for (const window of Object.keys(WINDOWS)) {
      it(`${kind}, a sync puts another body at the same version ${window}: the edit is made on that body`, async () => {
        const { id, arrived, swap } = await seedReplaceable(kind);
        const answer = await meet(window, `${S}_${part}`, id, () => update(kind, id, { properties: { mine: 1 } }), swap);
        const row = await stored(kind, id);
        assert.deepEqual(row.properties, { ...arrived, mine: 1 });
        assert.deepEqual(answer.properties, row.properties, 'the answer describes another record than the stored one');
      });

      it(`${kind}, a sync puts another body at the version of If-Match ${window}: the edit is accepted and made on that body`, async () => {
        const { id, arrived, swap } = await seedReplaceable(kind);
        const answer = await meet(window, `${S}_${part}`, id,
          () => update(kind, id, { properties: { mine: 1 } }, undefined, { ifMatchSeq: 5 }), swap);
        assert.ok(answer, 'refused for a version that did not change');
        assert.deepEqual((await stored(kind, id)).properties, { ...arrived, mine: 1 });
      });
    }
  }

  for (const window of Object.keys(WINDOWS)) {
    it(`a file's details, the other edit lands ${window}: both properties are stored`, async () => {
      const path = await seedFile();
      await meet(window, `${S}_files`, path,
        () => files.updateFileMeta(S, path, { properties: { mine: 1 } }), () => files.updateFileMeta(S, path, { properties: { theirs: 2 } }).then(() => true));
      assert.deepEqual((await door.coll(S, 'files').findOne({ _id: path })).properties, { old: 'kept', mine: 1, theirs: 2 });
    });

    it(`a relabel, the other edit lands ${window}: the moved edge holds what the other edit stored`, async () => {
      const id = await seed('edge');
      const { from } = await stored('edge', id);
      await meet(window, `${S}_edges`, id,
        () => update('edge', id, { label: 'knows' }), () => update('edge', id, { properties: { theirs: 2 }, description: 'theirs', tags: ['theirs'] }));
      const rows = await coll('edge').find({ from }).toArray();
      assert.equal(rows.length, 1, `the relationship is stored ${rows.length} times`);
      const [{ _id, label, properties, description, tags }] = rows;
      assert.deepEqual({ label, properties, description, tags: [...tags].sort() },
        { label: 'knows', properties: { old: 'kept', theirs: 2 }, description: 'theirs', tags: ['old', 'theirs'] });
      assert.notEqual(_id, id, 'fixture: the edge never moved, so the move was not tested');
      assert.ok(await door.coll(S, 'tombstones').findOne({ _id: id }), 'the old place of the edge has no deletion mark');
    });

    it(`a relabel of a peer's edge, the other edit lands ${window}: it stays in place and holds both`, async () => {
      const id = await seed('edge', { author: { instanceId: 'a-peer', instanceLabel: 'Peer' } });
      const answer = await meet(window, `${S}_edges`, id,
        () => update('edge', id, { label: 'knows' }), () => update('edge', id, { properties: { theirs: 2 } }));
      const row = await stored('edge', id);
      assert.deepEqual({ label: row.label, properties: row.properties }, { label: 'knows', properties: { old: 'kept', theirs: 2 } });
      assert.equal(answer.label, 'knows');
    });

    it(`the clearing of a lapsed chrono entry lands ${window}: the edit does not write the cleared text back`, async () => {
      const id = await seed('chrono', { properties: { old: 'kept', gone: true }, _contentExpireAt: new Date(0) });
      await meet(window, `${S}_chrono`, id, () => update('chrono', id, {}, ['properties.gone']), () => retention.redactLapsedChronoContent(S, new Date()));
      const row = await stored('chrono', id);
      assert.equal(row.contentRedacted, true);
      assert.equal(row.description, undefined, 'the cleared description is back');
    });

    it(`a file is flagged deleted ${window}: the edit of its details answers "gone" and changes nothing`, async () => {
      const path = await seedFile();
      const answer = await meet(window, `${S}_files`, path,
        () => files.updateFileMeta(S, path, { properties: { mine: 1 } }), () => files.markFileMetaDeleted(S, path).then(() => true));
      assert.equal(answer, null, 'an edit of a deleted file was accepted');
      const row = await fileRow(path);
      assert.ok(row.deletedAt);
      assert.equal(row.properties?.mine, undefined, 'the edit landed on the record of a deleted file');
    });

    it(`a repair fills a file's details ${window}: the edit keeps what it filled`, async () => {
      const path = await seedFile({ properties: undefined });
      await door.coll(S, 'files').updateOne({ _id: path }, { $unset: { properties: '' } });
      await meet(window, `${S}_files`, path, () => files.updateFileMeta(S, path, { properties: { mine: 1 } }),
        async () => (await fill.fillFileMetaFromStray(S, { _id: path, properties: { filled: 1 } })) === 'merged');
      assert.deepEqual((await fileRow(path)).properties, { filled: 1, mine: 1 });
    });

    it(`a delete takes the bytes and the record ${window}: the upload it overtook leaves no record`, async () => {
      // No bytes stand at the path: the delete took the ones the upload had written.
      const path = await seedFile();
      await meet(window, `${S}_files`, path,
        () => files.upsertFileMeta(S, path, 7, { description: 'new' }), () => files.deleteFileMeta(S, path).then(() => true));
      assert.equal(await fileRow(path), null, 'a record names a file that is not there');
    });

    it(`a file is removed ${window}: writing the file again leaves a live record`, async () => {
      const path = await seedFile();
      await storage.writeFile(S, path, 'written');
      await meet(window, `${S}_files`, path,
        () => files.upsertFileMeta(S, path, 7, { description: 'new' }).then(() => true), () => files.deleteFileMeta(S, path).then(() => true));
      const row = await fileRow(path);
      assert.ok(row, 'the bytes stand at the path and no record names them');
      const { sizeBytes, description, feedMarker, deletedAt, author, createdAt } = row;
      assert.deepEqual({ sizeBytes, description, feedMarker, deletedAt }, { sizeBytes: 7, description: 'new', feedMarker: undefined, deletedAt: undefined });
      assert.ok(author && createdAt, 'the record of the new file has no author or no date');
    });

    it(`the schema check judges the record as it is stored, the other edit lands ${window}`, async () => {
      const id = await seed('entity', { type: 'free', properties: { owner: 'someone' } }, STRICT);
      // Alone, the removal is allowed: a record of the type `free` needs no owner. The other edit gives it the type that does.
      const refusal = await meet(window, `${STRICT}_entities`, id,
        () => update('entity', id, {}, ['properties.owner'], { space: STRICT }).then(() => null, err => err),
        () => update('entity', id, { type: 'owned' }, undefined, { space: STRICT }));
      const row = await stored('entity', id, STRICT);
      assert.deepEqual({ type: row.type, properties: row.properties }, { type: 'owned', properties: { owner: 'someone' } }, 'the space stores a record it refuses');
      assert.equal(refusal?.constructor?.name, 'SchemaViolationError', `the removal answered ${refusal}`);
    });
  }

  for (const moved of ['survivor', 'absorbed']) {
    it(`a merge is refused when the ${moved} record changed after it was read, and both records stay`, async () => {
      const ids = { survivor: await seed('entity'), absorbed: await seed('entity') };
      const read = { survivor: await stored('entity', ids.survivor), absorbed: await stored('entity', ids.absorbed) };
      await update('entity', ids[moved], { properties: { theirs: 2 } });
      const refusal = await merge.executeMerge(S, read.survivor, read.absorbed, { old: 'kept' }).then(() => null, err => err);
      assert.deepEqual((await stored('entity', ids[moved]))?.properties, { old: 'kept', theirs: 2 }, 'the merge dropped what the other edit stored');
      assert.equal(refusal?.code, 'write_race_lost', `the merge answered ${refusal}`);
      for (const id of Object.values(ids)) assert.ok(await stored('entity', id), 'a refused merge removed a record');
    });
  }

  // "Before the write" is the place that needs the marks: by then the merge has decided from both records.
  for (const window of Object.keys(WINDOWS)) {
    for (const moved of ['survivor', 'absorbed']) {
      it(`a merge meets an edit of the ${moved} record that lands ${window}: the merged record holds what the edit stored`, async () => {
        const ids = { survivor: await seed('entity'), absorbed: await seed('entity') };
        const outcome = await meet(window, `${S}_entities`, ids[moved],
          () => merge.mergeEntities(S, ids.survivor, ids.absorbed, []), () => update('entity', ids[moved], { properties: { theirs: 2 } }));
        assert.equal(outcome.kind, 'merged', JSON.stringify(outcome));
        assert.deepEqual((await stored('entity', ids.survivor)).properties, { old: 'kept', theirs: 2 });
        assert.equal(await stored('entity', ids.absorbed), null);
      });
    }
  }

  it('a text cleared after a fork\'s parent was read is not written back by the resolve', async () => {
    const id = await seed('chrono', { _contentExpireAt: new Date(0) });
    const parent = await stored('chrono', id);
    await retention.redactLapsedChronoContent(S, new Date());
    const written = await forkKeep.writeKeptBody(S, 'chrono', parent, { ...parent, title: 'kept' }, { aboveVersion: 5, ifMatchSeq: 5, blank: [] });
    const row = await stored('chrono', id);
    assert.equal(row.contentRedacted, true, 'fixture: the text was not cleared');
    assert.equal(row.description, undefined, 'the cleared description is back');
    assert.equal(written, null, 'a resolve over a parent that changed was accepted');
  });

  /** The next commit lands, and its caller is told to run the whole transaction again, as when the answer is lost and the repeated commit finds none. */
  async function runNextTransactionTwice() {
    const { MongoServerError } = await import('mongodb');
    const session = door.mongo.getMongo().startSession();
    const sessions = Object.getPrototypeOf(session);
    await session.endSession();
    const { commitTransaction } = sessions;
    let fired = false;
    sessions.commitTransaction = async function (...args) {
      const answer = await commitTransaction.apply(this, args);
      if (fired) return answer;
      fired = true;
      throw new MongoServerError({ ok: 0, code: 251, codeName: 'NoSuchTransaction', errmsg: 'no such transaction', errorLabels: ['TransientTransactionError'] });
    };
    undo.push(() => { sessions.commitTransaction = commitTransaction; });
    return () => fired;
  }

  it('a relabel that landed and whose transaction runs again is answered as stored, and stands once', async () => {
    const id = await seed('edge');
    const { from } = await stored('edge', id);
    const twice = await runNextTransactionTwice();
    const answer = await update('edge', id, { label: 'knows' });
    assert.ok(twice(), 'fixture: no transaction was committed');
    assert.equal(answer?.label, 'knows', 'a stored relabel was answered "not found"');
    const rows = await coll('edge').find({ from }).toArray();
    assert.deepEqual(rows.map(r => ({ _id: r._id, label: r.label })), [{ _id: answer._id, label: 'knows' }]);
  });

  it('a merge that landed and whose transaction runs again is answered as merged', async () => {
    const [survivor, absorbed] = [await seed('entity'), await seed('entity', { properties: { old: 'kept', theirs: 2 } })];
    const twice = await runNextTransactionTwice();
    const outcome = await merge.mergeEntities(S, survivor, absorbed, []);
    assert.ok(twice(), 'fixture: no transaction was committed');
    assert.equal(outcome.kind, 'merged', JSON.stringify(outcome));
    assert.deepEqual((await stored('entity', survivor)).properties, { old: 'kept', theirs: 2 });
    assert.equal(await stored('entity', absorbed), null);
  });

  it('an edit with If-Match is accepted when only the retention pass touched the entry', async () => {
    const id = await seed('chrono', { _contentExpireAt: new Date(0) });
    const answer = await meet('before the write', `${S}_chrono`, id,
      () => update('chrono', id, { properties: { mine: 1 } }, undefined, { ifMatchSeq: 5 }), () => retention.redactLapsedChronoContent(S, new Date()));
    assert.ok(answer, 'refused for a version that did not change');
    const row = await stored('chrono', id);
    assert.deepEqual({ mine: row.properties.mine, description: row.description }, { mine: 1, description: undefined });
  });

  it('a file edit that names nothing answers the row, and one of a field of this instance takes no version', async () => {
    const path = await seedFile({ excerpt: 'made here' });
    assert.equal((await files.updateFileMeta(S, path, {}))?._id, path);
    await files.updateFileMeta(S, path, {}, ['excerpt']);
    const row = await fileRow(path);
    assert.deepEqual({ seq: row.seq, excerpt: row.excerpt }, { seq: 5, excerpt: undefined });
  });
});
