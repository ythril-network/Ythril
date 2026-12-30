/**
 * Drive the sync PULL door in-process against a real Mongo — the twin of `_push-door.mjs`, for the question "what
 * does this instance do with what it PULLED from a peer", answered once for every test that asks it.
 *
 * ## What it is
 *
 * A push door (`openPushDoor`: config, the server's own Mongo layer on a harness database, the spaces initialised as
 * production initialises them, the counter probe) plus a FAKE PEER: an HTTP server this instance's real engine
 * (`runSyncForPeer`) syncs with. The fake peer serves the REAL `GET /api/sync/tombstones` handler over the real
 * `listTombstones`, behind production's own `compression` middleware and filter — so what crosses the wire is what a
 * real peer would send, compressed as a real peer compresses it, and read back through `peerSafeFetch` and
 * `boundedJson` exactly as the engine reads any peer.
 *
 * ## The things a hand-written copy drops
 *
 * **A routable address.** The peer fetch refuses loopback whatever the opt-in (`_private-address.mjs` says why), so
 * a fake peer on 127.0.0.1 is refused before a socket opens and the test proves nothing about the pull. It binds to
 * this host's LAN address, and `SYNC_ALLOW_PRIVATE_PEERS` admits that.
 *
 * **The peer's OWN storage.** The receiver and the fake peer share one process and one database, so a peer that
 * served the receiver's own `<space>_tombstones` would hand the receiver its own rows back and every "was it
 * stored" assertion would pass by construction. The peer keeps what it serves under `peer-<space it is asked for>`,
 * a space the receiver's network does not carry; the documents keep whatever `spaceId` the case gave them, which is
 * the field under test.
 *
 * **The peer's settled bound.** `listTombstones` serves only seqs below the space's settled bound, which is seeded
 * once per process from the counter. `seedPeer` bumps the peer-side counter through the server's own `raiseVersionTo`, so a
 * seed is served whatever was seeded before it.
 *
 * ## The topology a case is about (bundle-51)
 *
 * Who may delete what a peer delivered depends on WHERE the peer sits: the upstream of a directional network (a pubsub
 * publisher, a braintree parent) or anything else (a subscriber, a child, a club member, a stranger). So the door takes
 * the network's `type`, a braintree `myParentInstanceId`, the peer's `direction` and member fields, and a second CLUB
 * network carrying the same spaces through a `LATERAL` member (`lateral`) — and `configure` rewrites any of them on the
 * live config for the next case, because the process has ONE door (its config, Mongo layer and engine are singletons) and
 * `reset` puts the opening topology back. With `files: true` the fake peer also serves the REAL file-tombstone,
 * manifest and one-file-record handlers over its own storage and disk, and canned plain-file routes.
 *
 * ## What it does not do
 *
 * It does not stub the engine, the transfer, the apply or the data layer. A case that needs a peer to send what no
 * honest peer would (a forged seq, a malformed element) sets `tamper`, which rewrites the real handler's answer on
 * its way out — the receiver must not trust it either way.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import express from 'express';
import compression from 'compression';
import { openPushDoor } from './_push-door.mjs';
import { privateHostAddress } from './_private-address.mjs';
import { waitFor } from '../_shared/wait-for.mjs';

process.env['SYNC_ALLOW_PRIVATE_PEERS'] = 'true';
process.env['SYNC_ALLOW_INSECURE_PEERS'] = 'true';

/** The fake peer's instance id and label, as this instance's network config lists it. */
export const PEER = 'pull-door-peer';
export const PEER_LABEL = 'Pull-door peer';

/** The author block of a record the fake peer wrote. */
export const PEER_AUTHOR = Object.freeze({ instanceId: PEER, instanceLabel: PEER_LABEL });

/**
 * A LATERAL writer: a member of a CLUB network that carries the same space (`lateral` below). It is no upstream of
 * anything, so what it delivered is never the fake peer's to delete (bundle-51).
 */
export const LATERAL = 'pull-door-lateral';
export const LATERAL_LABEL = 'Pull-door lateral';
export const LATERAL_AUTHOR = Object.freeze({ instanceId: LATERAL, instanceLabel: LATERAL_LABEL });

/** Where the fake peer keeps the tombstones it serves for a space it is asked for by `remote`. */
export const peerSide = (remote) => `peer-${remote}`;

/**
 * The token the fake peer's handler is called with: it reaches every space by its own scope, and its peer id is no
 * member of anything here, so `spaceAllowed` falls through to plain space scope (the peer side is no network space).
 */
const SERVING_TOKEN = Object.freeze({
  rights: { perSpace: {}, spaceAdmin: { floor: true, spaces: [] } },
  peerInstanceId: 'pull-door-receiver',
});

