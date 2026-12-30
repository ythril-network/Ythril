/**
 * Link records — the one place they are written, and the one place they are removed.
 *
 * ## What a link record is
 *
 * Six public array fields say that one record concerns others: `fact.entityIds`, `chrono.entityIds`,
 * `chrono.memoryIds`, and `file.entityIds`/`memoryIds`/`chronoIds`. `M-2` stores each entry as its own small
 * record in the space's `links` collection, so that the five adjacency readers — which each followed a
 * different subset of those six fields — have one place to look. Owner's design, 2026-08-29: *"make all
 * edges on 'index cards' and make everyone look there from now on"*.
 *
 * A link is a COLLECTION and not a knowledge type — ruled by the owner 2026-09-03 after the alternative was
 * priced. `todo/_REFERENCE.md` carries the argument and what the other design would have cost.
 *
 * ## ONE function, because the alternative is this repo's most expensive defect
 *
 * Nine write paths touch those six arrays, and every REST route and MCP tool delegates to one of three
 * writer functions rather than writing an array itself. So the hook is `reconcileLinks`, called from those
 * three, and nothing else in the codebase may write to a links collection. A per-writer copy of "work out
 * what changed and add or remove rows" is the shape the y-flows convention `convention-find-every-instance` names as the one this codebase produces
 * most — and here the weaker copy would not fail, it would leave a link record describing a connection its
 * own record no longer claims.
 *
 * ## Why it RECONCILES rather than adding and deleting
 *
 * A caller does not tell us what changed — the arrays are replaced wholesale on every write, on every one of
 * the six fields. So the only honest input is the desired end state, and the only honest operation is to make
 * the stored rows equal it. That also makes the function safe to call when nothing changed, which is what
 * lets the three writers call it unconditionally instead of each deciding whether it is needed.
 *
 * ## The two properties everything else depends on
 *
 * **The id is DERIVED.** `edgeIdFor` is a UUIDv5 over `(from, to, label, fromKind, toKind)`, so one
 * connection has exactly one id for ever. That is what makes a re-write a no-op instead of a duplicate, and
 * what lets the conversion script run twice over a space without recording whether it already has.
 *
 * **A removal writes a TOMBSTONE.** Without one, the next sync cycle pulls the link back from a peer that
 * still holds it — the delete would appear to work locally and undo itself within minutes. `TOMBSTONE_TYPES`
 * includes `link` for exactly this, and it is the reason that tuple exists rather than the knowledge one.
 */
import { col, asFilter } from '../db/mongo.js';
import { notFlaggedIfFile } from '../files/live-file-row.js';
import { reconcileLinkRows } from './write-plan/commit.js';
import { linkLabel, linkIdFor } from './link-id.js';
import { LINK_CLASSES, linkClassesFrom, linksStartingFrom, fileLinksThisInstanceWrote, legacyField } from './link-adjacency.js';
import { removeWithTombstones } from './tombstones.js';
import { admitSpaceWrite } from '../spaces/space-write-gate.js';
import { READ_CHUNK } from '../db/read-by-id.js';
import { inChunks } from '../util/chunks.js';
import { assertRefs, missingRefs, missingRefsRefusal, ReferenceRefusal } from './entity-refs.js';
import { isStrictLinkage } from '../spaces/space-lookup.js';
import { emitWebhookEvent } from '../webhooks/dispatcher.js';
import type { WebhookActor } from '../webhooks/webhook-actor.js';
import { LinkTargetRemoved } from '../util/errors.js';
import { peerText, NAME_QUOTED } from '../util/log.js';
import type { AuthorRef, LinkDoc } from '../config/types.js';
// `RefKind` is re-exported by `types.ts` as a type only, so it comes from the leaf that DECLARES it —
// the same import every other `brain/` module that needs it uses.
import type { DesiredLinks, RefKind } from '../config/types-knowledge.js';
import { LINK_INPUT_FIELDS } from '../config/types-knowledge.js';
import { spaceCollection } from '../db/space-collection.js';
import { linkGrowth } from '../quota/record-growth.js';
import { withRoom } from '../quota/space-room.js';

