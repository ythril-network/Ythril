/**
 * Judging, folding and reading a schema's hierarchies costs work that follows their size: what all types together inherit (Q-1256).
 *
 * ## What it prevents
 *
 * A check that walks the hierarchy again for each type, for each pair of names on a ring or for each pair of declarations costs the square or the cube of the
 * schema. These calculations run at a save, when a schema arrives from another member, when a space is read for the first time, and in the editor.
 *
 * ## What holds
 *
 * Every shape below is asked at two sizes. The things of a schema are its types, its declared names and what is counted in the size of its hierarchy. One of
 * them costs no more steps at the larger size than at the smaller, and never more than a constant factor explains (`followsTheSize`). The size is counted by
 * the slow reference (`_hierarchy-by-definition.mjs`), so code that counts wrongly cannot grant itself more work. The work is counted, not timed
 * (`_counted-work.mjs`).
 *
 * Run: node --test testing/standalone/a-hierarchy-is-judged-in-work-that-follows-its-size.test.js   (after the schema build)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { countedImport, followsTheSize, workOf } from './_counted-work.mjs';
import { sizeOf } from './_hierarchy-by-definition.mjs';
import { chain, ring, alike, gathered, withProperty } from './_made-up-hierarchies.mjs';

let schema;
const ours = (url) => url.includes('/schema/dist/');
before(async () => {
  schema = await countedImport('../../schema/dist/internal.js');
  assert.equal(typeof schema.typeClosure, 'function', 'the schema package was not loaded');
});

/** What a schema says, in things: its types, the names its relations list, and the parts of its definitions. */
const said = (map) => Object.values(map).reduce((n, s) => n + 1
  + ['subTypeOf', 'equivalentTo', 'disjointWith', 'subLabelOf', 'equivalentLabel'].reduce((k, f) => k + (s[f]?.length ?? 0), 0)
  + (s.endpoints ? (s.endpoints.from?.length ?? 0) + (s.endpoints.to?.length ?? 0) : 0)
  + Object.values(s.propertySchemas ?? {}).reduce((k, p) => k + 1 + (p.enum?.length ?? 0), 0), 0);

const made = new Map();
/** The map `make(n)` and its things, counted once: the slow reference takes most of the time of this file. */
function sized(make, n) {
  if (!made.has(make)) made.set(make, new Map());
  const bySize = made.get(make);
  if (!bySize.has(n)) { const map = make(n); bySize.set(n, { map, things: said(map) + sizeOf(map) }); }
  return bySize.get(n);
}

/** Holds the work of `run` against the size of the map `make(n)`, at both `sizes`. */
const follows = (what, sizes, make, run, check) => followsTheSize(what, sizes, ours, (n) => {
  const { map, things } = sized(make, n);
  return { things, run: () => run(map), check: check && ((value) => check(value, n)) };
});

/** Every answer a reader takes from the closure, for each type once. */
function readAll(map) {
  const closure = schema.typeClosure({ entity: map }, true);
  for (const t of Object.keys(map)) {
    for (const ask of ['ancestorsOf', 'subtypesOf', 'parentsOf', 'childrenOf', 'equivalentsOf', 'readingOf', 'disjointsOf']) closure[ask]('entity', t);
    closure.inheritanceOrder('entity', t);
  }
  return closure;
}

