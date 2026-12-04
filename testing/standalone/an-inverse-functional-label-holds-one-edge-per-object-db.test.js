/**
 * An `inverseFunctional` edge label allows an OBJECT at most one edge under it, race-safe the way `functional` is (Q-773, D-75 row C1).
 *
 * ## The rule
 *
 * `owns` declares `inverseFunctional: true`: a pet has one owner. Inverse-functional is functional read from the other end: the count at an
 * object is the functional count over each edge mirrored (`ObjectEdges`, brain/functional-subject.ts), and its race guard is
 * `_inverseFunctionalGuard = functionalSubjectKey(to, label)`, in a field and a unique partial index of its own. So, as for `functional`:
 *
 * - strict refuses a second edge into one object with the code `inverse_functional` (params `label`, `count`; field `inverseFunctional`),
 *   counting a row stored under the inverse name (`Fluffy ownedBy Bob`) at its declared object, and not counting an edge the same batch deletes;
 * - of two concurrent writers that both counted zero, the unique index refuses the second, which is re-planned and refused (the race is counted
 *   in `ythril_inverse_functional_race_lost_total`);
 * - warn reports and stores, off says nothing;
 * - the merge reports a relink that gives an object a second edge; the dry run reports two stored edges into one object; an arrival is
 *   recorded, never refused;
 * - the guard is carried across an arrival only while `to` and `label` are the stored ones, and duplicate guards are thinned when the index is
 *   built.
 *
 * And B-773-4 (a bundle-274 defect the probe found): a label both symmetric and functional holds one edge per END. After `Bob marriedTo Mia`,
 * `Ann marriedTo Bob` counted zero at Ann and was stored, leaving Bob two spouses; the count is now taken at both ends (count only: the
 * concurrent half needs one field holding both ends' keys, the race docs/integration-guide/04f-write-semantics.md names).
 *
 * Assertions are on identities (the stored edges, the codes each row carries), never on a count alone.
 *
 * ## Seen red at 523e8489c
 *
 * Every row but `off`: the schema refuses `inverseFunctional` as an unknown field, so no space can declare it (the seed fails), and with it
 * declared nothing counts at the object, stamps the guard or builds its index.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/an-inverse-functional-label-holds-one-edge-per-object-db.test.js
 * (requires a prior `npm run build` in schema/ and server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openPushDoor, build } from './_push-door.mjs';
import { parkReadsAfterAnswer, holdWhileOtherRuns } from './_read-park.mjs';

const skip = await mongoSkipReason();

const SUITE = 'invfunctional';
const STRICT = 'if-strict';
const WARN = 'if-warn';
const OFF = 'if-off';
const MODES = { [STRICT]: 'strict', [WARN]: 'warn', [OFF]: 'off' };

const MIA = 'eeeeeeee-0000-4000-8000-00000000a1a1';
const BOB = 'eeeeeeee-0000-4000-8000-00000000b0b0';
const ANN = 'eeeeeeee-0000-4000-8000-00000000a222';
const FLUFFY = 'eeeeeeee-0000-4000-8000-0000000f1f1f';
const REX = 'eeeeeeee-0000-4000-8000-00000000e4e4';

const IF_GUARD = '_inverseFunctionalGuard';

/** `owns`: one owner per pet (read backwards as `ownedBy`); `marriedTo`: symmetric and functional, one spouse per person. */
const typeSchemas = () => ({
  entity: { Person: {}, Pet: {} },
  edge: {
    owns: { inverseOf: 'ownedBy', inverseFunctional: true, endpoints: { from: ['Person'], to: ['Pet'] } },
    marriedTo: { symmetric: true, functional: true },
    likes: {},
  },
});

let door, callTool, ADMIN, edgeIdFor, upsertEdge, functionalSubjectKey;

