/**
 * A subtype record is held to its ancestors' fields and rules on every door that writes it, and an endpoint that names a type admits its
 * subtypes and equivalents (Q-772). Real routes, real MongoDB.
 *
 * ## What it prevents
 *
 * The relation `Cat subTypeOf Animal` is stored (Q-770); a door that validates against `Cat`'s own schema stores a `Cat` without `Animal`'s
 * required `legs` in a strict space. Each door that writes a record is driven here, because each reads its meta on its own path:
 * - strict refuses, naming `Animal`, through MCP `save_entity`, `POST /api/brain/spaces/:id/entities`, `save_bulk` and the RDF import, and
 *   nothing is stored; an inline edge of a record write admits a `Cat` where its label's `endpoints.from` names `Animal`;
 * - a sync arrival is RECORDED, never refused (an arriving document is recorded at one site), and its answer names the row;
 * - warn stores and reports, naming `Animal`; a `Cat` written in order gets `Animal`'s default;
 * - the dry run (`validate-schema`) reports a stored `Cat` that a proposed `subTypeOf` breaks, and the record is byte-identical after it;
 * - the fold is in memory: a write of a `Cat` sends the same commands with the hierarchy as without it.
 *
 * Run: node --test testing/standalone/a-subtype-record-is-held-to-its-ancestors-db.test.js   (after the schema and server builds, harness Mongo up)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openPushDoor, build } from './_push-door.mjs';
import { inOwnRequest } from './_own-request.mjs';
import { openViewDoors } from './_view-doors.mjs';
import { rdfMeta, baseOf } from './_rdf-export-doors.mjs';

const skip = await mongoSkipReason();
const SUITE = 'subtypeheld';
const STRICT = 'subtypestrict';
const WARN = 'subtypewarn';
/** The same Cat with Animal's fields written into it, and no relation: what a write costs without the hierarchy. */
const FLAT = 'subtypeflat';
/** A space whose stored `Cat` is checked against a proposed `subTypeOf`. */
const DRY = 'subtypedry';

const ANIMAL = { propertySchemas: { legs: { type: 'number', required: true }, sound: { type: 'string', default: 'quiet' } } };
const CAT = { propertySchemas: { colour: { type: 'string' } } };
/** Cat as each space declares it: `related` (a subtype of Animal), `own` (its own colour only) or `folded` (Animal's fields written into it by hand). */
const CATS = {
  related: () => ({ ...structuredClone(CAT), subTypeOf: ['Animal'] }),
  own: () => structuredClone(CAT),
  folded: () => ({ propertySchemas: { ...structuredClone(CAT.propertySchemas), ...structuredClone(ANIMAL.propertySchemas) } }),
};
const typesOf = (cat) => ({
  entity: {
    Animal: structuredClone(ANIMAL),
    Cat: CATS[cat](),
    Felis: cat === 'related' ? { equivalentTo: ['Cat'] } : {},
    Toy: {}, Rock: {},
  },
  edge: { plays: { endpoints: { from: ['Animal'], to: ['Toy'] } } },
});
const metaOf = (id, mode, cat) => rdfMeta(id, { validationMode: mode, typeSchemas: typesOf(cat) });

/** Whether a door's answer names `Animal` as where the missing `legs` is required. */
const namesAnimal = (text) => /"inheritedFrom"\s*:\s*"Animal"/.test(text) || /inheritedFrom: ?'?Animal/.test(text);
/** The sentence a caller reads when it reads only the text: which ancestor requires the missing field (drive DR2). */
const REQUIRED_BY_ANIMAL = /required by "?Animal"?/i;

