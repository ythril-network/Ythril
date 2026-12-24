/**
 * The ONE place a create/converge write reaches a record collection (`Q-99` part 3).
 *
 * A planner (`plan-*.ts`) has decided everything; this writes what was decided. One plan for a single-record
 * door, hundreds for a batch — the same code, so the two doors cannot mean different things. Per kind, in the
 * order `PLAN_KINDS` states, a stage is:
 *
 *  1. **one seq block and one `bulkWrite`** — the block is allocated immediately before the write that carries
 *     it (`withLandingStamp`), so the position-paged readers are held below the block for one round trip, not for a batch;
 *  2. **what landed**, read back when the write could not say: a per-operation failure maps to its item, an
 *     ambiguous one (a dropped connection) is settled by reading the minted ids, and a converge whose record moved
 *     since it was planned is reported STALE rather than overwritten (`expectSeq` is in the update's filter);
 *  3. **the landed items' link rows and embed jobs**, straight after their stage — never for an item whose own
 *     record did not land, and never left to the end where a later stage's failure would lose them.
 *
 * ## It does not throw once anything has landed
 *
 * A record that is stored and reported as failed is invited to be resent, and a resend without an id
 * duplicates it. So a failure past the first write becomes an item outcome or a warning, and the caller is told
 * what actually happened. A failure BEFORE anything landed (the seq block itself, or a stage's write that the
 * write bound ended) still throws: nothing is known written and there is nothing to report but the error — for a
 * timeout, the store-timeout every door answers 503 for.
 *
 * ## What it is not
 *
 * Not the update or delete paths, not merge, re-key, redaction, sync ingest or file metadata — those keep their
 * own writes (`a-create-converge-write-lives-in-the-commit.test.js` names each). The link-row reconcile below is
 * the exception that proves the rule: the update paths call it too (`reconcileLinks`), so there is one writer of
 * link rows rather than two.
 */
import { col, asFilter, asBulk, asUpdate } from '../../db/mongo.js';
import { spaceCollection } from '../../db/space-collection.js';
import { versionsFor, versionsForRows, type VersionAllocation } from '../../util/version-stamp.js';
import { withLandingStamp, localRow, type LocalLanding } from '../../sync/record-position-stream.js';
import { inChunks } from '../../util/chunks.js';
import { readStoredById, READ_CHUNK } from '../../db/read-by-id.js';
import { mapLimit } from '../../util/map-limit.js';
import { log, peerText } from '../../util/log.js';
import { bulkWriteFailures, phraseWriteFailure, onlyDuplicateKeys, DUPLICATE_KEY } from '../../db/write-errors.js';
import { FUNCTIONAL_GUARD, UNSET_GUARD } from '../../sync/local-only-fields.js';
import { isWriteTimeout } from '../../db/write-timeout.js';
import { writeFilterFor, RecordVersionAtCeiling, RECORD_VERSION_AT_CEILING } from '../write-precondition.js';
import { enqueueWriteEmbedJobs, EMBED_PRIORITY } from '../embed-queue.js';
import { linkIdFor } from '../link-id.js';
import { removeWithTombstones } from '../tombstones.js';
import { takeBackEdgesToGoneEntities, takeBackLinksToGoneEntities } from '../gone-entity-references.js';
import { atReadSeq } from '../../db/at-read-seq.js';
import { withinWriteBound } from '../../db/write-bound.js';
import { VERSION_FLOOR_CAP } from '../../util/seq.js';
import { MAX_ATTEMPTS } from '../write-at-read-version.js';
import { EndpointRemoved, ENDPOINT_REMOVED, RecordWriteRaceLost } from '../../util/errors.js';
import type { AuthorRef, EdgeDoc, LinkDoc, TombstoneDoc } from '../../config/types.js';
import type { RefKind } from '../../config/types-knowledge.js';
import type { DesiredLinks } from '../links.js';
import { COMMIT_ORDER, PLAN_KINDS, dependencyFailed, type CommitOutcome, type PlanKind, type WritePlan } from './types.js';
import { admitSpaceWrite, admitSpaceWriteUnit, assertSpaceTakesWrites, isSpaceNotWritable } from '../../spaces/space-write-gate.js';

/** Insert-time duplicate rules run at most this many at once — each is a vector search. */
const DUPE_RULE_CONCURRENCY = 4;

