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

/** The imports of `files` (repo paths under {@link FOLDER}) that reach outside the folder, as `file: specifier` lines. */
function importsOutsideTheFolder(files) {
  const out = [];
  for (const { file, text } of files) {
    for (const spec of specifiersOf(text)) {
      if (spec.includes('${')) out.push(`${file}: ${spec}`); // a template with a hole names no path that can be checked
      else if (spec.startsWith('.')) {
        const target = posix.normalize(posix.join(posix.dirname(file), spec));
        if (!target.startsWith(`${FOLDER}/`)) out.push(`${file}: ${spec}`);
      } else if (!(file.endsWith('.spec.ts') && PACKAGES_IN_SPECS.has(spec))) out.push(`${file}: ${spec}`);
    }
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

  it("has an index.ts whose docblock says what the module answers and what it prevents, and exports the engine's four modules", () => {
    const index = tree.find((f) => f.file === `${FOLDER}/index.ts`);
    assert.ok(index, `${FOLDER}/index.ts is not tracked`);
    const doc = index.text.match(/^\/\*\*[\s\S]*?\*\//)?.[0] ?? '';
    assert.match(doc, /## What it answers/);
    assert.match(doc, /## What it prevents/);
    const reexports = [...stripComments(index.text).matchAll(/\bexport\s*\*\s*from\s*'([^']+)'/g)].map((m) => m[1]).sort();
    assert.deepEqual(reexports, ['./focus-plane', './force-layout-3d', './orthogonal-router', './placement-3d']);
  });
});
