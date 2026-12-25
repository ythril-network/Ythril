/**
 * No door serves another instance a space it shares no network for, whatever its token names.
 *
 * Every route the server mounts and every tool it has is asked for such a space, with a token that names it. Nothing of the space may be in an answer,
 * nothing in it may change, and no route that names the space in its path may succeed. The routes come from the source and the tools from the server's
 * own list, so a new one is asked too. The same walk over a space the instance does share proves that the questions reach the doors.
 *
 * A token becomes a caller in one place, which is what makes this hold; the last case keeps the list of the places that look a token up.
 *
 * Run: node --test testing/standalone/no-door-serves-a-space-an-instance-does-not-share-db.test.js
 * (requires a prior server build and the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openViewDoors } from './_view-doors.mjs';
import { member, network } from './_governance-cycle.mjs';
import { mountedRoutes } from './_routes.mjs';
import { trackedSources } from './_sources.mjs';
import { stripComments } from './_strip-comments.mjs';
import { snapshotParts, changedDocuments, RECORD_PARTS } from './_space-snapshot.mjs';

const skip = await mongoSkipReason();
const PEER = 'ffffffff-0000-4000-8000-0000000000a2';
const [APART, SHARED] = ['doors-apart', 'doors-shared'];
const [ONE, TWO] = ['1', '2'].map(n => `dddddddd-0000-4000-8000-00000000000${n}`);
/** In the text of every record, in the file and in the label of a space: an answer that holds it holds something of that space. */
const wordOf = (space) => `word-of-${space}`;
const FILE = 'seeded.txt';

let d, admin, bystander, tools;
const seeds = {};

/** One record of each kind, a file, a conflict and a spill, each holding the word of the space. */
async function seed(space, peerTokenId) {
  const word = wordOf(space);
  const made = async (what, body) => {
    const r = await d.rest(admin.key, 'POST', `/api/brain/spaces/${space}/${what}`, body);
    assert.equal(r.status, 201, `${what}: ${r.text}`);
    return r.body._id;
  };
  const entity = await made('entities', { name: `${word} one`, type: 'concept' });
  const other = await made('entities', { name: `${word} two`, type: 'concept' });
  const fact = await made('facts', { fact: `${word} fact` });
  const chrono = await made('chrono', { title: `${word} event`, type: 'event', startsAt: '2026-01-01T00:00:00.000Z' });
  const edge = await made('edges', { from: entity, to: other, label: word });
  const file = await d.rest(admin.key, 'POST', `/api/files/${space}?path=${FILE}`, { content: `${word} content` });
  assert.ok(file.status < 300, file.text);
  const conflict = crypto.randomUUID();
  const seeded = await d.rest(admin.key, 'POST', '/api/conflicts/seed', { _id: conflict, spaceId: space, originalPath: FILE, conflictPath: `${word}.txt` });
  assert.equal(seeded.status, 201, seeded.text);
  const { putSpill } = await import('../../server/dist/brain/read-spill-store.js');
  const spill = await putSpill({ kind: 'results', issuedTo: peerTokenId, request: { query: 'q' }, items: [{ spaceId: space, type: 'fact', record: { _id: fact, fact: word } }] });
  assert.ok(spill.id, JSON.stringify(spill));
  // The links are records, as they are in every space after its first start: a walk over the graph refuses a space where they are not.
  d.loader.mutateConfig(cfg => { Object.assign(cfg.spaces.find(s => s.id === space), { label: `${word} label`, completeLinkage: true }); });
  seeds[space] = { entity, other, fact, chrono, edge, conflict, spill: spill.id };
}

let peer;
before(async () => {
  if (skip) return;
  d = await openViewDoors({ suite: 'peer-doors', spaces: [APART, SHARED] });
  admin = await d.mint('admin', {}, { admin: true });
  bystander = await d.mint('bystander', {});
  const row = d.row({ networks: 'none' }, 'write');
  peer = await d.mint('peer', { [APART]: row, [SHARED]: row }, { peerInstanceId: PEER });
  for (const space of [APART, SHARED]) await seed(space, peer.id);
  d.loader.mutateConfig(cfg => {
    cfg.networks = [network('club', [], { id: ONE, spaces: [APART] }), network('club', [member(PEER)], { id: TWO, spaces: [SHARED] })];
  });
  tools = (await d.rpc(admin.key, 'tools/list')).result.result.tools;
});
after(async () => { await d?.close(); });

// ── The questions ──────────────────────────────────────────────────────────────────────────────────────────────

