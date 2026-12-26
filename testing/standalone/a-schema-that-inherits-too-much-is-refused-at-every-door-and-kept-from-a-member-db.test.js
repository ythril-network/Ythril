/**
 * A schema whose types inherit more than the limit in all is refused by every door that takes a schema, and kept when a member sends it (Q-1256).
 *
 * ## What it prevents
 *
 * A limit that one door does not ask is no limit: the server is held through that door. And a limit that a member's schema is refused by, or loses its
 * relations to, splits the network: the records of that member arrive and are judged by a schema nobody else holds, and a later release with a higher
 * limit has nothing left to read.
 *
 * ## What holds
 *
 * - Every door answers 422 with the same code, the same rows and the same sentence, and stores nothing.
 * - What a space runs is judged, not only what the save writes: the save of a library entry is refused for a space that links it, and own definitions for what
 *   they are together with a network's layer.
 * - A member's layer is stored as it was sent, its relations are not read, the meta answer names the kind and how many relations that are, and the log says
 *   it once for the change, whatever is written after it.
 * - The next version of it, under the limit, is read whole: the relations, and a sub-label whose ends only the types can place.
 *
 * What the limit counts and what a space past it can still do is `a-hierarchy-past-the-limit-is-refused-and-read-as-none.test.js`; the door that reads an RDF
 * file is in `a-schema-rdf-dry-run-answers-what-the-write-answers-db.test.js`.
 *
 * Run: node --test testing/standalone/a-schema-that-inherits-too-much-is-refused-at-every-door-and-kept-from-a-member-db.test.js   (server and schema
 * builds, the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { tempInstanceDir, callRoute } from './_vote-round-instance.mjs';
import { bootSchemaInstance, INLINE_DOORS, CREATE_DOOR, VALIDATE_DOORS } from './_schema-doors.mjs';
import { logLinesDuring } from './_log-lines.mjs';
import { P1 } from './_vote-round-sites.mjs';
import { chain } from './_made-up-hierarchies.mjs';

const dir = tempInstanceDir('ythril-inherits-too-much-');
const skip = await mongoSkipReason();
const AUTH = { rights: { instanceAdmin: true, perSpace: {} } };
/** The space whose types stand at the limit, the one a member sends a schema for, and the network it comes by. */
const FULL = 'full', FROM_MEMBER = 'sent', NET = 'bbbbbbbb-0000-4000-8000-00000000f1f1';
/** Spaces whose line stands at the limit under a library entry: one the library holds, and one it does not hold yet. And the space with types of its own beside a layer's. */
const LINKED = 'linked', WAITING = 'waiting', LAYERED = 'layered';
/** Two types that declare one property, which has one address as long as the one lies below the other. */
const TWO = { Up: { propertySchemas: { p: { type: 'string' } } }, Down: { subTypeOf: ['Up'], propertySchemas: { p: { type: 'string' } } } };
/** `n` types named after `mark`, each the parent of the next. */
const line = (mark, n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${mark}${i}`, i === 0 ? {} : { subTypeOf: [`${mark}${i - 1}`] }]));
const rdfOf = (id) => ({ enabled: true, base: `https://ythril.example.org/ld/${id}/`, vocab: `https://ythril.example.org/ld/${id}/vocab/`, baseEpoch: 0 });
const DOORS = [...INLINE_DOORS, CREATE_DOOR, 'mcp-save-space', ...VALIDATE_DOORS];

describe('a schema that inherits more than the limit', { skip, timeout: 300_000 }, () => {
  let inst, schema, most, validation, pull, readings, answer, library;
  /** The types of the layer's line, and how many types an own line beside it may have at most. */
  const layerTypes = 1_600, ownTypes = () => Math.floor(Math.sqrt(schema.HIERARCHY_SIZE_MAX - (layerTypes - 1) ** 2)) + 1;
  before(async () => {
    schema = await import('../../schema/dist/internal.js');
    // Asked before anything is booted: the cases have a meaning only where the limit exists.
    assert.ok(Number.isInteger(schema.HIERARCHY_SIZE_MAX), 'the package names no limit for the size of a hierarchy');
    // n types in one line count (n - 1) squared.
    most = Math.floor(Math.sqrt(schema.HIERARCHY_SIZE_MAX)) + 1;
    await openTestMongo('inherits_too_much');
    inst = await bootSchemaInstance(dir, {
      spaces: [
        { id: 'general', label: 'General', builtIn: true, folders: [] },
        { id: FULL, label: 'Full', folders: [], meta: { rdf: rdfOf(FULL), typeSchemas: { entity: { ...chain(most), ...TWO } } } },
        { id: FROM_MEMBER, label: 'Sent', folders: [], meta: { rdf: rdfOf(FROM_MEMBER) } },
        { id: LINKED, label: 'Linked', folders: [], meta: { rdf: rdfOf(LINKED), typeSchemas: { entity: { ...chain(most), t0: { $ref: 'library:head' } } } } },
        { id: WAITING, label: 'Waiting', folders: [], meta: { rdf: rdfOf(WAITING), typeSchemas: { entity: { ...chain(most), t0: { $ref: 'library:absent' } } } } },
        { id: LAYERED, label: 'Layered', folders: [], meta: { rdf: rdfOf(LAYERED), typeSchemas: { entity: line('own', ownTypes()) } } },
      ],
      library: [{ name: 'one-more', knowledgeType: 'entity', typeName: `t${most}`, schemaGroup: 'more', schema: { subTypeOf: [`t${most - 1}`] } },
        { name: 'head', knowledgeType: 'entity', typeName: 't0', schema: {} }],
      networks: [{ id: NET, label: 'net', type: 'pubsub', origin: 'joined', syncSchedule: '', spaces: [FROM_MEMBER, LAYERED], votingDeadlineHours: 24, createdAt: '2026-01-01T00:00:00.000Z',
        members: [{ instanceId: P1, label: 'member', url: 'https://member.example', tokenHash: 'h', direction: 'pull' }], pendingRounds: [], roundOutcomes: [] }],
    });
    validation = await import('../../server/dist/spaces/schema-validation.js');
    pull = await import('../../server/dist/sync/space-meta-pull.js');
    readings = await import('../../server/dist/spaces/schema-closure-memo.js');
    ({ spaceMetaAnswer: answer } = await import('../../server/dist/spaces/space-meta-answer.js'));
    ({ schemaLibraryRouter: library } = await import('../../server/dist/api/schema-library.js'));
  });
  after(async () => { inst?.close(); await closeTestMongo(); });

  describe('at the doors', () => {
    let first;
    /** The refusal of one door: its form, the same words as every other door's, and an instance that holds what it held. */
    function refused(door, { status, body }, held) {
      assert.equal(status, 422, `${door} answered ${status}: ${JSON.stringify(body)?.slice(0, 300)}`);
      assert.equal(body?.code, 'type_relation_refused', door);
      assert.deepEqual([body.causes?.total, body.causes?.relations?.length], [most + 1, 1_000], door);
      assert.ok(body.causes.relations.every(c => c.reason === 'hierarchy-too-large' && c.other === undefined), door);
      assert.match(body.error, /entity types/);
      assert.equal(body.error, (first ??= body.error), `${door} says it in other words`);
      assert.deepEqual(inst.loader.getConfig().spaces, held, `${door} stored something`);
    }

    // The one type more comes first: the door that writes a single type writes that one, the others the whole map.
    const oneMore = () => ({ entity: { [`t${most}`]: { subTypeOf: [`t${most - 1}`] }, ...chain(most), ...TWO } });
    for (const door of DOORS) {
      it(`${door}: 422 with the code, the first 1,000 rows and their number; nothing is stored`, async () => {
        const held = structuredClone(inst.loader.getConfig().spaces), isNew = door === CREATE_DOOR || door === 'mcp-save-space';
        refused(door, await inst.doors[door](FULL, { typeSchemas: oneMore(), ...(isNew ? { rdf: rdfOf(`${FULL}-new`) } : {}) }), held);
      });
    }

    it('the apply of a library group: the same', async () => {
      const held = structuredClone(inst.loader.getConfig().spaces);
      const { code, body } = await callRoute(library, 'post', '/groups/:group/apply', { params: { group: 'more' }, body: { spaceId: FULL }, authToken: AUTH });
      refused('the group apply', { status: code, body }, held);
    });

    /** All that a save could have written: the spaces with their own definitions, the networks with their layers and rounds, the library. */
    const everything = () => { const { spaces, networks } = inst.loader.getConfig(); return structuredClone({ spaces, networks, library: inst.loader.getSchemaLibrary() }); };
    /** `body` refuses with `total` rows, all of them for the limit. */
    const assertPastTheLimit = ({ status, body }, total, door) => {
      assert.equal(status, 422, `${door} answered ${status}: ${JSON.stringify(body)?.slice(0, 300)}`);
      assert.deepEqual([body.code, body.causes?.total, [...new Set(body.causes?.relations?.map(c => c.reason))]], ['type_relation_refused', total, ['hierarchy-too-large']], door);
    };

    it('the save of a library entry that a space links: refused, naming the space, and nothing is stored', async () => {
      for (const space of [LINKED, WAITING]) assert.deepEqual(validation.kindsNotRead(validation.getSpaceMeta(space)), [], `fixture: ${space} is past the limit already`);
      const more = { propertySchemas: { p: { type: 'string' } } }, entry = { knowledgeType: 'entity', typeName: 't0', schema: more };
      const saves = [['PUT', LINKED, () => inst.library.put('head', entry)], ['PATCH', LINKED, () => inst.library.patch('head', { schema: more })],
        ['POST', WAITING, () => inst.library.post({ name: 'absent', ...entry })]];
      for (const [door, space, save] of saves) {
        const held = everything(), answered = await save();
        assertPastTheLimit(answered, most - 1, door);
        assert.equal(answered.body.space, space, door);
        assert.ok(answered.body.error.includes(space), `${door}: ${answered.body.error.slice(0, 200)}`);
        assert.deepEqual(everything(), held, `${door} stored something`);
      }
      assert.equal((await inst.library.patch('head', { description: 'words' })).status, 200, 'an entry that adds nothing to the line is refused');
    });

    it('own definitions that pass it together with the layer of a network: refused at every door, nothing is stored or proposed', async () => {
      const own = ownTypes(), layer = { rdf: rdfOf(LAYERED), typeSchemas: { entity: line('theirs', layerTypes) } };
      assert.deepEqual(pull.takeNetworkLayer(NET, LAYERED, layer, 'member'), { changed: true, refused: false });
      assert.deepEqual(validation.kindsNotRead(validation.getSpaceMeta(LAYERED)), [], 'fixture: the two together are past the limit already');
      for (const door of INLINE_DOORS) {
        const held = everything();
        const answered = await inst.doors[door](LAYERED, { typeSchemas: { entity: { [`own${own}`]: { subTypeOf: [`own${own - 1}`] }, ...line('own', own) } } });
        assertPastTheLimit(answered, layerTypes - 1 + own, door);
        assert.deepEqual(everything(), held, `${door} stored something`);
      }
    });
  });

  it('a schema from a member is kept, not read, named in the answer and said once; its next version is read', async () => {
    const sent = (n) => ({
      rdf: rdfOf(FROM_MEMBER),
      typeSchemas: {
        entity: chain(n), fact: { Seen: { propertySchemas: { by: { type: 'string' } } }, Heard: { subTypeOf: ['Seen'] } },
        edge: { all: { endpoints: { to: ['t0'] } }, some: { subLabelOf: ['all'], endpoints: { to: ['t5'] } } },
      },
    });
    const layer = () => inst.loader.getConfig().networks[0].schemaLayers?.[FROM_MEMBER];
    const read = () => { const meta = validation.getSpaceMeta(FROM_MEMBER); return { meta, closure: validation.typeClosureOf(meta), labels: readings.labelReadingsOfEdgeTypes(meta.typeSchemas.edge, meta) }; };
    const answered = async () => (await answer({ spaceId: FROM_MEMBER, space: inst.loader.getConfig().spaces.find(s => s.id === FROM_MEMBER), memberIds: [FROM_MEMBER], resolveRefs: true })).typeHierarchy;

    const { lines } = await logLinesDuring(async () => {
      assert.deepEqual(pull.takeNetworkLayer(NET, FROM_MEMBER, sent(most + 1), 'member'), { changed: true, refused: false });
      for (const name of ['one', 'two']) assert.deepEqual(validation.validateEntity(read().meta, { name, type: 't9', properties: {} }), []);
    });
    assert.deepEqual(layer().typeSchemas, sent(most + 1).typeSchemas, 'the layer lost something');
    assert.deepEqual([read().closure.ancestorsOf('entity', 't9'), read().closure.ancestorsOf('fact', 'Heard'), read().labels.superOf('some')], [[], ['Seen'], ['all']]);
    const said = lines.filter(l => l.includes(schema.HIERARCHY_SIZE_MAX.toLocaleString('en-US')));
    assert.equal(said.length, 1, `said ${said.length} times:\n${lines.join('\n').slice(0, 2_000)}`);
    assert.ok(said[0].includes(FROM_MEMBER) && said[0].includes('entity types'), said[0]);
    const big = await answered();
    assert.deepEqual([big.tooLarge, big.ignored.length, big.ignoredTotal, big.fact.Heard.parents], [['entity'], 1_000, most, ['Seen']]);

    assert.deepEqual(pull.takeNetworkLayer(NET, FROM_MEMBER, sent(20), 'member'), { changed: true, refused: false });
    assert.equal(read().closure.ancestorsOf('entity', 't9').length, 9);
    assert.deepEqual([...read().labels.readingOf('all')].sort(), ['all', 'some']);
    const small = await answered();
    assert.deepEqual([small.tooLarge, small.ignored, small.ignoredTotal, small.entity.t9.parents], [undefined, undefined, undefined, ['t8']]);

    // The edge labels have the same limit: they are named as the kind they are, and the types beside them are read.
    const line = Object.fromEntries(Object.entries(chain(most + 1)).map(([label, { subTypeOf }]) => [label, subTypeOf ? { subLabelOf: subTypeOf } : {}]));
    const { lines: ofLabels } = await logLinesDuring(async () => {
      assert.deepEqual(pull.takeNetworkLayer(NET, FROM_MEMBER, { ...sent(20), typeSchemas: { ...sent(20).typeSchemas, edge: line } }, 'member'), { changed: true, refused: false });
    });
    const labels = await answered();
    assert.deepEqual([labels.tooLarge, labels.entity.t9.parents, read().labels.readingOf('t0')], [['edge'], ['t8'], ['t0']]);
    assert.deepEqual(ofLabels.filter(l => l.includes('the edge labels inherit more')).length, 1, ofLabels.join('\n').slice(0, 2_000));
  });
});
