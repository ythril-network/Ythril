/**
 * Accept an arriving page — ONE rule for every door a peer's records come through (`Q-204`, `Q-225`, `Q-232`):
 * `POST /api/sync/batch-upsert`, the four single-record push routes (a page of one), and the engine's PULL.
 * Moved here from `api/sync/docs.ts` (`acceptPushedPage`), where it served the push alone; the pull accepted by seq
 * and validated nothing.
 *
 * ## Why one function for both doors
 *
 * Push and pull are two doors to one arrival, and each was individually defensible: the push planned each page
 * (a held tombstone governs a record its issuer authored, an equal-seq divergent fact FORKS within the caps, an
 * in-page unique-key collision is decided first-accepted-wins) and validated every document against its `Incoming*`
 * schema, while the pull wrote whatever was newer by seq. So the same document delivered the other way round
 * resurrected a deleted record, dropped one side of a divergence, stored a key the schema strips and a field of the
 * wrong type, and stored a file whose `parentFileId` was not a string as a top-level file. The gap was only visible
 * by sending one document through both, which `push-and-pull-decide-alike-db` now does for every verdict.
 *
 * ## The order, and why each step is where it is
 *
 *  1. **Validate** (`admitArrivals`, `sync/arrival-shape.ts`): the family's wire schema, then the writer's shape
 *     rule. A refused document is `rejected` on its own, never planned and never bumped over.
 *  2. **Plan** each family against what is stored (`planArrivals`, pure): one tombstone read for the page, one
 *     stored read per family, and fork reads only for facts that may fork. The door is told to the planner for its
 *     one stated difference (a chrono type outside the vocabulary is dropped on push only). A page that sets copies of chrono entries aside, brings open
 *     versions of them or replaces one at its version waits for its turn first and is planned in it (`sync/repeated-versions.ts`); one that waits too
 *     long has written nothing.
 *     Then **room** is asked for once, for all the page brings (Q-982): a page that a storage limit has no room for stores nothing. That is after the turn,
 *     so it is asked for the plan that is written, and a refusal ends the turn too.
 *  3. **Write** the winners through `writeArrivals`. A winner whose write fails (a unique-index duplicate, a store
 *     refusal) is replaced by the version the page accepted before it, so the outcome stays the sequential one. A
 *     winner the write found DIVERGED from a same-seq copy stored meanwhile is planned again and forks (`Q-232`).
 *     A stale tombstone is deleted only once its record has LANDED.
 *  4. **No counter moves.** An arrival never raises the space's version counter (D-19 B, Q-241): a peer's version is the peer's, kept
 *     as it arrived, and the stamp of a local write over it is computed from the record it replaces (`util/version-stamp.ts`).
 *     A page's records take their positions in the writer, one block per chunk.
 *  5. **Forks**, then the parent swaps: an arriving copy that wins the equal-seq tie (`arrivingWinsTie`, Q-324) turns the stored copy into a fork
 *     (written here with the others, keeping that copy's own stamps and delivery stamp) and only then replaces the parent at its own seq under
 *     `equalSeqSwapGuard`, so a failed parent write leaves both texts stored. A swap the guard or a unique index refuses is kept as a fork of the
 *     arriving copy instead. A fork is a LOCAL write and takes a local version, stamped above the record it forks from (the stored
 *     copy), so it sorts above the arrival that caused it — and a parent at the ceiling refuses its fork (`rejected`). It keeps
 *     the divergent copy's `createdAt` and `updatedAt`: the fork holds what the other peer wrote, when it wrote it, and "now"
 *     would give it a fresh retention window and make two receivers store two documents under one derived fork id. It lands as
 *     an arrival (its own position); its embed jobs are queued after. A fork write that fails for the store's reasons fails the
 *     page (a push answers 500/503, a pull holds its watermark). Chrono copies the write found diverged are planned again here, in the page's turn.
 *  6. **Report**: the forks dropped at their cap are named once per page (the sender moves past them), and every
 *     landed edge and link is checked for strict linkage — on every door (it was the single edge route's and the
 *     batch's links only).
 *
 *  7. **Recorded** (`sync/arrival-recording.ts`, `Q-93`, R6-9), in two halves that straddle the write. BEFORE it, each family's documents the
 *     plan may write are judged against the space's schema and the copy each replaces is read — afterwards it is gone. AFTER it, for the
 *     documents that LANDED (the winners and the forks, whatever else the page did), what each carries that the replaced copy lacked is
 *     answered per document (`AcceptedFamily.recorded`: the single routes' rows, the batch's count) and said once for the page — a counter,
 *     one line per (space, peer) per window, and a summary of names and counts the pull's history row keeps. A space in `off` records only a companion
 *     key that breaks the naming rule (Q-993), and a recorder that breaks never stops the write: it says so once and the page goes on. This is the ONE recording site of a peer's
 *     documents; the admin restore asks the same module.
 *
 * Every operation of the page is bounded (bundle-30 `B2`): a stalled lock on a record or on the counter row would
 * otherwise hang a push with no bound at all, so the door could never answer the retryable 503 a stall is, and a
 * pull would hold its member's cycle. The fork's hold, nested inside, keeps whichever deadline is sooner.
 *
 * An admin import is a RESTORE, not a door of this accept: it replaces what is stored, unplanned (`writeArrivals`
 * with `restore`).
 */
