/**
 * What the schema package makes of a hierarchy is what the definitions of its relations say, for schemas nobody thought of (Q-1256).
 *
 * ## What it prevents
 *
 * The package calculates a hierarchy once, group by group, with lists it keeps and shares. A fault there gives a type a wrong ancestor, forgets a
 * contradiction or counts a size that depends on the order of the keys, and then two members of a network read one schema in two ways. The hand-made
 * cases beside this file each hold one rule; here the package stands against `_hierarchy-by-definition.mjs`, which is slow, follows the definitions
 * word by word and shares no line with it.
 *
 * ## What holds
 *
 * Over drawn schemas, each in both orders of its keys:
 * - a save is told exactly the contradictions the definitions give;
 * - a schema that is merged or arrives loses its contradicting relations from the top down, so a relation stays when the contradiction above it is
 *   settled, and what is left reads as the definitions say: above, below, beside, disjoint;
 * - a type is held to its own definition together with all it inherits;
 * - the size of a hierarchy is the sum of the seven things the guide names.
 *
 * Run: node --test testing/standalone/a-hierarchy-means-what-its-definitions-say.test.js   (after the schema build)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { contradictionsOf, foldedOf, hierarchyOf, orderOf, settledOf, sizeOf } from './_hierarchy-by-definition.mjs';
import { gathered, madeUp, random, turned } from './_made-up-hierarchies.mjs';

let schema;
before(async () => { schema = await import('../../schema/dist/internal.js'); });

const SEED = 525;
const MANY = 600;
/** The drawn schemas, each beside itself with its keys turned round. `Elsewhere` is a type of another kind, `Nowhere` one of none. */
const drawn = (() => { const r = random(SEED); return Array.from({ length: MANY }, () => madeUp(r)).flatMap(map => [map, turned(map)]); })();
const ELSEWHERE = ['Elsewhere'];
const typesOf = (map) => ({ entity: map, fact: { Elsewhere: {} } });
/** The reasons a layer cannot judge alone: what is missing may come with another one. */
const LATER = new Set(['missing', 'other-kind']);

const byName = (xs) => [...xs].sort();
const named = (dropped) => dropped.map(place => `entity:${place}`);
/** Each schema's settled form, made once: the slow part of this file. */
const settled = new Map();
const settle = (map) => settled.get(map) ?? settled.set(map, settledOf(map, ELSEWHERE)).get(map);

