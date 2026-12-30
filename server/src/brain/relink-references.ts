/**
 * Pointing what references one record at another — the edges and the links of a record that is about to be deleted in favour of a
 * survivor (bundle-81 slice I4; extracted from `brain/merge.ts` at the second site, the fork resolve).
 *
 * ## The question it answers
 *
 * "Every edge and link that names `absorbed` names `survivor` instead, and none is left naming a record that is about to go." The
 * entity merge asks it (`executeMerge`: the absorbed entity's edges and the links that point at it), Review's fork resolve (`brain/forks.ts`: the fork's
 * edges and the links on either side of it, to the parent) and, for the edges alone, a file's move (`files/move-edges.ts`: from the old path to the
 * new one, a slice at a time). The first two differ in which links the record is on the end of — an entity is only ever a `to`
 * (`LinkClass`: nothing hangs off an entity), a fact is a `from` of entity links and a `to` of chrono and file links — and in nothing else, so the
 * kind is the one parameter ({@link RelinkKind}).
 *
 * ## What it prevents, and what is inside so no caller drops it
 *
 * - **The collision is decided by identity, not by id** ({@link storedEdgeIdentities}): an edge from before 3.6, or a peer's edge relinked in place, is
 *   stored under an id its identity does not derive, and looked up by id its collision is invisible. A relink whose identity the survivor already holds
 *   is a duplicate: deleted with its tombstone, never moved into the unique index.
 * - **An edge moves by re-key, and where the re-key declines (a peer authored it, or its new id is held by another relationship) it is written in place** — dropping that write would leave the edge
 *   pointing at the record this call's caller deletes. The write guard is dropped on the in-place write, never restamped.
 * - **A link is RE-KEYED**: its id derives from both ends. The old id gets a tombstone below the new row's version, and a row the survivor already
 *   holds is kept as it is, author included.
 * - **The embed queue is touched AFTER the commit** ({@link settleRekeyedEmbeds}); inside the transaction the worker would claim a job for an uncommitted
 *   edge, find nothing and delete the job. It is a function of this module so a caller cannot run the transaction and forget what follows it.
 *
 * Every function here runs inside the caller's transaction under the position floor (`inHeldTransaction`) and awaits nothing that is not the driver.
 */
import type { ClientSession } from 'mongodb';
import { col, asFilter, asBulk } from '../db/mongo.js';
import { andPredicates } from '../db/and-predicates.js';
import { versionsFor } from '../util/version-stamp.js';
import { withLandingStamp, localRow } from '../sync/record-position-stream.js';
import { writeInOneCommands } from '../db/one-command.js';
import { readStoredById } from '../db/read-by-id.js';
import { edgeIdFor } from './edge-id.js';
import { edgeEndpointKind } from './entity-refs.js';
import { edgeEndsAt, endIsRecord, endsOfRecord, relinkedEnds } from './edge-ends-of-record.js';
import { LANDING_ORDER } from './list-sort.js';
import { linkIdFor } from './links.js';
import { rekeyEdges, embedQueueWorkFor, type EdgeRekey } from './edge-rekey.js';
import { enqueueWriteEmbedJobs, retireEmbedJobs, EMBED_PRIORITY } from './embed-queue.js';
import { removeWithTombstones } from './tombstones.js';
import { spaceCollection } from '../db/space-collection.js';
import { CHOSEN_VERSION_ROWS } from './chosen-versions.js';
import { remintForks } from './forks.js';
import type { EdgeIdentityPatch } from './fork-keep.js';
import { settleRemintedForks, forkIdsOf, NO_FORK_IDS, type ForkIds } from './reminted-forks.js';
import { rekeyedRow, UNSET_GUARD } from '../sync/local-only-fields.js';
import { UNSTAMP, labelReadingsOfSpace } from '../spaces/schema-stamp.js';
import { spellingsOf } from './write-plan/edge-declared-form.js';
import { resolveEdgeEndsOfPage } from './write-plan/plan-edge.js';
import { getSpaceMeta, validateEdge } from '../spaces/schema-validation.js';
import { recordViewOf } from './record-view.js';
import { log, peerList, peerText, NAME_QUOTED } from '../util/log.js';
import type { LabelReadings } from '@ythril-network/schema/internal';
import type { RefKind } from '../config/types-knowledge.js';
import type { EdgeDoc, LinkDoc } from '../config/types.js';

