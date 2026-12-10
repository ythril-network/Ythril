/**
 * A string's code points are counted in one place (`server/src/util/code-points.ts`), and the graph cloud's name bound and the schema rules'
 * input cap both use it (pre-ship lens sweep of bundle-443, A3).
 *
 * ## What this holds
 *
 *  1. `codePointCount(s)` is the spread's length for strings of every shape: ASCII, astral pairs, a lone high and a lone low surrogate, a
 *     reversed pair (low then high: two), a pair split by one character, the empty string.
 *  2. With a `cap` the count stops one past it: a string over the cap answers more than the cap, one at or under answers its exact count.
 *  3. Neither of the two callers walks surrogates itself: the module is the only file of the two that names a surrogate bound.
 *
 * Run: node --test testing/standalone/the-code-point-count-is-one.test.js   (requires a prior build of server/)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const { codePointCount } = await import('../../server/dist/util/code-points.js');

const HIGH = '\ud83d';
const LOW = '\ude00';
const SHAPES = {
  empty: '',
  ascii: 'graph cloud',
  astral: 'a\u{1F600}b\u{1F680}',
  onlyAstral: '\u{1F600}\u{1F680}\u{1F4A9}',
  loneHigh: `x${HIGH}y`,
  loneLow: `x${LOW}y`,
  highAtEnd: `xy${HIGH}`,
  lowAtStart: `${LOW}xy`,
  reversedPair: `${LOW}${HIGH}`,
  splitPair: `${HIGH}x${LOW}`,
  twoHighsThenLow: `${HIGH}${HIGH}${LOW}`,
  bmpOnly: 'äöü中文',
};

describe('the code point count', () => {
  for (const [name, s] of Object.entries(SHAPES)) {
    it(`counts ${name} as the spread does`, () => {
      // a lone surrogate is one element of the spread, as it is one code point here
      assert.equal(codePointCount(s), [...s].length);
    });
  }

  it('with a cap, answers the exact count at or under it and more than it over it', () => {
    for (const [name, s] of Object.entries(SHAPES)) {
      const exact = [...s].length;
      for (const cap of [0, 1, 2, 3, exact, exact + 1, 100]) {
        const got = codePointCount(s, cap);
        if (exact <= cap) assert.equal(got, exact, `${name} under a cap of ${cap}`);
        else assert.ok(got > cap, `${name} over a cap of ${cap}: ${got}`);
      }
    }
  });

  it('a very long string is walked only as far as the cap', () => {
    const long = 'x'.repeat(5_000_000);
    const startedAt = process.hrtime.bigint();
    assert.ok(codePointCount(long, 10) > 10);
    assert.ok(process.hrtime.bigint() - startedAt < 50_000_000n, 'the walk stopped near the cap and did not read the whole string');
  });

  it('neither the graph cloud nor the schema rules walks surrogates itself', async () => {
    for (const file of ['server/src/brain/graph-cloud.ts', 'server/src/spaces/schema-rules.ts']) {
      const source = await readFile(new URL(`../../${file}`, import.meta.url), 'utf8');
      assert.doesNotMatch(source, /0x[dD][89a-fA-F][0-9a-fA-F]{2}/, `${file} names a surrogate bound: it counts through util/code-points.ts`);
    }
  });
});
