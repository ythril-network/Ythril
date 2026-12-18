/**
 * The one source of every time bound a `-db` spec waits with (Q-961, rule A): a `waitFor` timeout, a `raceDeadline` bound, a `settle` window, and a spec's
 * `sparql.timeoutMs`.
 *
 * ## What it prevents
 *
 * A database shard runs four files at once on one Mongo, beside whatever else the host does, so a bound written for a quiet machine ends a wait that was only
 * slow: `a-write-the-bound-ended-never-lands-db.test.js` waited for hold + 2 500 ms and `sparql.timeoutMs` 4 000 refused a query with `sparql_timeout`, each
 * red in a 4-CPU shard run and green alone. Fixing each such bound where it failed was three rounds of the same defect. Here the bound has ONE place that
 * grows: the shard runner sets {@link BOUND_FACTOR_ENV} and every bound a spec takes from {@link bound} grows by it, capped at {@link BOUND_FACTOR_MAX}. A
 * bound a spec writes as a literal is refused by `db-specs-take-their-bounds-from-one-module.test.js`.
 *
 * ## What it does not do
 *
 * It scales a bound; it never states what the spec means. A bound that is the thing under test (the 250 ms wait of the late-event spec, a query's own
 * 1 000 ms deadline that the spec asserts the wait ends by) is an expectation, not a wait: it stays a literal in the spec's assertion and is not passed through
 * here (and its spec reads {@link BOUND_FACTOR_ENV} nowhere). The offline (non-db) tests keep their tight numbers: they never import this module.
 */

/** The environment variable the shard runner sets to the factor of this run (`testing/_init/run-standalone.mjs`). */
export const BOUND_FACTOR_ENV = 'YTHRIL_TEST_DB_BOUND_FACTOR';
/** The least and the most a bound grows: a run that needs more than twice the time is slow for a reason a longer wait hides. */
export const BOUND_FACTOR_MIN = 1;
export const BOUND_FACTOR_MAX = 2;

/**
 * The factor `env` names: 1 when unset, otherwise its number between {@link BOUND_FACTOR_MIN} and {@link BOUND_FACTOR_MAX}. A value that is no number, or is
 * outside them, throws: a typo that quietly left a run at 1 (or at 50) would read as a flaky spec.
 */
export function boundFactor(env = process.env) {
  const raw = env[BOUND_FACTOR_ENV];
  if (raw === undefined || raw === '') return BOUND_FACTOR_MIN;
  const factor = Number(raw);
  if (!Number.isFinite(factor) || factor < BOUND_FACTOR_MIN || factor > BOUND_FACTOR_MAX) {
    throw new Error(`${BOUND_FACTOR_ENV}=${raw} is not a number from ${BOUND_FACTOR_MIN} to ${BOUND_FACTOR_MAX}`);
  }
  return factor;
}

/** The factor the shard runner gives the files it runs several at a time beside each other (`testing/_init/run-standalone.mjs`): the most a bound may grow. */
export const SHARD_BOUND_FACTOR = BOUND_FACTOR_MAX;

/**
 * Whether this file runs among others on one Mongo and one CPU budget (a shard of the runner) rather than alone: the runner gave it a factor above 1. A
 * measurement of the engine's speed (a share of draws the fast path answers) is printed there and bounded only where the file runs alone: the other files'
 * load is in it (Q-961 rule C; user doc 04j promises the same answer either way, not the fast path's share).
 */
export function runsBesideOtherFiles(env = process.env) {
  return boundFactor(env) > BOUND_FACTOR_MIN;
}

/** `ms`, grown by this run's factor and rounded up to a whole millisecond. */
export function bound(ms, env = process.env) {
  if (!Number.isFinite(ms) || ms < 0) throw new Error(`a time bound is a number of milliseconds from 0, got ${ms}`);
  return Math.ceil(ms * boundFactor(env));
}

/**
 * The bounds of the `-db` specs, by the wait they end, each in milliseconds at factor 1. A spec takes one from here (or from `bound(...)` for a one-off it
 * names in its own constant), never a number of its own.
 */
export const DB_BOUNDS = Object.freeze({
  /** A first verdict or a barrier command reaching its hold (`raceDeadline(barrier.reached, ...)`). */
  barrierReached: bound(30_000),
  /** A write the spec holds for a while, plus the time it takes to end once released. */
  heldWriteSettles: bound(2_500),
  /** How long, after a stalled write was released, its landing is waited for (`_write-landing-experiment.mjs`). */
  landingSettle: bound(3_000),
  /** A SPARQL query's own time limit (`sparql.timeoutMs`) where the spec is not about that limit. */
  queryTimeout: bound(30_000),
  /** A query's short time limit where the spec waits on a catch-up of a quarter of it (a second at 4 000 ms) and is not about the limit itself. */
  shortQueryTimeout: bound(4_000),
  /** A fold of the star snapshot swapping in after the batch that starts it. */
  foldSwapped: bound(60_000),
  /** A writer's write being acknowledged. */
  ackWait: bound(30_000),
  /** The stream certifying a time read now, beside another database's writes. */
  certified: bound(2_000),
  /** An overlay or snapshot becoming current. */
  snapshotCurrent: bound(30_000),
});
