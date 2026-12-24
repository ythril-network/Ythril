/**
 * The fields an editor clears by a value are empty in the store after the update (Q-1195).
 *
 * `deleteFields` removes some fields of a record by name. For the others an editor has to send the value that means "nothing": an empty
 * type, an empty link list, false for the two marks. The record popup sends exactly these when a person takes such a field out of the JSON,
 * so a value the writer reads another way (or ignores) would answer "Saved" over a field that is still there.
 *
 * Each row below is one field of one kind: stored, cleared through the kind's update writer, and read back from the store.
 *
 * Run: node --test testing/standalone/a-field-cleared-by-a-value-is-empty-in-the-store-db.test.js
 * (requires a prior server build and the test MongoDB)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { SPACE, AUTHOR, openWriteGroupFixture, entityId, factId } from './_write-group.mjs';

const skip = await mongoSkipReason();

const T0 = '2026-11-25T00:00:00.000Z';
const ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const [OTHER, OTHER_FACT] = [entityId(1), factId(1)];
const COLLECTION = { fact: 'facts', entity: 'entities', edge: 'edges', chrono: 'chrono' };

const REQUIRED = {
  fact: { fact: 'a fact' },
  entity: { name: 'A thing', type: 'thing' },
  edge: { from: OTHER, to: entityId(2), label: 'knows' },
  chrono: { title: 'Standup', type: 'event', startsAt: T0, status: 'upcoming' },
};
/** Per kind: the field, the value it is given first, and the value that clears it. */
const ROWS = {
  fact: [['type', 'note', ''], ['linkEntities', [OTHER], []], ['superseded', true, false], ['suppressEmbeddings', true, false]],
  // No type here: every door demands one of an entity, so the popup names it as a field that cannot go.
  entity: [['superseded', true, false],['suppressEmbeddings', true, false]],
  edge: [['type', 'strong', ''], ['superseded', true, false], ['suppressEmbeddings', true, false]],
  chrono: [['linkEntities', [OTHER], []], ['linkFacts', [OTHER_FACT], []], ['superseded', true, false]],
};

describe('a field cleared by a value', { skip }, () => {
  let fx, update;
  before(async () => {
    fx = await openWriteGroupFixture('clearedbyvalue');
    update = {
      fact: (await import('../../server/dist/brain/fact.js')).updateFact,
      entity: (await import('../../server/dist/brain/entities.js')).updateEntityById,
      edge: (await import('../../server/dist/brain/edges.js')).updateEdgeById,
      chrono: (await import('../../server/dist/brain/chrono.js')).updateChrono,
    };
  });
  after(async () => { await fx?.cleanup(); });

  const stamps = { spaceId: SPACE, author: AUTHOR, tags: [], createdAt: T0, updatedAt: T0, seq: 3 };
  beforeEach(async () => {
    await fx.clear();
    await fx.coll('entities').insertMany([{ _id: OTHER, name: 'Other', type: 'thing', ...stamps }, { _id: entityId(2), name: 'End', type: 'thing', ...stamps }]);
    await fx.coll('facts').insertOne({ _id: OTHER_FACT, fact: 'another fact', ...stamps });
  });

  for (const [kind, rows] of Object.entries(ROWS)) {
    for (const [field, value, cleared] of rows) {
      it(`${kind}: ${field} is empty after ${JSON.stringify(cleared)}`, async () => {
        await fx.coll(COLLECTION[kind]).insertOne({ _id: ID, ...stamps, ...REQUIRED[kind] });
        /** What the store holds of the field: the ids the record's links name, or the field itself (empty as absent, '' or false). */
        const held = async () => {
          if (Array.isArray(value)) {
            const links = await fx.coll('links').find({ from: ID }).toArray();
            return links.map(l => l.to);
          }
          return (await fx.coll(COLLECTION[kind]).findOne({ _id: ID }))[field] || null;
        };
        assert.ok(await update[kind](SPACE, ID, { [field]: value }), 'the record was found');
        assert.deepEqual(await held(), value, 'premise: the field is stored first');
        await update[kind](SPACE, ID, { [field]: cleared });
        assert.deepEqual(await held(), Array.isArray(value) ? [] : null);
      });
    }
  }
});