describe('over drawn schemas, in both orders of their keys', () => {
  it('a save is told exactly the contradictions the definitions give', () => {
    const met = new Set();
    let without = 0;
    for (const map of drawn) {
      const expected = contradictionsOf(map, ELSEWHERE).map(row => row.join(' | '));
      const told = schema.typeRelationIssues(typesOf(map), true).map(i => [i.type, i.field, i.reason, i.name].join(' | '));
      assert.deepEqual(byName(told), byName(expected), JSON.stringify(map));
      for (const row of expected) met.add(row.split(' | ')[2]);
      if (expected.length === 0) without += 1;
    }
    // The draw has to ask every question, or the comparison says nothing.
    assert.deepEqual(byName(met), ['cycle', 'disjoint-with-equivalent', 'disjoint-with-related', 'enum-empty', 'enum-widens', 'missing', 'other-kind',
      'parents-disagree', 'redefined-carries', 'redefined-type', 'self', 'shared-subtype']);
    assert.ok(without >= MANY / 4, `only ${without} schemas without a contradiction were drawn`);
  });

  it('a merged schema loses its contradicting relations from the top down, and the rest reads as the definitions say', () => {
    let lost = 0;
    for (const map of drawn) {
      const { map: left, dropped } = settle(map);
      const h = hierarchyOf(left), names = Object.keys(map), text = JSON.stringify(map);
      const closure = schema.typeClosure(typesOf(map), true);
      assert.deepEqual([...closure.ignored], named(dropped), text);
      if (dropped.length > 0) lost += 1;
      const below = (t) => names.filter(x => h.ancestors(x).has(t));
      const declares = (xs, ys) => xs.some(x => h.targets(x, 'disjointWith').some(d => ys.includes(d)));
      for (const t of names) {
        const reads = {
          ancestors: closure.ancestorsOf('entity', t), equivalents: closure.equivalentsOf('entity', t), subtypes: closure.subtypesOf('entity', t),
          parents: closure.parentsOf('entity', t), children: closure.childrenOf('entity', t), reading: closure.readingOf('entity', t),
          disjoints: closure.disjointsOf('entity', t), disjoint: names.filter(x => closure.disjoint('entity', t, x)),
          order: closure.inheritanceOrder('entity', t),
        };
        const group = [...h.group(t)];
        const mine = [...h.chain(t)];
        assert.deepEqual(reads, {
          ancestors: byName(h.ancestors(t)), equivalents: byName(group.filter(x => x !== t)), subtypes: byName(below(t)),
          parents: byName(h.targets(t, 'subTypeOf')), children: byName(names.filter(x => h.targets(x, 'subTypeOf').includes(t))),
          reading: byName(new Set(group.flatMap(x => [x, ...below(x)]))),
          disjoints: byName(names.filter(x => declares([t], [x]) || declares([x], [t]))),
          disjoint: names.filter(x => declares(mine, [...h.chain(x)]) || declares([...h.chain(x)], mine)),
          order: orderOf(h, t),
        }, `${t} of ${text}`);
      }
    }
    assert.ok(lost >= MANY / 2, `only ${lost} schemas lost a relation`);
  });

  it('an arriving layer loses only what it contradicts alone, and keeps every other field as it was sent', () => {
    let lost = 0;
    for (const map of drawn) {
      const { map: left, dropped } = settledOf(map, ELSEWHERE, reason => !LATER.has(reason));
      const arrived = schema.withoutContradictoryRelations(typesOf(map));
      assert.deepEqual(arrived.dropped, named(dropped), JSON.stringify(map));
      assert.deepEqual(arrived.typeSchemas, typesOf(left), JSON.stringify(map));
      if (dropped.length > 0) lost += 1;
    }
    assert.ok(lost >= MANY / 4, `only ${lost} layers lost a relation`);
  });

  it('a type is held to its own definition together with all it inherits', () => {
    const plain = (p) => { const { required, ...rest } = p; return required ? p : rest; };
    let inheriting = 0;
    for (const map of drawn) {
      const { map: left } = settle(map);
      // Two equivalents of which only one names the other can be left with lists that nothing settles: no fold is right for them.
      if (contradictionsOf(left, ELSEWHERE).some(([, field]) => field.startsWith('propertySchemas.'))) continue;
      const h = hierarchyOf(left), folded = schema.effectiveTypeSchemas(typesOf(map), true).entity;
      for (const t of Object.keys(map)) {
        const expected = foldedOf(left, h, t), text = `${t} of ${JSON.stringify(map)}`;
        if (expected === left[t]) { assert.equal(folded[t], map[t], `${text} inherits nothing and is its own object`); continue; }
        inheriting += 1;
        const properties = folded[t].propertySchemas ?? {};
        assert.deepEqual(byName(Object.keys(properties)), byName(Object.keys(expected.properties)), text);
        for (const [p, { folded: whole, alsoPatterns }] of Object.entries(expected.properties)) {
          assert.deepEqual([plain(properties[p]), [...schema.alsoPatternsOf(properties[p])]], [whole, alsoPatterns], `${p} of ${text}`);
        }
        assert.deepEqual([folded[t].rules ?? {}, folded[t].namingPattern], [expected.rules, expected.namingPattern], text);
      }
    }
    assert.ok(inheriting >= MANY, `only ${inheriting} types inherited something`);
  });

  it('the size of a hierarchy is the sum of what the guide names, whatever the order of the keys', () => {
    let largest = 0;
    for (const map of drawn) {
      if (contradictionsOf(map, ELSEWHERE).length > 0) continue;
      const size = schema.typeClosure(typesOf(map), true).sizeOf('entity');
      assert.equal(size, sizeOf(map, ELSEWHERE), JSON.stringify(map));
      largest = Math.max(largest, size);
    }
    assert.ok(largest > 50, `the largest drawn hierarchy counts only ${largest}`);
    for (const map of drawn.filter((_, i) => i % 2 === 0)) {
      const [one, other] = [map, turned(map)].map(m => schema.typeClosure(typesOf(m), true).sizeOf('entity'));
      assert.equal(one, other, `the order of the keys changes the size of ${JSON.stringify(map)}`);
    }
  });

  it('a schema that contradicts itself counts no less than what is left of it when its contradictions are taken out', () => {
    // Two equivalents, of which one loses its links: what the other inherits is then compared for it alone, which it was not while both were one group.
    const says = (first) => (i) => ({ propertySchemas: { p: i === 0 ? first : { type: 'string' } } }), lists = (...values) => ({ propertySchemas: { e: { enum: values } } });
    const parted = { ...gathered('a', 20, says({ maximum: 1 })), ...gathered('b', 20, says({ type: 'string' })), Hub: { subTypeOf: ['alast', 'blast'] },
      Long: { subTypeOf: ['Hub'], equivalentTo: ['Short'], ...lists('1', '2') }, Short: { subTypeOf: ['alast', 'blast'], ...lists('1') } };
    assert.ok(settle(parted).dropped.includes('Long.equivalentTo'), 'fixture: the two are not told apart');
    let compared = 0;
    for (const map of [parted, turned(parted), ...drawn]) {
      const { map: left, dropped } = settle(map);
      if (dropped.length === 0) continue;
      compared += 1;
      const size = schema.typeClosure(typesOf(map), true).sizeOf('entity'), rest = sizeOf(left, ELSEWHERE);
      assert.ok(size >= rest, `it counts ${size}, and what is left of it ${rest}: ${JSON.stringify(map)}`);
    }
    assert.ok(compared >= MANY / 4, `only ${compared} schemas lost a relation`);
  });

  it('edge labels lie above and below one another as types do', () => {
    let above = 0;
    for (const map of drawn) {
      // Only the two links of a hierarchy, each to a name the map holds: a missing one costs a type its field and a label only the name.
      const targets = (t, field) => (map[t][field] ?? []).filter(x => x !== t && Object.hasOwn(map, x));
      const links = Object.fromEntries(Object.keys(map).map(t => [t, { subTypeOf: targets(t, 'subTypeOf'), equivalentTo: targets(t, 'equivalentTo') }]));
      const h = hierarchyOf(settledOf(links).map), names = Object.keys(map);
      const readings = schema.labelReadings(Object.fromEntries(names.map(t => [t, { subLabelOf: links[t].subTypeOf, equivalentLabel: links[t].equivalentTo }])), new Set(), () => []);
      for (const t of names) {
        const reading = new Set([...h.group(t)].flatMap(x => [x, ...names.filter(y => h.ancestors(y).has(x))]));
        assert.deepEqual([readings.superOf(t), readings.readingOf(t)], [byName(h.others(t)), byName(reading)], `${t} of ${JSON.stringify(links)}`);
        above += h.others(t).length;
      }
    }
    assert.ok(above >= MANY, `only ${above} labels lay above others`);
  });
});

