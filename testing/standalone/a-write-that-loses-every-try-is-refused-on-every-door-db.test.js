/**
 * A write that loses every try is refused as `409 write_race_lost`, alike by REST and by MCP (bundle-497, Q-1207).
 *
 * ## The defect
 *
 * An edit whose record kept moving gave up and answered "not found", for a record that is there. A caller that believes it creates the record
 * again. A rewrite of a file answered success and dropped what it was sent. A merge did not notice that a record had moved.
 *
 * ## The rule
 *
 * The record moves before EVERY write to it and after every read of it that is made outside a transaction, so no try can land. Each door then
 * answers 409 with the code, the id and one sentence, the same on both, and the record holds nothing of the write. An upload is the exception
 * in its sentence only: its bytes are on the disk by then, so it does not claim that nothing was written.
 *
 * ## Seen red
 *
 * On v6.5.10 (2b2362b1d): every case but the kept version of a file's details, which was written after the repair and was not run there.
 *
 * Run: node --test testing/standalone/a-write-that-loses-every-try-is-refused-on-every-door-db.test.js
 * (a server build, the test MongoDB, and a private IPv4 on the host)
 */
import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { build } from './_push-door.mjs';
import { openFileActDoors } from './_file-act-doors.mjs';
import { findHandler } from './_fork-kinds.mjs';
import { callRoute, fakeRes } from './_vote-round-instance.mjs';
import { appRouter } from '../_shared/in-process-app.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();
const S = 'b497lost';
const WRITES = ['updateOne', 'findOneAndUpdate', 'replaceOne', 'findOneAndReplace', 'bulkWrite'];
const MINE = { properties: { mine: 1 } };

/** Each kind: its collection, its REST edit, its tool. */
const EDITS = {
  fact: { part: 'facts', path: '/spaces/:spaceId/facts/:id', tool: 'update_fact' },
  entity: { part: 'entities', path: '/spaces/:spaceId/entities/:id', tool: 'update_entity' },
  chrono: { part: 'chrono', path: '/spaces/:spaceId/chrono/:id', tool: 'update_chrono' },
  edge: { part: 'edges', path: '/spaces/:spaceId/edges/:id', tool: 'update_edge' },
};

let acts, door, proto, brainRouter, rights, app, lastHandler;
let undo = [];

const stored = (part, id) => door.coll(S, part).findOne({ _id: id });

async function seed(kind) {
  const id = randomUUID();
  await door.coll(S, EDITS[kind].part).insertOne(build[kind](S, id, 5, { properties: { old: 'kept' }, pos: 5, posAtSeq: 5 }));
  return id;
}

async function rest(method, path, params, { body = {}, query = {} } = {}) {
  const handler = findHandler(brainRouter, method, path);
  assert.ok(handler, `no ${method} ${path} on the brain router`);
  const res = fakeRes();
  const req = { method: method.toUpperCase(), path, url: path, params: { spaceId: S, ...params }, body, query, headers: {}, ip: '127.0.0.1', get: () => undefined,
    authToken: { id: 't', name: 'test', rights } };
  // What a route does not answer itself is answered by the application's own last handler, as Express hands it over.
  try { await handler(req, res); } catch (err) { lastHandler(err, req, res, () => {}); }
  return { status: res.code, body: res.body };
}
async function mcp(tool, args) {
  const { status, sc } = await acts.mcp(tool, args);
  return { status, body: sc };
}

/** From now on the row moves before every write to it and after every read of it, both outside a transaction. Answers how often it moved. */
function keepMoving(part, id) {
  const name = `${S}_${part}`;
  const { updateOne, findOne, find } = proto;
  let moves = 0;
  const move = async (coll) => { moves++; await updateOne.call(coll, { _id: id }, { $inc: { seq: 1 } }); };
  const outside = (args) => !args.some(a => a?.session);
  for (const m of WRITES) {
    const orig = proto[m];
    proto[m] = async function (...args) {
      if (this.collectionName === name && outside(args)) await move(this);
      return orig.apply(this, args);
    };
    undo.push(() => { proto[m] = orig; });
  }
  proto.findOne = async function (...args) {
    const row = await findOne.apply(this, args);
    if (this.collectionName === name && row?._id === id && outside(args)) await move(this);
    return row;
  };
  proto.find = function (...args) {
    const cursor = find.apply(this, args);
    if (this.collectionName !== name || !outside(args)) return cursor;
    const { toArray } = cursor;
    cursor.toArray = async () => {
      const rows = await toArray.call(cursor);
      if (rows.some(r => r._id === id)) await move(this);
      return rows;
    };
    return cursor;
  };
  undo.push(() => { proto.findOne = findOne; proto.find = find; });
  return () => moves;
}
const stopMoving = () => { for (const f of undo.reverse()) f(); undo = []; };

/** Both doors refuse alike; `send` makes the call of one door on a record of its own and answers `{ id, answer }`. */
async function refusedAlike(doors) {
  const sentences = [];
  for (const [name, send] of Object.entries(doors)) {
    const { id, answer } = await send();
    stopMoving();
    assert.equal(answer.status, 409, `${name}: ${answer.status} ${JSON.stringify(answer.body)}`);
    assert.deepEqual({ code: answer.body?.code, id: answer.body?.id }, { code: 'write_race_lost', id }, name);
    sentences.push(String(answer.body.error).replaceAll(id, '<id>'));
  }
  assert.equal(new Set(sentences).size, 1, `the doors say it differently: ${JSON.stringify(sentences)}`);
  return sentences[0];
}

