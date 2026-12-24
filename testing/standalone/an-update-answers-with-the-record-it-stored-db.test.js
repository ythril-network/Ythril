/**
 * The answer to an update that removes fields, and the webhook it raises, hold the record as it is stored: a removed field is in neither
 * (Q-1155).
 *
 * ## What was true before
 *
 * `updateChrono` built its answer from the entry as it was read and the fields it set. A field that the update removed was gone from the
 * store and still in the answer and in the webhook. A client that fills its form from the answer writes the old value back with its next save.
 *
 * ## What holds now
 *
 * For each of the four kinds and each field that `deleteFields` may name on it (`DELETABLE_FIELDS`, the table the writers read): after an
 * update that removes them all, the answer and the webhook's entry hold for each field what the stored record holds. The other three kinds
 * did so already and stay under the same rule here.
 *
 * Run: node --test testing/standalone/an-update-answers-with-the-record-it-stored-db.test.js
 * (requires a prior server build and the test MongoDB)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { captureWebhooks } from './_webhook-capture.mjs';
import { SPACE, AUTHOR, openWriteGroupFixture } from './_write-group.mjs';

const skip = await mongoSkipReason();

const T0 = '2026-11-25T00:00:00.000Z';
const ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const END_A = 'eeeeeeee-0000-4000-8000-000000000001';
const END_B = 'eeeeeeee-0000-4000-8000-000000000002';

/** A value for every field an update may remove, on whichever kinds have it. */
const VALUES = {
  description: 'words', tags: ['red'], properties: { room: '12' },
  weight: 0.5, validFrom: T0, validUntil: '2026-12-25T00:00:00.000Z',
  recurrence: { freq: 'weekly', interval: 1 }, endsAt: '2026-11-26T00:00:00.000Z', confidence: 0.5, suppressEmbeddings: true,
};
/** What each kind holds beside them. */
const REQUIRED = {
  fact: { fact: 'a fact' },
  entity: { name: 'A thing', type: 'thing' },
  edge: { from: END_A, to: END_B, label: 'knows' },
  chrono: { title: 'Standup', type: 'event', startsAt: T0, status: 'upcoming' },
};
const COLLECTION = { fact: 'facts', entity: 'entities', edge: 'edges', chrono: 'chrono' };

describe('an update answers with the record it stored', { skip }, () => {
  let fx, rig, fields, update;
  before(async () => {
    fx = await openWriteGroupFixture('updateanswer');
    fields = (await import('../../server/dist/brain/delete-fields.js')).DELETABLE_FIELDS;
    update = {
      fact: (await import('../../server/dist/brain/fact.js')).updateFact,
      entity: (await import('../../server/dist/brain/entities.js')).updateEntityById,
      edge: (await import('../../server/dist/brain/edges.js')).updateEdgeById,
      chrono: (await import('../../server/dist/brain/chrono.js')).updateChrono,
    };
    rig = await captureWebhooks({
      dispatcher: await import('../../server/dist/webhooks/dispatcher.js'),
      store: await import('../../server/dist/webhooks/store.js'),
    });
  });
  after(async () => { await rig?.stop(); await fx?.cleanup(); });
  beforeEach(async () => { await fx.clear(); });

  // An edge's id is made from its period too: an edge that loses its period is stored under a new id, and one that keeps it is not.
  const CASES = [...Object.keys(REQUIRED).map(kind => ({ kind, keeps: [] })), { kind: 'edge', keeps: ['validFrom', 'validUntil'] }];
  const raised = {};
  for (const { kind, keeps } of CASES) {
    it(`${kind}${keeps.length ? ` that keeps ${keeps.join(' and ')}` : ''}: the removed fields are in the answer and in the webhook exactly as they are stored`, async () => {
      const removed = fields[kind].filter(f => !keeps.includes(f));
      const values = Object.fromEntries(removed.map(f => {
        assert.ok(f in VALUES, `this test has no value for ${f}, a field an update of a ${kind} may remove`);
        return [f, VALUES[f]];
      }));
      await fx.coll(COLLECTION[kind]).insertOne({
        _id: ID, spaceId: SPACE, author: AUTHOR, createdAt: T0, updatedAt: T0, seq: 3, ...REQUIRED[kind], ...values,
      });
      const answer = await update[kind](SPACE, ID, {}, [...removed], { tokenLabel: 'test' });
      const stored = await fx.coll(COLLECTION[kind]).findOne({ _id: answer._id });
      assert.ok(stored, 'the answer names a record that is not stored');
      raised[kind] = (raised[kind] ?? 0) + 1;
      const event = (await rig.seen(`${kind}.updated`, raised[kind])).at(-1);
      assert.equal(event.entry._id, answer._id, 'premise: this is the webhook of another update');

      const read = (record) => Object.fromEntries(removed.map(f => [f, record[f]]));
      for (const f of removed) assert.notDeepEqual(stored[f], values[f], `premise: the update did not remove ${f} from the store`);
      assert.deepEqual(read(answer), read(stored), 'the answer differs from the stored record');
      assert.deepEqual(read(event.entry), read(JSON.parse(JSON.stringify(stored))), 'the webhook differs from the stored record');
    });
  }

  it('the answer and the webhook hold every value the update wrote, for each kind, and no field that a read withholds', async () => {
    const { WITHHELD_FROM_ANSWERS } = await import('../../server/dist/brain/recall-shape.js');
    for (const kind of Object.keys(REQUIRED)) {
      await fx.coll(COLLECTION[kind]).insertOne({
        _id: ID, spaceId: SPACE, author: AUTHOR, createdAt: T0, updatedAt: T0, seq: 3, ...REQUIRED[kind], tags: ['red'], properties: { room: '12' },
      });
      const written = { superseded: true, suppressEmbeddings: true, description: 'new', properties: { floor: 3 } };
      const answer = await update[kind](SPACE, ID, written, undefined, { tokenLabel: 'test' });
      raised[kind] = (raised[kind] ?? 0) + 1;
      const { entry } = (await rig.seen(`${kind}.updated`, raised[kind])).at(-1);
      const stored = await fx.coll(COLLECTION[kind]).findOne({ _id: ID });
      const read = (record) => Object.fromEntries([...Object.keys(written), 'tags', 'seq', 'updatedAt'].map(f => [f, record[f]]));
      assert.equal(stored.superseded, true, `premise: the update of the ${kind} was stored`);
      assert.deepEqual(read(answer), read(stored), `the answer to the update of the ${kind} differs from the stored record`);
      assert.deepEqual(read(entry), read(JSON.parse(JSON.stringify(stored))), `the webhook of the ${kind} differs from the stored record`);
      assert.deepEqual(WITHHELD_FROM_ANSWERS.filter(f => f in answer), [], `the answer of the ${kind} holds a withheld field`);
    }
  });
});
