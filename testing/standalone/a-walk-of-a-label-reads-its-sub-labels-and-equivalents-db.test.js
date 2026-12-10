/**
 * A walk that asks an edge label reads the edges stored under the labels below it and the labels equivalent to it, from the same two index-led
 * clauses and at no extra database round trip (Q-778, bundle-278; design d and e, amendments A2, A3, A9; RDF Schema 1.1 rdfs:subPropertyOf,
 * OWL 2 RL prp-spo1, prp-eqp1 and prp-eqp2; the cost rule of D-75).
 *
 * ## What it prevents
 *
 * A space declares that `owns` is a kind of `relatedTo` (`subLabelOf`) and that `linkedTo` means `relatedTo` (`equivalentLabel`). An agent asking
 * for what Mia is `relatedTo` and a walk that reads the asked label literally finds nothing: the relationship is stored once, under `owns`, and the
 * agent concludes Mia relates to nothing. The read side resolves the asked labels once per member space (`resolveNarrowing`) into one `label: {$in}`
 * per side, and the reading of a label (itself, its equivalents, every sub-label of either, transitively) goes into that one list.
 *
 * ## What holds
 *
 * - Outbound, inbound and both: `relatedTo` finds the `owns` edge, the `holds` edge (two steps down), the `linkedTo` edge (an equivalent) and its
 *   own plain edge; an equivalent finds the rows of the label it is equivalent to and of its sub-labels; a sub-label never reads the parent's
 *   plain rows. An edge answers under its own stored label (A3).
 * - A symmetric parent reads a plain sub-label edge from its other end too (A2); the sub-label itself does not read from the other end.
 * - The parent's inverse name reads the sub-labels turned round; the parent asked beside its inverse name answers each row as stored, and the
 *   inverse name alone answers the parent's row under the inverse name with the stored row beside it and a sub-label's row under its own label (A3).
 * - A transitive parent walks its sub-labels to the depth cap, and says so.
 * - Recall's expansion reads the hierarchy, and answers the edge under its own stored label.
 * - Each side stays one clause, and a walk over a hierarchy sends the commands the same walk sends over the same graph stored under the one
 *   label in a space that declares nothing (the cost rule: the forgettable part, measured the way `an-inverse-label-is-read-from-both-ends-db` counts).
 *
 * ## Seen red
 *
 * Expected on 3794ee33b: no code reads `subLabelOf` or `equivalentLabel`, so a walk of `relatedTo` finds only the rows stored under `relatedTo`.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/a-walk-of-a-label-reads-its-sub-labels-and-equivalents-db.test.js   (after the schema and server builds)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';

const skip = await mongoSkipReason();
const SUITE = 'labelhierarchywalk';
const DB = `ythril_harness_${SUITE}`;

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-label-hierarchy-walk-'));
process.env['CONFIG_PATH'] = path.join(tmpDir, 'config.json');
process.env['DATA_ROOT'] = path.join(tmpDir, 'data');

/** `relatedTo` has the sub-label `owns` (which has `holds`) and the equivalent `linkedTo`; `friendOf` is symmetric; `manages` reads `managedBy`; `ancestorOf` is transitive. */
const DECLARED = Object.freeze({
  typeSchemas: {
    edge: {
      relatedTo: {}, owns: { subLabelOf: ['relatedTo'] }, holds: { subLabelOf: ['owns'] }, linkedTo: { equivalentLabel: ['relatedTo'] },
      friendOf: { symmetric: true }, bestFriendOf: { subLabelOf: ['friendOf'] },
      manages: { inverseOf: 'managedBy' }, leads: { subLabelOf: ['manages'] },
      ancestorOf: { transitive: true }, parentOf: { subLabelOf: ['ancestorOf'] },
    },
  },
});
const CHAIN = Array.from({ length: 12 }, (_, i) => `c${i}`);
const PEOPLE = ['mia', 'fluffy', 'cy', 'tom', 'rex', 'ann', 'bo', 'dee', 'eli', 'pia', 'lea', 'ned', 'a0', 'a1', 'a2'];

