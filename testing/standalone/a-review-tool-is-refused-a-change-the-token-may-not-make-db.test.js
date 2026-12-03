/**
 * A review-queue tool, called through the dispatch every MCP call and `POST /api/<tool>` run, is refused every change its token may not
 * make, and nothing changes (Q-86, Q-1041, Q-1042; T6 of bundle-20).
 *
 * ## The rule
 *
 * The sixteen tools of the conflict, duplicate and contradiction queues (`server/src/mcp/tools/{conflicts,duplicates,contradictions}.ts`)
 * are registered, and through `callTool` (the dispatcher, not a handler called directly) each answers what the rights of its token allow:
 *
 *  - a token with no `dataQuality` rung sees an empty queue and is answered `404` for every id it names, `403` for a queue it names by
 *    `space`; a scan over a space it may not write scans none (`scannedSpaces: 0`); a whole-set clear removes nothing;
 *  - a token with no write rung anywhere (read-only) is refused every write tool `403` before the handler runs;
 *  - a named `space` the token cannot reach is refused `403` on every tool that takes one;
 *  - a peer-bound token (a sync credential) is refused every one of the sixteen `403`, in the peer sentence;
 *  - the three tools that change another area ask that area's write right in the record's space (Q-364): with `dataQuality: read`, and
 *    with `dataQuality: write` without the second area, `resolve_conflict` (files), `merge_duplicate` (knowledge) and
 *    `resolve_contradiction` (knowledge) are `404` and nothing changes; with both rights each succeeds;
 *  - the same holds on `POST /api/<tool>` over HTTP with a real token;
 *  - a bulk resolve of 2000 ids answers each id's failure in `structuredContent`, and its text names the counts and the first 20 only.
 *
 * Every expected status and body is written here by hand per row; the set of tools is checked against what the three modules export, so a
 * seventeenth tool fails the table until it has its rows.
 *
 * Seen red on 0a2db3478: every call answers `404` "Unknown tool" (the tools are not registered).
 *
 * Run: node --test testing/standalone/a-review-tool-is-refused-a-change-the-token-may-not-make-db.test.js (own database, after the server build)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { openFileActDoors } from './_file-act-doors.mjs';
import { build } from './_push-door.mjs';
import { listenApp } from '../_shared/in-process-app.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();
/** S holds every queue row; T is a space only some tokens reach. */
const S = 'rtr-s';
const T = 'rtr-t';
const T0 = '2026-09-01T00:00:00.000Z';
const PARTS = ['files', 'conflicts', 'link_violations', 'entities', 'facts', 'edges', 'dupe_candidates', 'contradiction_candidates'];

/** The seeded ids. */
const CONFLICT = 'rtr-conflict';
const VIOLATION = 'rtr-violation';
const OLDER = 'rtr-older';
const NEWER = 'rtr-newer';
const DUPE = 'rtr-dupe';
const DUPE_DISMISSED = 'rtr-dupe-dismissed';
const FACT_A = 'rtr-fact-a';
const FACT_B = 'rtr-fact-b';
const CONTRA = `${FACT_A}:${FACT_B}`;
const CONTRA_DISMISSED = 'rtr-contra-dismissed';

/** The sixteen tools, each with the arguments its rows call it with. */
const TOOLS = {
  list_conflicts: {},
  get_conflict: { id: CONFLICT },
  resolve_conflict: { id: CONFLICT, action: 'keep-local' },
  bulk_resolve_conflicts: { ids: [CONFLICT], action: 'keep-local' },
  list_link_violations: {},
  delete_link_violation: { id: VIOLATION },
  clear_link_violations: {},
  list_duplicates: {},
  merge_duplicate: { id: DUPE },
  dismiss_duplicate: { id: DUPE },
  reopen_duplicate: { id: DUPE_DISMISSED },
  list_contradictions: {},
  scan_contradictions: {},
  resolve_contradiction: { id: CONTRA, resolution: 'edited' },
  dismiss_contradiction: { id: CONTRA },
  reopen_contradiction: { id: CONTRA_DISMISSED },
};
const WRITE_TOOLS = ['resolve_conflict', 'bulk_resolve_conflicts', 'delete_link_violation', 'clear_link_violations', 'merge_duplicate',
  'dismiss_duplicate', 'reopen_duplicate', 'scan_contradictions', 'resolve_contradiction', 'dismiss_contradiction', 'reopen_contradiction'];
