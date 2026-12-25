/**
 * A search counts once, in each space it read, whichever door it came through, and a space is answered only by its own hit (Q-1214).
 *
 * ## What was wrong
 *
 * The usage figures of a space (`GET /api/brain/spaces/:id/activity`) were counted by the audit middleware alone, from the space in the
 * request's ADDRESS. Since 5.0 a search names its space in the body, so no search was counted on any door, and a call through MCP or
 * `POST /api/<tool>` was never counted at all. A space searched all day showed 0 recalls.
 *
 * ## The rule
 *
 * One finished call that was let in is one call in every space it read.
 *  - A space the call NAMED is answered when the search found something there, also when the list was cut before it reached that hit: a view of
 *    many members with a short list would otherwise show members unanswered that hold the answer.
 *  - A search that named NO space, by a token that reaches several, counts only where a record is in the answer: an agent that never names a
 *    space must not raise every space with each question.
 *  - A `filter` that lists a collection, or fetches by what identifies a record or an end of a relation, is a read. The web client loads its
 *    pages that way, and opening a page is not a question.
 *
 * ## How it is driven
 *
 * The real application behind a loopback server, real tokens, `POST /mcp` as a client sends it. The embedding endpoint is a stub, and the
 * three records with vectors are put in place once, behind indexes that production's own code builds and that serve them before a case runs.
 * The address rule counts when the response has ended, which a client may see first: each case therefore sends a control read of a space of its
 * own and waits until THAT is counted, so everything sent before it has been counted too.
 *
 * Run: a Mongo the harness accepts, `npm run build:server`, then
 *      node --test --test-timeout=120000 testing/standalone/every-search-counts-in-the-spaces-it-read-db.test.js
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openPushDoor } from './_push-door.mjs';
import { openViewDoors } from './_view-doors.mjs';
import { startStubEmbedder, queryAxis, unitAt, cosineScoreAt, createSpaceCollections, waitUntilServing } from './_vector-harness.mjs';
import { waitFor } from '../_shared/wait-for.mjs';

const skip = await mongoSkipReason();
const DIMS = 8;
const FULL = 'uc-full';
const EMPTY = 'uc-empty';
const FAR = 'uc-far';
const CONTROL = 'uc-control';
const id = (n) => `aaaaaaaa-0000-4000-8000-00000000000${n}`;
const [NEAR, NEXT, EDGE, DISTANT] = [1, 2, 3, 4].map(id);
const NEAREST_DEG = 10;

let d, stub, activity, maintenance, all, one, control;

/** What was counted since the last drain, as `{ 'space/class': { n, answered } }`: only what is there, so a count nobody expected fails too. */
const counted = () => Object.fromEntries(activity.peekSpaceActivity().filter(r => r.space !== CONTROL)
  .map(r => [`${r.space}/${r.cls}`, { n: r.totals.n, answered: r.totals.answered }]));
const totalsOf = (space, cls) => activity.peekSpaceActivity().find(r => r.space === space && r.cls === cls)?.totals;
async function settled() {
  const a = await d.rest(control.key, 'GET', `/api/brain/spaces/${CONTROL}/stats`);
  assert.equal(a.status, 200, `fixture check: the control read was answered ${a.status}`);
  await waitFor(() => totalsOf(CONTROL, 'read') !== undefined, 5_000, 5, undefined, { what: 'the control read to be counted' });
}

/** The ways a client reaches one search tool over REST; `classic` is the route from before the tool doors, where it exists. */
const DOORS = {
  recall: { classic: '/api/brain/recall', tool: '/api/recall' },
  similar: { classic: '/api/brain/similar', tool: '/api/similar' },
  filter: { tool: '/api/filter' },
};
/** Ask `tool` through every one of its doors, each from empty counters, and hold what each door counted to `want`. */
async function countsOnEveryDoor(tool, args, want, { key = all.key, refused = false, also } = {}) {
  for (const [door, url] of [...Object.entries(DOORS[tool]), ['mcp', null]]) {
    activity.drainSpaceActivity();
    const a = url ? await d.rest(key, 'POST', url, args) : await d.mcp(key, tool, args);
    const where = `${tool} ${JSON.stringify(args)} through ${door}`;
    assert.equal(a.status >= 400 || !!a.isError, refused, `fixture check: ${where} was answered ${a.status} ${a.text.slice(0, 300)}`);
    await settled();
    assert.deepEqual(counted(), want, where);
    also?.(where);
  }
}
const asked = (n, answered) => ({ n, answered });

