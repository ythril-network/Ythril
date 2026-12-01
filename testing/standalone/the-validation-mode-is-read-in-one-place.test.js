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
 * A mode reader (`validationModeOf`, `sparqlUpdateModeOf`) is never handed a fallback argument and takes none: one reader is one meaning with its one
 * default, and a meaning that differs is a reader of its own name in the leaf (bundle-389 review of the fix round, R2-3).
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

/**
 * The arguments of the call or the parameter list whose `(` is at `open` (an index into `src`), split at the commas of its own level. A
 * trailing comma adds none. Strings are not read: a comma inside one would count (none of the mode's readers is given one).
 */
function argumentsAt(src, open) {
  const args = [];
  let depth = 1, start = open + 1;
  for (let i = open + 1; i < src.length && depth > 0; i++) {
    const c = src[i];
    if (c === '(' || c === '[' || c === '{' || c === '<') depth++;
    else if (c === ')' || c === ']' || c === '}' || (c === '>' && src[i - 1] !== '=')) { depth--; if (depth === 0) args.push(src.slice(start, i)); }
    else if (c === ',' && depth === 1) { args.push(src.slice(start, i)); start = i + 1; }
  }
  return args.filter(a => a.trim() !== '');
}

/**
 * The reads of the mode given a FALLBACK: a call of a `*ModeOf` reader with a second argument (`validationModeOf(meta, 'warn')`). One reader
 * is one meaning with its one default (`validationModeOf`: off); a meaning that differs (a SPARQL Update plans an unsaid mode as warn) is a
 * reader of its own name in the leaf, with its reason in its docblock, never a literal handed in at a site (bundle-389 review of the fix
 * round, R2-3).
 */
function fallbackCalls(text) {
  const src = stripComments(text);
  return [...src.matchAll(/\b\w*ModeOf\s*\(/g)]
    .map(m => ({ call: m[0], args: argumentsAt(src, m.index + m[0].length - 1) }))
    .filter(c => c.args.length > 1)
    .map(c => `${c.call}${c.args.map(a => a.trim()).join(', ')})`);
}

/** The readers the leaf exports (`export const xModeOf = (...)`) that take more than the record they read the mode from. */
function readersWithFallbackParameter(text) {
  const src = stripComments(text);
  return [...src.matchAll(/export (?:const|function) (\w*ModeOf)\s*(?:=\s*)?\(/g)]
    .filter(m => argumentsAt(src, m.index + m[0].length - 1).length > 1).map(m => m[1]);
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

  it('no mode reader is handed a fallback, and the leaf\'s readers take none', () => {
    const calls = files.filter(f => f !== HOME).flatMap(f => fallbackCalls(readFileSync(resolve(ROOT, f), 'utf8')).map(c => `${f}: ${c}`));
    assert.deepEqual(calls, [], 'a meaning with another default is a reader of its own name in validation-mode.ts, never a literal handed in');
    assert.deepEqual(readersWithFallbackParameter(readFileSync(resolve(ROOT, HOME), 'utf8')), [], 'a reader of the leaf takes the record only');
  });

  it('finds a planted fallback argument and a planted fallback parameter, and not a one-argument call, a nested comma or a comment', () => {
    assert.equal(fallbackCalls("const mode = validationModeOf(state.meta, 'warn');").length, 1);
    assert.equal(fallbackCalls("mode: validationModeOf(space.meta, mode ?? 'off')").length, 1);
    assert.equal(fallbackCalls("const mode = sparqlUpdateModeOf(state.meta, 'strict');").length, 1);
    assert.equal(fallbackCalls('const mode = validationModeOf(state.meta);').length, 0);
    assert.equal(fallbackCalls('const mode = validationModeOf(pick(state, meta));').length, 0);
    assert.equal(fallbackCalls('const mode = validationModeOf(state.meta,\n);').length, 0);
    assert.equal(fallbackCalls("// validationModeOf(meta, 'warn')").length, 0);
    assert.deepEqual(readersWithFallbackParameter("export const validationModeOf = (meta: Pick<SpaceMeta, 'validationMode'> | undefined, fallback: Mode = 'off'): Mode => meta?.validationMode ?? fallback;"), ['validationModeOf']);
    assert.deepEqual(readersWithFallbackParameter("export function sparqlUpdateModeOf(meta: Pick<SpaceMeta, 'validationMode'> | undefined, fallback = 'warn') { return 1; }"), ['sparqlUpdateModeOf']);
    assert.deepEqual(readersWithFallbackParameter("export const validationModeOf = (meta: Pick<SpaceMeta, 'validationMode'> | undefined): Mode => meta?.validationMode ?? 'off';"), []);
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
