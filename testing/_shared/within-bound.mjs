/**
 * Hold a synchronous unit to a time bound, and give a unit that missed it one more run before it is a finding.
 *
 * ## What it prevents
 *
 * A test that holds each unit to a time bound ("a refused code answers in under 10 ms") failed on a loaded machine for a unit that only ran
 * slowly: 13.3 ms against 10 in one preflight, with nothing wrong in the unit. The gate was then distrusted, rerun by hand, or moved to CI
 * only (`pitfall-slow-load-reported-as-failure`). A missed bound and a thrown error are different things, and this tells them apart:
 *
 *  - a unit that throws is a finding at once, with its own error, and is never run again (another run cannot change what it says);
 *  - a unit that ran over the bound runs ONCE more, and passes when that run is within it; the retry is printed (`say`), so a unit that keeps
 *    needing one is seen and nothing is swallowed;
 *  - a unit that ran over the bound twice is a finding ({@link BoundMissed}), naming both times. One retry is the bound: a real stall fails twice,
 *    and a second retry would only hide a machine slower than the gate is meant to run on.
 *
 * The retry is made at once and from the same thread, which is the "alone" a synchronous unit can have: nothing of this file runs beside it.
 * The clock is a parameter so the planted cases of `a-unit-that-missed-a-time-bound-runs-once-more-and-says-so` are exact.
 */

/** A unit that ran over its bound both times. */
export class BoundMissed extends Error {}

/**
 * Run `unit`; when it takes more than `boundMs`, run it once more.
 *
 * @param {() => void} unit    the work, synchronous
 * @param {number} boundMs     the time the unit is held to
 * @param {{ label: string, now?: () => number, say?: (line: string) => void }} opts
 *   `label` names the unit in what is printed and thrown; `now` is the clock in ms; `say` prints a line (a retry).
 * @returns {{ ms: number, retried: boolean }}  the time of the run that was within the bound, and whether it was the second
 * @throws {BoundMissed} both runs took more than the bound; whatever `unit` throws, at once
 */
export function withinBound(unit, boundMs, { label, now = () => performance.now(), say = (line) => console.log(line) }) {
  const time = () => { const t = now(); unit(); return now() - t; };
  const first = time();
  if (first <= boundMs) return { ms: first, retried: false };
  const second = time();
  // One line per retry, said whatever the second run did, so a unit that keeps needing one is seen.
  say(`${label}: took ${first.toFixed(1)} ms, over the ${boundMs} ms bound; run once more it took ${second.toFixed(1)} ms`);
  if (second <= boundMs) return { ms: second, retried: true };
  throw new BoundMissed(`${label}: took ${first.toFixed(1)} ms and then ${second.toFixed(1)} ms, over the ${boundMs} ms bound both times (tried twice)`);
}
