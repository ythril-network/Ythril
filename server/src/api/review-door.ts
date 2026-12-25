/**
 * The review queues' REST door: the caller an act is given, read from the request, and the act's answer on the wire (`review/*-acts.ts`).
 * One copy for the three routers, because the MCP door translates the same answers the same way, and a router that read the token or set
 * a header its own way would be the place the two doors drift.
 */
import type express from 'express';
import type { ReviewCaller, ReviewAnswer } from '../review/review-answer.js';
import { sendRetryAfter } from './send-failure.js';

/** A query parameter as the text a caller sent, or `undefined` for one that was absent or sent twice (an array) or as an object: the one spelling for the three routers. */
export const queryString = (raw: unknown): string | undefined => (typeof raw === 'string' ? raw : undefined);

/**
 * The caller of a review act: the token's rights, id and label, as authentication set them on the request, and where the act says which spaces
 * it settled something in (`req.actedSpaces`, each once), for the usage counters.
 */
export function reviewCallerOf(req: express.Request): ReviewCaller {
  const t = req.authToken;
  return {
    rights: t?.rights, tokenId: t && 'id' in t ? (t as { id?: string }).id : undefined, tokenLabel: t?.name,
    onActed: (spaceId) => { req.actedSpaces = [...new Set([...req.actedSpaces ?? [], spaceId])]; },
  };
}

/** An act's answer: its `Retry-After` through the one writer of that header, its status, and its body (none for `204`). */
export function sendReviewAnswer(res: express.Response, a: ReviewAnswer): void {
  const wait = a.headers?.['Retry-After'];
  sendRetryAfter(res, wait === undefined ? undefined : Number(wait));
  if (a.body === undefined) { res.status(a.status).end(); return; }
  res.status(a.status).json(a.body);
}
