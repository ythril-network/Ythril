/**
 * The records a graph walk reached, projected — so one `graph_traverse` call can return a whole subgraph with
 * its bodies (`F-32`).
 *
 * Owner, 2026-09-23, reading a three-call recipe for fetching one flow from the `flows` space: *"is that not
 * just an includes flag?"* It was not, and it should have been. `recall`'s traverse has applied a
 * `projection` to every node and every edge at every depth since 3.x (`recall-graph.ts`); the standalone walk
 * returned `_id`/`name`/`type`/`depth` and `from`/`to`/`label`, so reading a subgraph's content took the walk
 * plus a `filter` per collection over the ids it returned.
 *
 * It lives BESIDE the walk rather than inside it: `edges.ts` is frozen at its size, and the walk's job is which
 * nodes are reached, not what they contain. With no projection nothing here runs and the answer is the lean
 * one, byte for byte — nobody who does not ask pays for the bodies.
 *
 * What a projection can never do, on this door as on every other read door:
 *  - return a withheld field (`NEVER_RETURNED_FIELDS`: the vector, `deliveredBy`, the write guard) — the
 *    projection drops it, and `{_id: 1}` is the lean answer rather than every field;
 *  - return the diagnostics unless `includeDiagnostics` asked for them;
 *  - remove the walk's own envelope: `_id`, `depth`, `kind` on a node and `_id`, `from`, `to`, `label` on an
 *    edge. Those say how the answer hangs together; a projection that could drop `from` would return an edge
 *    list nobody can read.
 */
import { readRowsById } from '../db/read-by-id.js';
import { spaceCollection } from '../db/space-collection.js';
import { notFlaggedIfFile } from '../files/live-file-row.js';
import { collectionForStoredKind } from './entity-refs.js';
import { type NormalisedProjection } from './projection.js';
import { chooseThenProject } from './language-read.js';
import { getSpaceMeta } from '../spaces/schema-validation.js';
import type { LanguageTag } from '@ythril-network/schema';
import { RECALL_RECORD_DIAGNOSTICS } from './recall-shape.js';
import type { TraverseResult, TraverseNode } from './traverse-graph.js';
import type { TraverseEdge } from './traverse-subgraph.js';
import type { RefKind } from '../config/types-knowledge.js';

type Doc = Record<string, unknown>;
/** A stored record as the driver returns it: every one of them has a string `_id` in this product. */
type IdDoc = { _id: string; [k: string]: unknown };

/**
 * Diagnostics off unless asked — the same rule `recall-graph.ts` applies to its walk. The withheld fields
 * (`NEVER_RETURNED_FIELDS`) are not this function's: `applyProjection`, which every body goes through, withholds
 * them on every branch (`Q-446`).
 */
function stripFields(doc: Doc, includeDiagnostics: boolean): Doc {
  const out = { ...doc };
  if (!includeDiagnostics) for (const k of RECALL_RECORD_DIAGNOSTICS) delete out[k];
  return out;
}

/**
 * The pure half: lay the fetched bodies over the lean answer. Exported for its tests — the shape is the
 * contract, and it should be assertable without a database.
 */
export function shapeTraverseBodies(
  result: TraverseResult,
  nodeDocs: ReadonlyMap<string, Doc>,
  edgeDocs: ReadonlyMap<string, Doc>,
  projection: NormalisedProjection | undefined,
  includeDiagnostics: boolean,
  /** The language asked (`lang`, Q-998): each body answers in it, chosen before the projection. */
  lang?: LanguageTag,
): TraverseResult {
  if (!projection && !lang) return result;
  const shaped = (doc: Doc, kind: string) =>
    chooseThenProject(stripFields(doc, includeDiagnostics), kind, lang ? getSpaceMeta(String(doc['spaceId'])) : undefined, lang, projection);
  const nodes = result.nodes.map((n) => {
    const doc = nodeDocs.get(n._id);
    if (!doc) return n; // no stored body — the lean node is the truth
    const body = shaped(doc, n.kind ?? 'entity');
    return { ...body, _id: n._id, depth: n.depth, ...(n.kind ? { kind: n.kind } : {}) } as unknown as TraverseNode;
  });
  const edges = result.edges.map((e) => {
    const doc = edgeDocs.get(e._id);
    if (!doc) return e; // a link-derived edge has no stored document
    const body = shaped(doc, 'edge');
    // The walk's envelope over the stored body: an edge answered under an inverse name (Q-766) keeps its asked ends, its stored form in
    // `storedAs`, and the stored kinds swapped with its ends, so no field of the body still reads the stored direction.
    if (!e.storedAs) return { ...body, _id: e._id, from: e.from, to: e.to, label: e.label } as unknown as TraverseEdge;
    const { fromKind, toKind, ...rest } = body;
    return {
      ...rest, ...(toKind !== undefined ? { fromKind: toKind } : {}), ...(fromKind !== undefined ? { toKind: fromKind } : {}),
      _id: e._id, from: e.from, to: e.to, label: e.label, storedAs: e.storedAs,
    } as unknown as TraverseEdge;
  });
  return { ...result, nodes, edges };
}

/**
 * Fetch the bodies of every node and stored edge a walk returned, across the member spaces, and project them.
 *
 * One read per collection per member space, `_id $in` the ids the walk produced — never more than the walk
 * already bounded with `limit`. A proxy walk's records live in its members, so every member is asked; an id is
 * unique, so the first match is the record.
 */
export async function withTraverseBodies(
  memberIds: string[],
  result: TraverseResult,
  projection: NormalisedProjection | undefined,
  includeDiagnostics: boolean,
  lang?: LanguageTag,
): Promise<TraverseResult> {
  if (!projection && !lang) return result;

  const byKind = new Map<RefKind, string[]>();
  for (const n of result.nodes) {
    const kind = (n.kind ?? 'entity') as RefKind;
    const ids = byKind.get(kind) ?? [];
    ids.push(n._id);
    byKind.set(kind, ids);
  }
  const edgeIds = result.edges.map(e => e._id);

  const nodeDocs = new Map<string, Doc>();
  const edgeDocs = new Map<string, Doc>();
  await Promise.all(memberIds.flatMap((space) => [
    ...[...byKind].map(async ([kind, ids]) => {
      // A node of a kind no collection holds has no stored body: the lean node is the truth.
      const part = collectionForStoredKind(kind);
      if (part === null) return;
      // A flagged file's body is not attached to a node: it would carry the path, description and tags the audit
      // record keeps into a walk's answer. Per kind, since the collection is the kind's.
      const docs = await readRowsById<IdDoc>(spaceCollection(space, part), ids, 'all',
        { filter: notFlaggedIfFile(kind) });
      for (const d of docs) if (!nodeDocs.has(d._id)) nodeDocs.set(d._id, d);
    }),
    (async () => {
      if (edgeIds.length === 0) return;
      const docs = await readRowsById<IdDoc>(spaceCollection(space, 'edges'), edgeIds, 'all');
      for (const d of docs) if (!edgeDocs.has(d._id)) edgeDocs.set(d._id, d);
    })(),
  ]));

  return shapeTraverseBodies(result, nodeDocs, edgeDocs, projection, includeDiagnostics, lang);
}
