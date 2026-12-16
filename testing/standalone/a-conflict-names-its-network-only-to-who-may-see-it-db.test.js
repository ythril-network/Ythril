/**
 * A conflict copy records the network it came through, and names it only to a token that may see that network (bundle-423, Q-84: S3, finding 1).
 *
 * ## The rule
 *
 * - The pull records the network of its cycle on the conflict (`networkId`).
 * - The peer upload door records the network the sender names, only when that network is configured here and carries this space with
 *   this peer. A sender that names none, or one that does not carry the space with it (an unknown id, another network's id), is a door
 *   that knows none: it records the single network carrying the space with the peer (the fallback the webhook shares), never the name
 *   it was sent.
 * - The push engine names the network it pushes over in each upload (`networkId`), and a metadata conflict keeps the network that first
 *   delivered the loss when another network's member delivers it again.
 * - On read, `networkId` and `networkLabel` are the network's only for a caller that may see it (`visibleNetworks`: `networks: read` on
 *   every space it carries, or the instance admin). For any other caller both read `null`, so a network it cannot see stays hidden. The
 *   REST list and get and the MCP `list_conflicts` and `get_conflict` answer alike.
 *
 * The pull and the upload are the real engine and the real upload door, against the pull door's fake peer (`_pull-door.mjs`) and the
 * app on a real listener; the records read are written by the writer, never seeded with a `kind` production does not write.
 *
 * ## Seen red
 *
 * On 85adc78d2 no door records a network and no view answers `networkId` or `networkLabel`.
 *
 * Run: node --test testing/standalone/a-conflict-names-its-network-only-to-who-may-see-it-db.test.js (own database, after `npm run build:server`)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { openPullDoor, PEER, PEER_LABEL, LATERAL, LATERAL_LABEL } from './_pull-door.mjs';
import { listenApp } from '../_shared/in-process-app.mjs';
import { fakeRes } from './_vote-round-instance.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();
const SUITE = 'cnet';
const S = 'cnet';
/** The network the pull door configures: it carries S with PEER. */
const NET = `${SUITE}-net`;
const NET_LABEL = 'Pull-door network';
const sha = (s) => createHash('sha256').update(s).digest('hex');

let door, server, peerKey, adminKey, router, tools, ADMIN, none;

/** Rights over S only: `{ area: rung }` on top of none. */
const rightsOn = (areas) => ({ instanceAdmin: false, createSpaces: false, floor: null, perSpace: { [S]: { ...none, ...areas } } });

async function rest(route, params, query, rights) {
  const layer = router.stack.find(l => l.route?.path === route && l.route.methods['get']);
  assert.ok(layer, `no GET ${route} on the conflicts router — re-anchor this test`);
  const res = fakeRes();
  await layer.route.stack.at(-1).handle({ method: 'GET', params, query, body: {}, headers: {}, ip: '127.0.0.1', get: () => undefined,
    authToken: { id: 't', name: 'test', rights } }, res);
  assert.equal(res.code, 200, `GET ${route} answered ${res.code}: ${JSON.stringify(res.body)}`);
  return res.body;
}
const contextOf = (tool, args, rights) => ({
  args, callSpace: typeof args['space'] === 'string' ? args['space'] : '', callSpaces: typeof args['space'] === 'string' ? [args['space']] : [],
  name: tool.name, transport: 'mcp', cfg: {}, accessibleSpaces: [], accessibleSpaceIds: [S], rights,
  viewReads: new Map(), rateKey: SUITE, actor: { tokenId: 't', tokenLabel: 't' },
});

/** What each door answers of the one conflict's network, as `rights`: list and get, REST and MCP. */
async function networkSeen(rights) {
  const pick = (v) => ({ networkId: v?.networkId, networkLabel: v?.networkLabel });
  const listed = await rest('/', {}, { spaceId: S }, rights);
  const id = listed.conflicts[0]?.id;
  assert.ok(id, 'fixture: the token lists no conflict, so nothing can say what it sees of the network');
  const got = await rest('/:id', { id }, {}, rights);
  const mcpList = (await tools.list.handle(contextOf(tools.list, { space: S }, rights))).structuredContent;
  const mcpGet = (await tools.get.handle(contextOf(tools.get, { id }, rights))).structuredContent;
  return { restList: pick(listed.conflicts[0]), restGet: pick(got), mcpList: pick(mcpList.conflicts[0]), mcpGet: pick(mcpGet) };
}
const everywhere = (seen) => ({ restList: seen, restGet: seen, mcpList: seen, mcpGet: seen });

