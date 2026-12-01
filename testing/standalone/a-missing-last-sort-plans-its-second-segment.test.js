/**
 * The two-segment read an ascending sort makes (records holding the key, then records without it) plans its second segment in one pure
 * function, and spends one deadline across its reads (Q-997).
 *
 * ## What it prevents
 *
 * The skip arithmetic sat inline in `queryBrain`, where only a database test could reach it, and each of the reads (the first segment, the
 * count of it, the second segment) took a full `maxTimeMS`, so one call could spend three times what its caller allowed. `planSecondSegment`
 * and `remainingMs` (`brain/query.ts`) are the two decisions as functions, tested over every row of their tables: a page that ends inside
 * the first segment, one that ends exactly at its end, one that begins past it, and one that begins inside it and runs on.
 *
 * Run: npm run build:server && node --test testing/standalone/a-missing-last-sort-plans-its-second-segment.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const query = await import('../../server/dist/brain/query.js');

describe('the second segment of a missing-last sort is planned from what the first gave', () => {
  const plan = (p) => query.planSecondSegment(p);

  it('a full page from the first segment needs no second', () => {
    assert.equal(plan({ skip: 0, take: 3, taken: 3 }), undefined);
    assert.equal(plan({ skip: 4, take: 2, taken: 2 }), undefined);
  });

  it('a short page that began inside the first segment skips nothing of the second and takes what is left of the limit', () => {
    assert.deepEqual(plan({ skip: 0, take: 5, taken: 3 }), { skip: 0, take: 2 });
    assert.deepEqual(plan({ skip: 2, take: 5, taken: 1 }), { skip: 0, take: 4 });
  });

  it('a page that began past the first segment skips what is left of the skip after the rows that hold the key', () => {
    assert.equal(query.secondSegmentNeedsCount({ skip: 7, taken: 0 }), true);
    assert.deepEqual(plan({ skip: 7, take: 2, taken: 0, present: 4 }), { skip: 3, take: 2 });
    assert.deepEqual(plan({ skip: 4, take: 2, taken: 0, present: 4 }), { skip: 0, take: 2 }, 'a skip that ends exactly at the boundary');
    assert.deepEqual(plan({ skip: 9, take: 1, taken: 0, present: 9 }), { skip: 0, take: 1 });
  });

  it('the count is asked for only by the one page that needs it', () => {
    assert.equal(query.secondSegmentNeedsCount({ skip: 0, taken: 0 }), false, 'a first page of an empty first segment');
    assert.equal(query.secondSegmentNeedsCount({ skip: 3, taken: 1 }), false, 'a page that began inside the first segment');
    assert.equal(query.secondSegmentNeedsCount({ skip: 3, taken: 0 }), true);
  });
});

describe('the reads of one call share its deadline', () => {
  it('what is left is the budget less the time spent, at least 1 ms, never the full budget again', () => {
    assert.equal(query.remainingMs(1_000, 5_000, 3_000), 3_000);
    assert.equal(query.remainingMs(1_000, 5_000, 1_000), 5_000);
    assert.equal(query.remainingMs(1_000, 5_000, 6_000), 1, 'a spent deadline is 1 ms, never 0 (the store reads 0 as no bound)');
    assert.equal(query.remainingMs(1_000, 5_000, 9_000), 1);
  });
});
