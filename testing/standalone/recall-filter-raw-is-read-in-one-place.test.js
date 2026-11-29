/**
 * A recall filter's raw predicate is read in one place: `rawFilterFor` in `server/src/brain/recall-filter.ts` (Q-996).
 *
 * ## What it prevents
 *
 * A quantity filter is rewritten per space and per kind (`brain/quantity-filter.ts`): the caller's predicate stays in `__raw`, and what each
 * kind of record is compared by is in `__byKind`. A channel that read `filter.__raw` itself would compare the stored numbers where every
 * other channel compares the value in the usual unit: 600 g missed by one channel and found by the next, in one recall. So the two fields
 * are read by the accessor alone, and this gate refuses `.__raw` or `.__byKind` (or a bracket read of either) in any other tracked server
 * source, comments stripped.
 *
 * Proven by planting `filter.__raw` in `brain/recall.ts`: the gate fails naming it.
 *
 * Run: node --test testing/standalone/recall-filter-raw-is-read-in-one-place.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readTrackedSources } from './_sources.mjs';

const OWNER = 'server/src/brain/recall-filter.ts';
const READ = () => /(?:\.\s*__(?:raw|byKind)\b|\[\s*['"`]__(?:raw|byKind)['"`]\s*\])/g;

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
  const sources = readTrackedSources(['server/src'], { ext: ['.ts'] });

  it('no tracked server source but recall-filter.ts reads __raw or __byKind', () => {
    assert.deepEqual(readsOutsideOwner(sources), [], 'read the filter through rawFilterFor (brain/recall-filter.ts)');
  });

  it('the owner defines the accessor the rule names', () => {
    const owner = sources.find(s => s.file === OWNER);
    assert.ok(owner, `${OWNER} is not a tracked source`);
    assert.match(owner.text, /export function rawFilterFor\(/);
  });

  it('a planted read in brain/recall.ts is found, and a comment naming it is not', () => {
    const recall = sources.find(s => s.file === 'server/src/brain/recall.ts');
    assert.ok(recall);
    const planted = [{ file: recall.file, text: `${recall.text}\nconst leak = (filter as any).__raw;\n` }];
    assert.equal(readsOutsideOwner(planted).length, 1);
    assert.deepEqual(readsOutsideOwner([{ file: recall.file, text: '// filter.__raw is read by rawFilterFor\n' }]), []);
  });
});