import { getAllowedChronoTypes } from '../spaces/schema-validation.js';
import { getConfig } from '../config/loader.js';
import { log, peerList, peerText } from '../util/log.js';
import { versionsForRows } from '../util/version-stamp.js';
import { SAY_ONCE_WINDOW_MS, warnOnce } from '../util/warn-once.js';
import { withinWriteBound } from '../db/write-bound.js';
import { TOMBSTONE_TYPE_OF } from '../config/types.js';
import { QuotaError } from '../quota/quota.js';
import { arrivalsGrowth, type ArrivedRecord } from '../quota/record-growth.js';
import type { Growth, RoomHold } from '../quota/room-ledger.js';
import { holdRoom } from '../quota/space-room.js';
import { noteRoom } from './waits-for-room.js';
import type { LinkageCheck } from './linkage-check.js';
import { writeArrivals, warnArrivalsNotStored, convergeFileStamps, type ArrivalOutcome, type ArrivalRefusal } from './arrivals.js';
import { writeResolvedElsewhere } from './resolved-elsewhere.js';
import { metadataConflictIdFor, recordMetadataConflicts, dropMetadataConflicts, peerLabelFor } from './metadata-conflict.js';
import { admitArrivals } from './arrival-shape.js';
import { planArrivals, equalSeqSwapGuard, forkIdFor, type ArrivalPlan, type ArrivalPlanInput, type BodyHashes, type StoredCopy, bodyHashesOf, isForkingFamily, FORKING_FAMILIES, MAX_FORK_DEPTH, MAX_FORKS_PER_RECORD, type ArrivalDoc, type ArrivalDoor, type ArrivalVerdict, type PlannedFamily } from './upsert-plan.js';
import { authoredContentHash } from './authored-content.js';
import { rekeyedRow } from './local-only-fields.js';
import { REPLICATED_FAMILIES, RECORD_TYPE_OF, familyOf, type PayloadKey, type ReplicatedFamily } from './replicated-families.js';
import { readPageTombstones, readPushStored, readForkContext, deleteSupersededTombstones } from './push-reads.js';
import { offerAgain } from './offered-again.js';
import { dropRepeatedVersions, entriesTouched, inTurnOfVersions, placesByContent } from './repeated-versions.js';
import { withArrivedDates } from '../brain/stated-dates.js';
import { watchArrivals, recordedOf, sayRecorded, summarise, type ArrivalWatch, type RecordedSummary } from './arrival-recording.js';
import type { SchemaViolation } from '../spaces/schema-validation.js';
import { assertPositionsReady } from './positions-ready.js';
import { noteOwedSchemaSnapshots } from './schema-snapshot-owed.js';
import { edgeIdentityAdmitsForks, edgeIdentityAdmitsPeriods } from '../spaces/edge-identity-index.js';
import { EdgeIdentityBuilding } from '../util/errors.js';
import { syncInvalidForksTotal, syncArrivalsSetAsideTotal, recordsFailingTheirSchema } from '../metrics/registry.js';

type Arrived = Record<string, unknown> & ArrivalDoc;

/** What became of each document of one family, by its index in what was handed in. */
export interface AcceptedFamily {
  /** One per document handed in, in order: what sequential processing would have answered. */
  verdicts: ArrivalVerdict[];
  forkIds: Array<string | undefined>;
  /**
   * Admitted although the fork id could not be derived from the body (a legacy fact fork under its stored parent, a chrono fork a redaction took the
   * bytes of): stored as an ordinary arrival, and counted so a peer's report of it reads as what it is.
   */
  unverifiable: boolean[];
  /** Why each `rejected` document was refused — the schema's, the shape rule's or the store's words. */
  reasons: Array<string | undefined>;
  /** Refused by the family's wire schema: a single route answers it in its own words. */
  invalid: boolean[];
  /** Each document as its schema parsed it, or undefined where it was refused before parsing succeeded. */
  docs: Array<Arrived | undefined>;
  /**
   * What each document that was STORED carries that its schema does not accept and the copy it replaced lacked (`Q-93`, R6-9), by its
   * index in what was handed in; undefined for a document that was not stored or has nothing new to answer for. Recorded here, once, by
   * `sync/arrival-recording.ts`: a door that answers it (a single push route's rows, the batch's count) reads it from here and decides
   * nothing of its own.
   */
  recorded: Array<SchemaViolation[] | undefined>;
  /** What this family's page recorded, in names and counts — the sync history keeps it. Absent when nothing was recorded. */
  summary?: RecordedSummary;
}

export interface AcceptOptions {
  door: ArrivalDoor;
  /**
   * The peer identity the door PROVES — the pushing token's peer, or the member a pull read from — or undefined for
   * an admin or local token. Record planning does not depend on it, except that a record escapes another issuer's
   * tombstone only when its deliverer is its author.
   */
  deliveredBy: string | undefined;
  /** Who sent it, for the log lines (a member's label); `deliveredBy` when absent. */
  from?: string;
  /**
   * The network the page came over: the pull's cycle, or the network a push names (the sender's word, checked against this instance's
   * config by `conflictNetworkFor`). Recorded on a metadata conflict the page leaves (Q-84). Required, so no door forgets to say it;
   * `undefined` for a door that knows none.
   */
  networkId: string | undefined;
  /**
   * Collects the edges and links that land, for the door to check once its transfer is whole (`sync/linkage-check.ts`).
   * Required, so no door can accept a page without deciding when its references are checked.
   */
  linkage: LinkageCheck;
}

/** A page as it arrives: what each family brings, by its wire key. */
type ArrivingPage = Partial<Record<PayloadKey, readonly unknown[]>>;

const saidNoRoom = warnOnce<string>({ every: SAY_ONCE_WINDOW_MS });

/**
 * Accept one page — see the module docblock. Throws when the page could not be written; never for one document. A page the space or this instance has no
 * room for throws the `QuotaError` with nothing of it stored, and its sender offers it again (Q-982).
 */
export async function acceptArrivingPage(spaceId: string, page: ArrivingPage, opts: AcceptOptions): Promise<Record<PayloadKey, AcceptedFamily>> {
  let room: RoomHold | undefined;
  try {
    const accepted = await acceptPage(spaceId, page, opts, async (growth) => { room = await holdRoom(spaceId, growth, { arriving: true }); });
    notePushedPage(spaceId, page, opts, false);
    return accepted;
  } catch (err) {
    if (err instanceof QuotaError) notePushedPage(spaceId, page, opts, true, err);
    throw err;
  } finally {
    room?.end();
  }
}