/** What kind of record is absorbed: it decides which links are on the end of it. A file is absorbed by nothing; its edges follow its move (`files/move-edges.ts`). */
export type RelinkKind = Extract<RefKind, 'entity' | 'fact' | 'chrono'>;

/**
 * The edges of a record, either end, FORK ROWS INCLUDED. ONE definition for what a record's removal must deal with: the fork resolve, and the entity delete's
 * guard and cascade (a fork edge ending at the record is a reference to it). A reader that means "the relationships of this record" asks
 * {@link relationshipEdgesOfRecord} instead. An end is matched by id AND kind (`edge-ends-of-record.ts`): an edge of a fact that holds the record's id
 * is not an edge of the record (Q-321).
 */
export function edgesOfRecord(spaceId: string, id: string, kind: RefKind) {
  return asFilter<EdgeDoc>({ spaceId, ...edgeEndsAt(id, kind) });
}

/**
 * The relationships of a record, either end: {@link edgesOfRecord} without the unchosen versions (`CHOSEN_VERSION_ROWS`). What a merge's plan, its detection and its
 * relink read: a fork edge is not a second relationship of the record, so it is no duplicate, no endpoint-rule break and no contradiction of its subject (Q-624,
 * design rev 4 section 6). The clause is inside, so no detection can drop it.
 */
export function relationshipEdgesOfRecord(spaceId: string, id: string, kind: RefKind) {
  return asFilter<EdgeDoc>({ spaceId, ...edgeEndsAt(id, kind), ...CHOSEN_VERSION_ROWS });
}

/**
 * The links on the end of a record. An entity is only a `to`; a fact is the `from` of its entity links and the `to` of the chrono and file links that
 * name it. Never the links an entity or a fact HOLDS as array fields: those are the deprecated 4.x spellings, refused on write.
 */
export function linksOfRecord(spaceId: string, id: string, kind: RelinkKind) {
  // A chrono entry is the `from` of its links, as a fact is (Q-624: a chrono fork resolved moves its links to the parent). An entity is a `to`; a link
  // FROM one is written by no door, and is moved too when one arrived (a peer's link from a fork entity).
  return kind === 'entity'
    ? asFilter<LinkDoc>({ spaceId, $or: [{ to: id, toKind: 'entity' }, { from: id, fromKind: 'entity' }] })
    : asFilter<LinkDoc>({ spaceId, $or: [{ from: id, fromKind: kind }, { to: id, toKind: kind }] });
}

/**
 * The ids and versions of the links on the end of a record, optionally narrowed (`narrowedTo`, ANDed: the delete's settle asks only for the rows this instance wrote).
 * Read here, beside {@link linksOfRecord}, because this module is where the links collection is opened for "what names this record"; a caller that needs the rows to
 * remove them gets them from here rather than opening the collection with its own idea of a link row.
 */
export async function linkRowsOfRecord(
  spaceId: string, id: string, kind: RelinkKind, narrowedTo?: Record<string, unknown>,
): Promise<Array<Pick<LinkDoc, '_id' | 'seq'>>> {
  return await col<LinkDoc>(spaceCollection(spaceId, 'links'))
    .find(andPredicates(linksOfRecord(spaceId, id, kind), narrowedTo) as never, { projection: { _id: 1, seq: 1 } })
    .toArray() as Array<Pick<LinkDoc, '_id' | 'seq'>>;
}

/** How many links are on the end of a record, counted up to `limit` (a count past what a caller will act on need not be exact): {@link linkRowsOfRecord}'s count. */
export async function countLinkRowsOfRecord(spaceId: string, id: string, kind: RelinkKind, limit: number): Promise<number> {
  return await col<LinkDoc>(spaceCollection(spaceId, 'links')).countDocuments(linksOfRecord(spaceId, id, kind), { limit });
}

/** Which of the link rows `ids` are stored right now (by id, one read per chunk): what a writer's take-back asks before it removes and reports a row. */
export async function storedLinkRowIds(spaceId: string, ids: readonly string[]): Promise<Set<string>> {
  return new Set((await readStoredById<{ _id: string }>(spaceCollection(spaceId, 'links'), ids, { _id: 1 })).keys());
}