/**
 * Write `plans` (all for `spaceId`) and say what happened to each, in the order given.
 *
 * `somethingLanded`: an EARLIER commit of the same request already stored something (a batch writing the edges that waited on a
 * re-planned record), so this commit is held to the promise above from its first stage: a failure is an outcome, never a throw.
 */
export async function commitPlans(
  spaceId: string, plans: readonly WritePlan[], opts: { somethingLanded?: boolean } = {},
): Promise<CommitOutcome[]> {
  for (const p of plans) {
    if (p.spaceId !== spaceId) {
      throw new Error(`commitPlans: a plan decided for space '${p.spaceId}' was handed to a commit for '${spaceId}'`);
    }
  }
  const outcomes = new Array<CommitOutcome | undefined>(plans.length);
  const landed: number[] = [];
  const landedBefore = opts.somethingLanded === true;

  for (const kind of COMMIT_ORDER) {
    const ready: number[] = [];
    for (let i = 0; i < plans.length; i++) {
      if (plans[i]!.kind !== kind) continue;
      const failedDep = (plans[i]!.dependsOn ?? []).map(d => outcomes[d]).find(o => o !== undefined && !o.ok);
      if (failedDep && !failedDep.ok) {
        outcomes[i] = { ok: false, reason: dependencyFailed(failedDep.reason) };
      } else {
        ready.push(i);
      }
    }
    if (ready.length === 0) continue;
    // Asked per STAGE: a long write admitted before a deletion or wipe registered stops at its next stage. Before anything
    // landed the refusal is the request's answer (409); after, it is this stage's items' outcome, and the caller is told what
    // landed — a stored record reported failed would invite a duplicating resend.
    let leaveWriteUnit: () => void;
    try {
      leaveWriteUnit = admitSpaceWriteUnit(spaceId, PLAN_KINDS[kind].collection);
    } catch (err) {
      if ((landed.length === 0 && !landedBefore) || !isSpaceNotWritable(err)) throw err;
      for (const i of ready) outcomes[i] = { ok: false, reason: err.message };
      continue;
    }
    let stageLanded: number[];
    try {
      stageLanded = await writeStage(spaceId, kind, plans, ready, outcomes, landed.length > 0 || landedBefore);
    } finally {
      leaveWriteUnit();
    }
    landed.push(...await afterStage(spaceId, plans, stageLanded, outcomes));
  }

  runDupeRules(spaceId, landed.map(i => plans[i]!).filter(p => p.dupeRules));
  return outcomes.map(o => o ?? { ok: false, reason: 'not written' });
}