const p = (def) => () => ({ propertySchemas: { p: def } });
const letters = Array.from({ length: 6 }, (_, i) => `v${i}`);
const apart = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`t${i}`, {}]));
/** The shapes of types that each ask for one kind of work, and the sizes they are asked at. */
const SHAPES = [
  ['types without any relation', n => apart(n), [300, 600]],
  ['types in one line', n => chain(n), [60, 120]],
  ['types on one ring', n => ring(n), [40, 80]],
  ['types that are all equivalent, each naming 32 others', n => alike(n), [40, 60]],
  ['a line in which every type declares one property again', n => chain(n, p({ type: 'string' })), [60, 120]],
  ['a line in which every type has a property of its own', n => chain(n, i => ({ propertySchemas: { [`p${i}`]: { type: 'string', required: true } } })), [60, 120]],
  ['a line in which every type adds a pattern to one property', n => chain(n, i => ({ propertySchemas: { p: { type: 'string', pattern: `^.{${i}}` } } })), [60, 120]],
  ['equivalent types that all declare one property', n => withProperty(alike(n), () => ({ p: { type: 'string' } })), [30, 60]],
  ['a long list of values below many short ones', n => ({ ...chain(n, p({ enum: [...letters] })), last: { subTypeOf: [`t${n - 1}`], propertySchemas: { p: { enum: Array.from({ length: 20 * n }, (_, i) => `w${i}`).concat('v5') } } } }), [50, 100]],
  ['one property that many types say alike and some below them more narrowly', n => ({ ...gathered('a', n, p({ type: 'string' })), ...gathered('b', n, p({ type: 'string' })),
    ...Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`own${i}`, { subTypeOf: ['alast', 'blast'], propertySchemas: { p: { type: 'string', enum: ['v0'] } } }])) }), [60, 120]],
  ['types that are each disjoint with the one before', n => Object.fromEntries(Array.from({ length: n }, (_, i) => [`t${i}`, i === 0 ? {} : { disjointWith: [`t${i - 1}`] }])), [300, 600]],
  ['a tree whose leaves are disjoint with one another', n => ({ root: {}, ...Object.fromEntries(Array.from({ length: n }, (_, i) => [`t${i}`, { subTypeOf: ['root'], ...(i % 40 === 0 ? {} : { disjointWith: [`t${i - 1}`] }) }])) }), [300, 600]],
];