/** How many identities one collision read asks for: an `$or` of this many exact tuples. */
const IDENTITIES_PER_READ = 200;

/**
 * Which of the identities a relink would produce are already held by a stored edge, and by which, under the `edgeIdFor` key. The holder is answered
 * here with the identity and never looked up again: a second look-up asked by one spelling and without the period's start, so the unresolved versions of
 * a duplicate were left naming the edge that went, or were given to another period (Q-1141).
 *
 * Read by the five identity fields, never by `_id` (see the module docblock), and only for the tuples asked: the cost is the relink's, not the
 * survivor's degree. An absent kind is stored for an entity end, so an `entity` end matches both. A fork edge holding the tuple is not a holder: it would
 * mark its own subject a duplicate (Q-624), so the read carries `CHOSEN_VERSION_ROWS` itself.
 */
async function storedEdgeIdentities(
  edgeColl: ReturnType<typeof col<EdgeDoc>>, spaceId: string,
  relinked: ReadonlyArray<{ edge: EdgeDoc; from: string; to: string }>, session: ClientSession, readings: LabelReadings,
): Promise<Map<string, Holder>> {
  // The dedupe the collision rule rests on: one key per identity, however many stored edges hold it.
  const holders = new Map<string, Holder>();
  for (let i = 0; i < relinked.length; i += IDENTITIES_PER_READ) {
    // Every spelling of each relationship the relink produces (`spellingsOf`): the survivor may hold it as the symmetric reverse or under the
    // inverse name, and a duplicate kept beside it would be the relationship stored twice.
    const tuples = relinked.slice(i, i + IDENTITIES_PER_READ).flatMap(r => spellingsOf(readings, postRelink(r)).map(s => ({
      label: s.label,
      ...endIsRecord('from', s.from, edgeEndpointKind(s.fromKind)),
      ...endIsRecord('to', s.to, edgeEndpointKind(s.toKind)),
    })));
    const found = await edgeColl
      .find(asFilter<EdgeDoc>({ spaceId, $or: tuples, ...CHOSEN_VERSION_ROWS }),
        { session, projection: { _id: 1, from: 1, to: 1, label: 1, fromKind: 1, toKind: 1, validFrom: 1 } })
      .toArray() as EdgeDoc[];
    // The start of the period too (Q-879): a stored period of the relationship is a duplicate only of the same period.
    for (const e of found) holders.set(edgeIdFor(e.from, e.to, e.label, e.fromKind, e.toKind, e.validFrom), { id: e._id, form: postRelink({ edge: e, from: e.from, to: e.to }) });
  }
  return holders;
}

/**
 * The edge that holds a relationship: its id (the one from before the relink, where it is relinked too) and the form it is stored in once the relink is
 * done. The form is what a version of a duplicate takes: it can be another spelling than the duplicate's, and can name the kind of an entity end.
 */
interface Holder { id: string; form: ReturnType<typeof postRelink> }

/** The triplet a relinked edge would hold: its new ends, its label, the kinds it carries and the start of its period (Q-879). */
const postRelink = (r: { edge: EdgeDoc; from: string; to: string }) =>
  ({ from: r.from, to: r.to, label: r.edge.label, fromKind: r.edge.fromKind, toKind: r.edge.toKind, validFrom: r.edge.validFrom });

/** What the edge half wrote, for the steps that run once the transaction has committed. */
export interface EdgeRelink {
  rekeyed: EdgeRekey[];
  deletedDuplicateEdgeIds: string[];
  /** The ids the moved edges are stored under now (re-keyed and written in place): what `relink-rule-breaks.ts` judges once the transaction has committed. */
  relinkedIds: string[];
  /** How many edges of the record this call dealt with, the forks that moved without their subject included: as many as its `limit` is "there may be more". */
  taken: number;
  /** The unresolved versions of edges that followed, by the ids they left and took. */
  forks: ForkIds;
}

/** One row a relink wrote, at the position it gave it: what the store holds only if the transaction landed. */
export interface RelinkWitness { part: 'edges' | 'tombstones'; id: string; pos: number }

