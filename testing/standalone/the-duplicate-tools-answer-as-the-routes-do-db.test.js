/**
 * The four duplicate-queue MCP tools answer as the REST routes do (Q-1041, bundle-20, design (b), (c), amendment M2, M4, M6, M10).
 *
 * ## The rule
 *
 * The duplicates review queue was on REST only, so an agent working a space over MCP could not list, merge, dismiss or reopen a pair.
 * `list_duplicates`, `merge_duplicate`, `dismiss_duplicate` and `reopen_duplicate` are the MCP door over the duplicate acts
 * (`review/duplicate-acts.ts`): a tool decides nothing, it hands the act the arguments and the caller and says the act's answer.
 * A non-2xx answer is the MCP refusal with the same status and the same sentence; a store failure is thrown, never said as text (M6).
 *
 * ## What is held, each row's expected status and body written by hand (M10: never one act compared with itself)
 *
 *   - list: the open pairs of a space the token reads the queue of, the dismissed ones on `status: 'dismissed'`, both on `'all'`; a named
 *     space the token cannot read the queue of answers 403 in the sentence the conflicts list gives (M4);
 *   - merge: a token with `dataQuality: write` but only `knowledge: read` where the pair lives is refused as not found (404), both entities
 *     and the open candidate kept (the Q-304 / Q-364 rule); a pair whose properties disagree answers 409 with the merge plan; a pair that is
 *     not two entities answers 400; an unknown id 404; the pin row, both rights held, merges and resolves the pair;
 *   - dismiss and reopen: the state each leaves the candidate in, 404 for a pair the token may not write the queue of or that is not in the
 *     state the verb needs;
 *   - the forgettable parts: the caller's token id and label reach the merge's webhook (read from the dispatcher's retry row), and a store
 *     failure is thrown by every tool, not answered as a refusal.
 *
 * Run: node --test testing/standalone/the-duplicate-tools-answer-as-the-routes-do-db.test.js
 * (requires a prior `npm run build` in server/; a database test: the runner's `--own-db` mode)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { waitFor } from '../_shared/wait-for.mjs';

const skip = await mongoSkipReason();

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-dupe-tools-'));
const CONFIG_PATH = path.join(tmpDir, 'config.json');
process.env['CONFIG_PATH'] = CONFIG_PATH;
process.env['DATA_ROOT'] = tmpDir;

/** S holds the pairs; T is a second space the token may reach. */
const S = 'dtpairs';
const T = 'dtother';
const OLDER = 'bbbbbbbb-0000-4000-8000-0000000000a1';
const NEWER = 'bbbbbbbb-0000-4000-8000-0000000000b2';
const CANDIDATE = `entity:${OLDER}:${NEWER}`;
const SECOND_A = 'bbbbbbbb-0000-4000-8000-0000000000c3';
const SECOND_B = 'bbbbbbbb-0000-4000-8000-0000000000d4';
const DISMISSED = `entity:${SECOND_A}:${SECOND_B}`;
const FACT_PAIR = 'fact:bbbbbbbb-0000-4000-8000-0000000000e5:bbbbbbbb-0000-4000-8000-0000000000f6';
const RETRY_QUEUE = '_webhook_retry_queue';

const TOKEN_ID = 'tok-dupe-tools';
const TOKEN_LABEL = 'dupe tools test token';
const ACTOR = Object.freeze({ tokenId: TOKEN_ID, tokenLabel: TOKEN_LABEL });

let mongo, spaceCollection, SPACE_AREAS, store, tools;
let webhookId;

const coll = (space, kind) => mongo.col(spaceCollection(space, kind));

/** Full rights, every area `none` unless named: the matrix shape `TokenRights` stores. */
function rights(perSpace) {
  const row = (named) => Object.fromEntries(SPACE_AREAS.map(a => [a, named[a] ?? 'none']));
  return {
    instanceAdmin: false, createSpaces: false, floor: null,
    perSpace: Object.fromEntries(Object.entries(perSpace).map(([space, named]) => [space, row(named)])),
  };
}

const MERGER = () => rights({ [S]: { dataQuality: 'write', knowledge: 'write' } });

/** A tool context as the dispatcher builds it for a tool that names no space of its own. */
const contextOf = (tool, args, r, actor = ACTOR) => ({
  args, callSpace: '', callSpaces: [], name: tool.name, transport: 'mcp', cfg: {}, accessibleSpaces: [], accessibleSpaceIds: [S, T],
  ...(r ? { rights: r } : {}), viewReads: new Map(), rateKey: 'dupe-tools', ...(actor ? { actor } : {}),
});

