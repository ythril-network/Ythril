/**
 * Moving an edge onto the id its identity derives, when that identity has changed.
 *
 * ## Why this exists
 *
 * An edge's `_id` is `uuidv5` over `(from, to, label)`, so two peers creating the same relationship arrive at
 * the same id without talking and the sync collision becomes an idempotent no-op. Mongo's `_id` is immutable,
 * though, and two paths change what an edge IS: `merge.ts` relinks an endpoint, and `updateEdgeById` accepts
 * a new label. After either the stored id no longer equalled its derivation, so the next peer to create that
 * triplet derived the correct id, inserted, and hit the unique index — the exact defect the derivation
 * removes, surviving on the two paths that matter most.
 *
 * ## Why delete-and-insert is safe here
 *
 * The old id and the new id are different documents, so the delete and the insert never touch the same row.
 * What matters is the version (`seq`) each is stamped with, and the position each lands at (bundle-81):
 *
 * - The **tombstone** propagates through `/api/sync/tombstones`, which applies no `originalSeq` filter. That
 *   filter belongs to the tombstone STUBS appended to the docs stream and is a dedup for that stream, not the
 *   delete channel — so a peer learns of the delete whatever its cursor.
 * - The **insert** lands AFTER the tombstone, in position. A peer that pulls the tombstone and stops has advanced
 *   its cursor past the delete; with the insert above that cursor it picks the edge up on the next pull, and
 *   the window is a sync cycle. Below it, the peer would keep only the delete — the one ordering that loses
 *   the edge. The tombstones are written (and take their positions) first, then the inserts take theirs.
 * - The **versions** are stamped before anything is written, tombstones first (`stampTombstones`) and the inserts
 *   knowing them (`known`): an insert onto an id another move is vacating is stamped above the tombstone written for it.
 *
 * A peer applying the incoming edge skips it when `tombstone.seq >= incoming.seq`. The insert's version is always above
 * any tombstone held for its id, so an edge later re-keyed BACK onto a previous id is re-created rather than suppressed by the
 * tombstone the first re-key left behind.
 *
 * **The file move is not the model for the versions and the tombstones.** It re-keys with no tombstone and no new version (its rows
 * keep the seq they had and take a fresh position, and a path's deletion is told to peers by a FILE tombstone). Copying that here would leave every peer
 * holding the edge under its old id for ever, beside the new one. What the two share is the destination guard
 * (`assertNewIdsFree`, `files/rekey-rows.ts`) and nothing else.
 *
 * ## Its own module rather than a function in `edges.ts`
 *
 * Two reasons, and the second is the load-bearing one. `edges.ts` was at its 650-line ceiling. And `merge.ts`
 * is the other caller — importing it from `edges.ts` would put the two biggest brain modules in a runtime
 * dependency for the sake of one function, where a leaf both can reach costs nothing.
 */
import { col, asDoc, asFilter } from '../db/mongo.js';
import type { ClientSession } from 'mongodb';
import { versionsFor } from '../util/version-stamp.js';
import { withLandingStamp, localRow } from '../sync/record-position-stream.js';
import { inChunks, ROWS_PER_BULK_COMMAND } from '../util/chunks.js';
import { readStoredById } from '../db/read-by-id.js';
import { assertNewIdsFree } from '../files/rekey-rows.js';
import { isWrittenHere } from '../sync/written-here.js';
import { edgeIdFor } from './edge-id.js';
import { withoutVector } from './read-projection.js';
import type { EdgeDoc } from '../config/types.js';
import type { RefKind } from '../config/types-knowledge.js';
import { storedEdgeKind } from './entity-refs.js';
import { removeWithTombstones, stampTombstones } from './tombstones.js';
import { spaceCollection } from '../db/space-collection.js';
import { rekeyedRow, CONVERTED, WRITE_GUARD_FIELDS, type EdgeGuards } from '../sync/local-only-fields.js';
import { admitSpaceWrite, assertSpaceTakesWrites } from '../spaces/space-write-gate.js';
import { convertedInForce } from '../spaces/schema-stamp.js';
import { convertedOp, convertedSetOf, type StampedMeta } from './converted-values.js';
import { eraPlannedUnder } from '../spaces/quantities-in-usual-unit.js';