/**
 * The witness of the transaction that ran `relinks`, in that order; asked INSIDE it, as its last step. {@link relinkLanded} asks for it when the commit
 * failed, since a commit whose answer was lost is stored and the work after it is still owed (`BoundedTransactionOptions.landed`). `undefined` where
 * they took no edge, so the edges cannot say.
 *
 * A row that was written, never one that is gone: another writer can remove an edge the transaction only meant to move, or bring one back under the id it
 * left. And by its POSITION, never its version: a space's clock hands a position out once, also when the transaction that took it is rolled back
 * (`util/position-clock.ts`), and every write and every arrival takes its own (`withLandingStamp`). A version is no such mark: a peer's edit can carry the
 * same one, and a held tombstone lifts a row's version without moving the counter, so the next writer of a rolled-back row is given it again.
 *
 * Of the LAST relink that took an edge: a row of an earlier one can have moved on inside the transaction (an edge between two moved files is re-keyed
 * once per end). A tombstone only where that relink moved no row: every edge it took was a duplicate, or a version the holder had already.
 */
export async function witnessOfRelinks(spaceId: string, relinks: readonly EdgeRelink[], session: ClientSession): Promise<RelinkWitness | undefined> {
  const last = relinks.filter(r => r.taken > 0).at(-1);
  if (last === undefined) return undefined;
  const moved = [...last.relinkedIds, ...last.forks.now];
  const [part, ids] = moved.length > 0 ? ['edges', moved] as const : ['tombstones', [...last.deletedDuplicateEdgeIds, ...last.forks.gone]] as const;
  const row = await col<{ _id: string; pos?: number }>(spaceCollection(spaceId, part))
    .findOne(asFilter<{ _id: string }>({ _id: { $in: ids } }), { session, projection: { _id: 1, pos: 1 } });
  if (typeof row?.pos !== 'number') throw new Error(`relink: none of the ${ids.length} row(s) it wrote to ${part} is stored with a position in its own transaction`);
  return { part, id: row._id, pos: row.pos };
}

/** Whether the transaction a {@link RelinkWitness} was taken in landed. */
export async function relinkLanded(spaceId: string, { part, id, pos }: RelinkWitness): Promise<boolean> {
  return await col<{ _id: string }>(spaceCollection(spaceId, part)).countDocuments(asFilter<{ _id: string }>({ _id: id, pos }), { limit: 1 }) === 1;
}

/** What one relink, or several taken together, did to the edges. */
export type RelinkedEdges = Readonly<Pick<EdgeRelink, 'rekeyed' | 'deletedDuplicateEdgeIds' | 'relinkedIds' | 'forks'>>;

/**
 * Every edge of `absorbedId` now ends at `survivorId`: a duplicate (the survivor already holds that identity) is deleted with its tombstone, the rest
 * are re-keyed onto the id their new identity derives, or written in place where the re-key declines: an edge a peer authored, unless `moveForeign`
 * (the fork resolve moves those too, see `rekeyEdges`), and one whose new id another edge still holds.
 *
 * `limit` takes a SLICE: at most that many of them, the latest to land first (the embedder works from the oldest, so the two meet once and not at every
 * edge), each with its forks, and once no other is left the forks whose subject does not end here, in the same measure. `taken` says how many it was, so `taken === limit` is "there may be more" and the caller asks again. The file move asks
 * it (`files/move-edges.ts`): a file may be cited by more edges than one transaction can carry. Without it nothing is left, as a merge needs.
 */
