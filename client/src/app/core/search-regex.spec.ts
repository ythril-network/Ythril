/**
 * A search text as a regular expression (bundle-431, Q-1056; design 10.1, 10.10): the one guard every regex search compiles through.
 *
 * Each case is one refusal over every shape it names, or the acceptance of a safe pattern:
 * - an empty or blank text is refused as `empty` (a search for everything is no search);
 * - a pattern that does not compile is `invalid`;
 * - a quantified group, a backreference, a lookahead or lookbehind, and more than three unbounded quantifiers are `unsafe`, as are the two lens
 *   timings `([a-z]+d?)+$` (13.3 s) and `(.*a){12}$` (6.7 s);
 * - past 200 characters is `long`;
 * - a safe pattern compiles with the flags `i` and `u` and matches as they say.
 */
import { describe, expect, it } from 'vitest';
import { searchRegexOf, type SearchRefusal } from './search-regex';

const refusalOf = (q: string): SearchRefusal | null => { const r = searchRegexOf(q); return 'refused' in r ? r.refused : null; };
const reOf = (q: string): RegExp => { const r = searchRegexOf(q); if (!('re' in r)) throw new Error(`refused: ${q} (${r.refused})`); return r.re; };
/** The longest text the guard compiles. */
const MOST_CHARS = 200;

describe('searchRegexOf refuses', () => {
  it('an empty or blank text as empty', () => {
    for (const q of ['', ' ', '   ', '\t', '\n ']) expect(refusalOf(q), JSON.stringify(q)).toBe('empty');
  });

  it('a pattern that does not compile as invalid', () => {
    for (const q of ['[', 'a(', 'a)', '+a', '\\', 'a{2,1}', '[z-a]']) expect(refusalOf(q), q).toBe('invalid');
  });

  it('a quantified group as unsafe, whatever the quantifier', () => {
    for (const q of ['(a+)+', '(ab)*', '(ab)?', '(x){2}', '(x){2,}', '(?:ab)+', '(a|b)*c', '([a-z]+d?)+$']) expect(refusalOf(q), q).toBe('unsafe');
  });

  it('a backreference, a lookahead and a lookbehind as unsafe', () => {
    for (const q of ['(a)\\1', '(?<n>a)\\k<n>', 'a(?=b)', 'a(?!b)', '(?<=a)b', '(?<!a)b']) expect(refusalOf(q), q).toBe('unsafe');
  });

  it('more than three unbounded quantifiers as unsafe, and three as safe', () => {
    for (const q of ['a*b*c*d*', 'a+b+c+d+', 'a*b+c{2,}d*', '.*a.*b.*c.*']) expect(refusalOf(q), q).toBe('unsafe');
    for (const q of ['a*b*c*', 'a+b{2,}c*', 'a*b?c?']) expect(refusalOf(q), q).toBeNull();
  });

  it('a pattern of optional or ranged runs as unsafe, as one of `*` is: `.?` thirty times and a ranged `.` twelve times, then a failing `!`', () => {
    expect(refusalOf(`${'.?'.repeat(30)}!`)).toBe('unsafe');
    expect(refusalOf(`${'.{1,30}'.repeat(12)}!`)).toBe('unsafe');
    // each of the four counts the same: `?`, `{n,m}` with m over n, `{n,}`, `*`
    for (const q of ['a?b?c?d?', 'a{1,2}b{1,3}c{2,9}d{1,5}', 'a?b{2,4}c{1,}d*']) expect(refusalOf(q), q).toBe('unsafe');
  });

  it('what is no varying run as safe: `(?:` and `(?<n>` openings, a lazy marker, a fixed count, `{n,n}`, and a lone `?` in a pattern', () => {
    for (const q of ['a?b', '(?:a)(?:b)(?:c)(?:d)(?:e)', '(?<a>x)(?<b>y)(?<c>z)(?<d>w)', 'a+?b+?c+?', 'a{3}b{3}c{3}d{3}e{3}', 'a{2,2}b{2,2}c{2,2}d{2,2}', 'a??b??c??'])
      expect(refusalOf(q), q).toBeNull();
    expect(reOf('colou?r').test('Color')).toBe(true);
  });

  it('the two patterns the lens timed as unsafe: ([a-z]+d?)+$ and (.*a){12}$', () => {
    expect(refusalOf('([a-z]+d?)+$')).toBe('unsafe');
    expect(refusalOf('(.*a){12}$')).toBe('unsafe');
  });

  it('a text past 200 characters as long, and one of 200 compiles', () => {
    expect(refusalOf('a'.repeat(MOST_CHARS + 1))).toBe('long');
    expect(refusalOf('a'.repeat(MOST_CHARS))).toBeNull();
  });
});

describe('searchRegexOf compiles', () => {
  it('a safe pattern case-insensitively with the u flag', () => {
    const re = reOf('^phase');
    expect(re.flags).toContain('i');
    expect(re.flags).toContain('u');
    expect(re.test('PHASE-gate')).toBe(true);
    expect(re.test('a phase')).toBe(false);
    // with the u flag a character class reads code points: one emoji is one character
    expect(reOf('^.$').test('\u{1F600}')).toBe(true);
  });

  it('a group with no quantifier, an alternation and an escaped bracket followed by a quantifier', () => {
    for (const q of ['a(b|c)d', 'gate|phase', '\\(a+\\)+', 'work-item', '[a-z]+-item']) expect(refusalOf(q), q).toBeNull();
    expect(reOf('gate|phase').test('Phase')).toBe(true);
    expect(reOf('\\(a+\\)+').test('(aa))')).toBe(true);
  });
});