/**
 * The converted quantities (Q-992) a re-keyed edge carries: the caller's own value (a relabel states its new label's in `alsoSet`, from the
 * pair its check used; restated below when that is no longer the meta in force), else the stored one while the label is unchanged (a move of the ends changes no type), else none — `rekeyedRow`
 * drops every other, so a moved row never keeps a value read by its old label.
 */
function convertedCarried(existing: object, alsoSet: Readonly<Record<string, unknown>>, label: string): Record<string, unknown> {
  if (CONVERTED in alsoSet) return { [CONVERTED]: alsoSet[CONVERTED] };
  const stored = existing as Readonly<Record<string, unknown>>;
  return stored['label'] === label && CONVERTED in stored ? { [CONVERTED]: stored[CONVERTED] } : {};
}

/**
 * The result of a re-key. `null` where the identity did not change, so a caller can fall through to its
 * ordinary update instead of branching on a boolean it has to interpret.
 */
export interface EdgeRekey {
  /** The document as it is now stored, WITHOUT its vector — see the strip in `rekeyEdge`. */
  edge: EdgeDoc;
  /** The id it used to be under, which now has a tombstone. */
  previousId: string;
}

/**
 * The embed-queue work a re-key leaves for its caller: retire `previousId`, enqueue `edge._id`.
 *
 * ## Why the caller does it and not `rekeyEdge`
 *
 * `enqueueEmbedJob` and `retireEmbedJob` take no session, so inside `merge.ts`'s `withTransaction` they
 * commit immediately while the edge itself is still uncommitted — and `enqueueEmbedJob` then calls
 * `markSpaceMayHaveWork`, which wakes the worker synchronously. The merge transaction continues through
 * fact, chrono and file relinking and an `await embed(...)` round trip before it commits, so the woken
 * worker has ample time to claim the job, fail to see the insert, report `gone`, and have that treated as
 * success — deleting the job. The transaction then commits an edge with no vector and no job, and nothing
 * re-enqueues it.
 *
 * Retiring inside the transaction is wrong in the mirror direction: an abort would roll the delete back and
 * leave the surviving edge with its job already removed.
 *
 * So the queue is touched AFTER the write is durable, by whoever knows when that is. `updateEdgeById` has no
 * transaction and can do it immediately; `merge.ts` does it once `withTransaction` has returned.
 */
export function embedQueueWorkFor(rekey: EdgeRekey): { retire: string; enqueue: string } {
  return { retire: rekey.previousId, enqueue: rekey.edge._id };
}

/**
 * Thrown when the identity an edge is being moved onto is already taken by another edge.
 *
 * A raw `E11000` from the driver reaches the caller as a five-line Mongo error naming an index, which says
 * nothing about what they did. `merge.ts` already resolves this case upstream — `detectDuplicateEdges` finds
 * the absorbed edges whose post-relink triplet a survivor already holds and deletes them rather than
 * relinking — so this is the guard for the case upstream missed, and it should say which edge is in the way.
 */
export class EdgeIdentityTaken extends Error {
  constructor(readonly existingId: string, from: string, to: string, label: string) {
    super(`an edge already connects ${from} -[${label}]-> ${to} (${existingId})`);
    this.name = 'EdgeIdentityTaken';
  }
}

/**
 * The one answer to {@link EdgeIdentityTaken}, on every door: `409 edge_identity_taken` naming the edge in the way.
 * The REST route and the MCP dispatcher both call it, so a relabel onto a held identity is not a 409 with a code on one
 * door and a codeless `400` on the other; `undefined` for any other error.
 */