/** One kind's block write. Returns the indexes whose record landed; sets every index's outcome. */
async function writeStage(
  spaceId: string, kind: PlanKind, plans: readonly WritePlan[], candidates: readonly number[],
  outcomes: Array<CommitOutcome | undefined>, somethingLanded: boolean,
): Promise<number[]> {
  const coll = col<{ _id: string; seq?: number }>(spaceCollection(spaceId, PLAN_KINDS[kind].collection));
  // The rows that take a version: every candidate but a record whose own version is at the ceiling (refused alone, below).
  let ready: readonly number[] = candidates;
  let stamps: readonly VersionAllocation[] = [];
  let failures: ReturnType<typeof bulkWriteFailures> = null;
  let ambiguous = false;
  let matched = 0;
  try {
    // Versions first, then the position block and the write under its hold (`withLandingStamp`): a version needs no hold, a position does.
    const rows = await versionsForRows(spaceId, candidates.map(i => plans[i]!.id), { parts: [PLAN_KINDS[kind].collection] });
    const live: number[] = [];
    const liveStamps: VersionAllocation[] = [];
    candidates.forEach((i, k) => {
      const row = rows[k]!;
      if ('refused' in row) {
        // The record's version is at the highest number sync accepts: this item is refused with its code, the other rows land.
        outcomes[i] = { ok: false, reason: new RecordVersionAtCeiling(row.id).message, code: RECORD_VERSION_AT_CEILING };
      } else { live.push(i); liveStamps.push(row); }
    });
    ready = live;
    stamps = liveStamps;
    if (live.length === 0) return [];
    await withLandingStamp(spaceId, stamps.map(s => localRow(s.version)), async (patches) => {
      try {
        const res = await coll.bulkWrite(asBulk(ready.map((i, k) => opFor(plans[i]!, stamps[k]!, patches[k]!))), { ordered: false });
        matched = res.matchedCount;
      } catch (err) {
        /*
         * A write the bound ENDED is the store's failure, not an item's: rethrown, so the door answers the
         * store-timeout 503 every door answers (`brain/store-failure.ts`) rather than "did not complete" per item.
         * Only while nothing of this request has landed — after that the module's promise below wins (a stored
         * record reported failed invites a duplicating resend), so the stage is read back as any ambiguous one.
         */
        if (isWriteTimeout(err) && !somethingLanded) throw err;
        failures = bulkWriteFailures(err);
        if (!failures) ambiguous = true;
        /*
         * A duplicate key on an item is a LOST RACE, not a fault: the item is reported stale and re-planned against the
         * winner, so a busy functional subject would otherwise fill the log with a warning per loser. It is said at debug,
         * with the code, so that the one place a reader looks for why an item went stale still names it (`Q-439`).
         */
        const lostRace = failures !== null && onlyDuplicateKeys(failures);
        const detail = failures
          ? `${failures.length} item(s), code ${[...new Set(failures.map(f => f.code ?? 'none'))].join('/')}`
          : 'no per-item detail';
        (lostRace ? log.debug : log.warn)(`write commit: the ${kind} write to '${peerText(spaceId)}' reported a failure: ${detail}`);
      }
    }, `write.${kind}`);
  } catch (err) {
    // The versions or the position block failed, or the write timed out: nothing of this stage is known to be written.
    if (!somethingLanded) throw err;
    for (const i of ready) outcomes[i] = { ok: false, reason: phraseWriteFailure(undefined) };
    log.warn(`write commit: the ${kind} stage for '${peerText(spaceId)}' could not start after earlier stages landed: ${peerText(String(err))}`);
    return [];
  }

  const seqOf = (k: number) => stamps[k]!.version;
  const failedAt = new Map<number, number | undefined>();
  for (const f of (failures ?? []) as Array<{ index: number; code: number | undefined }>) failedAt.set(f.index, f.code);

  const converges = ready.map((i, k) => ({ i, k })).filter(({ i }) => plans[i]!.op === 'converge');
  // Read back what a write could not vouch for: everything after an ambiguous failure, and a converge that may
  // have matched nothing because its record moved since it was planned.
  const mustRead = ambiguous ? ready.map((i, k) => ({ i, k }))
    : converges.filter(({ k }) => !failedAt.has(k)).length > matched ? converges.filter(({ k }) => !failedAt.has(k)) : [];
  const storedSeq = await readSeqs(spaceCollection(spaceId, PLAN_KINDS[kind].collection), mustRead.map(({ i }) => plans[i]!.id));

  const landed: number[] = [];
  ready.forEach((i, k) => {
    const plan = plans[i]!;
    if (failedAt.has(k)) {
      const code = failedAt.get(k);
      outcomes[i] = { ok: false, reason: phraseWriteFailure(code), ...(code === DUPLICATE_KEY ? { stale: true } : {}) };
      return;
    }
    if (mustRead.some(m => m.k === k)) {
      if (storedSeq.get(plan.id) !== seqOf(k)) {
        outcomes[i] = plan.op === 'converge' && !ambiguous
          ? { ok: false, reason: 'the record was changed by another write while this one was being applied; nothing was written for this item — retry it', stale: true }
          : { ok: false, reason: phraseWriteFailure(undefined) };
        return;
      }
    }
    outcomes[i] = { ok: true, seq: seqOf(k) };
    landed.push(i);
  });
  return landed;
}

/**
 * Take a PHANTOM write guard off the edge holding it (`Q-439`): a marker that no longer names the `(from, label)` of the edge
 * it sits on, and so holds a subject's unique slot for an edge that is not there. The commit is the one writer of the guard —
 * it stores the marker the planner stamped — so the one clear lives beside it, and `heal-stale-marker.ts` decides WHEN.
 *
 * A compare-and-swap on `{ _id, guard, from, label }`, never a blind `$unset`: if the holder was relabelled, deleted or
 * healed since it was read, nothing matches and nothing is written. No seq: the guard is local to this instance, hashed and
 * replicated nowhere, so clearing it changes nothing a peer or a seq-paged reader could see.
 *
 * @returns whether THIS call cleared it.
 */
