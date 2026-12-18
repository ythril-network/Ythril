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