before(async () => {
  if (skip) return;
  door = await openPushDoor({
    suite: SUITE,
    spaces: Object.keys(MODES).map(id => ({ id, label: id, folders: [], meta: { suppressEmbeddings: true, validationMode: MODES[id], typeSchemas: typeSchemas() } })),
  });
  ({ callTool } = await import('../../server/dist/mcp/call-tool.js'));
  const { SPACE_AREAS } = await import('../../server/dist/config/rights-shape.js');
  ADMIN = { instanceAdmin: true, createSpaces: true, perSpace: {}, floor: Object.fromEntries(SPACE_AREAS.map(a => [a, 'admin'])) };
  ({ edgeIdFor } = await import('../../server/dist/brain/edge-id.js'));
  ({ upsertEdge } = await import('../../server/dist/brain/edges.js'));
  ({ functionalSubjectKey } = await import('../../server/dist/brain/functional-subject.js'));
});

after(async () => { await door?.close(); });

async function seed(space) {
  await door.wipe(space);
  await door.setCounter(space, 10);
  await door.coll(space, 'entities').insertMany([
    build.entity(space, MIA, 3, { name: 'Mia', type: 'Person' }),
    build.entity(space, BOB, 3, { name: 'Bob', type: 'Person' }),
    build.entity(space, ANN, 3, { name: 'Ann', type: 'Person' }),
    build.entity(space, FLUFFY, 3, { name: 'Fluffy', type: 'Pet' }),
    build.entity(space, REX, 3, { name: 'Rex', type: 'Pet' }),
  ]);
}

/** Every edge stored, as `from label to`, sorted. */
async function edgesIn(space) {
  const rows = await door.coll(space, 'edges').find({}, { projection: { from: 1, to: 1, label: 1 } }).toArray();
  const name = { [MIA]: 'Mia', [BOB]: 'Bob', [ANN]: 'Ann', [FLUFFY]: 'Fluffy', [REX]: 'Rex' };
  return rows.map(e => `${name[e.from] ?? e.from} ${e.label} ${name[e.to] ?? e.to}`).sort();
}

async function mcp(name, args) {
  const caller = { rights: ADMIN, ip: '127.0.0.1', authMethod: 'pat', oidcSubject: null, transport: 'mcp', tokenId: 't', tokenLabel: 't' };
  const out = await callTool({ name, args, caller });
  const text = (out.result.content ?? []).map(c => c.text ?? '').join('\n');
  return { status: out.status, body: out.result.structuredContent ?? {}, text, isError: out.result.isError === true };
}

/** The violation rows a refusal carries, as `code:field` (params checked where a case states them). */
const rowsOf = (err) => [...(err?.check?.refusing ?? []), ...(err?.check?.introduced ?? [])];
const shapeOf = (rows) => [...new Set(rows.map(v => `${v.code}:${v.field}`))].sort();

/** Write and answer the refusal it threw, or null when it was stored. */
async function refusalOf(write) {
  try { await write(); return null; } catch (err) { return err; }
}