export function edgeIdentityTakenAnswer(err: unknown): { status: 409; body: { error: 'edge_identity_taken'; message: string; existingId: string } } | undefined {
  if (!(err instanceof EdgeIdentityTaken)) return undefined;
  return { status: 409, body: { error: 'edge_identity_taken', message: err.message, existingId: err.existingId } };
}

/**
 * Move an edge onto the id `(from, to, label)` derives, when that is not the id it is already under — one move
 * through `rekeyEdges`, which is the one implementation (see its docblock for the rules).
 *
 * @param next     the identity to move onto. Fields it omits keep their stored value.
 * @param alsoSet   extra fields to write onto the re-inserted document, as the caller's own update would have.
 * @param alsoUnset fields the caller's update REMOVES — its `$unset` keys. Not optional in spirit, only in
 *                  signature: a re-key builds the new document from the stored one, so a removal it is not
 *                  told about is spread straight back in, and the caller is handed a response with the field
 *                  deleted while the row keeps it. It carries more than `deleteFields` — `_expireAt` for a
 *                  `ttlDays: null`, and the pre-3.1 suppression key — and the TTL case is the one that loses
 *                  data: the owner is told with a 200 that the edge no longer expires, and the sweep removes
 *                  it on the original schedule.
 * @param guards the write guards the moved row is stamped with (`guardsIn`) for its NEW identity: the functional and the symmetric one — the value `guardFor` computed for its NEW subject
 *                   (`brain/write-plan/plan-edge.ts`), which this never derives: the key and the condition for having one live in
 *                   that one function. `undefined`: the row carries no guard (the old one is dropped whatever the caller says).
 *                   A caller that passes one moves a single edge, by label.
 * @param atReadVersion see {@link rekeyEdges}: move only while the stored row still holds the version `existing` was read at.
 * @param convertedFrom see {@link rekeyEdges}: the pair the converted value in `alsoSet` was stated from.
 * @returns `null` when the derived id is the one already stored — the caller does its ordinary update — and, with `atReadVersion`, when the
 *          stored row moved past the read: nothing was deleted or inserted, and the caller's ordinary update, filtered by the same version,
 *          answers it as moved.
 */
export async function rekeyEdge(
  spaceId: string,
  existing: EdgeDoc,
  next: EdgeNext,
  alsoSet: Record<string, unknown> = {},
  alsoUnset: readonly string[] = [],
  session?: ClientSession,
  guards?: EdgeGuards,
  { atReadVersion = false, convertedFrom }: { atReadVersion?: boolean; convertedFrom?: StampedMeta } = {},
): Promise<EdgeRekey | null> {
  const [moved] = await rekeyEdges(spaceId, [{ existing, next }], alsoSet, alsoUnset, session, guards, { atReadVersion, ...(convertedFrom ? { convertedFrom } : {}) });
  return moved ?? null;
}

/**
 * Thrown by a re-key at the read version (`atReadVersion`) when SOME of its rows moved past the version they were read at and others did not:
 * the rows it did delete must not stay deleted, so the caller's transaction is aborted by this throw. A re-key whose rows ALL moved answers
 * `null` for each instead, with nothing written.
 */
export class EdgeMovedSinceRead extends Error {
  constructor(readonly ids: readonly string[]) {
    super(`edge(s) ${ids.join(', ')} were written after they were read, so the re-key moved none of them`);
    this.name = 'EdgeMovedSinceRead';
  }
}

/** One edge a `rekeyEdges` call is asked to move: the stored document, and the identity to move it onto. */
export interface EdgeMove {
  existing: EdgeDoc;
  next: EdgeNext;
}

/**
 * The identity a re-key moves an edge onto: each part absent keeps the stored one. `kinds`, when given, are the end kinds of the moved row,
 * BOTH sides (absent is an entity end): a relabel onto an inverse name swaps the ends and their kinds together (Q-767), and an id derived
 * from the stored kinds with swapped ends is another edge's (probe-id-and-older-reader.mjs).
 */