/** Remember, and say once per window, that what a member sent waits for room here, or that it no longer does. A pull says it for a family as a whole. */
function notePushedPage(spaceId: string, page: ArrivingPage, { door, deliveredBy }: AcceptOptions, waits: boolean, why?: QuotaError): void {
  if (door !== 'push' || deliveredBy === undefined) return;
  const sent = REPLICATED_FAMILIES.map(f => f.payloadKey).filter(key => (page[key]?.length ?? 0) > 0);
  for (const what of sent) noteRoom({ spaceId, memberId: deliveredBy, side: 'here', door: 'push', what }, waits);
  if (why) {
    saidNoRoom(`${spaceId}\u0000${deliveredBy}`, () => log.warn(`sync push from ${peerText(deliveredBy)}: space '${peerText(spaceId)}': ${peerList(sent, ', ')} not taken `
      + `because of a storage limit; the member offers them again. ${peerText(why.message)}`));
  }
}

/** What the page brings, as the storage limits count it: the newest accepted copy of each record, the copies that swap in, and the forks. */
async function pageGrowth(
  spaceId: string, families: readonly ReplicatedFamily[], planOf: (family: ReplicatedFamily) => Promise<{ plan: ArrivalPlan<Arrived> }>,
): Promise<Growth> {
  const arrived: ArrivedRecord[] = [];
  for (const family of families) {
    const { accepts, swaps, fileSwaps, forks } = (await planOf(family)).plan;
    const docs = [...[...accepts.values()].map(versions => versions.at(-1)!), ...swaps, ...fileSwaps, ...forks].map(a => a.doc);
    arrived.push(...docs.map(doc => ({ collection: family.collection, kind: RECORD_TYPE_OF[family.collection], doc })));
  }
  return arrivalsGrowth(spaceId, arrived);
}