describe('strict: a second edge into one object is refused', { skip }, () => {
  it('Bob owns Fluffy is stored with the guard of (Fluffy, owns); Mia owns Fluffy is refused with inverse_functional, count 1', async () => {
    await seed(STRICT);
    await upsertEdge(STRICT, BOB, FLUFFY, 'owns');
    const stored = await door.coll(STRICT, 'edges').findOne({ from: BOB, label: 'owns' });
    assert.equal(stored?.[IF_GUARD], functionalSubjectKey(FLUFFY, 'owns'), `the stored edge carries no ${IF_GUARD} of (to, label): ${JSON.stringify(stored)}`);
    const err = await refusalOf(() => upsertEdge(STRICT, MIA, FLUFFY, 'owns'));
    assert.ok(err, 'a second owner of Fluffy was stored');
    const row = rowsOf(err).find(v => v.code === 'inverse_functional');
    assert.ok(row, `refused, but not as inverse_functional: ${err.message}`);
    assert.deepEqual({ field: row.field, params: row.params }, { field: 'inverseFunctional', params: { label: 'owns', count: 1 } });
    assert.deepEqual(await edgesIn(STRICT), ['Bob owns Fluffy']);
  });

  it('a row stored under the inverse name (Fluffy ownedBy Bob) counts at its declared object', async () => {
    await seed(STRICT);
    await door.coll(STRICT, 'edges').insertOne(build.edge(STRICT, 'legacy-owned-by', 4, { from: FLUFFY, to: BOB, label: 'ownedBy' }));
    const err = await refusalOf(() => upsertEdge(STRICT, MIA, FLUFFY, 'owns'));
    assert.deepEqual(shapeOf(rowsOf(err)), ['inverse_functional:inverseFunctional'], `Mia owns Fluffy beside a legacy owner: ${err?.message ?? 'stored'}`);
  });

  it('an edge the same batch deletes is not counted: the write is planned, stamped, not refused', async () => {
    await seed(STRICT);
    await upsertEdge(STRICT, BOB, FLUFFY, 'owns');
    const { ReadSet, mergeWants } = await import('../../server/dist/brain/write-plan/read-set.js');
    const { edgeWant, planEdge } = await import('../../server/dist/brain/write-plan/plan-edge.js');
    const bobs = edgeIdFor(BOB, FLUFFY, 'owns');
    const view = new ReadSet(STRICT);
    const mias = { from: MIA, to: FLUFFY, label: 'owns' };
    await view.load(mergeWants([{ records: { edge: [bobs] } }, edgeWant(STRICT, mias)]));
    view.noteDeleted('edge', bobs);
    const out = await planEdge(STRICT, mias, view);
    assert.equal(out.plan.op, 'insert');
    assert.equal(out.plan.doc[IF_GUARD], functionalSubjectKey(FLUFFY, 'owns'));
  });

  it('two concurrent writers that both counted zero: exactly one lands, the loser is re-planned and refused, the race is counted', async () => {
    await seed(STRICT);
    const { register } = await import('../../server/dist/metrics/registry.js');
    const lost = async () => (await register.getSingleMetric('ythril_inverse_functional_race_lost_total')?.get())?.values
      .find(v => v.labels.space === STRICT)?.value ?? 0;
    const before = await lost();
    const reads = parkReadsAfterAnswer(door.mongo);
    let first, second;
    try {
      // The object's count read: the `$or` the read set asks for `(to, label)`. A door reads it more than once (a check before the write, the
      // plan the commit trusts), so the LAST is parked: counted first on another object, the number never assumed.
      const countRead = (to) => (f) => Array.isArray(f.$or) && f.$or.some(c => c.to === to && c.label === 'owns');
      let reads_ = 0;
      reads.arm(`${STRICT}_edges`, (f) => { if (countRead(REX)(f)) reads_++; return false; });
      await upsertEdge(STRICT, BOB, REX, 'owns');
      reads.arm('__nothing__', () => false);
      assert.ok(reads_ >= 1, 'a write into an object read no count: nothing below races');
      let seen = 0;
      const park = reads.arm(`${STRICT}_edges`, (f) => countRead(FLUFFY)(f) && ++seen === reads_);
      await holdWhileOtherRuns(park, {
        first: () => upsertEdge(STRICT, BOB, FLUFFY, 'owns').then(() => { first = null; }, (e) => { first = e; }),
        second: () => upsertEdge(STRICT, MIA, FLUFFY, 'owns').then(() => { second = null; }, (e) => { second = e; }),
      });
    } finally { reads.restore(); }
    assert.equal(second, null, `the writer that was not parked was refused: ${second?.message}`);
    assert.deepEqual(shapeOf(rowsOf(first)), ['inverse_functional:inverseFunctional'], `the parked writer: ${first?.message ?? 'stored'}`);
    assert.deepEqual(await edgesIn(STRICT), ['Bob owns Rex', 'Mia owns Fluffy']);
    assert.equal(await lost() - before, 1, 'the lost race was not counted');
  });

  it('the edges collection holds a unique partial index on the guard', async () => {
    await seed(STRICT);
    const ix = (await door.coll(STRICT, 'edges').indexes()).find(i => Object.keys(i.key).join() === IF_GUARD);
    assert.deepEqual({ unique: ix?.unique, filter: ix?.partialFilterExpression }, { unique: true, filter: { [IF_GUARD]: { $type: 'string' } } });
  });
});