/*
 * The array field a link of this kind came from is `fieldFor`, IMPORTED — this file held its own copy,
 * spelled `` `${toKind}Ids` ``, and the copy was the one that WRITES.
 *
 * It was correct while every kind's field was its own name plus `Ids`, and the 5.0 type rename ended that:
 * the type became `fact` while the stored field stays `memoryIds`, because those six arrays replicate and
 * are merkle-hashed and renaming one is a wire break on every peer. So the derived copy started answering
 * `factIds` — a key nothing reads and nothing writes — and a link write would have `$addToSet`ed into it
 * while every reader looked at `memoryIds`. No error: an array that is not there reads as no links.
 *
 * One rule, two implementations, and the weaker one winning silently. The surviving one is in
 * `link-adjacency.ts` next to `STORED_FIELD`, which is where the exception is written down.
 */

// `linkLabel` and `linkIdFor` live in `link-id.ts` (see why there); re-exported for their existing importers.
export { linkLabel, linkIdFor } from './link-id.js';

/**
 * Why a record of this kind cannot link to that kind, or `null`.
 *
 * The six classes are a product fact — a fact names entities and nothing else — and a pair outside them
 * has no label, so `linkIdFor` would derive an id for a class that does not exist. The link DOOR refused
 * that from the start; `reconcileLinks` did not, and every write door reaches it through the `link*`
 * fields. A `save_fact` naming `linkChronos` therefore stored a seventh class nothing reads.
 *
 * One sentence, wherever a class is named, so a caller gets the same answer at whichever door they ask.
 */
export function linkClassRefusal(fromKind: RefKind, toKind: RefKind): string | null {
  if (!COLLECTION_OF[fromKind] || !(CLASSES_BY_FROM[fromKind] ?? []).includes(toKind)) {
    return `${fromKind} records cannot link to ${toKind}: there is no ${linkLabel(fromKind, toKind)} link class`;
  }
  return null;
}

export type { DesiredLinks };

/**
 * Refuse everything about a desired link set that can be refused, BEFORE anything is written.
 *
 * ## Two refusals, one place
 *
 * A class the record kind cannot hold — a fact naming `linkChronos` — has no label, so `linkIdFor` would
 * derive an id for a class nothing reads. And under `strictLinkage` every id must name a record that
 * exists: that check sat at each door for the 4.x arrays and NOWHERE for `linkEntities`, so one spelling
 * was refused and the other stored.
 *
 * ## Why the WRITERS call it as well as the reconcile
 *
 * `reconcileLinks` runs after the record is inserted, so a refusal there leaves the record stored without
 * the links it asked for — a caller gets a `400` and a row they did not want, which is the silent
 * unlinked write made noisy rather than fixed. So each writer asks first, and the reconcile asks again:
 * the reconcile is what makes the check unskippable by a caller that reaches it directly, and one extra
 * `_id` lookup per class on a write that is already several queries is the price of that.
 */
export async function assertDesiredLinks(
  spaceId: string,
  fromKind: RefKind,
  desired: DesiredLinks,
): Promise<void> {
  await refuseDesiredLinks(spaceId, fromKind, desired, (kind, ids) => missingRefs(spaceId, kind, ids));
}

/**
 * The refusals a desired link set earns, in the one order they are asked: the class first, then — only under
 * `strictLinkage` — each id's shape, then its existence. Existence is asked through `missing`, because two
 * callers answer it from two sources: `assertDesiredLinks` from the store, and the write planners from the
 * read set they planned against. The ORDER and the sentences are what must not differ, so they live here once.
 */
export async function refuseDesiredLinks(
  spaceId: string,
  fromKind: RefKind,
  desired: DesiredLinks,
  missing: (kind: RefKind, ids: readonly string[]) => readonly string[] | Promise<readonly string[]>,
): Promise<void> {
  const classes = Object.keys(desired) as RefKind[];
  for (const toKind of classes) {
    const refusal = linkClassRefusal(fromKind, toKind);
    if (refusal) throw new ReferenceRefusal(refusal);
  }
  if (!isStrictLinkage(spaceId)) return;
  // Named as the CALLER spells it. Built by hand this said `linkentity`, a field no door accepts, in the
  // one sentence somebody reads to find out what to send.
  for (const toKind of classes) {
    const ids = desired[toKind] ?? [];
    const field = LINK_INPUT_FIELDS[toKind];
    assertRefs(field, toKind, ids);
    if (ids.length === 0) continue;
    const refusal = missingRefsRefusal(spaceId, field, toKind, await missing(toKind, ids));
    if (refusal) throw refusal;
  }
}