export async function relinkEdgesOfRecord(
  spaceId: string, { absorbedId, survivorId, kind, moveForeign = false, limit }: { absorbedId: string; survivorId: string; kind: RefKind; moveForeign?: boolean; limit?: number },
  { now, session }: { now: string; session: ClientSession },
): Promise<EdgeRelink> {
  const edgeColl = col<EdgeDoc>(spaceCollection(spaceId, 'edges'));
  // WITH their vectors: a re-key carries the stored document across, embedding included (`rekeyEdges`). The ids first, then the documents by id in
  // chunks: inside the transaction a read must come back in one batch (`db/write-bound.ts`), and a hub's edges with their vectors are far more than one batch holds.
  const ids = (await edgeColl
    .find(relationshipEdgesOfRecord(spaceId, absorbedId, kind), { session, projection: { _id: 1 }, ...(limit === undefined ? {} : { limit, sort: LANDING_ORDER }) })
    .toArray() as Array<Pick<EdgeDoc, '_id'>>).map(e => e._id);
  const edges = [...(await readStoredById<EdgeDoc>(spaceCollection(spaceId, 'edges'), ids, 'carried', { session })).values()];
  const relinked = edges.map(edge => ({ edge, ...relinkedEnds(edge, absorbedId, survivorId, kind) }));

  /*
   * Collisions are found by IDENTITY, keyed through `edgeIdFor` because it length-prefixes each part (a joined string collides two relationships the
   * moment a label holds the separator). And only the identities the relink PRODUCES are looked up — at most the caller's bound — never the survivor's
   * whole edge set (bundle-30 I8): a survivor hub of eighty thousand edges was read inside the transaction, past the one batch a read there may take.
   */
  const readings = labelReadingsOfSpace(spaceId);
  const holders = await storedEdgeIdentities(edgeColl, spaceId, relinked, session, readings);
  /** The keys of every spelling of the relationship `form` says, its own first. */
  const keysOf = (form: Holder['form']): string[] => spellingsOf(readings, form).map(s => edgeIdFor(s.from, s.to, s.label, s.fromKind, s.toKind, s.validFrom));
  const duplicates: Array<{ edge: EdgeDoc; holder: Holder }> = [];
  const toRelink: typeof relinked = [];
  for (const r of relinked) {
    // A survivor edge holds this relationship under any spelling, or an absorbed edge relinked earlier in this loop now does: the absorbed one is a
    // duplicate, deleted with its tombstone rather than relinked into the unique index (or beside a spelling the index cannot see).
    const form = postRelink(r);
    const keys = keysOf(form);
    const holder = keys.map(k => holders.get(k)).find(h => h !== undefined);
    if (holder) duplicates.push({ edge: r.edge, holder });
    else { toRelink.push(r); holders.set(keys[0]!, { id: r.edge._id, form }); }
  }

  // The duplicates: one delete, and their tombstones in one block, each carrying the seq of the edge it deletes.
  await removeWithTombstones(spaceId, 'edges',
    duplicates.map(({ edge }) => ({ _id: edge._id, type: 'edge' as const, deletedAt: now, originalSeq: edge.seq })), { session });

  /*
   * RE-KEYED rather than `$set`: relinking an endpoint changes what the edge IS, and its `_id` is derived from its identity — a `$set` left it under an id
   * the identity no longer derived, and the next peer to create that relationship inserted and hit the unique index instead of converging. `rekeyEdges`
   * owns the delete-and-insert, the tombstones, and the seq ordering that makes one safe on a synced collection.
   *
   * Where it declines (`null`) the endpoints are written IN PLACE: an edge a PEER authored is not moved (its copy would refuse our tombstone and hold
   * two rows), nor is one whose new id another relationship still holds (`stayWhereTaken`), and dropping the write would leave the edge pointing at the
   * record this relink's caller deletes.
   */
  // UNSTAMP (Q-736, D-N1), re-keyed and in place alike: a relink moves an edge onto new ends, which an endpoint-kind rule or a functional label
  // may forbid there, and checks nothing, so the schema stamp ("conforms as stored") no longer holds and goes with the move.
  const moved = await rekeyEdges(spaceId, toRelink.map(r => ({ existing: r.edge, next: { from: r.from, to: r.to } })),
    { updatedAt: now }, Object.keys(UNSTAMP.$unset), session, undefined, { moveForeign, stayWhereTaken: true });
  const inPlace = toRelink.filter((_, i) => moved[i] === null);
  if (inPlace.length > 0) {
    // A relink moves `from`, and the write guard (`_functionalGuard`, cleared by `UNSET_GUARD`) is a function of `(from, label)`: it is DROPPED, never
    // restamped, so a relink — which reports a functional breach and never refuses one — can never fail on the guard index (`Q-439`). The re-key above
    // drops it inside `rekeyedRow`; this is the in-place twin, whoever authored the edge. A hub's count is the store's, so the write is sliced to one
    // command each (`db/one-command.ts`), inside the one hold. `ordered: true`: the transaction is aborted at the first error, so going on would only
    // send it into a dead transaction and bury the real failure.
    const versions = await versionsFor(spaceId, inPlace.map(r => r.edge._id), { parts: ['edges'], session });
    await withLandingStamp(spaceId, versions.map(v => localRow(v.version)), (patches) => writeInOneCommands(inPlace.map((r, i) => {
      const updates: Record<string, unknown> = { updatedAt: now, ...patches[i]! };
      // The ends the relink moved (`relinkedEnds`), by kind as well as id: `r.from`/`r.to` already hold them.
      updates['from'] = r.from;
      updates['to'] = r.to;
      return { updateOne: { filter: { _id: r.edge._id }, update: { $set: updates, $unset: { ...UNSET_GUARD, ...UNSTAMP.$unset } } } };
    }), (slice, { ordered }) => edgeColl.bulkWrite(asBulk<EdgeDoc>(slice), { ordered, session }), { ordered: true }), 'relink.edge');
  }

  /*
   * The FORK edges follow what their subject became (Q-624, design rev 4 §7): the re-keyed id, the holder its duplicate was found by when the
   * subject was deleted as one, or the subject's own id when it was written in place. They were partitioned out of the read above (a fork is
   * not a relationship of the record), and they are never edited in place: `remintForks` inserts each under an id that derives from its new subject,
   * version and body, and removes the old id behind a tombstone, in this transaction. Past the fork cap it throws, and the transaction writes nothing.
   *
   * Two kinds are asked for: every fork of a subject dealt with above, WHEREVER it ends (a peer's version can name another record than the subject does, and
   * left out it would name a subject that is gone), and the forks that end here while their subject does not. Each changes by its own ends.
   */
  const forkSubjects = async (where: Record<string, unknown>, atMost?: number) => (await edgeColl.find(asFilter<EdgeDoc>({ spaceId, ...where }),
    { session, projection: { _id: 0, forkOf: 1 }, ...(atMost === undefined ? {} : { limit: atMost }) })
    .toArray() as unknown as Array<{ forkOf: string }>).map(f => f.forkOf);
  // A slice takes the forks of ITS subjects: one of a later slice's would be re-minted under a subject that has not moved, and stay behind it when it does.
  // The forks left when no subject is (their subject is gone, or ends elsewhere) fill what is left of the slice.
  const ofSliceSubjects = ids.length > 0 ? await forkSubjects({ forkOf: { $in: ids } }) : [];
  const alone = limit !== undefined && ids.length >= limit ? []
    : await forkSubjects({ ...edgeEndsAt(absorbedId, kind), forkOf: limit === undefined ? { $exists: true } : { $exists: true, $nin: ids } }, limit === undefined ? undefined : limit - ids.length);
  const subjects = new Set([...ofSliceSubjects, ...alone]);
  let forks = NO_FORK_IDS;
  if (subjects.size > 0) {
    const becameOf = new Map<string, string>();
    toRelink.forEach((r, i) => becameOf.set(r.edge._id, moved[i]?.edge._id ?? r.edge._id));
    for (const { edge, holder } of duplicates) becameOf.set(edge._id, becameOf.get(holder.id) ?? holder.id);
    const holderOf = new Map(duplicates.map(({ edge, holder }) => [edge._id, holder]));
    const patch = (fork: Readonly<EdgeDoc>): EdgeIdentityPatch => {
      const endsHere = endsOfRecord(fork, absorbedId, kind);
      const ends = { ...(endsHere.from ? { from: survivorId } : {}), ...(endsHere.to ? { to: survivorId } : {}) };
      const holder = holderOf.get(String(fork.forkOf));
      if (!holder) return ends;
      // A version of a duplicate that says the relationship, in whatever spelling, takes the form its new subject is stored in: with another one it could
      // never be kept (`EDGE_IDENTITY_FIELDS`). One that says something else (other ends, another label or period) is left to say it.
      const said = keysOf(postRelink({ edge: fork, from: ends.from ?? fork.from, to: ends.to ?? fork.to }));
      return said.includes(keysOf(holder.form)[0]!) ? holder.form : ends;
    };
    // A subject this relink did not deal with keeps its id; every other one is in `becameOf`.
    forks = forkIdsOf(await remintForks(spaceId, 'edge', [...subjects].map(id => ({ oldSubject: id, newSubject: becameOf.get(id) ?? id, patch })), { session, now }));
  }
  const rekeyed = moved.filter((m): m is EdgeRekey => m !== null);
  return {
    rekeyed, deletedDuplicateEdgeIds: duplicates.map(d => d.edge._id), relinkedIds: [...rekeyed.map(m => m.edge._id), ...inPlace.map(r => r.edge._id)],
    taken: ids.length + alone.length, forks,
  };
}