export async function clearStaleWriteGuard(
  spaceId: string, holder: { _id: string; from: string; label: string }, guard: string,
): Promise<boolean> {
  // A space whose edges an act is removing has no stale marker worth clearing: not cleared, never a failure of the caller's
  // own work (an index build at boot meets one too).
  try {
    return await admitSpaceWrite(spaceId, 'edges', async () => {
      const res = await col<EdgeDoc>(spaceCollection(spaceId, 'edges')).updateOne(
        asFilter<EdgeDoc>({ _id: holder._id, [FUNCTIONAL_GUARD]: guard, from: holder.from, label: holder.label }),
        asUpdate<EdgeDoc>({ $unset: UNSET_GUARD }),
      );
      return res.modifiedCount === 1;
    });
  } catch (err) { if (isSpaceNotWritable(err)) return false; throw err; }
}

/** The driver operation for one plan, stamped with its landing (`seq`, `pos`, `posAtSeq`, `writtenHere`). */
function opFor(plan: WritePlan, stamp: VersionAllocation, landing: LocalLanding): object {
  if (plan.op === 'insert') return { insertOne: { document: { ...plan.doc, ...landing } } };
  // A converge lands only on the version it planned against AND the version its stamp read (`writeFilterFor`, over `atReadSeq`: a record
  // that moved between the plan and the stamp is stale, and so is one that moved between the stamp and the write).
  const filter = writeFilterFor(plan.id, { readSeq: stamp.readSeq, ifMatchSeq: plan.expectSeq });
  const update: Record<string, unknown> = { $set: { ...plan.set, ...landing } };
  if (plan.unset && Object.keys(plan.unset).length > 0) update['$unset'] = plan.unset;
  return { updateOne: { filter, update } };
}

async function readSeqs(collName: string, ids: readonly string[]): Promise<Map<string, number | undefined>> {
  const stored = await readStoredById<{ seq?: number }>(collName, ids, { seq: 1 });
  return new Map([...stored].map(([id, d]) => [id, d.seq]));
}

/**
 * The writer's half of the two-sided check (`brain/gone-entity-references.ts`, Q-305): an edge that landed against an entity deleted or merged away
 * since it was planned is taken back and its outcome says so. Returns the indexes of the edges taken back. Never throws: a failure to take one back is said,
 * and the edge keeps the outcome it had (a stored edge reported failed would invite a resend), so what is owed is in the log.
 */
async function refuseEdgesToGoneEntities(
  spaceId: string, plans: readonly WritePlan[], landed: readonly number[], outcomes: Array<CommitOutcome | undefined>,
): Promise<Set<number>> {
  const taken = new Set<number>();
  try {
    const refused = await takeBackEdgesToGoneEntities(spaceId, landed.map(i => {
      const r = plans[i]!.result as { from: string; to: string; fromKind?: RefKind; toKind?: RefKind };
      return { _id: plans[i]!.id, from: r.from, to: r.to, fromKind: r.fromKind, toKind: r.toKind };
    }));
    for (const i of landed) {
      const end = refused.get(plans[i]!.id);
      if (!end) continue;
      taken.add(i);
      outcomes[i] = { ok: false, reason: new EndpointRemoved(end.id, end.side).message, code: ENDPOINT_REMOVED, removedEnd: end };
    }
  } catch (err) {
    log.warn(`write commit: ${landed.length} edge(s) written to '${peerText(spaceId)}' could not be checked against entities removed meanwhile: ${peerText(err)}`);
  }
  return taken;
}

