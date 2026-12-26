/**
 * What a type reads as in a space keeps nothing for a type the space never declared, and the hierarchy a meta answers lists the direct links only
 * (Q-771; sweeps A and B: SA3, SB5).
 *
 * ## What it prevents
 *
 * - **SA3.** A `filter` names any `type` the caller sends. The reading asked the closure, which memoised an answer per name, so a caller naming
 *   a million made-up types grew the memo of the space's schema version without end. A type the space does not declare reads as itself without
 *   the closure being asked.
 * - **SB5.** `typeHierarchy` listed each type's every ancestor and every subtype: N^2 names for a chain of N, on every `space_meta` answer. It lists
 *   each type's direct `parents`, direct `children` and `equivalents`; the full closure is derived by walking them.
 *
 * ## What holds
 *
 * - `typeReadingOf(...)(undeclared)` is `[undeclared]` and adds no memo entry; a declared type reads as its closure.
 * - `hierarchyOf` of a four-type chain lists each type's neighbours only, keyed per kind, a type with no link not listed.
 * - Q-775: `disjointWith` lists the disjointness declared on either side of the type, never one the closure derives.
 * - Q-1256: `ignored` names what the space leaves out, of its edge labels as of its types. A save that is taken although it contradicts says so there.
 *   The many fields of a kind past its limit come last, so they never push a single contradiction out of the list.
 *
 * Run: node --test testing/standalone/a-type-reading-keeps-nothing-for-an-undeclared-type-and-lists-direct-links.test.js   (after the schema and server builds)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { HIERARCHY_SIZE_MAX } from '../../schema/dist/internal.js';
import { chain } from './_made-up-hierarchies.mjs';
import { tempInstanceDir, removeInstanceDir } from './_vote-round-instance.mjs';

let reading, validation, dir;
after(() => removeInstanceDir(dir));
before(async () => {
  // The root the server modules read when they load: a folder of this run's own, never a path of the machine the test was written on.
  dir = tempInstanceDir('ythril-type-reading-');
  validation = await import('../../server/dist/spaces/schema-validation.js');
  reading = await import('../../server/dist/spaces/type-reading.js');
});

const effective = () => validation.resolveMetaRefs({
  rdf: { enabled: true },
  typeSchemas: { entity: { A: {}, B: { subTypeOf: ['A'] }, C: { subTypeOf: ['B'] }, D: { subTypeOf: ['C'] }, X: { equivalentTo: ['D'] }, Rock: {} } },
});

describe('a type reading keeps nothing for an undeclared type, and the hierarchy lists direct links', () => {
  it('SA3: an undeclared type reads as itself and adds no memo entry; a declared one reads as its closure', () => {
    const meta = effective();
    const closure = validation.typeClosureOf(meta);
    const read = reading.typeReadingOf(meta, 'entities', false);
    const before = closure.memoSize();
    for (let i = 0; i < 1000; i++) assert.deepEqual(read(`Nope${i}`), [`Nope${i}`]);
    assert.equal(closure.memoSize(), before, `${closure.memoSize() - before} memo entries for types the space never declared`);
    assert.deepEqual([...read('B')].sort(), ['B', 'C', 'D', 'X']);
  });

  it('SB5: the hierarchy lists direct parents, direct children and equivalents, never the closure', () => {
    const hierarchy = reading.hierarchyOf(effective());
    assert.deepEqual(hierarchy?.entity?.A, { parents: [], children: ['B'], equivalents: [], disjointWith: [] });
    assert.deepEqual(hierarchy?.entity?.B, { parents: ['A'], children: ['C'], equivalents: [], disjointWith: [] });
    assert.deepEqual(hierarchy?.entity?.C, { parents: ['B'], children: ['D'], equivalents: [], disjointWith: [] }, 'C lists B and D, not A');
    assert.deepEqual(hierarchy?.entity?.D, { parents: ['C'], children: [], equivalents: ['X'], disjointWith: [] }, 'D lists C, not B and A');
    assert.deepEqual(hierarchy?.entity?.X, { parents: [], children: [], equivalents: ['D'], disjointWith: [] });
    assert.equal(hierarchy?.entity?.Rock, undefined, 'a type with no link is not listed');
  });

  it('Q-775 (O-4 a): disjointWith lists the direct declarations on either side, never the closure, and a disjoint type alone is listed', () => {
    const meta = validation.resolveMetaRefs({
      rdf: { enabled: true },
      typeSchemas: { entity: { Animal: {}, Cat: { subTypeOf: ['Animal'] }, Plant: { disjointWith: ['Animal'] }, Rock: {}, Stone: { disjointWith: ['Rock'] } } },
    });
    const hierarchy = reading.hierarchyOf(meta);
    assert.deepEqual(hierarchy?.entity?.Plant, { parents: [], children: [], equivalents: [], disjointWith: ['Animal'] });
    assert.deepEqual(hierarchy?.entity?.Animal, { parents: [], children: ['Cat'], equivalents: [], disjointWith: ['Plant'] }, 'declared on the other side');
    assert.deepEqual(hierarchy?.entity?.Cat?.disjointWith, [], 'Cat is disjoint with Plant through Animal: the closure, not a direct link');
    assert.deepEqual(hierarchy?.entity?.Rock, { parents: [], children: [], equivalents: [], disjointWith: ['Stone'] }, 'a type with a disjointness alone is listed');
  });

  it('Q-1256: what the space leaves out is named, a field of an edge label beside the relations of its types', () => {
    const of = (typeSchemas) => reading.hierarchyOf(validation.resolveMetaRefs({ rdf: { enabled: true }, typeSchemas }));
    const all = { endpoints: { to: ['A'] } }, some = (to) => ({ all, some: { subLabelOf: ['all'], endpoints: { to: [to] } } });
    assert.deepEqual(of({ entity: { A: {}, B: {} }, edge: some('B') }), { ignored: ['edge:some.subLabelOf'], ignoredTotal: 1 }, 'the ends of a sub-label lie outside its parent\'s');
    const both = of({ entity: { A: {}, B: {}, Bird: { subTypeOf: ['Nowhere'] } }, edge: some('B') });
    assert.deepEqual([both?.ignored, both?.ignoredTotal], [['edge:some.subLabelOf', 'entity:Bird.subTypeOf'], 2]);
    assert.equal(of({ entity: { A: {}, B: {} }, edge: some('A') }), undefined, 'labels that contradict nothing give a space no hierarchy of types');
  });

  it('Q-1256: a single contradiction is named before the many fields of a kind past its limit, whichever kind that is', () => {
    const of = (typeSchemas) => reading.hierarchyOf(validation.resolveMetaRefs({ rdf: { enabled: true }, typeSchemas }));
    // One line of this many types, or labels, is past the limit, and each but the first has a field nobody reads.
    const linked = Math.floor(Math.sqrt(HIERARCHY_SIZE_MAX)) + 1, line = chain(linked + 1);
    const labels = Object.fromEntries(Object.entries(line).map(([t, { subTypeOf }]) => [t, subTypeOf ? { subLabelOf: subTypeOf } : {}]));
    for (const [past, single, typeSchemas] of [
      ['edge', 'entity:Bird.subTypeOf', { entity: { Bird: { subTypeOf: ['Nowhere'] } }, edge: labels }],
      ['entity', 'edge:some.subLabelOf', { entity: line, edge: { all: { endpoints: { to: ['t0'] } }, some: { subLabelOf: ['all'] } } }],
    ]) {
      const { tooLarge, ignored, ignoredTotal } = of(typeSchemas);
      assert.deepEqual([tooLarge, ignored[0], ignored.length, ignoredTotal], [[past], single, 1_000, linked + 1], `the kind ${past} is past its limit`);
      assert.deepEqual(ignored.slice(1), ignored.slice(1).sort(), 'the rest is sorted');
      assert.ok(ignored.slice(1).every(field => field.startsWith(`${past}:`)));
    }
  });
});
