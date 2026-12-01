/**
 * A source file that asks a write classifier for its verdict also asks whether the write is blocked (Q-995, bundle-389 review suspicion:
 * "the door gate checks that a door reaches `applyValidation`, not that it refuses on `.blocked`").
 *
 * ## What it prevents
 *
 * `every-properties-writer-validates-companions.test.js` proves every door reaches the verdict. A door that classifies the record and never
 * reads `.blocked` (or hands the check to `assertUpdateAllowed` / throws it) stores what the verdict refuses, in every mode, and every
 * door test of the family would have to be run to see it. Here the shape is found where it is written: a file that calls
 * `classify{Entity,Fact,Edge,Chrono}UpsertAgainst`, `classifyMergedEntity` or `classifyUpdateViolations` must read `.blocked` or call
 * `assertUpdateAllowed`, or sit in `every-classifier-verdict-is-asked-whether-it-blocks.allow.json` with its reason and a review date (the conversion
 * run judges by "no violation at all", a stricter question than `blocked`). The home file and the arrival recorder (which records, never refuses) are
 * not callers of the question. Comments are stripped first, so the sentence that explains a gate is not read as the gate.
 *
 * Decided per call, not per file (review of the fix round, R2-4): a call whose verdict is bound to a name is asked when `name.blocked` or
 * `assertUpdateAllowed(name)` follows it in its declaration, a call whose verdict is handed on at once is the file's, and an aliased import is the
 * same classifier. The plants are the real fact planner with a line changed.
 *
 * Seen red in memory: a synthetic file that calls a classifier and never asks is found; the same file asking `.blocked`, or calling
 * `assertUpdateAllowed`, is not.
 *
 * Run: node --test testing/standalone/every-classifier-verdict-is-asked-whether-it-blocks.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { trackedSources, SERVER_CODE_ROOTS } from './_sources.mjs';
import { stripComments } from './_strip-comments.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const HOME = 'server/src/brain/write-validation.ts';
const ARRIVAL = 'server/src/sync/arrival-recording.ts';
const ALLOW = JSON.parse(readFileSync(new URL('./every-classifier-verdict-is-asked-whether-it-blocks.allow.json', import.meta.url), 'utf8')).entries;

const CLASSIFIERS = ['classifyEntityUpsertAgainst', 'classifyFactUpsertAgainst', 'classifyEdgeUpsertAgainst', 'classifyChronoUpsertAgainst', 'classifyMergedEntity', 'classifyUpdateViolations'];
const ASKS = /\.blocked\b|\bassertUpdateAllowed\s*\(/;

/** The names a file calls the classifiers by: their own, and each alias an import gives one (`import { classifyFactUpsertAgainst as judge }`). */
function namesIn(src) {
  const names = new Set(CLASSIFIERS);
  for (const clause of src.matchAll(/\bimport\s*(?:type\s*)?\{([^}]*)\}\s*from/g)) {
    for (const spec of clause[1].split(',')) {
      const m = /^\s*(\w+)\s+as\s+(\w+)\s*$/.exec(spec);
      if (m && CLASSIFIERS.includes(m[1])) names.add(m[2]);
    }
  }
  return names;
}

/** The index just past the statement that starts at `from` (its first depth-0 `;`, or the end of the text). */
function statementEnd(src, from) {
  let depth = 0;
  for (let i = from; i < src.length; i++) {
    const c = src[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') { depth--; if (depth < 0) return i; }
    else if (c === ';' && depth === 0) return i + 1;
  }
  return src.length;
}

/**
 * Each call of a classifier in one file's text that no one asks whether it blocks, comments stripped. Decided PER CALL, not per file (a second
 * unasked call in a file that asks of its first passed): a call whose verdict is bound to a name (`const check = ...`, `check = ...`, also
 * through a conditional that calls two) is asked when `name.blocked` or `assertUpdateAllowed(name)` follows it in the same top-level
 * declaration; a call whose verdict is handed on at once (returned, an argument of another call) is the file's: some `.blocked` or
 * `assertUpdateAllowed(` in it. Aliased imports are the same classifier.
 */
function unaskedCalls(text) {
  const src = stripComments(text);
  const call = new RegExp(`(?<![\\w$])(?:${[...namesIn(src)].join('|')})\\s*\\(`, 'g');
  const bindings = [...src.matchAll(/(?<![.\w$])(?:(?:const|let|var)\s+)?([A-Za-z_$][\w$]*)\s*(?::[^=;(){}]+?)?\s*=(?![=>])\s*/g)]
    .map(m => ({ name: m[1], from: m.index, to: statementEnd(src, m.index + m[0].length) }));
  const declarations = [...src.matchAll(/^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function|const|let|var|class|type|interface|enum)\b/gm)].map(m => m.index);
  const unasked = [];
  for (const m of src.matchAll(call)) {
    const bound = bindings.filter(b => b.from < m.index && m.index < b.to).sort((a, b) => b.from - a.from)[0];
    if (bound === undefined) {
      if (!ASKS.test(src)) unasked.push(m[0]);
      continue;
    }
    const end = declarations.find(i => i > m.index) ?? src.length;
    const region = src.slice(m.index, end);
    const asked = new RegExp(`(?<![\\w$.])${bound.name}\\s*\\??\\.blocked\\b|\\bassertUpdateAllowed\\s*\\(\\s*${bound.name}\\b`).test(region);
    if (!asked) unasked.push(`${bound.name} = ${m[0]}`);
  }
  return unasked;
}

