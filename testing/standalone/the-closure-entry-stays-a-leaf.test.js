/**
 * The schema package's `./closure` entry (what an edge label reads as, and the type closure) stays a leaf: its import graph is exactly
 * the files `LEAF` lists, and names no package (Q-775, design 4.1 and 4.4 item 4).
 *
 * ## What it prevents
 *
 * The editor judges a draft by the package's own tables (`labelDeclarationIssues`, `typeRelationIssues`) and words a refusal by the
 * package's reasons, so it reads them through a browser entry instead of a copy. The package's main entry is not browser-safe (`node:util`,
 * zod). One import added to type-closure.ts or schema-closure.ts (a helper moved, a re-export widened) would pull the validator, zod or a Node
 * module into the settings popup's chunk unseen: measured like the companions entry, from the built graph, and held to the file set itself.
 *
 * ## What holds
 *
 * - `schema/package.json` exports `./closure` with its types and its import.
 * - The built entry's graph is exactly those files, and it names no bare specifier: no `node:`, no zod, no other package.
 * - The walker is proven on `validate.js`, whose graph reaches zod, so a walker that reads nothing cannot pass.
 * - A dynamic `import()` the walker cannot read to a name (a template literal with a substitution) and any `require()` are named as bare
 *   specifiers, so the gate is red for them: a mutation plants both in a copy of the leaf (Q-775 review S1).
 *
 * Run: node --test testing/standalone/the-closure-entry-stays-a-leaf.test.js   (after `npm --prefix schema run build`)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdtempSync, cpSync, appendFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { importGraph, isNodeBuiltin } from './_import-graph.mjs';

const ROOT = process.cwd();
const DIST = join(ROOT, 'schema/dist');
const LEAF = [
  'closure.js', 'hierarchy.js', 'lru-map.js', 'names-in-a-refusal.js', 'object-internal-keys.js', 'plain-object.js', 'property-conflicts.js',
  'rdf-fixed-definitions.js', 'schema-closure.js', 'type-closure.js', 'type-fold.js', 'vocabulary.js',
];
const names = (files) => files.map(f => f.slice(DIST.length + 1).replace(/\\/g, '/')).sort();

describe('the closure entry stays a leaf', () => {
  it('the package exports ./closure', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'schema/package.json'), 'utf8'));
    assert.deepEqual(pkg.exports['./closure'], { types: './dist/closure.d.ts', import: './dist/closure.js' });
  });

  it('the walker reaches zod from validate.js, so it reads what it walks', () => {
    const { bare } = importGraph(join(DIST, 'validate.js'));
    assert.ok(bare.some(b => b.spec === 'zod' || b.spec.startsWith('zod/')), `found ${bare.map(b => b.spec).join(', ')}`);
  });

  it('its import graph is the leaf set and names no package', () => {
    const entry = join(DIST, 'closure.js');
    assert.ok(existsSync(entry), 'schema/dist/closure.js is not built: the entry does not exist');
    const { files, bare } = importGraph(entry);
    assert.deepEqual(names(files), LEAF, 'the closure entry reaches another file than its leaf set');
    assert.deepEqual(bare.filter(b => isNodeBuiltin(b.spec)), [], 'a Node built-in reached the closure entry');
    assert.deepEqual(bare, [], 'the closure entry imports a package');
  });

  // Q-775 review S1: the walker read `import 'x'`, `from 'x'` and `import('x')` and missed a template literal and `require(`, so a leaf could grow a
  // package through either and stay green. A call it cannot read to a name is named as an import it cannot place, which the gate refuses.
  it('mutation: a template-literal import() and a require() planted in a copy of the leaf make the gate red', () => {
    const copy = mkdtempSync(join(tmpdir(), 'ythril-leaf-mutation-'));
    try {
      for (const file of LEAF) cpSync(join(DIST, file), join(copy, file));
      appendFileSync(join(copy, 'schema-closure.js'), '\nconst later = "util";\nawait import(`node:${later}`);\nconst fs = require("node:fs");\n');
      const { bare } = importGraph(join(copy, 'closure.js'));
      assert.notDeepEqual(bare, [], 'the gate\'s own assertion (no bare specifier) still holds with a computed import() and a require() in the leaf');
      assert.ok(bare.some(b => /^import\(/.test(b.spec)), `the computed import() is not found: ${JSON.stringify(bare)}`);
      assert.ok(bare.some(b => /^require\(/.test(b.spec)), `the require() is not found: ${JSON.stringify(bare)}`);
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  });

  it('a literal import() of a relative file is followed like a static import, and a require() of one is named, never followed', () => {
    const copy = mkdtempSync(join(tmpdir(), 'ythril-leaf-follow-'));
    try {
      for (const file of LEAF) cpSync(join(DIST, file), join(copy, file));
      writeFileSync(join(copy, 'extra.js'), 'export const extra = 1;\n');
      appendFileSync(join(copy, 'schema-closure.js'), '\nawait import(`./extra.js`);\n');
      const { files, bare } = importGraph(join(copy, 'closure.js'));
      assert.ok(files.some(f => f.endsWith('extra.js')), `a template literal without a substitution is a literal: ${files.join(', ')}`);
      assert.deepEqual(bare, [], 'a literal relative import() was read as a package');

      // A require() is not followed (a built ES module has none): it is named, so the gate that holds `bare` to [] is red for it.
      writeFileSync(join(copy, 'other.js'), 'export const other = 1;\n');
      appendFileSync(join(copy, 'schema-closure.js'), '\nconst viaRequire = require("./other.js");\n');
      const required = importGraph(join(copy, 'closure.js'));
      assert.ok(!required.files.some(f => f.endsWith('other.js')), `a require() was followed: ${required.files.join(', ')}`);
      assert.ok(required.bare.some(b => b.spec === 'require("./other.js")'), `the require() is not named: ${JSON.stringify(required.bare)}`);
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  });

  // Review P2: the specifier's class left `$` out of every quote, so `from './a$b.js'` was read by neither pattern. A `$` can only open a substitution in a
  // backtick string; a quote's own class stops at that quote.
  it('mutation: a static import or re-export whose path holds a $ is read, a relative one followed and a package named', () => {
    const copy = mkdtempSync(join(tmpdir(), 'ythril-leaf-dollar-'));
    try {
      for (const file of LEAF) cpSync(join(DIST, file), join(copy, file));
      writeFileSync(join(copy, 'a$b.js'), 'export const dollar = 1;\n');
      appendFileSync(join(copy, 'schema-closure.js'), '\nimport { dollar } from "./a$b.js";\nexport * from \'pkg$x\';\nimport quoted from \'it"s\';\n');
      const { files, bare } = importGraph(join(copy, 'closure.js'));
      assert.ok(files.some(f => f.endsWith('a$b.js')), `a relative path with a $ was not followed: ${files.join(', ')}`);
      assert.ok(bare.some(b => b.spec === 'pkg$x'), `a package with a $ was not named: ${JSON.stringify(bare)}`);
      assert.ok(bare.some(b => b.spec === 'it"s'), `a path holding the other quote was not named: ${JSON.stringify(bare)}`);
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  });

  // Review Pc: the calls pattern read `import (` and `require(` inside a string, so a leaf message that says either turned the gate red; and a call inside
  // a template's substitution is code, which must still be read.
  it('the words import( and require( inside a string are not a call, and a call inside a template substitution is', () => {
    const copy = mkdtempSync(join(tmpdir(), 'ythril-leaf-strings-'));
    try {
      for (const file of LEAF) cpSync(join(DIST, file), join(copy, file));
      appendFileSync(join(copy, 'schema-closure.js'),
        '\nexport const said = ["use import(x) here", \'or require(y) there\', `an import (z) and a require(w)`];\n');
      assert.deepEqual(importGraph(join(copy, 'closure.js')).bare, [], 'a message that names import( or require( turned the gate red');
      appendFileSync(join(copy, 'schema-closure.js'), '\nexport const hidden = `text ${await import(name)} more`;\n');
      const { bare } = importGraph(join(copy, 'closure.js'));
      assert.ok(bare.some(b => b.spec === 'import(<computed>)'), `a call in a template substitution was not read: ${JSON.stringify(bare)}`);
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  });

  // Fix round 3, H3: the walker read the source with hand-written scanners (a comment stripper and a string masker) that each missed a shape, so a leaf could
  // pull a package in unseen. It now reads the file with the TypeScript parser, which knows regex literals, continued strings and comment openers inside
  // strings. Each row plants one shape before a call or a static import the gate must still name.
  const SHAPES = [
    ['a regex literal holding a backtick', 'const re = /`/;\nconst fs = require("node:fs");\n', b => b.spec === 'require("node:fs")'],
    ['a regex literal holding a backtick, then a template', 'const re = /`/;\nconst fs = require("node:fs");\nconst t = `x`;\n', b => b.spec === 'require("node:fs")'],
    ['a regex literal ending in two slashes, then a static import', 'const re = /\\//; import os from "node:os";\n', b => b.spec === 'node:os'],
    ['a string continued over a line end', 'const s = "a\\\nb"; const fs = require("node:fs");\n', b => b.spec === 'require("node:fs")'],
    ['a // inside a string', 'const p = "a//b"; const fs = require("node:fs");\n', b => b.spec === 'require("node:fs")'],
    ['a /* inside a string, its closer in another', 'const p = "/*"; const fs = require("node:fs"); const q = "*/";\n', b => b.spec === 'require("node:fs")'],
    ['a // inside a string, then a computed import()', 'const p = "a//b"; await import(name);\n', b => b.spec === 'import(<computed>)'],
    ['a // inside a string, then a static import', 'const p = "a//b"; import path from "node:path";\n', b => b.spec === 'node:path'],
  ];
  for (const [shape, code, named] of SHAPES) {
    it(`mutation: ${shape} before a call the gate must name is still named`, () => {
      const copy = mkdtempSync(join(tmpdir(), 'ythril-leaf-shape-'));
      try {
        for (const file of LEAF) cpSync(join(DIST, file), join(copy, file));
        appendFileSync(join(copy, 'schema-closure.js'), `\n${code}`);
        const { bare } = importGraph(join(copy, 'closure.js'));
        assert.ok(bare.some(named), `the gate does not name the call: ${JSON.stringify(bare)}`);
      } finally {
        rmSync(copy, { recursive: true, force: true });
      }
    });
  }

  it('it carries the two tables and the two reason sets the editor reads', async () => {
    const closure = await import('../../schema/dist/closure.js');
    for (const name of ['labelDeclarationIssues', 'typeRelationIssues', 'declarationPlace', 'relationPlace', 'typeClosure', 'inheritedFromOf']) {
      assert.equal(typeof closure[name], 'function', `the closure entry does not export ${name}`);
    }
    const declared = readFileSync(join(DIST, 'closure.d.ts'), 'utf8');
    for (const type of ['LabelDeclarationReason', 'TypeRelationReason']) assert.match(declared, new RegExp(`\\b${type}\\b`), `closure.d.ts names no ${type}`);
  });
});