/** A landed stage's link rows and embed jobs. Returns the indexes that still stand. Never throws: the records are stored, and saying otherwise lies. */
async function afterStage(
  spaceId: string, plans: readonly WritePlan[], stageLanded: readonly number[], outcomes: Array<CommitOutcome | undefined>,
): Promise<number[]> {
  if (stageLanded.length === 0) return [];
  // Before the links and embed jobs: an edge taken back has nothing to link or embed.
  const takenBack = plans[stageLanded[0]!]!.kind === 'edge' ? await refuseEdgesToGoneEntities(spaceId, plans, stageLanded, outcomes) : new Set<number>();
  const landed = stageLanded.filter(i => !takenBack.has(i));
  if (landed.length === 0) return [];
  const withLinks = landed.filter(i => plans[i]!.links);
  if (withLinks.length > 0) {
    try {
      const counts = await reconcileLinkRows(spaceId, withLinks.map(i => ({
        from: plans[i]!.id, minted: plans[i]!.minted, ...plans[i]!.links!,
      })));
      withLinks.forEach((i, k) => {
        const o = outcomes[i];
        if (o?.ok) outcomes[i] = { ...o, linksAdded: counts[k]!.added, ...(counts[k]!.takenBack.length > 0 ? { linksTakenBack: counts[k]!.takenBack } : {}) };
      });
    } catch (err) {
      // The records are stored, so their outcomes stay `ok`: reporting them failed would invite a resend that
      // duplicates. What did not land is the links, and this is what says so.
      log.warn(`write commit: ${withLinks.length} record(s) in '${peerText(spaceId)}' were written but their link rows were not: `
        + `${peerText(err)}. Re-sending the same write (with its id) repairs them.`);
    }
  }
  const toQueue = landed.filter(i => plans[i]!.enqueue).map(i => ({ recordType: plans[i]!.kind, recordId: plans[i]!.id }));
  // The write lane never throws by contract; this holds the commit to its own promise whatever the lane does.
  if (toQueue.length > 0) {
    await enqueueWriteEmbedJobs(spaceId, toQueue, { priority: EMBED_PRIORITY.write }).catch((err: unknown) => {
      log.warn(`write commit: ${toQueue.length} record(s) in '${peerText(spaceId)}' were written but not queued for embedding: ${peerText(String(err))}`);
    });
  }
  return landed;
}

/** Insert-time duplicate rules for the landed records that asked for them — bounded, and never awaited by the write. */
function runDupeRules(spaceId: string, plans: readonly WritePlan[]): void {
  if (plans.length === 0) return;
  // The dynamic import avoids a static cycle with dupe-scanner.js.
  void import('../dupe-scanner.js').then(m => mapLimit(plans, DUPE_RULE_CONCURRENCY, async (p) => {
    try { await m.evaluateRecordForDuplicates(spaceId, p.kind as Parameters<typeof m.evaluateRecordForDuplicates>[1], p.id); }
    catch { /* best-effort: a duplicate rule never fails the write it follows */ }
  })).catch(() => { /* best-effort */ });
}

/** One record's link reconcile: what it should link to, and whether it was minted this instant. */
export interface LinkReconcile {
  from: string;
  fromKind: RefKind;
  desired: DesiredLinks;
  author: AuthorRef;
  /** Minted by the write that is reconciling it: it can have no link rows yet, so none are read. */
  minted: boolean;
}

/**
 * After link rows were written: no stored one of them keeps a deletion mark of its id, and none stands at or below one. Answers the rows that got a
 * new version for that, by id.
 *
 * A row's version is above every mark that was held when it was given. A mark can still land between that and the write: a peer's, or that of another
 * call that added and removed the same link. The link stood below it then, and every peer that holds the mark refuses the link. So a row that still
 * stands gets a version above the mark. A row that is gone was removed by whoever left the mark, and both are left alone.
 *
 * One look after the write covers every removal that is made here: a later one finds the row, and removes it with its mark. Two cases stay open. A peer's
 * deletion that was judged before the row was there and is stored after this look removes nothing, and its mark stays above the row. And a mark above
 * {@link VERSION_FLOOR_CAP} that names this row, or a later one, as what it deleted stays where it is.
 */