/**
 * Every link on the end of `absorbedId` now ends at `survivorId`. **A link is RE-KEYED, not updated**: its `_id` is derived from both endpoints
 * (`linkIdFor`), so moving one end changes the identity. **The old id gets a TOMBSTONE**, or the next pull from any peer still holding it re-creates the
 * link pointing at the record that is deleted. The survivor may ALREADY hold the connection: that row is kept as it is, author included, and only the
 * absorbed one goes — two rows describing one connection is what the derived id exists to prevent, and overwriting the survivor's row would hand its
 * authorship to whoever wrote the absorbed one.
 */
export async function relinkLinksOfRecord(
  spaceId: string, { absorbedId, survivorId, kind }: { absorbedId: string; survivorId: string; kind: RelinkKind },
  { now, session }: { now: string; session: ClientSession },
): Promise<void> {
  const linkColl = col<LinkDoc>(spaceCollection(spaceId, 'links'));
  const affected = await linkColl.find(linksOfRecord(spaceId, absorbedId, kind), { session }).toArray() as LinkDoc[];
  if (affected.length === 0) return;
  const moves = affected.map(link => {
    const { from, to } = relinkedEnds(link, absorbedId, survivorId, kind);
    return { link, from, to, newId: linkIdFor(from, link.fromKind, to, link.toKind) };
  });
  const held = await readStoredById<{ _id: string }>(spaceCollection(spaceId, 'links'), moves.map(m => m.newId), { _id: 1 }, { session });
  const fresh = moves.filter(m => !held.has(m.newId));
  // The old rows' tombstones BELOW the new rows' seqs — the re-key's order (`edge-rekey.ts`).
  await removeWithTombstones(spaceId, 'links',
    moves.map(({ link }) => ({ _id: link._id, type: 'link' as const, deletedAt: now, originalSeq: link.seq })),
    { session, filter: { spaceId } });
  if (fresh.length === 0) return;
  // Stamped after the tombstones above, so every new row's version is above every tombstone's (the re-key's order, `edge-rekey.ts`).
  const versions = await versionsFor(spaceId, fresh.map(m => m.newId), { parts: ['links'], session });
  await withLandingStamp(spaceId, versions.map(v => localRow(v.version)), (patches) => writeInOneCommands(fresh.map(({ link, from, to, newId }, i) => ({
    replaceOne: {
      filter: { _id: newId, spaceId },
      // `rekeyedRow`: a link under a NEW id is a record this instance wrote, stamped as nobody's delivery, with none of the old row's position.
      replacement: rekeyedRow(link, { _id: newId, from, to, updatedAt: now, ...patches[i]! }),
      upsert: true,
    },
  })), (slice, { ordered }) => linkColl.bulkWrite(asBulk<LinkDoc>(slice), { ordered, session }), { ordered: true }), 'relink.link');
}