describe('a search counts in the spaces it read (real routes, real MongoDB)', { skip }, () => {
  before(async () => {
    process.env['EMBEDDING_DIMENSIONS'] = String(DIMS);
    process.env['YTHRIL_HYBRID_SEARCH'] = 'off';
    process.env['SKIP_GLOBAL_RATE_LIMIT'] = 'true';
    process.env['SKIP_AUTH_RATE_LIMIT'] = 'true';
    stub = await startStubEmbedder(() => queryAxis(DIMS));
    const spaces = [FULL, EMPTY, FAR, CONTROL];
    d = await openViewDoors({
      suite: 'q1214-usage', spaces,
      openDoor: () => openPushDoor({ suite: 'q1214-usage', spaces: spaces.map(s => ({ id: s, label: s, folders: [], completeLinkage: true })) }),
    });
    activity = await import('../../server/dist/metrics/space-activity.js');
    maintenance = await import('../../server/dist/maintenance.js');
    const now = new Date().toISOString();
    const entity = (space, _id, deg, seq) => ({
      _id, spaceId: space, name: `pump ${seq}`, type: 'thing', tags: [], properties: {}, matchedText: `pump ${seq}`,
      embedding: unitAt(deg, DIMS), embeddingModel: 'stub', seq, createdAt: now, updatedAt: now,
    });
    await d.col(`${FULL}_entities`).insertMany([entity(FULL, NEAR, NEAREST_DEG, 1), entity(FULL, NEXT, 20, 2)]);
    await d.col(`${FAR}_entities`).insertOne(entity(FAR, DISTANT, 60, 1));
    await d.col(`${FULL}_edges`).insertOne({
      _id: EDGE, spaceId: FULL, from: NEAR, to: NEXT, label: 'feeds', tags: [], properties: {}, seq: 3, createdAt: now, updatedAt: now,
    });
    for (const s of [FULL, EMPTY, FAR]) await createSpaceCollections(d.door.mongo, s);
    const { reconcileSpaceSearchIndexes } = await import('../../server/dist/spaces/search-index-presence.js');
    await Promise.all([FULL, EMPTY, FAR].map(s => reconcileSpaceSearchIndexes(s, { waitForReady: true })));
    for (const [s, n] of [[FULL, 2], [FAR, 1]]) await waitUntilServing(d.door.mongo, `${s}_entities`, `${s}_entities_embedding`, { dims: DIMS, n });
    await (await import('../../server/dist/db/mongo.js')).checkVectorSearchAvailability();
    const read = () => d.row({ knowledge: 'read' });
    all = await d.mint('uc-all', { [FULL]: read(), [EMPTY]: read(), [FAR]: read() });
    one = await d.mint('uc-one', { [EMPTY]: read() });
    control = await d.mint('uc-control', { [CONTROL]: read() });
  });
  after(async () => { await d?.close(); await stub?.close(); });
  beforeEach(() => { activity.drainSpaceActivity(); });

  const entities = { query: 'pump', topK: 5, types: ['entity'] };

  describe('a named space', () => {
    it('recall: one call, answered, with the similarity of its best hit', async () => {
      await countsOnEveryDoor('recall', { space: FULL, ...entities }, { [`${FULL}/recall`]: asked(1, 1) }, { also: (where) => {
        const { sumTopScore, scored } = totalsOf(FULL, 'recall');
        assert.equal(scored, 1, `${where}: the answered call gave no score`);
        assert.ok(Math.abs(sumTopScore - cosineScoreAt(NEAREST_DEG)) < 1e-3, `${where}: the best score is ${sumTopScore}, not ${cosineScoreAt(NEAREST_DEG)}`);
      } });
    });
    it('recall that finds nothing: one call, not answered', async () => {
      await countsOnEveryDoor('recall', { space: EMPTY, ...entities }, { [`${EMPTY}/recall`]: asked(1, 0) });
    });
    it('similar: one call, answered', async () => {
      await countsOnEveryDoor('similar', { space: FULL, entryId: NEAR, entryType: 'entity', topK: 5 }, { [`${FULL}/recall`]: asked(1, 1) });
    });
    it('an answer cut down to its size limit still counts as answered', async () => {
      await countsOnEveryDoor('recall', { space: FULL, ...entities, maxChars: 1 }, { [`${FULL}/recall`]: asked(1, 1) });
    });
  });

  describe('several spaces', () => {
    it('a list: one call in each, answered where the search found something, also past the end of the list', async () => {
      const want = { [`${FULL}/recall`]: asked(1, 1), [`${FAR}/recall`]: asked(1, 1), [`${EMPTY}/recall`]: asked(1, 0) };
      await countsOnEveryDoor('recall', { space: [FULL, FAR, EMPTY], ...entities }, want);
      await countsOnEveryDoor('recall', { space: [FULL, FAR, EMPTY], ...entities, topK: 1 }, want);
    });
    it('the time of the call is shared out over the spaces', async () => {
      const startedAt = performance.now();
      const a = await d.mcp(all.key, 'recall', { space: [FULL, EMPTY], ...entities });
      const took = performance.now() - startedAt;
      assert.ok(!a.isError, a.text);
      const [full, empty] = [FULL, EMPTY].map(s => totalsOf(s, 'recall')?.sumMs);
      assert.equal(full, empty, 'the two spaces were given different shares');
      assert.ok(full + empty <= took + 1, `the shares add up to ${full + empty} ms for a call of ${took} ms: each space was given the whole`);
    });
    it('no space named: counted only where a record is in the answer', async () => {
      await countsOnEveryDoor('recall', { ...entities, topK: 1 }, { [`${FULL}/recall`]: asked(1, 1) });
      await countsOnEveryDoor('recall', entities, { [`${FULL}/recall`]: asked(1, 1), [`${FAR}/recall`]: asked(1, 1) });
    });
    it('no space named and nothing found: counted nowhere', async () => {
      await countsOnEveryDoor('recall', { ...entities, types: ['chrono'] }, {});
      await countsOnEveryDoor('filter', { collection: 'entities', filter: { name: 'no such name' } }, {});
    });
    it('no space named: a hit that the size limit or `skip` keeps out of the reply still counts', async () => {
      const both = { [`${FULL}/recall`]: asked(1, 1), [`${FAR}/recall`]: asked(1, 1) };
      await countsOnEveryDoor('recall', { ...entities, maxChars: 1 }, both);
      await countsOnEveryDoor('recall', { ...entities, skip: 2 }, both);
    });
    it('no space named, a filter: counted where a row of its page is from', async () => {
      await countsOnEveryDoor('filter', { collection: 'entities', filter: { name: { $in: ['pump 1', 'pump 2'] } } },
        { [`${FULL}/recall`]: asked(1, 1), [`${FAR}/recall`]: asked(1, 1) });
      await countsOnEveryDoor('filter', { collection: 'entities', filter: { name: 'pump 2' } }, { [`${FULL}/recall`]: asked(1, 1) });
    });
    it('no space named, similar: counted where a record of the answer is from', async () => {
      await countsOnEveryDoor('similar', { entryId: NEAR, entryType: 'entity', topK: 5 },
        { [`${FULL}/recall`]: asked(1, 1), [`${FAR}/recall`]: asked(1, 1) });
    });
    it('no space named by a token that reaches one: that space is meant, also when the search fails', async () => {
      await countsOnEveryDoor('recall', entities, { [`${EMPTY}/recall`]: asked(1, 0) }, { key: one.key });
      await countsOnEveryDoor('recall', { ...entities, minPerType: { entity: 3 }, maxPerType: { entity: 1 } },
        { [`${EMPTY}/recall`]: asked(1, 0) }, { key: one.key, refused: true });
    });
    for (const [tool, args] of [
      ['recall', { query: 'pump', topK: 'a' }],
      ['similar', { entryId: NEAR, entryType: 'entity', topK: 'a' }],
      ['filter', { collection: 'entities', filter: { name: 'pump 1' }, limit: 'a' }],
    ]) {
      it(`${tool} with an argument of the wrong type: a search without an answer, in the space named or the only one reached`, async () => {
        await countsOnEveryDoor(tool, { space: EMPTY, ...args }, { [`${EMPTY}/recall`]: asked(1, 0) }, { refused: true });
        await countsOnEveryDoor(tool, args, { [`${EMPTY}/recall`]: asked(1, 0) }, { key: one.key, refused: true });
        await countsOnEveryDoor(tool, args, {}, { refused: true });
      });
    }
    it('similar across every space: the space named, and beside it only those in the answer', async () => {
      await countsOnEveryDoor('similar', { space: FULL, crossSpace: true, entryId: NEAR, entryType: 'entity', topK: 5 },
        { [`${FULL}/recall`]: asked(1, 1), [`${FAR}/recall`]: asked(1, 1) });
    });
    it('a personal view, alone and beside one of its members: each member once, nothing under the view', async () => {
      const made = await d.rest(all.key, 'POST', '/api/views', { name: 'uc-view', members: [FULL, EMPTY] });
      assert.equal(made.status, 201, made.text);
      const each = { [`${FULL}/recall`]: asked(1, 1), [`${EMPTY}/recall`]: asked(1, 0) };
      await countsOnEveryDoor('recall', { space: '@uc-view', ...entities }, each);
      await countsOnEveryDoor('recall', { space: ['@uc-view', FULL], ...entities }, each);
    });
  });

  describe('filter', () => {
    const of = (collection, args = {}) => ({ space: FULL, collection, ...args });
    for (const [what, args] of [
      ['a predicate', of('entities', { filter: { name: 'pump 1' } })],
      ['a predicate beside an id', of('entities', { filter: { $and: [{ _id: NEAR }, { name: 'pump 1' }] } })],
      ['the text argument', of('entities', { search: 'pump' })],
      ['a name join', of('edges', { fromName: 'pump 1' })],
    ]) {
      it(`${what} is a search, answered and without a score`, async () => {
        await countsOnEveryDoor('filter', args, { [`${FULL}/recall`]: asked(1, 1) }, { also: (where) => {
          assert.equal(totalsOf(FULL, 'recall').scored, 0, `${where}: a filter has no score, and would pull the mean down`);
        } });
      });
    }
    it('a predicate that matches nothing is a search without an answer', async () => {
      await countsOnEveryDoor('filter', of('entities', { filter: { name: 'no such name' } }), { [`${FULL}/recall`]: asked(1, 0) });
    });
    // The bodies of the last four are the web client's own: the links of a page of records (core/record-links.ts), the relations of a record in
    // both directions (core/record-relations.ts), and a file opened by its path (core/files-api.service.ts).
    for (const [what, args] of [
      ['a whole collection', of('entities')],
      ['an empty predicate', of('entities', { filter: {} })],
      ['one record by its id', of('entities', { filter: { _id: NEAR } })],
      ['the links of a page of records', of('links', { filter: { from: { $in: [NEAR, NEXT] }, fromKind: 'fact' } })],
      ['the relations that start at a record', of('edges', { filter: { from: NEAR, fromKind: { $in: [null, 'entity'] } } })],
      ['the relations that end at a record', of('edges', {
        filter: { to: NEXT, toKind: { $in: [null, 'entity'] }, $nor: [{ from: NEXT, fromKind: { $in: [null, 'entity'] } }] },
      })],
      ['a file by its path', of('files', { path: 'notes/a.md' })],
    ]) {
      it(`${what} is a read, not a search`, async () => {
        await countsOnEveryDoor('filter', args, { [`${FULL}/read`]: asked(1, 0) });
      });
    }
    it('a listing stays a read when it cannot be answered yet', async () => {
      const weight = { type: 'number', carries: { kind: 'quantity', unit: 'kg' } };
      const space = d.loader.getConfig().spaces.find(s => s.id === EMPTY);
      const was = { meta: space.meta, convertedKey: space.convertedKey };
      // The space owes a conversion of its values and none is running: a sort by one of them is answered 503.
      Object.assign(space, { meta: { ...(space.meta ?? {}), typeSchemas: { entity: { thing: { propertySchemas: { weight } } } } }, convertedKey: 'stale' });
      try {
        await countsOnEveryDoor('filter', { space: EMPTY, collection: 'entities', sort: 'properties.weight' },
          { [`${EMPTY}/read`]: asked(1, 0) }, { refused: true });
        const a = await d.rest(all.key, 'POST', '/api/filter', { space: EMPTY, collection: 'entities', sort: 'properties.weight' });
        assert.equal(a.status, 503, `fixture check: the listing was answered ${a.status} ${a.text.slice(0, 300)}`);
      } finally {
        Object.assign(space, was);
      }
    });
  });

  describe('the calls that are no search', () => {
    it('a walk by address is counted once, although the route runs a tool', async () => {
      const a = await d.rest(all.key, 'POST', `/api/brain/spaces/${FULL}/traverse`, { startId: NEAR, maxDepth: 1 });
      assert.equal(a.status, 200, a.text);
      await settled();
      assert.deepEqual(counted(), { [`${FULL}/read`]: asked(1, 0) });
    });
    it('a walk through MCP is counted once', async () => {
      const a = await d.mcp(all.key, 'graph_traverse', { space: FULL, startId: NEAR, maxDepth: 1 });
      assert.ok(!a.isError, a.text);
      await settled();
      assert.deepEqual(counted(), { [`${FULL}/read`]: asked(1, 0) });
    });
  });

  it('a SPARQL query is a read, through its route and through MCP', async () => {
    const base = 'https://records.example/uc-full/';
    d.loader.mutateConfig(cfg => {
      const space = cfg.spaces.find(s => s.id === FULL);
      space.meta = { ...(space.meta ?? {}), rdf: { enabled: true, base, vocab: `${base}vocab/`, baseEpoch: 0 } };
    });
    const query = 'SELECT ?s WHERE { ?s ?p ?o } LIMIT 1';
    for (const [door, send] of [
      ['its route', () => d.rest(all.key, 'GET', `/api/brain/spaces/${FULL}/sparql?query=${encodeURIComponent(query)}`)],
      ['MCP', () => d.mcp(all.key, 'sparql_query', { space: FULL, query })],
    ]) {
      activity.drainSpaceActivity();
      const a = await send();
      assert.ok(a.status === 200 && !a.isError, `fixture check: a query through ${door} was answered ${a.status} ${a.text.slice(0, 300)}`);
      await settled();
      assert.deepEqual(counted(), { [`${FULL}/read`]: asked(1, 0) }, door);
    }
  });

  describe('a refused call counts nowhere', () => {
    it('a space the token cannot reach, and one that does not exist', async () => {
      await countsOnEveryDoor('recall', { space: FULL, query: 'pump' }, {}, { key: one.key, refused: true });
      await countsOnEveryDoor('recall', { space: 'no-such-space', query: 'pump' }, {}, { refused: true });
    });
    it('no valid token, also while the instance answers 503 for maintenance', async () => {
      await countsOnEveryDoor('recall', { space: FULL, query: 'pump' }, {}, { key: 'no-such-token', refused: true });
      maintenance.setMaintenanceActive(true);
      let a;
      try { a = await d.rest('no-such-token', 'GET', `/api/brain/spaces/${FULL}/stats`); } finally { maintenance.setMaintenanceActive(false); }
      assert.equal(a.status, 503, `fixture check: a call during maintenance was answered ${a.status}`);
      await settled();
      assert.deepEqual(counted(), {}, 'a request nobody was signed in for was counted');
    });
  });

  it('the figures do not depend on whether reads are written to the audit log', async () => {
    const was = d.loader.getConfig().audit;
    try {
      for (const logReads of [false, true]) {
        d.loader.mutateConfig(cfg => { cfg.audit = { ...(cfg.audit ?? {}), logReads }; });
        await countsOnEveryDoor('recall', { space: FULL, ...entities }, { [`${FULL}/recall`]: asked(1, 1) });
      }
    } finally {
      d.loader.mutateConfig(cfg => { cfg.audit = was; });
    }
  });
});
