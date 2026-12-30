/**
 * Past a storage limit every write that makes a space bigger is refused with one answer, on REST and on MCP, and stores nothing (Q-982).
 *
 * ## What it holds
 *
 * - Each row of `_storage-limit-writes.mjs` is sent to a space that is past its own limit (`maxGiB`), and again while the instance is past its limit
 *   (`storage.total`). Both times it is refused `507` with `code: 'storage_exceeded'`, the limit that was met, what it would take and what is allowed,
 *   and a sentence that names what is full. The record, the type or the space it would have made is not there afterwards.
 * - The same rows succeed once there is no limit. Without this a row whose body no door ever takes would look refused for the limit.
 * - A limit is the space's own: while one space is full, the one beside it takes a save.
 * - `POST /api/<tool>` answers as the other two doors do.
 *
 * ## Why a table and not a case per door
 *
 * The limit was enforced by the doors that remembered it, each with an answer of its own, so an entity passed where a fact was refused. One table, held
 * to the mounted routes by `every-write-that-makes-a-space-bigger-asks-for-room.test.js`, is what a new door cannot stay out of.
 *
 * Run: node --test testing/standalone/a-write-past-a-storage-limit-answers-507-on-every-door-db.test.js (server build and the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openRdfImportDoors, rdfMeta, baseOf } from './_rdf-import-doors.mjs';
import { build } from './_push-door.mjs';
import { backgroundSettled } from '../_shared/background-settled.mjs';
import { conversationTypes, DOORS, HELD, WRITES } from './_storage-limit-writes.mjs';

const skip = await mongoSkipReason();
const S = 'fullspace';
const BESIDE = 'besidespace';
/** One byte: whatever stands in the space is past it. */
const ONE_BYTE = 2 ** -30;

/** The two limits, each with how it is set and taken away, and the words its refusal names what is full with. */
const LIMITS = [
  { key: 'space', limit: 'space', full: new RegExp(`Space '${S}'`), title: 'the space is past its own limit',
    set: (cfg) => { cfg.spaces.find(s => s.id === S).maxGiB = ONE_BYTE; }, unset: (cfg) => { delete cfg.spaces.find(s => s.id === S).maxGiB; } },
  { key: 'instance', limit: 'total', full: /instance/i, title: 'the instance is past its limit',
    set: (cfg) => { cfg.storage = { total: { softLimitGiB: ONE_BYTE, hardLimitGiB: ONE_BYTE } }; }, unset: (cfg) => { delete cfg.storage; } },
];

