/**
 * A walk, recall's expansion and `filter` answer only the edges whose period holds at a moment or overlaps a window (Q-878, bundle-325 row A2;
 * design D-80 b2; owner decision D-85).
 *
 * ## The rule
 *
 * An edge holds over `[validFrom, validUntil)`, an absent bound open (Q-877). A read asks:
 *
 * - `asOf: t` — the edges holding at `t`: `validFrom` absent or `<= t`, `validUntil` absent or `> t`;
 * - `validBetween: [a, b]` — the edges whose period overlaps the window `[a, b)`; each bound read as an edge's own is (`"2025"` as an end is the
 *   whole of 2025);
 * - `validity: 'any'` (walks only) — every edge, whatever its period.
 *
 * `graph_traverse` (and `POST /api/brain/spaces/:spaceId/traverse`) and recall's expansion (`traverse`, on `recall` and `POST /api/brain/recall`)
 * that name no moment read as of NOW (D-85): a walk does not answer a past employer as a current one. `filter` stays literal: with no moment it
 * answers every edge, and `asOf`/`validBetween` apply only to `edges` — sent on another collection they are refused naming it.
 *
 * ## The fixture
 *
 * Ada `works_at` Acme over `[2020, 2023)`, `works_at` Beta from 2023 on (open end), `lived_in` Gamma until 2019 (open start), `knows` Bob (no period).
 *
 * ## What else is held, because each is a place to forget
 *
 * - Every door: MCP, the tool route (`POST /api/<tool>`) and the named REST route, for the walk and for recall; MCP and the tool route for `filter`.
 * - The in-memory mirror (`edgeTouchesFrontier`, which the batched recall rows filter their share with) answers what the database predicate
 *   (`frontierEdgeQuery`) answers, for each moment and window, on the same rows.
 * - A walk with `asOf` sends the same number of `find` commands on `edges` as one with `validity: 'any'`: the period rides inside the hop's read.
 * - A moment that is no instant, two moments at once, `validity: 'any'` beside a moment, and a window out of order are refused, naming the field.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), with vector search, then
 *      node --test testing/standalone/a-walk-reads-the-edges-valid-at-its-moment-db.test.js   (after the schema and server builds)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { waitUntilServing } from './_vector-harness.mjs';
import { openToolDoor } from './_tool-door.mjs';
import { listenOnLoopback } from '../_shared/local-server.mjs';

const skip = await mongoSkipReason();
const DIMS = 32;
process.env['EMBEDDING_DIMENSIONS'] = String(DIMS);
for (const k of ['SKIP_GLOBAL_RATE_LIMIT', 'SKIP_AUTH_RATE_LIMIT']) process.env[k] = 'true';
delete process.env['YTHRIL_HYBRID_SEARCH'];

const S = 'q878asof';
const AXIS = Array.from({ length: DIMS }, (_, i) => (i === 0 ? 1 : 0));

/** A constant vector: every query is as near Ada as anything, and only Ada is embedded, so Ada is the one match. */
async function startEmbedder() {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      const input = JSON.parse(body || '{}').input;
      const texts = Array.isArray(input) ? input : [input];
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: texts.map((_, index) => ({ index, embedding: AXIS })) }));
    });
  });
  const { url, close } = await listenOnLoopback(server);
  process.env['EMBEDDING_URL'] = url;
  return { close };
}

const ID = { Ada: randomUUID(), Acme: randomUUID(), Beta: randomUUID(), Gamma: randomUUID(), Bob: randomUUID() };
const NAME_OF = Object.fromEntries(Object.entries(ID).map(([n, id]) => [id, n]));
/** The edges from Ada, as a caller writes them. */
const EDGES = [
  { to: 'Acme', label: 'works_at', validFrom: '2020', validUntil: '2023-01-01T00:00:00Z' },
  { to: 'Beta', label: 'works_at', validFrom: '2023' },
  { to: 'Gamma', label: 'lived_in', validUntil: '2018' },
  { to: 'Bob', label: 'knows' },
];

/**
 * Each ask, the neighbours of Ada it answers (by name, sorted), and whether `filter` takes it. The walk's default (no moment) is now, which is
 * after 2023 on any machine that runs this.
 */
