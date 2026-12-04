/**
 * What the star path's specs share (Q-961, slice S2): the setting `sparql.starPath` and the SPARQL bounds set live, the phases an answer
 * names (`Server-Timing`, where the star path names itself `star`), and a bounded wait until a space's snapshot is current.
 *
 * The engine's module (`server/dist/rdf/star/engine.js`) runs in this process, as the doors' application does, so a spec reads the snapshot
 * the queries read (`heldStarSnapshot`) and waits on the load the path started in the background (`starSnapshotLoading`).
 */
import assert from 'node:assert/strict';
import { serverTimingOf } from './_server-timing.mjs';
import { waitForValue } from '../_shared/wait-for.mjs';
import { RDFS_LABEL, RDF_TYPE } from './_star-evaluator.mjs';

/** The star path's module. */
export const starEngine = () => import('../../server/dist/rdf/star/engine.js');

/** Set the keys of the config's `sparql` block in `fields` (`undefined` removes a key), live. */
export function setSparql(d, fields) {
  d.loader.mutateConfig((cfg) => {
    const block = { ...(cfg.sparql ?? {}) };
    for (const [k, v] of Object.entries(fields)) if (v === undefined) delete block[k]; else block[k] = v;
    cfg.sparql = block;
  });
}

/** Set `sparql.starPath` to `mode` (`off`, `shadow`, `on`), live. */
export const setStarPath = (d, mode) => setSparql(d, { starPath: mode });

/** The phases an answer names in its `Server-Timing` header (an empty map when it names none). */
export const phasesOf = (r) => serverTimingOf(r.headers['server-timing']) ?? new Map();

/** Whether the star path answered `r` (its phase `star`), else the existing engine did. */
export const answeredByStar = (r) => phasesOf(r).has('star');

/** The index's write counter of `space` now. */
export async function writesOf(d, space) {
  return (await d.col(`${space}_rdf_state`).findOne({ _id: 'state' }))?.writes ?? null;
}

const WAIT_STEP_MS = 50;

/**
 * Wait until `space`'s snapshot is held at the index's write counter now, at most `ms`: each probe asks `ask()` (a query, so a path that
 * loads on demand starts its load) and awaits the load it started; the wait fails naming what was held. Since S13b1 a snapshot behind the
 * counter may answer from its write overlay and start no load: one held behind with no load running is replaced (as a rebuild's swap
 * replaces it), so the next probe loads it.
 */
export async function untilSnapshotCurrent(d, space, ask, ms = 120_000) {
  const { heldStarSnapshot, starSnapshotLoading } = await starEngine();
  const { tripleIndexReplaced } = await import('../../server/dist/rdf/triple-index/index-replaced.js');
  let seen = 'nothing probed';
  return waitForValue(async () => {
    await ask();
    await starSnapshotLoading(space)?.catch(() => undefined);
    const writes = await writesOf(d, space);
    const held = heldStarSnapshot(space);
    if (held !== undefined && held.seq !== writes && starSnapshotLoading(space) === undefined) tripleIndexReplaced(space);
    seen = `held at ${held?.seq ?? 'none'}, the index at ${writes}`;
    return held !== undefined && held.seq === writes ? held : undefined;
  }, ms, WAIT_STEP_MS, () => `the star snapshot of ${space} is not current: ${seen}`);
}

/**
 * S13c: drop `space`'s snapshot (as a gap or a swap does) and have it loaded again while `write(n)` lands back to back (n = 0, 1, ...),
 * asking `ask()` (a star query; answers its response) until the star path answers from a snapshot whose load heard writes land under it
 * (`from` below `seq`) and its overlay (`starOverlayAnswers` raised). A snapshot whose load no write landed under is dropped again, so the
 * next load runs under the writes. The writer is stopped and awaited before this answers `{ snapshot, ms, writes, loads }`: the snapshot,
 * the milliseconds from the drop to that answer, the writes made, and the loads seen running. Fails after `ms` naming what was held.
 */
export async function reloadWhileWriting(d, space, ask, write, ms = 60_000) {
  const { heldStarSnapshot, starSnapshotLoading, starOverlayAnswers } = await starEngine();
  const { tripleIndexReplaced } = await import('../../server/dist/rdf/triple-index/index-replaced.js');
  const loads = new Set();
  let writes = 0;
  let stop = false;
  let failed = null;
  const writer = (async () => {
    while (!stop) {
      try { await write(writes); } catch (e) { failed = e; return; }
      writes++;
    }
  })();
  const started = Date.now();
  tripleIndexReplaced(space);
  let seen = 'nothing asked';
  try {
    const got = await waitForValue(async () => {
      if (failed) throw failed;
      const before = starOverlayAnswers();
      const r = await ask();
      const loading = starSnapshotLoading(space);
      if (loading) loads.add(loading);
      const held = heldStarSnapshot(space);
      seen = `held ${held === undefined ? 'none' : `from ${String(held.from)} at ${held.seq}`}, ${writes} writes, star ${answeredByStar(r)}`;
      if (held !== undefined && answeredByStar(r) && starOverlayAnswers() > before && held.from < held.seq) return { snapshot: held, ms: Date.now() - started };
      if (held !== undefined && !(held.from < held.seq) && loading === undefined) tripleIndexReplaced(space);
      return undefined;
    }, ms, WAIT_STEP_MS, () => `no snapshot loaded while writes landed answered: ${seen}`);
    return { ...got, writes, loads: loads.size };
  } finally {
    stop = true;
    await writer;
  }
}

