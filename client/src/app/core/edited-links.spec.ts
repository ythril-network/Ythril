/**
 * What a save sends for one link list (Q-1065): the stored list with the reader's own changes made to it.
 *
 * One link at a time, over every combination of "was in the form when it opened", "is in the form now", "is stored now" and "an
 * earlier save without an answer changed it". The outcome of each row is written by hand.
 */
import { describe, it, expect } from 'vitest';
import { mergedLinks } from './edited-links';

describe('mergedLinks', () => {
  it.each([
    // opened, now, stored, touched -> sent
    [false, false, true, false, true, 'linked meanwhile by somebody else, never seen: stays'],
    [true, true, true, false, true, 'left alone: stays'],
    [true, true, false, false, false, 'left alone and detached meanwhile by somebody else: stays detached'],
    [true, false, true, false, false, 'taken off'],
    [true, false, false, false, false, 'taken off by both'],
    [false, true, false, false, true, 'added'],
    [false, true, true, false, true, 'added by both'],
    [true, true, false, true, true, 'taken off by a save without an answer, then put back'],
    [false, false, true, true, false, 'added by a save without an answer, then taken off again'],
    [true, false, true, true, false, 'taken off, and the save that said so before had no answer'],
  ])('opened %s, now %s, stored %s, changed by an unanswered save %s: sent %s (%s)', (opened, now, stored, touched, sent) => {
    const list = (has: boolean): string[] => (has ? ['id'] : []);
    expect(mergedLinks(list(now), list(opened), list(stored), new Set(list(touched)))).toEqual(list(sent));
  });

  it('keeps the stored order, puts what was added behind it, and names no link twice', () => {
    expect(mergedLinks(['c', 'new', 'a', 'new'], ['a', 'b', 'c'], ['a', 'b', 'other', 'c'])).toEqual(['a', 'other', 'c', 'new']);
  });

  it('a list nobody has read takes nothing away', () => {
    expect(mergedLinks(['new'], undefined, ['a', 'b'])).toEqual(['a', 'b', 'new']);
  });
});