export interface EdgeNext {
  from?: string; to?: string; label?: string;
  kinds?: { readonly fromKind?: RefKind | undefined; readonly toKind?: RefKind | undefined };
  /**
   * The start of the period the moved row holds (Q-879: part of the identity when set), in the stored form; `null` when the move removes it, absent
   * when it keeps the stored one. The row's own field is the caller's `alsoSet`/`alsoUnset` to write: this names only what the id derives from.
   */
  validFrom?: string | null;
}

/**
 * The moves whose new id is free once the others have left theirs. An edge that stays keeps its own id taken, and another move may want that one, so the
 * question is asked again until nothing more stays: each round drops at least one move.
 */
async function withoutTakenIds<M extends { existing: EdgeDoc; newId: string }>(collName: string, moves: readonly M[], session?: ClientSession): Promise<readonly M[]> {
  const stored = await readStoredById<{ _id: string }>(collName, moves.map(m => m.newId), { _id: 1 }, session ? { session } : {});
  let moving = moves;
  for (;;) {
    const leaving = new Set(moving.map(m => m.existing._id));
    const free = moving.filter(m => !stored.has(m.newId) || leaving.has(m.newId));
    if (free.length === moving.length) return moving;
    moving = free;
  }
}

/**
 * Move many edges onto the ids their identities derive — THE re-key, for one edge (`rekeyEdge`) or a merge's
 * thousands (`Q-107` part 3a). Each move is decided exactly as one is, and the writes are one command per chunk:
 * a delete, the tombstones, the inserts.
 *
 * Every caller runs this inside a transaction under the horizon hold (`inHeldTransaction`), because the seq
 * block's release here precedes the commit.
 *
 * @param moveForeign move an edge a PEER authored as well (default: not, see below). Only Review's fork resolve asks it: the fork an edge names is
 *          deleted whoever authored the edge, so leaving the edge under the fork's id would leave it pointing at nothing, and the cost the rule
 *          below names — a peer that refuses this instance's tombstone keeps the old row beside the new one — is the cost of the fork's own
 *          tombstone, which a peer that authored the fork refuses in the same way.
 * @param atReadVersion move each edge only while its stored row still holds the version (`seq`) its `existing` was read at: the version is in
 *          the filter of the delete itself, so a write that landed after the read is never deleted with the row and replaced by the stale read
 *          (a relabel with `If-Match`, the conversion run's relabel). When no row matches, nothing is written and every move answers `null`; when
 *          only some do, {@link EdgeMovedSinceRead} is thrown so the caller's transaction undoes the part deleted.
 * @param convertedFrom the meta (the pair `readMetaForWrite` answered) the caller stated its converted value from, in `alsoSet` (a relabel). Asked under the
 *          position the re-key holds (`convertedInForce`): when the converted key of the meta in force is not that pair's, each moved row states its value
 *          from the meta in force, so a relabel that read an older meta and lands after the sweep does not keep the old value under the new marker.
 *          Omitted by a move of the ends, which keeps the stored value of an unchanged label.
 * @param stayWhereTaken an edge whose new id a stored edge holds stays under its own id (`null`) where a move otherwise throws {@link EdgeIdentityTaken}. For a
 *          relink, which settled by identity that no stored edge says the same: the holder is another relationship that was changed in place earlier and kept
 *          its id, and refusing would refuse the whole relink for as long as that edge exists. A relabel does not ask it: its caller chose the identity.
 * @returns one entry per move, in order: the re-key, or `null` where the edge stays under its id — the derived id
 *          is the one it already has, a PEER authored it (see below), or its new id is taken (`stayWhereTaken`). The caller writes those in place.
 */