/**
 * The three refusals the SPARQL door gives a query it takes (Q-961, contract row 6), each as the query that earns it, the request's
 * options, the `sparql` settings that make it, and the status and code it is refused with: the row cap, the index read cap, the deadline.
 * `iri` is the space's addresses (`openStarSpace`).
 */
export function refusalCases(iri) {
  const crossed = `SELECT ?p WHERE { ?p <${iri.feature}> ?f1 . ?p <${iri.feature}> ?f2 . ?p <${iri.feature}> ?f3 . `
    + `?p <${iri.feature}> ?f4 . ?p <${iri.feature}> ?f5 . ?p <${iri.feature}> ?f6 . FILTER (CONTAINS(STR(?f6), "no such text")) }`;
  return [
    { label: 'the row cap', text: `SELECT ?s ?l WHERE { ?s <${RDFS_LABEL}> ?l }`, opts: { params: { limit: 3 } }, sparql: {}, status: 413, code: 'sparql_too_many_results' },
    { label: 'the index read cap', text: `SELECT ?s ?t WHERE { ?s <${RDF_TYPE}> ?t }`, opts: {}, sparql: { maxIndexRowsRead: 1_000 }, status: 413, code: 'sparql_too_much_read' },
    { label: 'the deadline', text: crossed, opts: {}, sparql: { timeoutMs: 1_000, maxIndexRowsRead: 200_000_000 }, status: 503, code: 'sparql_timeout' },
  ];
}

/** The lease owner the specs' own applies hold (S13b1): no follower of the doors takes this name. */
const WRITER = 'q961-overlay-writer';

/** The term ids of a record row's statements (`rdf_records.q`: twelve bytes a statement, s, p and o big-endian). */
function statementIdsOf(row) {
  const buf = Buffer.from(row.q.buffer);
  const out = [];
  for (let at = 0; at < buf.length; at += 12) out.push([buf.readUInt32BE(at), buf.readUInt32BE(at + 4), buf.readUInt32BE(at + 8)]);
  return out;
}

/** The full key of every term of `space` by id (`keyOf`), and the id of every full key (`idOf`); a key stored by its hash is read from `v`. */
export async function termKeys(d, space) {
  const rows = await d.col(`${space}_rdf_terms`).find({ _id: { $gte: 0 } }).toArray();
  return { keyOf: new Map(rows.map(t => [t._id, t.v ?? t.k])), idOf: new Map(rows.map(t => [t.v ?? t.k, t._id])) };
}

/**
 * The statements the index holds for record `kind`:`id` (S13b1), each `[s, p, o]` as full term keys, as the follower hands a record's
 * statements to the store; none for a record the index holds no row of.
 */
export async function recordStatements(d, space, kind, id) {
  const row = await d.col(`${space}_rdf_records`).findOne({ _id: `${kind}:${id}` });
  if (!row) return [];
  const { keyOf } = await termKeys(d, space);
  return statementIdsOf(row).map(st => st.map(x => keyOf.get(x) ?? assert.fail(`term ${x} of record ${kind}:${id} is in no dictionary row`)));
}

/**
 * Apply `changes` (`{ kind, id, statements }`: each record's whole new statement set as full keys; none deletes its row) to `space`'s live
 * index through the store's own apply, as the follower does, under a lease held for the apply alone (S13b1: a write of terms the space
 * already holds, which a door's record write cannot make, since it stamps a new modified time). The apply announces what it committed
 * (`triple-index/applied.ts`). Answers the write counter after it.
 */
export async function applyRecords(d, space, changes) {
  const store = await import('../../server/dist/rdf/triple-index/store.js');
  const states = d.col(`${space}_rdf_state`);
  await states.updateOne({ _id: 'lease' }, { $set: { owner: WRITER, until: Date.now() + 600_000 } }, { upsert: true });
  try {
    const { formKey, appliedPos } = await states.findOne({ _id: 'state' });
    const outcome = await store.applyTripleIndexBatch(space, { formKey, owner: WRITER, appliedPos, changes: changes.map(c => ({ pos: 0, ...c })) });
    assert.equal(outcome, 'applied', `the spec's apply to ${space} was applied`);
  } finally {
    await states.deleteOne({ _id: 'lease', owner: WRITER });
  }
  return writesOf(d, space);
}

/** Record `kind`:`id` rewritten to `edit(its statements)` (the full keys the index holds for it), applied; answers the write counter after it. */
export async function rewriteRecord(d, space, kind, id, edit) {
  const now = await recordStatements(d, space, kind, id);
  assert.ok(now.length > 0, `record ${kind}:${id} states something`);
  return applyRecords(d, space, [{ kind, id, statements: edit(now) }]);
}

/** `POST` `text` as `key` on `space`, answered 200; the response. */
export async function answered(d, key, space, text, opts = {}) {
  const r = await d.sparqlPost(key, space, text, opts);
  assert.equal(r.status, 200, `the SPARQL door answered ${r.status}: ${r.text.slice(0, 300)}`);
  return r;
}

/** The bindings of a SPARQL results JSON answer, each row its terms as text in the variables' order. */
export function rowsOf(r) {
  const vars = r.body.head.vars;
  return r.body.results.bindings.map(b => vars.map(v => (b[v] ? `${b[v].type}:${b[v].value}${b[v]['xml:lang'] ? `@${b[v]['xml:lang']}` : ''}${b[v].datatype ? `^^${b[v].datatype}` : ''}` : '-')));
}
