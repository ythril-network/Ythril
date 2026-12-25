/**
 * The five contradiction-queue MCP tools answer as the REST routes do (Q-1042, bundle-20 slice 4).
 *
 * ## The rule
 *
 * `list_contradictions`, `scan_contradictions`, `resolve_contradiction`, `dismiss_contradiction` and `reopen_contradiction` only translate the
 * contradiction acts (`review/contradiction-acts.ts`) the REST router translates too; every rule — parameters, caps, refusals, the rungs asked,
 * the claim and its undo — is the act's. So a door cannot answer differently, and a token that may not change knowledge through the route may
 * not through the tool either (Q-364).
 *
 * ## What each row is written from
 *
 * Every expected status and body below is written by hand from the documented contract (`docs/integration-guide/10-mfa-and-conflicts.md`, the
 * routes' comments, the act's docblocks), never read back from the act the tool calls (M10). The tools' `handle` is called directly with a
 * built `ToolContext`: nothing is registered until the wiring slice.
 *
 * ## The parts a translator forgets, each pinned
 *
 *  - the caller carries the token's rights, id and label from the call into the act (`resolvedBy` is the label; webhooks carry both);
 *  - `scan_contradictions` is `heavy` and refuses a caller REST would ask for a second factor, in the one step-up sentence;
 *  - a `Retry-After` the act answers is said in the refusal's text, since MCP has no header for it;
 *  - a store failure the act throws is NOT caught into a text.
 *
 * Seen red on c1a9ec73b: `server/dist/mcp/tools/contradictions.js` does not exist.
 *
 * Run: node --test testing/standalone/the-contradiction-tools-answer-as-the-routes-do-db.test.js (own database, after `npm run build:server`)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openPushDoor, build } from './_push-door.mjs';
import { failWrites } from './_write-faults.mjs';
import { ASYNC_MUTATORS } from './_document-mutators.mjs';

const skip = await mongoSkipReason();
/** S holds the pair; T is a space no token below may reach the queue of. */
const S = 't5-s';
const T = 't5-t';
const T0 = '2026-09-01T00:00:00.000Z';
const A = 't5-a';
const B = 't5-b';
const ID = `${A}:${B}`;
const LABEL = 'supersedes';
const TOKEN = { id: 'tok-t5', label: 'T5 reviewer' };
const NOT_FOUND = 'Contradiction candidate not found';
const NOT_DISMISSED = 'Dismissed contradiction candidate not found';

let door, SPACE_AREAS, ToolRefusal, StoreTimeout, faults, tools;

/** A rights matrix: the named areas per space, every other area `none`. */
function rightsOf(perSpace) {
  const row = (named) => Object.fromEntries(SPACE_AREAS.map(a => [a, named[a] ?? 'none']));
  return { instanceAdmin: false, createSpaces: false, floor: null, perSpace: Object.fromEntries(Object.entries(perSpace).map(([sp, named]) => [sp, row(named)])) };
}
const BOTH = () => rightsOf({ [S]: { dataQuality: 'write', knowledge: 'write' } });
const QUEUE_ONLY = () => rightsOf({ [S]: { dataQuality: 'write', knowledge: 'read' } });
const READS = () => rightsOf({ [S]: { dataQuality: 'read', knowledge: 'read' } });
const READS_NO_KNOWLEDGE = () => rightsOf({ [S]: { dataQuality: 'read' } });

/** The context the dispatcher builds for one call of `tool` by a token holding `rights`. */
const contextOf = (tool, args, { rights, record, actor = { tokenId: TOKEN.id, tokenLabel: TOKEN.label } } = {}) => ({
  args, callSpace: typeof args.space === 'string' ? args.space : '', callSpaces: typeof args.space === 'string' ? [args.space] : [], name: tool.name,
  transport: 'mcp', cfg: {}, accessibleSpaces: [], accessibleSpaceIds: [S, T], ...(rights ? { rights } : {}),
  ...(record ? { callerRecord: record } : {}), viewReads: new Map(), rateKey: 't5', actor,
});