const entity = (spaceId, _id) => ({ _id, spaceId, name: _id, type: 'thing', tags: [] });
const edge = (spaceId, _id, from, label, to) => ({ _id, spaceId, from, to, label, tags: [], description: `${from} ${label} ${to}` });

/** The hierarchy space's graph; `ctl` holds the walk's chain a0, a1, a2 stored under the one label `relatedTo` and declares nothing. */
function hierEdges(s) {
  return [
    edge(s, `${s}-owns`, 'mia', 'owns', 'fluffy'), edge(s, `${s}-plain`, 'cy', 'relatedTo', 'mia'), edge(s, `${s}-holds`, 'tom', 'holds', 'rex'),
    edge(s, `${s}-linked`, 'ann', 'linkedTo', 'bo'), edge(s, `${s}-best`, 'dee', 'bestFriendOf', 'eli'),
    edge(s, `${s}-manages`, 'pia', 'manages', 'ned'), edge(s, `${s}-leads`, 'lea', 'leads', 'ned'),
    edge(s, `${s}-a01`, 'a0', 'owns', 'a1'), edge(s, `${s}-a12`, 'a1', 'holds', 'a2'),
    // Noise under the declared labels, so a branch planned on the label list-order compound would read hundreds of rows.
    ...Array.from({ length: 300 }, (_, i) => edge(s, `${s}-n-${i}`, `n-${i}`, i % 2 ? 'owns' : 'relatedTo', `m-${i}`)),
  ];
}

let mongo, frontier, traverse, seedWalk, recallGraph, callTool, ADMIN;
let counting = false;
let commands = [];

const ids = (nodes) => nodes.map(n => n._id).sort();
const lean = (e) => ({ from: e.from, label: e.label, to: e.to, ...(e.storedAs ? { storedAs: e.storedAs } : {}) });
const byKey = (a, b) => `${a.from} ${a.label} ${a.to}`.localeCompare(`${b.from} ${b.label} ${b.to}`);
const walk = (members, start, direction, edgeLabels, depth = 1) =>
  traverse.traverseGraph(members, start, direction, edgeLabels, depth, 100, false, false, false, true);
const row = (from, label, to, storedAs) => ({ from, label, to, ...(storedAs ? { storedAs } : {}) });