/**
 * Open a pull door.
 *
 * @param {object} o
 * @param {string} o.suite  harness database slug
 * @param {string[]} o.spaces  the LOCAL space ids the network carries
 * @param {Record<string,string>} [o.spaceMap]  network (remote) id -> local id, as `join-remote` records it
 * @param {string[]} [o.extraSpaces]  local spaces this instance has OUTSIDE the network (a victim of a forgery)
 * @param {'pull'|'push'|'both'} [o.direction]  the member's direction, from this instance's view
 * @param {boolean} [o.monitorCommands]
 * @param {Record<string, object>} [o.meta]  local space id -> its `meta` (suppression tiers, type schemas, retention)
 * @param {Record<string, object>} [o.spaceExtra]  local space id -> further space config (`recordTtlDays`, …)
 * @param {string} [o.type]  the network's type: `pubsub` (default), `braintree`, `club`, `closed`, `democratic`. With
 *   `pubsub` and the default direction `pull` the fake peer is this instance's PUBLISHER, i.e. its upstream
 * @param {string} [o.myParentInstanceId]  a braintree network's parent of THIS instance (`upstreamOf` reads it): the
 *   fake peer is the upstream when it is `PEER`, and a stranger to the tree otherwise
 * @param {object} [o.memberExtra]  further fields on the fake peer's member record (`parentInstanceId`, …)
 * @param {boolean|string[]} [o.lateral]  also carry the same spaces (or these local ids) through a CLUB network whose one
 *   member is `LATERAL`: a space reached by a non-directional network as well. Toggled later by `configure`
 * @param {boolean} [o.files]  serve the file routes on the fake peer too — the REAL `GET`/`POST /api/sync/file-tombstones`,
 *   `GET /api/sync/manifest` and `GET /api/sync/filemeta/:id` handlers over the peer's own storage and disk, and the plain file routes
 *   (`GET`/`POST /api/files/:space`) as canned answers. Off by default: the fake peer then holds no files and says so
 *   (an empty manifest, no file deletions, a pushed deletion accepted), and nothing of it is recorded in `state`
 *
 * ONE DOOR PER PROCESS (the config, the Mongo layer and the engine are module singletons). A case that needs another
 * TOPOLOGY does not open another door: `configure` rewrites the live network config, and `reset` puts it back.
 */