describe('the types of one kind', () => {
  for (const [name, make, sizes] of SHAPES) {
    it(`${name}: the check of a save, the fold and every answer of the closure`, () => {
      follows('the check', sizes, make, map => schema.typeRelationIssues({ entity: map }, true));
      follows('the fold', sizes, make, map => schema.effectiveTypeSchemas({ entity: map }, true));
      follows('the answers', sizes, make, readAll);
    });
  }

  it('contradictions that each hide the next one are taken out in one pass', () => {
    // Each `m<i>` meets the contradiction of `Text` and `Number` anew as soon as the one above it has lost its relations.
    const hidden = (n) => ({ Text: { propertySchemas: { p: { type: 'string' } } }, Number: { propertySchemas: { p: { type: 'number' } } },
      ...Object.fromEntries(Array.from({ length: n }, (_, i) => [`m${i}`, { subTypeOf: ['Text', 'Number', ...(i === 0 ? [] : [`m${i - 1}`])] }])) });
    const sizes = [40, 80];
    follows('contradictions, each below the one before, in an arriving schema', sizes, hidden, map => schema.withoutContradictoryRelations({ entity: map }),
      ({ dropped }, n) => assert.equal(dropped.length, n, 'each of them contradicts once the one above it is settled'));
    follows('contradictions in the schema a space runs', sizes, hidden, map => schema.typeClosure({ entity: map }, true), (closure, n) => assert.equal(closure.ignored.length, n));
    follows('the check of contradictions', sizes, hidden, map => schema.typeRelationIssues({ entity: map }, true));
  });

  const saved = (entity, held) => schema.typeSchemasRefusal({ entity }, { library: [], rdf: { before: true, after: true }, reserved: new Set(), ...(held && { before: { entity: held } }) });

  it('a refusal of many contradictions, and a save that finds them all there before it', () => {
    const properties = (type) => ({ propertySchemas: Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`p${i}`, { type }])) });
    const map = (n) => ({ Text: properties('string'), Number: properties('number'), ...Object.fromEntries(Array.from({ length: n }, (_, i) => [`t${i}`, { subTypeOf: ['Text', 'Number'] }])) });
    follows('the refusal of types that contradict 20 times each', [50, 100], map, m => saved(m), (refusal, n) => assert.equal(refusal.causes.total, 20 * n));
    // What was held is judged as well, and each contradiction is looked for in it.
    follows('a save over types that contradict 20 times each', [50, 100], map, m => saved({ ...m, More: {} }, m), refusal => assert.equal(refusal, null));
  });

  it('a save that leaves the lines of the contradicting types as they were asks for none of their contradictions again', () => {
    const properties = (type) => ({ propertySchemas: Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`p${i}`, { type }])) });
    // Each schema has names of its own, so none is known from the one before.
    const made = (name) => ({ Text: properties('string'), Number: properties('number'), ...Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`${name}${i}`, { subTypeOf: ['Text', 'Number'] }])) });
    const refused = workOf(() => saved(made('new')), ours), held = workOf(() => saved({ ...made('held'), More: {} }, made('held')), ours);
    assert.equal(refused.value?.causes.total, 2_000, 'the control: the same schema is refused where nothing of it stood before');
    assert.equal(held.value, null);
    // Both schemas are calculated once, the one before and the one after. The refusal calculates one and tells what it contradicts.
    assert.ok(held.most <= 1.2 * refused.most, `the save takes ${held.most} steps (${held.mostOf}), the refusal of the same schema ${refused.most} (${refused.mostOf})`);
  });

  it('types below the same parents that declare nothing of their own are judged as one', () => {
    const properties = 20, lists = (...values) => ({ propertySchemas: Object.fromEntries(Array.from({ length: properties }, (_, i) => [`p${i}`, { enum: values }])) });
    const stepsFor = (n, name) => {
      const map = { Left: lists('a', 'b'), Right: lists('b', 'c'), ...Object.fromEntries(Array.from({ length: n }, (_, i) => [`${name}${i}`, { subTypeOf: ['Left', 'Right'] }])) };
      const { value, most, mostOf } = workOf(() => schema.typeClosure({ entity: map }, true).ignored, ours);
      assert.deepEqual(value, []);
      return { most, mostOf };
    };
    const few = stepsFor(50, 'a'), more = stepsFor(150, 'b'), each = (more.most - few.most) / 100;
    // Compared anew for each type, every property costs more than twenty steps.
    assert.ok(each <= 10 * properties, `one more type takes ${each} steps (${more.mostOf}) for the ${properties} properties it inherits twice`);
  });

  it('the rules that a line of types hands down', () => {
    // More than fifty rules may not apply to one type, so each type past the fiftieth is refused.
    follows('types with a rule each', [50, 100], n => chain(n, i => ({ rules: { [`r${i}`]: { rule: 'true', message: 'm' } } })), map => saved(map),
      (refusal, n) => assert.equal(refusal?.failed.length ?? 0, Math.max(0, n - 50)));
  });
});