async function clearMarksOf(spaceId: string, rows: readonly LinkDoc[]): Promise<Map<string, LinkDoc>> {
  const lifted = new Map<string, LinkDoc>();
  const tombstones = col<TombstoneDoc>(spaceCollection(spaceId, 'tombstones'));
  for (const chunk of inChunks([...rows], READ_CHUNK)) {
    let left: LinkDoc[] = chunk;
    for (let tries = 1; left.length > 0; tries++) {
      await tombstones.deleteMany(asFilter<TombstoneDoc>({ $or: left.map(row => ({ _id: row._id, seq: { $not: { $gte: row.seq } } })) }));
      const marks = await readStoredById<Pick<TombstoneDoc, 'seq'>>(spaceCollection(spaceId, 'tombstones'), left.map(row => row._id), { seq: 1 });
      const again: LinkDoc[] = [];
      for (const row of left) {
        const mark = marks.get(row._id);
        if (mark === undefined) continue;
        if (mark.seq > VERSION_FLOOR_CAP) {
          // No version is given above the cap, so nothing can stand over this mark. It goes, unless it names this row, or a later one, as what it deleted.
          await tombstones.deleteOne(asFilter<TombstoneDoc>({ _id: row._id, seq: mark.seq, originalSeq: { $not: { $gte: row.seq } } }));
          continue;
        }
        if (tries >= MAX_ATTEMPTS) throw new RecordWriteRaceLost(row._id, tries, 'the link stands below a deletion of it, which other instances follow. Remove it and add it again');
        const next = await liftLinkRow(spaceId, row);
        if (next === null) continue;
        lifted.set(row._id, next);
        again.push(next);
      }
      left = again;
    }
  }
  return lifted;
}

/** Give a link row a new version, above the deletion mark held for its id, only while it is the row that was written. `null` when it is not any more. */
async function liftLinkRow(spaceId: string, row: LinkDoc): Promise<LinkDoc | null> {
  const [stamp] = await versionsFor(spaceId, [row._id], { parts: ['links'] });
  return withLandingStamp(spaceId, [localRow(stamp!.version)], async ([patch]) => {
    const next: LinkDoc = { ...row, ...patch! };
    const done = await col<LinkDoc>(spaceCollection(spaceId, 'links')).replaceOne(asFilter<LinkDoc>({ ...atReadSeq(row._id, row.seq), spaceId }), next);
    return done.matchedCount === 1 ? next : null;
  }, 'link.reconcile.lift');
}

/**
 * Make each record's link rows equal what its write says — the one writer of link rows.
 *
 * `desired` names only the classes the caller wrote; a class it omits is left alone, an empty array removes.
 * Existing rows are read in one query for every record that was not minted this instant, and the removals and
 * the additions are each one seq block: a seq PER ROW, because `pageBySeq` continues from the last item's seq
 * with `seq > since`, so two rows sharing one at a page boundary would leave the rest unreachable.
 *
 * A removal writes its TOMBSTONE — a link deleted without one comes back on the next pull from any peer that
 * still holds it — and a re-created link clears the tombstone that retired it, or the next pull would delete it
 * again on the strength of a deletion the caller has since reversed. A mark of a deletion that came AFTER the row stays ({@link clearMarksOf}, Q-1208).
 *
 * `written` holds the rows this call stored, the ones taken back since included; a row another call stored first is not among them.
 *
 * @param opts.additive create and never delete — the link conversion's question, see `reconcileLinks`.
 */