/** The body of {@link acceptArrivingPage}. `askRoom` is asked once, after the page is planned and before the first write of it. */
async function acceptPage(
  spaceId: string, page: ArrivingPage, opts: AcceptOptions, askRoom: (growth: () => Promise<Growth>) => Promise<void>,
): Promise<Record<PayloadKey, AcceptedFamily>> {
  return withinWriteBound(() => inTurnOfVersions(spaceId, async takeTurn => {
    // A space that owes its positions stores nothing and answers `positions_building` (held, to a sender): asked before any element is read.
    await assertPositionsReady(spaceId);
    const { door, deliveredBy } = opts;
    const peer = opts.from ?? deliveredBy ?? 'unknown';
    const where = `sync ${door} from ${peer}`;
    const results = {} as Record<PayloadKey, AcceptedFamily>;
    const sound = {} as Record<PayloadKey, Array<{ index: number; doc: Arrived }>>;

    // ── 1. validate ─────────────────────────────────────────────────────────────────────────────────────────
    for (const { payloadKey: key } of REPLICATED_FAMILIES) {
      const docs = page[key] ?? [];
      const res: AcceptedFamily = { verdicts: docs.map(() => 'rejected' as ArrivalVerdict), forkIds: docs.map(() => undefined),
        reasons: docs.map(() => undefined), invalid: docs.map(() => false), unverifiable: docs.map(() => false), docs: docs.map(() => undefined), recorded: docs.map(() => undefined) };
      results[key] = res;
      const { admitted, refused } = admitArrivals(key, docs);
      for (const r of refused) { res.reasons[r.index] = r.reason; res.invalid[r.index] = r.invalid; }
      // The dates of an entry are read as this instance's own were, before any copy is hashed: one moment in two texts would fork (Q-631).
      sound[key] = admitted.map(a => ({ index: a.index, doc: (key === 'chrono' ? withArrivedDates(a.doc) : a.doc) as Arrived }));
      for (const s of sound[key]) res.docs[s.index] = s.doc;
      warnArrivalsNotStored(where, spaceId, key, 'refused', refused.map((r): ArrivalRefusal => ({ _id: r._id, reason: r.reason })));
      // A repeated id is a sender's bug or a page that overlapped itself; the plan decides its copies in order and
      // writes the newest — said once per page, as the writer says it for a page it is handed whole.
      const seen = new Set<string>();
      const repeated = new Set(admitted.map(a => a.doc._id).filter(id => seen.has(id) || !seen.add(id)));
      warnArrivalsNotStored(where, spaceId, key, 'sent more than once in one page (the newest copy was kept)', [...repeated]);
    }

    // ── 2-3. plan and write, family by family ────────────────────────────────────────────────────────────────
    const forks: Array<{ key: PayloadKey; index: number; doc: Arrived }> = [];
    /** The parent swaps (Q-324): arriving copies that won the tie at an equal seq, written AFTER the fork each one made of the copy it displaces. */
    const swaps: Array<{ key: PayloadKey; index: number; doc: Arrived; stored: Readonly<Record<string, unknown>>; loserForkId: string | undefined }> = [];
    const landed: Array<{ key: PayloadKey; index: number; doc: Arrived }> = [];
    /** The chrono copies whose write found another copy stored at their version: planned again in step 5, in the page's turn. */
    const divergedChrono: Array<{ index: number; doc: Arrived }> = [];
    // What each family's documents carried against the space's schema, looked at BEFORE they were written (the copy they replace is gone
    // afterwards), and what it came to for the ones that landed (`sync/arrival-recording.ts`).
    const watches = new Map<PayloadKey, ArrivalWatch | null>();
    let failure: { err: unknown } | undefined;
    try {
      // One read, as before: the arriving ids, and the parent each fork row names, because a fork row of a record whose tombstone is held is refused with it (D2).
      const readTombstones = () => readPageTombstones(spaceId, REPLICATED_FAMILIES
        .filter(f => TOMBSTONE_TYPE_OF[f.collection] !== undefined).flatMap(f => sound[f.payloadKey].flatMap(s => (s.doc.forkOf === undefined ? [s.doc._id] : [s.doc._id, s.doc.forkOf]))));
      let tombstones = await readTombstones();
      const allowedTypes = () => (door === 'push' ? getAllowedChronoTypes(getConfig().spaces.find(sp => sp.id === spaceId)?.meta) : undefined);
      // A family's plan, made once: chrono and edges are planned ahead of every write (below), and the loop reuses what still holds.
      const plans = new Map<PayloadKey, Promise<{ stored: Map<string, StoredCopy>; plan: ArrivalPlan<Arrived> }>>();
      const planOf = (key: PayloadKey, collection: ReplicatedFamily['collection']) => {
        const done = plans.get(key);
        if (done) return done;
        const planned = (async () => {
          const kind = collection as PlannedFamily;
          const tombType = TOMBSTONE_TYPE_OF[collection];
          const docs: Arrived[] = sound[key].map(s => s.doc);
          const stored = await readPushStored(spaceId, kind, docs);
          // One body hash per document per page: the candidate selection, the plan and the writer's read-back all ask it.
          const hashOf = bodyHashesOf(kind);
          const plan = planArrivals(docs, {
            kind, door, stored, deliveredBy, tombstones: (tombType === undefined ? undefined : tombstones.get(tombType)) ?? new Map(), hashOf,
            ...(kind === 'chrono' ? { allowedTypes: allowedTypes() } : {}),
            ...await forkContextOf(spaceId, kind, docs, stored, hashOf),
          });
          return { stored, plan };
        })();
        plans.set(key, planned);
        return planned;
      };
      // Whether a page sets a copy of a chrono entry aside, or replaces an entry at the version it has, is known by its plan. It then waits for its turn, and
      // everything it rests on is asked again after the wait: entries are settled, changed and deleted meanwhile, and the space itself can change (Q-631).
      if (sound.chrono.length > 0) {
        const { plan } = await planOf('chrono', 'chrono');
        if (plan.swaps.length > 0 || entriesTouched(sound.chrono.map(s => s.doc), plan.verdicts).length > 0) {
          await takeTurn();
          await assertPositionsReady(spaceId);
          plans.clear();
          tombstones = await readTombstones();
        }
      }
      // A page that carries or plans a fork edge waits for a space whose identity index still counts fork rows: asked AFTER planning and BEFORE any write of the page
      // (design 5.4), so the held page leaves nothing half landed, and the sender keeps its copy and offers the page again.
      // The readiness (one listIndexes, design 5.3) is asked ONLY for a page that stores a fork edge: an ordinary page of edges never pays for it.
      if (sound.edges.length > 0) {
        const { plan } = await planOf('edges', 'edges');
        const stored = (k: number): boolean => plan.verdicts[k] === 'upserted' || plan.verdicts[k] === 'updated' || plan.verdicts[k] === 'inserted';
        const storesAFork = plan.forks.length > 0 || sound.edges.some((s, k) => s.doc.forkOf !== undefined && stored(k));
        if (storesAFork && !(await edgeIdentityAdmitsForks(spaceId))) {
          log.warn(`${peerText(where)}: space '${peerText(spaceId)}': the edges of this page are held: this space is rebuilding its edge identity index and cannot store a fork edge yet`);
          throw new EdgeIdentityBuilding(spaceId);
        }
        // An edge with a start (Q-879) waits the same way for a space whose index lacks it: a second period of one triplet would be refused there as a duplicate.
        if (sound.edges.some((s, k) => s.doc.validFrom != null && stored(k)) && !(await edgeIdentityAdmitsPeriods(spaceId))) {
          log.warn(`${peerText(where)}: space '${peerText(spaceId)}': the edges of this page are held: this space is rebuilding its edge identity index and cannot store an edge with a start yet`);
          throw new EdgeIdentityBuilding(spaceId);
        }
      }
      // Room for the whole page or for none of it. Its plans are read ahead only where a limit is set; the loop below takes them as they are.
      await askRoom(() => pageGrowth(spaceId, REPLICATED_FAMILIES.filter(f => sound[f.payloadKey].length > 0), f => planOf(f.payloadKey, f.collection)));
      for (const { payloadKey: key, collection } of REPLICATED_FAMILIES) {
        const items = sound[key];
        if (items.length === 0) continue;
        const tombType = TOMBSTONE_TYPE_OF[collection];
        const { stored, plan } = await planOf(key, collection);
        // A stored copy compared at an equal seq that fails its own schema is hashed raw; counted, so an operator can see how many there are (design section 2).
        for (const copy of stored.values()) if (copy.bodyHash && !copy.bodyHash.normalised) recordsFailingTheirSchema.inc({ family: collection });
        const res = results[key];
        plan.verdicts.forEach((v, k) => { res.verdicts[items[k]!.index] = v; res.forkIds[items[k]!.index] = plan.forkIds[k]; });
        for (const u of plan.unverifiable) res.unverifiable[items[u.index]!.index] = true;
        if (plan.unverifiable.some(u => u.reason === 'legacy')) {
          log.warn(`${peerText(where)}: space '${peerText(spaceId)}': legacy fact fork ids from 5.6.0-5.6.1 cannot be verified; admitted under its stored parent`);
        }
        for (const f of plan.forks) forks.push({ key, index: items[f.index]!.index, doc: f.doc });
        for (const s of plan.swaps) swaps.push({ key, index: items[s.index]!.index, doc: s.doc, stored: s.stored, loserForkId: s.loserForkId });
        // Every version the plan may write: the newest of each id, and the older ones a failed write falls back to — and the copies that swap in.
        watches.set(key, await watchArrivals(spaceId, collection, [...plan.accepts.values()].flatMap(list => list.map(a => a.doc)).concat(plan.swaps.map(s => s.doc), plan.fileSwaps.map(s => s.doc)), door));

        // The winners, then — for any whose write failed — the version accepted before it, until each id lands
        // or runs out of versions.
        let pending = [...plan.accepts.values()].map(list => [...list]);
        const cleanups: Array<{ id: string; below: number; via?: string }> = [];
        const diverged: Array<{ index: number; doc: Arrived }> = [];
        while (pending.length > 0) {
          const out = await writePage(spaceId, key, pending.map(l => l.at(-1)!.doc), { from: peer, deliveredBy });
          const skipped = new Set([...out.newerLocal, ...out.derived, ...out.undecided]);
          const split = new Set(out.diverged);
          const dup = new Set(out.duplicates);
          const covered = new Set(out.tombstoned);
          const refused = new Map(out.refused.map(r => [r._id, r.reason]));
          const next: typeof pending = [];
          for (const list of pending) {
            const top = list.at(-1)!;
            const id = top.doc._id;
            if (covered.has(id)) {
              // A held file tombstone covers the version (Q-229); the versions planned before it are lower, so it covers those too.
              for (const a of list) res.verdicts[items[a.index]!.index] = 'tombstoned';
              continue;
            }
            if (skipped.has(id) || split.has(id)) {
              for (const a of list) res.verdicts[items[a.index]!.index] = 'skipped';
              // A same-seq copy with other content landed meanwhile: this one is a divergence, planned again below.
              if (split.has(id)) diverged.push({ index: items[top.index]!.index, doc: top.doc });
              continue;
            }
            if (dup.has(id) || refused.has(id)) {
              res.verdicts[items[top.index]!.index] = dup.has(id) ? 'duplicate' : 'rejected';
              res.reasons[items[top.index]!.index] = refused.get(id);
              list.pop();
              if (list.length > 0) next.push(list);
              continue;
            }
            const clean = plan.tombstoneCleanups.get(id);
            if (clean?.onLanding) cleanups.push({ id, below: top.doc.seq, ...(clean.via !== undefined ? { via: clean.via } : {}) });
            landed.push({ key, index: items[top.index]!.index, doc: top.doc });
          }
          pending = next;
        }
        /*
         * The file rows that CONVERGE (`Q-419`): the author's own copy, at the seq we hold and with the content we
         * hold, differing only in the timestamp that `merkle` hashes — so the two instances report a divergence every
         * cycle for a row nobody disagrees about. The verdict is the planner's; the write is the one arrival writer's.
         *
         * Outside the accepts loop above because it is not a version to store: nothing is stamped, nothing lands, and a
         * row whose filter went stale in the gap simply did not converge and is asked again next cycle.
         */
        if (plan.converges.length > 0) {
          const stamps = new Map([...plan.converges].map(c => [c.doc._id, stored.get(c.doc._id)?.updatedAt]));
          const done = new Set(await convergeFileStamps(spaceId, plan.converges.map(c => c.doc), stamps));
          for (const c of plan.converges) {
            if (!done.has(c.doc._id)) res.verdicts[items[c.index]!.index] = 'skipped';
          }
        }
        // The file rows that win an equal-seq tie (Q-426): the metadata each displaces is kept as a conflict, then the row is replaced at its own seq.
        await landFileSwaps(spaceId, key, plan.fileSwaps.map(s => ({ index: items[s.index]!.index, doc: s.doc, stored: s.stored })),
          results, landed, { peer, deliveredBy, networkId: opts.networkId });
        if (tombType !== undefined) {
          for (const [id, c] of plan.tombstoneCleanups) if (!c.onLanding) cleanups.push({ id, below: c.below });
          await deleteSupersededTombstones(spaceId, tombType, cleanups);
        }
        // Forks admitted past another instance's tombstone (Q-624 §9a, the arrival half): marked once they landed, as the decline branch marks a fork held first.
        if (plan.marks.length > 0) {
          const landedIds = new Set(landed.filter(l => l.key === key).map(l => l.doc._id));
          const marks = plan.marks.map(m => ({ id: sound[key][m.index]!.doc._id, entry: m.entry })).filter(m => landedIds.has(m.id));
          await writeResolvedElsewhere(spaceId, marks.map(m => ({ collection, kind: tombType ?? collection, id: m.id, entry: m.entry })));
        }
        if (key === 'chrono') divergedChrono.push(...diverged);
        else if (diverged.length > 0) {
          const again = await forkDiverged(spaceId, key, diverged, res, { door, deliveredBy });
          forks.push(...again.forks);
          swaps.push(...again.swaps);
          await landFileSwaps(spaceId, key, again.fileSwaps, results, landed, { peer, deliveredBy, networkId: opts.networkId });
        }
      }
    } catch (err) {
      failure = { err };
    }
    // ── 4. what landed, recorded against the schema; the counter, whatever became of the write; the write's own error is the one thrown (`Q-224`) ──
    // The recording is made of what LANDED so far even when the page failed: a record that is stored and unrecorded is never recorded —
    // the sender offers it again and the plan skips it as already held. It never throws, and never stops what follows.
    const recorded = new Map<PayloadKey, Map<string, SchemaViolation[]>>();
    const record = (key: PayloadKey, entries: ReadonlyArray<{ index: number; doc: Arrived }>, watch: ArrivalWatch | null) => {
      const rows = recordedOf(watch, entries.map(e => e.doc), door);
      for (const e of entries) {
        const found = rows.get(e.doc);
        if (!found) continue;
        results[key].recorded[e.index] = found;
        (recorded.get(key) ?? recorded.set(key, new Map()).get(key)!).set(e.doc._id, found);
      }
    };
    for (const { payloadKey: key } of REPLICATED_FAMILIES) record(key, landed.filter(l => l.key === key), watches.get(key) ?? null);
    const say = (): void => {
      const families = new Map([...recorded].map(([key, docs]) => [key, docs] as const));
      sayRecorded({ spaceId, source: door, peer, families });
      for (const [key, docs] of recorded) results[key].summary = summarise(new Map([[key, docs]]));
    };
    if (failure) { say(); throw failure.err; }

    // ── 5. forks ─────────────────────────────────────────────────────────────────────────────────────────────
    // The fork rows of `list`, written family by family; returns `${family}:${id}` of every fork that did not land (its document is answered `rejected`).
    const writeForks = async (list: typeof forks): Promise<Set<string>> => {
      const notLanded = new Set<string>();
      for (const family of FORKING_FAMILIES) {
        const ofFamily = list.filter(f => f.key === family);
        if (ofFamily.length === 0) continue;
        // A divergence the write found meanwhile (Q-232) forks an edge too: the same hold as the page's (above), asked again because the space may have been ready then.
        if (family === 'edges' && !(await edgeIdentityAdmitsForks(spaceId))) throw new EdgeIdentityBuilding(spaceId);
        // A fork is a new record under an id nothing holds, so there is no copy it replaces; looked at before it is written like any other.
        const forkWatch = await watchArrivals(spaceId, family, ofFamily.map(f => f.doc), door);
        // A fork is a LOCAL version of a divergent copy, stamped above the record it forks from (the stored copy, at the arriving seq):
        // `versionsForRows` over the parents, so a parent at the ceiling refuses its fork (answered `rejected`, Q-241 doneWhen 2) and the
        // other forks of the page land. The copy lands as an arrival (`writePage`), which takes its own position.
        const stamps = await versionsForRows(spaceId, ofFamily.map(f => String(f.doc['forkOf'] ?? f.doc._id)), { parts: [family] });
        const live = ofFamily.flatMap((f, k) => { const s = stamps[k]!; return 'refused' in s ? [] : [{ f, version: s.version }]; });
        let forkOut: ArrivalOutcome | undefined;
        if (live.length > 0) {
          // The divergent copy's own createdAt and updatedAt, never "now" — see step 5 of the module docblock.
          // The fork a STORED copy became keeps whoever delivered that copy (Q-324): stamped with this page's deliverer it would never be offered back to
          // the peer that displaced it, which has not seen the text.
          const delivered = new Map(swaps.flatMap(s => (s.loserForkId === undefined ? [] : [[s.loserForkId, String(s.stored['deliveredBy'] ?? '')] as const])));
          forkOut = await writePage(spaceId, family, live.map(({ f, version }) => ({ ...f.doc, seq: version })),
            { from: peer, deliveredBy, deferEnqueue: true, deliveredByOf: delivered });
        }
        await forkOut?.enqueue();
        const liveIds = new Set(live.map(l => l.f.doc._id));
        const failed = new Set([
          ...ofFamily.map(f => f.doc._id).filter(id => !liveIds.has(id)),
          ...(forkOut?.refused.map(r => r._id) ?? []), ...(forkOut?.duplicates ?? []),
        ]);
        for (const f of ofFamily) {
          if (!failed.has(f.doc._id)) continue;
          results[f.key].verdicts[f.index] = 'rejected';
          results[f.key].forkIds[f.index] = undefined;
          notLanded.add(`${family}:${f.doc._id}`);
        }
        record(family, ofFamily.filter(f => !failed.has(f.doc._id)), forkWatch);
      }
      return notLanded;
    };
    /** Write what a plan sets aside, then the parent swaps of the plan. */
    const settleForks = async (planned: typeof forks, swapping: typeof swaps): Promise<void> => {
      // The chrono entries that stay the entry while an arriving copy is set aside: its sender may have read past them (Q-631).
      const displaced = new Set(swapping.map(s => s.loserForkId));
      await offerAgain(spaceId, [...new Set(planned.filter(f => f.key === 'chrono' && !displaced.has(f.doc._id)).map(f => String(f.doc['forkOf'])))]);
      const forkFailed = await writeForks(planned);
      // The parent swaps, AFTER every fork (Q-324): a swap whose loser fork did not land is not made, so the displaced text is never stored nowhere.
      const refusedSwaps = await landSwaps(spaceId, swapping.filter(s => s.loserForkId === undefined || !forkFailed.has(`${s.key}:${s.loserForkId}`)), results, landed, record, watches, { peer, deliveredBy });
      // A swap the store could not take for a reason of the record (a unique index another record holds, a body moved meanwhile) keeps today's outcome:
      // the arriving copy is kept as a fork under the id ITS body derives, so both texts are stored. Named once per page below.
      if (refusedSwaps.length > 0) await writeForks(refusedSwaps);
    };
    try {
      await settleForks(forks, swaps);
      if (divergedChrono.length > 0) {
        await takeTurn();
        const again = await forkDiverged(spaceId, 'chrono', divergedChrono, results.chrono, { door, deliveredBy });
        swaps.push(...again.swaps);
        await settleForks(again.forks, again.swaps);
      }
      await dropRepeatedVersions(spaceId, entriesTouched(results.chrono.docs, results.chrono.verdicts));
    } finally {
      // Said once for the page, whatever the forks did: what landed is stored, and an operator is told what it carried.
      say();
    }

    // ── 6. report ────────────────────────────────────────────────────────────────────────────────────────────
    /*
     * A DROPPED RECORD is logged HERE, because this is the side that knows why: divergent content at an equal seq
     * that cannot fork any further, so the incoming version is discarded — and the sender moves past it. Holding
     * the watermark back would re-offer a record refused identically every cycle; the fix is visibility.
     */
    for (const family of FORKING_FAMILIES) {
      // A fork refused at its cap was admitted, so its parsed document is there.
      const droppedForks = (results[family].docs as Arrived[]).filter((_, i) => results[family].verdicts[i] === 'forkRefused').map(d => d._id);
      warnArrivalsNotStored(where, spaceId, family, 'DROPPED — divergent content at an equal seq whose fork chain is '
        + `${MAX_FORK_DEPTH} deep or whose record already has ${MAX_FORKS_PER_RECORD} forks; the sender will not offer them again. `
        + 'This space will show as a merkle divergence for each of those records until its forks are resolved. '
        + 'Resolve a fork of that record in Review to make room', droppedForks);
      // A malformed fork row is never stored and never a silent `rejected`: said once for the page, with the ids a sender can look up.
      const malformed = (results[family].docs as Arrived[]).filter((_, i) => results[family].verdicts[i] === 'invalidFork').map(d => d._id);
      warnArrivalsNotStored(where, spaceId, family, 'REFUSED as malformed fork row(s) — the id does not derive from the subject, the seq and the body '
        + '(or the row is its own fork, or an edge changed whether it is one); they are not offered again', malformed);
      if (malformed.length > 0) syncInvalidForksTotal.inc({ family }, malformed.length);
    }
    // A link whose id does not derive from its endpoints (Q-222) is refused by the planner and named here, once per family and page, because this
    // is the side that knows why. Derived over every family: only links can answer it today, and a family that learns to is named without an edit.
    for (const { payloadKey: key } of REPLICATED_FAMILIES) {
      const underived = (results[key].docs as Array<Arrived | undefined>).filter((_, i) => results[key].verdicts[i] === 'underivedId').map(d => d!._id);
      warnArrivalsNotStored(where, spaceId, key, 'REFUSED — the id does not derive from the link\'s endpoints, so it is a second name for a relationship; '
        + 'the sender will not be asked for it again', underived);
      if (underived.length > 0) syncArrivalsSetAsideTotal.inc({ family: key, verdict: 'underivedId' }, underived.length);
    }
    // A file row that differs at the seq this instance holds and loses the tie (Q-426) is kept as it stands and named here, once per page: it is not "already
    // current", and the peer converges on this copy by the same rule. Derived over every family, as the line above: only files can answer it today.
    for (const { payloadKey: key } of REPLICATED_FAMILIES) {
      const kept = (results[key].docs as Array<Arrived | undefined>).filter((_, i) => results[key].verdicts[i] === 'divergenceKept').map(d => d!._id);
      warnArrivalsNotStored(where, spaceId, key, 'KEPT as this instance holds them — the same version with other content, and this instance\'s copy is the one '
        + 'the tie rule names; the peer converges on it', kept);
      if (kept.length > 0) syncArrivalsSetAsideTotal.inc({ family: key, verdict: 'divergenceKept' }, kept.length);
    }
    // What landed is handed to the door's linkage check, which checks it once the door's transfer is whole — never
    // here, page by page, where a target later in the same transfer would be recorded missing (bundle-30 I8).
    for (const { key, doc } of landed) opts.linkage.add(key, doc);
    // The schema versions the landed records are stamped with (Q-738): noted as owed in memory, with the deliverer. Nothing is read or fetched here; the
    // member's turn asks for the ones no snapshot holds. Never a restore: this accept is the doors' (push and pull).
    noteOwedSchemaSnapshots(spaceId, landed.map(l => l.doc), deliveredBy);
    log.debug(`${peerText(where)}: page accepted for space '${peerText(spaceId)}': ${peerList(REPLICATED_FAMILIES.map(({ payloadKey: k }) =>
      `${k} ${summary(results[k].verdicts)}`), '; ')}`);
    return results;
  }));
}

