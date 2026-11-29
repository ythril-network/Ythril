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
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { stripComments } from './_strip-comments.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const HOME = 'server/src/spaces/validation-mode.ts';
const ALLOW = JSON.parse(readFileSync(new URL('./the-validation-mode-is-read-in-one-place.allow.json', import.meta.url), 'utf8')).entries;

/** The comparisons of the mode in one file's text, comments stripped: `validationMode ===`, `!==`, either side, and a `switch` on it. */
function comparisons(text) {
  const src = stripComments(text);
  const re = /validationMode\s*(?:===|!==)|(?:===|!==)\s*[\w$.?]*validationMode\b|switch\s*\([^)]*validationMode/g;
  return [...src.matchAll(re)].map(m => m[0]);
}

const files = execFileSync('git', ['ls-files', '--', 'server/src'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(f => f.endsWith('.ts'));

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
});
