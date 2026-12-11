/**
 * A commit feed that forgot a space's events still knows it lost them, however often it forgets (Q-961 S15 fix round 3, second barrier review F3;
 * `server/src/rdf/triple-index/commit-feed.ts` `CommitFeed.forget`, called by `follow.ts` for a space with no form and by the stream's wakes).
 *
 * ## The rule (ticket Q-961)
 *
 * Every acknowledged write is in every answer. A feed that holds no event of a space says "nothing changed" only when it knows it holds every event after the
 * time asked from (`knownFrom`). `forget` drops the events a space holds; the time after which the list is whole must then stand at the last event dropped, and
 * a second `forget` on the empty list must not put it back: on 0ae31e954 the entry was deleted and the next `of()` started from the feed's first time again, so
 * `changedBetween(A, S)` answered `[]` over two acknowledged writes, the applied time moved past them and the follower's journal was cleared: two writes lost
 * from the index for good.
 *
 * ## The cases
 *
 * 1. Two events, `forget`, `forget` again (the row wake, then the marker-end wake): a range that starts before the events is a gap (`null`, the follower
 *    replays), and no read time at or after them is quiet.
 * 2. A space the feed never held an event of, forgotten: its knownFrom is where it was (a range after the feed's start is still whole, `[]`).
 * 3. The control: a space with events and no `forget` answers its keys.
 *
 * Run: npm run build:server, then
 *      node --test testing/standalone/the-commit-feed-keeps-what-it-lost-when-it-forgets-a-space.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const { CommitFeed } = await import('../../server/dist/rdf/triple-index/commit-feed.js');

describe('a commit feed that forgot a space still knows it lost the events', () => {
  it('(1) forget twice: a range from before the lost events is a gap, never an empty answer', () => {
    const feed = new CommitFeed(10n);
    feed.noteEvent('sp', 20n, 'entity:a');
    feed.noteEvent('sp', 21n, 'entity:b');
    feed.forget('sp');
    assert.equal(feed.changedBetween('sp', 15n, 30n), null, 'after the first forget the range from 15 is a gap');
    feed.forget('sp');
    assert.equal(feed.changedBetween('sp', 15n, 30n), null, 'after the second forget (no event held) the range from 15 is still a gap');
    assert.equal(feed.quietBetween('sp', 15n, 25n, 30n), false, 'no read time over the lost events is quiet');
  });

  it('(2) a space with no event ever, forgotten: the feed is as whole as before', () => {
    const feed = new CommitFeed(10n);
    feed.forget('sp');
    feed.forget('sp');
    assert.deepEqual(feed.changedBetween('sp', 10n, 30n), [], 'nothing was lost, so nothing changed in the range after the feed started');
  });

  it('(3) control: without a forget the feed answers the keys of its events', () => {
    const feed = new CommitFeed(10n);
    feed.noteEvent('sp', 20n, 'entity:a');
    feed.noteEvent('sp', 21n, 'entity:b');
    assert.deepEqual(feed.changedBetween('sp', 15n, 30n), ['entity:a', 'entity:b']);
  });
});