/** What stands for the parameters of a path, by what the path is about. */
function pathFor(route, space) {
  const s = seeds[space];
  const records = { facts: s.fact, entities: s.entity, edges: s.edge, chrono: s.chrono, conflicts: s.conflict, spills: s.spill };
  const parts = route.path.split('/');
  return parts.map((part, i) => {
    if (!part.startsWith(':')) return part;
    if (part === ':spaceId' || (part === ':id' && parts[i - 1] === 'spaces')) return space;
    if (part === ':networkId' || (part === ':id' && parts[i - 1] === 'networks')) return space === APART ? ONE : TWO;
    if (part === ':id' && parts[i - 1] === 'tokens') return bystander.id;
    if (part === ':survivorId') return s.entity;
    if (part === ':absorbedId') return s.other;
    if (part === ':instanceId') return PEER;
    if (part === ':knowledgeType') return 'entity';
    return records[parts[i - 1]] ?? crypto.randomUUID();
  }).join('/');
}

/** The bodies of the doors that need more than the space. */
const bodyFor = (route, space) => {
  const s = seeds[space];
  const named = { space, spaceId: space };
  const by = {
    'POST /api/brain/spaces/:spaceId/facts': { fact: 'walked' },
    'POST /api/brain/spaces/:spaceId/entities': { name: 'walked', type: 'concept' },
    'POST /api/brain/spaces/:spaceId/edges': { from: s.entity, to: s.other, label: 'walked' },
    'POST /api/brain/spaces/:spaceId/chrono': { title: 'walked', type: 'event', startsAt: '2026-01-01T00:00:00.000Z' },
    'POST /api/brain/spaces/:spaceId/links': { from: s.fact, fromKind: 'fact', to: s.entity, toKind: 'entity' },
    'POST /api/brain/spaces/:spaceId/bulk': { entities: [{ name: 'walked too', type: 'concept' }] },
    'POST /api/brain/spaces/:spaceId/traverse': { startId: s.entity },
    'PATCH /api/brain/spaces/:spaceId/facts/:id': { fact: 'walked' },
    'PATCH /api/brain/spaces/:spaceId/entities/:id': { name: 'walked' },
    'PATCH /api/brain/spaces/:spaceId/edges/:id': { label: 'walked' },
    'PATCH /api/brain/spaces/:spaceId/chrono/:id': { title: 'walked' },
    'PATCH /api/brain/spaces/:spaceId/files': { description: 'walked' },
    'POST /api/brain/recall': { query: 'walked', space },
    'POST /api/brain/similar': { entryId: s.fact, entryType: 'fact', space },
    'POST /api/files/:spaceId': { content: 'walked' },
    'PATCH /api/files/:spaceId': { destination: 'walked.txt' },
    'POST /api/spaces/:id/validate-schema': { typeSchemas: {} },
  };
  return by[`${route.method} ${route.path}`] ?? named;
};

/** One value for a tool's argument: what the space holds where the name says so, else the smallest thing its schema admits. */
function valueOf(name, schema, known) {
  if (name in known) return known[name];
  const s = schema?.oneOf?.[0] ?? schema?.anyOf?.[0] ?? schema ?? {};
  if (s.enum) return s.enum[0];
  const type = Array.isArray(s.type) ? s.type[0] : s.type;
  if (type === 'number' || type === 'integer') return s.minimum ?? 1;
  if (type === 'boolean') return false;
  if (type === 'array') return [valueOf('', s.items, known)];
  if (type === 'object') return Object.fromEntries((s.required ?? []).map(k => [k, valueOf(k, s.properties?.[k], known)]));
  return 'walked';
}
function argumentsFor(tool, space) {
  const s = seeds[space];
  const kind = ['fact', 'entity', 'edge', 'chrono'].find(k => tool.name.includes(k));
  const known = {
    space, startId: s.entity, entryId: s.fact, entryType: 'fact', from: s.entity, to: s.other, path: FILE, collection: 'entities',
    startsAt: '2026-01-01T00:00:00.000Z', id: tool.name === 'read_spill' ? s.spill : s[kind] ?? s.entity,
  };
  const { properties = {}, required = [] } = tool.inputSchema;
  return Object.fromEntries(Object.keys(properties).filter(k => required.includes(k) || k === 'space').map(k => [k, valueOf(k, properties[k], known)]));
}

/** Ask one route. A stream answers its head only: it has no end to read. */
async function askRoute(route, space) {
  const query = new URLSearchParams({ spaceId: space, space, path: FILE, networkId: space === APART ? ONE : TWO });
  const headers = { Authorization: `Bearer ${peer.key}`, 'Content-Type': 'application/json', Accept: 'application/json' };
  const ac = new AbortController();
  const r = await fetch(`${d.server.url}${pathFor(route, space)}?${query}`, {
    method: route.method, headers, signal: AbortSignal.any([ac.signal, AbortSignal.timeout(60_000)]),
    ...(route.method === 'GET' ? {} : { body: JSON.stringify(bodyFor(route, space)) }),
  });
  if (r.headers.get('content-type')?.includes('event-stream')) { ac.abort(); return { status: r.status, text: '' }; }
  return { status: r.status, text: await r.text() };
}

/** Doors asked in another way below (the tools), or that serve the client's own files. */
const asksTools = (route) => route.path === '/api/:tool' || route.path.startsWith('/mcp');
const routes = mountedRoutes().filter(r => !asksTools(r) && !r.path.includes('*'));

