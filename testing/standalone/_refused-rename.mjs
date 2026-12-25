/**
 * A space rename the store refuses at a step a test picks, and where every part of the space is afterwards (Q-978).
 *
 * ## What it sets up
 *
 * `openRefusedRenames` opens ONE door per process with one space per case, since a refused rename leaves its mark on the space. `refused(c, plant)` seeds
 * the space of case `c` so that EVERY step of a rename has something to move, lets `plant` arm a fault, asks for the rename and returns the answer, the log
 * lines and where each part of the space is. `refusedAfter` refuses at the commit, after something was made again under the old name.
 *
 * ## The guards a hand-written copy drops
 *
 * `assertWhole` asks for each part that a rename moves by a step of its own (the read spill, the version mark, the uploads, the import report, the usage), not
 * for the collections alone. And a fault armed on the collection that sorts last by NAME can meet the first one moved: `movedLast` says why.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { openPushDoor, build } from './_push-door.mjs';
import { failWrites } from './_write-faults.mjs';
import { logLinesDuring } from './_log-lines.mjs';
import { listenApp } from '../_shared/in-process-app.mjs';
for (const k of ['SKIP_GLOBAL_RATE_LIMIT', 'SKIP_AUTH_RATE_LIMIT', 'SKIP_SYNC_RATE_LIMIT']) process.env[k] = 'true';
process.env['YTHRIL_RATE_LIMIT_PER_MINUTE'] ??= '1000000';

const requireFromServer = createRequire(path.resolve('server/package.json'));
const { MongoNetworkError } = requireFromServer('mongodb');

const ADDRESS = '172.16.0.9';
export const failure = (token) => new MongoNetworkError(`connection 5 to ${ADDRESS}:27017 closed (${token}): namespace already exists, record not found`);
export const LEAK = new RegExp(`${ADDRESS.replace(/\./g, '\\.')}|27017|namespace already exists`);

export const COUNTERS = 'ythril_counters';
export const FLOORS = 'ythril_file_feed_floors';
const CURSORS = 'ythril_dupe_scan_state';
export const ACTIVITY = 'space_activity';
const FILE = 'probe.txt';
export const idOf = (c) => `rf-${c}`;
const SPILLS = '_read_spills';
const MARK = 250_000;
/** What one case planted for the steps whose state is not under the space's prefix: the spill, the import report. */
const planted = new Map();

export let door, faults, getConfig, mutateConfig, db;
let base, adminKey, callTool, ADMIN, server, versionMark, rdfFiles, spaceActStands;

/** Open the door with one space per name in `cases`. ONE per process: the config and the store layer are module singletons. */
export async function openRefusedRenames(suite, cases) {
  door = await openPushDoor({ suite,
    spaces: cases.map(c => ({ id: idOf(c), label: idOf(c), folders: [], meta: { suppressEmbeddings: true } })) });
  ({ callTool } = await import('../../server/dist/mcp/call-tool.js'));
  ({ getConfig, mutateConfig } = await import('../../server/dist/config/loader.js'));
  versionMark = await import('../../server/dist/util/version-mark.js');
  rdfFiles = await import('../../server/dist/spaces/rdf-import-files.js');
  ({ spaceActStands } = await import('../../server/dist/spaces/space-act-runner.js'));
  const { SPACE_AREAS } = await import('../../server/dist/config/rights-shape.js');
  ADMIN = { instanceAdmin: true, createSpaces: true, perSpace: {}, floor: Object.fromEntries(SPACE_AREAS.map(a => [a, 'admin'])) };
  const tokens = await import('../../server/dist/auth/tokens.js');
  adminKey = (await tokens.createToken({ name: 'admin', admin: true })).plaintext;
  server = await listenApp();
  base = server.url;
  db = door.mongo.getDb();
  faults = failWrites(Object.getPrototypeOf(door.mongo.col('probe')),
    ['rename', 'updateMany', 'updateOne', 'replaceOne', 'insertOne', 'bulkWrite']);
}
export async function closeRefusedRenames() {
  faults?.restore();
  await server?.close();
  await door?.close();
}
/** Before each case: no fault, and none of what the case before left (an owed rename, its marker): a rename that meets another's marker finishes that one first. */
export function forgetTheCaseBefore() {
  faults.clear();
  if (getConfig().pendingSpaceActs || getConfig().pendingSpaceOp) mutateConfig(cfg => { delete cfg.pendingSpaceActs; delete cfg.pendingSpaceOp; });
}

