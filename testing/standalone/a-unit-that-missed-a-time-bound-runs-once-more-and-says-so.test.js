/**
 * A unit that missed a time bound runs once more before it is a finding, and the retry is printed (bundle-29 review, finding 7).
 *
 * ## The rule (`pitfall-slow-load-reported-as-failure`)
 *
 * A test that holds each unit to a time bound ("a refused code answers in under 10 ms") failed on a loaded machine for a unit that only
 * ran slowly (13.3 ms against 10 in one preflight), so the gate was distrusted and rerun by hand. A missed bound and a thrown error are
 * told apart by `withinBound` (`testing/_shared/within-bound.mjs`), which the timing tests call instead of holding the bound themselves:
 *
 *  1. a unit within the bound runs once, and nothing is printed;
 *  2. a unit that misses the bound runs once more, and passes when the second run is within it: the retry is printed with both times;
 *  3. a unit that misses it twice fails, naming both times and that it was tried twice;
 *  4. a unit that throws fails at once, with its own error, and is never run again.
 *
 * The clock is a parameter, so the planted cases are exact and wait for nothing.
 *
 * ## Seen red
 *
 * On 651b6f635 the helper does not exist: the import fails.
 *
 * Run: node --test testing/standalone/a-unit-that-missed-a-time-bound-runs-once-more-and-says-so.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withinBound, BoundMissed } from '../_shared/within-bound.mjs';

/** A clock the planted unit moves: each call of the unit takes the next of `durations` on it. */
function planted(durations, { throwOn } = {}) {
  let t = 0; let calls = 0;
  const said = [];
  const unit = () => {
    const i = calls++;
    if (i === throwOn) throw new RangeError('the unit threw');
    t += durations[Math.min(i, durations.length - 1)];
  };
  return { unit, now: () => t, say: (line) => said.push(line), said, calls: () => calls };
}

describe('a unit that missed a time bound runs once more and says so', () => {
  it('a unit within the bound runs once and prints nothing', () => {
    const p = planted([4]);
    const r = withinBound(p.unit, 10, { label: 'fast', now: p.now, say: p.say });
    assert.equal(p.calls(), 1);
    assert.deepEqual(p.said, []);
    assert.equal(r.retried, false);
  });

  it('a slow unit passes on its retry, and the retry is printed with both times', () => {
    const p = planted([13.3, 4]);
    const r = withinBound(p.unit, 10, { label: 'slow once', now: p.now, say: p.say });
    assert.equal(p.calls(), 2);
    assert.equal(r.retried, true);
    assert.equal(p.said.length, 1, 'the retry was not printed exactly once');
    assert.match(p.said[0], /slow once/);
    assert.match(p.said[0], /13\.3/);
    assert.match(p.said[0], /4\.0/);
  });

  it('a unit that is slow twice fails after two tries, naming both times', () => {
    const p = planted([13.3, 12.1]);
    assert.throws(() => withinBound(p.unit, 10, { label: 'hangs', now: p.now, say: p.say }),
      (err) => err instanceof BoundMissed && /hangs/.test(err.message) && /twice/.test(err.message) && /13\.3/.test(err.message) && /12\.1/.test(err.message));
    assert.equal(p.calls(), 2, 'a third run hid a machine slower than the gate is meant for');
    assert.equal(p.said.length, 1, 'the first miss was not printed');
  });

  it('a unit that throws fails at once with its own error and is not run again', () => {
    const p = planted([1], { throwOn: 0 });
    assert.throws(() => withinBound(p.unit, 10, { label: 'throws', now: p.now, say: p.say }), RangeError);
    assert.equal(p.calls(), 1);
    assert.deepEqual(p.said, []);
  });

  it('a unit that throws on its retry fails with that error', () => {
    const p = planted([13.3], { throwOn: 1 });
    assert.throws(() => withinBound(p.unit, 10, { label: 'throws late', now: p.now, say: p.say }), RangeError);
    assert.equal(p.calls(), 2);
  });
});
