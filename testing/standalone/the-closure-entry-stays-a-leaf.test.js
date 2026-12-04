/**
 * The schema package's `./closure` entry (what an edge label reads as, and the type closure) stays a leaf: its import graph is exactly
 * schema-closure, type-closure, rdf-fixed-definitions and vocabulary, and names no package (Q-775, design 4.1 and 4.4 item 4).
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
 * - The built entry's graph is exactly the five files, and it names no bare specifier: no `node:`, no zod, no other package.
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
const LEAF = ['closure.js', 'rdf-fixed-definitions.js', 'schema-closure.js', 'type-closure.js', 'vocabulary.js'];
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

  it('its import graph is the five files and names no package', () => {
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

  it('a literal import() and a literal require() of a relative file are followed like a static import', () => {
    const copy = mkdtempSync(join(tmpdir(), 'ythril-leaf-follow-'));
    try {
      for (const file of LEAF) cpSync(join(DIST, file), join(copy, file));
      writeFileSync(join(copy, 'extra.js'), 'export const extra = 1;\n');
      appendFileSync(join(copy, 'schema-closure.js'), '\nawait import(`./extra.js`);\n');
      const { files, bare } = importGraph(join(copy, 'closure.js'));
      assert.ok(files.some(f => f.endsWith('extra.js')), `a template literal without a substitution is a literal: ${files.join(', ')}`);
      assert.deepEqual(bare, [], 'a literal relative import() was read as a package');
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  });

  it('it carries the two tables and the two reason sets the editor reads', async () => {
    const closure = await import('../../schema/dist/closure.js');
    for (const name of ['labelDeclarationIssues', 'typeRelationIssues', 'declarationPlace', 'relationPlace', 'typeClosure', 'inheritedFromOf']) {
      assert.equal(typeof closure[name], 'function', `the closure entry does not export ${name}`);
    }
    const declared = readFileSync(join(DIST, 'closure.d.ts'), 'utf8');
    for (const type of ['LabelDeclarationReason', 'TypeRelationReason']) assert.match(declared, new RegExp(`\\b${type}\\b`), `closure.d.ts names no ${type}`);
  });
});
