/**
 * The links of a file that moves — carried to the new path in an order that never leaves the file linkless.
 *
 * ## The question it answers
 *
 * *"A file's links hang off its path, and a link has no rename: how do they follow a move so that, whatever fails, the file is
 * linked at the old path or the new one (never at neither) and the new path is never linked to what its previous occupant was?"*
 * A link's id is derived from its `from`, so a move is a delete and a create. Done as remove-at-the-old-path then add-at-the-new-one,
 * after the record had moved, a failure between the two would lose the links with nothing to retry them.
 *
 * ## The order, and why each step is where it is
 *
 *  1. **{@link convergeLinks} BEFORE the rows move**: the new path's link set is made EQUAL to the old path's — non-additive, so a
 *     previous occupant's links go (a file never inherits the people, facts and chrono its predecessor at that path was linked to,
 *     which face auto-labelling reads), and an old path with no links leaves the new one linked to nothing. A target that no longer
 *     exists is dropped first, where the space is strict about linkage: the reconcile asks every target to exist there, and a
 *     dangling link must not fail a move or be carried across it. A link at the new path before its record is there is accepted.
 *  2. **The transaction that moves the rows** (the cascade's).
 *  3. **{@link carryLeftLinks} AFTER it commits**: the old path's links are read again, one that was added since step 1 is added at the new path,
 *     and exactly the rows that were read are removed, with the tombstones that stop a peer restoring them (Q-1208).
 *
 * A failure at 1 or 2 leaves the links at the old path; at 3, at both or at the new one. A finish that finds the record at the new path already
 * leaves step 1 out: the links at the old path are then only a rest, and making the new path equal to it would remove what was carried before.
 *
 * What stays open: a link that is REMOVED at the old path after step 1 read it is at the new path when the move ends.
 *
 * ## An abandoned move
 *
 * A move can be given up half-way: the bytes at the new path were replaced before its remaining batches ran. {@link settleAbandonedLinks}
 * then judges each file by where its record stands, when the marker that would have finished the move is finally cleared:
 *
 *  - only at the new path: the file HAS moved with its links, and an upload over it is its next version. The new path is left as it is, and the old one
 *    loses the links that stand at both. Nothing is ADDED at the new path: by now another file can stand there, or somebody has removed a link;
 *  - anywhere else: what step 1 put at the new path describes a file that is not there, and exactly those links are taken back off.
 */
import { reconcileLinkRows } from '../brain/write-plan/commit.js';
import { fileLinksWithAuthors, linkClassesFrom, linksStartingFrom, type LinkEnd } from '../brain/link-adjacency.js';
import { removeWithTombstones } from '../brain/tombstones.js';
import { NOT_A_FLAGGED_ROW } from './live-file-row.js';
import { missingRefs } from '../brain/entity-refs.js';
import { isStrictLinkage } from '../spaces/space-lookup.js';
import { readStoredById, READ_CHUNK } from '../db/read-by-id.js';
import { spaceCollection } from '../db/space-collection.js';
import { inChunks } from '../util/chunks.js';
import { authorRef } from '../config/author.js';
import type { RefKind } from '../config/types-knowledge.js';
import type { AuthorRef } from '../config/types.js';

/** A file whose links move: its id now and the id it is to have. */
export interface LinkMove { from: string; to: string }

/** The classes a file's links name: what the link table says a file can hold (`linkClassesFrom`), never a list of ours. */
const CLASSES: readonly RefKind[] = linkClassesFrom('file').map(c => c.toKind);
type Targets = Partial<Record<RefKind, string[]>>;

const emptyTargets = (): Targets => Object.fromEntries(CLASSES.map(cls => [cls, [] as string[]]));

/** The link rows starting from `ids`, by file: the targets of each, by class. Chunked. */
async function targetsOf(spaceId: string, ids: readonly string[]): Promise<Map<string, Targets>> {
  const out = new Map<string, Targets>();
  for (const part of inChunks([...ids], READ_CHUNK)) {
    for (const row of await linksStartingFrom(spaceId, part) as LinkEnd[]) {
      if (row.fromKind !== 'file' || !CLASSES.includes(row.toKind)) continue;
      let t = out.get(row.from);
      if (!t) { t = emptyTargets(); out.set(row.from, t); }
      (t[row.toKind] ??= []).push(row.to);
    }
  }
  return out;
}

