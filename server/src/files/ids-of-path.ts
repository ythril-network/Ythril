/**
 * Which file ids a path owns among the ids some collection names — for a store that refers to files by id: the link rows (`from`) and the
 * edges (either end).
 *
 * ## The question it answers
 *
 * *"This path moves or is deleted: which of the file ids named THERE go with it?"* A file is named by its own id and by the ids of the rows
 * derived from it (`path#…`: the chunk and face rows a conversion leaves). A directory is named by everything under `path/`.
 *
 * ## What it prevents
 *
 * What hangs off a path and is left behind belongs to whatever is uploaded at the path next. The selection had one reader, the links; the edges
 * are the second, and three details are what a hand-written copy drops: the match is on whole names (`a.txt` never takes `a.txt.bak`), a file
 * whose own name holds a `#` is another file ({@link isDerivedRowOf}, whose guard is the rows read here), and an empty path is refused, never
 * read as "every file". The caller hands in only how its collection is asked ({@link fileIdsOfPath}'s `matching`).
 *
 * {@link withoutTheIdsOf} is the other half: the ids that stay, because their file does.
 */
import { toDocId } from '../util/paths.js';
import { escapeRegex } from '../util/redos.js';
import { isDerivedRowOf, movedRoot, type PathKind } from './moved-paths.js';
import { readStoredById } from '../db/read-by-id.js';
import { spaceCollection } from '../db/space-collection.js';

/**
 * Which of `ids` are TOP-LEVEL file rows — a row of the space with no `parentFileId`. The read behind {@link isDerivedRowOf}'s guard
 * (`files/moved-paths.ts`): `a#b.txt` is a derived row of `a` only when no file of that name stands by itself. A row flagged deleted is
 * still a top-level row here (it is a file's record, not a derived one); an id with no row is not in the answer. One `$in` per `READ_CHUNK`.
 */
export async function topLevelFilesAmong(spaceId: string, ids: readonly string[]): Promise<Set<string>> {
  return new Set((await readStoredById<{ _id: string }>(spaceCollection(spaceId, 'files'), ids, {}, { filter: { parentFileId: { $exists: false } } })).keys());
}

/**
 * The ids that belong to `path` taken as a `kind`, among those a collection names: `matching` answers the distinct ids stored there that match
 * an anchored, escaped pattern. A file asks twice, a directory once.
 */
export async function fileIdsOfPath(
  spaceId: string, path: string, kind: PathKind, matching: (pattern: string) => Promise<string[]>,
): Promise<string[]> {
  const id = movedRoot(path);
  if (!id) throw new RangeError('fileIdsOfPath: an empty path would ask about every file in the space');
  if (kind === 'directory') return await matching(`^${escapeRegex(id)}/`);
  // Two reads, never one with a `|`: the store takes an index range only from a pattern it can read a prefix off, and an alternative leaves it none.
  const [upToItsEnd, others] = await Promise.all([matching(`^${escapeRegex(id)}$`), matching(`^${escapeRegex(id)}#`)]);
  const own = upToItsEnd.filter(s => s === id);   // `$` matches before a last line break too, and a name can end in one
  if (others.length === 0) return own;
  // `a#b.txt` spells a derived row of `a` AND a file whose own name holds a `#`: one that is a top-level file row is that other file.
  const topLevel = await topLevelFilesAmong(spaceId, others);
  return [...own, ...others.filter(s => isDerivedRowOf(s, id, topLevel))];
}

/**
 * `ids` without those of the files in `staying`: a file that is still there keeps what names it, and what names a row derived from it, which goes
 * with that file and never ahead of it. An id with a `#` that is a top-level file of its own is read as that file.
 */
export async function withoutTheIdsOf(spaceId: string, ids: readonly string[], staying: Iterable<string>): Promise<string[]> {
  const alive = new Set([...staying].map(toDocId));
  if (alive.size === 0) return [...ids];
  const topLevel = await topLevelFilesAmong(spaceId, ids.filter(s => s.includes('#') && !alive.has(s)));
  const survivors = [...alive];
  const ofSurvivor = (s: string): boolean => s.includes('#') && survivors.some(a => isDerivedRowOf(s, a, topLevel));
  return ids.filter(s => !alive.has(s) && !ofSurvivor(s));
}