const ASKS = [
  ['asOf 2021', { asOf: '2021' }, ['Acme', 'Bob']],
  ['asOf 2024', { asOf: '2024' }, ['Beta', 'Bob']],
  ['asOf at the instant Acme ends and Beta starts', { asOf: '2023-01-01T00:00:00Z' }, ['Beta', 'Bob']],
  ['asOf 2017-06 (Gamma\'s open start)', { asOf: '2017-06' }, ['Bob', 'Gamma']],
  ['the window [2024, 2025]', { validBetween: ['2024', '2025'] }, ['Beta', 'Bob']],
  ['the window [2018, 2020]', { validBetween: ['2018', '2020'] }, ['Acme', 'Bob', 'Gamma']],
  ['the window [2019-01-01, 2020-01-01) (both ends exclusive of a touching period)', { validBetween: ['2019-01-01T00:00:00Z', '2020-01-01T00:00:00Z'] }, ['Bob']],
];
const ANY = ['Acme', 'Beta', 'Bob', 'Gamma'];
const NOW = ['Beta', 'Bob'];

let door, embedder, searchRouter, frontier, walkReads;

/** One answer, the same three things whichever door gave it. */
const answered = (r) => ({ failed: r.failed, error: r.error, body: r.body });
async function viaTool(transport, tool, args) {
  const r = await door.call(tool, { space: S, ...args }, { transport });
  const failed = r.result.isError === true;
  return { failed, error: failed ? r.text : '', body: failed ? {} : (r.structured ?? JSON.parse(r.text)) };
}
async function viaRoute(routePath, params, body) {
  const r = await door.request(door.routeHandler(searchRouter, 'post', routePath), { params, body });
  const failed = r.status >= 400;
  return { failed, error: failed ? JSON.stringify(r.body) : '', body: r.body ?? {} };
}

/** The walk's doors: MCP `graph_traverse`, `POST /api/graph_traverse` and `POST /api/brain/spaces/:spaceId/traverse`. */
const WALK_DOORS = {
  mcp: (args) => viaTool('mcp', 'graph_traverse', args),
  tool: (args) => viaTool('rest', 'graph_traverse', args),
  route: (args) => viaRoute('/spaces/:spaceId/traverse', { spaceId: S }, args),
};
/** Recall's doors: MCP `recall`, `POST /api/recall` and `POST /api/brain/recall`. */
const RECALL_DOORS = {
  mcp: (args) => viaTool('mcp', 'recall', args),
  tool: (args) => viaTool('rest', 'recall', args),
  route: (args) => viaRoute('/recall', {}, { space: S, ...args }),
};
/** `filter`'s doors: MCP and `POST /api/filter` (its REST door). */
const FILTER_DOORS = {
  mcp: (args) => viaTool('mcp', 'filter', args),
  tool: (args) => viaTool('rest', 'filter', args),
};

const sorted = (names) => [...names].sort();
const walkArgs = (ask) => ({ startId: ID.Ada, direction: 'outbound', maxDepth: 1, includeChrono: false, ...ask });
/** The neighbours of Ada a walk reached, by name. */
const walked = (body) => sorted((body.nodes ?? []).map(n => NAME_OF[n.id ?? n._id]).filter(n => n && n !== 'Ada'));
const recallArgs = (traverse) => ({ query: 'ada', topK: 10, types: ['entity'], traverse });
/** The neighbours recall's expansion nested under Ada, by name. */
const expanded = (body) => {
  const under = (hops) => (hops ?? []).flatMap(h => [h.node, ...under(h._graph)]);
  const ada = (body.results ?? []).find(r => String(r.record?._id) === ID.Ada);
  return ada ? sorted(under(ada._graph).map(n => NAME_OF[String(n?._id)]).filter(Boolean)) : null;
};
const filtered = (body) => sorted((body.results ?? []).map(e => NAME_OF[e.to]).filter(Boolean));

