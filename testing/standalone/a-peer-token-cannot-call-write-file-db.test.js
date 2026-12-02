/**
 * A peer-bound token cannot call `write_file`, on either tool door (bundle-62, Q-245).
 *
 * ## The defect
 *
 * A peer-bound token (`peerInstanceId`) is a SYNC credential: a peer uses `/api/sync/*` and the byte door, never a tool. `write_file` through
 * MCP or `POST /api/write_file` stored a file as this instance's own upload (authored here, announced, its metadata the caller's) for a token
 * that was only ever meant to deliver arrivals. The binding is known at `callTool` (`peerId`, read from the config token), before any handler.
 *
 * ## The rule
 *
 * `auth/peer-bound.ts` `peerTokenToolRefusal(peerId, toolName)` is the one question "may a peer-bound token call this tool?" (Q-244 widens it
 * to every user write door; this bundle names `write_file`). It stays the tool dispatcher's own refusal and the source gate below still holds
 * it to both call sites.
 *
 * ## What holds now (bundle-47, Q-244)
 *
 * Q-244 confines a peer-bound token to the sync doors: token resolution answers it `403 { code: 'peer_door' }` on every route but `/api/sync/*`,
 * `GET`/`POST /api/files/:spaceId` and `POST /api/notify`, `/mcp` included (an HTTP `403` with a JSON body, not a tool error result). So a peer
 * token's `write_file` never reaches the tool dispatcher on either door; it is refused first. The behavioural rows hold:
 *
 *  - on `POST /api/write_file` and on `/mcp` the peer-bound token is answered `403 peer_door` and nothing is written;
 *  - the refusal comes before any space is resolved, so it leaves no audit row that names the space (the operator's write, the control, does);
 *  - `tools/list` for that token is refused the same way, so it advertises no tool; the operator's lists `write_file`;
 *  - an operator token is not refused, and still writes.
 *
 * ## The source gate
 *
 * `callTool` (server/src/mcp/call-tool.ts) and `toolIsVisible` (server/src/mcp/tool-visibility.ts, the predicate that builds `tools/list`)
 * each call `peerTokenToolRefusal(`: the behavioural rows above pass with the call removed from the listing only if the listing never
 * mattered, and nothing else fails when `callTool` stops asking, so the call sites are read.
 *
 * Red against 0ac12bdd: the peer token writes the file (200) and `tools/list` offers `write_file`; `peerTokenToolRefusal` does not exist.
 *
 * Run: node --test testing/standalone/a-peer-token-cannot-call-write-file-db.test.js
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { openPullDoor, PEER } from './_pull-door.mjs';
import { listenApp } from '../_shared/in-process-app.mjs';
import { auditRowsOf, untilAuditWritesLanded } from './_audit-rows.mjs';
import { stripComments } from './_strip-comments.mjs';
import { bodyOf } from './_structural-window.mjs';
import { SERVER_CODE_ROOTS } from './_sources.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();
const S = 'peerwrite';
const P = 'peer-wrote.txt';

let door, server, peerKey, adminKey, mongo, peerRecord, adminRecord, callTool;

/**
 * The review queues' write tools (Q-86, Q-1041, Q-1042, bundle-20 M3): each changes this instance's own queue or records as an operator's
 * act, so a peer-bound token is refused it by the dispatcher's one question, `peerTokenToolRefusal`, like `write_file`. A row per tool:
 * Q-244 refuses a peer token at `/mcp` before the dispatcher, so the rows ask `callTool` itself, the layer that stays the tool's own answer.
 */
const REVIEW_WRITE_TOOLS = ['resolve_conflict', 'bulk_resolve_conflicts', 'delete_link_violation', 'clear_link_violations', 'merge_duplicate',
  'dismiss_duplicate', 'reopen_duplicate', 'scan_contradictions', 'resolve_contradiction', 'dismiss_contradiction', 'reopen_contradiction'];

/** One call through the dispatch as the token `record`: `{ status, text }`. */
async function dispatch(record, name, args) {
  const out = await callTool({ name, args, caller: { rights: record.rights, tokenId: record.id, tokenLabel: record.name, ip: '127.0.0.1', authMethod: 'pat', oidcSubject: null, transport: 'mcp' } });
  return { status: out.status, text: (out.result.content ?? []).map(c => c.text ?? '').join('\n') };
}

