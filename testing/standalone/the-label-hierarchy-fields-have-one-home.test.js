/**
 * The two fields of the label hierarchy, `subLabelOf` and `equivalentLabel` (Q-778), are listed in one place: `schema/src/schema-closure.ts`.
 *
 * ## The defect this prevents
 *
 * The bundle-278 build wrote the pair as a list four times (the schema's own, the RDF reader's, the meta scope table's, the client's). A fifth
 * field added to the hierarchy would then be read by the closure and missed by the reader that builds a label from an RDF file, or by the scope
 * table that refuses it on another kind: one door would name or read labels differently from the others. The list is exported once from the
 * schema package (`LABEL_HIERARCHY_FIELDS`) and every other site imports it.
 *
 * ## The check
 *
 * - Scope from git: every tracked `.ts` file under `schema/src`, `server/src` and `client/src`, test files and the client's test harness left
 *   out, `server/src/rdf/star/` never read, comments blanked with line numbers kept.
 * - An array literal that holds both names as string literals of its own (a nested array's are its own) is a copy, and so is a union of string
 *   literals that names both (`'subLabelOf' | 'equivalentLabel'`, also as the keys of a `Record<...>`): a fifth field would be missed by the type
 *   the way it is missed by the list. The one module that may hold either is `schema/src/schema-closure.ts`, which must hold the list (a lint that
 *   reads nothing passes nothing). A site that needs the names as a type writes `(typeof LABEL_HIERARCHY_FIELDS)[number]`.
 * - An object literal keyed by both names (a table of a value per field) is not flagged: its values differ per field and the schema's own shape
 *   (`space-meta.ts`) must spell the keys.
 * - The client reads the package only through the lazy `core/companion-rules.ts` (`only-companion-rules-imports-the-schema-entries`), so it
 *   cannot take the list by value at load. Its one mirror, `LABEL_HIERARCHY_FIELDS` in `core/type-relations.ts`, is the single exception and is
 *   held equal to the package's list by a second assertion here, so it cannot drift.
 * - The detection is proven by planting a copy in each form a copy takes.
 *
 * Run: node --test testing/standalone/the-label-hierarchy-fields-have-one-home.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { trackedSources, isTestFile, REPO_ROOT, SERVER_CODE_ROOTS } from './_sources.mjs';
import { blankComments } from './_strip-comments.mjs';

const HOME = 'schema/src/schema-closure.ts';
/** The client's mirror of the list: the package cannot be imported by value outside the lazy module. */
const CLIENT_MIRROR = 'client/src/app/core/type-relations.ts';
const NAMES = ['subLabelOf', 'equivalentLabel'];
const EMBARGO = 'server/src/rdf/star/';

const sources = () => trackedSources([...SERVER_CODE_ROOTS, 'client/src'], { ext: ['.ts'], floor: 300 })
  .filter(f => !isTestFile(f) && !f.startsWith('client/src/app/testing/') && !f.startsWith(EMBARGO))
  .map(file => ({ file, text: readFileSync(join(REPO_ROOT, file), 'utf8') }));

/** The text of an array literal outside its nested brackets: the strings it holds itself. */
function ownText(src, open) {
  let depth = 0;
  let own = '';
  for (let i = open; i < src.length; i++) {
    const ch = src[i];
    if (ch === '[') depth++;
    else if (ch === ']') { depth--; if (depth === 0) return { own, end: i }; }
    else if (depth === 1) own += ch;
  }
  return null;
}

const quoted = (text, name) => new RegExp(String.raw`(['"\x60])${name}\1`).test(text);

