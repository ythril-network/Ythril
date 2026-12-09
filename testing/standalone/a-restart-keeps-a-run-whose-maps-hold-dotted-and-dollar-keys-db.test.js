/**
 * A restart of an unfinished conversion run keeps the maps of a run whose keys hold a dot or start with a dollar sign (bundle-446 lens round,
 * finding R5).
 *
 * ## What it asks
 *
 * The restart replaces the run in one aggregation-pipeline update (`$replaceWith` of a `$literal` document merged with the stored counts), where a
 * plain replace was used before. A property or type name is a key of `companionsBefore`, `splitUnits` and `splitDeclared`; a name that holds a dot
 * or starts with `$` is accepted by `replaceOne` and might be refused or read as a path by a pipeline stage. The case restarts such a run and reads
 * every key back.
 *
 * ## Seen
 *
 * Green on the first run, on the pipeline as it stood: the stage keeps the keys. It is a guard for the next change of that write, not a
 * regression of this round.
 *
 * Run: node --test testing/standalone/a-restart-keeps-a-run-whose-maps-hold-dotted-and-dollar-keys-db.test.js (test Mongo, after `npm run build:server`)
 */
import { describe, it, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openConvertDoor } from './_schema-convert.mjs';
import { conversionSettled } from './_conversion-settled.mjs';

const skip = await mongoSkipReason();
const S = 'b446dottedkeys';
const AT = '2026-01-01T00:00:00.000Z';
const MOVED = { validationMode: 'strict', typeSchemas: { entity: { person: { propertySchemas: { age: { type: 'number' }, extra: { type: 'string' } } } } } };
const COMPANIONS = { 'entity:per.son': { 'a.b': 'quantity', $price: 'languages', 'c.$d': 'quantity' } };
const UNITS = { 'entity:per.son': { 'w.t': { unit: 'kg' }, $w: { unit: 'g' } } };
const DECLARED = { 'entity:per.son': ['a.b', '$price'], 'entity:$odd': ['x'] };

describe('a restart keeps the maps whose keys hold a dot or start with a dollar sign (real MongoDB)', { skip }, () => {
  let door, run;
  before(async () => {
    door = await openConvertDoor({ name: 'b446dottedkeys', spaces: [S], metaOf: () => ({ validationMode: 'strict', typeSchemas: { entity: { person: { propertySchemas: { age: { type: 'number' } } } } } }) });
    run = await door.runModule();
  });
  afterEach(async () => {
    await conversionSettled(S, { what: 'the restarted run to settle' });
    await door.mongo.col(door.spaceCollection(S, 'schemaConvertRun')).deleteMany({});
  });
  after(async () => { run?.stopSchemaConvertWatcher(); await door?.close(); });

  it('the restarted run holds every key of companionsBefore, splitUnits and splitDeclared as it was', async () => {
    await door.mongo.col(door.spaceCollection(S, 'schemaConvertRun')).insertOne({
      _id: 'run', toFp: door.fp(S), types: [{ kind: 'entity', type: 'person', done: false }], steps: [], splitDeclared: DECLARED, companionsBefore: COMPANIONS,
      splitUnits: UNITS, stepsRefused: [], sources: [{ kind: 'write', at: AT }], owed: false, syncedFirst: { asked: 0, answered: 0 }, startedAt: AT,
      cursor: null, counts: { stamped: 0, rewritten: 5, unconverted: 0, moved: 0, edgesRestamped: 0 }, state: 'running', failures: 0,
      sweepLeaseAt: Date.now() + 3_600_000, generation: 1,
    });
    door.setMeta(S, MOVED);
    assert.equal(await run.restartSchemaConvertRun(S), true);
    const doc = await door.runDoc(S);
    assert.equal(doc.generation, 2, 'the restart did not write: the pipeline refused the document');
    assert.deepEqual(doc.companionsBefore, COMPANIONS);
    assert.deepEqual(doc.splitUnits, UNITS);
    assert.deepEqual(doc.splitDeclared, DECLARED);
    assert.equal(doc.counts.rewritten, 5);
  });
});