describe('a walk, recall\'s expansion and filter read the edges valid at their moment (Q-878)', { skip }, () => {
  before(async () => {
    embedder = await startEmbedder();
    door = await openToolDoor({ suite: 'q878asof', monitorCommands: true, spaces: [{ id: S, label: S, folders: [], meta: {}, completeLinkage: true }] });
    ({ searchRouter } = await import('../../server/dist/api/brain/search.js'));
    frontier = await import('../../server/dist/brain/frontier-query.js');
    walkReads = await import('../../server/dist/brain/walk-reads.js');
    const model = (await import('../../server/dist/config/loader.js')).getEmbeddingConfig().model;
    const at = new Date(Date.now() - 3_600_000).toISOString();
    await door.coll(S, 'entities').insertMany(Object.entries(ID).map(([name, _id], i) => ({
      _id, spaceId: S, name, type: 'thing', tags: [], createdAt: at, updatedAt: at, seq: i + 1, pos: i + 1, posAtSeq: i + 1,
      ...(name === 'Ada' ? { matchedText: name, embedding: AXIS, embeddingModel: model } : {}),
    })));
    for (const e of EDGES) {
      const { to, ...rest } = e;
      const r = await door.call('save_edge', { space: S, from: ID.Ada, to: ID[to], ...rest });
      assert.ok(!r.result.isError, `seeding Ada ${e.label} ${to}: ${r.text}`);
    }
    const presence = await import('../../server/dist/spaces/search-index-presence.js');
    await presence.reconcileSpaceSearchIndexes(S, { waitForReady: true });
    await waitUntilServing(door.mongo, `${S}_entities`, `${S}_entities_embedding`, { dims: DIMS, n: 1 });
    await (await import('../../server/dist/db/mongo.js')).checkVectorSearchAvailability();
  });

  after(async () => {
    await door?.close();
    await embedder?.close();
  });

  it('the fixture holds each period as stored (the premise every case reads)', async () => {
    const rows = await door.coll(S, 'edges').find({ from: ID.Ada }).toArray();
    const held = Object.fromEntries(rows.map(r => [NAME_OF[r.to], [r.validFrom ?? null, r.validUntil ?? null]]));
    assert.deepEqual(held, {
      Acme: ['2020-01-01T00:00:00.000Z', '2023-01-01T00:00:00.000Z'],
      Beta: ['2023-01-01T00:00:00.000Z', null],
      Gamma: [null, '2019-01-01T00:00:00.000Z'],
      Bob: [null, null],
    });
  });

  describe('graph_traverse, on every door', () => {
    for (const [which, walk] of Object.entries(WALK_DOORS)) {
      it(`answers the neighbours valid at each moment and in each window (${which})`, async () => {
        const wrong = [];
        for (const [why, ask, expected] of ASKS) {
          const got = answered(await walk(walkArgs(ask)));
          if (got.failed) { wrong.push(`${why}: refused: ${got.error.slice(0, 300)}`); continue; }
          if (JSON.stringify(walked(got.body)) !== JSON.stringify(expected)) wrong.push(`${why}: reached ${JSON.stringify(walked(got.body))}, not ${JSON.stringify(expected)}`);
        }
        assert.deepEqual(wrong, [], wrong.join('\n'));
      });

      it(`with no moment reads as of now and hides the ended employment; validity 'any' answers every period (D-85) (${which})`, async () => {
        const now = answered(await walk(walkArgs({})));
        assert.equal(now.failed, false, now.error);
        assert.deepEqual(walked(now.body), NOW, 'a walk that names no moment answered an edge whose period has ended (or one not begun)');
        const any = answered(await walk(walkArgs({ validity: 'any' })));
        assert.equal(any.failed, false, any.error);
        assert.deepEqual(walked(any.body), ANY, "validity: 'any' did not answer every period");
      });
    }
  });

  describe('recall\'s expansion, on every door', () => {
    for (const [which, recall] of Object.entries(RECALL_DOORS)) {
      it(`expands only the neighbours valid at each moment and in each window (${which})`, async () => {
        const wrong = [];
        for (const [why, ask, expected] of ASKS) {
          const got = answered(await recall(recallArgs({ depth: 1, direction: 'outbound', ...ask })));
          if (got.failed) { wrong.push(`${why}: refused: ${got.error.slice(0, 300)}`); continue; }
          const names = expanded(got.body);
          if (JSON.stringify(names) !== JSON.stringify(expected)) wrong.push(`${why}: expanded ${JSON.stringify(names)}, not ${JSON.stringify(expected)}`);
        }
        assert.deepEqual(wrong, [], wrong.join('\n'));
      });

      it(`with no moment expands as of now, the number form too; validity 'any' expands every period (D-85) (${which})`, async () => {
        for (const traverse of [1, { depth: 1 }]) {
          const now = answered(await recall(recallArgs(traverse)));
          assert.equal(now.failed, false, now.error);
          assert.deepEqual(expanded(now.body), NOW, `traverse ${JSON.stringify(traverse)} with no moment expanded an edge whose period has ended`);
        }
        const any = answered(await recall(recallArgs({ depth: 1, validity: 'any' })));
        assert.equal(any.failed, false, any.error);
        assert.deepEqual(expanded(any.body), ANY, "validity: 'any' did not expand every period");
      });
    }
  });

  describe('filter, on both doors', () => {
    for (const [which, filter] of Object.entries(FILTER_DOORS)) {
      it(`on edges: no moment answers every edge (literal); asOf and validBetween answer the edges valid then (${which})`, async () => {
        const all = answered(await filter({ collection: 'edges', filter: { from: ID.Ada } }));
        assert.equal(all.failed, false, all.error);
        assert.deepEqual(filtered(all.body), ANY, 'filter with no moment left an edge out: filter has no default moment');
        const wrong = [];
        for (const [why, ask, expected] of ASKS) {
          const got = answered(await filter({ collection: 'edges', filter: { from: ID.Ada }, ...ask }));
          if (got.failed) { wrong.push(`${why}: refused: ${got.error.slice(0, 300)}`); continue; }
          if (JSON.stringify(filtered(got.body)) !== JSON.stringify(expected)) wrong.push(`${why}: answered ${JSON.stringify(filtered(got.body))}, not ${JSON.stringify(expected)}`);
          if (got.body.total !== expected.length) wrong.push(`${why}: total ${got.body.total}, not ${expected.length} (the count reads another predicate than the rows)`);
        }
        assert.deepEqual(wrong, [], wrong.join('\n'));
      });

      it(`asOf and validBetween on any other collection are refused naming it (${which})`, async () => {
        const wrong = [];
        for (const coll of ['entities', 'facts', 'chrono', 'files', 'links']) {
          for (const ask of [{ asOf: '2021' }, { validBetween: ['2020', '2021'] }]) {
            const field = Object.keys(ask)[0];
            const got = answered(await filter({ collection: coll, ...ask }));
            if (!got.failed) { wrong.push(`${coll} ${field}: answered, not refused`); continue; }
            if (/additional propert|unknown field|unexpected property/i.test(got.error)) { wrong.push(`${coll} ${field}: refused as an unknown parameter: ${got.error.slice(0, 240)}`); continue; }
            if (!got.error.includes(`'${coll}'`) || !got.error.includes(field)) wrong.push(`${coll} ${field}: the refusal names neither the collection nor the field: ${got.error.slice(0, 240)}`);
          }
        }
        assert.deepEqual(wrong, [], wrong.join('\n'));
      });
    }
  });

  it('a moment that cannot be read is refused naming its field, on every door of every read', async () => {
    const BAD = [
      ['asOf that is no instant', { asOf: 'last spring' }, ['asOf']],
      ['asOf beside validBetween', { asOf: '2021', validBetween: ['2020', '2022'] }, ['asOf', 'validBetween']],
      ['a window out of order', { validBetween: ['2025', '2024'] }, ['validBetween']],
      ['a window of one bound', { validBetween: ['2025'] }, ['validBetween']],
    ];
    const WALK_ONLY = [['validity any beside asOf', { validity: 'any', asOf: '2021' }, ['validity', 'asOf']]];
    const wrong = [];
    const judge = (where, got, fields) => {
      if (!got.failed) { wrong.push(`${where}: answered, not refused`); return; }
      // Refused for what the value says, not because the door does not know the parameter (which would name it too).
      if (/unknown field|additional propert|unexpected property/i.test(got.error)) { wrong.push(`${where}: refused as an unknown parameter: ${got.error.slice(0, 240)}`); return; }
      const missing = fields.filter(f => !got.error.includes(f));
      if (missing.length > 0) wrong.push(`${where}: the refusal does not name ${missing.join(', ')}: ${got.error.slice(0, 240)}`);
    };
    for (const [why, ask, fields] of [...BAD, ...WALK_ONLY]) {
      for (const [which, walk] of Object.entries(WALK_DOORS)) judge(`graph_traverse ${which}, ${why}`, answered(await walk(walkArgs(ask))), fields);
      for (const [which, recall] of Object.entries(RECALL_DOORS)) judge(`recall ${which}, ${why}`, answered(await recall(recallArgs({ depth: 1, ...ask }))), fields);
    }
    for (const [why, ask, fields] of BAD) {
      for (const [which, filter] of Object.entries(FILTER_DOORS)) judge(`filter ${which}, ${why}`, answered(await filter({ collection: 'edges', ...ask })), fields);
    }
    assert.deepEqual(wrong, [], wrong.join('\n'));
  });

  describe('the answer says which moment it read, so a page of it can be asked at the same one', () => {
    // A walk that names no moment reads as of now. Paging it (`skip`) is another call, so without the instant in the answer the next page
    // would read at a later now and skip or repeat a node with no signal.
    const FORM = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
    const SIMILAR_DOORS = {
      mcp: (args) => viaTool('mcp', 'similar', args),
      tool: (args) => viaTool('rest', 'similar', args),
      route: (args) => viaRoute('/similar', {}, { space: S, ...args }),
    };
    const similarArgs = (traverse) => ({ space: S, entryId: ID.Ada, entryType: 'entity', topK: 5, traverse });
    /** The instant a no-moment call read at lies between the clock before and after the call, and is in the stored form. */
    const readNow = (text, before, after, where) => {
      assert.match(String(text), FORM, `${where}: the answer carries no instant in the stored form: ${JSON.stringify(text)}`);
      const t = Date.parse(text);
      assert.ok(t >= before && t <= after, `${where}: ${text} is not the moment of the call`);
    };

    for (const [which, walk] of Object.entries(WALK_DOORS)) {
      it(`graph_traverse answers the instant it read, and sent back as asOf it answers the same set (${which})`, async () => {
        const before = Date.now();
        const now = answered(await walk(walkArgs({})));
        const after = Date.now();
        assert.equal(now.failed, false, now.error);
        readNow(now.body.asOf, before, after, `no moment, ${which}`);
        const again = answered(await walk(walkArgs({ asOf: now.body.asOf })));
        assert.equal(again.failed, false, again.error);
        assert.deepEqual(walked(again.body), walked(now.body), 'the echoed instant, sent back, answered another set');
        assert.equal(again.body.asOf, now.body.asOf, 'a named moment is echoed as it was read');
        const named = answered(await walk(walkArgs({ asOf: '2021' })));
        assert.equal(named.body.asOf, '2021-01-01T00:00:00.000Z', 'a named date is echoed as the instant it was read as');
        const window = answered(await walk(walkArgs({ validBetween: ['2024', '2025'] })));
        assert.deepEqual(window.body.validBetween, ['2024-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'], 'a window is echoed in the stored form, its end read as an end');
        assert.equal(window.body.asOf, undefined, 'a window answer claims a moment it did not read at');
        const any = answered(await walk(walkArgs({ validity: 'any' })));
        assert.equal(any.body.asOf, undefined, "validity 'any' reads no moment and claims none");
        assert.equal(any.body.validBetween, undefined);
      });
    }

    for (const [which, recall] of Object.entries(RECALL_DOORS)) {
      it(`recall's traverse keeps its echo (a number for a bare depth) and the instant it read is traverseAsOf, which sent back expands the same set (${which})`, async () => {
        for (const traverse of [1, { depth: 1 }]) {
          const before = Date.now();
          const now = answered(await recall(recallArgs(traverse)));
          const after = Date.now();
          assert.equal(now.failed, false, now.error);
          assert.strictEqual(now.body.traverse, 1, `traverse ${JSON.stringify(traverse)} must echo the number it always did, not ${JSON.stringify(now.body.traverse)}`);
          readNow(now.body.traverseAsOf, before, after, `traverse ${JSON.stringify(traverse)}, ${which}`);
          assert.equal(now.body.traverseValidBetween, undefined);
          const again = answered(await recall(recallArgs({ depth: 1, asOf: now.body.traverseAsOf })));
          assert.equal(again.failed, false, again.error);
          assert.deepEqual(expanded(again.body), expanded(now.body), 'the echoed instant, sent back, expanded another set');
          assert.equal(again.body.traverseAsOf, now.body.traverseAsOf);
        }
        const named = answered(await recall(recallArgs({ depth: 1, asOf: '2021' })));
        assert.equal(named.body.traverseAsOf, '2021-01-01T00:00:00.000Z');
        assert.deepEqual(named.body.traverse, { depth: 1, asOf: '2021-01-01T00:00:00.000Z' }, 'a moment asked is a narrowing and echoes as the object, as before');
        const window = answered(await recall(recallArgs({ depth: 1, validBetween: ['2024', '2025'] })));
        assert.deepEqual(window.body.traverseValidBetween, ['2024-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z']);
        assert.equal(window.body.traverseAsOf, undefined);
        const any = answered(await recall(recallArgs({ depth: 1, validity: 'any' })));
        assert.equal(any.body.traverseAsOf, undefined, "validity 'any' reads no moment and claims none");
        assert.equal(any.body.traverseValidBetween, undefined);
        assert.deepEqual(any.body.traverse, { depth: 1, validity: 'any' });
        const none = answered(await recall(recallArgs(0)));
        assert.equal(none.body.traverseAsOf, undefined, 'a walk of nothing read no moment');
      });
    }

    for (const [which, similar] of Object.entries(SIMILAR_DOORS)) {
      it(`similar answers the instant it read as traverseAsOf, as recall does, and adds no traverse key (${which})`, async () => {
        const before = Date.now();
        const now = answered(await similar(similarArgs(1)));
        const after = Date.now();
        assert.equal(now.failed, false, now.error);
        readNow(now.body.traverseAsOf, before, after, `similar ${which}`);
        assert.equal(now.body.traverse, undefined, 'similar never echoed traverse; the moment is the only addition');
        const named = answered(await similar(similarArgs({ depth: 1, asOf: '2021' })));
        assert.equal(named.failed, false, named.error);
        assert.equal(named.body.traverseAsOf, '2021-01-01T00:00:00.000Z');
        const window = answered(await similar(similarArgs({ depth: 1, validBetween: ['2024', '2025'] })));
        assert.deepEqual(window.body.traverseValidBetween, ['2024-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z']);
        assert.equal(window.body.traverseAsOf, undefined);
        const plain = answered(await similar(similarArgs(0)));
        assert.equal(plain.failed, false, plain.error);
        assert.equal(plain.body.traverseAsOf, undefined, 'a call that walks nothing read no moment and says none');
      });
    }
  });

  it('the in-memory mirror answers what the database predicate answers, for every moment and window', async () => {
    const frontierSet = new Set([ID.Ada]);
    const rows = await door.coll(S, 'edges').find({ from: ID.Ada }).toArray();
    const asks = [
      [{ asOf: '2021-01-01T00:00:00.000Z' }, ['Acme', 'Bob']],
      [{ asOf: '2023-01-01T00:00:00.000Z' }, ['Beta', 'Bob']],
      [{ asOf: '2020-01-01T00:00:00.000Z' }, ['Acme', 'Bob']],
      [{ asOf: '2018-12-31T23:59:59.999Z' }, ['Bob', 'Gamma']],
      [{ between: ['2019-01-01T00:00:00.000Z', '2020-01-01T00:00:00.000Z'] }, ['Bob']],
      [{ between: ['2018-06-01T00:00:00.000Z', '2020-06-01T00:00:00.000Z'] }, ['Acme', 'Bob', 'Gamma']],
      [{ between: ['2022-12-31T00:00:00.000Z', '2023-01-02T00:00:00.000Z'] }, ['Acme', 'Beta', 'Bob']],
      [null, ANY],
    ];
    const wrong = [];
    for (const [at, expected] of asks) {
      const resolved = frontier.resolveNarrowing(S, { direction: 'outbound', at });
      const read = sorted((await door.coll(S, 'edges').find(frontier.frontierEdgeQuery(S, [ID.Ada], resolved)).toArray()).map(e => NAME_OF[e.to]));
      const mirrored = sorted(rows.filter(e => walkReads.edgeTouchesFrontier(e, frontierSet, resolved)).map(e => NAME_OF[e.to]));
      if (JSON.stringify(read) !== JSON.stringify(expected)) wrong.push(`${JSON.stringify(at)}: the database read ${JSON.stringify(read)}, not ${JSON.stringify(expected)}`);
      if (JSON.stringify(mirrored) !== JSON.stringify(expected)) wrong.push(`${JSON.stringify(at)}: the in-memory mirror kept ${JSON.stringify(mirrored)}, not ${JSON.stringify(expected)}`);
    }
    assert.deepEqual(wrong, [], wrong.join('\n'));
  });

  it('a walk with asOf sends as many finds on edges per hop as one with validity any (the period rides inside the hop\'s read)', async () => {
    const finds = async (ask) => {
      let got;
      const commands = await door.commandsDuring(async () => { got = await viaTool('mcp', 'graph_traverse', walkArgs({ ...ask, maxDepth: 3 })); });
      assert.equal(got.failed, false, got.error);
      return { reached: walked(got.body), edgeFinds: commands.filter(c => c.startsWith('find ') && c.endsWith('_edges')).length };
    };
    const any = await finds({ validity: 'any' });
    const asOf = await finds({ asOf: '2021' });
    assert.deepEqual(asOf.reached, ['Acme', 'Bob'], 'the walk with asOf did not narrow, so the count compares nothing');
    assert.ok(any.edgeFinds >= 1, 'the walk read no edges');
    assert.equal(asOf.edgeFinds, any.edgeFinds, `asOf sent ${asOf.edgeFinds} edge finds where validity any sent ${any.edgeFinds}`);
  });
});
