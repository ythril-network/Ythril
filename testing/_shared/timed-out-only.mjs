/**
 * Whether a `node --test` child's TAP output shows no failure but time-outs.
 *
 * ## What it prevents
 *
 * A standalone file that hit the test timeout while other runners loaded the machine failed the whole preflight stage with nothing wrong in
 * the code (b440: 3 `testTimeoutFailure` and 6 `cancelledByParent` in one log, no assertion failure). `runTestUnits` runs such a unit once more,
 * alone, and this is the one question it asks first: is a time-out ALL that failed? A unit that also has an assertion failure, a thrown error,
 * a load error or any failure type this does not know is never retried, since another run cannot change what it says: the allowed set is a
 * whitelist, so a new failure type of node's is a finding, not load.
 *
 * ## What counts
 *
 * Node's TAP reporter writes `failureType: '<type>'` in the YAML block of each failed test. A unit is time-out-only when it has at least one
 * `testTimeoutFailure` and every failure type it has is one of {@link TIMEOUT_ONLY_TYPES}: the time-out itself, `cancelledByParent` (the tests
 * a timed-out parent never finished) and `subtestsFailed` (a suite that reports its children's failures; the child that failed is in the
 * output too, and a non-time-out one is a type outside the set). Output with no recognisable failure type, such as the spec reporter's or an
 * exit with no TAP, is not time-out-only: the unit fails at once, which is what it did before the retry existed.
 */

/** The failure types a time-out brings with it. */
export const TIMEOUT_ONLY_TYPES = Object.freeze(['testTimeoutFailure', 'cancelledByParent', 'subtestsFailed']);

/** @param {string|Buffer} output a child's held stdout and stderr */
export function timedOutOnly(output) {
  // Fresh each call: a global regex keeps its position between uses.
  const types = [...String(output).matchAll(/^\s*failureType: '([^']*)'\s*$/gm)].map((m) => m[1]);
  return types.includes('testTimeoutFailure') && types.every((t) => TIMEOUT_ONLY_TYPES.includes(t));
}
