/**
 * The size of a pattern, read off its text, is never lower than what the regex engine makes of the pattern.
 *
 * ## Why the two are held together
 *
 * `patternParts` (`schema/src/rule-patterns.ts`) counts a pattern as if every count in it were written out, and the limits on a rule's patterns are asked of
 * that number. It reads the text by itself, so a form of the regex language it reads otherwise than the engine would make a limit say less than it does.
 * This file asks both about the same patterns: the forms where a reader goes wrong, by name, and patterns drawn from a fixed seed.
 *
 * Run: node --test testing/standalone/a-pattern-is-counted-with-its-counts-written-out.test.js
 * (requires a prior `npm run build` in schema/)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { RE2JS } from '@bufbuild/re2';
import { patternParts } from '../../schema/dist/internal.js';

/** The instructions of the program the engine builds for `pattern`. */
const instructionsOf = (pattern) => RE2JS.compile(pattern).re2Input.prog.numInst();

/** Forms in which something looks like a count and is none, or a count stands for more than it looks. */
const FORMS = {
  'an empty pattern': '',
  'a count inside a class': '[a{50}]',
  'a class that begins with its closing bracket': '[]{50}]{2}',
  'a class that is turned round and begins with its closing bracket': '[^]{50}]{2}',
  'a named class inside a class': '[[:alpha:]{50}]{3}',
  'an escaped bracket inside a class': '[\\]{50}]{3}',
  'a range inside a class that ends in an opening bracket before a colon': '[ -[:x](?:ab){30}[:]]',
  'the same range from an escaped character': '[\\x41-[:x](?:ab){30}[:]]',
  'the same range from a character by its octal number': '[\\101-[:x](?:ab){30}[:]]',
  'the same range after a class by its escape': '[\\d -[:x](?:ab){30}[:]]',
  'a class that begins with its closing bracket and holds the head of a group': '[](?<n](?:ab){30}>',
  'a named class before the head of a group inside the same class': '[[:alpha:](?<n](?:ab){30}>',
  'a class by its escape before a range from a hyphen to an opening bracket': '[\\d--[:x](?:ab){30}[:]]',
  'a range up to a character by its hexadecimal number, before the same range': '[ -\\x21--[:x](?:ab){30}[:]]',
  'a range up to a character by its octal number, before the same range': '[ -\\041--[:x](?:ab){30}[:]]',
  'a hyphen at the end of a class': '[a-](?:ab){30}[)-]',
  'an escaped brace': 'a\\{50}',
  'a character by its number': '\\x{41}{7}',
  'a character by its number, without braces': '\\x41{7}',
  'a class by its name': '\\p{Greek}{7}',
  'a class by one letter': '\\pL{7}',
  'text between \\Q and \\E': '\\Qa{50}(\\E{3}',
  'text after a \\Q that nothing ends': 'a{3}\\Qb{50}',
  'a count without a lower bound, which is text': 'a{,50}',
  'a count with a leading zero, which is text': 'a{050}',
  'a brace that begins nothing': 'a{b}{',
  'a count of nothing': '(ab){0}',
  'a count that begins at nothing': '(ab){0,9}',
  'a count without an upper bound': '(ab){9,}',
  'a count that begins at nothing and has no upper bound': '(ab){0,}',
  'a count on a group in a group': '((ab){5}c){7}',
  'a count on a star of a star': '((a*)*){9}',
  'a count on a group of optional parts': '(a?b?c?){9}',
  'a count that takes as little as it can': '(ab){2,9}?',
  'an empty group': '(){9}',
  'an empty group without a number': '(?:){9}',
  'an empty alternative at the begin': '(|ab){9}',
  'an empty alternative at the end': '(ab|){9}',
  'empty alternatives alone': '(||){9}',
  'an alternative of the whole pattern': 'a{5}|b{6}|',
  'a group with a name': '(?P<name>ab){9}',
  'a group without a number': '(?:ab){9}',
  'flags alone': '(?i)a{9}',
  'flags inside a group': '((?i)a){9}',
  'a group with flags': '(?i:ab){9}',
  'anchors': '(^a$\\b){9}',
  'characters outside the basic plane': '😀{9}(😀ä){3}',
};