describe('warn reports and stores; off says nothing', { skip }, () => {
  it('warn: the second owner is stored and the answer names inverse_functional; nothing is stamped', async () => {
    await seed(WARN);
    await upsertEdge(WARN, BOB, FLUFFY, 'owns');
    const r = await mcp('save_edge', { space: WARN, from: MIA, to: FLUFFY, label: 'owns' });
    assert.equal(r.isError, false, r.text);
    assert.match(JSON.stringify(r.body) + r.text, /inverse_functional/, `the warn answer does not report it: ${r.text.slice(0, 400)}`);
    assert.deepEqual(await edgesIn(WARN), ['Bob owns Fluffy', 'Mia owns Fluffy']);
    assert.equal(await door.coll(WARN, 'edges').countDocuments({ [IF_GUARD]: { $exists: true } }), 0, 'a warn space stamped the guard');
  });

  it('off: the second owner is stored and nothing is said', async () => {
    await seed(OFF);
    await upsertEdge(OFF, BOB, FLUFFY, 'owns');
    const r = await mcp('save_edge', { space: OFF, from: MIA, to: FLUFFY, label: 'owns' });
    assert.equal(r.isError, false, r.text);
    assert.doesNotMatch(JSON.stringify(r.body) + r.text, /inverse_functional/);
    assert.deepEqual(await edgesIn(OFF), ['Bob owns Fluffy', 'Mia owns Fluffy']);
  });
});

describe('the merge, the dry run and an arrival report it', { skip }, () => {
  it('graph_merge reports a relink that gives Fluffy a second owner', async () => {
    await seed(STRICT);
    await upsertEdge(STRICT, BOB, FLUFFY, 'owns');
    await upsertEdge(STRICT, MIA, REX, 'owns');
    const r = await mcp('graph_merge', { space: STRICT, survivorId: FLUFFY, absorbedId: REX, resolutions: [] });
    assert.match(JSON.stringify(r.body) + r.text, /inverse_functional/, `the merge does not report the second owner: ${r.text.slice(0, 400)}`);
  });

  it('the dry run reports both stored edges into one object', async () => {
    await seed(STRICT);
    await door.coll(STRICT, 'edges').insertMany([
      build.edge(STRICT, 'stored-bob', 4, { from: BOB, to: FLUFFY, label: 'owns' }),
      build.edge(STRICT, 'stored-mia', 4, { from: MIA, to: FLUFFY, label: 'owns' }),
      build.edge(STRICT, 'stored-rex', 4, { from: MIA, to: REX, label: 'owns' }),
    ]);
    const answer = (await mcp('schema_validate', { space: STRICT })).body;
    const found = Object.fromEntries((answer.violations ?? []).filter(v => v.collection === 'edges').map(v => [v._id, shapeOf(v.violations)]));
    assert.deepEqual(found, { 'stored-bob': ['inverse_functional:inverseFunctional'], 'stored-mia': ['inverse_functional:inverseFunctional'] },
      `the dry run: ${JSON.stringify(answer).slice(0, 500)}`);
  });

  it('an arrival is recorded against the object, never refused: of a page of two owners, the second carries the row', async () => {
    await seed(STRICT);
    const recording = await import('../../server/dist/sync/arrival-recording.js');
    const docs = [
      build.edge(STRICT, edgeIdFor(BOB, FLUFFY, 'owns'), 4, { from: BOB, to: FLUFFY, label: 'owns' }),
      build.edge(STRICT, edgeIdFor(MIA, FLUFFY, 'owns'), 4, { from: MIA, to: FLUFFY, label: 'owns' }),
    ];
    const watch = await recording.watchArrivals(STRICT, 'edges', docs, 'push');
    const recorded = watch === null ? new Map() : recording.recordedOf(watch, docs, 'push');
    assert.deepEqual(docs.map(d => shapeOf(recorded.get(d) ?? [])), [[], ['inverse_functional:inverseFunctional']]);
    const r = await door.push('/edges', docs[1], { spaceId: STRICT });
    assert.ok(r.code < 300, `an arriving second owner was refused: ${JSON.stringify(r.body).slice(0, 300)}`);
  });
});