/**
 * The embed-queue work a relink leaves, run once the transaction has COMMITTED: retire the jobs of the ids that are gone (a re-keyed edge's old one, and a
 * duplicate's: a job that failed for good is claimed by nobody, so it would outlive its edge), enqueue every edge that was relinked, under the id it has now
 * (`relinkedIds`): one written in place too, since relinking changes an edge's embed text either way, because it is built from the endpoint NAMES. The
 * unresolved versions that followed (`forks`) alike, by `settleRemintedForks`.
 * Batched, and on the background lane: a hub's thousands of re-embeds must not queue ahead of the writes people are waiting on. A failure to retire is
 * `onRetireFailure`'s to say and never thrown: the relink is stored, and reporting it failed would invite a retry of a change whose absorbed record no
 * longer exists.
 */
export async function settleRekeyedEmbeds(
  spaceId: string, { rekeyed, deletedDuplicateEdgeIds, relinkedIds, forks }: RelinkedEdges, onRetireFailure: (err: unknown) => void,
): Promise<void> {
  await settleRemintedForks(spaceId, 'edge', forks);
  const gone = [...rekeyed.map(m => embedQueueWorkFor(m).retire), ...deletedDuplicateEdgeIds];
  if (gone.length > 0) {
    try {
      await retireEmbedJobs(spaceId, 'edge', gone);
    } catch (err) {
      onRetireFailure(err);
    }
  }
  if (relinkedIds.length > 0) await enqueueWriteEmbedJobs(spaceId, relinkedIds.map(recordId => ({ recordType: 'edge' as const, recordId })), { priority: EMBED_PRIORITY.background });
}