/** One peer upload of `text` at `p`, naming `networkId` when given. */
async function push(p, text, networkId) {
  const q = new URLSearchParams({ path: p, ...(networkId !== undefined ? { networkId } : {}) });
  const r = await fetch(`${server.url}/api/files/${S}?${q}`, { method: 'POST',
    headers: { Authorization: `Bearer ${peerKey}`, 'Content-Type': 'application/octet-stream' }, body: Buffer.from(text) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
async function putLocal(p, text) {
  const r = await fetch(`${server.url}/api/files/${S}?path=${encodeURIComponent(p)}`, { method: 'POST',
    headers: { Authorization: `Bearer ${adminKey}`, 'Content-Type': 'application/octet-stream' }, body: Buffer.from(text) });
  assert.ok(r.status < 300, `fixture: the local upload of ${p} failed with ${r.status}`);
}
const conflicts = () => door.coll(S, 'conflicts').find({}).toArray();

describe('a conflict names its network only to who may see it (real MongoDB)', { skip }, () => {
  before(async () => {
    door = await openPullDoor({ suite: SUITE, spaces: [S], files: true, direction: 'both', lateral: true, meta: { [S]: { suppressEmbeddings: true } } });
    const tokens = await import('../../server/dist/auth/tokens.js');
    const { SPACE_AREAS } = await import('../../server/dist/config/rights-shape.js');
    none = Object.fromEntries(SPACE_AREAS.map(a => [a, 'none']));
    ADMIN = { instanceAdmin: true, createSpaces: true, perSpace: {}, floor: Object.fromEntries(SPACE_AREAS.map(a => [a, 'admin'])) };
    const area = Object.fromEntries(SPACE_AREAS.map(a => [a, 'write']));
    peerKey = (await tokens.createToken({ name: 'peer', peerInstanceId: PEER, rights: { instanceAdmin: false, createSpaces: false, floor: null, perSpace: { [S]: area } } })).plaintext;
    adminKey = (await tokens.createToken({ name: 'admin', admin: true })).plaintext;
    server = await listenApp();
    ({ conflictsRouter: router } = await import('../../server/dist/api/conflicts.js'));
    const m = await import('../../server/dist/mcp/tools/conflicts.js');
    tools = { list: m.list_conflictsTool, get: m.get_conflictTool };
  });
  after(async () => { await server?.close(); await door?.close(); });
  beforeEach(async () => { await door.reset({ direction: 'both' }); });

  it('the pull records the network of its cycle', async () => {
    door.seedPeerFile(S, 'pulled.txt', 'peer version');
    door.writeLocalFile(S, 'pulled.txt', 'local version');
    await door.sync();
    const recorded = (await conflicts()).filter(c => c.originalPath === 'pulled.txt');
    assert.equal(recorded.length, 1, `fixture: the pull recorded ${recorded.length} conflicts for a file both sides changed`);
    assert.equal(recorded[0].networkId, NET, 'the pull did not record the network it pulled through');
  });

  it('a push that names the network carrying the space with the sender records it', async () => {
    await putLocal('pushed.txt', 'local edit');
    const a = await push('pushed.txt', 'their edit', NET);
    assert.equal(typeof a.body?.conflict?.path, 'string', `fixture: the push did not land as a conflict copy: ${a.status} ${JSON.stringify(a.body)}`);
    const recorded = (await conflicts()).filter(c => c.originalPath === 'pushed.txt');
    assert.deepEqual(recorded.map(c => c.networkId), [NET], 'the push did not record the network the sender named');
  });

  for (const [what, named] of [['names no network', undefined], ['names an unknown network', 'no-such-net'], ['names a network that does not carry the space with it', `${SUITE}-lateral-net`]]) {
    it(`a push that ${what} records the single network carrying the space with the sender, never the name it was sent`, async () => {
      await putLocal('pushed.txt', 'local edit');
      const a = await push('pushed.txt', `their edit ${what}`, named);
      assert.equal(typeof a.body?.conflict?.path, 'string', `the push was not taken as a conflict copy: ${a.status} ${JSON.stringify(a.body)}`);
      const recorded = (await conflicts()).filter(c => c.originalPath === 'pushed.txt');
      assert.deepEqual(recorded.map(c => c.networkId), [NET], `a push that ${what} did not record the carrying network`);
    });
  }

  it('the push engine names the network it pushes over in every upload it sends', async () => {
    door.writeLocalFile(S, 'engine-push.txt', 'only on this instance');
    await door.sync();
    const sent = door.state.fileUploads.filter(u => u.path === 'engine-push.txt');
    assert.deepEqual(sent.map(u => u.networkId), [NET], `the engine's upload did not carry the network: ${JSON.stringify(sent)}`);
  });

  it('a metadata conflict keeps the network that first delivered the loss, whoever delivers it again', async () => {
    const { recordMetadataConflicts } = await import('../../server/dist/sync/metadata-conflict.js');
    const displaced = [{ fileId: 'meta.txt', seq: 3, row: { _id: 'meta.txt', description: 'what this instance said', tags: [] }, by: { _id: 'meta.txt', description: 'what the peer said', tags: [] } }];
    await recordMetadataConflicts(S, displaced, { instanceId: PEER, label: PEER_LABEL }, NET);
    // The same loss again, delivered by the member of the other network that carries the space: a record that took the newer word would name that network.
    await recordMetadataConflicts(S, displaced, { instanceId: LATERAL, label: LATERAL_LABEL }, `${SUITE}-lateral-net`);
    const rows = (await conflicts()).filter(c => c.kind === 'metadata');
    assert.deepEqual(rows.map(c => ({ networkId: c.networkId, peer: c.peerInstanceId })), [{ networkId: NET, peer: PEER }], 'the metadata conflict was not kept as the first delivery made it');
  });

  it('a configuration that cannot be read names no network, and never fails the metadata conflict that asked', async () => {
    const { recordMetadataConflicts } = await import('../../server/dist/sync/metadata-conflict.js');
    const displaced = [{ fileId: 'meta-cfg.txt', seq: 4, row: { _id: 'meta-cfg.txt', description: 'mine', tags: [] }, by: { _id: 'meta-cfg.txt', description: 'theirs', tags: [] } }];
    const cfg = door.config();
    const own = Object.getOwnPropertyDescriptor(cfg, 'networks');
    Object.defineProperty(cfg, 'networks', { configurable: true, get() { throw new Error('configuration unreadable (injected)'); } });
    try { await recordMetadataConflicts(S, displaced, { instanceId: PEER, label: PEER_LABEL }, NET); } finally { Object.defineProperty(cfg, 'networks', own); }
    const rows = (await conflicts()).filter(c => c.originalPath === 'meta-cfg.txt');
    assert.deepEqual(rows.map(c => ({ kind: c.kind, networkId: c.networkId })), [{ kind: 'metadata', networkId: undefined }], 'the conflict was not kept without a network');
  });

  it('a configuration that cannot be read names no network, and never fails the file conflict that asked', async () => {
    const { recordFileConflict } = await import('../../server/dist/sync/file-agreement.js');
    door.writeLocalFile(S, 'cfg.conflict.txt', 'incoming');
    const cfg = door.config();
    const own = Object.getOwnPropertyDescriptor(cfg, 'networks');
    Object.defineProperty(cfg, 'networks', { configurable: true, get() { throw new Error('configuration unreadable (injected)'); } });
    try { await recordFileConflict(S, 'cfg.txt', 'cfg.conflict.txt', { instanceId: PEER, label: PEER_LABEL }, { networkId: NET }); } finally { Object.defineProperty(cfg, 'networks', own); }
    const rows = (await conflicts()).filter(c => c.originalPath === 'cfg.txt');
    assert.deepEqual(rows.map(c => ({ conflictPath: c.conflictPath, networkId: c.networkId })), [{ conflictPath: 'cfg.conflict.txt', networkId: undefined }], 'the file conflict was not kept without a network');
  });

  describe('who sees the network', () => {
    beforeEach(async () => {
      const text = 'incoming bytes';
      door.writeLocalFile(S, 'seen.conflict.txt', text);
      const { recordFileConflict } = await import('../../server/dist/sync/file-agreement.js');
      await recordFileConflict(S, 'seen.txt', 'seen.conflict.txt', { instanceId: PEER, label: PEER_LABEL }, { networkId: NET, size: text.length, sha256: sha(text) });
    });

    it('the instance admin sees the network\'s id and label on both doors', async () => {
      assert.deepEqual(await networkSeen(ADMIN), everywhere({ networkId: NET, networkLabel: NET_LABEL }));
    });

    it('a token with networks: read on the space it carries sees the network\'s id and label on both doors', async () => {
      assert.deepEqual(await networkSeen(rightsOn({ dataQuality: 'read', networks: 'read' })), everywhere({ networkId: NET, networkLabel: NET_LABEL }));
    });

    it('a token without the networks right reads both fields null on both doors: the network stays hidden', async () => {
      assert.deepEqual(await networkSeen(rightsOn({ dataQuality: 'read', files: 'read' })), everywhere({ networkId: null, networkLabel: null }));
    });
  });
});
