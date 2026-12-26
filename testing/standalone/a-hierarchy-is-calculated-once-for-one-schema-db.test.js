/**
 * What a schema's types inherit is calculated once for one schema, whoever asks and however often it is read (Q-1256).
 *
 * ## What it prevents
 *
 * One accepted save calculated the same hierarchy about eight times: each check for itself, then the fold, then a second time from the folded types. And the
 * space's meta is a new object after every change of the configuration, so a changed description, or a file read again, calculated it anew at the next
 * read. One calculation serves them all.
 *
 * ## What holds
 *
 * - The first use of a schema calculates each kind once; every later reader, whatever it asks, takes that one.
 * - A change that leaves the types as they are calculates nothing, and neither does a configuration that is read again.
 * - An accepted save calculates once, at each door; with a network's layer beside the own definitions, twice at most. A refused save: twice at most.
 * - Another schema never answers for this one: a changed library definition, the RDF switch, and the same types in another order each get their own.
 *
 * `hierarchyBuildCount(kind)` (the schema package) counts the calculations.
 *
 * Run: node --test testing/standalone/a-hierarchy-is-calculated-once-for-one-schema-db.test.js   (server and schema builds, the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { tempInstanceDir } from './_vote-round-instance.mjs';
import { bootSchemaInstance, INLINE_DOORS } from './_schema-doors.mjs';
import { P1 } from './_vote-round-sites.mjs';
import { turned } from './_made-up-hierarchies.mjs';

const dir = tempInstanceDir('ythril-one-calculation-');
const skip = await mongoSkipReason();
/** A network this instance subscribes to: its publisher's schema lies beside the own definitions, and an own save stays local. */
const NET = 'bbbbbbbb-0000-4000-8000-00000000f1f1';

const rdfOf = (id) => ({ enabled: true, base: `https://ythril.example.org/ld/${id}/`, vocab: `https://ythril.example.org/ld/${id}/vocab/`, baseEpoch: 0 });
/** A schema of `id`'s own: no two cases share a type, so none is answered with what another calculated. */
const zooOf = (id) => ({
  entity: { [`${id}Animal`]: { propertySchemas: { legs: { type: 'number' } } }, [`${id}Pet`]: {}, [`${id}Cat`]: { subTypeOf: [`${id}Animal`, `${id}Pet`] } },
  edge: { [`${id}holds`]: { endpoints: { to: [`${id}Animal`] } }, [`${id}owns`]: { subLabelOf: [`${id}holds`], endpoints: { to: [`${id}Cat`] } } },
});
const spaceOf = (id, typeSchemas = zooOf(id)) => ({ id, label: id, folders: [], meta: { rdf: rdfOf(id), typeSchemas: structuredClone(typeSchemas) } });

