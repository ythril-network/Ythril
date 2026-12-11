/**
 * An edge's `type` as it is stored: the caller's text with its surrounding whitespace trimmed (Q-576).
 *
 * Prevents: one free-text type stored two ways. Only the REST routes and `update_edge` trimmed, so `"  causal  "` written through
 * `save_edge`, an inline edge or `save_bulk` was a different type from `causal`, and a filter on `type` missed it. `planEdge` calls this for
 * every create and converge, whichever door sent it. An update is trimmed by its two doors (REST `PATCH` and `update_edge`, which the tool
 * route also reaches) through this same function, because `updateEdgeById` sits in `brain/edges.ts`, frozen at its size ceiling.
 */
export function storedEdgeType(type: string | undefined): string | undefined {
  return typeof type === 'string' ? type.trim() : type;
}