describe('the guard follows its edge', { skip }, () => {
  it('an arrival carries the guard while to and label are unchanged, and drops it when to moves', async () => {
    await seed(STRICT);
    const id = edgeIdFor(BOB, FLUFFY, 'owns');
    const key = functionalSubjectKey(FLUFFY, 'owns');
    await door.coll(STRICT, 'edges').insertOne(build.edge(STRICT, id, 3, { from: BOB, to: FLUFFY, label: 'owns', [IF_GUARD]: key }));
    const same = await door.push('/edges', build.edge(STRICT, id, 5, { from: BOB, to: FLUFFY, label: 'owns', description: 'edited by a peer' }), { spaceId: STRICT });
    assert.ok(same.code < 300, JSON.stringify(same.body));
    assert.equal((await door.coll(STRICT, 'edges').findOne({ _id: id }))?.[IF_GUARD], key, 'an arrival that left to and label alone dropped the guard');
    const moved = await door.push('/edges', build.edge(STRICT, id, 6, { from: BOB, to: REX, label: 'owns' }), { spaceId: STRICT });
    assert.ok(moved.code < 300, JSON.stringify(moved.body));
    const row = await door.coll(STRICT, 'edges').findOne({ _id: id });
    assert.equal(row?.to, REX, 'the arrival did not land');
    assert.ok(!(IF_GUARD in row), `an arrival that moved to kept the guard of (Fluffy, owns): a phantom holding Fluffy's slot (${row[IF_GUARD]})`);
  });

  it('a relabel onto the label restamps the guard; a relabel away drops it', async () => {
    await seed(STRICT);
    const { updateEdgeById } = await import('../../server/dist/brain/edges.js');
    // A peer-authored edge (the fixture's author) is relabelled in place, so its id stays.
    await door.coll(STRICT, 'edges').insertOne(build.edge(STRICT, 'peer-plain', 3, { from: BOB, to: FLUFFY, label: 'likes' }));
    await updateEdgeById(STRICT, 'peer-plain', { label: 'owns' });
    assert.equal((await door.coll(STRICT, 'edges').findOne({ _id: 'peer-plain' }))?.[IF_GUARD], functionalSubjectKey(FLUFFY, 'owns'),
      'a relabel onto the inverse-functional label did not stamp the guard of (to, label)');
    await updateEdgeById(STRICT, 'peer-plain', { label: 'likes' });
    assert.ok(!(IF_GUARD in (await door.coll(STRICT, 'edges').findOne({ _id: 'peer-plain' }))), 'a relabel away from the label kept the guard');
  });

  it('a build over duplicate guards thins them: a phantom is cleared, the edge that holds its own key keeps it', async () => {
    await seed(STRICT);
    const { ensureEdgeGuardIndex } = await import('../../server/dist/spaces/edge-guard-index.js');
    const edges = door.coll(STRICT, 'edges');
    await edges.dropIndex(`${IF_GUARD}_1`);
    const key = functionalSubjectKey(FLUFFY, 'owns');
    await edges.insertMany([
      build.edge(STRICT, 'a-holder', 3, { from: BOB, to: FLUFFY, label: 'owns', [IF_GUARD]: key }),
      build.edge(STRICT, 'b-phantom', 3, { from: MIA, to: REX, label: 'owns', [IF_GUARD]: key }),
    ]);
    await ensureEdgeGuardIndex(STRICT);
    const held = (await edges.find({ [IF_GUARD]: { $exists: true } }).toArray()).map(e => e._id);
    assert.deepEqual(held, ['a-holder']);
    assert.ok((await edges.indexes()).some(i => Object.keys(i.key).join() === IF_GUARD), 'the index was not built after the thinning');
  });
});

describe('a symmetric functional label holds one edge per end (B-773-4)', { skip }, () => {
  it('Ann marriedTo Bob after Bob marriedTo Mia is refused at Bob', async () => {
    await seed(STRICT);
    await upsertEdge(STRICT, BOB, MIA, 'marriedTo');
    const err = await refusalOf(() => upsertEdge(STRICT, ANN, BOB, 'marriedTo'));
    assert.deepEqual(shapeOf(rowsOf(err)), ['functional:functional'], `Bob holds two spouses: ${err?.message ?? 'stored'}`);
    assert.deepEqual(await edgesIn(STRICT), ['Bob marriedTo Mia']);
  });

  it('a write backwards of the stored pair is the same edge, not a second spouse', async () => {
    await seed(STRICT);
    await upsertEdge(STRICT, BOB, MIA, 'marriedTo');
    await upsertEdge(STRICT, MIA, BOB, 'marriedTo');
    assert.deepEqual(await edgesIn(STRICT), ['Bob marriedTo Mia']);
  });
});
