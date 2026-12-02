/**
 * A record written to after its usual unit changed, before any run reached it, keeps what its unit-less values say (Q-1002, design D1 and
 * tests 4 and 5; design-rev Q3, Q4 and test 4).
 *
 * ## What it prevents
 *
 * A conforming update stamps the record with the new fingerprint, and the run reads only records that do not carry it: an edit of the
 * description between the unit change and the run took `300` (written under kg) out of the run, and it silently meant 300 g. So every writer
 * that rewrites a record whose stamp is not the current fingerprint asks `owedUnitSet` (`brain/unit-stamp-on-touch.ts`) for the unit each
 * unit-less quantity was stored in, read from the snapshot its stamp names (`spaces/unitless-unit.ts`), and writes it in the same update,
 * unless the patch itself sets the value or its unit. The converted-value sweep, which runs in the same window, reads the era too.
 *
 * ## What is held (no change follower is loaded here, so no run starts: the window stays open)
 *
 * - An edit of the description writes `weight@unit: kg` and the converted value 300000 g.
 * - An edit that sets `weight: 500` after the change writes no unit: 500 is in the new usual unit, 500 g.
 * - A fact is held to the same rule.
 * - The sweep restamps an untouched record by its era: 300000 g, not 300.
 * - `eraResolverFor`: the current fingerprint gives none; an own older fingerprint gives kg; no stamp and no run gives none.
 *
 * Seen red on b8f864e95: `brain/unit-stamp-on-touch.ts` and `spaces/unitless-unit.ts` do not exist; the edit leaves 300 unit-less.
 *
 * Run: node --test testing/standalone/a-record-touched-after-a-unit-change-keeps-what-it-says-db.test.js (test Mongo, after `npm run build:server`)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openConvertDoor } from './_schema-convert.mjs';
import { moduleOrNull } from './_b81c-door.mjs';
import { waitForValue } from '../_shared/wait-for.mjs';

const skip = await mongoSkipReason();
const S = 'touched';
const qty = (unit) => ({ type: 'number', carries: { kind: 'quantity', unit } });
const metaIn = (unit) => ({
  typeSchemas: {
    entity: { Product: { propertySchemas: { weight: qty(unit), sku: { type: 'string' } } } },
    fact: { Reading: { propertySchemas: { weight: qty(unit) } } },
  },
});

describe('a record touched after a unit change keeps what it says (real MongoDB)', { skip }, () => {
  let door, entities, facts, sweep, era, fpKg;
  before(async () => {
    door = await openConvertDoor({ name: 'b392touch', spaces: [S], metaOf: () => metaIn('kg') });
    fpKg = door.fp(S);
    // The kg variation's snapshot is kept detached by the meta write: wait for its row, which the era is read from.
    await waitForValue(() => door.mongo.col(door.spaceCollection(S, 'schemaSnapshots')).findOne({ _id: fpKg }), 10_000, 50, undefined,
      { what: 'the kg snapshot row' });
    await door.seed(S, 'entities', [
      { _id: 'desc', name: 'Desc', type: 'Product', properties: { weight: 300 }, schemaFingerprint: fpKg },
      { _id: 'value', name: 'Value', type: 'Product', properties: { weight: 300 }, schemaFingerprint: fpKg },
      { _id: 'swept', name: 'Swept', type: 'Product', properties: { weight: 300 }, schemaFingerprint: fpKg },
      { _id: 'bare', name: 'Bare', type: 'Product', properties: { weight: 300 } },
    ]);
    await door.seed(S, 'facts', [{ _id: 'f1', fact: 'a reading', type: 'Reading', properties: { weight: 2 }, schemaFingerprint: fpKg }]);
    door.setMeta(S, metaIn('g'));
    entities = await import('../../server/dist/brain/entities.js');
    facts = await import('../../server/dist/brain/fact.js');
    sweep = await import('../../server/dist/brain/converted-sweep.js');
    era = await moduleOrNull('spaces/unitless-unit.js');
  });
  after(async () => { await door?.close(); });

  const row = (part, id) => door.coll(S, part).findOne({ _id: id });

  it('an edit of the description writes the unit the value was stored in, and its converted value', async () => {
    assert.equal(await door.runDoc(S), null, 'a conversion run started: the window this file holds open is closed (the follower was loaded)');
    await entities.updateEntityById(S, 'desc', { description: 'edited after the unit changed' });
    const held = await row('entities', 'desc');
    assert.deepEqual(held.properties, { weight: 300, 'weight@unit': 'kg' }, 'the edit left 300 unit-less: it now reads as 300 g');
    assert.deepEqual(held._converted, { weight: 300000 });
  });

  it('an edit that sets the value writes no unit: it is in the new usual unit', async () => {
    await entities.updateEntityById(S, 'value', { properties: { weight: 500 } });
    const held = await row('entities', 'value');
    assert.deepEqual(held.properties, { weight: 500 });
    assert.deepEqual(held._converted, { weight: 500 });
  });

  it('a fact is held to the same rule', async () => {
    await facts.updateFact(S, 'f1', { description: 'edited' });
    const held = await row('facts', 'f1');
    assert.deepEqual(held.properties, { weight: 2, 'weight@unit': 'kg' });
    assert.deepEqual(held._converted, { weight: 2000 });
  });

  it('the sweep restamps an untouched record by its era: 300 kg, never 300 g', async () => {
    await sweep.restampConvertedIfStale(S);
    const held = await row('entities', 'swept');
    assert.deepEqual(held.properties, { weight: 300 }, 'the sweep writes no property');
    assert.deepEqual(held._converted, { weight: 300000 }, 'the sweep read a kg-era value in g');
  });

  it('eraResolverFor: the current fingerprint gives none, an own older one kg, no stamp and no run none', async () => {
    assert.ok(era && typeof era.eraResolverFor === 'function', 'server/src/spaces/unitless-unit.ts (eraResolverFor) is not built');
    const stamp = await import('../../server/dist/spaces/schema-stamp.js');
    const pair = stamp.readMetaForWrite(S);
    const rows = [
      { _id: 'now', type: 'Product', properties: { weight: 1 }, schemaFingerprint: pair.stamp.fp },
      { _id: 'old', type: 'Product', properties: { weight: 1 }, schemaFingerprint: fpKg },
      { _id: 'has-unit', type: 'Product', properties: { weight: 1, 'weight@unit': 't' }, schemaFingerprint: fpKg },
      { _id: 'bare', type: 'Product', properties: { weight: 1 } },
    ];
    const eraOf = await era.eraResolverFor(S, pair, 'entity', rows);
    assert.deepEqual(rows.map(r => eraOf(r)), [{}, { weight: 'kg' }, {}, {}]);
  });
});