/**
 * Make the link records for one record equal what its arrays now say.
 *
 * `desired` names only the classes the caller wrote. A class it omits is left alone entirely — which is the
 * distinction a `PATCH` needs, because omitting `memoryIds` means "leave the fact links" and not "remove
 * them". An empty array is the opposite and does mean remove: that is the caller having written `[]`.
 *
 * Returns how many rows were added and removed, so a caller can log it and the conversion script can report
 * progress without counting the collection twice.
 */
export async function reconcileLinks(
  spaceId: string,
  from: string,
  fromKind: RefKind,
  desired: DesiredLinks,
  author: AuthorRef,
  /**
   * ADDITIVE: create what the desired set names and delete NOTHING.
   *
   * The two callers ask different questions and only one of them may remove. An ordinary write is
   * authoritative — `linkEntities: []` means "detach", and the removal is the whole point. The link
   * CONVERSION is not: it is announced to the operator as *"additive: nothing is removed"*, and it
   * derives its desired set from the legacy ARRAYS.
   *
   * Those two together destroyed data. A link written through `linkEntities` before `Q-28` exists as a
   * record with an empty array beside it, so the conversion's desired set said "no links" and the
   * reconcile deleted it — with a tombstone, so the loss replicated to every peer and a re-run could not
   * repair it. Measured: a space with one such link converted to zero and reported `-1 link(s) created`.
   */
  opts: { additive?: boolean } = {},
): Promise<{ added: number; removed: number; takenBack: string[] }> {
  const classes = Object.keys(desired) as RefKind[];
  if (classes.length === 0) return { added: 0, removed: 0, takenBack: [] };

  /*
   * Skipped for the CONVERSION, and both halves of that are deliberate. It is additive and reads its
   * desired set off records that already exist, so re-validating a space's whole link graph on every boot
   * would be a query per class per record — and the classes it names come from the collection it is
   * walking rather than from a caller, so there is no seventh class for it to invent.
   */
  if (!opts.additive) await assertDesiredLinks(spaceId, fromKind, desired);

  // The rows are written by the one link-row writer, which the create/converge commit uses too.
  const [counts] = await reconcileLinkRows(spaceId, [{ from, fromKind, desired, author, minted: false }], opts);
  return counts!;
}

/**
 * Remove every link record a deleted record was the FROM of.
 *
 * The other half of the cascade, and the one that is easy to forget: deleting a fact leaves its links to
 * entities describing a connection whose subject no longer exists. Links pointing AT the deleted record are
 * a different question and belong to the readers' slice — a dangling `to` is what `strictLinkage` already
 * refuses to create, and removing them here would silently delete another record's data.
 *
 * **An edge is not a link in this**: it is no line in the other record's list and says nothing once either end is gone, so the edges
 * written here go with a removed fact, chrono entry or file at whichever end it stood (`edges-of-removed-records.ts`).
 */
export async function removeLinksFrom(spaceId: string, from: string, fromKind: RefKind): Promise<number> {
  return removeLinksFromMany(spaceId, [from], fromKind);
}

/**
 * {@link removeLinksFrom} for many records of one kind: the batched form, and the only one — the single call is this with one id, so
 * a file's links retired by a move (`files/move-links.ts`) and a deleted fact's cannot be removed by two implementations. Chunked
 * (`READ_CHUNK`): each chunk is one reconcile of the link rows. Returns how many rows were removed.
 */
export async function removeLinksFromMany(spaceId: string, froms: readonly string[], fromKind: RefKind): Promise<number> {
  const desired = allClassesEmpty(fromKind);
  if (Object.keys(desired).length === 0) return 0;   // a kind nothing is linked FROM (an entity) has no links to remove
  let removed = 0;
  for (const part of inChunks([...froms], READ_CHUNK)) {
    const counts = await reconcileLinkRows(spaceId, part.map(from => ({ from, fromKind, desired, author: NO_AUTHOR, minted: false })));
    for (const c of counts) removed += c.removed;
  }
  return removed;
}