/** One call: the answer as a status and a body, whether the tool returned it or refused it with a status. A failure that is not a refusal is thrown on. */
async function call(tool, args, who) {
  try {
    const out = await tool.handle(contextOf(tool, args, who));
    assert.ok(out.structuredContent, 'a tool answered without structuredContent');
    assert.deepEqual(JSON.parse(out.content[0].text), out.structuredContent, 'the text and structuredContent carry the same answer');
    return { status: 200, body: out.structuredContent };
  } catch (err) {
    if (!(err instanceof ToolRefusal)) throw err;
    return { status: err.status, text: err.message, body: err.body };
  }
}

/** The pair, and a candidate about it; `wrote` seeds an unfinished superseded resolve's claim, with the edge and the mark it recorded. */
async function seed({ status = 'open', wrote = false, resolution } = {}) {
  await door.coll(S, 'facts').insertMany([build.fact(S, A, 10), build.fact(S, B, 11)]);
  const claim = wrote ? { resolution: 'superseded', winner: 'a', at: new Date().toISOString(), wrote: { edgeId: 't5-edge', markedId: B } } : undefined;
  if (wrote) {
    await door.coll(S, 'edges').insertOne(build.edge(S, 't5-edge', 40, { from: A, to: B, label: LABEL }));
    await door.coll(S, 'facts').updateOne({ _id: B }, { $set: { superseded: true } });
  }
  await door.coll(S, 'contradiction_candidates').insertOne({
    _id: ID, spaceId: S, type: 'fact', aId: A, aSummary: 'A says 8080', aSeq: 10, bId: B, bSummary: 'B says 9090', bSeq: 11,
    basis: 'nli', confidence: 0.9, status, ...(resolution ? { resolution } : {}), ...(claim ? { resolving: claim } : {}), detectedAt: T0, updatedAt: T0,
  });
}

/** What a resolve, dismiss or reopen can change. */
async function state() {
  const cand = await door.coll(S, 'contradiction_candidates').findOne({ _id: ID });
  return {
    edges: (await door.coll(S, 'edges').find({ label: LABEL }).toArray()).map(e => `${e.from}>${e.to}`),
    marked: (await door.coll(S, 'facts').findOne({ _id: B }))?.superseded === true,
    status: cand?.status, wrote: cand?.resolving?.wrote ?? null,
  };
}

