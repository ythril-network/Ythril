/**
 * What a relink of edges onto another record broke, said as a warning (Q-774, S1 of the C2 review).
 *
 * ## What it prevents
 *
 * The doors that store an edge under a new end (the fork resolve moves a fork's edges onto its parent; the merge's later settle moves what was
 * written to the absorbed record meanwhile) check nothing, and may not refuse: the fork is gone, the merge has committed. So a `differentFrom`
 * that lands beside the parent's `sameAs`, or a second edge under a `functional` label at the subject that now holds two, was stored with no word,
 * where every other door says it. The merge's own relink says it in its plan; these two had no plan.
 *
 * ## What it does
 *
 * After the transaction has committed, the moved edges (as stored now) are judged with the one resolution a page of arrivals is judged by
 * (`resolveEdgeEndsOfPage`: the identity walk and the cardinality counts), and the rows of the identity and count rules are said in ONE warning
 * line. Never a refusal and never a throw: the relink has landed, and a failed judgement is said as a warning of its own.
 */
import { spaceCollection } from '../db/space-collection.js';
import { readStoredById } from '../db/read-by-id.js';
import { getSpaceMeta, validateEdge } from '../spaces/schema-validation.js';
import { resolveEdgeEndsOfPage } from './write-plan/plan-edge.js';
import { recordViewOf } from './record-view.js';
import { log, peerText } from '../util/log.js';
import type { EdgeDoc } from '../config/types.js';

/** The fields of a violation row that are the identity and the count rules. */
const RULE_FIELDS: readonly string[] = ['identity', 'functional', 'inverseFunctional'];
/** How many rows one line names. */
const NAMED = 5;

/** A rule a relinked edge breaks: the edge, the rule's field and its code. */
export interface RelinkBreak { edgeId: string; field: string; code: string }

/**
 * Judge the edges stored under `relinkedIds` (the ids `relinkEdgesOfRecord` answers) and warn once of the identity and count rules they break.
 * `door` names the caller in the line; `onto` the record they moved onto. Answers the rows (empty when nothing is broken).
 */
export async function warnOfRelinkBreaks(spaceId: string, door: string, onto: string, relinkedIds: readonly string[]): Promise<RelinkBreak[]> {
  if (relinkedIds.length === 0) return [];
  try {
    const meta = getSpaceMeta(spaceId);
    if (meta === undefined) return [];
    const stored = await readStoredById<EdgeDoc>(spaceCollection(spaceId, 'edges'), relinkedIds,
      { _id: 1, from: 1, to: 1, label: 1, fromKind: 1, toKind: 1, forkOf: 1, properties: 1, tags: 1 });
    const docs = [...stored.values()];
    const ends = await resolveEdgeEndsOfPage(spaceId, docs.map(d => ({ ...d })), 'unresolved');
    const broken: RelinkBreak[] = [];
    docs.forEach((doc, i) => {
      for (const v of validateEdge(meta, recordViewOf('edge', doc), ends[i] ?? {})) {
        if (RULE_FIELDS.includes(v.field)) broken.push({ edgeId: String(doc._id), field: v.field, code: String(v.code) });
      }
    });
    if (broken.length > 0) {
      log.warn(`${door}: ${docs.length} edge(s) moved onto '${peerText(onto)}' in '${peerText(spaceId)}' break the space's rules, and were kept as moved: `
        + `${broken.slice(0, NAMED).map(b => `${b.field}/${b.code} (edge '${peerText(b.edgeId)}')`).join('; ')}${broken.length > NAMED ? `; and ${broken.length - NAMED} more` : ''}`);
    }
    return broken;
  } catch (err) {
    log.warn(`${door}: the edges moved onto '${peerText(onto)}' in '${peerText(spaceId)}' could not be judged against the space's rules: ${peerText(err instanceof Error ? err.message : err)}`);
    return [];
  }
}
