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
import type { TokenRights } from '../config/rights-shape.js';

/** Who acts: the token's rights, and its id and label, which a write carries to its webhooks and a resolve to `resolvedBy`. */
export interface ReviewCaller {
  rights: TokenRights | undefined;
  tokenId?: string;
  tokenLabel?: string;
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

/**
 * The longest id or space id a review act takes (M7). A record's id and a space's id are short; a bound keeps a caller's text out of a
 * database filter at any length.
 */
export const MAX_REVIEW_ID_LENGTH = 1_024;

/** The token's identity as a write carries it to webhooks (`tokenId`, `tokenLabel`): the caller's, never the request's. */
export const writerOf = (caller: ReviewCaller): { tokenId?: string; tokenLabel?: string } => ({ tokenId: caller.tokenId, tokenLabel: caller.tokenLabel });

/** The first issue of a failed parse, in the act's own words (each schema spells its messages). */
export function firstIssue(error: { issues: ReadonlyArray<{ message: string }> }): string {
  return error.issues[0]?.message ?? 'invalid parameters';
}
