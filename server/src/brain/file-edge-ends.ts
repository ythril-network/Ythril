/**
 * Which file ids of a path stand at the end of an edge — the selection of "the edges of a file (or of a directory's files)".
 *
 * ## The question it answers
 *
 * A file's id is its path, and an edge names it at either end. When the path moves or is deleted, *which ids do edges hold that belong to it?*
 * Asked by the move that carries them (`files/move-edges.ts`), by the question whether a move is still owed (`files/move-marker-reads.ts`) and
 * by the delete that takes them (`removeEdgesOfDeletedFiles`, `files/remove-file-here.ts`).
 *
 * ## What it prevents
 *
 * A mover and an owed check that select differently: an edge one of them leaves and the other counts keeps a finished move owed for ever. Which
 * ids a path owns is `files/ids-of-path.ts`'s, the one rule the links go by too. Both ends are read, each on its own index, and a fork row
 * counts: it names the file as its subject does.
 */
import { col, asFilter } from '../db/mongo.js';
import { distinctStringsOf } from '../db/distinct-strings.js';
import { spaceCollection } from '../db/space-collection.js';
import { endIsOneOf } from './edge-ends-of-record.js';
import { fileIdsOfPath } from '../files/ids-of-path.js';
import type { PathKind } from '../files/moved-paths.js';
import type { EdgeDoc } from '../config/types.js';

/** The two ends of an edge, for a read that asks both. */
const SIDES = ['from', 'to'] as const;

/** The file ids belonging to `path` as a `kind` that an edge names at either end, each once. An empty path is refused (`RangeError`). */
export async function fileEdgeEndsOf(spaceId: string, path: string, kind: PathKind): Promise<string[]> {
  const edges = col<EdgeDoc>(spaceCollection(spaceId, 'edges'));
  return await fileIdsOfPath(spaceId, path, kind, async (pattern) => {
    const [from, to] = await Promise.all(SIDES.map(side => distinctStringsOf(edges, side, asFilter<EdgeDoc>({ [side]: { $regex: pattern }, [`${side}Kind`]: 'file' }))));
    return [...new Set([...from!, ...to!])];
  });
}

/** How many edge ends name one of the file `ids`: an edge with both ends among them counts twice, as it is moved twice. */
export async function countFileEdgeEnds(spaceId: string, ids: readonly string[]): Promise<number> {
  const edges = col<EdgeDoc>(spaceCollection(spaceId, 'edges'));
  const counts = await Promise.all(SIDES.map(side => edges.countDocuments(asFilter<EdgeDoc>(endIsOneOf(side, ids, 'file')))));
  return counts.reduce((sum, n) => sum + n, 0);
}
