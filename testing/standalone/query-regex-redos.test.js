/**
 * Unit tests: $regex ReDoS bound in the structured query tool (H5)
 *
 * The shared heuristic (util/redos.ts) must reject catastrophic-backtracking patterns, and the filter
 * check must refuse them — plus non-string and oversized patterns — BEFORE any database work happens.
 *
 * ## WHERE that check runs moved, and these cases moved with it
 *
 * They called `queryBrain`, because the sanitiser ran there: the last moment before Mongo, which is the
 * safest-looking place. `B-9` step 3b moved it to `checkCallerFilter`, called from `resolvePredicate`,
 * because by the time a predicate reaches `queryBrain` it is the caller's filter with the SERVER's own
 * clauses composed around it — and the depth cap was counting both against one budget.
 *
 * The RULE is unchanged and is what these assert: a catastrophic pattern never reaches the database.
 * Calling `queryBrain` now would assert nothing, because its parameter is typed as already-checked.
 *
 * Pure in-process logic — no MongoDB needed: the check runs before any collection handle exists.
 *
 * Run: node --test testing/standalone/query-regex-redos.test.js
 * (build the server first: npm run build:server)
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { hasReDoSRisk, MAX_PATTERN_LENGTH } from '../../server/dist/util/redos.js';
import { checkCallerFilter } from '../../server/dist/brain/filter-sanitizer.js';

describe('hasReDoSRisk — shared heuristic', () => {
  const risky = [
    '(a+)+$',
    '(a*)*b',
    '(a|a)+',
    '(.*)*x',
    '(?:x+)+y',
    '(a|ab)*c',
  ];
  // Known miss: patterns whose inner quantifier is mid-group with a trailing
  // optional, e.g. (\w+\s?)*$ — the conservative heuristic doesn't flag these;
  // the 500-char pattern cap and the 10s maxTimeMS ceiling bound the damage.
  for (const p of risky) {
    it(`flags catastrophic pattern: ${p}`, () => {
      assert.equal(hasReDoSRisk(p), true);
    });
  }

  const safe = [
    'hello',
    '^user-[0-9]+$',
    'a+b*c?',
    '(-[a-z0-9]+)+',      // separator-anchored group — documented safe exception
    '^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+$',
  ];
  for (const p of safe) {
    it(`allows benign pattern: ${p}`, () => {
      assert.equal(hasReDoSRisk(p), false);
    });
  }

  /** What a pattern is refused for, written as two expressions: a repeated group that ends in a repeat, or that holds an alternation. */
  const REFUSED = [/\((?:\?:)?(?![-/:](?![?*{]))([^)]*[+*])\)([+*?]|\{)/, /\([^)]*\|[^)]*\)([+*?]|\{)/];
  const isRefused = (p) => REFUSED.some(shape => shape.test(p));

  it('every short text is judged by those two rules', () => {
    const CHARACTERS = ['(', ')', '+', '*', '?', '{', '|', '-', '/', ':', 'a'];
    const wrong = [];
    let refused = 0;
    const judge = (text, left) => {
      const expected = isRefused(text);
      if (expected) refused++;
      if (hasReDoSRisk(text) !== expected) wrong.push(text);
      if (left > 0) for (const c of CHARACTERS) judge(text + c, left - 1);
    };
    judge('', 4);
    // A group needs more characters than that: what may stand first in it (a separator, and a repeat of the separator) shows with five after its start.
    for (const start of ['(', '(?:']) for (const first of ['-', '/', ':', 'a', '?', '|']) judge(start + first, 4);
    assert.ok(refused > 100, `fixture: only ${refused} of the texts are refused`);
    assert.deepEqual(wrong.slice(0, 10), []);
  });

  /** A pattern that hands out one character at a time and counts them; `whole` counts how often it was asked for all of it, for work nobody can count. */
  class CountedPattern {
    #text;
    reads = 0;
    whole = 0;
    constructor(text) { this.#text = text; }
    get length() { return this.#text.length; }
    charAt(at) { this.reads++; return this.#text.charAt(at); }
    toString() { this.whole++; return this.#text; }
  }

  it('a pattern is read a few times over, whatever it holds: a schema has many, and each door asks this of every one', () => {
    const PARTS = ['a', '[a-z0-9]', '\\d', '(', ')', '+', '-', '*', '?', '{2}', '(?:', '/', ':', '|', '.'];
    let seed = 7;
    const next = (below) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % below; };
    let readWhole = 0;
    for (let n = 0; n < 500; n++) {
      // The first parts alone, then more of them with each pattern: so many are read to their end.
      const parts = PARTS.slice(0, 1 + (n % PARTS.length));
      let text = '';
      while (text.length < MAX_PATTERN_LENGTH) text += parts[next(parts.length)];
      text = text.slice(0, MAX_PATTERN_LENGTH);
      const pattern = new CountedPattern(text);
      assert.equal(hasReDoSRisk(pattern), isRefused(text), `another answer for ${text}`);
      assert.equal(pattern.whole, 0, 'the pattern was handed on whole, and what that costs is not counted');
      assert.ok(pattern.reads <= 4 * MAX_PATTERN_LENGTH, `${pattern.reads} characters read of a pattern of ${MAX_PATTERN_LENGTH}`);
      if (pattern.reads >= MAX_PATTERN_LENGTH) readWhole++;
    }
    assert.ok(readWhole > 100, `fixture: only ${readWhole} patterns were read to their end`);
  });
});

describe('the caller filter check — $regex (rejected before any db access)', () => {
  it('rejects a catastrophic $regex pattern', async () => {
    const r = checkCallerFilter({ fact: { $regex: '(a+)+$' } });
    assert.ok('error' in r, 'the filter was accepted');
    assert.match(r.error, /catastrophic backtracking/);
  });

  it('rejects a catastrophic $regex nested under $and', async () => {
    const r = checkCallerFilter({ $and: [{ fact: { $regex: '(x*)*y' } }] });
    assert.ok('error' in r, 'the filter was accepted');
    assert.match(r.error, /catastrophic backtracking/);
  });

  it('rejects a non-string $regex', async () => {
    const r = checkCallerFilter({ fact: { $regex: { $gt: '' } } });
    assert.ok('error' in r, 'the filter was accepted');
    assert.match(r.error, /must be a string/);
  });

  it(`rejects a $regex pattern longer than ${MAX_PATTERN_LENGTH} chars`, async () => {
    const r = checkCallerFilter({ fact: { $regex: 'a'.repeat(MAX_PATTERN_LENGTH + 1) } });
    assert.ok('error' in r, 'the filter was accepted');
    assert.match(r.error, /exceeds/);
  });

  it('still rejects disallowed operators (regression)', async () => {
    const r = checkCallerFilter({ $where: 'sleep(1000)' });
    assert.ok('error' in r, 'the filter was accepted');
    assert.match(r.error, /not allowed/);
  });
});

// The $options sanitiser was previously verified against a hand-copied
// re-implementation in schema-validation.test.js (drift-blind). These cases run the REAL compiled
// sanitiser through `checkCallerFilter`; each rejects before any db access.
describe('the caller filter check — $options (compiled path, S8.9)', () => {
  it('rejects $options without an accompanying $regex', async () => {
    const r = checkCallerFilter({ fact: { $options: 'i' } });
    assert.ok('error' in r, 'the filter was accepted');
    assert.match(r.error, /only allowed alongside/);
  });

  it('rejects $options with invalid regex flags', async () => {
    const r = checkCallerFilter({ fact: { $regex: 'test', $options: 'ig' } });
    assert.ok('error' in r, 'the filter was accepted');
    assert.match(r.error, /valid regex flags/);
  });

  it('rejects a non-string $options value', async () => {
    const r = checkCallerFilter({ fact: { $regex: 'test', $options: 42 } });
    assert.ok('error' in r, 'the filter was accepted');
    assert.match(r.error, /valid regex flags/);
  });

  it('rejects an empty-string $options value', async () => {
    const r = checkCallerFilter({ fact: { $regex: 'test', $options: '' } });
    assert.ok('error' in r, 'the filter was accepted');
    assert.match(r.error, /valid regex flags/);
  });

  it('rejects $options carrying a null byte', async () => {
    const r = checkCallerFilter({ fact: { $regex: 'test', $options: 'i\x00' } });
    assert.ok('error' in r, 'the filter was accepted');
    assert.match(r.error, /valid regex flags/);
  });
});
