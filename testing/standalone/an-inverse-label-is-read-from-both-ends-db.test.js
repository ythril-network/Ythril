/**
 * An edge label read under its declared inverse name, or a symmetric label, is found from either end of the one stored edge, at no extra
 * database round trip per hop (Q-766, D-75 row A2).
 *
 * ## What it prevents
 *
 * One relationship is stored once (`Mia owns Fluffy`), and an agent standing on Fluffy asks for `ownedBy`. A walk that reads the asked
 * label literally finds nothing, so the agent concludes Fluffy has no owner. The schema says `owns` reads `ownedBy` backwards
 * (`inverseOf`, Q-765) and `knows` reads the same both ways (`symmetric`); the read side resolves the asked labels once per member space,
 * before the hop loop, into at most two index-led clauses, and answers each edge under the asked name with the stored form beside it.
 *
 * ## What holds
 *
 * - `edgeLabels: ['ownedBy']` outbound from Fluffy answers Mia, the edge under `ownedBy` from Fluffy to Mia, `storedAs` the stored row.
 * - A row stored under the inverse name before it was declared still answers, from both names.
 * - A symmetric label answers from either end, outbound, inbound and both; with no `edgeLabels` a walk answers in stored form.
 * - A view whose members declare a label differently resolves per member: the declaring member reads the inverse, the other reads it as
 *   stored.
 * - Recall's walk carries the answered edge, so `_graph`'s `direction` is relative to the asked name; `storedAs` survives a bodies read.
 * - Two rows walked in one window share an edge read only when they resolved alike.
 * - The commands a walk sends are the same with and without declarations, and `explain` shows each `$or` branch led by `from` or `to`
 *   (never a collection scan, never the label list-order compound: U6).
 *
 * The transitive rows (the depth a transitive label walks to) are S5's, in `a-transitive-label-walks-to-the-depth-cap-db.test.js`.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/an-inverse-label-is-read-from-both-ends-db.test.js   (after the schema and server builds)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';

const skip = await mongoSkipReason();
const SUITE = 'inverselabelread';
const DB = `ythril_harness_${SUITE}`;

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-inverse-read-'));
process.env['CONFIG_PATH'] = path.join(tmpDir, 'config.json');

const DECLARED = Object.freeze({ typeSchemas: { edge: { owns: { inverseOf: 'ownedBy' }, knows: { symmetric: true } } } });
/** The same records in every space; `pets` declares, `bare` does not, `plain` holds rows of its own, `shift` changes its schema mid-test. */
const SPACES = ['pets', 'bare', 'plain', 'shift', 'flip'];

const entity = (spaceId, _id) => ({ _id, spaceId, name: _id, type: 'thing', tags: [] });
const edge = (spaceId, _id, from, label, to) => ({ _id, spaceId, from, to, label, tags: [], description: `${from} ${label} ${to}` });

/** The shared graph: Mia owns Fluffy; Rex's row was stored as `Rex ownedBy Tom` before the declaration; Ann knows Bo. */
function petsGraph(spaceId) {
  return {
    entities: ['mia', 'fluffy', 'rex', 'tom', 'ann', 'bo'].map(id => entity(spaceId, id)),
    edges: [
      edge(spaceId, `${spaceId}-e-owns`, 'mia', 'owns', 'fluffy'),
      edge(spaceId, `${spaceId}-e-legacy`, 'rex', 'ownedBy', 'tom'),
      edge(spaceId, `${spaceId}-e-knows`, 'ann', 'knows', 'bo'),
      // Noise under the declared labels, so a branch that planned on the label list-order compound would read hundreds of rows.
      ...Array.from({ length: 300 }, (_, i) => edge(spaceId, `${spaceId}-n-${i}`, `n-${i}`, i % 2 ? 'owns' : 'knows', `m-${i}`)),
    ],
  };
}

let mongo, frontier, traverse, seedWalk, recallGraph, inStep, bodies, lookup, projectionMod;
let counting = false;
let commands = [];

const ids = (nodes) => nodes.map(n => n._id).sort();
const lean = (e) => ({ from: e.from, label: e.label, to: e.to, ...(e.storedAs ? { storedAs: e.storedAs } : {}) });
const walk = (members, start, direction, edgeLabels, depth = 1) =>
  traverse.traverseGraph(members, start, direction, edgeLabels, depth, 100, false, false, false, true);