/** What the plan is told of the forks that stand here: nothing for a family that has none, and for chrono also what they say where the page can pass their limit (Q-631). */
async function forkContextOf(
  spaceId: string, kind: PlannedFamily, docs: readonly Arrived[], stored: ReadonlyMap<string, StoredCopy>, hashOf: BodyHashes,
): Promise<Pick<ArrivalPlanInput, 'forkParent' | 'siblings' | 'existingForks' | 'places' | 'heldParents'>> {
  if (!isForkingFamily(kind)) return {};
  const context = await readForkContext(spaceId, kind, docs, stored, hashOf);
  if (kind !== 'chrono' || context.siblings === undefined) return context;
  return { ...context, places: await placesByContent(spaceId, docs, context.siblings) };
}

/** Store one family's documents through the arrival writer, with the family's own record type (`null`: links). */
async function writePage(spaceId: string, key: PayloadKey, docs: readonly Arrived[], opts: { from: string; deliveredBy: string | undefined; deferEnqueue?: boolean; deliveredByOf?: ReadonlyMap<string, string> }): Promise<ArrivalOutcome> {
  const { collection } = familyOf(key);
  return await writeArrivals(spaceId, collection, RECORD_TYPE_OF[collection], docs, opts);
}

/**
 * Plan again the records of a family that forks whose write found a same-seq copy with other content stored meanwhile (`Q-232`): against what
 * is stored NOW they are equal-seq divergences, so they fork within the caps as any other — or are refused at the cap.
 * Anything else the second plan says (the stored copy moved on) leaves them `skipped`. Returns the forks to write.
 */
