/**
 * The seven conflict-queue MCP tools answer what the review queue's REST routes answer, from the same acts (Q-86).
 *
 * ## The rule
 *
 * `list_conflicts`, `get_conflict`, `resolve_conflict`, `bulk_resolve_conflicts`, `list_link_violations`, `delete_link_violation` and
 * `clear_link_violations` (`server/src/mcp/tools/conflicts.ts`) only translate the acts of `review/conflict-acts.ts`: the act decides the
 * parameters, the caps, the rights and the sentence of every refusal, and a tool hands its answer on. So, with the tool's handler called
 * directly (nothing is registered until the wiring slice) against a real database:
 *
 * - each tool answers the status and body written HERE by hand for its row, never the same act asked a second time and compared with
 *   itself: a tool that dropped a rule from shared code and the act that dropped it would otherwise agree;
 * - a non-2xx answer is thrown as the MCP refusal with the act's status and sentence: `404` for a conflict the token may not change
 *   (it holds `dataQuality: write` and only `files: read` there: nothing is resolved), `403` for a space it cannot reach and for the
 *   save-to-space target, `400` for a body the act's schema refuses (a bulk of 2001 ids);
 * - the bulk answer keeps the act's partial failure: an id the token may not change is its own `404` entry in `failed` and the others
 *   resolve; the TEXT names the counts and the first 20 failures only, `structuredContent` carries the whole answer;
 * - the parts a hand-written tool forgets, each with its own row: the tool's `space` is the act's `spaceId` (a token reading two spaces
 *   asked for one gets that one); the caller the act is given carries the token's id and label from the context and not the rights alone;
 *   the act's headers are dropped without loss (a conflict act sets none, and a tool's answer has no header to put one in); a failure the
 *   store throws propagates and is never caught into a text; no tool carries a `TOOL_RIGHTS` row, because the act prices the call.
 *
 * Seen red on c1a9ec73b: `server/dist/mcp/tools/conflicts.js` does not exist (no tool).
 *
 * Run: node --test testing/standalone/the-conflict-tools-answer-as-the-routes-do-db.test.js (own database, after `npm run build:server`)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { openFileActDoors } from './_file-act-doors.mjs';
import { moduleOrNull } from './_b81c-door.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();
/** S holds the conflicts the token resolves; T is a second space, where every row's token holds other rights. */
const S = 'rct-s';
const T = 'rct-t';
const T0 = '2026-09-01T00:00:00.000Z';
const TOKEN_ID = 'tok-rct';
const TOKEN_LABEL = 'rct reviewer';
const PARTS = ['files', 'file_tombstones', 'conflicts', 'link_violations'];
const NOT_FOUND = 'Conflict not found';

const NAMES = {
  list: 'list_conflicts', get: 'get_conflict', resolve: 'resolve_conflict', bulk: 'bulk_resolve_conflicts',
  listViolations: 'list_link_violations', deleteViolation: 'delete_link_violation', clearViolations: 'clear_link_violations',
};

/** The act doors, the tools by name and the refusal class: set by `before`. */
let acts, tools, ToolRefusal;

/** The rights a token holds: `{ [space]: { area: rung } }`. */
const rights = (perSpace) => acts.conflicts.rightsFor(perSpace);
const WRITER = () => rights({ [S]: { dataQuality: 'write', files: 'write' }, [T]: { dataQuality: 'write', files: 'write' } });
const FILES_READER = () => rights({ [S]: { dataQuality: 'write', files: 'read' }, [T]: { dataQuality: 'write', files: 'write' } });
const READER = () => rights({ [S]: { dataQuality: 'read', files: 'read' }, [T]: { dataQuality: 'read', files: 'read' } });

/** The context the dispatcher builds for a call: the arguments, the named space, the token's rights and its identity. */
const contextOf = (tool, args, r) => ({
  args, callSpace: typeof args['space'] === 'string' ? args['space'] : '', callSpaces: typeof args['space'] === 'string' ? [args['space']] : [],
  name: tool.name, transport: 'mcp', cfg: {}, accessibleSpaces: [], accessibleSpaceIds: [S, T], ...(r ? { rights: r } : {}),
  viewReads: new Map(), rateKey: 'rct', actor: { tokenId: TOKEN_ID, tokenLabel: TOKEN_LABEL },
});
const call = (name, args, r) => tools[name].handle(contextOf(tools[name], args, r));