/**
 * Remove the link rows FROM these file sources that THIS instance wrote, each with its tombstone — the one remover of "the links this
 * instance owes a file's removal", asked by the delete (`removeLinksOfDeletedFiles`, `files/remove-file-here.ts`) and by the repair of
 * what a delete left (`files/leaked-rows-repair.ts`).
 *
 * ## What it prevents
 *
 * Which links are "ours" was written twice: the delete read it with the DATABASE (an author that is this instance's, or none) and the repair
 * with a second predicate of its own in memory (an author equal to the instance id, so a row with no author was nobody's), so a link
 * written before authorship was stamped was removed by the delete and kept for ever by the repair that exists to finish the delete's work.
 * The removal was written twice as well (the writer's reconcile, the tombstoned delete). Here the selection is
 * {@link fileLinksThisInstanceWrote}'s alone — a missing author is this instance's, because `LinkDoc.author` is required and a row without
 * one was written here before it was stamped — and a row another instance wrote stays with it (ADR 05; D-31 is the owner's).
 *
 * `createdUntil` ends the read at an instant: a link written after it is not the one the caller decided on. Chunked (`READ_CHUNK`); a
 * failure is thrown, never logged, because a caller that survived it would answer a delete that is still owed. Returns how many rows went.
 */
export async function removeFileLinksThisInstanceWrote(
  spaceId: string, sources: readonly string[], { createdUntil }: { createdUntil?: string } = {},
): Promise<number> {
  let removed = 0;
  for (const part of inChunks([...sources], READ_CHUNK)) {
    const rows = await fileLinksThisInstanceWrote(spaceId, part, createdUntil === undefined ? {} : { createdUntil });
    await removeWithTombstones(spaceId, 'links', rows.map(r => ({ _id: r._id, type: 'link' as const, originalSeq: r.seq })));
    removed += rows.length;
  }
  return removed;
}

/**
 * Remove the link rows FROM these file ids from THIS instance's collection, with NO tombstone: the one removal in this module that tells nobody. It is the
 * re-key of a legacy file row's (`files/legacy-file-rekey.ts`, Q-413), whose links were carried to the row's key or did not survive with it.
 *
 * ## What it prevents
 *
 * Every other remover here writes a tombstone per link, and a tombstone is an instruction to every peer. A re-key is housekeeping nobody asked for
 * that repairs where THIS instance keeps a row under an id no door reads any more, and a re-key that retired its links through
 * {@link removeLinksFromMany} told the network to delete links another instance wrote ("My instance = my data": nothing this instance does decides
 * what another holds). Only the rows FROM the given ids go, and only file-sourced ones. A caller that means a user's removal asks one of the others.
 */
export async function removeFileLinkRowsLocally(spaceId: string, froms: readonly string[]): Promise<void> {
  const links = col<LinkDoc>(spaceCollection(spaceId, 'links'));
  await admitSpaceWrite(spaceId, 'links', async () => {
    for (const part of inChunks([...froms], READ_CHUNK)) {
      // The ids first (bundle-273, design-r2 R6): the triple index's journal names each link the delete removes; a filter on `from` names none,
      // and would send the space's index to a rebuild. The delete keeps the filter, so a row that changed meanwhile is judged again.
      const byFrom = { spaceId, fromKind: 'file', from: { $in: part } };
      const ids = (await links.find(asFilter<LinkDoc>(byFrom), { projection: { _id: 1 } }).toArray()).map(l => String(l._id));
      if (ids.length > 0) await links.deleteMany(asFilter<LinkDoc>({ _id: { $in: ids }, ...byFrom }));
    }
  });
}

/** Every class a record of this kind can hold, each set to empty — "remove all of this record's links". */
function allClassesEmpty(fromKind: RefKind): DesiredLinks {
  const out: DesiredLinks = {};
  for (const toKind of CLASSES_BY_FROM[fromKind] ?? []) out[toKind] = [];
  return out;
}