/** A union of string literals: `'a' | 'b' | 'c'`. */
const UNION = /(['"\x60])\w+\1(?:\s*\|\s*(['"\x60])\w+\2)+/g;

/** Each `file:line` where a source holds an array literal or a union type naming both fields. */
export function copiesIn({ file, text }) {
  const src = blankComments(text);
  const hits = [];
  for (const m of src.matchAll(UNION)) {
    if (NAMES.every(n => quoted(m[0], n))) hits.push(`${file}:${src.slice(0, m.index).split('\n').length}`);
  }
  for (let i = src.indexOf('['); i !== -1; i = src.indexOf('[', i + 1)) {
    const span = ownText(src, i);
    if (span && NAMES.every(n => quoted(span.own, n))) hits.push(`${file}:${src.slice(0, i).split('\n').length}`);
  }
  return hits;
}

describe('the label hierarchy fields have one home', () => {
  const all = sources();

  it('the home holds the list, and the scan read the three trees', () => {
    const home = all.find(s => s.file === HOME);
    assert.ok(home, `${HOME} is not tracked`);
    assert.equal(copiesIn(home).length >= 1, true, `${HOME} holds no array of both names: the one home must`);
    for (const root of ['schema/src/', 'server/src/', 'client/src/']) assert.ok(all.some(s => s.file.startsWith(root)), `no source read under ${root}`);
    assert.ok(!all.some(s => s.file.startsWith(EMBARGO)), 'the embargoed tree was read');
  });

  it('flags a copy in each form it takes', () => {
    for (const text of [
      "const A = ['subLabelOf', 'equivalentLabel'] as const;",
      'const A = Object.freeze(["subLabelOf", "equivalentLabel"] as const);',
      "const A = new Set(['inverseOf', 'subLabelOf',\n  'equivalentLabel']);",
      "const A = [...['x'], 'equivalentLabel', 'subLabelOf'];",
      "...['subLabelOf', 'equivalentLabel'].map(path => path),",
      "type F = 'subLabelOf' | 'equivalentLabel';",
      "const T: Readonly<Record<'equivalentLabel' | 'x' | 'subLabelOf', number>> = {};",
    ]) assert.equal(copiesIn({ file: 'planted.ts', text }).length, 1, text);
    for (const text of [
      "const A = ['subLabelOf'];",
      "const A = ['subLabelOf'], B = ['equivalentLabel'];",
      "// ['subLabelOf', 'equivalentLabel']\nconst A = 1;",
      "const A = [['subLabelOf'], ['equivalentLabel']];",
      "const A = o['subLabelOf'] ?? o['equivalentLabel'];",
      "type F = 'subLabelOf' | 'x'; type G = 'equivalentLabel' | 'y';",
      "type F = (typeof LABEL_HIERARCHY_FIELDS)[number];",
      "const A = { subLabelOf: 1, equivalentLabel: 2 };",
    ]) assert.deepEqual(copiesIn({ file: 'planted.ts', text }), [], text);
  });

  it('no source but the home (and the client\'s mirror) lists both names', () => {
    const copies = all.filter(s => s.file !== HOME && s.file !== CLIENT_MIRROR).flatMap(copiesIn);
    assert.deepEqual(copies, [], `import LABEL_HIERARCHY_FIELDS from ${HOME} (the schema package) instead of listing the pair again`);
  });

  it('the client mirror is the one other list, and it equals the package\'s', () => {
    const mirror = all.find(s => s.file === CLIENT_MIRROR);
    const home = all.find(s => s.file === HOME);
    assert.ok(mirror && home, 'a file of the check is not tracked');
    assert.equal(copiesIn(mirror).length, 1, `${CLIENT_MIRROR} lists the pair once`);
    const listOf = (text) => [...blankComments(text).matchAll(/LABEL_HIERARCHY_FIELDS\s*=\s*(?:Object\.freeze\()?\[([^\]]*)\]/g)]
      .map(m => [...m[1].matchAll(/(['"])(\w+)\1/g)].map(x => x[2]));
    assert.deepEqual(listOf(home.text), [NAMES], `${HOME} does not export LABEL_HIERARCHY_FIELDS as ${NAMES.join(', ')}`);
    assert.deepEqual(listOf(mirror.text), [NAMES], `${CLIENT_MIRROR} differs from the package's list`);
  });
});
