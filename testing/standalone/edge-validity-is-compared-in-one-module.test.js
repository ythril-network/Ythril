/**
 * An edge's period (`validFrom`, `validUntil`) is compared in a database predicate by ONE module, `server/src/brain/edge-validity.ts`
 * (Q-877, bundle-325 row A1; design D-80 b2).
 *
 * ## The defect it prevents
 *
 * A period is half-open, `[validFrom, validUntil)`, and an absent bound is open. The predicate that says "this edge holds at t" is therefore
 * `(validFrom absent or <= t) and (validUntil absent or > t)`, and every slip of it is a plausible one: `>=` for `>`, a missing `$exists: false`
 * that drops every edge with an open bound, a window test that reads the bounds the wrong way round. A walk, recall's expansion and `filter` all
 * need it (Q-878), and three hand-written copies would answer "where did Ada work in 2021" three ways. So only the module names the two fields
 * inside a query predicate, and every reader asks it (`validityPredicate`).
 *
 * ## What is matched
 *
 * Every tracked server source, comments blanked, for either field named as a predicate: as a key whose value is an operator object
 * (`validFrom: { $lte: t }`, quoted or not) or as an aggregation field path (`'$validFrom'`). A plain `validFrom: value` is an assignment as often as
 * an equality test (a `$set`, a document literal), so it is not matched; the module's own predicates use operators throughout, which the floor
 * below holds.
 *
 * ## The proof
 *
 * The module must still be found naming them (the derivation looks in the right place), and a copy of its own predicate line planted in another
 * path is reported (the match reads the shape the rule means, not a mention of the name).
 *
 * Run: node --test testing/standalone/edge-validity-is-compared-in-one-module.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readTrackedSources, SERVER_CODE_ROOTS } from './_sources.mjs';
import { blankComments } from './_strip-comments.mjs';

/** The one module that may compare the two fields in a predicate. */
const OWNER = 'server/src/brain/edge-validity.ts';

/** The two shapes of a predicate naming a period field, built fresh per use (a shared global regex under-scans). */
const PREDICATE_SHAPES = () => [
  /['"]?\b(validFrom|validUntil)\b['"]?\s*:\s*\{\s*['"]?\$[a-zA-Z]/g,
  /['"]\$(validFrom|validUntil)\b/g,
];

/** Each line of `text` (comments blanked) where a period field is named in a predicate, as `{ line, text }`. */
function predicateLines(text) {
  const code = blankComments(text);
  const lines = code.split('\n');
  const found = new Map();
  for (const re of PREDICATE_SHAPES()) {
    for (const m of code.matchAll(re)) {
      const line = code.slice(0, m.index).split('\n').length;
      found.set(line, lines[line - 1].trim());
    }
  }
  return [...found.entries()].sort((a, b) => a[0] - b[0]).map(([line, t]) => ({ line, text: t }));
}

/** The files other than the owner that name a period field in a predicate, with their lines. */
function offenders(sources) {
  return sources
    .filter(({ file }) => file !== OWNER)
    .map(({ file, text }) => ({ file, lines: predicateLines(text) }))
    .filter(o => o.lines.length > 0);
}

describe('an edge period is compared in one module (Q-877)', () => {
  const sources = readTrackedSources(SERVER_CODE_ROOTS, { untracked: true });

  it('the module itself names the two fields in its predicates (the derivation looks in the right place)', () => {
    const owner = sources.find(s => s.file === OWNER);
    assert.ok(owner, `${OWNER} is not a tracked server source`);
    const named = predicateLines(owner.text).map(l => l.text).join('\n');
    assert.match(named, /validFrom/, `${OWNER} names no validFrom predicate: the rule holds of nothing`);
    assert.match(named, /validUntil/, `${OWNER} names no validUntil predicate: the rule holds of nothing`);
  });

  it('no other server source names validFrom or validUntil inside a query predicate', () => {
    const found = offenders(sources);
    assert.deepEqual(found, [],
      'a source compares an edge period in a predicate of its own; ask `validityPredicate` (brain/edge-validity.ts) instead:\n'
      + found.map(o => `  ${o.file}: ${o.lines.map(l => `${l.line}: ${l.text}`).join(' | ')}`).join('\n'));
  });

  it('a planted copy of the module\'s own predicate line in another file is reported, and its comment alone is not', () => {
    const owner = sources.find(s => s.file === OWNER);
    assert.ok(owner, `${OWNER} is not a tracked server source`);
    const planted = predicateLines(owner.text)[0];
    assert.ok(planted, `${OWNER} has no predicate line to plant`);
    const elsewhere = 'server/src/brain/a-planted-walk.ts';
    const asCode = offenders([{ file: elsewhere, text: `export const q = (t: string) => ({\n  ${planted.text}\n});\n` }]);
    assert.equal(asCode.length, 1, `the planted line was not reported: ${planted.text}`);
    assert.equal(asCode[0].file, elsewhere);
    assert.equal(asCode[0].lines[0].line, 2, 'the reported line is not the planted one');
    const asComment = offenders([{ file: elsewhere, text: `// ${planted.text}\nexport const q = 1;\n` }]);
    assert.deepEqual(asComment, [], 'a comment quoting the predicate was reported as a predicate');
  });
});