/**
 * Which classes each record kind can hold, keyed by the FROM side. Read out of `LINK_CLASSES`
 * (`brain/link-adjacency.ts`), where the product fact is written once: a fact names entities and nothing else, a chrono entry
 * names entities and facts, a file names all three. An entity is only ever a `to`.
 */
const CLASSES_BY_FROM: Partial<Record<RefKind, readonly RefKind[]>> = Object.fromEntries(
  [...new Set(LINK_CLASSES.map(c => c.kind))].map(kind => [kind, linkClassesFrom(kind).map(c => c.toKind)]),
);

/** A removal has no author to attribute; the tombstone carries the instance id instead. */
const NO_AUTHOR: AuthorRef = { instanceId: '', instanceLabel: '' };

/**
 * Which collections hold link arrays, and what kind their records are on the FROM side.
 *
 * READ OUT OF `LINK_CLASSES` (`brain/link-adjacency.ts`), where the product fact is written once: a class is a (from kind, to kind)
 * pair and each from kind lives in one collection. Written out here as well, it was a second copy that the day a record kind can
 * name another record would be skipped by the sync engine and the conversion, silently. Keyed by collection SUFFIX because the sync
 * engine has only a collection name in scope when it needs this.
 * `the-link-bearing-collections-are-read-out-of-the-link-classes` holds both the value and that this declaration reads the classes.
 */
export const LINK_BEARING_COLLECTIONS: Record<string, RefKind | undefined> = Object.fromEntries(
  LINK_CLASSES.map(c => [c.collection, c.kind] as const),
);

/**
 * What one record's array for a class says RIGHT NOW — the input both halves of the door reconcile against.
 *
 * Read back rather than computed from what was just written, and shared by the two rather than written
 * twice. A record deleted between the update and this read leaves no array, and an empty class is then the
 * correct end state and not a guess: those links have no subject any more.
 */
async function sourceDoc(spaceId: string, suffix: string, id: string): Promise<Record<string, unknown> | null> {
  // A deleted file is not a link source: the read-back is what tells `addLink` the subject is there, and a flagged
  // row answering yes writes a link record off a file that is gone.
  return await col(`${spaceId}_${suffix}`)
    .findOne(asFilter({ _id: id, spaceId, ...notFlaggedIfFile(suffix) })) as Record<string, unknown> | null;
}

/**
 * Tell a subscriber the RECORD changed, because it did — its array gained or lost an id.
 *
 * The door writes the array with an `updateOne` rather than through `updateFact` and its two counterparts,
 * so nothing below it fires the event those writers fire. Left out, a link added through this door would be
 * invisible to a subscriber that hears about every other way the same field is written — one change, two
 * paths, and only one of them reported.
 *
 * `fact`, `chrono` and `file` are exactly the three FROM kinds, and `<kind>.updated` is a real event name
 * for each. An entity is only ever a `to`, so there is no fourth case to miss.
 */
function emitRecordUpdated(spaceId: string, fromKind: RefKind, id: string, actor?: WebhookActor): void {
  if (!actor) return;
  emitWebhookEvent({ event: `${fromKind}.updated`, spaceId, entry: { _id: id }, ...actor });
}

/** The collection a record of this kind lives in — `LINK_BEARING_COLLECTIONS` read the other way round. */
const COLLECTION_OF = Object.fromEntries(
  Object.entries(LINK_BEARING_COLLECTIONS).map(([suffix, kind]) => [kind, suffix]),
) as Partial<Record<RefKind, string>>;

/**
 * The six, as pairs. Same table as `CLASSES_BY_FROM`, flattened for a caller that has one pair in hand.
 *
 * Derived and not written out, because a door validating against its own copy of the six is the second
 * implementation of a rule this module already states — and the direction it would fail in is the quiet one:
 * a pair the door accepted and no array can hold produces a row that the next reconcile deletes.
 */
export const LINK_PAIRS: readonly (readonly [RefKind, RefKind])[] = Object.entries(CLASSES_BY_FROM)
  .flatMap(([from, tos]) => (tos ?? []).map(to => [from as RefKind, to] as const));

