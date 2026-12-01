/**
 * `validationMode` is compared in one place (Q-995, plan D-92): `server/src/spaces/validation-mode.ts`, the leaf that says what a mode
 * means (`judgesKeys`, `validationRefuses`), from which `applyValidation` builds the one verdict.
 *
 * ## What it prevents
 *
 * Q-993 makes a companion row refuse in every mode, inside `applyValidation`. A door, a rule engine or a writer that decides from the mode
 * itself (`meta.validationMode === 'strict'`) keeps its own idea of what a mode means: an `off` space that stores at one door what every
 * other door refuses. The rules engine did (`schema-rules.ts`, `!== 'warn' && !== 'strict'`): it now asks `judgesKeys`.
 *
 * A comparison anywhere else in `server/src` fails, unless its file is in `the-validation-mode-is-read-in-one-place.allow.json` with a
 * reason and a review date (wording, never a verdict). Comments are stripped first, so the sentence that explains a rule is not read as it.
 *
 * Run: node --test testing/standalone/the-validation-mode-is-read-in-one-place.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { trackedSources, SERVER_CODE_ROOTS } from './_sources.mjs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { stripComments } from './_strip-comments.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const HOME = 'server/src/spaces/validation-mode.ts';
const ALLOW = JSON.parse(readFileSync(new URL('./the-validation-mode-is-read-in-one-place.allow.json', import.meta.url), 'utf8')).entries;

/**
 * The reads of the mode in one file's text that decide from it, comments stripped:
 * - a comparison: `validationMode ===`, `!==`, either side, and a `switch` on it;
 * - a read with a fallback (`validationMode ?? 'off'`, `|| 'warn'`), which is a comparison one step away: `(meta.validationMode ?? 'off') === 'off'`
 *   compares the mode under a parenthesis, and `mode: space.meta.validationMode ?? 'off'` hands it on under another name for the receiver to
 *   compare. The default of an unsaid mode is the leaf's (`validationModeOf`), never a literal at a site;
 * - a read into a binding of another name (`const m = meta.validationMode;`, `const { validationMode } = meta;`), for the same reason.
 */
function comparisons(text) {
  const src = stripComments(text);
  const re = new RegExp([
    String.raw`validationMode\s*(?:===|!==)`,
    String.raw`(?:===|!==)\s*[\w$.?]*validationMode\b`,
    String.raw`switch\s*\([^)]*validationMode`,
    String.raw`validationMode\s*(?:\?\?|\|\|)\s*['"]\w*['"]`,
    String.raw`\b(?:const|let|var)\s+\w+\s*=\s*[\w$.?!]*validationMode\s*[;,]`,
    String.raw`\b(?:const|let|var)\s*\{[^}]*\bvalidationMode\b[^}]*\}\s*=`,
  ].join('|'), 'g');
  return [...src.matchAll(re)].map(m => m[0]);
}

const files = trackedSources(SERVER_CODE_ROOTS, { floor: 500, specs: false });

describe('the validation mode is compared in one place', () => {
  it('no file but the validator and the allowlist compares it', () => {
    const allowed = new Set(ALLOW.map(e => e.file));
    const found = files.filter(f => f !== HOME && !allowed.has(f)).filter(f => comparisons(readFileSync(resolve(ROOT, f), 'utf8')).length > 0);
    assert.deepEqual(found, [], 'decide through applyValidation, judgesKeys or validationRefuses (validation-mode.ts), never from the mode itself');
  });

  it('every allowlist entry has a reason, a review date not past, and still compares the mode (stale otherwise)', () => {
    const today = new Date().toISOString().slice(0, 10);
    assert.ok(ALLOW.length <= 3, `the allowlist grew to ${ALLOW.length}`);
    for (const e of ALLOW) {
      assert.ok(typeof e.reason === 'string' && e.reason.length > 20, `${e.file}: no reason`);
      assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(e.reviewBy ?? '') && e.reviewBy >= today, `${e.file}: past its review date`);
      assert.ok(comparisons(readFileSync(resolve(ROOT, e.file), 'utf8')).length > 0, `${e.file}: compares no mode any more; remove the entry`);
    }
  });

  it('finds a planted comparison, either side and in a switch, and not one in a comment', () => {
    assert.equal(comparisons("if (meta?.validationMode !== 'warn' && meta?.validationMode !== 'strict') return [];").length, 2);
    assert.equal(comparisons("if ('off' === meta.validationMode) x();").length, 1);
    assert.equal(comparisons('switch (meta.validationMode) { }').length, 1);
    assert.equal(comparisons("// meta.validationMode === 'strict'\n/* validationMode !== 'off' */").length, 0);
  });

  it('finds the mode compared under a parenthesis and the mode read into another name (completeness.ts, rdf-import-act.ts, ingest.ts as they were)', () => {
    assert.equal(comparisons("hasSchemas && (meta.validationMode ?? 'off') === 'off' ? 1 : 0").length, 1);
    assert.equal(comparisons("state.options = { ...state.options, mode: space.meta.validationMode ?? 'off' };").length, 1);
    assert.equal(comparisons("const mode = state.meta.validationMode ?? 'warn';").length, 1);
    assert.equal(comparisons("const m = meta.validationMode;\nif (m === 'strict') x();").length, 1);
    assert.equal(comparisons("const { validationMode } = meta;").length, 1);
    assert.equal(comparisons("return { group, validationMode: meta?.validationMode ?? 'off' };").length, 1);
    // What stays legal: asking the leaf, and handing the mode on whole.
    assert.equal(comparisons("const mode = validationModeOf(state.meta);\nfoo({ validationMode: meta?.validationMode });").length, 0);
  });
});