describe('a write that loses every try is refused alike on every door', { skip }, () => {
  before(async () => {
    acts = await openFileActDoors({ suite: 'b497_lost', space: S });
    door = acts.door;
    ({ brainRouter } = await import('../../server/dist/api/brain/index.js'));
    app = await appRouter();
    lastHandler = app.router.router.stack.at(-1).handle;
    assert.equal(lastHandler.length, 4, 'fixture: the last layer of the application is not its error handler');
    const { SPACE_AREAS } = await import('../../server/dist/config/rights-shape.js');
    rights = { instanceAdmin: true, createSpaces: true, perSpace: {}, floor: Object.fromEntries(SPACE_AREAS.map(a => [a, 'admin'])) };
    proto = Object.getPrototypeOf(door.mongo.col('probe'));
  });
  beforeEach(async () => { await acts.reset(); });
  afterEach(stopMoving);
  after(async () => { await app?.close(); await acts?.close(); });

  for (const [kind, { part, path, tool }] of Object.entries(EDITS)) {
    it(`an edit of one ${kind}`, async () => {
      const one = (call) => async () => {
        const id = await seed(kind);
        const moves = keepMoving(part, id);
        const answer = await call(id);
        assert.ok(moves() > 0, 'fixture: the record never moved');
        assert.deepEqual((await stored(part, id)).properties, { old: 'kept' }, 'a refused edit is stored');
        return { id, answer };
      };
      await refusedAlike({
        REST: one(id => rest('patch', path, { id }, { body: MINE })),
        MCP: one(id => mcp(tool, { id, ...MINE })),
      });
    });
  }

  it('an edit of a file\'s details', async () => {
    let n = 0;
    const one = (call) => async () => {
      const id = `details-${++n}.txt`;
      await acts.seed(id, { properties: { old: 'kept' }, seq: 5, pos: 5, posAtSeq: 5 });
      keepMoving('files', id);
      const answer = await call(id);
      assert.deepEqual((await stored('files', id)).properties, { old: 'kept' }, 'a refused edit is stored');
      return { id, answer };
    };
    await refusedAlike({
      REST: one(id => rest('patch', '/spaces/:spaceId/files', {}, { query: { path: id }, body: MINE })),
      MCP: one(id => mcp('update_file_meta', { path: id, ...MINE })),
    });
  });

  it('a merge of two entities', async () => {
    const one = (call) => async () => {
      const [survivor, absorbed] = [await seed('entity'), await seed('entity')];
      keepMoving('entities', absorbed);
      const answer = await call(survivor, absorbed);
      assert.ok(await stored('entities', survivor) && await stored('entities', absorbed), 'a refused merge removed a record');
      return { id: absorbed, answer };
    };
    await refusedAlike({
      REST: one((survivorId, absorbedId) => rest('post', '/spaces/:spaceId/entities/:survivorId/merge/:absorbedId', { survivorId, absorbedId }, { body: { resolutions: [] } })),
      MCP: one((survivorId, absorbedId) => mcp('graph_merge', { survivorId, absorbedId, resolutions: [] })),
    });
  });

  it('a kept version of a file\'s details that is put back: one conflict and a list of them, and the conflict stays open', async () => {
    const { conflictsRouter } = await import('../../server/dist/api/conflicts.js');
    const authToken = { id: 't', name: 'test', rights };
    let n = 0;
    const one = (call) => async () => {
      const id = `kept-${++n}.txt`;
      const conflict = randomUUID();
      await acts.seed(id, { properties: { old: 'kept' }, seq: 5, pos: 5, posAtSeq: 5 });
      await door.coll(S, 'conflicts').insertOne({ _id: conflict, spaceId: S, kind: 'metadata', originalPath: id, losing: { properties: { mine: 1 } }, seq: 5,
        peerInstanceId: 'peer', peerInstanceLabel: 'Peer', detectedAt: '2026-01-01T00:00:00.000Z' });
      keepMoving('files', id);
      const answer = await call(conflict);
      assert.deepEqual((await stored('files', id)).properties, { old: 'kept' }, 'a refused resolution is stored');
      assert.ok(await stored('conflicts', conflict), 'a refused resolution closed the conflict');
      return { id, answer };
    };
    await refusedAlike({
      single: one(async (conflict) => {
        const { code, body } = await callRoute(conflictsRouter, 'post', '/:id/resolve', { params: { id: conflict }, body: { action: 'keep-local' }, authToken });
        return { status: code, body };
      }),
      // An item of a list names the conflict as its id; the file stands in the sentence.
      list: one(async (conflict) => {
        const { body } = await callRoute(conflictsRouter, 'post', '/bulk-resolve', { body: { ids: [conflict], action: 'keep-local' }, authToken });
        const [item] = body.failed;
        assert.equal(item?.id, conflict);
        return { status: item.status, body: { ...item, id: /^'([^']+)'/.exec(item.error)?.[1] } };
      }),
    });
  });

  it('an upload over a file: the sentence does not claim that nothing was written', async () => {
    let n = 0;
    const one = (call) => async () => {
      const id = `upload-${++n}.txt`;
      await acts.seed(id, { seq: 5, pos: 5, posAtSeq: 5 });
      keepMoving('files', id);
      return { id, answer: await call(id) };
    };
    const sentence = await refusedAlike({
      REST: one(async (id) => {
        const { code, body } = await acts.post('upload', { query: { path: id }, headers: { 'content-type': 'application/json' }, body: { content: 'new' } });
        return { status: code, body };
      }),
      MCP: one(id => mcp('write_file', { path: id, content: 'new' })),
    });
    assert.doesNotMatch(sentence, /nothing (?:was|is) (?:written|stored|changed)/i);
  });
});
