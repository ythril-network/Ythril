/**
 * A position clock that is read again rises to what is stored now, and never goes back.
 *
 * ## The rule (`rereadPositionClocks`, `util/position-clock.ts`)
 *
 * A clock is read once per space and process, from the highest position that is stored or that a member confirmed. A rename, a restore and a config.json
 * that another hand wrote put other ones in their place, so the clock is read again before the next stamp. It goes on above both: above what stands now,
 * and above everything it handed out, because a member may have read that far. After a rename, the clock of the other id counts too.
 *
 * Every case holds the wall clock at one instant behind the stored positions, so only the read and the clock decide. No database.
 *
 * Run: node --test testing/standalone/a-position-clock-read-again-only-rises.test.js   (requires a prior build of server/)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { waitFor } from '../_shared/wait-for.mjs';

const clockModule = await import('../../server/dist/util/position-clock.js');
const { createPositionStream, withPositionHeld, rereadPositionClocks } = clockModule;

const NOW = Date.parse('2026-09-01T00:00:00.000Z');
const later = (ms) => new Date(NOW + ms).toISOString();

describe('a position clock that is read again only rises', () => {
  /** A stream whose store says `stored[space]`, in milliseconds after the held wall clock. */
  function streamOver(stored, seed = async (space) => (stored[space] === undefined ? 0 : NOW + stored[space])) {
    const reads = [];
    const stream = createPositionStream({ name: 'read-again-test', unit: 'milliseconds', now: () => NOW, seed: async (space) => { reads.push(space); return seed(space); } });
    const stamp = (space) => withPositionHeld(stream, space, async (at) => at, 'read-again.test');
    return { stream, stamp, reads };
  }

  it('it goes above a higher position that stands there now', async () => {
    const stored = { a: 10 };
    const { stamp } = streamOver(stored);
    assert.equal(await stamp('a'), later(11));
    stored.a = 500;
    assert.equal(await stamp('a'), later(12), 'fixture: the clock is read at every stamp');
    rereadPositionClocks('a');
    assert.equal(await stamp('a'), later(501));
  });

  it('it stays above what it handed out when a lower position stands there now', async () => {
    const stored = { b: 500 };
    const { stamp } = streamOver(stored);
    assert.equal(await stamp('b'), later(501));
    stored.b = 10;
    rereadPositionClocks('b');
    assert.equal(await stamp('b'), later(502), 'a member may have read up to the last position that was handed out');
  });

  it('after a rename it goes above the clock of the other id, and above its own from before', async () => {
    const { stamp } = streamOver({ one: 300, two: 700 });
    assert.deepEqual([await stamp('one'), await stamp('two')], [later(301), later(701)]);
    rereadPositionClocks('one', 'two');
    assert.equal(await stamp('one'), later(702));
    const fresh = streamOver({ old: 300 });
    assert.equal(await fresh.stamp('old'), later(301));
    rereadPositionClocks('new', 'old');
    assert.equal(await fresh.stamp('new'), later(302), 'an id that no clock had goes on from the one it was carried from');
  });

  it('a clock that no write asked for yet is not read for it', async () => {
    const { stamp, reads } = streamOver({ c: 5 });
    rereadPositionClocks('c');
    assert.deepEqual(reads, []);
    assert.equal(await stamp('c'), later(6));
    assert.deepEqual(reads, ['c']);
  });

  it('a read that fails forgets nothing: the next one still goes above what was handed out', async () => {
    let answer = async () => NOW + 500;
    const { stamp } = streamOver({}, () => answer());
    assert.equal(await stamp('d'), later(501));
    rereadPositionClocks('d');
    answer = async () => { throw new Error('the store does not answer'); };
    await assert.rejects(stamp('d'));
    answer = async () => 0;
    assert.equal(await stamp('d'), later(502));
  });

  it('asked again while the read is still out, it counts that read too, and two writes never get one position', async () => {
    let release;
    let answer = async () => NOW + 100;
    const { stamp } = streamOver({}, () => answer());
    assert.equal(await stamp('e'), later(101));
    rereadPositionClocks('e');
    answer = () => new Promise(resolve => { release = () => resolve(NOW + 900); });
    const during = stamp('e');
    await waitFor(() => release !== undefined, 5_000, 5, 'the clock was not read again');
    answer = async () => 0;
    rereadPositionClocks('e');
    const after = stamp('e');
    release();
    const got = [await during, await after].sort();
    assert.deepEqual(got, [later(901), later(902)]);
  });
});
