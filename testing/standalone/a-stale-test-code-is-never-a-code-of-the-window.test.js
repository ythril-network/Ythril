/**
 * A test's stale code is no code of the server's window, and its ancient code none of the stale span, also where two codes of one secret are equal.
 *
 * ## What it prevents
 *
 * A code has six digits, so two steps of one secret show the same one about three times in a million. `staleCode` and `ancientCode` threw then
 * ("run again"), and a whole run was red without a defect. They take another step of their own span instead, as `wrongCode` does.
 *
 * The three instants are found by a search over the steps of this secret. Each case checks first that the codes are equal there.
 *
 * Run: node --test testing/standalone/a-stale-test-code-is-never-a-code-of-the-window.test.js
 */
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { ancientCode, staleCode, totpAt, STEP_SECONDS } from '../_shared/totp-codes.mjs';

const SECRET = 'JBSWY3DPEHPK3PXP';
const realNow = Date.now;

/** Sets the clock to the middle of the step that begins at `iso`, and answers the code of the step `offset` steps from it. */
function clockAt(iso) {
  const t = Date.parse(iso) + STEP_SECONDS * 500;
  Date.now = () => t;
  return (offset) => totpAt(SECRET, Math.floor(t / 1000) + offset * STEP_SECONDS);
}

describe('a test code that meets a nearer step is taken from another step of its own span', () => {
  afterEach(() => { Date.now = realNow; });

  it('stale, the default step: the next step back', () => {
    const code = clockAt('2027-01-12T04:19:30.000Z');
    const inWindow = [-1, 0, 1].map(code);
    assert.ok(inWindow.includes(code(-10)), 'fixture: ten steps back shows no code of the window at this instant');

    const stale = staleCode(SECRET);
    assert.equal(stale, code(-11));
    assert.ok(!inWindow.includes(stale), 'the stale code is a code of the window');
  });

  it('stale, the last step of the span: a nearer step, because one further back is not stale any more', () => {
    const code = clockAt('2027-02-20T17:52:30.000Z');
    const inWindow = [-1, 0, 1].map(code);
    assert.ok(inWindow.includes(code(-29)), 'fixture: 29 steps back shows no code of the window at this instant');

    const stale = staleCode(SECRET, 29);
    assert.equal(stale, code(-28));
    assert.ok(!inWindow.includes(stale), 'the stale code is a code of the window');
  });

  it('ancient: the next step back', () => {
    const code = clockAt('2027-01-03T22:02:00.000Z');
    const nearer = Array.from({ length: 33 }, (_, i) => code(i - 31));
    assert.ok(nearer.includes(code(-40)), 'fixture: 40 steps back shows no nearer code at this instant');

    const ancient = ancientCode(SECRET);
    assert.equal(ancient, code(-41));
    assert.ok(!nearer.includes(ancient), 'the ancient code is a code of the stale span or of the window');
  });
});
