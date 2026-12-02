/**
 * A stored vector carries the configuration that made it: `embedding:` with a value is spelled in ONE module, `brain/stored-vector-fields.ts`,
 * whose `storedVectorFields(result)` gives the vector, its model and its mark `embeddingConfiguration` together (Q-941, bundle-357).
 *
 * ## What it prevents
 *
 * A rebuild that fails keeps a vector only when its mark names the configuration in force. Five writers spelled `{ embedding: result.vector,
 * embeddingModel: result.model }` by hand (the embed job, the merge, the inline write, the derived-text writer and the chunk producer). A
 * sixth that forgot the mark would store vectors no rebuild can tell from those of a previous configuration: they would be unset on the last
 * try of a failing reindex although right, which is the defect Q-941 fixed. So the spelling is a lint: any object key `embedding` given a
 * value outside the one module fails here.
 *
 * ## The rule, read from the tracked sources of `server/src`
 *
 * Comments are stripped and string contents blanked first. A key `embedding:` is a WRITE when its value is an expression that can carry a
 * vector: an identifier, a member read, a call, an array. These are not writes and pass: a type (`number[]`, `unknown`, a capitalised
 * name), an optional key (`embedding?:`, which is a type), a projection or flag (`0`, `1`, `true`), a filter or nested object (`{`), and
 * `undefined` (a removal from an answer). A file whose writes are of another index is a row of the allowlist beside this file, with a
 * reason and a review date.
 *
 * Run: node --test testing/standalone/a-stored-vector-carries-its-configuration.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT, SERVER_CODE_ROOTS, trackedSources } from './_sources.mjs';
import { stripComments, blankComments } from './_strip-comments.mjs';

const HOME = 'server/src/brain/stored-vector-fields.ts';
const ALLOW = JSON.parse(readFileSync(new URL('./a-stored-vector-carries-its-configuration.allow.json', import.meta.url), 'utf8')).entries;

/** String and template contents blanked, line structure kept, so a sentence naming `embedding: x` in a message is not a write. */
function blankStrings(src) {
  return src.replace(/'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`/g, m => m[0] + m.slice(1, -1).replace(/[^\n]/g, ' ') + m[0]);
}

/** Each `embedding:` key given a value that can carry a vector, as `line: text`. Built fresh per call (no shared global regex). */
export function vectorWrites(src) {
  const text = blankStrings(blankComments(src));
  const lines = src.split(/\r?\n/);
  const out = [];
  const key = /(?<![\w$.?])embedding\s*:\s*(?!:)/g;
  for (let m; (m = key.exec(text));) {
    const rest = text.slice(m.index + m[0].length);
    if (/^(undefined\b|null\b|true\b|false\b|\d|\{|['"`]|[A-Z]|number\b|unknown\b|string\b)/.test(rest)) continue;
    const line = text.slice(0, m.index).split('\n').length;
    out.push(`${line}: ${(lines[line - 1] ?? '').trim()}`);
  }
  return out;
}

const SOURCES = trackedSources(SERVER_CODE_ROOTS, { ext: ['.ts'], specs: false, untracked: true, floor: 500 });

describe('a stored vector is spelled in one module, with its configuration', () => {
  it('the module exists and spells the vector, its model and its mark together', () => {
    assert.ok(existsSync(join(REPO_ROOT, HOME)), `${HOME} does not exist: nothing gives a writer the mark with the vector`);
    const src = stripComments(readFileSync(join(REPO_ROOT, HOME), 'utf8'));
    assert.equal(vectorWrites(src).length, 1, `${HOME} should spell the vector exactly once`);
    assert.match(src, /\bembeddingConfiguration\s*:/, `${HOME} does not store the mark beside the vector`);
    assert.match(src, /\bembeddingModel\s*:/, `${HOME} does not store the model beside the vector`);
    assert.match(src, /export function storedVectorFields\s*\(/, `${HOME} exports no storedVectorFields`);
  });

  it('no other source gives `embedding` a value, except the allowlist\'s rows (each one line of one file)', () => {
    const found = SOURCES.filter(f => f !== HOME)
      .flatMap(f => vectorWrites(readFileSync(join(REPO_ROOT, f), 'utf8')).filter(w => !ALLOW.some(e => e.file === f && w.includes(e.match))).map(w => `${f}:${w}`));
    assert.deepEqual(found, [], 'store a vector through storedVectorFields(result) (brain/stored-vector-fields.ts), which adds its model and its mark');
  });

  it('the scan finds a planted write: the module\'s own line, copied into another file, is reported', () => {
    const own = readFileSync(join(REPO_ROOT, HOME), 'utf8').split(/\r?\n/).find(l => vectorWrites(l).length === 1);
    assert.ok(own, 'fixture: the module\'s write line was found');
    assert.equal(vectorWrites(`export const planted = {\n${own}\n};`).length, 1, 'a copy of the write elsewhere would pass the gate');
    assert.deepEqual(vectorWrites('// embedding: result.vector\nconst m = \'embedding: x\';\ntype T = { embedding?: number[]; embedding: number[] };\nf({ embedding: 1 }, { embedding: { $exists: true } });'), [],
      'a comment, a string, a type, a projection or a filter was reported as a write');
  });

  it('the scan finds every shape a hand-written writer takes, and passes the reads and types that look like one', () => {
    const planted = {
      'a quoted key': "const a = { 'embedding': v, embeddingModel: m };",
      'a double-quoted key': 'const a = { "embedding": v };',
      'a computed key': "const a = { $set: { ['embedding']: v } };",
      'the shorthand with its model': 'const a = { embedding, embeddingModel };',
      'the shorthand alone': 'const a = { _id: 1, embedding };',
      'the shorthand after a spread': 'const a = { ...rest, embedding };',
      'a capitalised call': 'const a = { embedding: Array.from(x) };',
      'a typed-array call': 'const a = { embedding: Float32Array.from(x) };',
      'a shouted constant': 'const a = { embedding: STUB_VECTOR };',
      'a member assignment': 'doc.embedding = v;',
      'a bracket assignment': "doc['embedding'] = v;",
      'a multi-line object': 'const a = {\n  name,\n  embedding,\n};',
    };
    for (const [what, src] of Object.entries(planted)) assert.equal(vectorWrites(src).length, 1, `${what} is not reported: ${src}`);
    const passes = {
      'a destructuring': 'const { embedding, name } = row;',
      'a destructuring in a loop': 'for (const { embedding } of rows) use(embedding);',
      'a destructured parameter': 'function f({ embedding }: Row) { return embedding; }',
      'a destructured arrow parameter': 'rows.map(({ embedding }) => embedding);',
      'an import': "import { embedding } from './x.js';",
      'a comparison': 'if (doc.embedding == null || doc.embedding === x) return;',
      'a typed-array type': 'interface R { embedding: Float32Array; other: Array<number> }',
      'a generic type': 'type T = { embedding: Foo<number> | null };',
      'an optional key': 'type T = { embedding?: number[] };',
      'a projection and a removal': "f({ embedding: 0 }, { embedding: 1 }, { 'embedding': 0 }, { $unset: { embedding: '' } });",
      'a string naming it': "const m = 'embedding: x'; const n = \"{ embedding }\";",
      'a comment naming it': '// { embedding, embeddingModel }\n/* doc.embedding = v */',
    };
    for (const [what, src] of Object.entries(passes)) assert.deepEqual(vectorWrites(src), [], `${what} was reported as a write: ${src}`);
  });

  it('every allowlist row has a reason, a review date not passed, and still names a file with a write', () => {
    const today = new Date().toISOString().slice(0, 10);
    for (const e of ALLOW) {
      assert.ok(typeof e.reason === 'string' && e.reason.length > 20, `[${e.file}] has no reason`);
      assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(e.reviewBy ?? '') && e.reviewBy >= today, `[${e.file}] is past its review date (${e.reviewBy})`);
      assert.ok(typeof e.match === 'string' && e.match.length > 10, `[${e.file}] names no line (\`match\`): a row exempts one write, never a whole file`);
      assert.ok(SOURCES.includes(e.file) && vectorWrites(readFileSync(join(REPO_ROOT, e.file), 'utf8')).some(w => w.includes(e.match)), `[${e.file}] no longer has a write of \`${e.match}\`: drop the row`);
    }
    console.log(`allowlist rows: ${ALLOW.length}`);
  });
});