/**
 * Add ONE link — by writing the array entry, and letting the ordinary reconcile derive the row.
 *
 * ## Why it does not just insert the row
 *
 * Because the row would not survive. `reconcileLinks` makes the stored rows equal what the arrays say, so a
 * row the array never claimed is deleted by the next ordinary write to that record — an unrelated PATCH of a
 * fact's `fact`, hours later, by somebody who has never heard of this link. The insert succeeds, the edit
 * succeeds, and the link is gone with nothing in between reporting anything.
 *
 * So the array is written first and the row is derived from it, which also means this door cannot disagree
 * with the six writers about what a link record looks like. It is the caller most tempted to bypass
 * `reconcileLinks` — it knows exactly which row it wants — and therefore the one that must not.
 *
 * The arrays stay for the whole transition: a peer on an older build understands nothing else, which is why
 * the conversion script may not delete them either.
 */
export async function addLink(
  spaceId: string,
  from: string,
  fromKind: RefKind,
  to: string,
  toKind: RefKind,
  actor?: WebhookActor,
): Promise<LinkDoc> {
  const suffix = COLLECTION_OF[fromKind];
  const refusal = linkClassRefusal(fromKind, toKind);
  if (refusal) throw new ReferenceRefusal(refusal);

  /*
   * THE RECORD IS READ, NOT WRITTEN. Until 5.0 this wrote the array entry and let the reconcile derive the
   * row from it, because a row the array never claimed was deleted by the next ordinary write to that
   * record — an unrelated PATCH of a fact's text, hours later, by somebody who had never heard of this
   * link. With the arrays gone, `reconcileLinks` is driven by the set its caller names and a write that
   * names no link class leaves the links entirely alone, so a directly-created row survives.
   */
  const doc = await sourceDoc(spaceId, suffix as string, from);
  if (!doc) throw new Error(`${peerText(fromKind)} '${peerText(from, { max: NAME_QUOTED })}' not found`);

  // Existing ∪ {to}, because `reconcileLinks` REPLACES the class it is given. Adding one link by handing
  // it a one-element set would remove every other link of that class — the same trap the file move and
  // the face recogniser hit, and the reason this reads the rows first.
  const existing = (await linksStartingFrom(spaceId, [from]))
    .filter(r => r.fromKind === fromKind && r.toKind === toKind).map(r => r.to);

  // The link's author is the SOURCE RECORD's, not the caller's — the same value the six writers pass. A
  // link belongs to the record that claims it, and a door that stamped itself instead would give one
  // connection two different authors depending on which way it happened to be created.
  const { takenBack } = await withRoom(spaceId, () => linkGrowth(spaceId, from, fromKind, to, toKind), () => (
    reconcileLinks(spaceId, from, fromKind, { [toKind]: [...new Set([...existing, to])] }, (doc['author'] as AuthorRef) ?? NO_AUTHOR)));
  // The entity was deleted while the row was written and the reconcile took the row back (Q-305): nothing is stored under the link's id, and the one write
  // whose whole job is this link is refused (`409 link_target_removed`) rather than answered with a record that is not there, and no `updated` goes out for a
  // record that did not change. A row that is absent without being taken back was moved by a merge's settle: the link is on the survivor, not under this id.
  const link = await col<LinkDoc>(spaceCollection(spaceId, 'links'))
    .findOne(asFilter<LinkDoc>({ _id: linkIdFor(from, fromKind, to, toKind), spaceId }));
  if (takenBack.length > 0 || !link) throw new LinkTargetRemoved(takenBack[0] ?? to);
  emitRecordUpdated(spaceId, fromKind, from, actor);
  return link as LinkDoc;
}

/**
 * Remove ONE link by its id — the same way round, through the array.
 *
 * The id is enough on its own: it is derived from the connection, so the stored row is where the four parts
 * of it are read back from. `false` means no such link, which is the honest answer to a delete of something
 * that is not there and is what lets a caller answer 404 without a second read.
 */