describe('the edge labels', () => {
  const judged = (edge, entity = {}) => schema.labelDeclarationIssues(edge, new Set(), schema.entityAncestorsIn({ entity }, true));
  const renamed = (map) => Object.fromEntries(Object.entries(map).map(([l, { subTypeOf, equivalentTo }]) => [l, { ...(subTypeOf ? { subLabelOf: subTypeOf } : {}), ...(equivalentTo ? { equivalentLabel: equivalentTo } : {}) }]));
  /** The size of a hierarchy of labels is that of the same types: neither passes a definition on here. */
  const LABELS = [
    ['labels without any relation', n => apart(n), [300, 600]],
    ['labels in one line', n => chain(n), [60, 120]],
    ['labels on one ring', n => ring(n), [40, 80]],
  ];
  for (const [name, make, sizes] of LABELS) {
    it(`${name}: the check of a save and every reading`, () => {
      follows('the check', sizes, make, map => judged(renamed(map)));
      follows('the readings', sizes, make, (map) => {
        const edge = renamed(map), readings = schema.labelReadings(edge, new Set(), () => []);
        for (const l of Object.keys(edge)) { readings.superOf(l); readings.readingOf(l); }
      });
    });
  }

  it('the ends of a sub-label are held against its parent in one look at the types above each of them', () => {
    const types = 100, entity = chain(types);
    // Five ends for each label, all deep in the line: each has to be followed up to the one type its parent allows.
    const ends = [1, 2, 3, 4, 5].map(k => types - k);
    followsTheSize('sub-labels with five ends each', [50, 100], ours, (n) => {
      const edge = { all: { endpoints: { to: ['t0'] } }, ...Object.fromEntries(Array.from({ length: n }, (_, i) => [`l${i}`, { subLabelOf: ['all'], endpoints: { to: ends.map(e => `t${e}`) } }])) };
      return { things: said(edge) + said(entity) + sizeOf(entity) + n * ends.reduce((sum, e) => sum + e, 0), run: () => judged(edge, entity), check: issues => assert.deepEqual(issues, []) };
    });
  });

  it('the types are asked for nothing by a sub-label that lists no ends, or only ends its parent lists too', () => {
    let asked = 0;
    const types = Object.assign(() => { asked++; return []; }, { areTooLarge: () => { asked++; return false; } });
    const all = { open: {}, all: { endpoints: { to: ['t0'] } }, bare: { subLabelOf: ['open'] }, none: { subLabelOf: ['all'] }, same: { subLabelOf: ['all'], endpoints: { to: ['t0'] } } };
    const reasons = (edge) => schema.labelDeclarationIssues(edge, new Set(), types).map(i => [i.label, i.reason]);
    assert.deepEqual([reasons(all), asked], [[['none', 'endpoints-outside-parent']], 0]);
    assert.deepEqual(reasons({ all: all.all, other: { subLabelOf: ['all'], endpoints: { to: ['t1'] } } }), [['other', 'endpoints-outside-parent']]);
    assert.ok(asked > 0, 'an end the parent does not list was not looked up');
  });

  it('32 missing parents for each label are named without a search through all labels', () => {
    followsTheSize('labels with 32 missing parents each', [100, 200], ours, (n) => {
      const edge = Object.fromEntries(Array.from({ length: n }, (_, i) => [`l${i}`, { inverseOf: `i${i}`, subLabelOf: Array.from({ length: 32 }, (__, k) => `gone${i}_${k}`) }]));
      return { things: said(edge), run: () => judged(edge), check: issues => assert.equal(issues.length, n) };
    });
  });

  it('a label is read from both ends without a search through its whole reading', () => {
    followsTheSize('the members of one reading', [60, 120], ours, (n) => {
      const edge = renamed(chain(n)), readings = schema.labelReadings(edge, new Set(), () => []);
      const reading = readings.readingOf('t0');
      return { things: said(edge) + sizeOf(chain(n)), run: () => { for (const member of reading) readings.readFromBothEnds(member, reading); } };
    });
  });

  it('an arriving label map meets what its receiver holds without a search through all contradictions for each of them', () => {
    followsTheSize('arriving labels', [100, 200], ours, (n) => {
      // Half of the labels of one ring are held as they arrive, and half of the claimants of one name.
      const edge = Object.fromEntries(Array.from({ length: n }, (_, i) => [`l${i}`, { subLabelOf: [`l${(i + 1) % n}`], inverseOf: `i${i >> 1}` }]));
      const held = { typeSchemas: { edge: Object.fromEntries(Object.entries(edge).filter((_, i) => i % 2 === 0)) } };
      return { things: said(edge), run: () => schema.withoutContradictoryDeclarations({ typeSchemas: { edge } }, new Set(), held),
        check: ({ dropped }) => assert.ok(dropped.length >= n / 2, `only ${dropped.length} places were settled`) };
    });
  });
});