/**
 * Where the space insists every target exists, drop from each entry the targets that have gone, in place: one read per class for the whole set.
 * What a carry of links asks before it writes them, so neither a move nor a re-key carries a dangling link across.
 */
async function withoutGoneTargets(spaceId: string, have: ReadonlyMap<string, Targets>): Promise<void> {
  if (!isStrictLinkage(spaceId)) return;
  for (const cls of CLASSES) {
    const all = [...new Set([...have.values()].flatMap(t => t[cls] ?? []))];
    if (all.length === 0) continue;
    const gone = new Set(await missingRefs(spaceId, cls, all));
    if (gone.size > 0) for (const t of have.values()) t[cls] = (t[cls] ?? []).filter(id => !gone.has(id));
  }
}

/** Of `ids`, those that a live file record stands at. */
async function filesStandingAt(spaceId: string, ids: readonly string[]): Promise<ReadonlySet<string>> {
  return new Set((await readStoredById(spaceCollection(spaceId, 'files'), ids, { _id: 1 }, { filter: { ...NOT_A_FLAGGED_ROW } })).keys());
}

/**
 * Make each file's links at its NEW id equal its links at the old one. Non-additive; see the module docblock, step 1. A file whose record an
 * earlier attempt of the move already carried is left out: {@link carryLeftLinks} adds what is left of its links.
 */
export async function convergeLinks(spaceId: string, moves: readonly LinkMove[]): Promise<void> {
  for (const all of inChunks([...moves], READ_CHUNK)) {
    const standing = await filesStandingAt(spaceId, all.flatMap(m => [m.from, m.to]));
    const part = all.filter(m => standing.has(m.from) || !standing.has(m.to));
    if (part.length === 0) continue;
    const have = await targetsOf(spaceId, part.map(m => m.from));
    await withoutGoneTargets(spaceId, have);
    const authors = await readStoredById<{ author?: AuthorRef }>(spaceCollection(spaceId, 'files'), part.map(m => m.from), { author: 1 });
    await reconcileLinkRows(spaceId, part.map(m => ({
      from: m.to, fromKind: 'file' as RefKind, desired: have.get(m.from) ?? emptyTargets(),
      author: authors.get(m.from)?.author ?? authorRef(), minted: false,
    })));
  }
}

/**
 * How often the links at the old path are read again after the record has moved. A call that adds a link reads the file again after its write and
 * takes the link back when the file is gone (`addLink`), so only calls already running can still leave one.
 */
const LEFT_LINK_ROUNDS = 3;

/**
 * After the rows have moved (step 3): add the links that still hang off the OLD ids to the new ones, and remove exactly the rows that were read,
 * with the tombstones that tell peers. At an old path where a file stands again the links are removed and not carried: they are not the moved file's.
 */
export async function carryLeftLinks(spaceId: string, moves: readonly LinkMove[]): Promise<void> {
  for (const part of inChunks([...moves], READ_CHUNK)) {
    const froms = part.map(m => m.from);
    let back: ReadonlySet<string> | undefined;
    for (let round = 0; round < LEFT_LINK_ROUNDS; round++) {
      // Removed once from a path where a file stands again, and then left to that file.
      const rows = (await fileLinksWithAuthors(spaceId, froms)).filter(r => CLASSES.includes(r.toKind) && !(back?.has(r.from) ?? false));
      if (rows.length === 0) break;
      const standing = await filesStandingAt(spaceId, froms);
      back = standing;
      await addAtNewIds(spaceId, part, rows.filter(r => !standing.has(r.from)));
      await removeWithTombstones(spaceId, 'links', rows.map(r => ({ _id: r._id, type: 'link' as const, originalSeq: r.seq })));
    }
  }
}

/**
 * The links of a row that is put at its key without a user's act (the re-key of a legacy file row, Q-413), carried to the key and nothing
 * else: every link of the old id is ADDED at the new one under the author that wrote it, and nothing the key already holds is removed.
 *
 * ## What it prevents
 *
 * A re-key reached for the move's {@link convergeLinks}, whose end state ("the new path's links are EQUAL to the old path's") removes what the
 * key held, with a tombstone per link, and which stamps every link with the FILE's author. A re-key is housekeeping that repairs where THIS
 * instance keeps a row, so it must not decide what a peer holds (a tombstone does, and it travels): it removes nothing, and a link another
 * instance wrote stays that instance's, so the delete that removes "the links this instance wrote" still tells the two apart. A link that
 * carries no author was written here before authorship was stamped, and is carried as this instance's (`fileLinksThisInstanceWrote`).
 * Where the space insists every target exists, a link whose target has gone is not carried ({@link withoutGoneTargets}).
 */