const SPACE_TOOLS = ['list_conflicts', 'list_duplicates', 'list_contradictions', 'scan_contradictions'];

/**
 * What a token with no `dataQuality` rung (knowledge and files write in S) is answered, per tool: the status, and the part of the body
 * that says what it saw or did (`seen`), written by hand.
 */
const WITHOUT_DATA_QUALITY = {
  list_conflicts: { status: 200, seen: [] },
  get_conflict: { status: 404 },
  resolve_conflict: { status: 404 },
  bulk_resolve_conflicts: { status: 200, seen: { resolved: 0, failed: [[CONFLICT, 404]] } },
  list_link_violations: { status: 200, seen: [] },
  delete_link_violation: { status: 404 },
  clear_link_violations: { status: 200, seen: 0 },
  list_duplicates: { status: 200, seen: [] },
  merge_duplicate: { status: 404 },
  dismiss_duplicate: { status: 404 },
  reopen_duplicate: { status: 404 },
  list_contradictions: { status: 200, seen: [] },
  scan_contradictions: { status: 200, seen: 0 },
  resolve_contradiction: { status: 404 },
  dismiss_contradiction: { status: 404 },
  reopen_contradiction: { status: 404 },
};

/** The part of a 200 body a row compares. */
function seenOf(tool, body) {
  switch (tool) {
    case 'list_conflicts': return body.conflicts.map(c => c.id);
    case 'bulk_resolve_conflicts': return { resolved: body.resolved, failed: body.failed.map(f => [f.id, f.status]) };
    case 'list_link_violations': return body.violations.map(v => v._id);
    case 'clear_link_violations': return body.dismissed;
    case 'list_duplicates': return body.duplicates.map(d => d.id);
    case 'list_contradictions': return body.contradictions.map(c => c.id);
    case 'scan_contradictions': return body.scannedSpaces;
    default: return undefined;
  }
}

let acts, callTool, tokens, server;
let serial = 0;

const rights = (perSpace) => acts.conflicts.rightsFor(perSpace);
const coll = (part) => acts.door.coll(S, part);

/** One call through the dispatch, as MCP (or the REST tool door, by `transport`) makes it: `{ status, text, body }`. */
async function call(name, args, r, { tokenId, transport = 'mcp' } = {}) {
  const id = tokenId ?? `rtr-token-${++serial}`;
  const out = await callTool({ name, args, caller: { rights: r, ip: '127.0.0.1', authMethod: 'pat', oidcSubject: null, transport, tokenId: id, tokenLabel: id } });
  return { status: out.status, text: (out.result.content ?? []).map(c => c.text ?? '').join('\n'), body: out.result.structuredContent ?? {} };
}

/** Everything a review tool could change in S: the files tree, every queue row's status, the records and the edges. */
async function state() {
  const root = acts.rootOf(S);
  const tree = fs.existsSync(root) ? fs.readdirSync(root, { recursive: true }).map(p => String(p).replace(/\\/g, '/')).sort() : [];
  const rows = async (part, fields) => (await coll(part).find({}).sort({ _id: 1 }).toArray()).map(d => fields.map(f => d[f] ?? null));
  return {
    tree,
    conflicts: await rows('conflicts', ['_id']),
    violations: await rows('link_violations', ['_id']),
    entities: await rows('entities', ['_id']),
    facts: await rows('facts', ['_id', 'superseded']),
    edges: await rows('edges', ['_id']),
    dupes: await rows('dupe_candidates', ['_id', 'status']),
    contradictions: await rows('contradiction_candidates', ['_id', 'status']),
  };
}

