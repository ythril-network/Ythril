/**
 * An upsert that names a value judges it in the unit it stores it in (Q-1002, bundle-392 final review, N1; design-rev Q5, amendment A4).
 *
 * ## What it prevents
 *
 * The three upsert planners (`plan-entity.ts`, `plan-fact.ts`, `plan-chrono.ts`) judged a caller's new value by merging it over the stored record AS IT
 * MEANS (the era's `weight@unit: kg` written beside the old value). The caller's `weight: 5` was named, so the owed unit was skipped and the store got
 * no unit: the store holds 5 in the usual unit now (g), the check had judged 5 kg. With `minimum: 10` g the 5 g was accepted; with `maximum: 1000` g a
 * valid 5 g was refused. A converge judges the record it LEAVES, built from what it stores (`folded.data`), as a patch does.
 *
 * ## What is held (strict space, weight kg then g, a row whose stamp is the kg variation's)
 *
 * For each planner (entity, fact, chrono):
 * - `minimum: 10` g: `{weight: 5}` over the kg-era row is refused (5 g is below it), and the row is unchanged;
 * - `maximum: 1000` g: `{weight: 5}` is accepted, stored unit-less, and its converted value is 5.
 *
 * Seen red on b8de31675, first red line: the converge of `{weight: 5}` under `minimum: 10` is accepted (judged 5000 g).
 *
 * Run: node --test testing/standalone/an-upsert-judges-a-callers-value-in-the-unit-it-stores-it-in-db.test.js (test Mongo, after `npm run build:server`)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openConvertDoor } from './_schema-convert.mjs';
import { waitForValue } from '../_shared/wait-for.mjs';

const skip = await mongoSkipReason();
const SPACES = ['n1min', 'n1max'];
const BOUND = { n1min: { minimum: 10 }, n1max: { maximum: 1000 } };
const qty = (unit, extra = {}) => ({ type: 'number', carries: { kind: 'quantity', unit }, ...extra });
const metaIn = (unit, extra = {}) => ({
  validationMode: 'strict',
  typeSchemas: {
    entity: { Product: { propertySchemas: { weight: qty(unit, extra) } } },
    fact: { Reading: { propertySchemas: { weight: qty(unit, extra) } } },
    chrono: { event: { propertySchemas: { weight: qty(unit, extra) } } },
  },
});
const STARTS = '2026-09-01T00:00:00.000Z';

describe('an upsert judges a caller\'s value in the unit it stores it in (real MongoDB)', { skip }, () => {
  let door, entities, facts, chrono;
  const ids = {};
  before(async () => {
    door = await openConvertDoor({ name: 'b392n1', spaces: SPACES, metaOf: () => metaIn('kg') });
    entities = await import('../../server/dist/brain/entities.js');
    facts = await import('../../server/dist/brain/fact.js');
    chrono = await import('../../server/dist/brain/chrono.js');
    for (const s of SPACES) {
      const fpKg = door.fp(s);
      await waitForValue(() => door.mongo.col(door.spaceCollection(s, 'schemaSnapshots')).findOne({ _id: fpKg }), 10_000, 50, undefined, { what: `the kg snapshot of ${s}` });
      ids[s] = { entities: randomUUID(), facts: randomUUID(), chrono: randomUUID() };
      await door.seed(s, 'entities', [{ _id: ids[s].entities, name: 'R', type: 'Product', properties: { weight: 2 }, schemaFingerprint: fpKg }]);
      await door.seed(s, 'facts', [{ _id: ids[s].facts, fact: 'a reading', type: 'Reading', properties: { weight: 2 }, schemaFingerprint: fpKg }]);
      await door.seed(s, 'chrono', [{ _id: ids[s].chrono, title: 'an event', type: 'event', startsAt: STARTS, status: 'upcoming', properties: { weight: 2 }, schemaFingerprint: fpKg }]);
      door.setMeta(s, metaIn('g', BOUND[s]));
    }
  });
  after(async () => { await door?.close(); });

  const writers = {
    entities: (s) => entities.upsertEntity(s, 'R', 'Product', [], { weight: 5 }, undefined, ids[s].entities),
    facts: (s) => facts.saveFact(s, 'a reading', [], [], undefined, { weight: 5 }, 'Reading', undefined, undefined, undefined, ids[s].facts),
    chrono: (s) => chrono.createChrono(s, { title: 'an event', type: 'event', startsAt: STARTS, properties: { weight: 5 }, id: ids[s].chrono }),
  };
  const row = (s, part) => door.coll(s, part).findOne({ _id: ids[s][part] });

  for (const part of ['entities', 'facts', 'chrono']) {
    it(`${part}: minimum 10 g refuses a caller's 5 (5 g), and the row is unchanged`, async () => {
      await assert.rejects(writers[part]('n1min'), (err) => err?.check?.all?.some(v => v.code === 'minimum') === true,
        'the converge was accepted: its 5 was judged in kg (5000 g) and stored in g');
      assert.deepEqual((await row('n1min', part)).properties, { weight: 2 }, 'a refused write changed the row');
    });

    it(`${part}: maximum 1000 g accepts a caller's 5 (5 g), stored in the usual unit`, async () => {
      await writers[part]('n1max');
      const held = await row('n1max', part);
      assert.deepEqual(held.properties, { weight: 5 }, 'the write refused or stored a unit for a value the caller wrote in the new unit');
      assert.deepEqual(held._converted, { weight: 5 });
    });
  }
});
