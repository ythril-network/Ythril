/**
 * The bounds of a walk over the edges: how deep, and how many records, a walk may go before it says it stopped.
 *
 * ## What it prevents
 *
 * `graph_traverse` held its depth and node bounds as constants of its own, and the identity check (Q-774) walks the same edges with a bound of
 * its own. Written twice, the identity walk's default depth and the tool's would drift apart, and a guide that says "the same depth as a
 * traverse" would go stale with nobody told. One table, so both read the one number.
 *
 * - `WALK_BOUNDS`: what `graph_traverse` takes and refuses past (its schema's `maxDepth` and `limit`).
 * - `IDENTITY_WALK`: the identity check's walk from both ends of a `sameAs` or `differentFrom` write: the traverse's default depth on each side
 *   (so a chain of twice that is met in the middle), and the edges it reads per identity edge before it says `identity_not_checked`.
 */
export const WALK_BOUNDS = Object.freeze({
  /** The deepest walk `graph_traverse` takes: its schema's maximum, and the depth a walk over transitive labels alone goes to (Q-766). */
  maxDepth: 10,
  /** The depth a walk takes when none is stated and its labels are not all transitive. */
  defaultDepth: 3,
  /** The most nodes a walk may visit. */
  maxLimit: 1000,
  /** The nodes a walk visits when no limit is stated. */
  defaultLimit: 100,
});

/** The identity check's bound (Q-774): hops from EACH end, and the edges read per identity edge, before the write passes not checked. */
export const IDENTITY_WALK = Object.freeze({
  depth: WALK_BOUNDS.defaultDepth,
  documents: 200,
});