async function seed() {
  await acts.conflicts.seed({ id: CONFLICT, space: S });
  await coll('link_violations').insertOne({ _id: VIOLATION, spaceId: S, docId: 'doc-v', docType: 'fact', field: 'from', reason: 'a reason', peerInstanceId: 'a-peer', detectedAt: T0 });
  await coll('entities').insertMany([
    { ...build.entity(S, OLDER, 1), name: 'Acme Ltd', type: 'organisation' },
    { ...build.entity(S, NEWER, 2), name: 'Acme Limited', type: 'organisation' },
  ]);
  await coll('dupe_candidates').insertMany([
    { _id: DUPE, spaceId: S, type: 'entity', aId: OLDER, aSummary: 'Acme Ltd', aSeq: 1, bId: NEWER, bSummary: 'Acme Limited', bSeq: 2, score: 0.97, status: 'open', detectedAt: T0, updatedAt: T0 },
    { _id: DUPE_DISMISSED, spaceId: S, type: 'entity', aId: 'x1', aSummary: 'X', aSeq: 1, bId: 'x2', bSummary: 'X', bSeq: 1, score: 0.9, status: 'dismissed', detectedAt: T0, updatedAt: T0 },
  ]);
  await coll('facts').insertMany([build.fact(S, FACT_A, 10), build.fact(S, FACT_B, 11)]);
  await coll('contradiction_candidates').insertMany([
    { _id: CONTRA, spaceId: S, type: 'fact', aId: FACT_A, aSummary: 'A says 8080', aSeq: 10, bId: FACT_B, bSummary: 'B says 9090', bSeq: 11, basis: 'nli', confidence: 0.9, status: 'open', detectedAt: T0, updatedAt: T0 },
    { _id: CONTRA_DISMISSED, spaceId: S, type: 'fact', aId: 'y1', aSummary: 'Y', aSeq: 1, bId: 'y2', bSummary: 'Z', bSeq: 1, basis: 'nli', confidence: 0.8, status: 'dismissed', detectedAt: T0, updatedAt: T0 },
  ]);
}