/** One MCP request as `key`. */
async function rpc(key, method, params) {
  const r = await fetch(`${server.url}/mcp`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const raw = await r.text();
  const data = raw.startsWith('event:') || raw.startsWith('data:') ? raw.split('\n').find(l => l.startsWith('data:'))?.slice(5) ?? '{}' : raw;
  return { ...JSON.parse(data), httpStatus: r.status };
}
const mcpWrite = async (key) => {
  const out = await rpc(key, 'tools/call', { name: 'write_file', arguments: { space: S, path: P, content: 'hello' } });
  return { status: out.httpStatus, code: out.code, isError: out.result?.isError === true, text: (out.result?.content ?? []).map(c => c.text ?? '').join('\n'), sc: out.result?.structuredContent ?? {} };
};
const restWrite = async (key) => {
  const r = await fetch(`${server.url}/api/write_file`, {
    method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ space: S, path: P, content: 'hello' }),
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const written = () => fs.existsSync(path.join(process.env['DATA_ROOT'], 'files', S, P));

/** The two tool doors, so a rule stated over doors holds for each. */
const DOORS = () => [
  { name: 'MCP write_file', call: mcpWrite, refused: (a) => a.status === 403 && a.code === 'peer_door', ok: (a) => a.status === 200 && !a.isError },
  { name: 'POST /api/write_file', call: restWrite, refused: (a) => a.status === 403 && a.body?.code === 'peer_door', ok: (a) => a.status < 300 },
];

/** The rows the audit log holds that name the space and belong to a file write, once the writer has settled. */
const writeRows = async () => (await auditRowsOf(mongo, { spaceId: S })).filter(r => /write_file/.test(r.path ?? '') || /file/.test(r.operation ?? ''));

describe('a peer-bound token cannot call write_file', { skip }, () => {
  before(async () => {
    door = await openPullDoor({ suite: 'peerwrite', spaces: [S] });
    mongo = await import('../../server/dist/db/mongo.js');
    const tokens = await import('../../server/dist/auth/tokens.js');
    const { SPACE_AREAS } = await import('../../server/dist/config/rights-shape.js');
    const area = Object.fromEntries(SPACE_AREAS.map(a => [a, 'write']));
    const peer = await tokens.createToken({ name: 'peer', peerInstanceId: PEER, rights: { instanceAdmin: false, createSpaces: false, floor: null, perSpace: { [S]: area } } });
    peerKey = peer.plaintext;
    peerRecord = peer.record;
    const admin = await tokens.createToken({ name: 'admin', admin: true });
    adminKey = admin.plaintext;
    adminRecord = admin.record;
    ({ callTool } = await import('../../server/dist/mcp/call-tool.js'));
    server = await listenApp();
  });
  after(async () => { await server?.close(); await door?.close(); });
  beforeEach(async () => {
    await door.reset();
    fs.rmSync(path.join(process.env['DATA_ROOT'], 'files', S), { recursive: true, force: true });
    await untilAuditWritesLanded();
    await mongo.getDb().collection('audit_log').deleteMany({});
  });

  for (const d of DOORS()) {
    it(`${d.name}: a peer-bound token is refused 403 peer_door and nothing is written`, async () => {
      const a = await d.call(peerKey);
      assert.ok(d.refused(a), `a peer-bound token's write_file was not refused as a peer: ${JSON.stringify(a)}`);
      assert.equal(written(), false, 'the refused call wrote the file');
    });

    it(`${d.name}: the refused call is stopped before any space is resolved, so no audit row names the space`, async () => {
      const a = await d.call(peerKey);
      assert.ok(d.refused(a), `a peer-bound token's write_file was not refused as a peer: ${JSON.stringify(a)}`);
      assert.deepEqual((await writeRows()).map(r => [r.operation, r.status]), [], 'the refused call left an audit row naming the space');
    });

    it(`${d.name}: an operator token still writes, and its write is the audit row the peer's refusal does not leave`, async () => {
      const a = await d.call(adminKey);
      assert.ok(d.ok(a), `an operator's write_file was refused: ${JSON.stringify(a)}`);
      assert.equal(written(), true, 'the operator\'s write did not land');
      assert.ok((await writeRows()).length >= 1, 'the operator\'s write left no audit row naming the space: the probe cannot see a row');
    });
  }

  for (const tool of REVIEW_WRITE_TOOLS) {
    it(`${tool}: the dispatcher refuses a peer-bound token 403 as a peer, and an operator is not refused as one`, async () => {
      const args = { id: 'peer-review-id', ids: ['peer-review-id'], action: 'keep-local', resolution: 'edited' };
      const own = Object.fromEntries(Object.entries(args).filter(([k]) => ({
        resolve_conflict: ['id', 'action'], bulk_resolve_conflicts: ['ids', 'action'], resolve_contradiction: ['id', 'resolution'],
        clear_link_violations: [], scan_contradictions: [],
      }[tool] ?? ['id']).includes(k)));
      const peer = await dispatch(peerRecord, tool, own);
      assert.deepEqual([peer.status, /is bound to a peer|this token is bound to a peer/.test(peer.text)], [403, true], `a peer-bound token's ${tool}: ${peer.status} ${peer.text}`);
      const operator = await dispatch(adminRecord, tool, own);
      assert.ok(!/bound to a peer/.test(operator.text) && !/Unknown tool/.test(operator.text), `an operator's ${tool} was refused as a peer or is unknown: ${operator.status} ${operator.text}`);
    });
  }

  it('tools/list for the peer-bound token is refused 403 peer_door, so it offers no tool; the operator\'s offers write_file', async () => {
    const operator = await rpc(adminKey, 'tools/list', {});
    assert.ok((operator.result?.tools ?? []).some(t => t.name === 'write_file'), 'the operator\'s listing does not offer write_file: the probe is broken');
    const peer = await rpc(peerKey, 'tools/list', {});
    assert.equal(peer.httpStatus, 403, `tools/list answered a peer-bound token ${peer.httpStatus}`);
    assert.equal(peer.code, 'peer_door');
    assert.equal(peer.result, undefined, 'tools/list advertises tools to a peer-bound token');
  });
});

describe('the dispatch and the listing both ask the one peer-token question (source gate)', () => {
  it('every toolIsVisible( call in server/src passes the peer binding, so no listing (tools/list, the instructions, help) offers a refused tool', () => {
    // The `help` tool built its list with `toolIsVisible(t, ctx.rights)`, so a peer-bound token's help offered write_file while the
    // dispatcher refused it (bundle-62 pre-ship sweep). A call with two arguments is that gap; the third must be the binding.
    const roots = SERVER_CODE_ROOTS;
    const files = [];
    const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (p.endsWith('.ts')) files.push(p); } };
    for (const root of roots) walk(root);
    const calls = [];
    for (const f of files) {
      const src = stripComments(readFileSync(f, 'utf8'));
      // The declaration (`function toolIsVisible(`) is not a call: the lookbehind leaves it out without reading a window behind the match.
      for (const m of src.matchAll(/(?<!function )\btoolIsVisible\(([^()]*(?:\([^()]*\)[^()]*)*)\)/g)) {
        calls.push({ f, args: m[1].split(',').map(s => s.trim()).filter(Boolean) });
      }
    }
    assert.ok(calls.length >= 3, `only ${calls.length} toolIsVisible( call(s) found: the scan is wrong, not the code`);
    const short = calls.filter(c => c.args.length < 3).map(c => `${c.f}: toolIsVisible(${c.args.join(', ')})`);
    assert.deepEqual(short, [], 'a listing built without the peer binding offers a tool the dispatcher refuses that token');
  });

  it('callTool and toolIsVisible each call peerTokenToolRefusal(', () => {
    // `toolIsVisible` lives in tool-visibility.ts (the predicate `tools/list` is built from), not in call-tool.ts.
    const gate = (file, fn) => {
      const body = bodyOf(stripComments(readFileSync(file, 'utf8')), fn);
      assert.match(body, /\bpeerTokenToolRefusal\(/, `${fn} (${file}) does not call peerTokenToolRefusal( — a peer-bound token's tool rule would live in one door only`);
    };
    gate('server/src/mcp/call-tool.ts', 'callTool');
    gate('server/src/mcp/tool-visibility.ts', 'toolIsVisible');
  });

  it('the one function is defined in auth/peer-bound.ts, beside peerBoundTo', () => {
    assert.match(stripComments(readFileSync('server/src/auth/peer-bound.ts', 'utf8')), /export function peerTokenToolRefusal\(/);
  });
});