describe('an inverse or symmetric label is read from both ends of the one stored edge', { skip }, () => {
  before(async () => {
    fs.writeFileSync(process.env['CONFIG_PATH'], JSON.stringify({
      instanceId: 'inverse-read', instanceLabel: 'test', tokens: [], networks: [],
      spaces: [
        { id: 'pets', label: 'Pets', folders: [], meta: structuredClone(DECLARED) },
        { id: 'bare', label: 'Bare', folders: [] },
        { id: 'plain', label: 'Plain', folders: [] },
        { id: 'shift', label: 'Shift', folders: [] },
        { id: 'flip', label: 'Flip', folders: [] },
      ],
    }, null, 2), { mode: 0o600 });
    mongo = await openTestMongo(SUITE, { query: '&monitorCommands=true' });
    (await import('../../server/dist/config/loader.js')).loadConfig();
    frontier = await import('../../server/dist/brain/frontier-query.js');
    traverse = await import('../../server/dist/brain/traverse-graph.js');
    seedWalk = await import('../../server/dist/brain/recall-seed-traversal.js');
    recallGraph = await import('../../server/dist/brain/recall-graph.js');
    inStep = await import('../../server/dist/brain/walk-in-step.js');
    bodies = await import('../../server/dist/brain/traverse-bodies.js');
    lookup = await import('../../server/dist/spaces/space-lookup.js');
    projectionMod = await import('../../server/dist/brain/projection.js');
    const indexes = await import('../../server/dist/spaces/space-indexes.js');
    for (const spaceId of SPACES) {
      const g = petsGraph(spaceId);
      await mongo.col(`${spaceId}_entities`).insertMany(g.entities);
      await mongo.col(`${spaceId}_edges`).insertMany(g.edges);
      // The indexes a space is built with: the plan a branch gets is theirs.
      for (const ix of indexes.SPACE_INDEXES.filter(i => i.part === 'edges')) await indexes.buildSpaceIndex(spaceId, ix);
    }
    // `plain` declares nothing and holds a row under `ownedBy` and one under `owns`, both read as stored there.
    await mongo.col('plain_entities').insertMany([entity('plain', 'bob'), entity('plain', 'carl')]);
    await mongo.col('plain_edges').insertMany([
      edge('plain', 'plain-x-ownedby', 'fluffy', 'ownedBy', 'bob'),
      edge('plain', 'plain-x-owns', 'carl', 'owns', 'fluffy'),
    ]);
    // `flip`: a chain stored under the inverse name (c1 to c4), and one declared row into c2 that only a re-resolution under the declaration would read.
    await mongo.col('flip_entities').insertMany(['c1', 'c2', 'c3', 'c4', 'zz'].map(id => entity('flip', id)));
    await mongo.col('flip_edges').insertMany([
      edge('flip', 'flip-c12', 'c1', 'ownedBy', 'c2'), edge('flip', 'flip-c23', 'c2', 'ownedBy', 'c3'),
      edge('flip', 'flip-c34', 'c3', 'ownedBy', 'c4'), edge('flip', 'flip-zz', 'zz', 'owns', 'c2'),
    ]);
    mongo.getMongo().on('commandStarted', (ev) => {
      if (!counting || ev.databaseName !== DB) return;
      const target = ev.command?.[ev.commandName];
      commands.push(`${ev.commandName}:${typeof target === 'string' ? target.replace(/^[^_]+_/, '') : ''}`);
    });
  });

  after(async () => {
    await closeTestMongo();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best effort */ }
  });

  it('ownedBy outbound from Fluffy answers Mia, under the asked name, with the stored row beside it', async () => {
    const got = await walk(['pets'], 'fluffy', 'outbound', ['ownedBy']);
    assert.deepEqual(ids(got.nodes), ['fluffy', 'mia'], 'the owner is not found from the pet');
    assert.deepEqual(got.edges.map(lean), [
      { from: 'fluffy', label: 'ownedBy', to: 'mia', storedAs: { label: 'owns', from: 'mia', to: 'fluffy' } },
    ]);
  });

  it('a row stored under the inverse name before the declaration still answers, from both names', async () => {
    const asInverse = await walk(['pets'], 'rex', 'outbound', ['ownedBy']);
    assert.deepEqual(ids(asInverse.nodes), ['rex', 'tom']);
    assert.deepEqual(asInverse.edges.map(lean), [{ from: 'rex', label: 'ownedBy', to: 'tom' }]);
    const asStored = await walk(['pets'], 'tom', 'outbound', ['owns']);
    assert.deepEqual(ids(asStored.nodes), ['rex', 'tom'], 'a row stored under the inverse name is lost to the declared label');
    assert.deepEqual(asStored.edges.map(lean), [
      { from: 'tom', label: 'owns', to: 'rex', storedAs: { label: 'ownedBy', from: 'rex', to: 'tom' } },
    ]);
  });

  it('a symmetric label answers from either end, in every direction, in stored form', async () => {
    for (const [start, direction, other] of [
      ['bo', 'outbound', 'ann'], ['ann', 'outbound', 'bo'], ['ann', 'inbound', 'bo'], ['bo', 'inbound', 'ann'], ['bo', 'both', 'ann'],
    ]) {
      const got = await walk(['pets'], start, direction, ['knows']);
      assert.deepEqual(ids(got.nodes), [start, other].sort(), `knows ${direction} from ${start} does not reach ${other}`);
      assert.deepEqual(got.edges.map(lean), [{ from: 'ann', label: 'knows', to: 'bo' }]);
    }
    const unnarrowed = await walk(['pets'], 'bo', 'outbound', undefined);
    assert.deepEqual(ids(unnarrowed.nodes), ['ann', 'bo'], 'an outbound walk with no labels does not read a symmetric edge backwards');
  });

  it('with no edgeLabels, a walk answers in stored form', async () => {
    const got = await walk(['pets'], 'fluffy', 'both', undefined);
    assert.deepEqual(ids(got.nodes), ['fluffy', 'mia']);
    assert.deepEqual(got.edges.map(lean), [{ from: 'mia', label: 'owns', to: 'fluffy' }]);
  });

  it('a view resolves per member: the declaring member reads the inverse, the other reads the label as stored', async () => {
    const got = await walk(['pets', 'plain'], 'fluffy', 'outbound', ['ownedBy']);
    assert.deepEqual(ids(got.nodes), ['bob', 'fluffy', 'mia'], 'carl owns fluffy is plain in its member and must not answer ownedBy');
    assert.deepEqual(got.edges.map(lean).sort((a, b) => a.to.localeCompare(b.to)), [
      { from: 'fluffy', label: 'ownedBy', to: 'bob' },
      { from: 'fluffy', label: 'ownedBy', to: 'mia', storedAs: { label: 'owns', from: 'mia', to: 'fluffy' } },
    ]);
  });

  it('the answered edge survives a bodies read: storedAs and the asked form', async () => {
    const lean1 = await walk(['pets'], 'fluffy', 'outbound', ['ownedBy']);
    const shaped = await bodies.withTraverseBodies(['pets'], lean1, projectionMod.normaliseProjection({ description: 1 }), false);
    const e = shaped.edges[0];
    assert.equal(e?.label, 'ownedBy', 'the walk did not answer under the asked name');
    assert.equal(e.from, 'fluffy');
    assert.deepEqual(e.storedAs, { label: 'owns', from: 'mia', to: 'fluffy' }, 'the bodies read rebuilt the edge and lost storedAs');
  });

  it('recall\'s walk answers under the asked name, and _graph\'s direction is relative to it', async () => {
    const walked = await seedWalk.traverseFromSeeds('pets', ['fluffy'], 1, 10, { edgeLabels: ['ownedBy'], direction: 'outbound' });
    assert.deepEqual(walked.neighbours.map(n => n._id), ['mia'], 'recall\'s expansion does not find the owner from the pet');
    const [hop] = walked.neighbours[0].edges;
    assert.deepEqual(lean(hop), { from: 'fluffy', label: 'ownedBy', to: 'mia', storedAs: { label: 'owns', from: 'mia', to: 'fluffy' } });
    const nested = recallGraph.nestNeighbours(walked.neighbours, ['fluffy']).bySeed.get('fluffy');
    const [graphEdge] = recallGraph.mapGraphNodes(nested, (d) => d)[0].edges;
    assert.equal(graphEdge.direction, 'outbound', 'the direction is relative to the stored row, not to the asked name');
    assert.deepEqual(graphEdge.storedAs, { label: 'owns', from: 'mia', to: 'fluffy' });
  });

  it('two rows walked in one window share an edge read only when they resolved alike', async () => {
    const narrowing = { edgeLabels: ['ownedBy'], direction: 'outbound' };
    const space = lookup.findSpace('shift');
    try {
      const [before, after] = await Promise.all(inStep.walkInStep([
        (reads) => seedWalk.traverseFromSeeds('shift', ['fluffy'], 1, 10, narrowing, undefined, reads),
        // Started second, after the schema changed: its walk resolves under the declaration, the first walk's did not.
        (reads) => { space.meta = structuredClone(DECLARED); return seedWalk.traverseFromSeeds('shift', ['fluffy'], 1, 10, narrowing, undefined, reads); },
      ], inStep.newRecordCache()));
      assert.deepEqual(before.neighbours.map(n => n._id), [], 'the walk resolved before the declaration read it');
      assert.deepEqual(after.neighbours.map(n => n._id), ['mia'], 'the walk resolved under the declaration was handed the other walk\'s read');
    } finally {
      delete space.meta;
    }
  });

  it('a walk resolves its labels once, before the hop loop: a schema that changes between hops does not change the walk\'s clauses (C1)', async () => {
    const narrowing = { edgeLabels: ['ownedBy'], direction: 'outbound' };
    const space = lookup.findSpace('flip');
    let reads = 0;
    // The schema is replaced after the first hop's read: a walk that resolves again per hop reads `zz owns c2` into the second.
    const flipping = { ...seedWalk.perSeedReads, edgesTouching: async (...args) => {
      const edges = await seedWalk.perSeedReads.edgesTouching(...args);
      if (++reads === 1) space.meta = structuredClone(DECLARED);
      return edges;
    } };
    try {
      const walked = await seedWalk.traverseFromSeeds('flip', ['c1'], 3, 10, narrowing, undefined, flipping);
      assert.ok(reads >= 3, `the walk made ${reads} edge read(s) over three hops`);
      assert.deepEqual(walked.neighbours.map(n => n._id).sort(), ['c2', 'c3', 'c4'], 'a hop read a clause its walk did not start with');
    } finally {
      delete space.meta;
    }
  });

  it('a recall with several seeds resolves the narrowing once per space, not once per seed (B2)', async () => {
    assert.equal(typeof frontier._resolutionsMade, 'function', 'frontier-query exposes no resolution counter');
    const rowGraphs = await import('../../server/dist/brain/row-graphs.js');
    const seeds = ['mia', 'fluffy', 'rex', 'tom', 'ann'].map(_id => ({ _id, spaceId: 'pets' }));
    const walker = rowGraphs.rowGraphWalker({ memberIds: ['pets'], maxDepth: 2, narrowing: { edgeLabels: ['owns'], direction: 'both' }, deadline: () => 60_000, seeds });
    const before = frontier._resolutionsMade();
    for (const [i, seed] of seeds.entries()) await walker(seed, i === 0);
    assert.equal(frontier._resolutionsMade() - before, 1, 'the narrowing was resolved again for a seed of the same space');
  });

  it('a walk sends the same commands with and without declarations: no extra round trip per hop, no read for a flag', async () => {
    const sent = async (spaceId) => {
      commands = [];
      counting = true;
      try { await walk([spaceId], 'mia', 'outbound', ['owns'], 2); } finally { counting = false; }
      return commands;
    };
    const declared = await sent('pets');
    const bare = await sent('bare');
    assert.ok(declared.filter(c => c === 'find:edges').length >= 2, `the walk read edges ${declared.filter(c => c === 'find:edges').length} time(s) over two hops`);
    assert.deepEqual(declared, bare, 'a space with declarations sends other commands than one without');
  });

  describe('explain: each branch of the resolved read is led by from or to (U6)', () => {
    /** Every IXSCAN's key pattern and every stage, from the winning plan at any depth. */
    const scansOf = (plan) => {
      const out = { keys: [], stages: [] };
      const visit = (node) => {
        if (!node || typeof node !== 'object') return;
        if (typeof node.stage === 'string') out.stages.push(node.stage);
        if (node.stage === 'IXSCAN') out.keys.push(node.keyPattern);
        for (const v of Object.values(node)) if (typeof v === 'object') visit(v);
      };
      visit(plan.queryPlanner.winningPlan);
      return out;
    };
    for (const [edgeLabels, direction, branches] of [
      [['ownedBy'], 'outbound', 2], [['owns'], 'inbound', 2], [['knows'], 'outbound', 2], [['knows'], 'both', 2],
      [['owns', 'ownedBy'], 'both', 2], [undefined, 'outbound', 2], [undefined, 'both', 2], [['likes'], 'outbound', 1],
    ]) {
      it(`${JSON.stringify(edgeLabels ?? 'every label')} ${direction}: ${branches} branch(es), each index-led`, async () => {
        const resolved = frontier.resolveNarrowing('pets', { edgeLabels, direction });
        assert.equal(resolved.clauses.length, branches);
        const query = frontier.frontierEdgeQuery('pets', ['fluffy', 'bo', 'n-1', 'm-2'], resolved);
        const plan = await mongo.col('pets_edges').find(query).explain('executionStats');
        const { keys, stages } = scansOf(plan);
        const shown = `${stages.join(' > ')} on ${JSON.stringify(keys)}`;
        assert.ok(!stages.includes('COLLSCAN'), `a branch scans the collection: ${shown}`);
        assert.ok(keys.length >= branches, `${keys.length} index scan(s) for ${branches} branch(es): ${shown}`);
        // The cost that matters: a branch led by the label alone would read every edge under it (300 noise rows here). U6 measured that the
        // planner leads each populated branch with `from` or `to`, and takes a label-led index only for a label with no rows, reading none.
        const { totalKeysExamined, totalDocsExamined } = plan.executionStats;
        assert.ok(totalDocsExamined <= 10 && totalKeysExamined <= 20,
          `the read examined ${totalKeysExamined} keys and ${totalDocsExamined} documents for a frontier of four: ${shown}`);
        for (const k of keys) {
          const lead = Object.keys(k)[0];
          if (lead !== 'from' && lead !== 'to') assert.equal(totalDocsExamined, 0, `a populated branch planned on ${JSON.stringify(k)}: ${shown}`);
        }
      });
    }
  });
});
