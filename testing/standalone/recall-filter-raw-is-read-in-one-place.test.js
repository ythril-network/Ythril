/**
 * A recall filter's raw predicate is read in one place: `rawFilterFor` in `server/src/brain/recall-filter.ts` (Q-996).
 *
 * ## What it prevents
 *
 * A quantity filter is rewritten per space and per kind (`brain/quantity-filter.ts`): the caller's predicate stays in `__raw`, and what each
 * kind of record is compared by is in `__byKind`. A channel that read `filter.__raw` itself would compare the stored numbers where every
 * other channel compares the value in the usual unit: 600 g missed by one channel and found by the next, in one recall. So the two fields
 * are read by the accessor alone, and this gate refuses `.__raw` or `.__byKind` (or a bracket read of either) in any other tracked server
 * source (every root of `SERVER_CODE_ROOTS`), comments stripped, and a destructuring of either (`const { __raw } = filter;`).
 *
 * Proven by planting `filter.__raw` in `brain/recall.ts`: the gate fails naming it.
 *
 * Run: node --test testing/standalone/recall-filter-raw-is-read-in-one-place.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readTrackedSources, SERVER_CODE_ROOTS } from './_sources.mjs';

const OWNER = 'server/src/brain/recall-filter.ts';
/** A member access, a bracket read, or a destructuring (a declaration, an assignment, a typed or defaulted parameter); built fresh per use. */
const READ = () => new RegExp([
  String.raw`\.\s*__(?:raw|byKind)\b`,
  String.raw`\[\s*['"\`]__(?:raw|byKind)['"\`]\s*\]`,
  String.raw`(?:const|let|var)\s*\{[^{}]*\b__(?:raw|byKind)\b[^{}]*\}\s*=`,
  String.raw`\(\s*\{[^{}]*\b__(?:raw|byKind)\b[^{}]*\}\s*(?:=(?!=)|:)`,
].join('|'), 'g');

/** The source without its comments, newlines kept so a line number points at the original. */
function withoutComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' ')).replace(/(^|[^:'"`])\/\/.*$/gm, (m, p) => p + ' '.repeat(m.length - p.length));
}

/** Every read of the two fields outside the owner, as `file:line`. */
function readsOutsideOwner(sources) {
  const out = [];
  for (const { file, text } of sources) {
    if (file === OWNER) continue;
    const src = withoutComments(text);
    for (const m of src.matchAll(READ())) out.push(`${file}:${src.slice(0, m.index).split('\n').length}`);
  }
  return out;
}

describe('a recall filter\'s raw predicate is read by its accessor alone', () => {
  const sources = readTrackedSources(SERVER_CODE_ROOTS, { ext: ['.ts'] });

  it('no tracked server source but recall-filter.ts reads __raw or __byKind', () => {
    assert.deepEqual(readsOutsideOwner(sources), [], 'read the filter through rawFilterFor (brain/recall-filter.ts)');
  });

  it('the owner defines the accessor the rule names', () => {
    const owner = sources.find(s => s.file === OWNER);
    assert.ok(owner, `${OWNER} is not a tracked source`);
    assert.match(owner.text, /export function rawFilterFor\(/);
  });

  it('a planted destructuring is found in each spelling, and a bare object literal is not', () => {
    const recall = sources.find(s => s.file === 'server/src/brain/recall.ts');
    assert.ok(recall);
    for (const planted of ['const { __raw } = filter;', 'let { __byKind: kinds } = filter;', 'function f({ __raw }: RecallFilter) { return __raw; }', '({ __raw } = filter);']) {
      assert.equal(readsOutsideOwner([{ file: recall.file, text: `${recall.text}\n${planted}\n` }]).length, 1, planted);
    }
    const literal = 'perSpace.set(id, { __raw: mongo, __byKind: byKind });\nconst x = { __raw: 1 };\n';
    assert.deepEqual(readsOutsideOwner([{ file: recall.file, text: literal }]), []);
  });

  it('a planted read in brain/recall.ts is found, and a comment naming it is not', () => {
    const recall = sources.find(s => s.file === 'server/src/brain/recall.ts');
    assert.ok(recall);
    const planted = [{ file: recall.file, text: `${recall.text}\nconst leak = (filter as any).__raw;\n` }];
    assert.equal(readsOutsideOwner(planted).length, 1);
    assert.deepEqual(readsOutsideOwner([{ file: recall.file, text: '// filter.__raw is read by rawFilterFor\n' }]), []);
  });
});