describe('by hand', () => {
  const contradicts = (entity) => schema.typeRelationIssues({ entity }, true).map(i => [i.type, i.field, i.reason, i.name].join(' '));
  const lists = (...enums) => Object.fromEntries(enums.map((values, i) => [`L${i + 1}`, { propertySchemas: { p: { enum: values } } }]));

  it('a relation stays when the contradiction it had was made by the one above it', () => {
    const entity = {
      Animal: { propertySchemas: { p: { type: 'number' } } },
      Cat: { subTypeOf: ['Animal'], propertySchemas: { p: { type: 'string' } } },
      Lion: { subTypeOf: ['Cat'], propertySchemas: { p: { type: 'string', pattern: '^L' } } },
    };
    for (const map of [entity, turned(entity)]) {
      const closure = schema.typeClosure({ entity: map }, true);
      assert.deepEqual([...closure.ignored], ['entity:Cat.subTypeOf'], 'only the type that contradicts its parent loses its relation');
      assert.deepEqual(closure.ancestorsOf('entity', 'Lion'), ['Cat']);
      assert.deepEqual(schema.withoutContradictoryRelations({ entity: map }).dropped, ['entity:Cat.subTypeOf']);
    }
  });

  it('two disjoint types stay disjoint when the subtype they shared has lost its relations', () => {
    const entity = {
      Text: { propertySchemas: { p: { type: 'string' } } }, Number: { disjointWith: ['Text'], propertySchemas: { p: { type: 'number' } } },
      Both: { subTypeOf: ['Text', 'Number'] },
    };
    const closure = schema.typeClosure({ entity }, true);
    assert.deepEqual([...closure.ignored], ['entity:Both.subTypeOf']);
    assert.equal(closure.disjoint('entity', 'Text', 'Number'), true);
  });

  it('three lists that share a value two by two and none all together are named at the type where they meet', () => {
    const three = lists(['a', 'b'], ['b', 'c'], ['a', 'c']);
    assert.deepEqual(contradicts({ ...three, All: { subTypeOf: ['L1', 'L2', 'L3'] } }), ['All propertySchemas.p enum-empty L3']);
    // A type below that adds no list is not named again; one that adds a fourth is, since its own list meets the three.
    assert.deepEqual(contradicts({ ...three, All: { subTypeOf: ['L1', 'L2', 'L3'] }, Below: { subTypeOf: ['All'] } }), ['All propertySchemas.p enum-empty L3']);
    const fourth = contradicts({ ...three, All: { subTypeOf: ['L1', 'L2', 'L3'] }, Fourth: { subTypeOf: ['All'], propertySchemas: { p: { enum: ['a', 'b', 'c'] } } } });
    assert.deepEqual(byName(new Set(fourth.map(row => row.split(' ')[0]))), ['All', 'Fourth']);
  });

  it('two lists that allow nothing contradict each other, although they are written alike', () => {
    const entity = { ...lists([], []), Both: { subTypeOf: ['L1', 'L2'] } };
    assert.deepEqual(contradicts(entity), ['Both propertySchemas.p parents-disagree L1']);
    assert.deepEqual(contradicts({ High: entity.L1, Low: { ...entity.L2, subTypeOf: ['High'] } }), ['Low propertySchemas.p enum-empty High']);
  });
});