describe('a walk of a label reads its sub-labels and its equivalents', { skip }, () => {
  before(async () => {
    fs.writeFileSync(process.env['CONFIG_PATH'], JSON.stringify({
      instanceId: 'label-hierarchy-walk', instanceLabel: 'test', tokens: [], networks: [],
      spaces: [
        { id: 'hier', label: 'Hier', folders: [], meta: structuredClone(DECLARED) },
        { id: 'ctl', label: 'Ctl', folders: [] },
        { id: 'chain', label: 'Chain', folders: [], meta: structuredClone(DECLARED) },
      ],
    }, null, 2), { mode: 0o600 });
    mongo = await openTestMongo(SUITE, { query: '&monitorCommands=true' });
    (await import('../../server/dist/config/loader.js')).loadConfig();
    frontier = await import('../../server/dist/brain/frontier-query.js');
    traverse = await import('../../server/dist/brain/traverse-graph.js');
    seedWalk = await import('../../server/dist/brain/recall-seed-traversal.js');
    recallGraph = await import('../../server/dist/brain/recall-graph.js');
    ({ callTool } = await import('../../server/dist/mcp/call-tool.js'));
    const { SPACE_AREAS } = await import('../../server/dist/config/rights-shape.js');
    ADMIN = { instanceAdmin: true, createSpaces: true, perSpace: {}, floor: Object.fromEntries(SPACE_AREAS.map(a => [a, 'admin'])) };
    const indexes = await import('../../server/dist/spaces/space-indexes.js');
    const seed = async (spaceId, entityIds, edges) => {
      await mongo.col(`${spaceId}_entities`).insertMany(entityIds.map(id => entity(spaceId, id)));
      await mongo.col(`${spaceId}_edges`).insertMany(edges);
      // The indexes a space is built with: the plan a branch gets is theirs.
      for (const ix of indexes.SPACE_INDEXES.filter(i => i.part === 'edges')) await indexes.buildSpaceIndex(spaceId, ix);
    };
    await seed('hier', PEOPLE, hierEdges('hier'));
    await seed('ctl', PEOPLE, [edge('ctl', 'ctl-a01', 'a0', 'relatedTo', 'a1'), edge('ctl', 'ctl-a12', 'a1', 'relatedTo', 'a2'),
      ...hierEdges('ctl').filter(e => e._id.startsWith('ctl-n-')).map(e => ({ ...e, label: 'relatedTo' }))]);
    await seed('chain', CHAIN, CHAIN.slice(1).map((to, i) => edge('chain', `chain-p-${i}`, CHAIN[i], 'parentOf', to)));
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

  /** [start, direction, asked labels, the nodes answered (the start included), the edges answered, each under its own stored label]. */
  const RELATED = [
    ['mia', 'outbound', ['relatedTo'], ['fluffy', 'mia'], [row('mia', 'owns', 'fluffy')]],
    ['fluffy', 'inbound', ['relatedTo'], ['fluffy', 'mia'], [row('mia', 'owns', 'fluffy')]],
    ['rex', 'inbound', ['relatedTo'], ['rex', 'tom'], [row('tom', 'holds', 'rex')]],
    ['tom', 'outbound', ['relatedTo'], ['rex', 'tom'], [row('tom', 'holds', 'rex')]],
    ['mia', 'both', ['relatedTo'], ['cy', 'fluffy', 'mia'], [row('cy', 'relatedTo', 'mia'), row('mia', 'owns', 'fluffy')]],
    ['ann', 'outbound', ['relatedTo'], ['ann', 'bo'], [row('ann', 'linkedTo', 'bo')]],
    ['bo', 'inbound', ['relatedTo'], ['ann', 'bo'], [row('ann', 'linkedTo', 'bo')]],
    // An equivalent reads the rows of the label it is equivalent to and of that label's sub-labels.
    ['cy', 'outbound', ['linkedTo'], ['cy', 'mia'], [row('cy', 'relatedTo', 'mia')]],
    ['mia', 'outbound', ['linkedTo'], ['fluffy', 'mia'], [row('mia', 'owns', 'fluffy')]],
    ['tom', 'outbound', ['linkedTo'], ['rex', 'tom'], [row('tom', 'holds', 'rex')]],
    // A sub-label reads itself and what is below it, never the parent's plain rows.
    ['tom', 'outbound', ['owns'], ['rex', 'tom'], [row('tom', 'holds', 'rex')]],
    ['mia', 'both', ['owns'], ['fluffy', 'mia'], [row('mia', 'owns', 'fluffy')]],
    ['mia', 'both', ['holds'], ['mia'], []],
  ];
  for (const direction of ['outbound', 'inbound', 'both']) {
    it(`${direction}: relatedTo reads the sub-labels and the equivalent, a sub-label reads what is below it only, each edge under its stored label`, async () => {
      const wrong = [];
      const cases = RELATED.filter(c => c[1] === direction);
      assert.ok(cases.length > 0, `no case for ${direction}`);
      for (const [start, dir, labels, nodes, edges] of cases) {
        const got = await walk(['hier'], start, dir, labels);
        const gotEdges = got.edges.map(lean).sort(byKey);
        if (JSON.stringify(ids(got.nodes)) !== JSON.stringify(nodes) || JSON.stringify(gotEdges) !== JSON.stringify([...edges].sort(byKey))) {
          wrong.push(`${labels} ${dir} from ${start}: nodes ${JSON.stringify(ids(got.nodes))} edges ${JSON.stringify(gotEdges)}, expected nodes ${JSON.stringify(nodes)} edges ${JSON.stringify(edges)}`);
        }
      }
      assert.deepEqual(wrong, [], wrong.join('\n'));
    });
  }

  it('a symmetric parent reads a plain sub-label edge from its other end, in every direction; the sub-label itself does not (A2)', async () => {
    const wrong = [];
    for (const [start, direction, other] of [
      ['eli', 'outbound', 'dee'], ['dee', 'outbound', 'eli'], ['dee', 'inbound', 'eli'], ['eli', 'inbound', 'dee'], ['eli', 'both', 'dee'], ['dee', 'both', 'eli'],
    ]) {
      const got = await walk(['hier'], start, direction, ['friendOf']);
      const edges = got.edges.map(lean);
      if (JSON.stringify(ids(got.nodes)) !== JSON.stringify([start, other].sort())) wrong.push(`friendOf ${direction} from ${start} reads ${JSON.stringify(ids(got.nodes))}, not ${other}`);
      if (JSON.stringify(edges) !== JSON.stringify([row('dee', 'bestFriendOf', 'eli')])) wrong.push(`friendOf ${direction} from ${start} answers ${JSON.stringify(edges)}, not the stored row`);
    }
    // bestFriendOf(dee, eli) entails friendOf(eli, dee) and does not entail bestFriendOf(eli, dee): the sub-label is read one way.
    const turned = await walk(['hier'], 'eli', 'outbound', ['bestFriendOf']);
    if (JSON.stringify(ids(turned.nodes)) !== JSON.stringify(['eli'])) wrong.push(`bestFriendOf outbound from eli reads ${JSON.stringify(ids(turned.nodes))}: a sub-label of a symmetric label was read from its other end`);
    assert.deepEqual(wrong, [], wrong.join('\n'));
  });

  it('the inverse name of a parent reads the sub-labels turned round; the parent beside its inverse name answers each row as stored (A3)', async () => {
    const wrong = [];
    const inverseOnly = await walk(['hier'], 'ned', 'outbound', ['managedBy']);
    if (JSON.stringify(ids(inverseOnly.nodes)) !== JSON.stringify(['lea', 'ned', 'pia'])) wrong.push(`managedBy outbound from ned reads ${JSON.stringify(ids(inverseOnly.nodes))}`);
    const gotInverse = inverseOnly.edges.map(lean).sort(byKey);
    const expectedInverse = [row('lea', 'leads', 'ned'), row('ned', 'managedBy', 'pia', { label: 'manages', from: 'pia', to: 'ned' })];
    if (JSON.stringify(gotInverse) !== JSON.stringify(expectedInverse)) wrong.push(`managedBy outbound from ned answers ${JSON.stringify(gotInverse)}, expected ${JSON.stringify(expectedInverse)} (a sub-label's row answers under its own stored label)`);
    const inbound = await walk(['hier'], 'pia', 'inbound', ['managedBy']);
    if (JSON.stringify(ids(inbound.nodes)) !== JSON.stringify(['ned', 'pia'])) wrong.push(`managedBy inbound at pia reads ${JSON.stringify(ids(inbound.nodes))}`);
    for (const [start, direction, nodes, edges] of [
      ['ned', 'both', ['lea', 'ned', 'pia'], [row('lea', 'leads', 'ned'), row('pia', 'manages', 'ned')]],
      ['ned', 'outbound', ['lea', 'ned', 'pia'], [row('lea', 'leads', 'ned'), row('pia', 'manages', 'ned')]],
      ['pia', 'outbound', ['ned', 'pia'], [row('pia', 'manages', 'ned')]],
      ['lea', 'outbound', ['lea', 'ned'], [row('lea', 'leads', 'ned')]],
    ]) {
      const got = await walk(['hier'], start, direction, ['manages', 'managedBy']);
      const gotEdges = got.edges.map(lean).sort(byKey);
      if (JSON.stringify(ids(got.nodes)) !== JSON.stringify(nodes) || JSON.stringify(gotEdges) !== JSON.stringify(edges)) {
        wrong.push(`manages + managedBy ${direction} from ${start}: nodes ${JSON.stringify(ids(got.nodes))} edges ${JSON.stringify(gotEdges)}, expected nodes ${JSON.stringify(nodes)} edges ${JSON.stringify(edges)}`);
      }
    }
    assert.deepEqual(wrong, [], wrong.join('\n'));
  });

  it('a transitive parent walks its sub-labels to the depth cap, and says so', async () => {
    const caller = { rights: ADMIN, ip: '127.0.0.1', authMethod: 'pat', oidcSubject: null, transport: 'mcp', tokenId: 't', tokenLabel: 't' };
    const out = await callTool({ name: 'graph_traverse', args: { space: 'chain', includeChrono: false, startId: 'c0', edgeLabels: ['ancestorOf'] }, caller });
    const text = (out.result.content ?? []).map(c => c.text ?? '').join('\n');
    assert.notEqual(out.result.isError, true, `graph_traverse refused: ${text.slice(0, 400)}`);
    const body = out.result.structuredContent ?? {};
    const got = (body.nodes ?? []).map(n => n.id ?? n._id).sort();
    assert.deepEqual(got, CHAIN.slice(0, 11).sort(), 'a chain stored under a sub-label of a transitive label did not walk to the cap');
    assert.equal(body.transitiveDepth, true, 'the widened depth is not said');
  });

  it('recall\'s expansion reads the hierarchy and answers the edge under its stored label', async () => {
    const walked = await seedWalk.traverseFromSeeds('hier', ['mia'], 1, 10, { edgeLabels: ['relatedTo'], direction: 'outbound' });
    assert.deepEqual(walked.neighbours.map(n => n._id), ['fluffy'], 'recall\'s expansion does not read the sub-label of the asked label');
    const [hop] = walked.neighbours[0].edges;
    assert.deepEqual(lean(hop), row('mia', 'owns', 'fluffy'));
    const nested = recallGraph.nestNeighbours(walked.neighbours, ['mia']).bySeed.get('mia');
    const [graphEdge] = recallGraph.mapGraphNodes(nested, (d) => d)[0].edges;
    assert.equal(graphEdge.label, 'owns', 'the edge was not answered under its own stored label');
    assert.equal(graphEdge.direction, 'outbound');
    const equivalent = await seedWalk.traverseFromSeeds('hier', ['ann'], 1, 10, { edgeLabels: ['relatedTo'], direction: 'outbound' });
    assert.deepEqual(equivalent.neighbours.map(n => n._id), ['bo'], 'recall\'s expansion does not read the equivalent of the asked label');
  });

  describe('the cost rule: one clause per side, the commands of the same graph under one label', () => {
    it('each side is one clause whose label list is the reading of the asked labels', () => {
      const reading = ['holds', 'linkedTo', 'owns', 'relatedTo'];
      for (const [direction, sides] of [['outbound', ['from']], ['inbound', ['to']], ['both', ['from', 'to']]]) {
        const resolved = frontier.resolveNarrowing('hier', { edgeLabels: ['relatedTo'], direction });
        assert.deepEqual(resolved.clauses.map(c => c.side), sides, `relatedTo ${direction}: clauses ${JSON.stringify(resolved.clauses)}`);
        for (const c of resolved.clauses) assert.deepEqual([...(c.labels ?? [])].sort(), reading, `relatedTo ${direction}: the ${c.side} clause reads ${JSON.stringify(c.labels)}`);
      }
      // Two asked labels share the one list, and a label read twice is read once.
      const both = frontier.resolveNarrowing('hier', { edgeLabels: ['relatedTo', 'owns'], direction: 'outbound' });
      assert.equal(both.clauses.length, 1);
      assert.deepEqual([...(both.clauses[0].labels ?? [])].sort(), reading);
    });

    it('a walk over a hierarchy sends the same commands as the same graph stored under the one label in a space that declares nothing', async () => {
      const sent = async (spaceId, direction) => {
        commands = [];
        counting = true;
        try { return { got: await walk([spaceId], 'a0', direction, ['relatedTo'], 2), commands }; } finally { counting = false; }
      };
      for (const direction of ['outbound', 'both']) {
        const declared = await sent('hier', direction);
        const control = await sent('ctl', direction);
        assert.deepEqual(ids(declared.got.nodes), ['a0', 'a1', 'a2'], `relatedTo ${direction} over two hops does not reach the chain stored under owns and holds`);
        assert.ok(declared.commands.filter(c => c === 'find:edges').length >= 2, `the walk read edges ${declared.commands.filter(c => c === 'find:edges').length} time(s) over two hops`);
        assert.deepEqual(declared.commands, control.commands, `${direction}: a space with a label hierarchy sends other commands than the same graph under one label`);
      }
    });
  });
});
