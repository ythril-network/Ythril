/**
 * Which spaces a search used, and whether each one answered: the one rule `recall`, `similar` and `filter` report by (Q-1214).
 *
 * ## Asked, and answered for
 *
 * A space the caller ASKED counts one search every time, answered or not: that a space was asked and had nothing is what the figure is for. A
 * space that was only reached (the caller named none, or added every other space with `crossSpace`) counts when a record of it is in the
 * answer: among the best `topK`, or on the page of a `filter`, also where `skip` or the size limit keeps the row out of the reply.
 * Otherwise one unnamed search would put an unanswered search on every space the caller can read.
 *
 * An asked space answered when the search found something THERE, read before the lists are merged and cut: a view of many members and an answer
 * of ten hits would show most members failing every time.
 *
 * ## The score
 *
 * The best similarity found in the space (`score`, 0 to 1), never the rank score: that one is on another scale with a reranker than without.
 * A `filter` ranks nothing, so its call is answered and not scored.
 */
import type { CallClass, SpaceUse } from './space-activity.js';

/** What a search found, by space: the best similarity there, `undefined` when everything there was found without one. */
export type FoundPerSpace = ReadonlyMap<string, number | undefined>;

/** The best similarity by space of what a search found. */
export function foundPerSpace(rows: Iterable<{ spaceId: string; score?: number | undefined }>): FoundPerSpace {
  const best = new Map<string, number | undefined>();
  for (const { spaceId, score } of rows) {
    const known = best.get(spaceId);
    const similarity = typeof score === 'number' && Number.isFinite(score) ? score : undefined;
    best.set(spaceId, known === undefined ? similarity : Math.max(known, similarity ?? known));
  }
  return best;
}

/** The spaces a call asks: the ones it named (a view as its members), or the only one its caller reaches. Several reachable ones were not asked. */
export function askedSpaces(named: readonly string[] | undefined, reachable: readonly string[]): readonly string[] {
  if (named) return named;
  return reachable.length === 1 ? reachable : [];
}

/** The uses of one search: each asked space once, and each other space a record of the answer came from (`inAnswer`, repeats allowed). */
export function usesOfSearch(asked: readonly string[], found: FoundPerSpace, inAnswer: Iterable<string>): SpaceUse[] {
  return [...new Set([...asked, ...inAnswer])].map(space => ({ space, answered: found.has(space), topScore: found.get(space) }));
}

/** The keys that name WHICH record is meant: its id, a file's path, the ends of an edge or a link. */
const LISTING_KEYS: ReadonlySet<string> = new Set(['_id', 'path', 'from', 'to', 'fromKind', 'toKind']);

/** The operators that join predicates, looked through. */
const JOINING_KEYS: ReadonlySet<string> = new Set(['$and', '$or', '$nor']);

/**
 * Whether a predicate only lists: it asks for everything, or for records the caller already knows, and nothing about what they say. The web
 * client opens a tab, a record's relations and a file's row this way, so counted as searches they would outnumber the questions people ask.
 */
export function onlyLists(predicate: Record<string, unknown>): boolean {
  return Object.entries(predicate).every(([key, value]) => LISTING_KEYS.has(key)
    || (JOINING_KEYS.has(key) && Array.isArray(value) && value.every(part => typeof part === 'object' && part !== null && onlyLists(part as Record<string, unknown>))));
}

/** The class a `filter` call counts in: a read when it only lists, in every space it reads. */
export function classOfFilter(predicates: Iterable<Record<string, unknown>>, narrowedOtherwise: boolean): CallClass {
  return !narrowedOtherwise && [...predicates].every(onlyLists) ? 'read' : 'recall';
}