/** Whether this source calls a classifier that no one asks whether it blocks. */
const asksNothing = (text) => unaskedCalls(text).length > 0;

const files = trackedSources(SERVER_CODE_ROOTS, { floor: 500, specs: false });

describe('a file that classifies a write reads whether it is blocked', () => {
  it('on the real tree, but for the allowlist, the home and the arrival recorder', () => {
    const allowed = new Set(ALLOW.map(e => e.file));
    const found = files.filter(f => f !== HOME && f !== ARRIVAL && !allowed.has(f)).filter(f => asksNothing(readFileSync(resolve(ROOT, f), 'utf8')));
    assert.deepEqual(found, [], 'read `.blocked` (or call assertUpdateAllowed) on the verdict, as every door does');
  });

  it('every allowlist entry has a reason, a review date not past, and still classifies without asking (stale otherwise)', () => {
    const today = new Date().toISOString().slice(0, 10);
    for (const e of ALLOW) {
      assert.ok(typeof e.reason === 'string' && e.reason.length > 20, `${e.file}: no reason`);
      assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(e.reviewBy ?? '') && e.reviewBy >= today, `${e.file}: past its review date`);
      assert.ok(asksNothing(readFileSync(resolve(ROOT, e.file), 'utf8')), `${e.file}: asks whether the verdict blocks, or classifies nothing; remove the entry`);
    }
  });

  it('finds a planted classifier call that never asks, and not one that asks or hands the check on', () => {
    assert.equal(asksNothing("const check = classifyFactUpsertAgainst(meta, existing, after);\nawait store(after);"), true);
    assert.equal(asksNothing("const check = classifyMergedEntity(m, s, p, b, a);\nreturn check;"), true);
    assert.equal(asksNothing("const check = classifyEntityUpsertAgainst(m, e, a);\nif (check.blocked) throw new SchemaViolationError(check);"), false);
    assert.equal(asksNothing("const c = classifyEdgeUpsertAgainst(m, e, a, ends);\nassertUpdateAllowed(c);"), false);
    assert.equal(asksNothing("// classifyFactUpsertAgainst(meta, e, a) is asked by the door\nawait store();"), false);
  });

  // The plants are the repository's own file with one line changed, never a line typed again here (bundle-389 review of the fix round, R2-4).
  const planFact = readFileSync(resolve(ROOT, 'server/src/brain/write-plan/plan-fact.ts'), 'utf8').replaceAll('\r\n', '\n');
  const ASKED = '  if (check.blocked) throw new SchemaViolationError(check);\n';
  const SECOND = '  const second = classifyFactUpsertAgainst(write.meta, existing, { fact, type, description, tags, properties });\n';

  it('the real fact planner asks, and the same file with its question removed does not', () => {
    assert.ok(planFact.includes(ASKED), 'plan-fact.ts no longer asks the way this plant expects; re-anchor the plant');
    assert.equal(asksNothing(planFact), false);
    assert.equal(asksNothing(planFact.replace(ASKED, '')), true);
  });

  it('a second classifier call in a file that asks of its first is found, in the same function and in another', () => {
    assert.equal(asksNothing(planFact.replace(ASKED, ASKED + SECOND)), true, 'a second unasked call passed because the first is asked');
    assert.equal(asksNothing(planFact.replace(ASKED, `${ASKED}${SECOND}  if (second.blocked) throw new SchemaViolationError(second);\n`)), false);
    assert.equal(asksNothing(`${planFact}\nexport function again(write, existing) {\n${SECOND}  return second.message;\n}\n`), true);
    assert.equal(asksNothing(`${planFact}\nexport function again(write, existing) {\n${SECOND}  assertUpdateAllowed(second);\n}\n`), false);
  });

  it('an aliased import is the same classifier', () => {
    const aliased = planFact.replace('import { classifyFactUpsertAgainst,', 'import { classifyFactUpsertAgainst as judgeFact,').replaceAll('classifyFactUpsertAgainst(', 'judgeFact(');
    assert.notEqual(aliased, planFact, 'plan-fact.ts no longer imports the classifier first in its list; re-anchor the plant');
    assert.equal(asksNothing(aliased), false);
    assert.equal(asksNothing(aliased.replace(ASKED, '')), true, 'an aliased classifier was not found');
  });
});