export async function rest(method, url, body) {
  const init = { method, headers: { Authorization: `Bearer ${adminKey}`, 'Content-Type': 'application/json' } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const r = await fetch(`${base}${url}`, init);
  const raw = await r.text();
  let json = null; try { json = JSON.parse(raw); } catch { /* not JSON */ }
  return { status: r.status, retryable: json?.retryable, raw, json };
}

async function mcp(tool, args) {
  const out = await callTool({ name: tool, args,
    caller: { rights: ADMIN, ip: '127.0.0.1', authMethod: 'pat', oidcSubject: null, transport: 'mcp', tokenId: 't', tokenLabel: 't' } });
  const text = (out.result.content ?? []).map(c => c.text ?? '').join('\n');
  const sc = out.result.structuredContent ?? {};
  return { status: out.result.isError ? out.status : 200, retryable: sc.retryable, raw: `${text}\n${JSON.stringify(sc)}` };
}

const underPrefix = async (p) => (await db.listCollections({}, { nameOnly: true }).toArray())
  .map(c => c.name).filter(n => n.startsWith(`${p}_`)).map(n => n.slice(p.length + 1)).sort();
/**
 * The collection of `id` that a rename moves LAST: the order `moveSpaceData` walks is the store's own listing, which is catalog order and not name order,
 * and it ends at the first collection the store refuses (a store failure is never collected). A fault armed on the name-sorted last collection moved
 * nothing before it whenever the listing put that one first, and the rename then had nothing to move back and cleared its marker: the case asserted a
 * marker that had no reason to stand (Full run 46061778730, Q-978's case 'the store refuses the move and the move back').
 */
const movedLast = async (id) => {
  const names = (await db.listCollections({}, { nameOnly: true }).toArray()).map(c => c.name).filter(n => n.startsWith(`${id}_`));
  return names[names.length - 1];
};
export const dirOf = (id) => path.join(process.env['DATA_ROOT'], 'files', id);

/** What the space holds, planted so that every step of the rename has something to move. */
async function seed(id) {
  await db.collection(`${id}_facts`).insertOne(build.fact(id, randomUUID(), 1));
  await db.collection(`${id}_files`).insertOne({ _id: FILE, spaceId: id, path: FILE, sizeBytes: 5, tags: [], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' });
  await db.collection(`${id}_reindex_run`).insertOne({ _id: 'run', members: [id] });
  fs.mkdirSync(dirOf(id), { recursive: true });
  fs.writeFileSync(path.join(dirOf(id), FILE), 'probe');
  await db.collection(COUNTERS).replaceOne({ _id: id }, { _id: id, seq: 7 }, { upsert: true });
  await db.collection(FLOORS).replaceOne({ _id: id }, { _id: id, floor: 3 }, { upsert: true });
  await db.collection(CURSORS).replaceOne({ _id: `${id}:facts` }, { _id: `${id}:facts`, cursor: 'c' }, { upsert: true });
  await db.collection(ACTIVITY).replaceOne({ _id: `${id}:2026-01-01T00` }, { _id: `${id}:2026-01-01T00`, space: id, bucket: '2026-01-01T00', bucketAt: new Date(), calls: {} }, { upsert: true });
  // The five steps that have no collection of their own under the prefix: a read spill that names the space, its version mark, the
  // chunk-upload directory, an RDF import report and (above) the usage history. Each is moved by its own step, so each is asserted.
  const spillId = randomUUID();
  await db.collection(SPILLS).insertOne({ _id: spillId, kind: 'recall', issuedTo: 'rf', memberSpaceIds: [id], items: 0, rawBytes: 0,
    createdAt: new Date(), expiresAt: new Date(Date.now() + 3_600_000), request: {} });
  versionMark.followCounter(id, MARK);
  fs.mkdirSync(path.join(chunkDirOf(id), 'u1'), { recursive: true });
  fs.writeFileSync(path.join(chunkDirOf(id), 'u1', 'part0'), 'part');
  const importId = randomUUID();
  await rdfFiles.keepReport({ importId, space: id, status: 'done' });
  planted.set(id, { spillId, importId });
}
export const chunkDirOf = (id) => path.join(process.env['DATA_ROOT'], '.chunks', id);

/** Where each part of the space is under a name, for the old and the new one. */
export async function whereIs(id, other) {
  const at = async (p) => ({
    collections: await underPrefix(p),
    dir: fs.existsSync(path.join(dirOf(p), FILE)),
    counter: !!(await db.collection(COUNTERS).findOne({ _id: p })),
    floor: !!(await db.collection(FLOORS).findOne({ _id: p })),
    cursor: !!(await db.collection(CURSORS).findOne({ _id: `${p}:facts` })),
    run: (await db.collection(`${p}_reindex_run`).findOne({ _id: 'run' }))?.members ?? null,
    factSpaceIds: (await db.collection(`${p}_facts`).find({}).toArray()).map(d => d.spaceId),
    // The `spaceId` of every document of every collection under the name, not of the facts alone: the rewrite covers them all.
    allSpaceIds: [...new Set((await Promise.all((await underPrefix(p)).map(c => db.collection(`${p}_${c}`).find({}).toArray()))).flat().map(d => d.spaceId).filter(s => s !== undefined))],
    spill: !!(await db.collection(SPILLS).findOne({ _id: planted.get(id)?.spillId, memberSpaceIds: p })),
    mark: versionMark.versionMarkOf(p) !== undefined,
    chunks: fs.existsSync(path.join(chunkDirOf(p), 'u1', 'part0')),
    rdf: (await rdfFiles.readReport(planted.get(id)?.importId ?? 'none', 0))?.space === p,
    usage: !!(await db.collection(ACTIVITY).findOne({ _id: `${p}:2026-01-01T00`, space: p })),
  });
  return { [id]: await at(id), [other]: await at(other), configIds: getConfig().spaces.map(s => s.id).filter(s => s === id || s === other) };
}

/** The whole space under `home`, nothing of it under `away`. */
export function assertWhole(label, w, { home, away, collections }) {
  assert.deepEqual(w[home].collections, collections, `${label}: the collections of the space under '${home}' are not all there: ${JSON.stringify(w[home].collections)}`);
  assert.deepEqual(w[away].collections.filter(c => collections.includes(c)), [], `${label}: collections of the space stay under '${away}': ${JSON.stringify(w[away].collections)}`);
  assert.equal(w[home].dir, true, `${label}: the file is not under '${home}'`);
  assert.equal(w[away].dir, false, `${label}: the file is under '${away}'`);
  for (const k of ['counter', 'floor', 'cursor']) {
    assert.equal(w[home][k], true, `${label}: the ${k} is not under '${home}'`);
    assert.equal(w[away][k], false, `${label}: the ${k} is under '${away}'`);
  }
  assert.deepEqual(w[home].run, [home], `${label}: the reindex run does not name '${home}': ${JSON.stringify(w[home].run)}`);
  assert.ok(w[home].factSpaceIds.length > 0 && w[home].factSpaceIds.every(s => s === home), `${label}: documents under '${home}' carry ${JSON.stringify(w[home].factSpaceIds)}`);
  assert.deepEqual(w[home].allSpaceIds, [home], `${label}: documents under '${home}' carry ${JSON.stringify(w[home].allSpaceIds)} in some collection`);
  for (const k of ['spill', 'mark', 'chunks', 'rdf', 'usage']) {
    assert.equal(w[home][k], true, `${label}: the ${k} of the space is not under '${home}'`);
    assert.equal(w[away][k], false, `${label}: the ${k} of the space is under '${away}'`);
  }
  assert.deepEqual(w.configIds, [home], `${label}: the config names ${JSON.stringify(w.configIds)}, not '${home}'`);
}

/** Seed `c`, let `plant(newId, collections, token)` arm its fault, ask for the rename, and return the answer with where the space is after it. */
export async function refused(c, plant, { via = 'REST' } = {}) {
  const id = idOf(c);
  const newId = `${id}-moved`;
  await seed(id);
  const collections = await underPrefix(id);
  assert.ok(collections.length >= 2, `${id} has ${collections.length} collections: a rename of one proves nothing about the others`);
  const token = `fired-${randomUUID()}`;
  await plant(newId, collections, token, await movedLast(id));
  const ask = () => (via === 'REST' ? rest('PATCH', `/api/spaces/${id}/rename`, { newId }) : mcp('space_rename', { space: id, newId }));
  const { result: a, lines } = await logLinesDuring(ask);
  return { id, newId, collections, ask, a, lines, where: await whereIs(id, newId) };
}

/** What stands for the space after a refusal: its marker and the act of its rename that is owed. */
export const standing = (id) => ({ marker: getConfig().pendingSpaceOp ?? null, act: spaceActStands(getConfig(), id)?.kind ?? null });

/** The fault was reached, and the answer is the store failure's in our words. */
export function assertStoreAnswer(label, r, armed) {
  assert.ok(armed.some(([m, n]) => faults.fired(m, n) > 0), `${label}: no armed fault fired (${armed.map(a => a.join(' ')).join(', ')}) — the rename never reached the failing step`);
  assert.equal(r.a.status, 503, `${label}: answered ${r.a.status}, not 503: ${r.a.raw}`);
  assert.equal(r.a.retryable, true, `${label}: not retryable: ${r.a.raw}`);
  assert.ok(!LEAK.test(r.a.raw), `${label}: the answer holds the driver's text: ${r.a.raw}`);
}

/** The same rename, asked again with no fault, completes and leaves everything under the new name. */
export async function assertRetryCompletes(label, r) {
  faults.clear();
  const retry = await r.ask();
  assert.equal(retry.status, 200, `${label}: the retry did not complete the rename: ${retry.raw}`);
  assertWhole(`${label} after the retry`, await whereIs(r.id, r.newId), { home: r.newId, away: r.id, collections: r.collections });
}

export const strangerDir = (newId) => {
  fs.mkdirSync(dirOf(newId), { recursive: true });
  fs.writeFileSync(path.join(dirOf(newId), 'keep.txt'), 'not this space\'s');
};

/** Armed at the rename's last store step: the next write of config.json that names `newId` as a space (the commit's) fails, once. */
export function failTheCommitOf(newId) {
  const realWrite = fs.writeFileSync;
  let failed = 0;
  fs.writeFileSync = function failTheCommit(file, data, ...rest) {
    if (failed === 0 && String(file).endsWith('config.json.tmp') && String(data).includes(`"id": "${newId}"`)) {
      failed++;
      fs.writeFileSync = realWrite;
      throw Object.assign(new Error('EIO: i/o error, write'), { code: 'EIO', syscall: 'write' });
    }
    return realWrite.call(this, file, data, ...rest);
  };
  return { failed: () => failed, lift: () => { fs.writeFileSync = realWrite; } };
}

/**
 * Refuse the rename of `c` at its commit, after `makeAgain(id)` made something under the old name at the rename's last store step: by then every
 * collection and both folders have moved. The commit is refused by its config write, which leaves the new id free, so that the repeat can finish the
 * rename; `idGiven` refuses it by giving the new id away instead, and `stepFails` says that an earlier step has failed already, which refuses the rename
 * before it tries its commit.
 */
export async function refusedAfter(c, makeAgain, { idGiven = false, stepFails = false } = {}) {
  const newId = `${idOf(c)}-moved`;
  const proto = Object.getPrototypeOf(door.mongo.col('probe'));
  const realBulk = proto.bulkWrite;
  let made = 0;
  let commit;
  proto.bulkWrite = async function atTheLastStep(...args) {
    if (this.collectionName === ACTIVITY && made === 0) {
      made++;
      await makeAgain(idOf(c));
      if (idGiven) mutateConfig(cfg => { cfg.retiredSpaceIds = [...(cfg.retiredSpaceIds ?? []), newId]; });
      else commit = failTheCommitOf(newId);
    }
    return realBulk.apply(this, args);
  };
  try {
    const r = await refused(c, () => {});
    assert.equal(made, 1, `${c}: the rename never reached its last store step, so nothing was made under the old name`);
    if (stepFails) assert.equal(commit.failed(), 0, `${c}: the rename went on to its commit although a step had failed`);
    else if (!idGiven) assert.equal(commit.failed(), 1, `${c}: the commit's config write was not failed`);
    return r;
  } finally {
    proto.bulkWrite = realBulk;
    commit?.lift();
    if (idGiven) mutateConfig(cfg => { cfg.retiredSpaceIds = (cfg.retiredSpaceIds ?? []).filter(s => s !== newId); });
  }
}
export const lateFile = (dir) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'late.txt'), 'late'); };
export const removeDir = (dir) => fs.rmSync(dir, { recursive: true, force: true });