async function forkDiverged(
  spaceId: string, key: PayloadKey, diverged: ReadonlyArray<{ index: number; doc: Arrived }>, res: AcceptedFamily,
  { door, deliveredBy }: { door: ArrivalDoor; deliveredBy: string | undefined },
): Promise<{
  forks: Array<{ key: PayloadKey; index: number; doc: Arrived }>;
  swaps: Array<{ key: PayloadKey; index: number; doc: Arrived; stored: Readonly<Record<string, unknown>>; loserForkId: string | undefined }>;
  fileSwaps: FileSwap[];
}> {
  const docs = diverged.map(d => d.doc);
  const kind = familyOf(key).collection as PlannedFamily;
  const stored = await readPushStored(spaceId, kind, docs);
  const hashOf = bodyHashesOf(kind);
  // No tombstones: the first plan already found none governing these documents.
  const again = planArrivals(docs, { kind, door, stored, deliveredBy, tombstones: new Map(), hashOf, ...await forkContextOf(spaceId, kind, docs, stored, hashOf) });
  again.verdicts.forEach((v, k) => {
    // A file's divergence (Q-426) is decided by the same tie: the row it displaces is swapped (below) or stands.
    if (v !== 'forked' && v !== 'forkRefused' && v !== 'divergenceKept' && !(v === 'converged' && again.fileSwaps.some(s => s.index === k))) return;
    res.verdicts[diverged[k]!.index] = v;
    res.forkIds[diverged[k]!.index] = again.forkIds[k];
  });
  return {
    fileSwaps: again.fileSwaps.map(s => ({ index: diverged[s.index]!.index, doc: s.doc, stored: s.stored })),
    forks: again.forks.map(f => ({ key, index: diverged[f.index]!.index, doc: f.doc })),
    // The copy that wins the tie against what is stored NOW swaps in, under the same rule as the first plan (Q-324), written after its fork like any swap.
    swaps: again.swaps.map(s => ({ key, index: diverged[s.index]!.index, doc: s.doc, stored: s.stored, loserForkId: s.loserForkId })),
  };
}

