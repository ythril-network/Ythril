/**
 * The Convert act converts records by the renames the schema records, without the caller restating them (Q-1011, bundle-397; builds on Q-1009).
 *
 * ## The rule
 *
 * `schemaConvertStartAct` (the act both doors run) adds the steps the current schema's `renamedFrom` lists stand for (`recordedRenameSteps`) after
 * the caller's own, and reaches the records of every earlier name of a type the caller named. So:
 *
 * - a start with no steps converts records written under version 1 (`creature`, `fullName`) and version 2 (`being`, `name`) to version 3 (`person`,
 *   `label`), and answers `stepsFromVersion`, the count of recorded steps it took; the run document and the status keep them (`stepsFromVersion`);
 * - a step the caller states on the same source wins: `creature` records go where the caller says, the rest by the record;
 * - a schema with no `renamedFrom` answers exactly as before (no `stepsFromVersion`).
 *
 * ## Seen red
 *
 * At acd5319d7 (Q-1009 on 6e194bc83): the act answers `steps: 0` with no `stepsFromVersion`, and the old records keep their old type and names.
 *
 * Run: node --test testing/standalone/a-convert-act-converts-by-the-recorded-renames-db.test.js (test Mongo up, after `npm run build:server`)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openConvertDoor } from './_schema-convert.mjs';
import { moduleOrNull } from './_b81c-door.mjs';
import { conversionSettled } from './_conversion-settled.mjs';

const skip = await mongoSkipReason();

const RECORDED = 'rcv-recorded';
const OVERRIDE = 'rcv-override';
const PLAIN = 'rcv-plain';

/** Version 3: `creature` became `being`, then `person`; `fullName` became `name`, then `label`. */
const V3 = {
  validationMode: 'strict',
  typeSchemas: {
    entity: {
      person: { renamedFrom: ['being', 'creature'], propertySchemas: { label: { type: 'string', renamedFrom: ['name', 'fullName'] } } },
      animal: { propertySchemas: { fullName: { type: 'string' } } },
    },
  },
};
const PLAIN_META = { validationMode: 'strict', typeSchemas: { entity: { person: { propertySchemas: { label: { type: 'string' } } } } } };
const PERSON = [{ kind: 'entity', type: 'person' }];
const ADMIN = { perSpace: {}, floor: {}, spaceAdmin: { floor: true, spaces: [] } };

describe('the Convert act converts by the renames the schema records (real MongoDB)', { skip }, () => {
  let door, run, acts;
  let seq = 0;
  const caller = () => ({ rights: ADMIN, rateKey: `rcv-${++seq}` });

  before(async () => {
    door = await openConvertDoor({ name: 'q1011rcv', spaces: [RECORDED, OVERRIDE, PLAIN], metaOf: (s) => (s === PLAIN ? PLAIN_META : V3) });
    run = await door.runModule();
    acts = await moduleOrNull('spaces/schema-convert-acts.js');
    assert.ok(acts?.schemaConvertStartAct, 'server/src/spaces/schema-convert-acts.ts (schemaConvertStartAct) is not built');
  });
  after(async () => { run?.stopSchemaConvertWatcher(); await door?.close(); });

  const seedOld = (space) => door.seed(space, 'entities', [
    { _id: 'v1', name: 'V1', type: 'creature', properties: { fullName: 'Ann' } },
    { _id: 'v2', name: 'V2', type: 'being', properties: { name: 'Bo' } },
  ]);
  const completed = async (space) => {
    await conversionSettled(space, { what: `the run of ${space} to complete`, timeout: 30_000 });
    const d = await door.runDoc(space);
    assert.equal(d?.state, 'complete', `the run of ${space} was not complete once its conversion work settled: ${JSON.stringify(d)}`);
    return d;
  };
  const row = (space, id) => door.coll(space, 'entities').findOne({ _id: id });

  it('a start with no steps converts records of version 1 and version 2 to version 3, and says which steps came from the schema', async () => {
    await seedOld(RECORDED);
    const started = await acts.schemaConvertStartAct(RECORDED, { types: PERSON }, caller());
    assert.equal(started.status, 202, JSON.stringify(started.body));
    assert.equal(started.body.stepsFromVersion, 4, `the answer does not count the recorded steps: ${JSON.stringify(started.body)}`);
    await completed(RECORDED);
    for (const [id, value] of [['v1', 'Ann'], ['v2', 'Bo']]) {
      const r = await row(RECORDED, id);
      assert.equal(r.type, 'person', `${id} kept its old type`);
      assert.deepEqual(r.properties, { label: value }, `${id} kept its old property name`);
    }
    const status = await acts.schemaConvertStatusAct(RECORDED, caller());
    assert.deepEqual(status.body.stepsFromVersion?.map(s => `${s.op}:${s.from}>${s.to}`),
      ['renameType:being>person', 'renameType:creature>person', 'renameProperty:name>label', 'renameProperty:fullName>label']);
  });

  it('a step the caller states on the same source wins over the recorded one', async () => {
    await seedOld(OVERRIDE);
    const steps = [{ op: 'renameType', kind: 'entity', from: 'creature', to: 'animal' }];
    const started = await acts.schemaConvertStartAct(OVERRIDE, { types: [...PERSON, { kind: 'entity', type: 'creature' }], steps }, caller());
    assert.equal(started.status, 202, JSON.stringify(started.body));
    await completed(OVERRIDE);
    const v1 = await row(OVERRIDE, 'v1');
    assert.equal(v1.type, 'animal', 'the caller\'s step lost to the recorded one');
    assert.deepEqual(v1.properties, { fullName: 'Ann' });
    assert.equal((await row(OVERRIDE, 'v2')).type, 'person', 'the recorded step the caller did not override was not taken');
  });

  it('a schema that records no rename answers as before', async () => {
    const started = await acts.schemaConvertStartAct(PLAIN, { types: PERSON }, caller());
    assert.equal(started.status, 202, JSON.stringify(started.body));
    assert.deepEqual(started.body, { state: 'started', toFp: door.fp(PLAIN), types: PERSON, steps: 0 });
    await completed(PLAIN);
  });
});
