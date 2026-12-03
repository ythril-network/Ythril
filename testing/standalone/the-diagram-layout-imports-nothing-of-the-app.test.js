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

/** Every module specifier a TypeScript source names: `import … from`, `export … from`, a bare `import '…'` and a dynamic `import('…')`. */
function specifiersOf(text) {
  return [...stripComments(text).matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"]([^'"]+)['"]/g)].map((m) => m[1]);
}

/** The imports of `files` (repo paths under {@link FOLDER}) that reach outside the folder, as `file: specifier` lines. */
function importsOutsideTheFolder(files) {
  const out = [];
  for (const { file, text } of files) {
    for (const spec of specifiersOf(text)) {
      if (spec.startsWith('.')) {
        const target = posix.normalize(posix.join(posix.dirname(file), spec));
        if (!target.startsWith(`${FOLDER}/`)) out.push(`${file}: ${spec}`);
      } else if (!(file.endsWith('.spec.ts') && PACKAGES_IN_SPECS.has(spec))) out.push(`${file}: ${spec}`);
    }
  }
  return out;
}

describe('the diagram layout imports nothing of the app', () => {
  const tree = readTrackedSources(FOLDER, { ext: ['.ts'], floor: 8 });

  it('names each planted import of Angular, rxjs or a page, and not the same imports in a comment', () => {
    const victim = tree.find((f) => f.file === `${FOLDER}/placement-3d.ts`);
    assert.ok(victim, `${FOLDER}/placement-3d.ts is not tracked: re-anchor this plant`);
    const planted = [
      "import { Component } from '@angular/core';",
      "import { x } from '../../pages/x';",
      "export { map } from 'rxjs/operators';",
      "// import { Injectable } from '@angular/core';",
      "/* import { y } from '../../pages/y'; import { of } from 'rxjs'; */",
    ].join('\n');
    const found = importsOutsideTheFolder(tree.map((f) => (f === victim ? { file: f.file, text: `${planted}\n${f.text}` } : f)));
    console.log(`planted in ${victim.file}: ${found.length} found (${found.join('; ')})`);
    assert.deepEqual(found, [`${victim.file}: @angular/core`, `${victim.file}: ../../pages/x`, `${victim.file}: rxjs/operators`]);
  });

  it('finds no import outside the folder in any tracked file of it', () => {
    const found = importsOutsideTheFolder(tree);
    console.log(`${tree.length} tracked files under ${FOLDER}, ${found.length} imports outside it`);
    assert.deepEqual(found, []);
  });

  it("has an index.ts whose docblock says what the module answers and what it prevents, and exports the engine's three modules", () => {
    const index = tree.find((f) => f.file === `${FOLDER}/index.ts`);
    assert.ok(index, `${FOLDER}/index.ts is not tracked`);
    const doc = index.text.match(/^\/\*\*[\s\S]*?\*\//)?.[0] ?? '';
    assert.match(doc, /## What it answers/);
    assert.match(doc, /## What it prevents/);
    const reexports = [...stripComments(index.text).matchAll(/\bexport\s*\*\s*from\s*'([^']+)'/g)].map((m) => m[1]).sort();
    assert.deepEqual(reexports, ['./focus-plane', './orthogonal-router', './placement-3d']);
  });
});