/** The refusal a call throws, as `{ status, message }`; a call that answered, or threw another error, fails the case. */
async function refusalOf(name, args, r) {
  try {
    const answer = await call(name, args, r);
    assert.fail(`${name} answered instead of refusing: ${JSON.stringify(answer)}`);
  } catch (err) {
    if (!(err instanceof ToolRefusal)) throw err;
    return { status: err.status, message: err.message };
  }
  return undefined;
}

const violation = (sp, id, at) => ({ _id: id, spaceId: sp, docId: `doc-${id}`, docType: 'fact', field: 'from', reason: `reason ${id}`, peerInstanceId: 'a-peer', detectedAt: at });

/** Every file and record a resolution could change, in both spaces. */
function treeOf(sp) {
  return fs.existsSync(acts.rootOf(sp)) ? fs.readdirSync(acts.rootOf(sp), { recursive: true }).map(p => String(p).replace(/\\/g, '/')).sort() : [];
}
const conflictIds = async (sp) => (await acts.door.coll(sp, 'conflicts').find({}).project({ _id: 1 }).toArray()).map(d => d._id).sort();

describe('the conflict tools answer what the routes answer, from the same acts (real MongoDB)', { skip }, () => {
  before(async () => {
    acts = await openFileActDoors({ suite: 'conflicttools', space: S, otherSpaces: [T] });
    const module = await moduleOrNull('mcp/tools/conflicts.js');
    assert.ok(module, 'server/src/mcp/tools/conflicts.ts is not built: no MCP tool lists, reads or resolves the conflict queue');
    tools = Object.fromEntries(Object.entries(NAMES).map(([key, name]) => {
      const tool = module[`${name}Tool`];
      assert.ok(tool, `conflicts.ts exports no ${name}Tool`);
      return [name, tool];
    }));
    ({ ToolRefusal } = await import('../../server/dist/util/errors.js'));
  });
  after(async () => { await acts?.close(); });
  beforeEach(async () => {
    for (const sp of [S, T]) {
      for (const part of PARTS) await acts.door.coll(sp, part).deleteMany({});
      fs.rmSync(acts.rootOf(sp), { recursive: true, force: true });
      fs.mkdirSync(acts.rootOf(sp), { recursive: true });
    }
  });

  describe('what each tool declares', () => {
    const schemas = { requiredSpace: { type: 'string' }, optionalSpace: { type: 'string' } };
    const propertiesOf = (name) => Object.keys(tools[name].inputSchema(schemas).properties).sort();

    it('names the REST parameters, and `space` where REST says `spaceId`', () => {
      assert.deepEqual(Object.fromEntries(Object.values(NAMES).map(n => [n, propertiesOf(n)])), {
        list_conflicts: ['limit', 'space'],
        get_conflict: ['id'],
        resolve_conflict: ['action', 'id', 'rename', 'targetSpaceId'],
        bulk_resolve_conflicts: ['action', 'ids', 'rename', 'targetSpaceId'],
        list_link_violations: ['skip'],
        delete_link_violation: ['id'],
        clear_link_violations: [],
      });
    });

    it('marks every write tool mutating and no read tool', () => {
      assert.deepEqual(Object.fromEntries(Object.values(NAMES).map(n => [n, tools[n].mutating === true])), {
        list_conflicts: false, get_conflict: false, resolve_conflict: true, bulk_resolve_conflicts: true,
        list_link_violations: false, delete_link_violation: true, clear_link_violations: true,
      });
    });

    it('bounds the bulk ids and every string a caller chooses a destination by, as the act\'s schema does', () => {
      const bulk = tools['bulk_resolve_conflicts'].inputSchema(schemas).properties;
      const resolve = tools['resolve_conflict'].inputSchema(schemas).properties;
      assert.deepEqual({ min: bulk.ids.minItems, max: bulk.ids.maxItems, idLength: bulk.ids.items.maxLength },
        { min: 1, max: 2000, idLength: 1024 });
      for (const [tool, props] of [['resolve_conflict', resolve], ['bulk_resolve_conflicts', bulk]]) {
        for (const key of ['rename', 'targetSpaceId']) {
          const text = JSON.stringify(props[key]);
          assert.match(text, /"maxLength":\d+/, `${tool}.${key} declares no maxLength`);
        }
      }
    });

    it('carries no TOOL_RIGHTS row: the act prices the call', async () => {
      const { TOOL_RIGHTS } = await import('../../server/dist/auth/space-rights.js');
      assert.deepEqual(Object.values(NAMES).filter(n => n in TOOL_RIGHTS), []);
    });
  });

  describe('list_conflicts', () => {
    beforeEach(async () => {
      await acts.conflicts.seed({ id: 'c-s1' });
      await acts.conflicts.seed({ id: 'c-s2', original: 'two.txt', conflict: 'two.conflict-peer.txt' });
      await acts.conflicts.seed({ id: 'c-t1', space: T });
    });

    it('lists the conflicts of every space the token reads, with the total', async () => {
      const r = await call('list_conflicts', {}, READER());
      assert.deepEqual({ ids: r.structuredContent.conflicts.map(c => c.id).sort(), returned: r.structuredContent.returned,
        truncated: r.structuredContent.truncated, total: r.structuredContent.total, isError: r.isError },
      { ids: ['c-s1', 'c-s2', 'c-t1'], returned: 3, truncated: false, total: 3, isError: undefined });
      assert.match(r.content[0].text, /3/, 'the text does not name the number of conflicts');
    });

    it('maps `space` to the act\'s `spaceId`: a token reading both spaces, asked for one, gets that one', async () => {
      const r = await call('list_conflicts', { space: T }, READER());
      assert.deepEqual({ ids: r.structuredContent.conflicts.map(c => c.id), total: r.structuredContent.total }, { ids: ['c-t1'], total: 1 });
    });

    it('answers a copy conflict as the route does: its view, with the conflict path', async () => {
      const r = await call('list_conflicts', { space: S, limit: 1 }, READER());
      const row = r.structuredContent.conflicts[0];
      assert.deepEqual({ kind: row.kind, spaceId: row.spaceId, peerInstanceLabel: row.peerInstanceLabel, returned: r.structuredContent.returned,
        truncated: r.structuredContent.truncated, total: r.structuredContent.total },
      { kind: 'copy', spaceId: S, peerInstanceLabel: 'A peer', returned: 1, truncated: true, total: 2 });
      assert.match(row.conflictPath, /\.conflict-peer\.txt$/);
    });

    it('holds a large list to the MCP answer budget: whole rows, a prefix, `truncated`, and `total` still the whole count (round 2)', async () => {
      const { defaultBudgetChars } = await import('../../server/dist/brain/result-budget.js');
      // Newer than every seeded row, so the first rows listed are these.
      const at = (n) => new Date(Date.UTC(2030, 0, 1) + n * 1000).toISOString();
      await acts.door.coll(S, 'conflicts').insertMany(Array.from({ length: 400 }, (_, i) => ({
        _id: `big-${String(i).padStart(3, '0')}`, spaceId: S, originalPath: `folder/${'long-name-'.repeat(8)}${i}.txt`,
        conflictPath: `folder/${'long-name-'.repeat(8)}${i}.conflict-peer.txt`, peerInstanceId: 'a-peer', peerInstanceLabel: 'A peer', detectedAt: at(1000 - i),
      })));
      const r = await call('list_conflicts', { space: S }, READER());
      const body = r.structuredContent;
      const expectedPrefix = Array.from({ length: body.conflicts.length }, (_, i) => `big-${String(i).padStart(3, '0')}`);
      assert.deepEqual({ truncated: body.truncated, total: body.total, returnedIsRowCount: body.returned === body.conflicts.length, cut: body.conflicts.length < 400,
        ids: body.conflicts.map(c => c.id) },
      { truncated: true, total: 402, returnedIsRowCount: true, cut: true, ids: expectedPrefix });
      assert.ok(JSON.stringify(body.conflicts).length <= defaultBudgetChars('mcp') / 2, `the rows hold ${JSON.stringify(body.conflicts).length} characters, over their share of MCP's ${defaultBudgetChars('mcp')}`);
    });

    it('refuses a named space the token cannot reach with 403, as the route does', async () => {
      const reader = rights({ [S]: { dataQuality: 'read' } });
      assert.deepEqual(await refusalOf('list_conflicts', { space: T }, reader),
        { status: 403, message: `Token does not have access to space '${T}'` });
    });

    it('lists nothing for a token without the data-quality area, and does not refuse', async () => {
      const r = await call('list_conflicts', {}, rights({ [S]: { files: 'write' } }));
      assert.deepEqual({ conflicts: r.structuredContent.conflicts, total: r.structuredContent.total }, { conflicts: [], total: 0 });
    });
  });

  describe('get_conflict', () => {
    it('answers one conflict where the token may read the queue', async () => {
      await acts.conflicts.seed({ id: 'c-one' });
      const r = await call('get_conflict', { id: 'c-one' }, READER());
      assert.deepEqual({ id: r.structuredContent.id, kind: r.structuredContent.kind, originalPath: r.structuredContent.originalPath, spaceId: r.structuredContent.spaceId },
        { id: 'c-one', kind: 'copy', originalPath: 'doc.txt', spaceId: S });
    });

    it('refuses an id nobody holds with 404 and the route\'s sentence', async () => {
      assert.deepEqual(await refusalOf('get_conflict', { id: 'no-such' }, READER()), { status: 404, message: NOT_FOUND });
    });

    it('refuses a conflict in a space the token does not read with the same 404', async () => {
      await acts.conflicts.seed({ id: 'c-hidden', space: T });
      assert.deepEqual(await refusalOf('get_conflict', { id: 'c-hidden' }, rights({ [S]: { dataQuality: 'read' } })), { status: 404, message: NOT_FOUND });
    });
  });

  describe('resolve_conflict', () => {
    it('keep-local with data-quality and files write: answers resolved, deletes the copy, closes the record', async () => {
      await acts.conflicts.seed({ id: 'c-keep' });
      const r = await call('resolve_conflict', { id: 'c-keep', action: 'keep-local' }, WRITER());
      assert.deepEqual({ structured: r.structuredContent, isError: r.isError, kept: treeOf(S), open: await conflictIds(S) },
        { structured: { status: 'resolved' }, isError: undefined, kept: ['doc.txt'], open: [] });
      assert.match(r.content[0].text, /c-keep/, 'the text does not name the conflict');
    });

    it('refuses with 404 and the route\'s sentence a conflict the token may not change (files read), and changes nothing', async () => {
      await acts.conflicts.seed({ id: 'c-refused' });
      const before = { tree: treeOf(S), open: await conflictIds(S) };
      assert.deepEqual(await refusalOf('resolve_conflict', { id: 'c-refused', action: 'keep-local' }, FILES_READER()), { status: 404, message: NOT_FOUND });
      assert.deepEqual({ tree: treeOf(S), open: await conflictIds(S) }, before);
    });

    it('refuses an unknown id with the same 404', async () => {
      assert.deepEqual(await refusalOf('resolve_conflict', { id: 'no-such', action: 'keep-local' }, WRITER()), { status: 404, message: NOT_FOUND });
    });

    it('refuses an action the act does not know with 400 and the act\'s sentence', async () => {
      await acts.conflicts.seed({ id: 'c-bad' });
      assert.deepEqual(await refusalOf('resolve_conflict', { id: 'c-bad', action: 'shred' }, WRITER()),
        { status: 400, message: 'action: action must be one of: keep-local, keep-incoming, keep-both, save-to-space' });
    });

    it('refuses a save without a target with 400', async () => {
      await acts.conflicts.seed({ id: 'c-save' });
      assert.deepEqual(await refusalOf('resolve_conflict', { id: 'c-save', action: 'save-to-space' }, WRITER()),
        { status: 400, message: 'targetSpaceId: targetSpaceId is required for save-to-space action' });
    });

    it('refuses a save to a space the token cannot reach, and to one it may not write files in, with 403', async () => {
      await acts.conflicts.seed({ id: 'c-target' });
      const noFilesInT = rights({ [S]: { dataQuality: 'write', files: 'write' }, [T]: { dataQuality: 'write', files: 'read' } });
      assert.deepEqual({
        unreachable: await refusalOf('resolve_conflict', { id: 'c-target', action: 'save-to-space', targetSpaceId: 'elsewhere' }, WRITER()),
        readOnlyThere: await refusalOf('resolve_conflict', { id: 'c-target', action: 'save-to-space', targetSpaceId: T }, noFilesInT),
        open: await conflictIds(S),
      }, {
        unreachable: { status: 403, message: 'Token does not have access to target space' },
        readOnlyThere: { status: 403, message: 'Token does not have write access to files in the target space' },
        open: ['c-target'],
      });
    });

    it('saves the copy to the target space with write there, answering resolved', async () => {
      await acts.conflicts.seed({ id: 'c-moved' });
      const r = await call('resolve_conflict', { id: 'c-moved', action: 'save-to-space', targetSpaceId: T }, WRITER());
      assert.deepEqual({ structured: r.structuredContent, inS: treeOf(S), inT: treeOf(T), open: await conflictIds(S) },
        { structured: { status: 'resolved' }, inS: ['doc.txt'], inT: ['doc.conflict-peer.txt'], open: [] });
    });

    it('lets a failure the store or the file system throws propagate, and does not catch it into a text', async () => {
      // A record whose copy path is not a string (a row with no path at all is a row a crash left, which a resolution closes): the act cannot place a bytewise answer for it and throws, as for any fault of ours.
      await acts.door.coll(S, 'conflicts').insertOne({ _id: 'c-broken', spaceId: S, originalPath: 'doc.txt', conflictPath: 42, peerInstanceId: 'a-peer', peerInstanceLabel: 'A peer', detectedAt: T0 });
      await assert.rejects(() => call('resolve_conflict', { id: 'c-broken', action: 'keep-local' }, WRITER()),
        (err) => { assert.ok(!(err instanceof ToolRefusal), `a fault of ours was answered as a refusal: ${err?.message}`); return err instanceof Error; });
    });
  });

  describe('bulk_resolve_conflicts', () => {
    it('refuses 2001 ids with 400 and the act\'s sentence, before any is looked up', async () => {
      await acts.conflicts.seed({ id: 'b-first' });
      const ids = ['b-first', ...Array.from({ length: 2000 }, (_, i) => `ghost-${i}`)];
      assert.deepEqual(await refusalOf('bulk_resolve_conflicts', { ids, action: 'keep-local' }, WRITER()),
        { status: 400, message: 'ids: `ids` may hold at most 2000 entries (got 2001)' });
      assert.deepEqual(await conflictIds(S), ['b-first'], 'the cap refused after resolving the first id');
    });

    it('refuses no ids with 400', async () => {
      assert.deepEqual(await refusalOf('bulk_resolve_conflicts', { ids: [], action: 'keep-local' }, WRITER()), { status: 400, message: 'ids: ids must be a non-empty array' });
    });

    it('answers an id the token may not change as its own 404 entry, and resolves the others', async () => {
      await acts.conflicts.seed({ id: 'b-s' });
      await acts.conflicts.seed({ id: 'b-t', space: T });
      const r = await call('bulk_resolve_conflicts', { ids: ['b-s', 'b-t'], action: 'keep-local' }, FILES_READER());
      assert.deepEqual({ structured: r.structuredContent, isError: r.isError, inS: await conflictIds(S), inT: await conflictIds(T) },
        { structured: { resolved: 1, failed: [{ id: 'b-s', error: NOT_FOUND, status: 404 }] }, isError: undefined, inS: ['b-s'], inT: [] });
      assert.match(r.content[0].text, /Resolved 1 of 2 conflicts; 1 failed/, 'the text does not name the counts');
      assert.match(r.content[0].text, /b-s/, 'the text does not name the failure');
    });

    it('names at most the first 20 failures in the text, and all of them in structuredContent', async () => {
      await acts.conflicts.seed({ id: 'b-real' });
      const ghosts = Array.from({ length: 25 }, (_, i) => `ghost-${String(i).padStart(2, '0')}`);
      const r = await call('bulk_resolve_conflicts', { ids: ['b-real', ...ghosts], action: 'keep-local' }, WRITER());
      const text = r.content[0].text;
      assert.deepEqual({
        resolved: r.structuredContent.resolved,
        failedIds: r.structuredContent.failed.map(f => f.id),
        statuses: [...new Set(r.structuredContent.failed.map(f => f.status))],
        namedInText: ghosts.filter(g => text.includes(g)),
      }, { resolved: 1, failedIds: ghosts, statuses: [404], namedInText: ghosts.slice(0, 20) });
      assert.match(text, /Resolved 1 of 26 conflicts; 25 failed/, 'the text does not name the counts');
    });

    it('holds a bulk answer of 2000 failures to the MCP answer budget: whole entries, the count of all of them, and `failedTruncated` (round 2)', async () => {
      const { defaultBudgetChars } = await import('../../server/dist/brain/result-budget.js');
      const ids = Array.from({ length: 2000 }, (_, i) => `ghost-${String(i).padStart(4, '0')}`);
      const r = await call('bulk_resolve_conflicts', { ids, action: 'keep-local' }, WRITER());
      const body = r.structuredContent;
      assert.deepEqual({ resolved: body.resolved, failedTotal: body.failedTotal, failedTruncated: body.failedTruncated, cut: body.failed.length < 2000,
        ids: body.failed.map(f => f.id) },
      { resolved: 0, failedTotal: 2000, failedTruncated: true, cut: true, ids: ids.slice(0, body.failed.length) });
      assert.ok(JSON.stringify(body.failed).length <= defaultBudgetChars('mcp') / 2, `the failures hold ${JSON.stringify(body.failed).length} characters, over their share of MCP's ${defaultBudgetChars('mcp')}`);
      assert.match(r.content[0].text, /Resolved 0 of 2000 conflicts; 2000 failed/, 'the text counts the failures kept, not the failures there were');
    });

    it('refuses a save\'s target before any id, as the route does', async () => {
      await acts.conflicts.seed({ id: 'b-save' });
      assert.deepEqual(await refusalOf('bulk_resolve_conflicts', { ids: ['b-save'], action: 'save-to-space', targetSpaceId: 'elsewhere' }, WRITER()),
        { status: 403, message: 'Token does not have access to target space' });
      assert.deepEqual(await conflictIds(S), ['b-save']);
    });
  });

  describe('the link violations', () => {
    beforeEach(async () => {
      await acts.door.coll(S, 'link_violations').insertMany([violation(S, 'v-s1', '2026-09-02T00:00:00.000Z'), violation(S, 'v-s2', '2026-09-01T00:00:00.000Z')]);
      await acts.door.coll(T, 'link_violations').insertOne(violation(T, 'v-t1', '2026-09-03T00:00:00.000Z'));
    });
    const left = async () => ({ S: (await acts.door.coll(S, 'link_violations').find({}).project({ _id: 1 }).toArray()).map(d => d._id).sort(),
      T: (await acts.door.coll(T, 'link_violations').find({}).project({ _id: 1 }).toArray()).map(d => d._id).sort() });

    it('list_link_violations answers the rows of every space the token reads, newest first, and pages by skip', async () => {
      const all = await call('list_link_violations', {}, READER());
      const skipped = await call('list_link_violations', { skip: 1 }, READER());
      assert.deepEqual({
        all: all.structuredContent.violations.map(v => v._id), returned: all.structuredContent.returned, truncated: all.structuredContent.truncated,
        skipped: skipped.structuredContent.violations.map(v => v._id),
      }, { all: ['v-t1', 'v-s1', 'v-s2'], returned: 3, truncated: false, skipped: ['v-s1', 'v-s2'] });
    });

    it('list_link_violations pages two spaces without dropping or repeating a row: A holds more than a page, B holds older ones (round 2)', { timeout: 120_000 }, async () => {
      for (const sp of [S, T]) await acts.door.coll(sp, 'link_violations').deleteMany({});
      const at = (n) => new Date(Date.UTC(2026, 9, 1) + n * 1000).toISOString();
      const inA = Array.from({ length: 2100 }, (_, i) => violation(S, `va-${String(i).padStart(4, '0')}`, at(100_000 + i)));
      const inB = Array.from({ length: 50 }, (_, i) => violation(T, `vb-${String(i).padStart(4, '0')}`, at(i)));
      for (let batch = 0; batch * 1000 < inA.length; batch++) await acts.door.coll(S, 'link_violations').insertMany(inA.slice(batch * 1000, (batch + 1) * 1000));
      await acts.door.coll(T, 'link_violations').insertMany(inB);
      const newestFirst = [...inA, ...inB].sort((x, y) => y.detectedAt.localeCompare(x.detectedAt)).map(v => v._id);
      const pages = [];
      // A page is as many whole rows as the MCP answer budget holds, so the walk follows `skip += returned` until a page is not truncated.
      for (let skip = 0, guard = 0; guard < 400; guard++) {
        const r = (await call('list_link_violations', skip ? { skip } : {}, READER())).structuredContent;
        pages.push({ ids: r.violations.map(v => v._id), returned: r.returned, truncated: r.truncated });
        if (!r.truncated) break;
        assert.ok(r.returned > 0, 'a truncated page held no row: the walk would not move');
        skip += r.returned;
      }
      assert.deepEqual(pages.flatMap(p => p.ids), newestFirst, 'a row was dropped or repeated across the pages, or the pages are out of order');
      assert.equal(pages.at(-1).truncated, false, 'the walk did not reach the end of the list');
    });

    it('list_link_violations refuses a skip that is not a whole number with 400', async () => {
      assert.equal((await refusalOf('list_link_violations', { skip: -1 }, READER())).status, 400);
    });

    it('delete_link_violation dismisses one row where the token writes the queue', async () => {
      const r = await call('delete_link_violation', { id: 'v-s1' }, WRITER());
      assert.deepEqual({ isError: r.isError, structured: r.structuredContent, left: await left() }, { isError: undefined, structured: { dismissed: 1 }, left: { S: ['v-s2'], T: ['v-t1'] } });
    });

    it('delete_link_violation refuses an id nobody holds, and one the token only reads, with 404 and the route\'s sentence', async () => {
      const refused = { status: 404, message: 'Link violation not found' };
      assert.deepEqual({
        unknown: await refusalOf('delete_link_violation', { id: 'no-such' }, WRITER()),
        readOnly: await refusalOf('delete_link_violation', { id: 'v-s1' }, READER()),
        left: await left(),
      }, { unknown: refused, readOnly: refused, left: { S: ['v-s1', 'v-s2'], T: ['v-t1'] } });
    });

    it('clear_link_violations dismisses every row of the spaces the token writes the queue of, and says how many', async () => {
      const onlyS = rights({ [S]: { dataQuality: 'write' }, [T]: { dataQuality: 'read' } });
      const r = await call('clear_link_violations', {}, onlyS);
      assert.deepEqual({ structured: r.structuredContent, left: await left() }, { structured: { dismissed: 2 }, left: { S: [], T: ['v-t1'] } });
      assert.match(r.content[0].text, /2/);
    });
  });

  describe('the parts a hand-written tool forgets', () => {
    it('hands the act a caller carrying the token\'s id and label from the context, and its rights', async () => {
      const r = WRITER();
      // The caller builder every review tool shares (review-tool.ts, bundle-20 slice 5).
      const { callerOfToolCall } = await import('../../server/dist/mcp/tools/review-tool.js');
      const { onActed, ...caller } = callerOfToolCall(contextOf(tools['resolve_conflict'], {}, r));
      assert.equal(typeof onActed, 'function');
      assert.deepEqual(caller, { rights: r, tokenId: TOKEN_ID, tokenLabel: TOKEN_LABEL });
    });

    it('answers a call of a connection without a rights matrix as a token that holds nothing: 200 with nothing, or the 404', async () => {
      await acts.conflicts.seed({ id: 'c-nomatrix' });
      const listed = await call('list_conflicts', {}, undefined);
      assert.deepEqual({ conflicts: listed.structuredContent.conflicts, refused: await refusalOf('resolve_conflict', { id: 'c-nomatrix', action: 'keep-local' }, undefined) },
        { conflicts: [], refused: { status: 404, message: NOT_FOUND } });
      assert.deepEqual(await conflictIds(S), ['c-nomatrix']);
    });
  });
});
