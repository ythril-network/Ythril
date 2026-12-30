/**
 * The edges of a move: every edge that names a moved file, at either end, names it at its new path (Q-894).
 *
 * ## The question it answers
 *
 * A file's id is its path, so a move gives it another one, and an edge holds the id. Links always followed the move (`files/move-links.ts`); the
 * edges are the second thing that names a file. One that stayed named no file any more, and a file uploaded at the old path later inherited it.
 *
 * ## How an edge is re-pointed
 *
 * By the relink an entity merge uses (`relinkEdgesOfRecord`), never by a second one: an edge written here takes the id its new ends derive, behind
 * a tombstone for the old id; one another instance wrote, or one whose new id is still held by an edge changed that way, is changed in place and keeps its id; where the new path already holds the same
 * relationship one of the two stays; an unresolved version follows its subject. A move refuses nothing here: a rule of the space an edge breaks at
 * its new path is said as a warning, one per slice, as after a merge.
 *
 * ## In slices, after the records
 *
 * A file may be cited by more edges than one transaction can carry, so they go in slices ({@link moveTiming}: `edgesPerTxn`, `edgeIdsPerTxn`), and
 * each edge is at exactly one of the two paths whatever stops the move. They go last: a move that is given up before its records left has
 * re-pointed nothing. An edge still at the source keeps the move owed (`somethingOfTheFileIsAt`), through the selection used here
 * (`fileEdgeEndsOf`), so a retry or housekeeping finishes exactly what is left.
 *
 * The slices of one pass are counted before it begins and the passes are bounded (`maxReplans`): someone who keeps writing edges to the old path
 * cannot keep a move running. What is left then is a failure of the move, which stays owed.
 *
 * A file whose bytes came back at the source keeps its edges, as it keeps its record: it is a new file at that path. It can be uploaded, and be given
 * an edge, at any moment of the move, so the question is asked in every slice, INSIDE its transaction: a transaction sees the store as it was when it
 * began, so where no bytes are back at a look made after that, every edge it sees was written before such a file was there.
 */
import {
  relinkEdgesOfRecord, relinkLanded, settleRekeyedEmbeds, warnOfRelinkBreaks, witnessOfRelinks, type EdgeRelink, type RelinkedEdges, type RelinkWitness,
} from '../brain/relink-references.js';
import { allForkIds } from '../brain/reminted-forks.js';
import { countFileEdgeEnds, fileEdgeEndsOf } from '../brain/file-edge-ends.js';
import { inHeldTransaction } from '../brain/held-transaction.js';
import type { EdgeRekey } from '../brain/edge-rekey.js';
import { boundTimeLeft, writeTimeoutMs } from '../db/write-bound.js';
import { admitSpaceWrite } from '../spaces/space-write-gate.js';
import { emitWebhookEvent } from '../webhooks/dispatcher.js';
import type { WebhookActor } from '../webhooks/webhook-actor.js';
import { inChunks } from '../util/chunks.js';
import { log, peerText } from '../util/log.js';
import { withinFsBound } from '../util/time-bound.js';
import { extendMoveHold } from './media/job-queue.js';
import { withoutTheIdsOf } from './ids-of-path.js';
import { moveTiming } from './move-timing.js';
import { movedPairs, type PathKind } from './moved-paths.js';

/** The move whose edges are carried. */
export interface MovedPath { src: string; dst: string; kind: PathKind }

/** One file id that moves, and the id it takes. */
type IdMove = ReturnType<typeof movedPairs>[number];

/** Answers the files whose bytes are at the source of the move again, as the disk is now. */
type CameBack = () => Promise<Iterable<string>>;

/** What one slice did, for the steps that follow its commit. */
interface Slice {
  /** The ids of the group that may still have edges to carry: one whose file came back is not among them. */
  rest: IdMove[];
  /** What the relink of each id did, in the order they ran. */
  relinks: EdgeRelink[];
  /** What says that its transaction landed; none where it took no edge. */
  witness?: RelinkWitness | undefined;
}

/** Those of `ids` that still go: without the ones of a file that is at the source again. */
async function stillLeaving(spaceId: string, ids: readonly IdMove[], staying: Iterable<string>): Promise<IdMove[]> {
  const going = new Set(await withoutTheIdsOf(spaceId, ids.map(m => m.from), staying));
  return ids.filter(m => going.has(m.from));
}

/**
 * Re-point every edge at the source of the move, or throw: a failure leaves the rest at the old path and the move owed. `cameBack` is asked anew by each
 * pass and each slice. `actor` is told of an edge that went because its new path held the same one.
 */
export async function carryEdges(
  spaceId: string, move: MovedPath, { cameBack, actor }: { cameBack: CameBack; actor?: WebhookActor | undefined },
): Promise<void> {
  for (let pass = 0; ; pass++) {
    const named = await fileEdgeEndsOf(spaceId, move.src, move.kind);
    if (named.length === 0) return;
    const leaving = await stillLeaving(spaceId, movedPairs(named, move.src, move.dst), await cameBack());
    if (leaving.length === 0) return;
    if (pass > moveTiming().maxReplans) throw new Error(`edges are still written to the old path: ${leaving.length} moved file id(s) are named by one after ${pass} passes`);
    for (const group of inChunks(leaving, moveTiming().edgeIdsPerTxn)) await carryGroup(spaceId, move, group, cameBack, actor);
  }
}

