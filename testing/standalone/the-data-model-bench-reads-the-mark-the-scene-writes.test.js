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

/**
 * The bench reads the attributes the scene's test hook writes (Q-1118, V8). The scene draws on one canvas; what it drew reaches the bench only
 * through the display:none hook list (scene-3d.component.ts, rendered under the page global `ythrilSceneHook`), one item per box and line with
 * `data-*` attributes. The bench is plain JavaScript and repeats each name: an attribute renamed or dropped in the component leaves the bench
 * reading `undefined`, which turns into NaN and into a row that reads as measured. This derives the names from both files and holds every name
 * the bench reads to one the component writes, and the bench's switch to the component's.
 */
const SCENE_TS = 'client/src/app/pages/brain/data-model/scene-3d.component.ts';
const HOOK_TS = 'client/src/app/pages/brain/data-model/scene-hook.ts';
const BENCH_HOOK_FILES = [BENCH];
/** `data-*` names a component template writes: `[attr.data-x]` bindings and bare `data-x` attributes on its elements. */
const writtenNames = (text) => [...new Set([...text.matchAll(/\[attr\.data-([a-z][a-z0-9-]*)\]/g), ...text.matchAll(/<[a-z][\w-]*\s+data-([a-z][a-z0-9-]*)[\s>]/g)].map((m) => m[1]))].sort();
/**
 * `data-*` names a bench script reads: `[data-x` in selectors, `dataset.x` / `dataset['x']`, and `d.x` where `d` was given a dataset
 * (`const d = e.dataset`); camel case back to the attribute's.
 */
const readNames = (text) => {
  const kebab = (s) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
  const src = code(text);
  const aliases = [...new Set([...src.matchAll(/\b(\w+)\s*=\s*[^;,=]*?\.dataset\b/g)].map((m) => m[1]))];
  const viaAlias = aliases.flatMap((a) => [...src.matchAll(new RegExp(`\\b${a}\\.([a-zA-Z][a-zA-Z0-9]*)`, 'g'))].map((m) => m[1]));
  return [...new Set([...[...src.matchAll(/\[data-([a-z][a-z-]*)/g)].map((m) => m[1]),
    ...[...src.matchAll(/dataset(?:\.([a-zA-Z][a-zA-Z0-9]*)|\[['"]([a-z-]+)['"]\])/g)].map((m) => m[1] ?? m[2]), ...viaAlias].map(kebab))].sort();
};

describe('the data model bench reads the attributes the scene hook writes', () => {
  it('the readers find written and read attribute names, in code only', () => {
    assert.deepEqual(writtenNames('<li data-box [attr.data-node]="x" [attr.data-at-x]="y" [attr.data-x1]="z"></li><ul class="a"></ul>'), ['at-x', 'box', 'node', 'x1']);
    assert.deepEqual(readNames("q('li[data-box][data-hover]'); e.dataset.atX; e.dataset['drawn-op']; // e.dataset.inComment"), ['at-x', 'box', 'drawn-op', 'hover']);
    assert.deepEqual(readNames('const d = e.dataset, n = 1; use(d.node, +d.x1, d.drawnOp); const cd = q()?.dataset ?? {}; cd.turn;'), ['drawn-op', 'node', 'turn', 'x1']);
  });

  it('every attribute the bench reads is one the scene hook writes', () => {
    const written = writtenNames(readFileSync(SCENE_TS, 'utf8'));
    assert.ok(written.includes('box') && written.includes('line'), `${SCENE_TS} writes no data-box / data-line hook items`);
    for (const file of BENCH_HOOK_FILES) {
      const read = readNames(readFileSync(file, 'utf8'));
      assert.ok(read.includes('box') && read.includes('line'), `${file} reads no hook item: it is not reading the scene through its hook`);
      const missing = read.filter((n) => !written.includes(n));
      assert.deepEqual(missing, [], `${file} reads data-${missing.join(', data-')}, which ${SCENE_TS} does not write`);
    }
  });

  it('the bench turns the hook on through the global the scene reads', () => {
    const global = /globalThis as \{ (\w+)\?: unknown \}\)\.\1 === true/.exec(readFileSync(HOOK_TS, 'utf8'))?.[1];
    assert.ok(global, `${HOOK_TS} reads no page global for the bench`);
    assert.match(code(readFileSync(BENCH, 'utf8')), new RegExp(`\\b${global}\\s*=\\s*true`), `${BENCH} never sets ${global} = true, so the scene renders no hook for it`);
  });
});