/**
 * Write the parent swaps of a page (Q-324): each arriving copy that won the tie replaces the stored copy it was planned against, at the SAME seq, under
 * `equalSeqSwapGuard`. Called once every loser fork is stored, so a swap that cannot be made leaves both texts stored.
 *
 * A swap that lands is a landing like any arrival (its own position, its embed queued, its references checked). One the guard refused because a newer
 * copy is stored is `skipped` (the stored copy moved on). One the store refused for the record's own reasons — a unique index another record holds, or a
 * body that changed at the same seq since it was read — keeps the outcome a divergence had before the tie: the arriving copy is returned as a fork
 * row under the id ITS body derives, for the caller to write, so no text is lost; it is not planned again, so a swap never retries itself.
 */
async function landSwaps(
  spaceId: string, swaps: ReadonlyArray<{ key: PayloadKey; index: number; doc: Arrived; stored: Readonly<Record<string, unknown>> }>,
  results: Record<PayloadKey, AcceptedFamily>, landed: Array<{ key: PayloadKey; index: number; doc: Arrived }>,
  record: (key: PayloadKey, entries: ReadonlyArray<{ index: number; doc: Arrived }>, watch: ArrivalWatch | null) => void,
  watches: ReadonlyMap<PayloadKey, ArrivalWatch | null>, { peer, deliveredBy }: { peer: string; deliveredBy: string | undefined },
): Promise<Array<{ key: PayloadKey; index: number; doc: Arrived }>> {
  const arrivingForks: Array<{ key: PayloadKey; index: number; doc: Arrived }> = [];
  for (const { payloadKey: key, collection } of REPLICATED_FAMILIES) {
    const mine = swaps.filter(s => s.key === key);
    if (mine.length === 0) continue;
    const guards = new Map(mine.map(s => [s.doc._id, equalSeqSwapGuard(collection, s.doc._id, s.doc.seq, s.stored)]));
    const { collection: coll } = familyOf(key);
    const out = await writeArrivals(spaceId, coll, RECORD_TYPE_OF[coll], mine.map(s => s.doc), { from: peer, deliveredBy, swapGuards: guards });
    const done = new Set([...out.inserted, ...out.updated]);
    const kept = new Set([...out.newerLocal, ...out.derived, ...out.undecided, ...out.tombstoned]);
    const split = new Set([...out.diverged, ...out.duplicates]);
    const refused = new Map(out.refused.map(r => [r._id, r.reason]));
    const here: Array<{ key: PayloadKey; index: number; doc: Arrived }> = [];
    for (const s of mine) {
      const id = s.doc._id;
      const res = results[key];
      if (done.has(id)) { here.push({ key, index: s.index, doc: s.doc }); continue; }
      res.forkIds[s.index] = undefined;
      if (refused.has(id)) { res.verdicts[s.index] = 'rejected'; res.reasons[s.index] = refused.get(id); continue; }
      if (split.has(id)) {
        const forkId = forkIdFor(id, s.doc.seq, authoredContentHash(collection, s.doc).text);
        arrivingForks.push({ key, index: s.index, doc: rekeyedRow(s.doc, { _id: forkId, forkOf: id, forkAt: s.doc.seq }) as unknown as Arrived });
        res.verdicts[s.index] = 'forked'; res.forkIds[s.index] = forkId;
        continue;
      }
      if (kept.has(id)) res.verdicts[s.index] = 'skipped';
    }
    landed.push(...here);
    record(key, here, watches.get(key) ?? null);
  }
  return arrivingForks;
}

