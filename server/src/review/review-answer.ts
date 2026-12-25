/**
 * What a review act is given and what it answers: the one shape both doors of the review queues (REST routers, MCP tools) translate.
 *
 * ## Why the queues have acts (F-36's rule, `networks/network-acts.ts`)
 *
 * The duplicates, contradictions and conflicts queues were REST handlers only. Their MCP tools must answer the same: the same parameters,
 * caps, refusals and rights. Two implementations of one rule drift, and the drift found first was a security one (Q-364): a door that
 * changes another area did not ask that area's rung. So every decision lives in the act (`review/*-acts.ts`), each act answers a status
 * and a body, and each door only translates. Store failures are THROWN, never caught here: REST answers them through its failure sender
 * and MCP through its own, each the one place its door says a store failure.
 */
import type { TokenRights, SpaceArea } from '../config/rights-shape.js';
import { mayReadArea } from '../auth/reachable-spaces.js';

/** Who acts: the token's rights, and its id and label, which a write carries to its webhooks and a resolve to `resolvedBy`. */
export interface ReviewCaller {
  rights: TokenRights | undefined;
  tokenId?: string;
  tokenLabel?: string;
  /**
   * Told the space whose queue held the row an act settled, once the act has done it: a caller names a row and no space, so only the act knows
   * where the use counts (Q-1214). A refused act and one that finds nothing tell nothing. A bulk act tells every row; the door keeps each space
   * once. A copy saved to another space is told as the conflict's own space: the act is on the queue, one act is one use.
   */
  onActed?: (spaceId: string) => void;
}

/**
 * An act's answer: the status, the body (absent for `204`), and the one header an act may set, `Retry-After`, as the store's wait in
 * seconds when it says when to retry.
 */
export interface ReviewAnswer {
  status: number;
  body?: unknown;
  headers?: { 'Retry-After'?: string };
}

/** The statuses the review acts answer, by name. */
export const HTTP = { OK: 200, NO_CONTENT: 204, BAD_REQUEST: 400, FORBIDDEN: 403, NOT_FOUND: 404, CONFLICT: 409 } as const;

/**
 * The longest id or space id a review act takes (M7). A record's id and a space's id are short; a bound keeps a caller's text out of a
 * database filter at any length.
 */
export const MAX_REVIEW_ID_LENGTH = 1_024;

/**
 * The page a duplicate or contradiction list serves (`pageMemberList`): its default size, the most a page holds, how deep `skip` goes (M7),
 * and the deepest `skip + limit` a many-space merge reads, refused past it. The tools state the first three from the acts' schemas.
 */
export const REVIEW_LIST_DEFAULT_LIMIT = 100;
export const REVIEW_LIST_MAX_LIMIT = 500;
export const REVIEW_LIST_MAX_SKIP = 10_000;
export const REVIEW_LIST_CEILING = 5_000;

/**
 * Whether the caller may read `area` in a space, asked once per space for a whole list. A list shows another area's content (a pair's text,
 * a record's values, a file's metadata) only to a token that may read that area there (M5); every list asks through this, so the one
 * rule has one spelling and no list shows content of an area it forgot to ask.
 */
export function mayReadAreaOf(caller: ReviewCaller, area: SpaceArea):(spaceId: string) => boolean {
  const asked = new Map<string, boolean>();
  return (spaceId) => asked.get(spaceId) ?? asked.set(spaceId, mayReadArea(caller.rights, spaceId, area)).get(spaceId)!;
}

/**
 * A list page's fields with the skip cap applied to the position they continue at: a `nextSkip` past {@link REVIEW_LIST_MAX_SKIP} is a
 * position the list refuses (`400`), so it is not sent. The page says `capped: true` instead (`truncated` stays true), and a reader that
 * follows `nextSkip` until none ends there rather than on a refusal. A page whose `nextSkip` is in range is returned as it was.
 */
export function withSkipCap(fields: Record<string, unknown>): Record<string, unknown> {
  const next = fields['nextSkip'];
  if (typeof next !== 'number' || next <= REVIEW_LIST_MAX_SKIP) return fields;
  const { nextSkip: _past, ...rest } = fields;
  return { ...rest, capped: true };
}

/** The token's identity as a write carries it to webhooks (`tokenId`, `tokenLabel`): the caller's, never the request's. */
export const writerOf = (caller: ReviewCaller): { tokenId?: string; tokenLabel?: string } => ({ tokenId: caller.tokenId, tokenLabel: caller.tokenLabel });