/** What honest patterns come to, written out by hand. */
const HONEST = {
  '^[0-9]{4}-[0-9]{2}-[0-9]{2}$': 15,
  '^[a-z]{1,64}$': 134,
  '^.{1,1000}$': 2_006,
  '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$': 50,
};

describe('the size of a pattern read off its text', () => {
  for (const [name, pattern] of Object.entries(FORMS)) {
    it(`is not lower than the engine's for ${name}`, () => {
      const [read, built] = [patternParts(pattern), instructionsOf(pattern)];
      assert.ok(read >= built, `${pattern} has ${built} instructions and was counted as ${read}`);
    });
  }

  /** Draws one of a list, the same ones in every run. */
  const drawnFrom = (start) => {
    let seed = start;
    return (list) => { seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0; return list[Math.floor(seed / 4_294_967_296 * list.length)]; };
  };
  /** Asks both about `number` patterns of `draw`, and answers how many of them the engine takes. */
  const compare = (number, draw) => {
    let compared = 0;
    for (let n = 0; n < number; n++) {
      const pattern = draw();
      const read = patternParts(pattern);
      if (read > 5_000) continue;
      let built;
      try { built = instructionsOf(pattern); } catch { continue; } // the engine refuses it, and says why
      compared++;
      assert.ok(read >= built, `${pattern} has ${built} instructions and was counted as ${read}`);
    }
    return compared;
  };

  it('is not lower than the engine\'s for patterns drawn from a fixed seed', () => {
    const pick = drawnFrom(7);
    const SINGLE = ['a', '.', '\\d', '\\.', '[a-z]', '[^x\\]]', '[[:digit:]_]', '\\pL', '\\p{Greek}', '\\x{41}', '^', '$', '\\b', 'ä', '😀', '\\Qa{2}\\E', '{', 'x{,3}', '[]a]', 'x{02}'];
    const COUNTS = ['', '', '', '', '*', '+', '?', '{2}', '{1,4}', '{3,}', '{0,5}', '{0}', '{7}', '*?', '{2,3}?', '{0,}'];
    const GROUPS = ['(', '(?:', '(?i:', '(|', '(?i)(', '(?s:'];
    const piece = (depth) => (depth === 0 || pick([true, true, false]) ? pick(SINGLE) : `${pick(GROUPS)}${text(depth - 1)}${pick(['', '|', `|${pick(SINGLE)}`])})`);
    const text = (depth) => Array.from({ length: pick([0, 1, 2, 3]) }, () => piece(depth) + pick(COUNTS)).join('');
    const compared = compare(6_000, () => text(3));
    assert.ok(compared > 3_000, `only ${compared} drawn patterns were ones the engine takes`);
  });

  it('is not lower than the engine\'s for classes whose ranges begin and end in the signs of a class', () => {
    const pick = drawnFrom(11);
    // In the order of their numbers, so that a range from the first list to the second is one the engine takes.
    const LOW = [' ', '!', '(', '-', '\\-', '\\x21', '\\41', ':', '['];
    const HIGH = ['[', '[', '[', '\\[', ']', '\\]', '^', '\\^', '\\x5b', '\\x{5d}', '\\133', 'a', ':'];
    const ALONE = ['a', ':', '-', '^', '[', '\\]', '\\d', '\\W', '\\pL', '\\p{Greek}', '[:alpha:]', '[:^digit:]', '(', ')', '|', '{9}', ':x'];
    const member = () => (pick([true, false]) ? `${pick(LOW)}-${pick(HIGH)}` : pick(ALONE));
    const inside = () => Array.from({ length: pick([1, 2, 3, 4]) }, member).join('');
    const drawnClass = () => `[${pick(['', '', '^', ']', '^]'])}${inside()}]`;
    const AFTER = ['', '', '(?:ab){9}', 'a{20}', ':]', '[:]]', ':]]', '[)]', '{5}'];
    const part = () => `${drawnClass()}${pick(AFTER)}`;
    const compared = compare(20_000, () => pick([() => part() + part(), () => `(?:${part()}){7}${pick(AFTER)}`, () => `(${part()}|${part()}){0,3}`])());
    assert.ok(compared > 5_000, `only ${compared} drawn patterns were ones the engine takes`);
  });

  for (const [pattern, parts] of Object.entries(HONEST)) {
    it(`is ${parts} for ${pattern}`, () => assert.equal(patternParts(pattern), parts));
  }
});