export async function carryLinksToKey(spaceId: string, moves: readonly LinkMove[]): Promise<void> {
  for (const part of inChunks([...moves], READ_CHUNK)) {
    await addAtNewIds(spaceId, part, await fileLinksWithAuthors(spaceId, part.map(m => m.from)));
  }
}

/** Add the link rows `rows` of the files in `part` at their new ids, each under the author that wrote it. Removes nothing. One chunk. */
async function addAtNewIds(spaceId: string, part: readonly LinkMove[], rows: Awaited<ReturnType<typeof fileLinksWithAuthors>>): Promise<void> {
  const newIdOf = new Map(part.map(m => [m.from, m.to] as const));
  const byAuthor = new Map<string, { to: string; author: AuthorRef; targets: Targets }>();
  for (const row of rows) {
    if (!CLASSES.includes(row.toKind)) continue;
    const to = newIdOf.get(row.from)!;
    const author = row.author ?? authorRef();
    const k = `${to}\u0000${author.instanceId}\u0000${author.instanceLabel}`;
    const group = byAuthor.get(k) ?? { to, author, targets: emptyTargets() };
    (group.targets[row.toKind] ??= []).push(row.to);
    byAuthor.set(k, group);
  }
  if (byAuthor.size === 0) return;
  await withoutGoneTargets(spaceId, new Map([...byAuthor].map(([k, g]) => [k, g.targets])));
  await reconcileLinkRows(spaceId, [...byAuthor.values()].map(g => ({
    from: g.to, fromKind: 'file' as RefKind, desired: g.targets, author: g.author, minted: false,
  })), { additive: true });
}

/**
 * Settle the links of a move that is given up, file by file: see "An abandoned move" in the module docblock. Taking the links of a file whose
 * record had already moved off its new path left it without any, because the old path's links are the same ones.
 */
export async function settleAbandonedLinks(spaceId: string, moves: readonly LinkMove[]): Promise<void> {
  for (const part of inChunks([...moves], READ_CHUNK)) {
    const standing = await filesStandingAt(spaceId, part.flatMap(m => [m.from, m.to]));
    const hasMoved = (m: LinkMove): boolean => standing.has(m.to) && !standing.has(m.from);
    await removeCarriedLinks(spaceId, part.filter(hasMoved));
    await removeConvergedLinks(spaceId, part.filter(m => !hasMoved(m)));
  }
}

/** Take off the OLD ids the links that their file holds at its new id too, with the tombstones that tell peers. Changes nothing at the new ids. One chunk. */
async function removeCarriedLinks(spaceId: string, part: readonly LinkMove[]): Promise<void> {
  const newIdOf = new Map(part.map(m => [m.from, m.to] as const));
  const held = await targetsOf(spaceId, [...newIdOf.values()]);
  const rows = (await fileLinksWithAuthors(spaceId, [...newIdOf.keys()])).filter(r => held.get(newIdOf.get(r.from)!)?.[r.toKind]?.includes(r.to) ?? false);
  await removeWithTombstones(spaceId, 'links', rows.map(r => ({ _id: r._id, type: 'link' as const, originalSeq: r.seq })));
}

/**
 * Take back off the NEW ids the links that {@link convergeLinks} put there: of each file's links at its new id, those that are also
 * links of its old id. Links the new id holds beyond them are not this move's, and stay.
 */
async function removeConvergedLinks(spaceId: string, moves: readonly LinkMove[]): Promise<void> {
  for (const part of inChunks([...moves], READ_CHUNK)) {
    const carried = await targetsOf(spaceId, part.map(m => m.from));
    const now = await targetsOf(spaceId, part.map(m => m.to));
    const changes = part.flatMap(m => {
      const were = carried.get(m.from);
      const holds = now.get(m.to);
      if (!were || !holds) return [];
      const keep = emptyTargets();
      for (const cls of CLASSES) keep[cls] = (holds[cls] ?? []).filter(id => !(were[cls] ?? []).includes(id));
      return [{ from: m.to, fromKind: 'file' as RefKind, desired: keep, author: authorRef(), minted: false }];
    });
    if (changes.length > 0) await reconcileLinkRows(spaceId, changes);
  }
}
