/**
 * The Data model bench reads the mark the 3D scene writes (bundle-432, Q-1061).
 *
 * ## What it prevents
 *
 * testing/data-model-3d-bench.mjs times a pick from the pointer press to the W3C User Timing mark the scene writes when the pick has settled
 * (client/src/app/pages/brain/data-model/data-model-marks.ts, `DATA_MODEL_MARKS`). The bench is plain JavaScript run against a browser, so it
 * cannot import the TypeScript constant and repeats the name. A mark renamed on one side only leaves the bench waiting for a mark that never
 * comes, and its timeout reads as a slow pick. This reads both files and holds every name the scene writes equal to one the bench reads.
 *
 * Run: node --test testing/standalone/the-data-model-bench-reads-the-mark-the-scene-writes.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const MARKS_TS = 'client/src/app/pages/brain/data-model/data-model-marks.ts';
const BENCH = 'testing/data-model-3d-bench.mjs';

/** Comments stripped, so a name in a docblock neither passes nor fails the gate. */
const code = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
/** The mark names a source spells in its code: every quoted `data-model:<word>` string. */
const markNames = (text) => [...new Set([...code(text).matchAll(/['"`](data-model:[a-z-]+)['"`]/g)].map((m) => m[1]))].sort();

describe('the data model bench reads the mark the scene writes', () => {
  it('the name reader finds quoted mark names in code and nothing else', () => {
    assert.deepEqual(markNames(`const A = 'data-model:selection-settled'; // 'data-model:in-a-comment'\n/** "data-model:in-a-doc" */ const B = "data-model:other";`),
      ['data-model:other', 'data-model:selection-settled']);
  });

  it('every mark the scene writes is a mark the bench reads, and the bench reads no other', () => {
    const scene = markNames(readFileSync(MARKS_TS, 'utf8'));
    assert.ok(scene.length >= 1, `${MARKS_TS} names no mark; the bench needs the settled selection`);
    assert.deepEqual(markNames(readFileSync(BENCH, 'utf8')), scene, `${BENCH} and ${MARKS_TS} spell the mark differently`);
  });
});
