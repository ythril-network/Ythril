/**
 * The arrival recorder judges a stored arrival's bounds as the record MEANS, as every writer does (Q-1002, bundle-392 review of E1, F4;
 * design-rev Q5, amendment A4).
 *
 * ## What it prevents
 *
 * `watchArrivals` (`sync/arrival-recording.ts`) judged the raw document: a peer behind sends `{weight: 2}` with its old fingerprint, written when
 * the usual unit was kg, and this member's declaration is in g. Read raw, 2 is 2 g: under `minimum: 10` the recorder said the document broke the
 * minimum (a record that means 2000 g), and under `maximum: 1000` it missed the break (2000 g is over it). Both the arriving document and the copy
 * it replaces are read through the era resolver the writers and the arrival writer use (`eraResolverUnder`, the one reader), `meantRecord` over
 * each, so what is recorded is what a local write of the same record would have been told.
 *
 * ## What is held (strict space; the kg variation's snapshot is held, so the stamp names its era)
 *
 * - `minimum: 10` g, an arriving kg-era 2 (2000 g): nothing to record.
 * - `maximum: 1000` g, an arriving kg-era 2 (2000 g): the maximum is recorded, once.
 * - The same arrival with the current fingerprint (written in g): 2 g breaks the minimum and is recorded as it always was.
 *
 * Seen red on 5b01b4517, first red line: the minimum is recorded for a record that means 2000 g.
 *
 * Run: node --test testing/standalone/an-arrival-is-judged-as-the-record-it-means-db.test.js (test Mongo, after `npm run build:server`)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openConvertDoor } from './_schema-convert.mjs';
import { waitForValue } from '../_shared/wait-for.mjs';

const skip = await mongoSkipReason();
const SPACES = ['arrmin', 'arrmax'];
const BOUND = { arrmin: { minimum: 10 }, arrmax: { maximum: 1000 } };
const typesIn = (unit, extra = {}) => ({ validationMode: 'strict', typeSchemas: { entity: { Product: { propertySchemas: { weight: { type: 'number', carries: { kind: 'quantity', unit }, ...extra } } } } } });

describe('the arrival recorder judges a record as it means (real MongoDB)', { skip }, () => {
  let door, recording;
  const fpKg = {};
  before(async () => {
    door = await openConvertDoor({ name: 'b392arrive', spaces: SPACES, metaOf: () => typesIn('kg') });
    for (const s of SPACES) {
      fpKg[s] = door.fp(s);
      await waitForValue(() => door.mongo.col(door.spaceCollection(s, 'schemaSnapshots')).findOne({ _id: fpKg[s] }), 10_000, 50, undefined, { what: `the kg snapshot of ${s}` });
      door.setMeta(s, typesIn('g', BOUND[s]));
    }
    recording = await import('../../server/dist/sync/arrival-recording.js');
  });
  after(async () => { await door?.close(); });

  const arriving = (space, id, schemaFingerprint) => ({ _id: id, spaceId: space, name: id, type: 'Product', tags: [], properties: { weight: 2 }, seq: 2, ...(schemaFingerprint ? { schemaFingerprint } : {}) });
  const recorded = async (space, doc) => {
    const watch = await recording.watchArrivals(space, 'entities', [doc], 'import');
    return watch === null ? [] : (recording.recordedOf(watch, [doc], 'import').get(doc) ?? []).map(v => v.code);
  };

  it('minimum 10 g: a kg-era 2 is 2000 g and breaks nothing', async () => {
    assert.deepEqual(await recorded('arrmin', arriving('arrmin', 'p-kg', fpKg['arrmin'])), [],
      'the minimum was recorded for a record that means 2000 g: the document was judged as 2 g');
  });

  it('maximum 1000 g: a kg-era 2 is 2000 g and breaks the maximum', async () => {
    assert.deepEqual(await recorded('arrmax', arriving('arrmax', 'p-kg', fpKg['arrmax'])), ['maximum'],
      'the maximum a record of 2000 g breaks was not recorded: the document was judged as 2 g');
  });

  it('the same 2 written under the current fingerprint is 2 g and breaks the minimum', async () => {
    assert.deepEqual(await recorded('arrmin', arriving('arrmin', 'p-g', door.fp('arrmin'))), ['minimum']);
  });
});