/**
 * One call: the status and body the caller sees. A success is 200 with the body in `structuredContent` (and the same body as the text); a
 * refusal is the tool's thrown `ToolRefusal`, whose message is the sentence and whose `body` is the structure. Anything else thrown is the
 * test's own failure here, never an answer.
 */
async function call(tool, args, r, actor) {
  try {
    const out = await tool.handle(contextOf(tool, args, r, actor));
    assert.ok(out.structuredContent, `${tool.name} answered without structuredContent`);
    assert.equal(out.content[0].text, JSON.stringify(out.structuredContent), `${tool.name} says one body in its text and another in its structure`);
    return { status: 200, body: out.structuredContent };
  } catch (err) {
    assert.equal(err?.name, 'ToolRefusal', `${tool.name} threw what is not a refusal: ${err?.stack ?? err}`);
    return { status: err.status, sentence: err.message, body: err.body };
  }
}

/** Both entities still stored and the candidate still open: what a refused merge must leave. */
async function untouched() {
  const ids = (await coll(S, 'entities').find({}).project({ _id: 1 }).toArray()).map(d => d._id).sort();
  const cand = await coll(S, 'dupeCandidates').findOne({ _id: CANDIDATE });
  return { ids, status: cand?.status };
}

describe('the duplicate tools answer as the routes do', { skip }, () => {
  before(async () => {
    mongo = await openTestMongo('dupetools');
    fs.writeFileSync(CONFIG_PATH, JSON.stringify({
      instanceId: 'dupe-tools-test', instanceLabel: 'test', tokens: [], networks: [],
      spaces: [
        { id: S, label: 'Pairs', folders: [], meta: { suppressEmbeddings: true } },
        { id: T, label: 'Other', folders: [], meta: { suppressEmbeddings: true } },
      ],
    }, null, 2), { mode: 0o600 });
    (await import('../../server/dist/config/loader.js')).loadConfig();
    ({ spaceCollection } = await import('../../server/dist/db/space-collection.js'));
    ({ SPACE_AREAS } = await import('../../server/dist/config/rights-shape.js'));
    store = await import('../../server/dist/webhooks/store.js');
    const mod = await import('../../server/dist/mcp/tools/duplicates.js');
    tools = {
      list: mod.list_duplicatesTool, merge: mod.merge_duplicateTool, dismiss: mod.dismiss_duplicateTool, reopen: mod.reopen_duplicateTool,
    };
    for (const [k, t] of Object.entries(tools)) assert.ok(t, `server/src/mcp/tools/duplicates.ts exports no ${k} tool`);
    // One subscription to every event of every space, aimed where the SSRF guard refuses at once: a dispatch leaves a retry row that carries
    // the payload (and so the token id and label) it would have sent.
    const made = await store.createWebhook({ url: 'http://127.0.0.1:9/hook', secret: 'dupe-tools-secret' });
    webhookId = made.id;
  });

  after(async () => {
    if (webhookId) await store?.deleteWebhook(webhookId).catch(() => {});
    await mongo?.col(RETRY_QUEUE).deleteMany({}).catch(() => {});
    await closeTestMongo();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best effort */ }
  });

  beforeEach(async () => {
    await mongo.col(RETRY_QUEUE).deleteMany({});
    for (const space of [S, T]) {
      for (const kind of ['entities', 'edges', 'facts', 'chrono', 'files', 'links', 'tombstones', 'dupeCandidates']) {
        await coll(space, kind).deleteMany({});
      }
    }
    await coll(S, 'entities').insertMany([
      { _id: OLDER, spaceId: S, name: 'Acme Ltd', type: 'organisation', tags: [], properties: {}, seq: 1 },
      { _id: NEWER, spaceId: S, name: 'Acme Limited', type: 'organisation', tags: [], properties: {}, seq: 2 },
      { _id: SECOND_A, spaceId: S, name: 'Globex Corp', type: 'organisation', tags: [], properties: {}, seq: 3 },
      { _id: SECOND_B, spaceId: S, name: 'Globex Corporation', type: 'organisation', tags: [], properties: {}, seq: 4 },
    ]);
    const now = new Date().toISOString();
    await coll(S, 'dupeCandidates').insertMany([
      {
        _id: CANDIDATE, spaceId: S, type: 'entity',
        aId: OLDER, aSummary: 'Acme Ltd', aSeq: 1, bId: NEWER, bSummary: 'Acme Limited', bSeq: 2,
        score: 0.97, status: 'open', detectedAt: now, updatedAt: now,
      },
      {
        _id: DISMISSED, spaceId: S, type: 'entity',
        aId: SECOND_A, aSummary: 'Globex Corp', aSeq: 3, bId: SECOND_B, bSummary: 'Globex Corporation', bSeq: 4,
        score: 0.9, status: 'dismissed', detectedAt: now, updatedAt: now,
      },
    ]);
  });

  describe('list_duplicates', () => {
    it('lists the open pairs of the spaces the token reads the queue of, and the dismissed ones on request', async () => {
      const r = rights({ [S]: { dataQuality: 'read' } });
      const open = await call(tools.list, {}, r);
      assert.deepEqual({ status: open.status, ids: open.body.duplicates?.map(d => d.id), total: open.body.total }, { status: 200, ids: [CANDIDATE], total: 1 });
      const dismissed = await call(tools.list, { status: 'dismissed' }, r);
      assert.deepEqual(dismissed.body.duplicates?.map(d => d.id), [DISMISSED]);
      const all = await call(tools.list, { status: 'all', space: S }, r);
      assert.deepEqual({ ids: all.body.duplicates?.map(d => d.id), total: all.body.total }, { ids: [CANDIDATE, DISMISSED], total: 2 });
    });

    it('answers a named space the token cannot read the queue of as 403, in the conflicts list\'s sentence', async () => {
      const r = rights({ [S]: { dataQuality: 'read' }, [T]: { knowledge: 'read' } });
      for (const space of [T, 'nowhere']) {
        const out = await call(tools.list, { space }, r);
        assert.deepEqual({ status: out.status, sentence: out.sentence }, { status: 403, sentence: `Token does not have access to space '${space}'` });
      }
    });
  });

  describe('merge_duplicate', () => {
    it('refuses as not found, and merges nothing, where the token holds dataQuality write and only knowledge read', async () => {
      const r = rights({ [S]: { dataQuality: 'write', knowledge: 'read' }, [T]: { dataQuality: 'write', knowledge: 'write' } });
      const out = await call(tools.merge, { id: CANDIDATE }, r);
      const after = await untouched();
      assert.deepEqual(
        { status: out.status, sentence: out.sentence, entities: after.ids, candidate: after.status },
        { status: 404, sentence: 'Duplicate candidate not found', entities: [OLDER, NEWER, SECOND_A, SECOND_B].sort(), candidate: 'open' },
      );
    });

    it('answers 404 for an id that is not a candidate', async () => {
      const out = await call(tools.merge, { id: 'entity:nobody:nothing' }, MERGER());
      assert.deepEqual({ status: out.status, sentence: out.sentence }, { status: 404, sentence: 'Duplicate candidate not found' });
    });

    it('answers 409 with the merge plan for a pair whose property values disagree, and changes nothing', async () => {
      await coll(S, 'entities').updateOne({ _id: OLDER }, { $set: { properties: { colour: 'red' } } });
      await coll(S, 'entities').updateOne({ _id: NEWER }, { $set: { properties: { colour: 'blue' } } });
      const out = await call(tools.merge, { id: CANDIDATE }, MERGER());
      const after = await untouched();
      assert.equal(out.status, 409);
      assert.equal(out.sentence, 'Property value conflict — resolve manually');
      assert.deepEqual(
        { survivorId: out.body.plan?.survivorId, absorbedId: out.body.plan?.absorbedId, conflicts: out.body.plan?.propertyConflicts?.map(c => c.key) },
        { survivorId: OLDER, absorbedId: NEWER, conflicts: ['colour'] },
      );
      assert.deepEqual(after, { ids: [OLDER, NEWER, SECOND_A, SECOND_B].sort(), status: 'open' });
    });

    it('answers 400 for a candidate that is not two entities', async () => {
      const now = new Date().toISOString();
      await coll(S, 'dupeCandidates').insertOne({
        _id: FACT_PAIR, spaceId: S, type: 'fact',
        aId: 'bbbbbbbb-0000-4000-8000-0000000000e5', aSummary: 'one', aSeq: 5, bId: 'bbbbbbbb-0000-4000-8000-0000000000f6', bSummary: 'two', bSeq: 6,
        score: 0.95, status: 'open', detectedAt: now, updatedAt: now,
      });
      const out = await call(tools.merge, { id: FACT_PAIR }, MERGER());
      assert.deepEqual({ status: out.status, sentence: out.sentence }, { status: 400, sentence: 'Merge is only supported for entity candidates' });
    });

    it('PIN: merges when the token holds dataQuality and knowledge write where the pair lives, the older entity surviving', async () => {
      const out = await call(tools.merge, { id: CANDIDATE }, MERGER());
      assert.deepEqual({ status: out.status, body: out.body }, { status: 200, body: { status: 'merged', survivorId: OLDER } });
      const after = await untouched();
      assert.deepEqual(after, { ids: [OLDER, SECOND_A, SECOND_B].sort(), status: 'resolved' });
    });

    it('carries the token id and label of the call to the merge\'s webhooks, not only its rights', async () => {
      // The second pair, so that an earlier case's late dispatch (the first pair's events) cannot be read as this merge's.
      const out = await call(tools.merge, { id: DISMISSED }, MERGER(), { tokenId: 'tok-who-merged', tokenLabel: 'who merged' });
      assert.equal(out.status, 200);
      const dispatched = async () => (await mongo.col(RETRY_QUEUE).find({ webhookId }).toArray()).map(row => JSON.parse(row.body))
        .filter(p => p.entry?._id === SECOND_B || p.entry?.absorbedId === SECOND_B);
      await waitFor(
        async () => (await dispatched()).some(p => p.event === 'entity.deleted') && (await dispatched()).some(p => p.event === 'entity.merged'), 10_000, 50,
        () => 'timed out waiting for the merge\'s webhook dispatch',
      );
      for (const p of await dispatched()) {
        assert.deepEqual({ tokenId: p.tokenId, tokenLabel: p.tokenLabel }, { tokenId: 'tok-who-merged', tokenLabel: 'who merged' }, `${p.event}: ${JSON.stringify(p)}`);
      }
    });
  });

  describe('dismiss_duplicate and reopen_duplicate', () => {
    it('dismiss marks the pair dismissed with its content fingerprint; reopen puts it back open', async () => {
      const w = rights({ [S]: { dataQuality: 'write' } });
      const d = await call(tools.dismiss, { id: CANDIDATE }, w);
      assert.deepEqual({ status: d.status, body: d.body }, { status: 200, body: { status: 'dismissed' } });
      const row = await coll(S, 'dupeCandidates').findOne({ _id: CANDIDATE });
      assert.equal(row.status, 'dismissed');
      assert.match(row.dismissedContentHash, /^[0-9a-f]{40}$/);
      const o = await call(tools.reopen, { id: CANDIDATE }, w);
      assert.deepEqual({ status: o.status, body: o.body }, { status: 200, body: { status: 'open' } });
      assert.equal((await coll(S, 'dupeCandidates').findOne({ _id: CANDIDATE })).status, 'open');
    });

    it('reopen answers 404 for a pair that is not dismissed, dismiss 404 for an unknown pair', async () => {
      const w = rights({ [S]: { dataQuality: 'write' } });
      const o = await call(tools.reopen, { id: CANDIDATE }, w);
      assert.deepEqual({ status: o.status, sentence: o.sentence }, { status: 404, sentence: 'Dismissed duplicate candidate not found' });
      const d = await call(tools.dismiss, { id: 'entity:nobody:nothing' }, w);
      assert.deepEqual({ status: d.status, sentence: d.sentence }, { status: 404, sentence: 'Duplicate candidate not found' });
    });

    it('both answer 404, and change nothing, for a token that only reads the pair\'s queue', async () => {
      const read = rights({ [S]: { dataQuality: 'read' }, [T]: { dataQuality: 'write' } });
      const d = await call(tools.dismiss, { id: CANDIDATE }, read);
      const o = await call(tools.reopen, { id: DISMISSED }, read);
      assert.deepEqual(
        { dismiss: [d.status, d.sentence], reopen: [o.status, o.sentence] },
        { dismiss: [404, 'Duplicate candidate not found'], reopen: [404, 'Dismissed duplicate candidate not found'] },
      );
      assert.equal((await coll(S, 'dupeCandidates').findOne({ _id: CANDIDATE })).status, 'open');
      assert.equal((await coll(S, 'dupeCandidates').findOne({ _id: DISMISSED })).status, 'dismissed');
    });
  });

  // Last on purpose: it ends the test database's connection, which no later case could use.
  describe('a store failure', () => {
    it('is thrown by every tool, never answered as a refusal or as text', async () => {
      const w = MERGER();
      await closeTestMongo();
      try {
        const calls = [
          [tools.list, {}], [tools.merge, { id: CANDIDATE }], [tools.dismiss, { id: CANDIDATE }], [tools.reopen, { id: DISMISSED }],
        ];
        for (const [tool, args] of calls) {
          await assert.rejects(
            () => tool.handle(contextOf(tool, args, w)),
            (err) => {
              assert.notEqual(err?.name, 'ToolRefusal', `${tool.name} turned a store failure into a refusal: ${err?.message}`);
              return err instanceof Error;
            },
            `${tool.name} answered while the store was down`,
          );
        }
      } finally {
        // The suite's own clean-up needs the database back.
        mongo = await openTestMongo('dupetools');
      }
    });
  });
});
