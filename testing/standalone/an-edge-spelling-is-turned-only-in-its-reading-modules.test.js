/**
 * An edge label's spelling is turned round only in the modules that own the readings: `inverseNameOf(` and a `flipped ?` ternary appear in
 * schema-closure.ts, edge-declared-form.ts and frontier-query.ts, and elsewhere only at the sites allowed below, each keyed by its file and
 * its enclosing function (bundle-277, Q-1099; design F11, amendment A32).
 *
 * ## Why
 *
 * Each site that turns a relationship's spelling by hand (the stored label for an inverse name, the other end of a symmetric label) is a
 * copy of one rule: a copy that misses a case (a symmetric label, a legacy row under the inverse name) answers one spelling and not the
 * other, which is the defect bundle-274's R5 found in SPARQL Update. Q-1099 folds subject-changes.ts onto `spellingsOf`, and the copies in
 * schema-validation.ts (validateEdge) and plan-edge.ts (resolveEdgeEndsOfPage) onto the reading modules; this lint keeps new copies out.
 *
 * ## How it reads
 *
 * - The files are `git ls-files` of server/src through `trackedSources`, whose floor throws on a listing that found too few.
 * - A site is a line matching `inverseNameOf(` or a ternary on `flipped` (`.flipped ?`, `?.flipped ?`, `flipped ?`; not `flipped?.` or
 *   `flipped ??`). Its key is the file and the nearest enclosing top-level declaration above it, never a line number, so an edit above a
 *   site does not move it off its allowance.
 * - The allowed sites: er-model.ts erLabelReadingsOf (the ER view names the inverse), plan-edge.ts inverseFunctionalObjectOf and
 *   functionalSubjectOf (the guards ask the other end's label), schema-validation.ts buildSchemaSummary (the summary names it).
 * - Its own test plants a site outside the allowed files and one in an allowed file's other function: both are flagged.
 *
 * ## Seen red
 *
 * Expected on 05fb57eb7: subject-changes.ts (Run), schema-validation.ts (validateEdge) and plan-edge.ts (resolveEdgeEndsOfPage).
 *
 * Run: node --test testing/standalone/an-edge-spelling-is-turned-only-in-its-reading-modules.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readTrackedSources, SERVER_CODE_ROOTS } from './_sources.mjs';

/** The modules that own the readings: every site in them is theirs. */
const READING_MODULES = Object.freeze(['schema/src/schema-closure.ts','server/src/brain/write-plan/edge-declared-form.ts', 'server/src/brain/frontier-query.ts']);
/** The other sites allowed, as `file#function`, each with its reason in the docblock above. */
const ALLOWED = Object.freeze(new Set([
  'server/src/brain/er-model.ts#erLabelReadingsOf',
  'server/src/brain/write-plan/plan-edge.ts#inverseFunctionalObjectOf',
  'server/src/brain/write-plan/plan-edge.ts#functionalSubjectOf',
  'server/src/spaces/schema-validation.ts#buildSchemaSummary',
]));
/** A site: a call of inverseNameOf, or a ternary whose condition ends in `flipped`. */
const SITE = /\binverseNameOf\(|\bflipped\s*\?(?![.?])/;
/** A top-level declaration: what a site's key names. */
const DECLARATION = /^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\*?\s+|const\s+|let\s+|class\s+)([A-Za-z0-9_$]+)/;

/** The sites of one file outside the reading modules and the allowance, as `file#function: line text`. */
function sitesOutside(file, text) {
  if (READING_MODULES.includes(file)) return [];
  const out = [];
  let enclosing = '(top level)';
  for (const line of text.split(/\r?\n/)) {
    const declared = DECLARATION.exec(line);
    if (declared) enclosing = declared[1];
    if (!SITE.test(line)) continue;
    const key = `${file}#${enclosing}`;
    if (!ALLOWED.has(key)) out.push(`${key}: ${line.trim()}`);
  }
  return out;
}

describe('an edge spelling is turned only in its reading modules', () => {
  it('no site outside the reading modules and the allowed functions', () => {
    const sources = readTrackedSources([...SERVER_CODE_ROOTS], { floor: 400 });
    for (const m of READING_MODULES) assert.ok(sources.some(s => s.file === m), `${m} is not tracked: the reading modules moved, and the lint reads nothing of them`);
    const found = sources.flatMap(({ file, text }) => sitesOutside(file, text));
    assert.deepEqual(found, [], `sites outside the reading modules:\n${found.join('\n')}`);
  });

  it('every allowed site still exists, so an allowance cannot outlive its code', () => {
    const sources = readTrackedSources([...SERVER_CODE_ROOTS], { floor: 400 });
    const live = new Set();
    for (const { file, text } of sources) {
      let enclosing = '(top level)';
      for (const line of text.split(/\r?\n/)) {
        const declared = DECLARATION.exec(line);
        if (declared) enclosing = declared[1];
        if (SITE.test(line)) live.add(`${file}#${enclosing}`);
      }
    }
    const stale = [...ALLOWED].filter(k => !live.has(k));
    assert.deepEqual(stale, [], `allowances with no site left: ${stale.join(', ')}`);
  });

  it('its own test: a planted site outside the allowed files, and one in an allowed file\'s other function, are flagged', () => {
    const planted = 'function plantedTurn(reading, row) {\n  return reading.flipped ? turned(row) : row;\n}\n';
    assert.deepEqual(sitesOutside('server/src/brain/planted.ts', planted), ['server/src/brain/planted.ts#plantedTurn: return reading.flipped ? turned(row) : row;']);
    const beside = 'export function erLabelReadingsOf(meta) {\n  return readings.inverseNameOf(label);\n}\nexport function another(r) {\n  return r?.flipped ? 1 : 2;\n}\n';
    assert.deepEqual(sitesOutside('server/src/brain/er-model.ts', beside), ['server/src/brain/er-model.ts#another: return r?.flipped ? 1 : 2;']);
    assert.deepEqual(sitesOutside('server/src/brain/frontier-query.ts', planted), [], 'a reading module is flagged');
    assert.deepEqual(sitesOutside('server/src/x.ts', 'const a = flipped?.x;\nconst b = flipped ?? c;\n'), [], 'an optional chain or a nullish default is no site');
  });
});