describe('the contradiction tools answer as the routes do (Q-1042)', { skip }, () => {
  before(async () => {
    door = await openPushDoor({ suite: 't5tools', spaces: [S, T].map(id => ({ id, label: id, folders: [], meta: { suppressEmbeddings: true } })) });
    ({ SPACE_AREAS } = await import('../../server/dist/config/rights-shape.js'));
    ({ ToolRefusal } = await import('../../server/dist/util/errors.js'));
    ({ StoreTimeout } = await import('../../server/dist/db/write-timeout.js'));
    const { raiseVersionTo } = await import('../../server/dist/util/version-stamp.js');
    await raiseVersionTo(S, 50);
    const m = await import('../../server/dist/mcp/tools/contradictions.js');
    tools = {
      list: m.list_contradictionsTool, scan: m.scan_contradictionsTool, resolve: m.resolve_contradictionTool,
      dismiss: m.dismiss_contradictionTool, reopen: m.reopen_contradictionTool,
      // The caller builder every review tool shares (review-tool.ts, bundle-20 slice 5).
      callerOf: (await import('../../server/dist/mcp/tools/review-tool.js')).callerOfToolCall,
    };
    faults = failWrites(Object.getPrototypeOf(door.mongo.col('probe')), [...ASYNC_MUTATORS]);
  });
  after(async () => { faults?.restore(); await door?.close(); });
  beforeEach(async () => {
    for (const part of ['facts', 'edges', 'contradiction_candidates']) await door.coll(S, part).deleteMany({});
  });

  describe('what the tools declare', () => {
    it('five tools, named for the queue; every write tool is mutating, the scan is heavy, none is admin-only', () => {
      const schemas = { requiredSpace: { type: 'string' }, optionalSpace: { type: 'string' } };
      const rows = Object.fromEntries([tools.list, tools.scan, tools.resolve, tools.dismiss, tools.reopen].map(t => [t.name, {
        mutating: t.mutating === true, heavy: t.heavy === true, admin: t.admin === true || t.spaceAdmin === true, spaceRequired: t.spaceRequired === true,
        properties: Object.keys(t.inputSchema(schemas).properties).sort(), required: [...(t.inputSchema(schemas).required ?? [])].sort(),
      }]));
      assert.deepEqual(rows, {
        list_contradictions: { mutating: false, heavy: false, admin: false, spaceRequired: false, properties: ['limit', 'skip', 'space', 'status'], required: [] },
        scan_contradictions: { mutating: true, heavy: true, admin: false, spaceRequired: false, properties: ['space'], required: [] },
        resolve_contradiction: { mutating: true, heavy: false, admin: false, spaceRequired: false, properties: ['id', 'resolution', 'winner'], required: ['id', 'resolution'] },
        dismiss_contradiction: { mutating: true, heavy: false, admin: false, spaceRequired: false, properties: ['id'], required: ['id'] },
        reopen_contradiction: { mutating: true, heavy: false, admin: false, spaceRequired: false, properties: ['id'], required: ['id'] },
      });
    });

    it('no tool has a TOOL_RIGHTS row: the act prices the call', async () => {
      const { TOOL_RIGHTS } = await import('../../server/dist/auth/space-rights.js');
      const named = ['list_contradictions', 'scan_contradictions', 'resolve_contradiction', 'dismiss_contradiction', 'reopen_contradiction'];
      assert.deepEqual(named.filter(n => TOOL_RIGHTS.some(r => r.tool === n)), []);
    });
  });

  describe('the caller the act is given', () => {
    it('carries the token\'s rights, id and label from the call (webhooks and resolvedBy read them)', () => {
      const rights = BOTH();
      const ctx = contextOf(tools.resolve, { id: ID }, { rights });
      const { onActed, ...caller } = tools.callerOf(ctx);
      assert.equal(typeof onActed, 'function');
      assert.deepEqual(caller, { rights, tokenId: TOKEN.id, tokenLabel: TOKEN.label });
    });

    it('a resolve is recorded under the token\'s label: resolvedBy on the answer and on the candidate', async () => {
      await seed();
      const res = await call(tools.resolve, { id: ID, resolution: 'edited' }, { rights: BOTH() });
      assert.equal(res.status, 200, JSON.stringify(res));
      assert.equal(res.body.resolvedBy, TOKEN.label);
      assert.equal((await door.coll(S, 'contradiction_candidates').findOne({ _id: ID })).resolvedBy, TOKEN.label);
    });
  });

  describe('list_contradictions', () => {
    it('lists a space\'s open candidate with both summaries for a token that reads knowledge', async () => {
      await seed();
      const res = await call(tools.list, { space: S }, { rights: READS() });
      assert.equal(res.status, 200, JSON.stringify(res));
      assert.equal(res.body.contradictions.length, 1);
      const c = res.body.contradictions[0];
      assert.deepEqual({ id: c.id, spaceId: c.spaceId, type: c.type, aId: c.aId, bId: c.bId, aSummary: c.aSummary, bSummary: c.bSummary, basis: c.basis, status: c.status },
        { id: ID, spaceId: S, type: 'fact', aId: A, bId: B, aSummary: 'A says 8080', bSummary: 'B says 9090', basis: 'nli', status: 'open' });
      assert.equal(typeof res.body.nliConfigured, 'boolean');
    });

    it('hides the two summaries from a token that reads the queue but not knowledge (M5), and still lists the pair', async () => {
      await seed();
      const res = await call(tools.list, {}, { rights: READS_NO_KNOWLEDGE() });
      assert.equal(res.status, 200, JSON.stringify(res));
      const c = res.body.contradictions[0];
      assert.deepEqual([c.id, c.aId, c.bId, 'aSummary' in c, 'bSummary' in c], [ID, A, B, false, false]);
    });

    it('the status filter narrows: a dismissed pair is not on the open list and is on the dismissed one', async () => {
      await seed({ status: 'dismissed' });
      assert.equal((await call(tools.list, { space: S, status: 'open' }, { rights: READS() })).body.contradictions.length, 0);
      assert.equal((await call(tools.list, { space: S, status: 'dismissed' }, { rights: READS() })).body.contradictions.length, 1);
    });

    it('a space the token cannot read the queue of is refused 403, naming it (M4)', async () => {
      const res = await call(tools.list, { space: T }, { rights: READS() });
      assert.deepEqual({ status: res.status, text: res.text }, { status: 403, text: `Token does not have access to space '${T}'` });
    });
  });

  describe('resolve_contradiction', () => {
    it('superseded with both rights: 200, the edge drawn, the loser marked, the candidate closed', async () => {
      await seed();
      const res = await call(tools.resolve, { id: ID, resolution: 'superseded', winner: 'a' }, { rights: BOTH() });
      assert.equal(res.status, 200, JSON.stringify(res));
      assert.deepEqual([res.body.status, res.body.resolution, res.body.supersededId, res.body.markedRecord, res.body.edge.from, res.body.edge.to, res.body.edge.label],
        ['resolved', 'superseded', B, true, A, B, LABEL]);
      assert.deepEqual(await state(), { edges: [`${A}>${B}`], marked: true, status: 'resolved', wrote: null });
    });

    it('superseded without knowledge write in the pair\'s space: 404, no edge, no mark, the candidate stays open (Q-364)', async () => {
      await seed();
      const res = await call(tools.resolve, { id: ID, resolution: 'superseded', winner: 'a' }, { rights: QUEUE_ONLY() });
      assert.deepEqual({ status: res.status, text: res.text, state: await state() },
        { status: 404, text: NOT_FOUND, state: { edges: [], marked: false, status: 'open', wrote: null } });
    });

    it('a token that reads the queue only is refused 404 as well, whatever the resolution', async () => {
      await seed();
      for (const resolution of ['edited', 'linked']) {
        const res = await call(tools.resolve, { id: ID, resolution }, { rights: READS() });
        assert.deepEqual([res.status, res.text], [404, NOT_FOUND]);
      }
      assert.equal((await state()).status, 'open');
    });

    it('an id nothing stores: 404', async () => {
      const res = await call(tools.resolve, { id: 'no:such', resolution: 'edited' }, { rights: BOTH() });
      assert.deepEqual([res.status, res.text], [404, NOT_FOUND]);
    });

    const REFUSED = [
      { name: 'no resolution', args: { id: ID }, says: "resolution must be 'edited', 'linked' or 'superseded'" },
      { name: 'a resolution that is none of the three', args: { id: ID, resolution: 'merged' }, says: "resolution must be 'edited', 'linked' or 'superseded'" },
      { name: 'superseded without a winner', args: { id: ID, resolution: 'superseded' }, says: "resolution 'superseded' requires winner: 'a' or 'b'" },
      { name: 'a winner that is neither side', args: { id: ID, resolution: 'superseded', winner: 'c' }, says: "resolution 'superseded' requires winner: 'a' or 'b'" },
      { name: 'a winner with edited', args: { id: ID, resolution: 'edited', winner: 'a' }, says: "`winner` applies only to resolution 'superseded'" },
    ];
    for (const r of REFUSED) {
      it(`${r.name}: 400 in the act's words, and nothing changes`, async () => {
        await seed();
        const res = await call(tools.resolve, r.args, { rights: BOTH() });
        assert.equal(res.status, 400, JSON.stringify(res));
        assert.ok(res.text.includes(r.says), `the refusal does not say '${r.says}': ${res.text}`);
        assert.deepEqual(await state(), { edges: [], marked: false, status: 'open', wrote: null });
      });
    }

    it('a different choice after one is made: 409 resolvedOtherwise, saying the choice that stands, and one edge', async () => {
      await seed();
      assert.equal((await call(tools.resolve, { id: ID, resolution: 'superseded', winner: 'a' }, { rights: BOTH() })).status, 200);
      const res = await call(tools.resolve, { id: ID, resolution: 'superseded', winner: 'b' }, { rights: BOTH() });
      assert.equal(res.status, 409, JSON.stringify(res));
      assert.match(res.text, /already resolved otherwise \(as 'superseded', keeping a\)/);
      assert.match(res.text, /\(resolvedOtherwise\)$/);
      assert.deepEqual({ code: res.body.code, retryable: res.body.retryable, resolution: res.body.resolution, winner: res.body.winner },
        { code: 'resolvedOtherwise', retryable: false, resolution: 'superseded', winner: 'a' });
      assert.deepEqual((await state()).edges, [`${A}>${B}`]);
    });

    it('the same choice again converges: 200, one edge', async () => {
      await seed();
      for (let i = 0; i < 2; i++) assert.equal((await call(tools.resolve, { id: ID, resolution: 'superseded', winner: 'a' }, { rights: BOTH() })).status, 200);
      assert.deepEqual((await state()).edges, [`${A}>${B}`]);
    });
  });

  describe('dismiss_contradiction and reopen_contradiction', () => {
    it('dismiss of an open pair: 200 { status: dismissed }; reopen brings it back: 200 { status: open }', async () => {
      await seed();
      assert.deepEqual(await call(tools.dismiss, { id: ID }, { rights: BOTH() }), { status: 200, body: { status: 'dismissed' } });
      assert.equal((await state()).status, 'dismissed');
      assert.deepEqual(await call(tools.reopen, { id: ID }, { rights: BOTH() }), { status: 200, body: { status: 'open' } });
      assert.equal((await state()).status, 'open');
    });

    it('dismiss of a resolved pair: 409 alreadyResolved, saying how it was resolved, and the resolution stands', async () => {
      await seed({ status: 'resolved', resolution: 'edited' });
      const res = await call(tools.dismiss, { id: ID }, { rights: BOTH() });
      assert.equal(res.status, 409, JSON.stringify(res));
      assert.equal(res.text, "this contradiction is already resolved (as 'edited'); a resolved finding cannot be dismissed (alreadyResolved)");
      assert.deepEqual({ code: res.body.code, retryable: res.body.retryable, resolution: res.body.resolution }, { code: 'alreadyResolved', retryable: false, resolution: 'edited' });
      assert.equal((await state()).status, 'resolved');
    });

    it('dismiss of an unknown id: 404; of a pair the token may not write the queue of: 404', async () => {
      assert.deepEqual((r => [r.status, r.text])(await call(tools.dismiss, { id: 'no:such' }, { rights: BOTH() })), [404, NOT_FOUND]);
      await seed();
      assert.deepEqual((r => [r.status, r.text])(await call(tools.dismiss, { id: ID }, { rights: READS() })), [404, NOT_FOUND]);
      assert.equal((await state()).status, 'open');
    });

    it('reopen of a pair that is not dismissed: 404 in the dismissed list\'s words', async () => {
      await seed();
      const res = await call(tools.reopen, { id: ID }, { rights: BOTH() });
      assert.deepEqual([res.status, res.text], [404, NOT_DISMISSED]);
    });

    for (const verb of ['dismiss', 'reopen']) {
      const from = verb === 'dismiss' ? 'open' : 'dismissed';
      it(`${verb} of a claim that wrote an edge and a mark, without knowledge write: 404, and the edge, the mark and the claim stand (M1)`, async () => {
        await seed({ status: from, wrote: true });
        const before = await state();
        const res = await call(tools[verb], { id: ID }, { rights: QUEUE_ONLY() });
        assert.deepEqual([res.status, res.text, await state()], [404, verb === 'dismiss' ? NOT_FOUND : NOT_DISMISSED, before]);
        assert.deepEqual(before, { edges: [`${A}>${B}`], marked: true, status: from, wrote: { edgeId: 't5-edge', markedId: B } });
      });

      it(`${verb} of that claim with knowledge write: 200, the claim undone, and the answer says so`, async () => {
        await seed({ status: from, wrote: true });
        const res = await call(tools[verb], { id: ID }, { rights: BOTH() });
        assert.equal(res.status, 200, JSON.stringify(res));
        assert.deepEqual(res.body.notes.map(n => n.code), ['oppositeChoiceUndone']);
        assert.deepEqual(await state(), { edges: [], marked: false, status: verb === 'dismiss' ? 'dismissed' : 'open', wrote: null });
      });
    }
  });

  describe('scan_contradictions', () => {
    it('a personal token on an instance that asks a second factor is refused 403 in the one step-up sentence, before any work', async () => {
      const res = await call(tools.scan, { space: S }, { rights: BOTH(), record: { id: TOKEN.id, mfa: 'required' } });
      assert.deepEqual({ status: res.status, text: res.text }, {
        status: 403,
        text: 'Scanning for contradictions needs MFA step-up, which this door cannot present; use the web UI or POST /api/contradictions/scan',
      });
    });

    it('a token REST would not ask (exempt) scans the one space it names: 200, one space scanned, none failed', async () => {
      const res = await call(tools.scan, { space: S }, { rights: BOTH(), record: { id: TOKEN.id, mfa: 'exempt' } });
      assert.equal(res.status, 200, JSON.stringify(res));
      assert.deepEqual([res.body.scannedSpaces, res.body.failedSpaces], [1, []]);
    });

    it('a space the token may not write the queue of is not scanned: 200, no space scanned', async () => {
      const res = await call(tools.scan, { space: T }, { rights: BOTH(), record: { id: TOKEN.id, mfa: 'exempt' } });
      assert.equal(res.status, 200, JSON.stringify(res));
      assert.equal(res.body.scannedSpaces, 0);
    });
  });

  describe('a store failure', () => {
    it('part-way through a resolve is the act\'s 503 with `written`, and its Retry-After is said in the text', async () => {
      await seed();
      for (const m of ASYNC_MUTATORS) faults.fail(m, `${S}_facts`, new StoreTimeout(`the write to ${S}_facts`), { times: 1 });
      let res;
      try {
        res = await call(tools.resolve, { id: ID, resolution: 'superseded', winner: 'a' }, { rights: BOTH() });
      } finally {
        faults.clear();
      }
      assert.equal(res.status, 503, JSON.stringify(res));
      assert.match(res.text, /retry after \d+ seconds?\b/i, `the wait is not said: ${res.text}`);
      assert.equal(typeof res.body.written, 'object', 'the refusal does not say what was written');
      assert.equal(res.body.written.closed, false);
    });

    it('a part-way failure that is a 500 keeps `written` too: the refusal carries the body as REST sends it (round 2)', async () => {
      const { MongoWriteConcernError } = await import('mongodb');
      await seed();
      for (const m of ASYNC_MUTATORS) {
        faults.fail(m, `${S}_facts`, new MongoWriteConcernError({ writeConcernError: { code: 100, codeName: 'UnsatisfiableWriteConcern', errmsg: 'cannot satisfy w' } }), { times: 1 });
      }
      let res;
      try {
        res = await call(tools.resolve, { id: ID, resolution: 'superseded', winner: 'a' }, { rights: BOTH() });
      } finally {
        faults.clear();
      }
      assert.deepEqual({ status: res.status, retryable: res.body?.retryable, written: res.body?.written }, { status: 500, retryable: false, written: { edge: true, markedRecord: false, closed: false } },
        `the 500 lost its body: ${JSON.stringify(res)}`);
    });

    it('the act throws is thrown on by the tool, never caught into a text', async () => {
      await seed();
      for (const m of ASYNC_MUTATORS) faults.fail(m, `${S}_contradiction_candidates`, new StoreTimeout(`the write to ${S}_contradiction_candidates`), { times: 1 });
      try {
        await assert.rejects(() => tools.resolve.handle(contextOf(tools.resolve, { id: ID, resolution: 'edited' }, { rights: BOTH() })),
          err => err instanceof StoreTimeout, 'a store failure the act throws must reach the dispatcher as itself');
      } finally {
        faults.clear();
      }
    });
  });
});