describe('a write past a storage limit answers 507 on every door (real routes, real MCP, real MongoDB)', { skip, timeout: 300_000 }, () => {
  let d;
  const tokens = {};
  before(async () => {
    // Mode `off`: the rows are about the limit, so no type or label of theirs may be refused for its own reason.
    const meta = rdfMeta(S, { validationMode: 'off', typeSchemas: conversationTypes() });
    d = await openRdfImportDoors({ suite: 'storage-limit-doors', spaces: [{ id: S, meta }, { id: BESIDE, meta: { suppressEmbeddings: true } }] });
    // Heavy calls are counted per token and minute, so each door has one for each round.
    for (const round of [...LIMITS.map(l => l.key), 'room']) {
      for (const door of DOORS) tokens[`${round}-${door}`] = (await d.mint(`${round}-${door}`, {}, { admin: true })).key;
    }
    const coll = (kind) => d.door.coll(S, kind);
    await coll('facts').insertMany(DOORS.map((x, i) => build.fact(S, HELD.fact[x], i + 1)));
    await coll('entities').insertMany(DOORS.map((x, i) => build.entity(S, HELD.entity[x], i + 1, { type: 'person' })));
    await coll('edges').insertMany(DOORS.map((x, i) => build.edge(S, HELD.edge[x], i + 1, { from: HELD.entity.rest, to: HELD.entity.mcp, label: `held-${x}` })));
    await coll('chrono').insertMany(DOORS.map((x, i) => build.chrono(S, HELD.chrono[x], i + 1)));
    await d.door.setCounter(S, 100);
    for (const door of DOORS) {
      const put = await send({ route: 'POST /api/files/:spaceId' }, { query: { path: HELD.file[door] }, raw: 'held', contentType: 'text/plain' }, 'room');
      assert.ok(put.status < 300, `the fixture's file was not stored: ${put.status} ${put.text.slice(0, 200)}`);
    }
  });
  after(async () => { await d?.close(); });

  /** One REST request of a row, answered as `{ status, body, text }`. */
  async function send({ route }, { params = {}, query, body, raw, contentType, headers = {} }, round) {
    const [method, pattern] = route.split(' ');
    const url = pattern.replace(/:(\w+)/g, (_, p) => encodeURIComponent(params[p] ?? (p === 'spaceId' || p === 'id' ? S : `missing-${p}`)));
    const r = await fetch(`${d.server.url}${url}${query ? `?${new URLSearchParams(query)}` : ''}`, {
      method, signal: AbortSignal.timeout(60_000), body: raw ?? JSON.stringify(body),
      headers: { Authorization: `Bearer ${tokens[`${round}-rest`]}`, 'Content-Type': contentType ?? 'application/json', ...headers },
    });
    const text = await r.text();
    let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: r.status, body: json, text };
  }

  const metaOf = (space) => d.loader.getConfig().spaces.find(s => s.id === space)?.meta;
  /** Send `write` through `door`; `refused` and `body` read the same from both. */
  async function through(door, write, mark, round) {
    const at = { base: baseOf(S), vocab: `${baseOf(S)}vocab/`, meta: metaOf(S) };
    if (door === 'rest') {
      const a = await send(write, write.rest(mark, at), round);
      return { refused: a.status >= 400, status: a.status, body: a.body ?? {}, text: `${a.status} ${a.text.slice(0, 400)}` };
    }
    const a = await d.toolCall(tokens[`${round}-mcp`], write.tool, { ...(write.makesTheSpace ? {} : { space: S }), ...write.args(mark, at) });
    return { refused: a.isError, body: a.structured ?? {}, text: a.text.slice(0, 400) };
  }
  /** Is what `write` makes there? */
  async function isStored(write, mark, door) {
    const made = write.stores(mark, door);
    if (made.type) return made.type in (metaOf(S).typeSchemas?.entity ?? {});
    if (made.space) return metaOf(made.space) !== undefined;
    return (await d.door.coll(S, made.collection).findOne(made.match)) !== null;
  }
  /** Every row on every door it has. The mark names the round, so what one round stored is never read as another's. */
  const each = (round, wanted, run) => {
    for (const [n, write] of WRITES.entries()) {
      if (!wanted(write)) continue;
      for (const door of write.tool ? DOORS : ['rest']) it(`${write.name}, ${door === 'rest' ? write.route : `MCP ${write.tool}`}`, () => run(write, door, `m${n}-${door}-${round}`));
    }
  };

  function assertRefused(answer, { limit, full }) {
    assert.ok(answer.refused, `it was taken: ${answer.text}`);
    if (answer.status !== undefined) assert.equal(answer.status, 507, answer.text);
    const { error, usedGiB, limitGiB, ...said } = answer.body;
    assert.deepEqual({ code: said.code, storageExceeded: said.storageExceeded, limit: said.limit }, { code: 'storage_exceeded', storageExceeded: true, limit }, answer.text);
    assert.ok(usedGiB > limitGiB, `what it would take is not above what is allowed: ${answer.text}`);
    assert.match(error, full, 'the sentence does not say what is full');
  }

  for (const at of LIMITS) {
    describe(`while ${at.title}`, () => {
      before(() => d.loader.mutateConfig(at.set));
      after(() => d.loader.mutateConfig(at.unset));

      each(at.key, (write) => at.key === 'instance' || !write.makesTheSpace, async (write, door, mark) => {
        assertRefused(await through(door, write, mark, at.key), at);
        assert.equal(await isStored(write, mark, door), false, 'it was refused and is stored all the same');
      });

      it('the tool over REST, POST /api/save_fact', async () => {
        const a = await send({ route: 'POST /api/save_fact' }, { body: { space: S, fact: `over-rest-${at.key}`, checkDuplicates: false } }, at.key);
        // This door answers `{ ok, error, code, data }`: what the tool says beside its sentence is in `data`.
        assertRefused({ refused: a.status >= 400, status: a.status, body: { ...a.body?.data, error: a.body?.error }, text: a.text.slice(0, 400) }, at);
        assert.equal(await d.door.coll(S, 'facts').findOne({ fact: `over-rest-${at.key}` }), null);
      });

      it(at.key === 'space' ? 'the space beside it takes a save' : 'no space takes a save', async () => {
        const a = await send({ route: 'POST /api/brain/spaces/:spaceId/facts' }, { params: { spaceId: BESIDE }, body: { fact: `beside-${at.key}` } }, at.key);
        assert.equal(a.status < 300, at.key === 'space', `${a.status} ${a.text.slice(0, 200)}`);
      });
    });
  }

  describe('with no limit', () => {
    each('room', () => true, async (write, door, mark) => {
      const answer = await through(door, write, mark, 'room');
      assert.equal(answer.refused, false, `the row is wrong, not the limit: ${answer.text}`);
      // An ingest answers when it has begun: its records come after.
      if (write.tool === 'ingest') await backgroundSettled({ kind: 'ingest' }, { what: 'the ingest to end', timeout: 30_000 });
      assert.equal(await isStored(write, mark, door), true, `it was taken and is not stored: ${answer.text}`);
    });
  });
});
