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
 * loads on demand starts its load) and awaits the load it started; the wait fails naming what was held.
 */
export async function untilSnapshotCurrent(d, space, ask, ms = 120_000) {
  const { heldStarSnapshot, starSnapshotLoading } = await starEngine();
  let seen = 'nothing probed';
  return waitForValue(async () => {
    await ask();
    await starSnapshotLoading(space)?.catch(() => undefined);
    const writes = await writesOf(d, space);
    const held = heldStarSnapshot(space);
    seen = `held at ${held?.seq ?? 'none'}, the index at ${writes}`;
    return held !== undefined && held.seq === writes ? held : undefined;
  }, ms, WAIT_STEP_MS, () => `the star snapshot of ${space} is not current: ${seen}`);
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