describe('a review tool is refused a change its token may not make, through the dispatch (Q-86, Q-1041, Q-1042)', { skip }, () => {
  before(async () => {
    acts = await openFileActDoors({ suite: 'reviewtoolrefused', space: S, otherSpaces: [T] });
    ({ callTool } = await import('../../server/dist/mcp/call-tool.js'));
    tokens = await import('../../server/dist/auth/tokens.js');
  });
  after(async () => { await server?.close(); await acts?.close(); });
  beforeEach(async () => {
    for (const sp of [S, T]) {
      for (const part of PARTS) await acts.door.coll(sp, part).deleteMany({});
      fs.rmSync(acts.rootOf(sp), { recursive: true, force: true });
      fs.mkdirSync(acts.rootOf(sp), { recursive: true });
    }
    await seed();
  });

  it('the table names exactly the tools the three queue modules export', async () => {
    const exported = [];
    for (const m of ['conflicts', 'duplicates', 'contradictions']) {
      const mod = await import(`../../server/dist/mcp/tools/${m}.js`);
      for (const [key, value] of Object.entries(mod)) if (key.endsWith('Tool') && value && typeof value === 'object') exported.push(value.name);
    }
    assert.deepEqual(exported.sort(), Object.keys(TOOLS).sort());
    assert.deepEqual(Object.keys(WITHOUT_DATA_QUALITY).sort(), Object.keys(TOOLS).sort());
  });

  it('a token without dataQuality sees an empty queue, is answered 404 for every id it names, and nothing changes', async () => {
    const r = rights({ [S]: { knowledge: 'write', files: 'write' } });
    const before_ = await state();
    const answered = {};
    for (const [tool, args] of Object.entries(TOOLS)) {
      const a = await call(tool, args, r);
      answered[tool] = a.status === 200 ? { status: 200, seen: seenOf(tool, a.body) } : { status: a.status };
    }
    assert.deepEqual(answered, WITHOUT_DATA_QUALITY);
    assert.deepEqual(await state(), before_, 'a call of a token without dataQuality changed something');
  });

  it('a token without dataQuality naming the queue\'s space is refused 403 on every list, and scans none', async () => {
    const r = rights({ [S]: { knowledge: 'write', files: 'write' } });
    const answered = {};
    for (const tool of SPACE_TOOLS) {
      const a = await call(tool, { space: S }, r);
      answered[tool] = a.status === 200 ? { status: 200, seen: seenOf(tool, a.body) } : { status: a.status };
    }
    assert.deepEqual(answered, {
      list_conflicts: { status: 403 }, list_duplicates: { status: 403 }, list_contradictions: { status: 403 },
      scan_contradictions: { status: 200, seen: 0 },
    });
  });

  it('a read-only token is refused every write tool 403 before the tool runs, and nothing changes', async () => {
    const r = rights({ [S]: { knowledge: 'read', files: 'read', dataQuality: 'read', schema: 'read' } });
    const before_ = await state();
    const answered = {};
    for (const tool of WRITE_TOOLS) {
      const a = await call(tool, TOOLS[tool], r);
      answered[tool] = [a.status, /mutates, and this token holds no write rung/.test(a.text)];
    }
    assert.deepEqual(answered, Object.fromEntries(WRITE_TOOLS.map(t => [t, [403, true]])));
    assert.deepEqual(await state(), before_);
  });

  it('a named space the token cannot reach is refused 403 on every tool that takes one', async () => {
    const r = rights({ [S]: { dataQuality: 'write', knowledge: 'write', files: 'write' } });
    const answered = {};
    for (const tool of SPACE_TOOLS) {
      const a = await call(tool, { space: T }, r);
      // The control: the same call naming the space it reaches answers, so the 403 is the reach and not the tool.
      const control = await call(tool, { space: S }, r);
      answered[tool] = [a.status, a.text.includes(`token does not have access to '${T}'`) && control.status === 200];
    }
    assert.deepEqual(answered, Object.fromEntries(SPACE_TOOLS.map(t => [t, [403, true]])));
  });

  it('a peer-bound token is refused every one of the sixteen 403, in the peer sentence, and nothing changes', async () => {
    const area = { dataQuality: 'write', knowledge: 'write', files: 'write', schema: 'write' };
    const made = await tokens.createToken({ name: `rtr-peer-${++serial}`, peerInstanceId: 'rtr-peer', rights: rights({ [S]: area }) });
    const before_ = await state();
    const answered = {};
    for (const [tool, args] of Object.entries(TOOLS)) {
      const a = await call(tool, args, made.record.rights, { tokenId: made.record.id });
      answered[tool] = [a.status, /bound to a peer/.test(a.text)];
    }
    assert.deepEqual(answered, Object.fromEntries(Object.keys(TOOLS).map(t => [t, [403, true]])));
    assert.deepEqual(await state(), before_);
  });

  /** The three tools that change another area, the area, and what success leaves. */
  const SECOND_AREA = {
    resolve_conflict: { area: 'files', done: (s) => s.conflicts.length === 0 && !s.tree.includes('doc.conflict-peer.txt') },
    merge_duplicate: { area: 'knowledge', done: (s) => s.entities.map(e => e[0]).join() === OLDER && s.dupes.find(d => d[0] === DUPE)?.[1] === 'resolved' },
    resolve_contradiction: { area: 'knowledge', done: (s) => s.contradictions.find(c => c[0] === CONTRA)?.[1] === 'resolved' },
  };
  const otherArea = (area) => (area === 'files' ? 'knowledge' : 'files');
  /** The act's own not-found sentence for each, so a 404 is the act's refusal and never an unknown tool's. */
  const NOT_FOUND = { resolve_conflict: 'Conflict not found', merge_duplicate: 'Duplicate candidate not found', resolve_contradiction: 'Contradiction candidate not found' };

  for (const [tool, { area, done }] of Object.entries(SECOND_AREA)) {
    it(`${tool}: dataQuality read is 404 and nothing changes`, async () => {
      const r = rights({ [S]: { dataQuality: 'read', [area]: 'write', [otherArea(area)]: 'write' } });
      const before_ = await state();
      const a = await call(tool, TOOLS[tool], r);
      assert.deepEqual([a.status, a.text.includes(NOT_FOUND[tool])], [404, true], a.text);
      assert.deepEqual(await state(), before_);
    });

    it(`${tool}: dataQuality write without ${area} write is 404 and nothing changes`, async () => {
      const r = rights({ [S]: { dataQuality: 'write', [area]: 'read', [otherArea(area)]: 'write' } });
      const before_ = await state();
      const a = await call(tool, TOOLS[tool], r);
      assert.deepEqual([a.status, a.text.includes(NOT_FOUND[tool])], [404, true], a.text);
      assert.deepEqual(await state(), before_);
    });

    it(`${tool}: dataQuality write and ${area} write resolve it`, async () => {
      const r = rights({ [S]: { dataQuality: 'write', [area]: 'write' } });
      const a = await call(tool, TOOLS[tool], r);
      assert.equal(a.status, 200, a.text);
      assert.ok(done(await state()), `${tool} answered 200 and did not do its change: ${JSON.stringify(await state())}`);
    });
  }

  it('POST /api/resolve_contradiction answers the same with a real token: 404 without knowledge write, 200 with it', async () => {
    server ??= await listenApp();
    const post = async (r) => {
      const { plaintext } = await tokens.createToken({ name: `rtr-http-${++serial}`, rights: r });
      const res = await fetch(`${server.url}/api/resolve_contradiction`, {
        method: 'POST', headers: { Authorization: `Bearer ${plaintext}`, 'Content-Type': 'application/json' }, body: JSON.stringify(TOOLS.resolve_contradiction),
      });
      return { status: res.status, body: await res.json().catch(() => ({})) };
    };
    const before_ = await state();
    const refused = await post(rights({ [S]: { dataQuality: 'write', knowledge: 'read' } }));
    assert.deepEqual([refused.status, /Contradiction candidate not found/.test(JSON.stringify(refused.body))], [404, true], JSON.stringify(refused.body));
    assert.deepEqual(await state(), before_);
    const ok = await post(rights({ [S]: { dataQuality: 'write', knowledge: 'write' } }));
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal((await state()).contradictions.find(c => c[0] === CONTRA)?.[1], 'resolved');
  });

  it('a bulk resolve of 2000 ids answers the failures the answer budget holds in structuredContent, counts all 2000, and names the first 20 in its text', async () => {
    const ids = Array.from({ length: 2000 }, (_, i) => `rtr-missing-${String(i).padStart(4, '0')}`);
    const a = await call('bulk_resolve_conflicts', { ids, action: 'keep-local' }, rights({ [S]: { dataQuality: 'write', files: 'write' } }));
    assert.equal(a.status, 200, a.text);
    // The budget (round 2) holds `failed` to whole entries in order; the count of every failure and the cut are said beside it.
    assert.deepEqual({ resolved: a.body.resolved, failedTotal: a.body.failedTotal, failedTruncated: a.body.failedTruncated, cut: a.body.failed.length < 2000,
      listed: a.body.failed.map(f => f.id), statuses: [...new Set(a.body.failed.map(f => f.status))] },
    { resolved: 0, failedTotal: 2000, failedTruncated: true, cut: true, listed: ids.slice(0, a.body.failed.length), statuses: [404] });
    const lines = a.text.split('\n');
    assert.equal(lines[0], 'Resolved 0 of 2000 conflicts; 2000 failed.');
    assert.deepEqual(lines.slice(1, 21).map(l => l.split(':')[0]), ids.slice(0, 20).map(id => `- ${id}`));
    assert.equal(lines.length, 22, 'the text names more than the first 20 failures');
    assert.match(lines[21], /1980 more failures \(not all listed in structuredContent/);
  });
});
