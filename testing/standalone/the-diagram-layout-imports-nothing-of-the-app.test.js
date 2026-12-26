/**
 * The diagram layout engine stays free of Angular and of the app (Q-1049).
 *
 * ## The rule
 *
 * Every tracked file under `client/src/app/core/diagram-layout/` (the placement, the focus plane, the router, their specs and fixtures) imports
 * only from inside that folder: no `@angular/` package, no `rxjs`, no path that leaves the folder (a page, a service, a component, another core
 * module). Packages are refused too, except `vitest` in a spec: the engine is plain TypeScript over numbers, and the flows' diagram skill is to
 * reuse it outside the client, which any outside import would break. Imports are read with comments stripped, so a docblock that names a page
 * is not an import and a commented-out import is not one either.
 *
 * The graph cloud's folder (`client/src/app/core/graph-cloud/`) is held to the same rule with one addition: it may import the engine's folder
 * (`seededRandom` and the layout itself are the engine's, and the cloud's worker runs them). The engine also keeps ONE generator of seeded
 * numbers: no file of it but `seeded-random.ts` writes a 32-bit generator's range.
 *
 * ## How it is proven
 *
 * The reader runs on the real folder's text with two imports planted (`@angular/core` and `../../pages/x`), plus an `rxjs` one and the same three
 * in a comment, and must name each planted line and nothing else; then on the tree, where it must find nothing. The folder's `index.ts` says in
 * its docblock what the module answers and what it prevents.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { posix } from 'node:path';
import { readTrackedSources } from './_sources.mjs';
import { stripComments } from './_strip-comments.mjs';

const FOLDER = 'client/src/app/core/diagram-layout';
/** Packages a file of the folder may import: the test runner, in a spec only. */
const PACKAGES_IN_SPECS = new Set(['vitest']);
/**
 * The client's test helpers, which a spec only may import like the test runner: they run in the test process, never in the app or its
 * worker (the CPU-time reader the layout and parse budgets use, client/src/app/testing/thread-cpu-time.ts, reads /proc).
 */
const HELPERS_IN_SPECS = 'client/src/app/testing/';

/**
 * Every module specifier a source of the folder names: `import … from`, `export … from`, a bare `import '…'`, a dynamic `import('…')` (a template
 * literal too), `require('…')` and so `import x = require('…')`. The pattern is built per call: a shared global one keeps its position between uses.
 */