/** A file row that won an equal-seq tie, as the door holds it: `index` is the page's own, `stored` the row it displaces (kept as a conflict). */
interface FileSwap { index: number; doc: Arrived; stored: Readonly<Record<string, unknown>> }

/**
 * Write the file rows that WON an equal-seq tie (Q-426): first the metadata each displaces, kept as a conflict of this instance's own, then the row itself, at the
 * SAME seq, under `equalSeqSwapGuard` naming the stored row the verdict rested on. The order is the one the forking families keep (`landSwaps`): a state in
 * which the displaced metadata is stored nowhere never exists.
 *
 * A swap that lands is a landing like any arrival (its own position, its embed queued when this instance holds the bytes). One the guard refused, because the
 * stored row moved on in the gap, leaves the stored row standing and is `divergenceKept`: the conflicts THIS call wrote for it are taken back, because nothing was
 * displaced, and a conflict that was already there is never touched. A file tombstone held for the path covers it (`tombstoned`). A write that THROWS keeps its
 * conflicts: it may have landed, and one conflict too many is a decision for the user while one too few is a description lost.
 */
async function landFileSwaps(
  spaceId: string, key: PayloadKey, swaps: readonly FileSwap[], results: Record<PayloadKey, AcceptedFamily>,
  landed: Array<{ key: PayloadKey; index: number; doc: Arrived }>,
  { peer, deliveredBy, networkId }: { peer: string; deliveredBy: string | undefined; networkId: string | undefined },
): Promise<void> {
  if (swaps.length === 0) return;
  const { collection } = familyOf(key);
  const idOf = (s: FileSwap): string => metadataConflictIdFor(spaceId, s.doc._id, s.doc.seq, s.stored);
  const written = new Set(await recordMetadataConflicts(spaceId,
    swaps.map(s => ({ fileId: s.doc._id, seq: s.doc.seq, row: s.stored, by: s.doc as unknown as Record<string, unknown> })), { instanceId: deliveredBy ?? '', label: peerLabelFor(deliveredBy, peer) }, networkId));
  const guards = new Map(swaps.map(s => [s.doc._id, equalSeqSwapGuard(collection, s.doc._id, s.doc.seq, s.stored)]));
  const out = await writeArrivals(spaceId, collection, RECORD_TYPE_OF[collection], swaps.map(s => s.doc), { from: peer, deliveredBy, swapGuards: guards });
  const done = new Set([...out.inserted, ...out.updated]);
  const covered = new Set(out.tombstoned);
  const refused = new Map(out.refused.map(r => [r._id, r.reason]));
  const notMade: string[] = [];
  for (const s of swaps) {
    const id = s.doc._id;
    if (done.has(id)) { landed.push({ key, index: s.index, doc: s.doc }); continue; }
    results[key].forkIds[s.index] = undefined;
    if (covered.has(id)) results[key].verdicts[s.index] = 'tombstoned';
    else if (refused.has(id)) { results[key].verdicts[s.index] = 'rejected'; results[key].reasons[s.index] = refused.get(id); }
    else results[key].verdicts[s.index] = 'divergenceKept';
    if (written.has(idOf(s))) notMade.push(idOf(s));
  }
  await dropMetadataConflicts(spaceId, notMade);
}

/** `verdict:count` pairs, for the debug line. */
function summary(verdicts: readonly ArrivalVerdict[]): string {
  const n = new Map<string, number>();
  for (const v of verdicts) n.set(v, (n.get(v) ?? 0) + 1);
  return n.size === 0 ? '-' : [...n].map(([v, c]) => `${v}:${c}`).join(',');
}