export async function openPullDoor({ suite, spaces, spaceMap, extraSpaces = [], direction = 'pull', monitorCommands = false,
  meta = {}, spaceExtra = {}, type = 'pubsub', myParentInstanceId, memberExtra, lateral = false, files = false }) {
  const host = privateHostAddress();
  assert.ok(host, 'no non-loopback IPv4 on this host — callers skip on privateAddressSkipReason() first');
  const NET = `${suite}-net`;
  const LATERAL_NET = `${suite}-lateral-net`;
  const remoteOf = new Map(spaces.map(s => [s, s]));
  for (const [remote, local] of Object.entries(spaceMap ?? {})) remoteOf.set(local, remote);
  const lateralSpaces = (on) => (Array.isArray(on) ? on : spaces);
  const lateralNetwork = (on) => ({
    id: LATERAL_NET, label: 'Pull-door lateral network', type: 'club', origin: 'joined', spaces: [...lateralSpaces(on)], votes: [],
    votingDeadlineHours: 24,
    members: [{ instanceId: LATERAL, label: LATERAL_LABEL, url: 'http://192.0.2.1:9', tokenHash: 'x', direction: 'both' }],
  });
  /** The topology the door opened with: `reset` returns to it, so one case's `configure` never leaks into the next. */
  const initial = { type, myParentInstanceId, memberExtra: memberExtra ?? {}, lateral };

  let door;
  let families = [];
  let maxCap = Infinity;
  /** This build's peer floor (`sync/peer-floor.ts`), the version a scripted member gossip answer names by default; read once the door is open. */
  let minPeerVersion = '0.0.0';
  const state = {
    /** `(body, query) => body` — rewrites the real GET handler's answer on its way to the receiver. */
    tamper: null,
    /** Every tombstone GET the receiver sent, its query as the receiver wrote it. */
    requests: [],
    /** Per tombstone GET: the encoding the answer went out in, and its JSON size before compression. */
    answers: [],
    /** Every tombstone the receiver PUSHED to the fake peer, in arrival order. */
    received: [],
    /** Every record the receiver pushed by batch-upsert, each with its body `key`. */
    pushedRecords: [],
    /** remote space -> payloadKey -> items, served as one page of the record family. */
    records: {},
    /**
     * A payloadKey whose page GET is answered by destroying the socket — the receiver's fetch REJECTS rather than
     * reading a non-ok status, which is the failure a transfer meets mid-cycle when the peer goes away.
     */
    failFamily: null,
    /**
     * `(req, res, family) => void | Promise<void>` — answers a record family's page GET INSTEAD of the canned route below
     * (which serves one page and ignores `sinceSeq`, `limit` and `cursor`). For a case whose subject is how a page is
     * PAGED: the real handler (`door.serveFamily`) over `seedPeerRecords`, or a fake pinned to another server's paging
     * (a 5.6 server's strict `seq >` and riders). Unset, the canned route answers, as every other case expects.
     */
    family: null,
    /**
     * `(req, res) => void` — answers `GET /api/sync/merkle` as a case scripts it (bundle-89 E3): the root the peer
     * reports, a 404, a body with no root. Unset, the route 404s like every route the fake peer does not serve, which the
     * receiver reads as an UNKNOWN verdict — neither a match nor a mismatch — so a case that does not script it arms and
     * clears nothing.
     */
    merkle: null,
    /**
     * `(key, items, n) => { status?: number, body?: object, raw?: string } | undefined` — answers a `batch-upsert` POST INSTEAD of the
     * default `{ status: 'ok' }` (`n` counts the requests since `reset`, from 1). A non-200 `status` is a refusal of the
     * whole request, and its items are NOT added to `pushedRecords`; a `body` of `{ [key]: { rejected } }` is the peer
     * discarding records it answered 200 for. `raw` is sent as it is with status 200 and no record is taken: the page of a proxy in front
     * of the peer. `undefined` falls through to the default.
     */
    batchUpsert: null,
    /**
     * The `batch-upsert` requests (numbered from 1 since `reset`) answered `503` whatever they carry, before `batchUpsert` is asked: a receiver that fails
     * one request of a push, for a case about what the sender does after a family stopped early (bundle-39 D4).
     */
    failBatchAt: [],
    /**
     * Every `batch-upsert` request the receiver sent, accepted or not: `{ n, key, ids, status, incomplete, body }`, in arrival order. `incomplete` is the
     * field as the sender wrote it (`undefined` when absent), `body` the whole request, for a case that replays it into a receiver.
     */
    batchRequests: [],
    /** A status `GET /api/sync/tombstones` answers instead of the real handler: the peer failing its tombstone page. Unset, the real handler answers. */
    tombstoneStatus: null,
    /** Every record-family page GET `serveFamily` answered, its query as the receiver wrote it plus the `family`. */
    familyRequests: [],
    /**
     * `(req, res, next) => void` — answers the governance routes under `/api/sync/networks` (member gossip, votes,
     * change notes) as a case scripts them; `req.path` is what follows `/api/sync/networks`. Unset, they 404, as
     * every route the fake peer does not serve does.
     */
    network: null,
    /**
     * `(req, res) => void | Promise<void>` — answers `GET /api/sync/meta` (the schema a space's UPSTREAM hands a subscriber, which the
     * receiver keeps as the network's layer) as a case scripts it: `res.json({ meta })`, a 404, a meta carrying a key this release
     * does not know. Unset, the route 404s like every route the fake peer does not serve — which the receiver logs and goes on from.
     * `metaRequests` is the hit counter: a case that scripts a meta asserts it was ASKED for, or a pull that never reached the
     * route would pass every "what it did with the answer" assertion by there being no answer.
     */
    meta: null,
    /** Every `GET /api/sync/meta` the receiver sent, its query as the receiver wrote it, answered or not. */
    metaRequests: [],
    // ── the file routes (`files: true` only) ────────────────────────────────────────────────────────────────────────
    /** Every `GET /file-tombstones` the receiver sent, its query as the receiver wrote it. */
    fileTombstoneRequests: [],
    /** Every file tombstone the receiver PUSHED, in arrival order, and each request's body `{ n, answer }`. */
    fileTombstonesReceived: [],
    fileTombstonePosts: [],
    /**
     * `(req, res) => void | Promise<void>` — answers `GET /file-tombstones` INSTEAD of the real handler: a scripted older
     * server (no `cursor` mode, no `nextCursor`, `issuer`-less rows) or a server that fails. Unset, the real handler
     * answers over `seedPeerFileTombstones`.
     */
    fileTombstoneGet: null,
    /** The same for `POST /file-tombstones`: `(req, res) => void | Promise<void>`. */
    fileTombstonePost: null,
    /** Every `GET /manifest` the receiver sent, and `(req, res) => …` to answer it INSTEAD of the real handler. */
    manifestRequests: [],
    manifest: null,
    /**
     * Every `GET /api/sync/filemeta/:id` the receiver sent (the record of ONE file), by `{ id }` and its query, and
     * `(req, res) => void | Promise<void>` to answer it INSTEAD of the real handler over the peer's own storage.
     */
    recordRequests: [],
    record: null,
    /**
     * Every `GET /api/files/:space?path=` the receiver sent (the byte download), by `{ space, path, networkId }`. Answered with the
     * bytes on the peer's disk, unless `fileDownload` — `(info, res) => boolean | Promise<boolean>` — answers it and says so; a case that
     * only wants to do something WHILE the file is on its way does it there and answers `false`.
     */
    fileDownloads: [],
    fileDownload: null,
    /**
     * Every `POST /api/files/:space?path=` the receiver sent (the byte push): `{ space, path, networkId, sha256, size }`. Answered
     * `201 { path, sha256 }` as the real door does, unless `fileUpload` — `(info, res) => boolean` — answers it and returns true.
     */
    fileUploads: [],
    fileUpload: null,
    // ── a member that does not carry a space (Q-1123) ──────────────────────────────────────────────────────────────────
    /**
     * Space (as the receiver names it in `?spaceId=`) -> `{ status, body }`: `POST /api/sync/tombstones` for that space is answered with it INSTEAD of
     * accepting the page, and the page is not added to `received`. The member that lacks one space and is pushed its tombstones (Q-1123):
     * `423 { code: 'space_declined', reason: 'not-carried' }`, or a bare `403`. A space not named is accepted as ever.
     */
    tombstonePushRefusals: {},
    /** Every tombstone push the receiver sent, refused or not: `{ spaceId, networkId, status }`, in arrival order. */
    tombstonePushes: [],
    /**
     * The fake peer's answer to the member gossip `POST /api/sync/networks/:networkId/members`, or null to leave the route to `network` (which 404s
     * it when unset, as before). `{ spaces, version?, instanceId?, status?, body?, raw? }`: by default `200 { status: 'ok', self }`, `self` naming
     * `instanceId` (default `PEER`), the label, `version` (default this build's `MIN_PEER_VERSION`, so the floor admits it) and the announced `spaces`.
     * `status` other than 200 answers `{ error }` with it; `body` is sent whole instead (`{ status: 'unknown_member' }`); `raw` is sent as the
     * JSON body's text unparsed (a body the receiver cannot parse).
     */
    membersAnswer: null,
    /** Every member gossip POST the receiver sent: `{ networkId, body }`. */
    memberPosts: [],
  };

  const app = express();
  // Production's middleware and filter, first in the chain as in `app.ts`.
  const { shouldCompress } = await import('../../server/dist/util/transfer.js');
  app.use(compression({ filter: (req, res) => shouldCompress(req, res, compression.filter) }));
  app.get('/api/sync/tombstones', async (req, res) => {
    const asked = { ...req.query };
    state.requests.push(asked);
    if (state.tombstoneStatus) { res.status(state.tombstoneStatus).json({ error: 'scripted: the peer failed on its tombstone page' }); return; }
    const query = { ...asked, spaceId: peerSide(asked.spaceId) };
    delete query.networkId;
    Object.defineProperty(req, 'query', { value: query, writable: true, configurable: true, enumerable: true });
    req.authToken = SERVING_TOKEN;
    const answer = { encoding: undefined, bytes: 0 };
    state.answers.push(answer);
    const json = res.json.bind(res);
    res.json = (body) => {
      const out = state.tamper ? (state.tamper(body, asked) ?? body) : body;
      answer.bytes = Buffer.byteLength(JSON.stringify(out));
      return json(out);
    };
    res.on('finish', () => { answer.encoding = res.getHeader('Content-Encoding'); });
    await door.handler('get', '/tombstones')(req, res);
  });
  app.post('/api/sync/tombstones', express.json({ limit: '100mb' }), (req, res) => {
    const pushedSpace = String(req.query.spaceId ?? '');
    const refusal = state.tombstonePushRefusals[pushedSpace];
    state.tombstonePushes.push({ spaceId: pushedSpace, networkId: req.query.networkId, status: refusal?.status ?? 200 });
    if (refusal) { res.status(refusal.status).json(refusal.body ?? { error: 'scripted refusal' }); return; }
    const page = Array.isArray(req.body?.tombstones) ? req.body.tombstones : [];
    state.received.push(...page);
    // A 6.0 receiver stamps every push answer `positions: 1` (`sync/wire-answer.ts`): a sender reads one without it as a 5.x peer and ends the member's turn.
    res.json({ applied: page.length, refused: 0, positions: 1 });
  });
  // A record page this instance pushes is accepted whole — what a push of records does is the push door's question.
  app.post('/api/sync/batch-upsert', express.json({ limit: '100mb' }), (req, res) => {
    // Only the FAMILY keys are records: a request also carries `incomplete` (bundle-39 D4), an array that is no family.
    const entries = Object.entries(req.body ?? {}).filter(([key, items]) => families.includes(key) && Array.isArray(items));
    const n = state.batchRequests.length + 1;
    const scripted = state.failBatchAt.includes(n) ? { status: 503 }
      : entries.length === 1 && state.batchUpsert ? state.batchUpsert(entries[0][0], entries[0][1], n) : undefined;
    const status = scripted?.status ?? 200;
    const incomplete = req.body?.incomplete;
    for (const [key, items] of entries) state.batchRequests.push({ n, key, ids: items.map(d => d?._id), status, incomplete, body: req.body });
    if (status !== 200) { res.status(status).json(scripted?.body ?? { error: 'scripted refusal' }); return; }
    if (scripted?.raw !== undefined) { res.status(200).type('text/html').send(scripted.raw); return; }
    for (const [key, items] of entries) state.pushedRecords.push(...items.map(d => ({ key, ...d })));
    // A scripted answer is a 6.0 receiver's too: it says `positions: 1` unless the case wrote its own (a 5.x-shaped answer is made by `_b81b-wire.mjs`, in front of this peer).
    res.json(scripted?.body ? { positions: 1, ...scripted.body } : { status: 'ok', positions: 1 });
  });
  // The member gossip, as a case scripts it (`membersAnswer`); unset, it falls through to `network`.
  app.post('/api/sync/networks/:networkId/members', express.json({ limit: '1mb' }), (req, res, next) => {
    const a = state.membersAnswer;
    if (!a) { next(); return; }
    state.memberPosts.push({ networkId: req.params.networkId, body: req.body });
    if (a.raw !== undefined) { res.status(a.status ?? 200).type('application/json').send(a.raw); return; }
    if ((a.status ?? 200) !== 200) { res.status(a.status).json({ error: 'scripted: the member failed its gossip answer' }); return; }
    if (a.body !== undefined) { res.json(a.body); return; }
    res.json({ status: 'ok', self: { instanceId: a.instanceId ?? PEER, label: PEER_LABEL, url, version: a.version ?? minPeerVersion, spaces: a.spaces ?? [] } });
  });
  app.use('/api/sync/networks', express.json({ limit: '100mb' }), (req, res, next) => {
    if (state.network) state.network(req, res, next); else next();
  });
  if (files) {
    /** Serve a real sync route over the peer-side space the receiver asked for as `spaceId` (query or body). */
    const serveReal = async (req, res, method, route, token) => {
      const asked = { ...req.query };
      const query = { ...asked };
      if (typeof asked.spaceId === 'string') query.spaceId = peerSide(asked.spaceId);
      delete query.networkId;
      Object.defineProperty(req, 'query', { value: query, writable: true, configurable: true, enumerable: true });
      if (req.body && typeof req.body.spaceId === 'string') req.body = { ...req.body, spaceId: peerSide(req.body.spaceId) };
      req.authToken = token;
      await door.handler(method, route)(req, res);
    };
    const failed = (res) => (err) => { if (!res.headersSent) res.status(500).json({ error: String(err) }); };
    app.get('/api/sync/file-tombstones', async (req, res) => {
      state.fileTombstoneRequests.push({ ...req.query });
      if (state.fileTombstoneGet) { await Promise.resolve(state.fileTombstoneGet(req, res)).catch(failed(res)); return; }
      await serveReal(req, res, 'get', '/file-tombstones', SERVING_TOKEN).catch(failed(res));
    });
    app.post('/api/sync/file-tombstones', express.json({ limit: '100mb' }), async (req, res) => {
      const sent = Array.isArray(req.body?.tombstones) ? req.body.tombstones : [];
      state.fileTombstonesReceived.push(...sent);
      const post = { n: state.fileTombstonePosts.length + 1, count: sent.length, answer: undefined };
      state.fileTombstonePosts.push(post);
      const json = res.json.bind(res);
      res.json = (b) => { post.answer = { code: res.statusCode, body: b }; return json(b); };
      if (state.fileTombstonePost) { await Promise.resolve(state.fileTombstonePost(req, res)).catch(failed(res)); return; }
      // The receiving side of this push is the real handler over the PEER's storage, authenticated as the instance that
      // pushed (so a tombstone it issued is its own, as a real peer's apply reads it).
      await serveReal(req, res, 'post', '/file-tombstones', { ...SERVING_TOKEN, peerInstanceId: `${suite}-receiver` }).catch(failed(res));
    });
    app.get('/api/sync/manifest', async (req, res) => {
      state.manifestRequests.push({ ...req.query });
      if (state.manifest) { await Promise.resolve(state.manifest(req, res)).catch(failed(res)); return; }
      await serveReal(req, res, 'get', '/manifest', SERVING_TOKEN).catch(failed(res));
    });
    app.get('/api/sync/filemeta/:id', async (req, res) => {
      state.recordRequests.push({ id: req.params.id, ...req.query });
      if (state.record) { await Promise.resolve(state.record(req, res)).catch(failed(res)); return; }
      await serveReal(req, res, 'get', '/filemeta/:id', SERVING_TOKEN).catch(failed(res));
    });
    // The plain file routes: the bytes under the peer's disk, canned (what the byte door does is the door's own question).
    app.get('/api/files/:space', async (req, res) => {
      const rel = String(req.query.path ?? '');
      const info = { space: req.params.space, path: rel, networkId: req.query.networkId };
      state.fileDownloads.push(info);
      if (await state.fileDownload?.(info, res)) return;
      const abs = path.join(peerFilesRoot(req.params.space.replace(/^peer-/, '')), rel);
      if (!fs.existsSync(abs)) { res.status(404).json({ error: 'not on the fake peer' }); return; }
      res.type('application/octet-stream').send(fs.readFileSync(abs));
    });
    app.post('/api/files/:space', express.raw({ type: '*/*', limit: '100mb' }), (req, res) => {
      const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const info = { space: req.params.space, path: String(req.query.path ?? ''), networkId: req.query.networkId, size: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex') };
      state.fileUploads.push(info);
      if (state.fileUpload?.(info, res)) return;
      res.status(201).json({ path: info.path, sha256: info.sha256 });
    });
  } else {
    // A member that holds no files answers its file routes (`api/sync/manifest.ts`, `api/sync/tombstones.ts`) with an empty list and no deletions. A 404
    // here would be a REFUSAL, which no real member without files gives. A case with files of its own on disk asks for `files: true`: the sender offers them.
    app.get('/api/sync/file-tombstones', (_req, res) => { res.json({ tombstones: [], nextCursor: null }); });
    app.post('/api/sync/file-tombstones', express.json({ limit: '100mb' }), (_req, res) => { res.json({ applied: 0, refused: 0, declined: 0 }); });
    app.get('/api/sync/manifest', (req, res) => {
      res.json({ manifest: [], unreadable: [], unreadableTruncated: false, spaceId: String(req.query.spaceId ?? '') });
    });
  }
  // `meta` is no record family either: before the family route, which would 404 it, and counted whether or not a case scripts it.
  app.get('/api/sync/meta', (req, res, next) => {
    state.metaRequests.push({ ...req.query });
    if (!state.meta) { next(); return; }
    Promise.resolve(state.meta(req, res)).catch(err => { if (!res.headersSent) res.status(500).json({ error: String(err) }); });
  });
  // Before the family route, which would read `merkle` as a family it does not serve and 404 it.
  app.get('/api/sync/merkle', (req, res, next) => {
    if (!state.merkle) { next(); return; }
    Promise.resolve(state.merkle(req, res)).catch(err => { if (!res.headersSent) res.status(500).json({ error: String(err) }); });
  });
  app.get('/api/sync/:family', (req, res) => {
    if (!families.includes(req.params.family)) { res.status(404).json({ error: 'not served by the fake peer' }); return; }
    if (state.failFamily === req.params.family) { req.socket.destroy(); return; }
    if (state.family) {
      Promise.resolve(state.family(req, res, req.params.family))
        .catch(err => { if (!res.headersSent) res.status(500).json({ error: String(err) }); });
      return;
    }
    const items = state.records[req.query.spaceId]?.[req.params.family] ?? [];
    // The 6.0 page shape (`sync/wire-answer.ts`): complete through the peer's head, which follows its clock, and stamped `positions: 1`. A scripted page names
    // no position of its own, so the peer is taken as complete through now; a case about WHERE a page ends serves through the real handler (`serveFamily`).
    const head = Date.now() * 1000;
    res.json({ items: req.query.cursor ? [] : items, nextCursor: null, through: head, head, positions: 1 });
  });
  app.use((_req, res) => { res.status(404).json({ error: 'not served by the fake peer' }); });
  // own-listener: binds every interface so the LAN address answers, because the SSRF guards block loopback
  const server = await new Promise(resolve => { const s = app.listen(0, '0.0.0.0', () => resolve(s)); });
  const url = `http://${host}:${server.address().port}`;

  const space = (id) => ({ id, label: id, folders: [], meta: meta[id] ?? {}, ...(spaceExtra[id] ?? {}) });
  const peerSpaces = [...remoteOf.values()].map(peerSide);
  try {
    door = await openPushDoor({
      suite, monitorCommands,
      spaces: [...spaces, ...extraSpaces, ...peerSpaces].map(space),
      networks: [{
        id: NET, label: 'Pull-door network', type, spaces, votes: [], votingDeadlineHours: 24,
        ...(spaceMap ? { spaceMap } : {}),
        ...(type === 'club' ? { origin: 'joined' } : {}),
        ...(myParentInstanceId !== undefined ? { myParentInstanceId } : {}),
        members: [{ instanceId: PEER, label: PEER_LABEL, url, tokenHash: 'x', direction, ...(memberExtra ?? {}) }],
      }, ...(lateral ? [lateralNetwork(lateral)] : [])],
      secrets: { peerTokens: { [PEER]: 'pull-door-token' } },
    });
  } catch (err) {
    await new Promise(r => server.close(r));
    throw err;
  }
  const loader = await import('../../server/dist/config/loader.js');
  const engine = await import('../../server/dist/sync/engine.js');
  const stamp = await import('../../server/dist/util/version-stamp.js');
  const { log } = await import('../../server/dist/util/log.js');
  const { syncCyclesTotal, SYNC_CYCLE_STATUSES } = await import('../../server/dist/metrics/registry.js');
  families = (await import('../../server/dist/sync/replicated-families.js')).REPLICATED_FAMILIES.map(f => f.payloadKey);
  maxCap = (await import('../../server/dist/util/bounded-read.js')).maxUpstreamResponseBytes();
  minPeerVersion = (await import('../../server/dist/sync/peer-floor.js')).MIN_PEER_VERSION;

  /** This instance's record of the fake peer, live. */
  const member = () => loader.getConfig().networks.find(n => n.id === NET).members.find(m => m.instanceId === PEER);

  /**
   * A row the fake peer holds is a CARRIED row (bundle-81): a page serves what has a position, and a row a case wrote by hand has none, so it takes its seq as its position
   * (`pos = seq`, the legacy band, below every clock position) unless the case gave it one. The cases that are about WHERE a row sits give their own.
   */
  const carried = (d, remote) => {
    if (d.pos !== undefined || typeof d.seq !== 'number') return { ...d };
    // A row seeded AFTER the receiver has pulled to the peer's head is a write the peer made since: it lands above that head, at the peer's clock, as a real write does
    // (a position below a mark the receiver already holds is a row a peer cannot create). Before any pull it is a carried row, at its seq.
    if ((member().lastPosReceived?.[remote] ?? 0) >= d.seq) { clockPos = Math.max(Date.now() * 1000, clockPos + 1); return { ...d, pos: clockPos, posAtSeq: d.seq }; }
    return { ...d, pos: d.seq, posAtSeq: d.seq };
  };
  let clockPos = 0;

  /** Store tombstones on the fake peer for the space it is asked for as `remote`, and settle them. */
  async function seedPeer(remote, tombstones) {
    if (tombstones.length === 0) return;
    await door.mongo.col(`${peerSide(remote)}_tombstones`).insertMany(tombstones.map(t => carried(t, remote)), { ordered: false });
    await stamp.raiseVersionTo(peerSide(remote), tombstones.reduce((m, t) => Math.max(m, t.seq), 0));
  }

  /** The member fields a `configure` added, so `reset` can take them off again. */
  const configuredKeys = new Set();

  /** The fake peer's file-tombstone rows for the space it is asked for as `remote`, stored and served by the REAL handler. */
  async function seedPeerFileTombstones(remote, docs) {
    if (docs.length === 0) return;
    await door.mongo.col(`${peerSide(remote)}_file_tombstones`).insertMany(docs.map(d => ({ ...d })), { ordered: false });
  }

  /** The directory a peer-side space's files live in, and this instance's own. */
  function peerFilesRoot(remote) { return path.join(loader.getDataRoot(), 'files', peerSide(remote)); }
  function localFilesRoot(local) { return path.join(loader.getDataRoot(), 'files', local); }

  /** Put bytes on the fake peer's disk for the space it is asked for as `remote`: what its manifest advertises. */
  function seedPeerFile(remote, rel, bytes) {
    const abs = path.join(peerFilesRoot(remote), rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, bytes);
  }

  /** Put bytes on THIS instance's disk for a local space, as an earlier arrival or upload left them. */
  function writeLocalFile(local, rel, bytes) {
    const abs = path.join(localFilesRoot(local), rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, bytes);
  }
  const localFileExists = (local, rel) => fs.existsSync(path.join(localFilesRoot(local), rel));

  /** The local spaces a `failRecordWrite` is in force on, so `reset` takes it off again. */
  const faulted = new Set();

  /**
   * FAULT HOOK: make the write that RECORDS an arrived file fail, after its bytes have landed.
   *
   * What it does: puts a collection validator on this instance's `<local>_files` that refuses any document whose `sha256` is
   * `sha256`, so the one write that stores the arrived file's size and hash (`recordArrivedFile`'s upsert) is refused by the
   * DATABASE with a real write error — the engine, the transfer and the bytes are untouched. A document with another hash, or
   * none, is written as ever, so a case can fault ONE file's record among others. Why a validator and not a stub: the
   * engine's modules are ESM singletons a test cannot replace, and a stub would test the stub; this fails the same call a
   * full disk or a primary stepping down fails.
   *
   * `clearRecordFault` (and `reset`) removes it.
   */
  async function failRecordWrite(local, sha256) {
    await door.mongo.getDb().command({ collMod: `${local}_files`, validator: { sha256: { $ne: sha256 } }, validationLevel: 'strict', validationAction: 'error' });
    faulted.add(local);
  }
  async function clearRecordFault() {
    for (const local of faulted) await door.mongo.getDb().command({ collMod: `${local}_files`, validator: {}, validationLevel: 'off' });
    faulted.clear();
  }

  /**
   * Rewrite the LIVE network config for the next cases — the topology a case is about, on the one door the process has.
   * Every field is optional; what is not named stays. `reset` returns to the topology the door opened with.
   *
   * @param {object} [o]
   * @param {string} [o.type]  the network's type
   * @param {string|null} [o.myParentInstanceId]  a braintree parent (`null` removes it)
   * @param {'pull'|'push'|'both'} [o.direction]  the fake peer's direction, from this instance's view
   * @param {object} [o.memberExtra]  fields merged into the fake peer's member record
   * @param {boolean|string[]} [o.lateral]  carry the spaces through a club network with a `LATERAL` member (`false` removes it)
   */
  function configure({ type: t, myParentInstanceId: parent, direction: d, memberExtra: extra, lateral: l } = {}) {
    const cfg = loader.getConfig();
    const net = cfg.networks.find(n => n.id === NET);
    if (t !== undefined) {
      net.type = t;
      if (t === 'club') net.origin = 'joined';
    }
    if (parent !== undefined) { if (parent === null) delete net.myParentInstanceId; else net.myParentInstanceId = parent; }
    if (d !== undefined) member().direction = d;
    if (extra) { Object.assign(member(), extra); for (const k of Object.keys(extra)) configuredKeys.add(k); }
    if (l !== undefined) {
      cfg.networks = cfg.networks.filter(n => n.id !== LATERAL_NET);
      if (l) cfg.networks.push(lateralNetwork(l));
    }
  }

  /** Forget everything a previous case left: both sides' rows, the receiver's watermarks, the fake peer's logs. */
  async function reset({ direction: d = direction } = {}) {
    await clearRecordFault();
    for (const s of [...spaces, ...extraSpaces]) await door.wipe(s);
    for (const p of peerSpaces) await door.mongo.col(`${p}_tombstones`).deleteMany({});
    // A schema layer a case's pull stored is the network's, and it sets the space's own definitions apart: both go, and the
    // space's meta with them, or the next case would start from a schema it never asked for. Only a space that was set apart is
    // touched — a case that put its own meta on a space by `configure`-time config keeps it.
    for (const n of loader.getConfig().networks) delete n.schemaLayers;
    for (const sp of loader.getConfig().spaces) {
      if (sp.ownMeta === undefined) continue;
      delete sp.ownMeta;
      sp.meta = structuredClone(meta[sp.id] ?? {});
    }
    // The topology goes back to what the door opened with, and the receiver's repair state is owed again: a case that
    // `configure`d or re-read must not decide the next one.
    configure({ type: initial.type, myParentInstanceId: initial.myParentInstanceId ?? null, lateral: initial.lateral });
    if (files) {
      for (const s of [...spaces, ...extraSpaces, ...peerSpaces]) {
        // `conflicts` too: a conflict copy a case's pull recorded is a row the next case's count would read.
        // `media_jobs` too: a processing job a case's arrival queued is a row the next case's "a job exists" would read.
        for (const part of ['file_tombstones', 'file_hashes', 'conflicts', 'media_jobs']) await door.mongo.col(`${s}_${part}`).deleteMany({});
        fs.rmSync(path.join(loader.getDataRoot(), 'files', s), { recursive: true, force: true });
      }
    }
    const m = member();
    for (const k of configuredKeys) delete m[k];
    configuredKeys.clear();
    for (const k of Object.keys(initial.memberExtra)) m[k] = initial.memberExtra[k];
    delete m.tombstoneRereadAt;
    delete m.fileMetaRereadAt;
    // A 5.x answer stamps the exchange (`versionCheckedAt`, "too old"): a case after it starts as one that never met such an answer.
    if (!('versionCheckedAt' in initial.memberExtra)) delete m.versionCheckedAt;
    // The file-tombstone acknowledgement is a watermark too, and it only ever moves forward: left from a case that pushed
    // everything, it would stand in for the next case's own position and every "acknowledged up to here" row would read it.
    delete m.lastFileTombstoneAckedAt;
    // The marks a 6.0 member holds are POSITIONS (`lastPos*`, bundle-81): left from a case that read the peer to its head they would stand above the rows the next case seeds
    // at small positions, and only the one-time re-read would ever see them. The frozen 5.x names are emptied as before.
    m.lastSeqReceived = {}; m.lastSeqPushed = {};
    m.lastPosReceived = {}; m.lastPosPushed = {}; m.lastPosServed = {};
    m.direction = d;
    for (const p of peerSpaces) for (const f of families) await door.mongo.col(`${p}_${familyCollection(f)}`).deleteMany({});
    Object.assign(state, {
      tamper: null, requests: [], answers: [], received: [], pushedRecords: [], records: {}, failFamily: null, network: null, meta: null, metaRequests: [],
      family: null, merkle: null, batchUpsert: null, failBatchAt: [], batchRequests: [], tombstoneStatus: null, familyRequests: [],
      fileTombstoneRequests: [], fileTombstonesReceived: [], fileTombstonePosts: [], fileTombstoneGet: null, fileTombstonePost: null,
      manifestRequests: [], manifest: null, recordRequests: [], record: null, fileDownloads: [], fileDownload: null, fileUploads: [], fileUpload: null,
      tombstonePushRefusals: {}, tombstonePushes: [], membersAnswer: null, memberPosts: [],
    });
  }

  /** The collection suffix a family's records are stored in (`filemeta` is the `files` collection). */
  const familyCollection = (payloadKey) => (payloadKey === 'filemeta' ? 'files' : payloadKey);

  /**
   * Store record documents on the fake peer for the space it is asked for as `remote`, and settle them, for a case that
   * serves them through the REAL page handler (`serveFamily`). The documents keep whatever `spaceId` the case gave them.
   */
  async function seedPeerRecords(remote, payloadKey, docs) {
    if (docs.length === 0) return;
    await door.mongo.col(`${peerSide(remote)}_${familyCollection(payloadKey)}`).insertMany(docs.map(d => carried(d, remote)), { ordered: false });
    await stamp.raiseVersionTo(peerSide(remote), docs.reduce((m, d) => Math.max(m, d.seq), 0));
  }

  /**
   * Answer a record family's page GET with the REAL handler over the peer's own storage, as `GET /tombstones` is
   * answered above: the query's space is rewritten to the peer-side space and the serving token set. For `state.family`.
   */
  async function serveFamily(req, res, family) {
    const asked = { ...req.query };
    state.familyRequests.push({ ...asked, family });
    const query = { ...asked, spaceId: peerSide(asked.spaceId) };
    delete query.networkId;
    Object.defineProperty(req, 'query', { value: query, writable: true, configurable: true, enumerable: true });
    req.authToken = SERVING_TOKEN;
    await door.handler('get', `/${family}`)(req, res);
  }

  /** One sync cycle of the real engine with the fake peer. */
  async function sync() {
    const out = await engine.runSyncForPeer(PEER);
    await door.settled();
    return out;
  }

  /** The cycles `ythril_sync_cycles_total` counted for this door's network under `status`. */
  const cyclesCounted = async (status) => {
    const { values } = await syncCyclesTotal.get();
    return values.filter(v => v.labels.network === NET && v.labels.status === status).reduce((n, v) => n + v.value, 0);
  };

  /**
   * One SCHEDULED cycle of the network, as a cron tick runs it (`runSyncForNetwork`), and what it wrote: its answer, the history row's status and
   * errors, and what the cycle metric gained per status (`{ failed: 1 }`). The twin of `sync()`, which is the manual door and writes neither.
   *
   * The history row is read by the cycle's own start time (the cycle awaits its row since bundle-39, the wait stays as a bound), so a row an earlier cycle
   * left never stands in for this one's.
   */
  async function cycle() {
    const since = new Date().toISOString();
    const statuses = SYNC_CYCLE_STATUSES;
    const before = Object.fromEntries(await Promise.all(statuses.map(async s => [s, await cyclesCounted(s)])));
    const out = await engine.runSyncForNetwork(NET);
    await door.settled();
    let row;
    await waitFor(async () => {
      row = (await door.mongo.col('_sync_history').find({ networkId: NET, triggeredAt: { $gte: since } }).toArray())[0];
      return row !== undefined;
    }, 10_000, 100, undefined, { what: 'the sync history row of the cycle' });
    const metric = {};
    for (const s of statuses) { const d = await cyclesCounted(s) - before[s]; if (d !== 0) metric[s] = d; }
    return { out, row, history: row.status, historyErrors: row.errors ?? [], metric };
  }

  /** The fake peer's entry in an answer's `members[]` on this door's network, or `undefined` when there is not exactly one. */
  function memberOf(out) {
    const mine = (Array.isArray(out?.members) ? out.members : []).filter(m => m.instanceId === PEER && m.networkId === NET);
    return mine.length === 1 ? mine[0] : undefined;
  }

  /** Every warn and error line the server logs while `fn` runs, and its result. */
  async function logsDuring(fn) {
    const lines = [];
    const orig = { warn: log.warn, error: log.error };
    log.warn = (...a) => { lines.push(a.join(' ')); };
    log.error = (...a) => { lines.push(a.join(' ')); };
    try { return { result: await fn(), lines }; } finally { Object.assign(log, orig); }
  }

  async function close() {
    await new Promise(r => server.close(r));
    await door.close();
  }

  return {
    ...door, NET, url, state, instanceId: `${suite}-receiver`, remoteOf: (local) => remoteOf.get(local), maxUpstreamBytes: maxCap,
    member, seedPeer, seedPeerRecords, serveFamily, peerSide, reset, sync, cycle, memberOf, logsDuring, raiseVersionTo: stamp.raiseVersionTo, close,
    configure, config: () => loader.getConfig(), LATERAL_NET, seedPeerFileTombstones, seedPeerFile, writeLocalFile, localFileExists, peerFilesRoot, localFilesRoot,
    failRecordWrite, clearRecordFault,
  };
}