export async function rekeyEdges(
  spaceId: string,
  moves: readonly EdgeMove[],
  alsoSet: Record<string, unknown> = {},
  alsoUnset: readonly string[] = [],
  session?: ClientSession,
  guards?: EdgeGuards,
  { moveForeign = false, atReadVersion = false, stayWhereTaken = false, convertedFrom }: { moveForeign?: boolean; atReadVersion?: boolean; stayWhereTaken?: boolean; convertedFrom?: StampedMeta } = {},
): Promise<Array<EdgeRekey | null>> {
  // Refused before the plan is read; the write below is admitted and counted again, at the instant it is made.
  assertSpaceTakesWrites(spaceId, 'edges');
  // A FORK edge is never re-keyed onto its subject's derived id (Q-624 §7, §8): the relink partitions forks out and re-mints them (`remintForks`).
  const fork = moves.find(m => typeof (m.existing as { forkOf?: unknown }).forkOf === 'string');
  if (fork) throw new Error(`rekeyEdges was handed the fork edge '${fork.existing._id}' (forkOf set): a fork follows its subject by a re-mint, never by a re-key`);
  const planned = moves.map(({ existing, next }) => {
    const from = next.from ?? existing.from;
    const to = next.to ?? existing.to;
    const label = next.label ?? existing.label;
    // The kinds come from the STORED edge: a rekey moves an endpoint or renames a label, and neither changes
    // what kind of record an endpoint is. Omitting them here would derive the pre-M-3 id and rekey every
    // widened edge onto a collision. Unless the move states them (`next.kinds`): a relabel that swaps the ends swaps their kinds (Q-767).
    const kinds = next.kinds ? { fromKind: storedEdgeKind(next.kinds.fromKind), toKind: storedEdgeKind(next.kinds.toKind) } : undefined;
    // The start of the period is part of the identity (Q-879): the stated one, none when the move removes it, else the stored one.
    const validFrom = next.validFrom === null ? undefined : next.validFrom ?? existing.validFrom;
    const newId = edgeIdFor(from, to, label, kinds ? kinds.fromKind : existing.fromKind, kinds ? kinds.toKind : existing.toKind, validFrom);
    // The common case by far is an ordinary field patch. Delete-and-inserting one would write a tombstone and
    // briefly remove the edge from every peer for a description edit.
    if (newId === existing._id) return null;

    /*
     * ── ONLY THE AUTHOR MAY MOVE IT ─────────────────────────────────────────────────────────────────────
     *
     * A peer applies a tombstone only when `authorises` (`sync/deletion-authority.ts`) says so: the delivering peer
     * proved it issued the tombstone AND wrote the document, or — on a pub/sub or tree network — the delivering peer
     * is the receiver's direct UPSTREAM and delivered the document itself. A re-key issues the tombstone as THIS
     * instance, and a receiver that is not downstream of it (a mesh peer, the upstream of this instance) holds
     * nothing it delivered, so only an edge THIS instance authored is one every receiver will delete. The decision
     * is spelled here rather than asked of the module because it is the SENDING side's question — which of its
     * own rows are safe to move — and it is stricter than `tombstoneGoverns` on purpose: an edge with an EMPTY
     * author is the issuer's to delete as far as a receiver is concerned, and is still not moved here.
     *
     * Edges replicate carrying their ORIGINAL author, so a tombstone this instance issues for an edge a peer
     * authored is dropped by that peer — while the insert half propagates normally, because the edges pull has
     * no author filter and the docs stream's tombstone stubs are skipped by the sync engine. The peer would
     * keep the old row AND gain the new one: two rows for one relationship, and the old one still asserting a
     * relationship that no longer exists. That is worse than the limit this function removes.
     *
     * Issuing the tombstone under `existing.author.instanceId` instead does not work either: it clears the
     * author check and then fails the issuer proof, which requires the DELIVERING peer to be the issuer — a
     * tombstone relayed on behalf of another author is declined and logged as cross-instance delete forgery.
     *
     * So an edge authored elsewhere is not moved. The caller falls through to its ordinary in-place update,
     * which is what happened before this function existed and which converges — the edge simply keeps an id
     * its identity no longer derives, exactly the documented limit, now narrowed to edges we did not write.
     *
     * Lifting it needs a delete a peer can apply without authorship: a tombstone that names its successor and
     * is applied as a MOVE. That is a change to a sync contract two other parties consume, and it is not
     * smuggled in behind a bug fix.
     */
    // Only a row written HERE moves: the one predicate (`sync/written-here.ts`), delivery first, so a peer's row that names this instance as author stays put.
    if (!moveForeign && !isWrittenHere(existing)) return null;
    return { existing, from, to, label, newId, kinds };
  });
  const collName = spaceCollection(spaceId, 'edges');
  const wanted = planned.filter((m): m is NonNullable<typeof m> => m !== null);
  const moving = stayWhereTaken ? await withoutTakenIds(collName, wanted, session) : wanted;
  if (moving.length === 0) return planned.map(() => null);

  const coll = col<EdgeDoc>(collName);
  // BEFORE anything is written. After the delete, a refused move would have destroyed the edge it declined to
  // relocate. The guard is the one a file move asks (`files/rekey-rows.ts`): any row at a new id that is not itself moving is a
  // refusal, read in the caller's session, and two moves onto ONE id are the same refusal.
  const byNewId = new Map(moving.map(m => [m.newId, m]));
  await assertNewIdsFree(collName, moving.map(m => ({ from: m.existing._id, to: m.newId })), (to) => {
    const m = byNewId.get(to)!;
    return new EdgeIdentityTaken(to, m.from, m.to, m.label);
  }, session ? { session } : {});

  const now = new Date().toISOString();
  // The versions of the whole re-key, taken BEFORE anything is written (a move that would stamp above the ceiling is refused here, with the
  // transaction aborted and nothing half moved), in THIS ORDER — see the module docblock: every tombstone below every insert, because the
  // inserts are stamped knowing the tombstone versions (`known`). A move onto an id another move is vacating is the case it holds.
  const tombstones = moving.map(m => ({ _id: m.existing._id, type: 'edge' as const, deletedAt: now, originalSeq: m.existing.seq }));
  const tombVersions = await stampTombstones(spaceId, tombstones, session ? { session } : {});
  const tombAt = new Map(tombVersions.map(v => [v.id, v.version] as const));
  const insertVersions = await versionsFor(spaceId, moving.map(m => m.newId), { parts: ['edges'], known: tombAt, ...(session ? { session } : {}) });
  // The re-key (the old rows' removal, their tombstones and the inserts) is ONE admitted and counted unit, from its own check (`admitSpaceWrite`).
  const written = await admitSpaceWrite(spaceId, 'edges', async (): Promise<EdgeDoc[] | null> => {
    const opts = session ? { session } : {};

    // At the read version: the old rows are deleted only where they still hold the version they were read at, in the delete's own filter, so
    // a write that landed after the read keeps its row. None matched: nothing written, the moves answer null. Some: the throw undoes them.
    if (atReadVersion) {
      const gone = await coll.deleteMany(asFilter<EdgeDoc>({ $or: moving.map(m => ({ _id: m.existing._id, seq: m.existing.seq ?? null })) }), opts);
      if (gone.deletedCount === 0) return null;
      if (gone.deletedCount !== moving.length) throw new EdgeMovedSinceRead(moving.map(m => m.existing._id));
    }

    // The old rows go, then their tombstones (`removeWithTombstones`), stamped and positioned before the inserts.
    await removeWithTombstones(spaceId, 'edges', tombstones, { session, versions: tombVersions });

    // The stored document carried forward, not rebuilt: `createdAt`, `author`, `tags`, `description` and
    // `properties` describe the relationship, and the relationship did not change — only which entities it
    // connects, or what it is called. Rebuilding would reset an edge's provenance on every entity merge.
    return withLandingStamp(spaceId, insertVersions.map(v => localRow(v.version)), async (patches) => {
      // Under the position just taken: when the meta the caller's value came from is not the one in force now, every moved row states its value from
      // the one that is (the sweep ended before this landed, and nothing else would heal it).
      const inForce = convertedFrom === undefined ? undefined : convertedInForce(spaceId)(convertedFrom);
      const stored = moving.map(({ existing, newId, from, to, label, kinds }, i) => {
        // `rekeyedRow`: a row under a NEW id is a record written here, so it is stamped as nobody's delivery — the
        // upstream that delivered the OLD row has no claim on what this instance made of it (`sync/local-only-fields.ts`) — and it carries
        // none of the old row's position: the landing's own (`patches[i]`: version, position, written here) is the patch.
        const doc = rekeyedRow({ ...existing, ...alsoSet }, { _id: newId, from, to, label, updatedAt: now, ...convertedCarried(existing, alsoSet, label), ...patches[i]! }) as unknown as EdgeDoc;
        // Stated kinds are the moved row's, an entity end stored absent: the id above was derived from them.
        if (kinds) { delete doc.fromKind; delete doc.toKind; Object.assign(doc, kinds.fromKind ? { fromKind: kinds.fromKind } : {}, kinds.toKind ? { toKind: kinds.toKind } : {}); }
        // The write guard (`Q-439`), AFTER the drop `rekeyedRow` made: the OLD marker named the old `(from, label)` and is gone, and
        // a move onto a label that is functional in a strict space is stamped for its NEW one. Never through `alsoSet`, which the
        // drop would erase too. A merge passes no guard: it reports a functional breach and must never fail on the guard.
        // The guards the row carries, as `guardsIn` decided them (each a row of the guard table); a key that is no write guard is a caller's bug, never stamped.
        if (guards !== undefined) {
          for (const field of Object.keys(guards)) if (!WRITE_GUARD_FIELDS.has(field)) throw new Error(`rekeyEdges: '${field}' is not a write guard field`);
          Object.assign(doc, guards);
        }
        // BEFORE the write, never on the copy that is returned. Removing them from the response alone is what made
        // a GET immediately contradict the 200 that created the row.
        for (const key of alsoUnset) delete (doc as unknown as Record<string, unknown>)[key];
        // The value of the row as it is stored, from the meta in force, through the `convertedOp` every writer uses.
        if (inForce !== undefined) {
          delete (doc as unknown as Record<string, unknown>)[CONVERTED];
          // Q-1002: its unit-less values are in the usual unit of the meta the caller's value came from, read in the one in force by that era.
          Object.assign(doc, convertedSetOf(convertedOp(inForce, 'edge', doc, eraPlannedUnder(convertedFrom?.meta, 'edge'))));
        }
        return doc;
      });
      for (const chunk of inChunks(stored, ROWS_PER_BULK_COMMAND)) {
        await coll.insertMany(chunk.map(d => asDoc<EdgeDoc>(d)), { ordered: true, ...opts });
      }
      return stored;
    }, 'edge.rekey');
  });

  /*
   * INSERTED with its vector, RETURNED without one.
   *
   * The stored document must keep the embedding — dropping it would blank the vector on every entity merge
   * and take the edge out of recall until the queue caught up. But `merge.ts` reads its edges with their
   * vectors, so the documents reaching here can carry 768-float arrays, and `updateEdgeById` sends what this
   * returns straight back as its 200. `upsertEdge` leaked exactly this way, measured against the live stack,
   * and the fix was the same shape: strip at the return, not at the write.
   */
  if (written === null) return planned.map(() => null);
  const byPrevious = new Map(moving.map((m, i) => [m.existing._id, { edge: withoutVector(written[i]!), previousId: m.existing._id }]));
  return planned.map(p => (p === null ? null : byPrevious.get(p.existing._id) ?? null));
}