describe('a subtype record is held to its ancestors on every door (real routes, real MongoDB)', { skip, timeout: 300_000 }, () => {
  let d, admin;
  const cats = (space) => d.door.coll(space, 'entities').find({ type: 'Cat' }).toArray();
  const named = async (space, name) => d.door.coll(space, 'entities').findOne({ name });

  before(async () => {
    const spaces = [
      { id: STRICT, meta: metaOf(STRICT, 'strict', 'related') },
      { id: WARN, meta: metaOf(WARN, 'warn', 'related') },
      { id: FLAT, meta: metaOf(FLAT, 'strict', 'folded') },
      { id: DRY, meta: metaOf(DRY, 'strict', 'own') },
    ];
    d = await openViewDoors({
      suite: SUITE, spaces: spaces.map(s => s.id),
      openDoor: () => openPushDoor({ suite: SUITE, monitorCommands: true, spaces: spaces.map(s => ({ id: s.id, label: s.id, folders: [], meta: s.meta })) }),
    });
    admin = await d.mint('subtype-admin', {}, { admin: true });
  });
  after(async () => { await d?.close(); });

  describe('strict refuses a Cat without Animal\'s legs, naming Animal, and stores nothing', () => {
    it('MCP save_entity', async () => {
      const a = await d.mcp(admin.key, 'save_entity', { space: STRICT, name: 'Mcp Tom', type: 'Cat', properties: { colour: 'black' }, checkDuplicates: false });
      assert.equal(a.isError, true, a.text.slice(0, 400));
      assert.ok(namesAnimal(a.text + JSON.stringify(a.structured)), `the refusal does not name Animal: ${a.text.slice(0, 600)}`);
      // DR2: most MCP clients show the text alone, so the text names the ancestor that requires `legs`, as the REST body does.
      assert.match(a.text, REQUIRED_BY_ANIMAL, `the refusal's text does not name Animal: ${a.text.slice(0, 600)}`);
      assert.equal(await named(STRICT, 'Mcp Tom'), null);
    });

    it('REST POST entities', async () => {
      const a = await d.rest(admin.key, 'POST', `/api/brain/spaces/${STRICT}/entities`, { name: 'Rest Tom', type: 'Cat', properties: {} });
      assert.ok(a.status >= 400 && a.status < 500, `${a.status} ${a.text.slice(0, 400)}`);
      assert.ok(namesAnimal(a.text), `the refusal does not name Animal: ${a.text.slice(0, 600)}`);
      // DR2: the rule holds on both doors, the sentence as well as the structured row.
      assert.match(JSON.parse(a.text).message, REQUIRED_BY_ANIMAL, `the REST message does not name Animal: ${a.text.slice(0, 600)}`);
      assert.equal(await named(STRICT, 'Rest Tom'), null);
    });

    it('MCP save_bulk', async () => {
      const a = await d.mcp(admin.key, 'save_bulk', { space: STRICT, entities: [{ name: 'Bulk Tom', type: 'Cat', properties: {} }] });
      assert.ok(namesAnimal(a.text + JSON.stringify(a.structured)), `the bulk answer does not name Animal: ${a.text.slice(0, 600)}`);
      assert.match(a.text, REQUIRED_BY_ANIMAL, `the bulk answer's text does not name Animal: ${a.text.slice(0, 600)}`);
      assert.equal(await named(STRICT, 'Bulk Tom'), null);
    });

    it('the RDF import', async () => {
      const v = `${baseOf(STRICT)}vocab/`;
      const turtle = `<http://cats.example/tom> a <${v}entity/Cat> ; <http://www.w3.org/2000/01/rdf-schema#label> "Rdf Tom" .\n`;
      const r = await fetch(`${d.server.url}/api/brain/spaces/${STRICT}/import/rdf`, {
        method: 'POST', headers: { Authorization: `Bearer ${admin.key}`, 'Content-Type': 'text/turtle' }, body: turtle, signal: AbortSignal.timeout(120_000),
      });
      const text = await r.text();
      assert.equal(await named(STRICT, 'Rdf Tom'), null, `the import stored a Cat without legs: ${text.slice(0, 600)}`);
      assert.match(text, /legs/, `the import does not say what it refused: ${text.slice(0, 600)}`);
    });
  });

  describe('strict stores a Cat in order, with Animal\'s default, and its endpoints admit a subtype and an equivalent', () => {
    it('a Cat with legs gets Animal\'s default sound', async () => {
      const a = await d.mcp(admin.key, 'save_entity', { space: STRICT, name: 'Good Tom', type: 'Cat', properties: { legs: 4 }, checkDuplicates: false });
      assert.equal(a.isError, false, a.text.slice(0, 400));
      assert.equal((await named(STRICT, 'Good Tom'))?.properties?.sound, 'quiet');
    });

    it('an inline edge from a Cat is admitted where plays.from names Animal; from a Rock it is refused', async () => {
      const toy = await d.mcp(admin.key, 'save_entity', { space: STRICT, name: 'Ball', type: 'Toy', checkDuplicates: false });
      assert.equal(toy.isError, false, toy.text.slice(0, 300));
      const ball = (await named(STRICT, 'Ball'))._id;
      const cat = await d.rest(admin.key, 'POST', `/api/brain/spaces/${STRICT}/entities`, { name: 'Edge Tom', type: 'Cat', properties: { legs: 4 }, edges: [{ label: 'plays', to: ball }] });
      assert.ok(cat.status < 300, `${cat.status} ${cat.text.slice(0, 400)}`);
      const id = (await named(STRICT, 'Edge Tom'))._id;
      assert.ok(await d.door.coll(STRICT, 'edges').findOne({ from: id, to: ball, label: 'plays' }), 'the inline edge from a Cat was not stored');
      const rock = await d.rest(admin.key, 'POST', `/api/brain/spaces/${STRICT}/entities`, { name: 'Edge Rock', type: 'Rock', edges: [{ label: 'plays', to: ball }] });
      assert.ok(rock.status >= 400, `a Rock's inline edge was admitted: ${rock.status} ${rock.text.slice(0, 300)}`);
    });

    it('an edge from an equivalent of a Cat is admitted', async () => {
      const f = await d.mcp(admin.key, 'save_entity', { space: STRICT, name: 'Felix', type: 'Felis', properties: { legs: 4 }, checkDuplicates: false });
      assert.equal(f.isError, false, f.text.slice(0, 300));
      const felix = (await named(STRICT, 'Felix'))._id;
      const ball = (await named(STRICT, 'Ball'))._id;
      const e = await d.mcp(admin.key, 'save_edge', { space: STRICT, from: felix, to: ball, label: 'plays' });
      assert.equal(e.isError, false, e.text.slice(0, 400));
    });
  });

  describe('warn and a sync arrival store the Cat and report the row, naming Animal', () => {
    it('warn: MCP save_entity stores and warns', async () => {
      const a = await d.mcp(admin.key, 'save_entity', { space: WARN, name: 'Warn Tom', type: 'Cat', properties: {}, checkDuplicates: false });
      assert.equal(a.isError, false, a.text.slice(0, 400));
      assert.ok(namesAnimal(a.text + JSON.stringify(a.structured)), `the warning does not name Animal: ${a.text.slice(0, 600)}`);
      assert.ok(await named(WARN, 'Warn Tom'));
    });

    it('a sync arrival in strict is recorded, not refused', async () => {
      const id = randomUUID();
      const r = await d.door.push('/entities', build.entity(STRICT, id, 5, { name: 'Pushed Tom', type: 'Cat', properties: {} }), { spaceId: STRICT });
      assert.equal(r.code, 200, JSON.stringify(r.body));
      assert.ok(await d.door.coll(STRICT, 'entities').findOne({ _id: id }), 'the arrival was refused');
      assert.ok(namesAnimal(JSON.stringify(r.body)), `the push answer does not name Animal: ${JSON.stringify(r.body).slice(0, 600)}`);
    });
  });

  describe('the dry run reports a stored Cat a proposed subTypeOf breaks, and rewrites nothing', () => {
    it('validate-schema with Cat subTypeOf Animal names the stored Cat\'s legs, and the record is byte-identical', async () => {
      const id = randomUUID();
      // The seed is a write of its own, held in a request as a door's write is (strict mode refuses one no request holds).
      await inOwnRequest(() => d.door.coll(DRY, 'entities').insertOne(build.entity(DRY, id, 3, { name: 'Stored Tom', type: 'Cat', properties: { colour: 'black' } })));
      const before_ = JSON.stringify(await d.door.coll(DRY, 'entities').findOne({ _id: id }));
      const proposed = metaOf(DRY, 'strict', 'related');
      const a = await d.rest(admin.key, 'POST', `/api/spaces/${DRY}/validate-schema`, { meta: proposed });
      assert.equal(a.status, 200, a.text.slice(0, 600));
      // One row per record that breaks the schema: `{ collection, _id, violations }`.
      const found = (a.body?.violations ?? []).find(v => v._id === id);
      assert.ok(found, `the stored Cat is not reported: ${a.text.slice(0, 800)}`);
      assert.ok(found.violations.some(r => r.field === 'properties.legs' && r.inheritedFrom === 'Animal'), JSON.stringify(found));
      assert.equal(JSON.stringify(await d.door.coll(DRY, 'entities').findOne({ _id: id })), before_, 'the dry run rewrote the record');
      const flat = await d.rest(admin.key, 'POST', `/api/spaces/${DRY}/validate-schema`, {});
      assert.equal(flat.status, 200, flat.text.slice(0, 600));
      assert.ok(!(flat.body?.violations ?? []).some(v => v._id === id), 'the stored schema already refuses the Cat: the case proves nothing');
    });
  });

  describe('the fold adds no read', () => {
    it('a Cat written with the hierarchy sends the same commands as one written without it', async () => {
      const write = (space, name) => d.mcp(admin.key, 'save_entity', { space, name, type: 'Cat', properties: { legs: 4, colour: 'black' }, checkDuplicates: false });
      // Each space warmed once, so a first write's one-off reads (an index, a counter row) are not in either count.
      await write(STRICT, 'Warm one');
      await write(FLAT, 'Warm two');
      const sent = async (space, name) => (await d.door.commandsDuring(async () => {
        const a = await write(space, name);
        assert.equal(a.isError, false, a.text.slice(0, 300));
      // The triple index's own collections are left out: its follower follows the change stream on its own time (S15), so its reads and its state writes (of
      // either space's earlier write) land in whichever window is open. The claim is about the write's own reads: the hierarchy's fold adds none.
      })).filter(c => !/ \S+_rdf_\w+$/.test(c)).map(c => c.replace(space, 'SPACE')).sort();
      const related = await sent(STRICT, 'Counted one');
      const flat = await sent(FLAT, 'Counted two');
      assert.ok(related.length > 0, 'monitoring saw no command: the count proves nothing');
      assert.deepEqual(related, flat, 'the hierarchy changed what a write sends');
    });
  });
});
