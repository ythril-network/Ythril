/**
 * One space with every record the write table aims at, the real application over it, and each row of the table sent through REST and MCP (Q-982).
 *
 * ## Why a module
 *
 * Two tests ask every write door what it says of a storage limit: `a-write-past-a-storage-limit-answers-507-on-every-door-db` (there is no room) and
 * `a-save-near-a-storage-limit-says-so-on-every-door-db` (there is little left). Both need the same space, the same rows and one reading of an answer
 * from both doors; a copy of the fixture that misses one held record turns a row red for a reason that is not the limit.
 *
 * ## What it prevents
 *
 * - **A door that is refused for its rate.** Heavy calls are counted per token and minute, so each round and each door has a token of its own.
 * - **An answer that is read two ways.** `through` gives `refused`, `body` and `text` alike for both doors.
 */
import assert from 'node:assert/strict';
import { openRdfImportDoors, rdfMeta, baseOf } from './_rdf-import-doors.mjs';
import { build } from './_push-door.mjs';
import { backgroundSettled } from '../_shared/background-settled.mjs';
import { conversationTypes, DOORS, HELD, WRITES } from './_storage-limit-writes.mjs';

/** The space the rows write into, and one beside it that no limit of the first may reach. */
export const S = 'fullspace';
export const BESIDE = 'besidespace';

/**
 * Open the doors over both spaces, with the records the updates aim at.
 * @param {{ suite: string, rounds: string[] }} options  a round is one pass over the table; `held` is taken for the fixture's own requests
 */
export async function openStorageLimitDoors({ suite, rounds }) {
  // Mode `off`: the rows are about the limit, so no type or label of theirs may be refused for its own reason.
  const meta = rdfMeta(S, { validationMode: 'off', typeSchemas: conversationTypes() });
  const d = await openRdfImportDoors({ suite, spaces: [{ id: S, meta }, { id: BESIDE, meta: { suppressEmbeddings: true } }] });
  const tokens = {};
  for (const round of [...rounds, 'held']) {
    for (const door of DOORS) tokens[`${round}-${door}`] = (await d.mint(`${round}-${door}`, {}, { admin: true })).key;
  }
  const coll = (kind) => d.door.coll(S, kind);
  await coll('facts').insertMany(DOORS.map((x, i) => build.fact(S, HELD.fact[x], i + 1)));
  await coll('entities').insertMany(DOORS.map((x, i) => build.entity(S, HELD.entity[x], i + 1, { type: 'person' })));
  await coll('edges').insertMany(DOORS.map((x, i) => build.edge(S, HELD.edge[x], i + 1, { from: HELD.entity.rest, to: HELD.entity.mcp, label: `held-${x}` })));
  await coll('chrono').insertMany(DOORS.map((x, i) => build.chrono(S, HELD.chrono[x], i + 1)));
  await d.door.setCounter(S, 100);
  for (const door of DOORS) {
    const put = await send({ route: 'POST /api/files/:spaceId' }, { query: { path: HELD.file[door] }, raw: 'held', contentType: 'text/plain' }, 'held');
    assert.ok(put.status < 300, `the fixture's file was not stored: ${put.status} ${put.text.slice(0, 200)}`);
  }

  /** One REST request, answered as `{ status, body, text }`. A path parameter that is not given is the space, or one that is not there. */
  async function send({ route }, { params = {}, query, body, raw, contentType, headers = {} }, round) {
    const [method, pattern] = route.split(' ');
    const url = pattern.replace(/:(\w+)/g, (_, p) => encodeURIComponent(params[p] ?? (p === 'spaceId' || p === 'id' ? S : `missing-${p}`)));
    const r = await fetch(`${d.server.url}${url}${query ? `?${new URLSearchParams(query)}` : ''}`, {
      method, signal: AbortSignal.timeout(60_000), body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
      headers: { Authorization: `Bearer ${tokens[`${round}-rest`]}`, 'Content-Type': contentType ?? 'application/json', ...headers },
    });
    const text = await r.text();
    let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: r.status, body: json, text };
  }

  const metaOf = (space) => d.loader.getConfig().spaces.find(s => s.id === space)?.meta;
  /** One MCP call, read as `through` reads a row. */
  async function call(tool, args, round) {
    const a = await d.toolCall(tokens[`${round}-mcp`], tool, args);
    return { refused: a.isError, body: a.structured ?? {}, text: a.text, blocks: a.blocks };
  }

  /** Send `write` through `door`; `refused`, `body` and `text` read the same from both. */
  async function through(door, write, mark, round) {
    const at = { base: baseOf(S), vocab: `${baseOf(S)}vocab/`, meta: metaOf(S) };
    if (door === 'mcp') return call(write.tool, { ...(write.makesTheSpace ? {} : { space: S }), ...write.args(mark, at) }, round);
    const a = await send(write, write.rest(mark, at), round);
    return { refused: a.status >= 400, status: a.status, body: a.body ?? {}, text: `${a.status} ${a.text}` };
  }

  /** Is what `write` makes there? */
  async function isStored(write, mark, door) {
    const made = write.stores(mark, door);
    if (made.type) return made.type in (metaOf(S).typeSchemas?.entity ?? {});
    if (made.space) return metaOf(made.space) !== undefined;
    return (await d.door.coll(S, made.collection).findOne(made.match)) !== null;
  }

  /** {@link through}, for a row that has to be taken: the row is checked before what its answer says. */
  async function taken(door, write, mark, round) {
    const answer = await through(door, write, mark, round);
    assert.equal(answer.refused, false, `the row is wrong, not the limit: ${answer.text.slice(0, 400)}`);
    // An ingest answers when it has begun: its records come after.
    if (write.tool === 'ingest') await backgroundSettled({ kind: 'ingest' }, { what: 'the ingest to end', timeout: 30_000 });
    return answer;
  }

  return { ...d, send, call, through, taken, isStored, tokenOf: (round, door) => tokens[`${round}-${door}`] };
}

/**
 * What one round sends: every row on every door it has, each with the title of its case. The mark names the round, so what one round stored is never
 * read as another's.
 */
export function writesOf(round, wanted = () => true) {
  return WRITES.flatMap((write, n) => (wanted(write) ? (write.tool ? DOORS : ['rest']) : []).map((door) => ({
    title: `${write.name}, ${door === 'rest' ? write.route : `MCP ${write.tool}`}`, write, door, mark: `m${n}-${door}-${round}`,
  })));
}