/** The edges of one group of ids, in as many slices as its edges needed when it began: a slice that is not the last one is full. */
async function carryGroup(spaceId: string, move: MovedPath, group: readonly IdMove[], cameBack: CameBack, actor: WebhookActor | undefined): Promise<void> {
  const slices = Math.floor(await countFileEdgeEnds(spaceId, group.map(m => m.from)) / moveTiming().edgesPerTxn) + 1;
  let rest: readonly IdMove[] = group;
  for (let n = 0; n < slices && rest.length > 0; n++) {
    await extendMoveHold(spaceId, move.src, move.kind);
    const slice = await carrySlice(spaceId, rest, cameBack);
    rest = slice.rest;
    await settleSlice(spaceId, move, slice, actor);
  }
}

/** One transaction: the edges of those of `group` that still go, id after id, until `edgesPerTxn` of them are re-pointed. */
async function carrySlice(spaceId: string, group: readonly IdMove[], cameBack: CameBack): Promise<Slice> {
  const now = new Date().toISOString();
  // Everything the closure collects is made inside it: the transaction may run it more than once. One counted write around the whole transaction, its commit
  // included: counted inside it, a wipe could stop waiting before the commit, and the edges would land in the space it had emptied.
  return await admitSpaceWrite(spaceId, undefined, () => inHeldTransaction(spaceId, 'file.move.edges', async (session) => {
    const out: Slice = { rest: [], relinks: [] };
    // Asked in here, and again when the transaction runs again: what it sees of the store was fixed before this line (`openOnTheServer`,
    // `db/bounded-transaction.ts`), and an answer from before that could miss a file that is there by now. Bounded, because the readers of the space
    // wait below this transaction, and a disk that does not answer has no bound of its own.
    const back = await withinFsBound(cameBack, boundTimeLeft() ?? writeTimeoutMs(), `the look at the old path of a move in ${spaceId}`);
    const ids = await stillLeaving(spaceId, group, back);
    let room = moveTiming().edgesPerTxn;
    let done = 0;
    while (done < ids.length && room > 0) {
      const { from, to } = ids[done]!;
      const edges = await relinkEdgesOfRecord(spaceId, { absorbedId: from, survivorId: to, kind: 'file', limit: room }, { now, session });
      out.relinks.push(edges);
      if (edges.taken >= room) break;   // full: this id may have more
      room -= edges.taken;
      done++;
    }
    out.rest = ids.slice(done);
    out.witness = await witnessOfRelinks(spaceId, out.relinks, session);
    return out;
    // A commit whose answer was lost may have landed; read as failed, nothing would settle the slice, for the retry finds no edge at the old path.
  }, { landed: async ({ witness }) => witness === undefined || await relinkLanded(spaceId, witness) }));
}

/** After the commit: the embed jobs of the edges that took a new id or went, the rules an edge breaks at its new path, and the events. None of it can fail the move. */
async function settleSlice(spaceId: string, { src, dst }: MovedPath, slice: Slice, actor: WebhookActor | undefined): Promise<void> {
  const net = netOf(slice.relinks);
  const { rekeyed, deletedDuplicateEdgeIds: collapsed } = net;
  await settleRekeyedEmbeds(spaceId, net, (err) => {
    log.warn(`The move ${peerText(spaceId)}, ${peerText(src)} → ${peerText(dst)}: the embed jobs of ${rekeyed.length + collapsed.length} edge(s) under their old ids were not retired: ${peerText(err)}`);
  });
  await warnOfRelinkBreaks(spaceId, 'file move', dst, net.relinkedIds);
  if (actor) for (const _id of collapsed) emitWebhookEvent({ event: 'edge.deleted', spaceId, entry: { _id }, ...actor });
}

/**
 * What the relinks of a slice did together to the edges that were stored before it: an edge between two moved files is re-pointed once per end, and the id
 * it had in between was seen by nobody, so its first id and its last one are what is retired, queued and announced.
 *
 * Relink by relink, and what one of them did all at once: within one, an edge can take the id another edge is leaving, so an id names one edge before
 * it and another after it. Read as one row of steps, the two would be one edge moved twice.
 */
function netOf(relinks: readonly RelinkedEdges[]): RelinkedEdges {
  /** By the id an edge has now: its re-key from the id it had before the slice. */
  const moved = new Map<string, EdgeRekey>();
  const relinked = new Set<string>();
  const collapsed: string[] = [];
  for (const { rekeyed, deletedDuplicateEdgeIds, relinkedIds } of relinks) {
    const before = (id: string): string => moved.get(id)?.previousId ?? id;
    const taken = rekeyed.map(m => ({ edge: m.edge, previousId: before(m.previousId) }));
    collapsed.push(...deletedDuplicateEdgeIds.map(before));
    for (const left of [...rekeyed.map(m => m.previousId), ...deletedDuplicateEdgeIds]) { moved.delete(left); relinked.delete(left); }
    for (const m of taken) moved.set(m.edge._id, m);
    for (const id of relinkedIds) relinked.add(id);
  }
  return { rekeyed: [...moved.values()], deletedDuplicateEdgeIds: collapsed, relinkedIds: [...relinked], forks: allForkIds(relinks.map(r => r.forks)) };
}
