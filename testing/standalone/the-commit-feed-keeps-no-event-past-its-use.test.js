/**
 * The commit feed of a process's change stream keeps no event past its use and passes no read it cannot vouch for (Q-961 S15;
 * `server/src/rdf/triple-index/commit-feed.ts`; it restates what `an-in-flight-ledger-keeps-no-write-past-its-space-or-another-spaces-barrier-db` guarded
 * for the ledger: memory bounded per space, nothing left of a deleted space, nothing kept once applied).
 *
 * ## The rules
 *
 *  1. **Nothing kept once applied.** Events at or below an applied time are dropped, and the space has no work for the follower.
 *  2. **Nothing left of a deleted space.** `forget` drops the space's events, and a later read of it is no "quiet" read unless the feed knows every event after
 *     the applied time (the feed knows from the time of the last event it dropped).
 *  3. **A bound per space.** Past `FEED_EVENTS_MAX` events of one space the feed drops them and says it no longer knows them: the follower reads the space's
 *     history again (`changedBetween` answers `null`), and no read passes as quiet over the gap.
 *  4. **A quiet read needs all three.** The stream certified the read time, the feed knows every event after the applied time, and none of them is at or below
 *     the read time; an event above the read time does not stop it.
 *  5. **A batch ends one tick below the position.** `certifiedBelow(P)` is `P - 1`: no batch ends inside the commit time at the stream's position.
 *  6. **A space does not hold another's events.** A read of one space is quiet while another's events stand.
 *
 * Needs `npm run build:server`.
 *
 * Run: node --test testing/standalone/the-commit-feed-keeps-no-event-past-its-use.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CommitFeed, FEED_EVENTS_MAX, certifiedBelow } from '../../server/dist/rdf/triple-index/commit-feed.js';

describe('the commit feed keeps no event past its use and passes no read it cannot vouch for', () => {
  it('(1) events at or below an applied time are dropped and the space has no work left', () => {
    const feed = new CommitFeed(0n);
    for (let t = 1n; t <= 5n; t++) feed.noteEvent('s', t, `entity:e${t}`);
    assert.equal(feed.oldestPending('s'), 1n);
    feed.applied('s', 3n);
    assert.equal(feed.oldestPending('s'), 4n, 'the events after the applied time stay');
    assert.deepEqual(feed.changedBetween('s', 3n, 10n), ['entity:e4', 'entity:e5']);
    feed.applied('s', 5n);
    assert.equal(feed.oldestPending('s'), null);
    assert.deepEqual(feed.spacesWithEvents(), [], 'no space has work');
  });

  it('(2) a deleted space leaves no event, and no read of it is quiet over the events it lost', () => {
    const feed = new CommitFeed(0n);
    feed.noteEvent('gone', 4n, 'entity:a');
    feed.noteEvent('gone', 6n, 'entity:b');
    feed.noteEvent('kept', 5n, 'entity:c');
    feed.forget('gone');
    assert.deepEqual(feed.spacesWithEvents(), ['kept']);
    assert.equal(feed.changedBetween('gone', 0n, 10n), null, 'the feed no longer knows the events at or below the last one it dropped');
    assert.equal(feed.quietBetween('gone', 0n, 9n, 9n), false, 'a space applied below the dropped events is not read quiet');
    assert.equal(feed.quietBetween('gone', 6n, 9n, 9n), true, 'a space applied at the last dropped event is quiet again');
  });

  it(`(3) past ${FEED_EVENTS_MAX} events of one space the feed drops them and the follower reads the history again`, () => {
    const feed = new CommitFeed(0n);
    for (let n = 1; n <= FEED_EVENTS_MAX + 1; n++) feed.noteEvent('big', BigInt(n), `entity:e${n % 7}`);
    assert.deepEqual(feed.spacesWithEvents(), [], 'the space keeps no event');
    assert.equal(feed.changedBetween('big', 0n, BigInt(FEED_EVENTS_MAX + 5)), null, 'the feed says it does not know them');
    assert.equal(feed.quietBetween('big', 0n, BigInt(FEED_EVENTS_MAX + 5), BigInt(FEED_EVENTS_MAX + 5)), false, 'no read passes as quiet over the gap');
    // Another space is not held to its bound.
    feed.noteEvent('small', 3n, 'entity:x');
    assert.deepEqual(feed.changedBetween('small', 0n, 9n), ['entity:x']);
  });

  it('(4) a quiet read needs a certified read time, a feed that knows every event after the applied time, and no event in (applied, read]', () => {
    const feed = new CommitFeed(10n);
    // Started after 10: it knows every event after 10 only.
    assert.equal(feed.quietBetween('s', 4n, 12n, 12n), false, 'an applied time below where the feed knows from is a gap');
    assert.equal(feed.quietBetween('s', 10n, 12n, 12n), true, 'nothing after 10 and the stream certified 12: quiet');
    assert.equal(feed.quietBetween('s', 10n, 12n, 11n), false, 'the stream has not certified the read time');
    feed.noteEvent('s', 11n, 'entity:a');
    assert.equal(feed.quietBetween('s', 10n, 12n, 12n), false, 'an event in (applied, read]');
    feed.noteEvent('s', 13n, 'entity:b');
    feed.applied('s', 11n);
    assert.equal(feed.quietBetween('s', 11n, 12n, 12n), true, 'an event above the read time does not stop it');
    assert.equal(feed.quietBetween('s', 14n, 12n, 0n), true, 'an index applied at or after the read time holds every write acknowledged before it');
  });

  it('(5) a batch ends one tick below the stream\'s position, never inside the commit time the position stands at', () => {
    assert.equal(certifiedBelow(100n), 99n);
    assert.equal(certifiedBelow(1n), 0n);
    assert.equal(certifiedBelow(0n), 0n);
  });

  it('(6) another space\'s events do not stop a read of this one', () => {
    const feed = new CommitFeed(0n);
    feed.noteEvent('busy', 5n, 'entity:a');
    assert.equal(feed.quietBetween('idle', 0n, 9n, 9n), true);
    assert.equal(feed.quietBetween('busy', 0n, 9n, 9n), false);
  });

  it('(7) a drop or a rename of a space\'s collections forgets its events and says the feed knows nothing before it', () => {
    const feed = new CommitFeed(0n);
    feed.noteEvent('s', 3n, 'entity:a');
    feed.noteEvent('s', 8n, 'entity:b');
    feed.forgetUpTo('s', 5n);
    assert.equal(feed.changedBetween('s', 2n, 9n), null, 'an applied time below the drop is a gap');
    assert.deepEqual(feed.changedBetween('s', 5n, 9n), ['entity:b'], 'the events after the drop stay');
  });
});
