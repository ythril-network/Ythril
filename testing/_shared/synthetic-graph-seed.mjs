/**
 * Seeds a synthetic graph of `records` entities and `records * edgesPerRecord` edges through a space's bulk door: the shape the graph cloud's
 * budgets were set on (DEC-F48-2: the y-flows type and label mix, 1.6 edges per record, names as long as y-flows' on average).
 *
 * Shared by testing/integration/graph-cloud-size.test.js (the 20k size budget) and testing/graph-cloud-bench.mjs (the browser budgets at 20k
 * and 100k), so both measure the same graph.
 *
 * One bulk path: a record is written with the edges that leave it (an item's own `edges`, which the server plans in about a third of the time
 * of an edge item of its own, and no second pass over the ids), to records written by an earlier group of calls: an edge names a record that
 * exists, and the ids the server gave are in hand once a group has answered. The calls of a group are independent and in flight together.
 * The first group has no earlier record to join, so the records of the later groups carry all the edges. The draw is seeded, so a run draws
 * the same graph whatever the order the calls land in.
 *
 * Each record is written with `suppressEmbeddings`. An edge in a record's own `edges` takes no such flag (the door ignores the key), so a caller
 * that wants no embedding at all sets the space's own `meta.suppressEmbeddings` before seeding, as the bench does: its first run queued 192,000
 * edge embeddings that loaded the instance through every measurement.
 *
 * What it prevents: two seeders that drift apart, so a bench and a test measure different graphs under one name.
 */

/** The y-flows types and labels, in the mix the budgets were set on. */
export const SYNTHETIC_TYPES = ['Phase', 'Gate', 'Work-Item', 'Check-Item', 'Jev-Decision', 'Question', 'Convention', 'Assignment', 'Flow', 'Pitfall'];
export const SYNTHETIC_LABELS = ['contains', 'follows', 'checks', 'refers-to', 'watch-for', 'calls', 'measured-by', 'resolves'];

/** What one bulk array takes (`BULK_MAX_PER_TYPE`): the records of a call. */
export const BULK_BATCH = 500;

/** The name of synthetic record `i`: as long as y-flows' names on average (31.8 characters). */
export const syntheticName = (i, type) => `synthetic ${type.toLowerCase()} record ${String(i).padStart(6, '0')}`;

/**
 * `n` distinct type names in the y-flows mix: the y-flows types first, then numbered copies of them (`Phase-2`, `Gate-2`, ...). For a graph
 * of more types than y-flows has, such as the Data model bench's 120-type space.
 */
export function syntheticTypeNames(n) {
  if (!Number.isInteger(n) || n <= 0) throw new Error(`syntheticTypeNames: n must be a positive integer, not ${n}`);
  return Array.from({ length: n }, (_, i) => {
    const base = SYNTHETIC_TYPES[i % SYNTHETIC_TYPES.length], round = Math.floor(i / SYNTHETIC_TYPES.length);
    return round === 0 ? base : `${base}-${round + 1}`;
  });
}

/**
 * Write the graph. `bulk(entities)` makes one bulk call and answers the door's body (its `refs`), throwing when any item was refused.
 * Record `i` is of type `types[i % types.length]`; `types` defaults to the y-flows mix, so a caller that passes none draws the graph it always did.
 * Answers the ids in record order and the number of edges drawn.
 */
export async function seedSyntheticGraph(bulk, { records, edgesPerRecord = 1.6, inFlight = 8, seed = 20261204, types = SYNTHETIC_TYPES } = {}) {
  if (!Number.isInteger(records) || records <= 0) throw new Error(`seedSyntheticGraph: records must be a positive integer, not ${records}`);
  if (!Array.isArray(types) || types.length === 0) throw new Error('seedSyntheticGraph: types must be a non-empty list of type names');
  let state = seed;
  const next = (n) => { state = (Math.imul(state, 1103515245) + 12345) >>> 0; return Math.floor((state / 4294967296) * n); };
  const edgeCount = Math.round(records * edgesPerRecord);
  const calls = Math.ceil(records / BULK_BATCH);
  const first = Math.min(inFlight, calls) * BULK_BATCH;
  const carriers = records - first;
  if (edgeCount > 0 && carriers <= 0) throw new Error(`seedSyntheticGraph: ${records} records fit in one group of calls, so no record can carry an edge to an earlier one`);
  const ids = new Array(records);
  let edgesDrawn = 0;
  for (let g = 0; g * inFlight < calls; g++) {
    const group = Array.from({ length: Math.min(inFlight, calls - g * inFlight) }, (_, k) => g * inFlight + k);
    const bodies = group.map((c) => Array.from({ length: Math.min(BULK_BATCH, records - c * BULK_BATCH) }, (_, k) => {
      const i = c * BULK_BATCH + k, type = types[i % types.length];
      const edges = [];
      if (i >= first) {
        const j = i - first, owed = Math.round(((j + 1) * edgeCount) / carriers) - Math.round((j * edgeCount) / carriers);
        for (let e = 0; e < owed; e++) edges.push({ to: ids[next(g * inFlight * BULK_BATCH)], label: SYNTHETIC_LABELS[edgesDrawn++ % SYNTHETIC_LABELS.length] });
      }
      return { $ref: `r${i}`, name: syntheticName(i, type), type, edges, suppressEmbeddings: true };
    }));
    await Promise.all(bodies.map(async (entities) => {
      const answer = await bulk(entities);
      for (const item of entities) ids[Number(item.$ref.slice(1))] = answer.refs[item.$ref].id;
    }));
  }
  return { ids, edgeCount: edgesDrawn };
}