function specifiersOf(text) {
  const named = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)(['"`])([^'"`\n]+)\1/g;
  return [...stripComments(text).matchAll(named)].map((m) => m[2]);
}

/**
 * The lines of `files` (repo paths under {@link FOLDER}, specs excluded) that sort with `a < b ? -1 : 1`: for two equal keys it answers 1 both ways,
 * so the order of equal items is the engine's own. A comparator returns 0 for them (the module's `byKey`).
 */
function inconsistentComparators(files) {
  const out = [];
  for (const { file, text } of files) {
    if (file.endsWith('.spec.ts') || !file.endsWith('.ts')) continue;
    for (const line of stripComments(text).split('\n')) if (/\?\s*-1\s*:\s*1\b/.test(line)) out.push(`${file}: ${line.trim()}`);
  }
  return out;
}

/**
 * The imports of `files` (repo paths under `folder`) that reach outside it, as `file: specifier` lines. `allowed` names the other folders a file
 * may import from, each as a repo path with a trailing slash (the graph cloud's: the layout engine).
 */
function importsOutsideTheFolder(files, folder = FOLDER, allowed = []) {
  const out = [];
  for (const { file, text } of files) {
    for (const spec of specifiersOf(text)) {
      if (spec.includes('${')) out.push(`${file}: ${spec}`); // a template with a hole names no path that can be checked
      else if (spec.startsWith('.')) {
        const target = posix.normalize(posix.join(posix.dirname(file), spec));
        const helper = file.endsWith('.spec.ts') && target.startsWith(HELPERS_IN_SPECS);
        if (!helper && ![`${folder}/`, ...allowed].some((prefix) => target.startsWith(prefix))) out.push(`${file}: ${spec}`);
      } else if (!(file.endsWith('.spec.ts') && PACKAGES_IN_SPECS.has(spec))) out.push(`${file}: ${spec}`);
    }
  }
  return out;
}

/**
 * The lines of `files` (non-spec sources of the engine) that write the range of a 32-bit linear congruential generator, 2^32 in any spelling,
 * outside `seeded-random.ts`: a second generator of seeded numbers. Comments are stripped first, so a sentence about the generator is not one.
 */
function secondGenerators(files) {
  const out = [];
  for (const { file, text } of files) {
    if (file.endsWith('.spec.ts') || !file.endsWith('.ts') || file === `${FOLDER}/seeded-random.ts`) continue;
    for (const line of stripComments(text).split('\n')) if (/\b4294967296\b|\b2\s*\*\*\s*32\b|\b0x1_?0000_?0000\b/.test(line)) out.push(`${file}: ${line.trim()}`);
  }
  return out;
}

describe('the diagram layout imports nothing of the app', () => {
  const tree = readTrackedSources(FOLDER, { ext: null, floor: 8 });

  it('reads every tracked file of the folder, not only the .ts ones', () => {
    assert.ok(tree.some((f) => f.file.endsWith('.json')), `${FOLDER} holds a .json fixture the reader must see`);
    assert.ok(tree.some((f) => f.file.endsWith('.ts')));
  });

  it('names each planted import of Angular, rxjs or a page in every form, and not the same imports in a comment', () => {
    const victim = tree.find((f) => f.file === `${FOLDER}/placement-3d.ts`);
    assert.ok(victim, `${FOLDER}/placement-3d.ts is not tracked: re-anchor this plant`);
    const planted = [
      "import { Component } from '@angular/core';",
      "import { x } from '../../pages/x';",
      "export { map } from 'rxjs/operators';",
      "const fs = require('node:fs');",
      "import cp = require('child_process');",
      'const lazy = () => import(`../../pages/z`);',
      'const holed = () => import(`./${name}`);',
      "// import { Injectable } from '@angular/core';",
      "/* import { y } from '../../pages/y'; import { of } from 'rxjs'; const r = require('fs'); */",
    ].join('\n');
    const script = { file: `${FOLDER}/planted-script.js`, text: "module.exports = require('@angular/core');" };
    const found = importsOutsideTheFolder([...tree.map((f) => (f === victim ? { file: f.file, text: `${planted}\n${f.text}` } : f)), script]);
    console.log(`planted in ${victim.file} and ${script.file}: ${found.length} found (${found.join('; ')})`);
    assert.deepEqual(found, [
      `${victim.file}: @angular/core`, `${victim.file}: ../../pages/x`, `${victim.file}: rxjs/operators`, `${victim.file}: node:fs`, `${victim.file}: child_process`,
      `${victim.file}: ../../pages/z`, `${victim.file}: ./\${name}`, `${script.file}: @angular/core`,
    ]);
  });

  it('finds no comparator that answers 1 for two equal keys, in a planted one or in the folder', () => {
    const victim = tree.find((f) => f.file === `${FOLDER}/orthogonal-router.ts`);
    assert.ok(victim, `${FOLDER}/orthogonal-router.ts is not tracked: re-anchor this plant`);
    const bad = 'items.sort((p, q) => (p.key < q.key ? -1 : 1));';
    const planted = inconsistentComparators([{ file: victim.file, text: `${bad}\n// ${bad}\n${victim.text}` }, { file: `${FOLDER}/x.spec.ts`, text: bad }]);
    assert.deepEqual(planted.slice(0, 1), [`${victim.file}: ${bad}`]);
    const found = inconsistentComparators(tree);
    console.log(`${tree.length} tracked files under ${FOLDER}, ${found.length} comparators that are not 0 on equal keys`);
    assert.deepEqual(found, []);
  });

  it('finds no import outside the folder in any tracked file of it', () => {
    const found = importsOutsideTheFolder(tree);
    console.log(`${tree.length} tracked files under ${FOLDER}, ${found.length} imports outside it`);
    assert.deepEqual(found, []);
  });

  it('finds the range of a seeded generator in no file but seeded-random.ts, in a planted copy of the router and in the folder', () => {
    const victim = tree.find((f) => f.file === `${FOLDER}/orthogonal-router.ts`);
    assert.ok(victim, `${FOLDER}/orthogonal-router.ts is not tracked: re-anchor this plant`);
    const copied = 'const step = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };';
    const planted = secondGenerators([
      { file: victim.file, text: `${copied}\n// ${copied}\n${victim.text}` },
      { file: `${FOLDER}/seeded-random.ts`, text: copied },
      { file: `${FOLDER}/x.spec.ts`, text: copied },
      { file: `${FOLDER}/wide.ts`, text: 'const range = 2 ** 32;' },
    ]);
    assert.deepEqual(planted, [`${victim.file}: ${copied}`, `${FOLDER}/wide.ts: const range = 2 ** 32;`]);
    const found = secondGenerators(tree);
    console.log(`${tree.length} tracked files under ${FOLDER}, ${found.length} second generators`);
    assert.deepEqual(found, []);
  });

  it("has an index.ts whose docblock says what the module answers and what it prevents, and exports the engine's modules", () => {
    const index = tree.find((f) => f.file === `${FOLDER}/index.ts`);
    assert.ok(index, `${FOLDER}/index.ts is not tracked`);
    const doc = index.text.match(/^\/\*\*[\s\S]*?\*\//)?.[0] ?? '';
    assert.match(doc, /## What it answers/);
    assert.match(doc, /## What it prevents/);
    const reexports = [...stripComments(index.text).matchAll(/\bexport\s*\*\s*from\s*'([^']+)'/g)].map((m) => m[1]).sort();
    assert.deepEqual(reexports, ['./column-plane', './focus-plane', './focus-plane-routes', './force-layout-3d', './orthogonal-router', './placement-3d', './route-request', './route-steps', './worker-stream']);
  });
});

/**
 * The graph cloud's folder (D-97): its `index.ts` says it imports nothing of Angular, rxjs or the app but the layout engine, so its results are
 * asserted without a browser and its layout runs in a Web Worker, where none of those exist. The same reader, with the engine's folder allowed.
 */
describe('the graph cloud imports nothing of the app but the layout engine', () => {
  const CLOUD = 'client/src/app/core/graph-cloud';
  // The text-field test is a framework-free leaf (bundle-441, S1): the selection reducer and the data-model scene share it.
  // The WebGL2 kit's gl-kit and screen-pick import nothing at all (Q-1118: the cloud's renderer and its pick share them with the data-model
  // scene): named one by one, so the kit's Angular component (unavailable-state.component) stays out of the cloud's folder.
  const ENGINE = [`${FOLDER}/`, 'client/src/app/core/text-field', 'client/src/app/core/webgl2/gl-kit', 'client/src/app/core/webgl2/screen-pick'];
  const cloudTree = readTrackedSources(CLOUD, { ext: null, floor: 8 });

  it('names a planted import of Angular, rxjs, a page or a service, and lets the engine through', () => {
    const victim = cloudTree.find((f) => f.file === `${CLOUD}/layout-cache.ts`);
    assert.ok(victim, `${CLOUD}/layout-cache.ts is not tracked: re-anchor this plant`);
    const planted = [
      "import { Injectable } from '@angular/core';",
      "import { of } from 'rxjs';",
      "import { Store } from '../../../pages/graph/store';",
      "import { BrainStore } from '../brain-store.service';",
      "import { seededRandom } from '../diagram-layout/seeded-random';",
      "// import { x } from '@angular/common';",
    ].join('\n');
    const found = importsOutsideTheFolder(cloudTree.map((f) => (f === victim ? { file: f.file, text: `${planted}\n${f.text}` } : f)), CLOUD, ENGINE);
    console.log(`planted in ${victim.file}: ${found.length} found (${found.join('; ')})`);
    assert.deepEqual(found, [`${victim.file}: @angular/core`, `${victim.file}: rxjs`, `${victim.file}: ../../../pages/graph/store`, `${victim.file}: ../brain-store.service`]);
  });

  it('finds no import outside the folder and the engine in any tracked file of it', () => {
    const found = importsOutsideTheFolder(cloudTree, CLOUD, ENGINE);
    console.log(`${cloudTree.length} tracked files under ${CLOUD}, ${found.length} imports outside it and the engine`);
    assert.deepEqual(found, []);
  });
});