export async function removeLink(spaceId: string, id: string, actor?: WebhookActor): Promise<boolean> {
  /*
   * NO SEQ IS CLAIMED HERE ANY MORE, and the reason it used to be is worth keeping.
   *
   * This wrote the source record's array, so the seq was claimed BEFORE the row was read — nothing awaited
   * between learning which array the link named and writing to it, because the `nextSeq` round trip was a
   * window a concurrent writer's change landed in. `no-read-modify-write.test.js` asks for that, and it was
   * right to. 5.0 removed the arrays, so this door does not write the source record at all: the link rows
   * carry their own seqs and `reconcileLinks` claims them.
   */
  const link = await col<LinkDoc>(spaceCollection(spaceId, 'links')).findOne(asFilter<LinkDoc>({ _id: id, spaceId }));
  if (!link) return false;

  const suffix = COLLECTION_OF[link.fromKind];
  if (!suffix) return false;

  // Existing MINUS this one, for the same reason the add reads them: the class is replaced wholesale.
  const remaining = (await linksStartingFrom(spaceId, [link.from]))
    .filter(r => r.fromKind === link.fromKind && r.toKind === link.toKind && r.to !== link.to)
    .map(r => r.to);
  await reconcileLinks(spaceId, link.from, link.fromKind, { [link.toKind]: remaining }, link.author);
  emitRecordUpdated(spaceId, link.fromKind, link.from, actor);
  return true;
}

/**
 * The link classes a whole document's legacy arrays are read for, by {@link reconcileLinksForDocument}: each is stored under
 * `legacyField(kind)`. One list for the reader and for a walk that reads only what the reader needs
 * ({@link documentLinkProjection}), so a page projected for it cannot leave out an array the reconcile reads.
 */
export const DOCUMENT_LINK_KINDS: readonly RefKind[] = [...new Set(LINK_CLASSES.map(c => c.toKind))];

/** What {@link reconcileLinksForDocument} reads of a document: `_id`, `author` and the legacy array of each document link kind. */
export function documentLinkProjection(): Record<string, 1> {
  return Object.fromEntries([['_id', 1], ['author', 1], ...DOCUMENT_LINK_KINDS.map(k => [legacyField(k), 1] as const)]);
}

/**
 * Reconcile one WHOLE DOCUMENT's links — for the paths that replace a record rather than update fields.
 *
 * Three callers, and they are the three that bypass the writer functions entirely: a record pushed by a
 * peer, a record pulled from one, and the admin importer. Each has a complete document in hand and no idea
 * which fields moved, so the arrays it carries ARE the desired state.
 *
 * Extracted because the first version of this was written twice — once in the ingest router and once in the
 * sync engine's pull applier — and the god-file ratchet on `engine.ts` is what caught it. Two copies of
 * 'read the three arrays off a document and reconcile' is the same defect this whole migration exists to
 * remove, arriving in the code that removes it.
 *
 * A class the document does not carry is left ALONE rather than emptied: a peer on an older build may send
 * a record with no `chronoIds` key at all, and reading that as 'remove the chrono links' would delete data
 * on the strength of a field the sender never had.
 */
export async function reconcileLinksForDocument(
  spaceId: string,
  docId: string,
  fromKind: RefKind,
  doc: Record<string, unknown>,
  /** Passed straight through — see `reconcileLinks`. The CONVERSION is the additive caller. */
  opts: { additive?: boolean } = {},
): Promise<{ added: number; removed: number }> {
  const desired: DesiredLinks = {};
  for (const kind of DOCUMENT_LINK_KINDS) {
    const ids = doc[legacyField(kind)];
    if (Array.isArray(ids)) desired[kind] = ids as string[];
  }
  if (Object.keys(desired).length === 0) return { added: 0, removed: 0 };
  const author = doc['author'] as AuthorRef | undefined;
  /*
   * RETURNED, not discarded. The conversion used to re-derive this by counting the links collection
   * before and after each document — a DELTA, which it then reported as *"N link(s) created"*. One
   * creation and one removal came out as `0`, indistinguishable from nothing to do, and a removal alone
   * came out as `-1`, which is what a live instance actually printed. The count exists here; the caller
   * should read it rather than measure around it.
   */
  return await reconcileLinks(spaceId, docId, fromKind, desired, author ?? NO_AUTHOR, opts);
}

