/**
 * The follower's end time is cut back below every open write by one pure function (Q-961 S15 fix round 6b, finding C4;
 * `server/src/rdf/triple-index/open-writes.ts` `cutBelowOpenWrites`, called by `timeWithNoWriteOpen`).
 *
 * ## The rule (ticket Q-961)
 *
 * The index stands at a time no write request is half done at. `timeWithNoWriteOpen` reads the markers from the store and removes the ones no run needs; what is
 * left is a question over plain data: given the markers, the time the stream certified (`upTo`) and the index's applied time (`floor`), which is the latest time at
 * or below `upTo` that no marker's span holds? A span holds a time when it began at or before it (`ts <= at`) and has not ended by it (open, or `ended > at`).
 *
 * ## Why a unit spec
 *
 * The question was answered inside a function that reads and deletes in the store, so every case needed a database and a clock. Asked of data, each case is a line.
 *
 * ## The cases
 *
 * 1. no marker: the time itself (control: a cut that always cut would pass every other case here for nothing).
 * 2. an open marker at or below the time cuts it to one tick below its `ts`; a marker that began after the time holds nothing.
 * 3. an ended marker holds the times before its end and none at or after it.
 * 4. a cut time inside another marker's span is cut again, until no span holds it.
 * 5. a cut that reaches the floor answers the floor, and so does a run with nothing above the floor.
 * 6. a chain of cuts that does not end (the cut count is bounded) gives up at the floor; a short chain is followed to its end.
 * 7. a marker with no `ts` was never written whole and holds nothing.
 *
 * Run: npm run build:server, then
 *      node --test testing/standalone/the-time-cut-below-the-open-writes-is-a-pure-function.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { cutBelowOpenWrites } from '../../server/dist/rdf/triple-index/open-writes.js';

const open = (id, ts) => ({ id, ts: BigInt(ts), renewed: null, ended: null });
const ended = (id, ts, end) => ({ id, ts: BigInt(ts), renewed: null, ended: BigInt(end) });
const cut = (markers, upTo, floor) => cutBelowOpenWrites(markers, BigInt(upTo), BigInt(floor));

describe('the time cut below the open writes is a pure function of the markers', () => {
  it('(1) with no marker the time stands (control)', () => {
    assert.deepEqual(cut([], 500, 100), { at: 500n, cutBy: [] });
  });

  it('(2) an open marker at or below the time cuts it to one below its ts; a later marker holds nothing', () => {
    assert.deepEqual(cut([open('a', 300)], 500, 100), { at: 299n, cutBy: ['a'] });
    assert.deepEqual(cut([open('a', 500)], 500, 100), { at: 499n, cutBy: ['a'] });
    assert.deepEqual(cut([open('late', 501)], 500, 100), { at: 500n, cutBy: [] });
  });

  it('(3) an ended marker holds the times before its end and none at or after it', () => {
    assert.deepEqual(cut([ended('done', 300, 400)], 500, 100), { at: 500n, cutBy: [] });
    assert.deepEqual(cut([ended('done', 300, 501)], 500, 100), { at: 299n, cutBy: ['done'] });
    assert.deepEqual(cut([ended('done', 300, 500)], 500, 100), { at: 500n, cutBy: [] });
  });

  it('(4) a cut time inside another marker\'s span is cut again, and the cut names both', () => {
    // `a` is open from 100: 99 is the cut. `b` began at 50 and ended at 120, so it holds 99 too: 49.
    assert.deepEqual(cut([open('a', 100), ended('b', 50, 120)], 200, 10), { at: 49n, cutBy: ['a', 'b'] });
  });

  it('(5) a cut that reaches the floor answers the floor; so does a run with nothing above it', () => {
    assert.deepEqual(cut([open('a', 10)], 100, 20), { at: 20n, cutBy: ['a'] });
    assert.deepEqual(cut([open('a', 20)], 100, 20), { at: 20n, cutBy: ['a'] });
    assert.deepEqual(cut([], 20, 20), { at: 20n, cutBy: [] });
  });

  it('(6) a chain of cuts without an end gives up at the floor, and a short chain is followed to its end', () => {
    // m0 is open from 1000; each next marker began ten earlier and ended just after the previous one began, so it holds exactly the time the previous cut left.
    const chain = (length) => Array.from({ length }, (_, i) => (i === 0 ? open('m0', 1000) : ended(`m${i}`, 1000 - 10 * i, 1000 - 10 * (i - 1) + 5)));
    assert.deepEqual(cut(chain(3), 2000, 1), { at: 979n, cutBy: ['m0', 'm1', 'm2'] });
    const long = cut(chain(40), 2000, 1);
    assert.equal(long.at, 1n, 'a chain longer than the bound answers the floor');
    assert.ok(long.cutBy.length > 3, `the cut named the markers it met before it gave up: ${JSON.stringify(long.cutBy)}`);
  });

  it('(7) a marker with no ts holds nothing', () => {
    assert.deepEqual(cut([{ id: 'torn', ts: null, renewed: null, ended: null }], 500, 100), { at: 500n, cutBy: [] });
  });
});
