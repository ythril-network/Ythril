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

/** The deepest walk `graph_traverse` takes: its schema's maximum, and the depth a walk over transitive labels alone goes to (Q-766). */
const MAX_DEPTH = 10;
/** The depth a walk takes when none is stated and its labels are not all transitive. */
const DEFAULT_DEPTH = 3;
/** The most nodes a walk may visit. */
const MAX_LIMIT = 1000;
/** The nodes a walk visits when no limit is stated. */
const DEFAULT_LIMIT = 100;
/** The edges the identity check reads per identity edge before the write passes not checked. */
const IDENTITY_DOCUMENTS = 200;

export const WALK_BOUNDS = Object.freeze({ maxDepth: MAX_DEPTH, defaultDepth: DEFAULT_DEPTH, maxLimit: MAX_LIMIT, defaultLimit: DEFAULT_LIMIT });

/** The identity check's bound (Q-774): hops from EACH end, and the edges read per identity edge, before the write passes not checked. */
export const IDENTITY_WALK = Object.freeze({ depth: DEFAULT_DEPTH, documents: IDENTITY_DOCUMENTS });