export async function reconcileLinkRows(
  spaceId: string, records: readonly LinkReconcile[], opts: { additive?: boolean } = {},
): Promise<Array<{ added: number; removed: number; takenBack: string[]; written: LinkDoc[] }>> {
  // Refused before the rows are read; the removals and additions below are admitted and counted again, at the instant they are made.
  assertSpaceTakesWrites(spaceId, 'links');
  const wantedBy = records.map(r => {
    const wanted = new Map<string, { to: string; toKind: RefKind }>();
    for (const toKind of Object.keys(r.desired) as RefKind[]) {
      // A record naming the same id twice is one connection — the Map dedupes it by the derived id.
      for (const to of r.desired[toKind] ?? []) wanted.set(linkIdFor(r.from, r.fromKind, to, toKind), { to, toKind });
    }
    return wanted;
  });

  const linksColl = col<LinkDoc>(spaceCollection(spaceId, 'links'));
  const existingBy = records.map(() => [] as string[]);
  const seqOfExisting = new Map<string, number | undefined>();
  const toRead = records.map((r, i) => ({ r, i })).filter(({ r }) => !r.minted && Object.keys(r.desired).length > 0);
  for (const chunk of inChunks(toRead, READ_CHUNK)) {
    const rows = await linksColl.find(asFilter<LinkDoc>({
      spaceId,
      // Only the classes each write TOUCHED: a patch naming `linkEntities` alone must not disturb fact links.
      $or: chunk.map(({ r }) => ({ from: r.from, fromKind: r.fromKind, toKind: { $in: Object.keys(r.desired) } })),
    }), { projection: { _id: 1, from: 1, fromKind: 1, toKind: 1, seq: 1 } }).toArray() as Array<Pick<LinkDoc, '_id' | 'from' | 'fromKind' | 'toKind' | 'seq'>>;
    for (const { r, i } of chunk) {
      const classes = new Set(Object.keys(r.desired));
      const mine = rows.filter(row => row.from === r.from && row.fromKind === r.fromKind && classes.has(row.toKind));
      existingBy[i] = mine.map(row => row._id);
      // The seq each row has, so the tombstone of one this reconcile removes carries it (`writeTombstones`).
      for (const row of mine) seqOfExisting.set(row._id, row.seq);
    }
  }

  const removals: string[] = [];
  const additions: Array<{ _id: string; r: LinkReconcile; at: number; to: string; toKind: RefKind }> = [];
  const counts = records.map((r, i) => {
    const have = new Set(existingBy[i]);
    const removed = opts.additive ? [] : existingBy[i]!.filter(id => !wantedBy[i]!.has(id));
    const added = [...wantedBy[i]!].filter(([id]) => !have.has(id));
    removals.push(...removed);
    for (const [_id, { to, toKind }] of added) additions.push({ _id, r, at: i, to, toKind });
    return { added: added.length, removed: removed.length, takenBack: [] as string[], written: [] as LinkDoc[] };
  });

  const now = new Date().toISOString();
  // The removals and the additions are ONE admitted and counted unit (`admitSpaceWrite`): the additions CREATE link rows.
  await admitSpaceWrite(spaceId, 'links', async () => {
    if (removals.length > 0) {
      // The rows go, then their tombstones — stamped first (a link at the ceiling refuses the removal whole) and each carrying the row's seq.
      await removeWithTombstones(spaceId, 'links',
        removals.map(_id => ({ _id, type: 'link' as const, deletedAt: now, originalSeq: seqOfExisting.get(_id) })), { filter: { spaceId } });
    }
    if (additions.length > 0) {
      // Each row's version above any tombstone held for its id (a re-created link clears the one that retired it, below).
      const versions = await versionsFor(spaceId, additions.map(a => a._id), { parts: ['links'] });
      /** The additions, by index, whose row another call stored first. */
      const there = new Set<number>();
      const stored = await withLandingStamp(spaceId, versions.map(v => localRow(v.version)), async (patches) => {
        const rows = additions.map(({ _id, r, to, toKind }, i) => ({
          _id, spaceId, from: r.from, fromKind: r.fromKind, to, toKind, author: r.author,
          createdAt: now, updatedAt: now, ...patches[i]!,
        } satisfies LinkDoc));
        try {
          // Never over a row that another call wrote meanwhile at a later version: that one is the same link, and its version must not go back.
          await linksColl.bulkWrite(asBulk(rows.map(row => ({
            replaceOne: { filter: { _id: row._id, spaceId, seq: { $lt: row.seq } }, replacement: row, upsert: true },
          }))), { ordered: false });
        } catch (err) {
          // A duplicate key is that other call's row: the link is there. Anything else is a failure of the write.
          const failures = bulkWriteFailures(err);
          if (failures === null || !onlyDuplicateKeys(failures)) throw err;
          for (const f of failures) there.add(f.index);
        }
        return rows;
      }, 'link.reconcile.add');
      // In a bound of its own: the rows' hold is over, and a wipe or deletion of the space waits for this call (`admitSpaceWrite`).
      const lifted = await withinWriteBound(() => clearMarksOf(spaceId, stored.filter((_, i) => !there.has(i))));
      const rows = stored.map(row => lifted.get(row._id) ?? row);
      rows.forEach((row, i) => { const c = counts[additions[i]!.at]!; if (there.has(i)) c.added--; else c.written.push(row); });
      // The writer's half of the two-sided check (Q-305): a row that names an entity deleted meanwhile is taken back, and the record that carried it keeps its write.
      const taken = await takeBackLinksToGoneEntities(spaceId, additions.map((a, i) => ({ _id: a._id, to: a.to, toKind: a.toKind, seq: rows[i]!.seq })));
      for (const [i, a] of additions.entries()) {
        const entityId = taken.get(a._id);
        if (entityId === undefined) continue;
        if (!there.has(i)) counts[a.at]!.added--;
        counts[a.at]!.takenBack.push(entityId);
      }
    }
  });
  return counts;
}