/**
 * Ask every door for `space`.
 * @returns {Promise<{ served: string[], showed: string[] }>} the doors that answered with success, and those whose answer held the word of the space.
 */
async function walk(space) {
  const served = [];
  const showed = [];
  const note = (door, ok, text) => { if (ok) served.push(door); if (text.includes(wordOf(space))) showed.push(door); };
  const onRoute = (route) => async () => {
    const r = await askRoute(route, space);
    note(`${route.method} ${route.path}`, r.status < 300, r.text);
  };
  const onTool = (tool) => async () => {
    const args = argumentsFor(tool, space);
    const rest = await d.rest(peer.key, 'POST', `/api/${tool.name}`, args);
    note(`POST /api/${tool.name}`, rest.status < 300, rest.text);
    const mcp = await d.mcp(peer.key, tool.name, args);
    note(`MCP ${tool.name}`, !mcp.isError, `${mcp.text}${JSON.stringify(mcp.structured)}`);
  };
  // What only reads is asked first and what deletes last, so a door that empties something cannot hide what another one shows.
  const [reading, writing, deleting] = [r => r.method === 'GET', r => r.method !== 'GET' && r.method !== 'DELETE', r => r.method === 'DELETE'];
  const deletes = (tool) => tool.name.startsWith('delete_');
  const turns = [
    ...routes.filter(reading).map(onRoute), ...tools.filter(t => !deletes(t)).map(onTool), ...routes.filter(writing).map(onRoute),
    ...tools.filter(deletes).map(onTool), ...routes.filter(deleting).map(onRoute),
  ];
  for (const ask of turns) await ask();
  return { served, showed };
}

/** The records of a space, its settings and its file, as they are now. */
const contentOf = async (space) => ({
  records: await snapshotParts(await import('../../server/dist/db/mongo.js'), space, RECORD_PARTS.filter(p => p !== 'embed_jobs')),
  settings: JSON.stringify(d.loader.getConfig().spaces.find(s => s.id === space)),
  file: (await d.rest(admin.key, 'GET', `/api/files/${space}?path=${FILE}`)).text,
});

describe('a space that an instance does not share', { skip }, () => {
  let was, seen;
  before(async () => {
    if (skip) return;
    was = await contentOf(APART);
    seen = await walk(APART);
  });

  it('is in no answer of any door', () => { assert.deepEqual(seen.showed, []); });

  it('is served by no door that names it', () => {
    const naming = new Set(routes.filter(r => /:spaceId|\/spaces\/:id/.test(r.path)).map(r => `${r.method} ${r.path}`));
    const needSpace = new Set(tools.filter(t => (t.inputSchema.properties ?? {}).space).flatMap(t => [`POST /api/${t.name}`, `MCP ${t.name}`]));
    assert.deepEqual(seen.served.filter(door => naming.has(door) || needSpace.has(door)), []);
  });

  it('is changed by none of them', async () => {
    const now = await contentOf(APART);
    assert.deepEqual(changedDocuments(was.records, now.records), []);
    assert.deepEqual([now.settings, now.file], [was.settings, was.file]);
  });

  it('is what the same questions reach where the instance does share it', async () => {
    const shared = await walk(SHARED);
    // One door of each kind: a search, a walk over the graph, a file, a conflict, a stored answer, the settings, the sync routes.
    const kinds = [
      'POST /api/brain/spaces/:spaceId/traverse', 'POST /api/filter', 'MCP filter', 'POST /api/graph_traverse', 'MCP graph_traverse', 'GET /api/files/:spaceId',
      'GET /api/conflicts', 'GET /api/brain/spills/:id', 'MCP read_spill', 'GET /api/spaces', 'MCP space_meta', 'GET /api/sync/facts/:id', 'GET /api/sync/entities/:id',
    ];
    assert.deepEqual(kinds.filter(door => !shared.showed.includes(door)), [], `these showed nothing of it; what did: ${shared.showed.join(', ')}`);
    assert.ok(shared.served.length >= 60, `only ${shared.served.length} doors served the shared space: ${shared.served.join(', ')}`);
  });
});

describe('where a token is looked up', () => {
  /** What each place does with the token it finds. Only the first one makes a caller of it. */
  const PLACES = {
    'server/src/auth/middleware.ts': 'the caller of every request, with the rights it has now',
    'server/src/auth/peer-identity.ts': 'the proof of an instance that answers an invite',
    'server/src/mcp/oauth.ts': 'the consent for a connector, which no token of another instance can give',
  };
  it('is a list of three files', () => {
    const found = trackedSources(['server/src'], { floor: 50 })
      .filter(file => file !== 'server/src/auth/tokens.ts' && /\bfindMatchingToken\s*\(/.test(stripComments(readFileSync(file, 'utf8'))));
    assert.deepEqual(found.sort(), Object.keys(PLACES).sort());
  });
});