/** The fields of a violation row that are the identity and the count rules. */
const RULE_FIELDS: readonly string[] = ['identity', 'functional', 'inverseFunctional'];
/** How many rows one warning line names. */
const NAMED_BREAKS = 5;
/** How many relinked edges one warning judges: the rest are said as not judged, never read (a fork or a merge may move any number). */
const RELINK_JUDGED_MAX = 500;

/** A rule a relinked edge breaks: the edge, the rule's field and its code. */
export interface RelinkBreak { edgeId: string; field: string; code: string }

/**
 * What a relink onto another record broke, said as ONE warning after the transaction has committed (Q-774, S1 of the C2 review).
 *
 * The doors that store an edge under a new end (the fork resolve moves a fork's edges onto its parent; the merge's later settle moves what was
 * written to the absorbed record meanwhile) check nothing and may not refuse: the fork is gone, the merge has committed. So a `differentFrom` that
 * lands beside the parent's `sameAs`, or a second edge under a `functional` label at the subject that now holds two, was stored with no word, where
 * every other door says it. The edges stored under `relinkedIds` (`EdgeRelink.relinkedIds`) are judged by the one resolution a page of arrivals is
 * judged by (`resolveEdgeEndsOfPage`: the identity walk and the cardinality counts), and the rows of the identity and count rules are named in the
 * line, `door` and `onto` with them. Never a refusal and never a throw: the relink has landed, and a failed judgement is a warning of its own.
 */
export async function warnOfRelinkBreaks(spaceId: string, door: string, onto: string, moved: readonly string[]): Promise<RelinkBreak[]> {
  if (moved.length === 0) return [];
  const relinkedIds = moved.slice(0, RELINK_JUDGED_MAX);
  if (moved.length > relinkedIds.length) {
    log.warn(`${peerText(door)}: ${moved.length - relinkedIds.length} of the ${moved.length} edge(s) moved onto '${peerText(onto)}' in '${peerText(spaceId)}' were not judged against the space's rules (the first ${RELINK_JUDGED_MAX} were)`);
  }
  try {
    const meta = getSpaceMeta(spaceId);
    if (meta === undefined) return [];
    // A fork row is no relationship (`CHOSEN_VERSION_ROWS`): an unchosen version of a moved edge is judged by nobody.
    const stored = await readStoredById<EdgeDoc>(spaceCollection(spaceId, 'edges'), relinkedIds,
      { _id: 1, from: 1, to: 1, label: 1, fromKind: 1, toKind: 1, forkOf: 1, properties: 1, tags: 1 }, { filter: CHOSEN_VERSION_ROWS });
    const docs = [...stored.values()];
    const ends = await resolveEdgeEndsOfPage(spaceId, docs.map(d => ({ ...d })), 'unresolved');
    const broken: RelinkBreak[] = [];
    docs.forEach((doc, i) => {
      const resolved = ends[i];
      if (resolved === undefined) return;
      for (const v of validateEdge(meta, recordViewOf('edge', doc), resolved)) {
        if (RULE_FIELDS.includes(v.field)) broken.push({ edgeId: String(doc._id), field: v.field, code: String(v.code) });
      }
    });
    if (broken.length > 0) {
      log.warn(`${peerText(door)}: ${docs.length} edge(s) moved onto '${peerText(onto)}' in '${peerText(spaceId)}' break the space's rules, and were kept as moved: `
        + peerList(broken.map(b => `${b.field}/${b.code} (edge '${b.edgeId}')`), '; ', { count: NAMED_BREAKS, each: NAME_QUOTED }));
    }
    return broken;
  } catch (err) {
    log.warn(`${peerText(door)}: the edges moved onto '${peerText(onto)}' in '${peerText(spaceId)}' could not be judged against the space's rules: ${peerText(err instanceof Error ? err.message : err)}`);
    return [];
  }
}