describe('one calculation for one schema', { skip, timeout: 300_000 }, () => {
  let inst, schema, validation, readings, home, answer, pull, effective;
  before(async () => {
    await openTestMongo('one_calculation');
    inst = await bootSchemaInstance(dir, {
      spaces: [{ id: 'general', label: 'General', builtIn: true, folders: [] }],
      library: [{ name: 'lib-animal', knowledgeType: 'entity', typeName: 'libAnimal', schema: { propertySchemas: { legs: { type: 'number' } } } }],
      networks: [{ id: NET, label: 'net', type: 'pubsub', origin: 'joined', syncSchedule: '', spaces: ['layered', 'arriving'], votingDeadlineHours: 24, createdAt: '2026-01-01T00:00:00.000Z',
        members: [{ instanceId: P1, label: 'member', url: 'https://member.example', tokenHash: 'h', direction: 'pull' }], pendingRounds: [], roundOutcomes: [] }],
    });
    schema = await import('../../schema/dist/internal.js');
    validation = await import('../../server/dist/spaces/schema-validation.js');
    readings = await import('../../server/dist/spaces/schema-closure-memo.js');
    home = await import('../../server/dist/rdf/property-home.js');
    pull = await import('../../server/dist/sync/space-meta-pull.js');
    effective = await import('../../server/dist/spaces/effective-meta.js');
    ({ spaceMetaAnswer: answer } = await import('../../server/dist/spaces/space-meta-answer.js'));
    assert.equal(typeof schema.hierarchyBuildCount, 'function', 'the package does not count its calculations');
  });
  after(async () => { inst?.close(); await closeTestMongo(); });

  const held = (id) => inst.loader.getConfig().spaces.find(s => s.id === id);
  const add = (space) => { inst.loader.mutateConfig(cfg => { cfg.spaces.push(space); }); };
  /** How often each kind was calculated while `run` ran, and what it returned. */
  async function counted(run) {
    const count = () => ['entity', 'edge'].map(kind => schema.hierarchyBuildCount(kind)), was = count();
    const value = await run(), now = count();
    return { value, entity: now[0] - was[0], edge: now[1] - was[1] };
  }
  /** Every reader of a space's hierarchy, each asked twice. */
  async function readAll(id) {
    for (let again = 0; again < 2; again++) {
      const meta = validation.getSpaceMeta(id), cat = `${id}Cat`;
      assert.deepEqual([...validation.typeClosureOf(meta).ancestorsOf('entity', cat)].sort(), [`${id}Animal`, `${id}Pet`]);
      assert.equal(schema.inheritedFromOf(meta.typeSchemas.entity[cat])?.legs, `${id}Animal`);
      assert.deepEqual(readings.labelReadingsOfEdgeTypes(meta.typeSchemas.edge, meta).superOf(`${id}owns`), [`${id}holds`]);
      assert.deepEqual(home.namersOfProperty(meta, 'entity', cat, 'legs'), [`${id}Animal`]);
      const body = await answer({ spaceId: id, space: held(id), memberIds: [id], resolveRefs: true });
      assert.deepEqual([...body.typeHierarchy.entity[cat].parents].sort(), [`${id}Animal`, `${id}Pet`]);
    }
  }

  it('the first use of a stored schema calculates each kind once, for every reader', async () => {
    add(spaceOf('first'));
    const { entity, edge } = await counted(() => readAll('first'));
    assert.deepEqual([entity, edge], [1, 1]);
  });

  it('a configuration read again, and a change beside the types, calculate nothing', async () => {
    add(spaceOf('same'));
    await readAll('same');
    const again = await counted(() => { inst.loader.mutateConfig(() => { held('same').meta = structuredClone(held('same').meta); }); return readAll('same'); });
    assert.deepEqual([again.entity, again.edge], [0, 0], 'the same schema in a new object');
    const words = await counted(async () => {
      const saved = await inst.doors['space-patch']('same', { purpose: 'other words' });
      assert.equal(saved.refused, false, saved.text.slice(0, 300));
      await readAll('same');
    });
    assert.deepEqual([words.entity, words.edge], [0, 0], 'only the purpose changed');
  });

  for (const door of INLINE_DOORS) {
    it(`an accepted save calculates once, the use after it included: ${door}`, async () => {
      const id = `save${INLINE_DOORS.indexOf(door)}`;
      add(spaceOf(id));
      await readAll(id);
      const dog = { [`${id}Dog`]: { subTypeOf: [`${id}Animal`] } };
      const { entity, edge } = await counted(async () => {
        const saved = await inst.doors[door](id, { typeSchemas: door === 'put-schema' ? { ...zooOf(id), entity: { ...zooOf(id).entity, ...dog } } : { entity: dog } });
        assert.equal(saved.refused, false, saved.text.slice(0, 300));
        await readAll(id);
      });
      assert.equal(entity, 1);
      assert.ok(edge <= 1, `the labels were calculated ${edge} times`);
    });
  }

  it('a refused save calculates twice at most, and what the space runs is not calculated again', async () => {
    add(spaceOf('refused'));
    await readAll('refused');
    const { entity } = await counted(async () => {
      const saved = await inst.doors['space-patch']('refused', { typeSchemas: { entity: { refusedAnimal: { subTypeOf: ['refusedCat'] } } } });
      // The ring of the two types, and with it the label whose end lies on that ring: a refusal that holds both has the label's code.
      assert.equal(saved.body?.code, 'label_declaration_refused', saved.text.slice(0, 300));
      assert.deepEqual(saved.body.causes.relations.map(c => c.reason), ['cycle', 'cycle']);
    });
    assert.ok(entity <= 2, `calculated ${entity} times`);
    assert.equal((await counted(() => readAll('refused'))).entity, 0);
  });

  it('a schema that arrives, and an own save beside a network\'s layer, calculate twice at most', async () => {
    add(spaceOf('arriving', {}));
    const arrival = await counted(async () => {
      assert.deepEqual(pull.takeNetworkLayer(NET, 'arriving', { rdf: rdfOf('arriving'), typeSchemas: zooOf('arriving') }, 'member'), { changed: true, refused: false });
      await readAll('arriving');
    });
    assert.ok(arrival.entity >= 1 && arrival.entity <= 2 && arrival.edge <= 2, `calculated ${arrival.entity} and ${arrival.edge} times`);
    add(spaceOf('layered', { entity: { layeredOwn: {} } }));
    effective.storeNetworkLayer(NET, 'layered', schema.derivedFromStored({ rdf: rdfOf('layered'), typeSchemas: zooOf('layered') }));
    await readAll('layered');
    const saved = await counted(async () => {
      const own = await inst.doors['put-single-type']('layered', { typeSchemas: { entity: { layeredOwn: { propertySchemas: { size: { type: 'number' } } } } } });
      assert.equal(own.refused, false, own.text.slice(0, 300));
      await readAll('layered');
    });
    assert.ok(saved.entity >= 1 && saved.entity <= 2, `calculated ${saved.entity} times`);
  });

  it('a changed library definition is calculated once more and answered', async () => {
    add(spaceOf('lib', { entity: { libAnimal: { $ref: 'library:lib-animal' }, libPet: {}, libCat: { subTypeOf: ['libAnimal', 'libPet'] } }, edge: zooOf('lib').edge }));
    await readAll('lib');
    const { entity } = await counted(async () => {
      const put = await inst.library.put('lib-animal', { knowledgeType: 'entity', typeName: 'libAnimal', schema: { propertySchemas: { legs: { type: 'number', maximum: 4 } } } });
      assert.equal(put.refused, false, put.text.slice(0, 300));
      await readAll('lib');
    });
    assert.ok(entity >= 1 && entity <= 2, `calculated ${entity} times`);
    assert.equal(validation.getSpaceMeta('lib').typeSchemas.entity.libCat.propertySchemas.legs.maximum, 4);
  });

  it('the RDF switch is part of the question: off reads no relation, on reads them again, and the labels read the same', async () => {
    add(spaceOf('switch'));
    await readAll('switch');
    const turn = (enabled) => inst.loader.mutateConfig(() => { const s = held('switch'); s.meta = { ...structuredClone(s.meta), rdf: { ...rdfOf('switch'), enabled } }; });
    turn(false);
    const off = validation.getSpaceMeta('switch');
    assert.deepEqual([...validation.typeClosureOf(off).ancestorsOf('entity', 'switchCat')], []);
    assert.equal(off.typeSchemas.entity.switchCat.propertySchemas?.legs, undefined);
    assert.deepEqual(readings.labelReadingsOfEdgeTypes(off.typeSchemas.edge, off).superOf('switchowns'), ['switchholds']);
    turn(true);
    await readAll('switch');
  });

  it('the same types in another order get their own answer, in their own order', async () => {
    const types = zooOf('order').entity;
    add(spaceOf('order1', { entity: types }));
    add(spaceOf('order2', { entity: turned(types) }));
    const orders = ['order1', 'order2'].map(id => Object.keys(validation.getSpaceMeta(id).typeSchemas.entity));
    assert.deepEqual(orders, [Object.keys(types), Object.keys(types).reverse()]);
  });
});
