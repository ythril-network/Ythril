/**
 * A type's `subTypeOf`, `equivalentTo` and `disjointWith` (Q-770) are refused at schema save when they contradict, naming both types, by one
 * key-order-free table (`typeRelationIssues`, `schema/src/type-closure.ts`).
 *
 * ## What it prevents
 *
 * A cycle, a self relation, a missing or other-kind target, a disjointness the hierarchy contradicts, or a child property redefined with
 * another `type` makes a type mean two things. Stored, every later read of the space walks or validates against it (the subtype closure of
 * Q-771, the effective schema of Q-772). The table decides each from the per-kind map alone, so the verdict never depends on the order keys
 * arrived in, and every type on a cycle is named, never "the second".
 *
 * ## What holds
 *
 * - The probe's rows (`E:/TMP/Ythril/scratch/b275/probe-type-closure.mjs`), and the cycles that run through an equivalence (review F5): each
 *   gives its reason, and `typeSchemasRefusal` refuses a row iff it has one, naming both types; the same rows in reversed key order give the
 *   same issues and the same refusal.
 * - The strict body refuses the three fields on an edge type with the reason, and a type naming itself; while RDF is off the save refuses them
 *   naming the switch.
 * - A rule of a subtype may read an inherited property (judged at the save against the effective declared set, not the type's own), and the
 *   rules that apply to a subtype count its ancestors' rules.
 *
 * Run: node --test testing/standalone/a-type-relation-is-refused-when-it-contradicts.test.js   (after the schema build)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';

let schema;
before(async () => {
  schema = await import('../../schema/dist/internal.js');
});

const ON = Object.freeze({ before: true, after: true });
const E = (entity, extra = {}) => ({ entity, ...extra });

/** The probe's rows: name, map, the reasons it must give (order-free), and the type names a refusal must name. */
const CASES = [
  ['a valid chain', E({ Animal: {}, Cat: { subTypeOf: ['Animal'] } }), [], []],
  ['self', E({ Cat: { subTypeOf: ['Cat'] } }), ['self'], ['Cat']],
  ['a missing target', E({ Cat: { subTypeOf: ['Animal'] } }), ['missing'], ['Cat', 'Animal']],
  ['a target of another kind', { entity: { Cat: { subTypeOf: ['Animal'] } }, fact: { Animal: {} } }, ['other-kind'], ['Cat', 'Animal']],
  ['a 2-cycle', E({ A: { subTypeOf: ['B'] }, B: { subTypeOf: ['A'] } }), ['cycle', 'cycle'], ['A', 'B']],
  ['a 3-cycle with a tail', E({ A: { subTypeOf: ['B'] }, B: { subTypeOf: ['C'] }, C: { subTypeOf: ['A'] }, D: { subTypeOf: ['A'] } }),
    ['cycle', 'cycle', 'cycle'], ['A', 'B', 'C']],
  ['a diamond (no cycle)', E({ Animal: {}, Pet: { subTypeOf: ['Animal'] }, Cat: { subTypeOf: ['Pet', 'Animal'] } }), [], []],
  ['equivalence declared both ways', E({ A: { equivalentTo: ['B'] }, B: { equivalentTo: ['A'] } }), [], []],
  ['disjoint with an equivalent', E({ A: { equivalentTo: ['B'], disjointWith: ['B'] }, B: {} }), ['disjoint-with-equivalent'], ['A', 'B']],
  ['disjoint with an ancestor', E({ Animal: {}, Cat: { subTypeOf: ['Animal'], disjointWith: ['Animal'] } }), ['disjoint-with-related'], ['Cat', 'Animal']],
  ['disjoint with a descendant', E({ Animal: { disjointWith: ['Cat'] }, Cat: { subTypeOf: ['Animal'] } }), ['disjoint-with-related'], ['Animal', 'Cat']],
  ['disjoint types sharing a subtype', E({ Cat: { disjointWith: ['Pet'] }, Pet: {}, Tom: { subTypeOf: ['Cat', 'Pet'] } }), ['shared-subtype'], ['Cat', 'Pet', 'Tom']],
  ['sharing one through an equivalent', E({ Cat: { disjointWith: ['Dog'] }, Dog: {}, Felis: { equivalentTo: ['Cat'] }, X: { subTypeOf: ['Felis', 'Dog'] } }),
    ['shared-subtype'], ['Cat', 'Dog', 'X']],
  ['a fine disjointness', E({ Cat: { disjointWith: ['Dog'] }, Dog: {} }), [], []],
  ['a property redefined with another type', E({ Animal: { propertySchemas: { legs: { type: 'number' } } },
    Cat: { subTypeOf: ['Animal'], propertySchemas: { legs: { type: 'string' } } } }), ['redefined-type'], ['Cat', 'Animal', 'legs']],
  ['an enum narrowed', E({ Animal: { propertySchemas: { c: { type: 'string', enum: ['a', 'b'] } } },
    Cat: { subTypeOf: ['Animal'], propertySchemas: { c: { type: 'string', enum: ['a'] } } } }), [], []],
  ['an enum widened', E({ Animal: { propertySchemas: { c: { type: 'string', enum: ['a'] } } },
    Cat: { subTypeOf: ['Animal'], propertySchemas: { c: { type: 'string', enum: ['a', 'z'] } } } }), ['enum-widens'], ['Cat', 'Animal']],
  ['two parents giving one property two types', E({ P: { propertySchemas: { x: { type: 'number' } } }, Q: { propertySchemas: { x: { type: 'string' } } },
    C: { subTypeOf: ['P', 'Q'] } }), ['parents-disagree'], ['C', 'P', 'Q']],
  ['an equivalent redefining a property', E({ A: { equivalentTo: ['B'], propertySchemas: { x: { type: 'number' } } }, B: { propertySchemas: { x: { type: 'string' } } } }),
    ['redefined-type', 'redefined-type'], ['A', 'B']],
  // Slice 1 review F5: a strict cycle that runs through an equivalence is a cycle of the equivalence classes, and was walked past.
  ['a cycle through an equivalence (A below B below C, C equivalent to A)', E({ A: { subTypeOf: ['B'] }, B: { subTypeOf: ['C'] }, C: { equivalentTo: ['A'] } }),
    ['cycle', 'cycle', 'cycle'], ['A', 'B', 'C']],
  ['a cycle through an equivalence, the other shape (A below B, B equivalent to C, C below A)', E({ A: { subTypeOf: ['B'] }, B: { equivalentTo: ['C'] }, C: { subTypeOf: ['A'] } }),
    ['cycle', 'cycle', 'cycle'], ['A', 'B', 'C']],
  ['below a type that is also its equivalent (redundant, no cycle)', E({ A: { subTypeOf: ['B'] }, B: { equivalentTo: ['A'] } }), [], []],
  ['a chain beside an equivalence (no cycle)', E({ A: { subTypeOf: ['B'] }, B: { subTypeOf: ['C'] }, C: {}, D: { equivalentTo: ['A'] } }), [], []],
];

const reasonsOf = (map) => schema.typeRelationIssues(map, true).map(i => i.reason).sort();
const reversed = (map) => Object.fromEntries(Object.entries(map).map(([k, m]) => [k, Object.fromEntries(Object.entries(m).reverse())]));
const shown = (i) => `${i.kind}:${i.type}.${i.field}:${i.reason}:${i.name ?? ''}`;

describe('the relation table', () => {
  for (const [name, map, want, names] of CASES) {
    it(`${name}: ${want.length === 0 ? 'no reason' : want.join(', ')}`, () => {
      assert.equal(typeof schema.typeRelationIssues, 'function', 'typeRelationIssues is not exported by the schema package');
      assert.deepEqual(reasonsOf(map), [...want].sort());
      const refusal = schema.typeSchemasRefusal(map, { library: [], rdf: ON });
      if (want.length === 0) { assert.equal(refusal, null, `refused a valid hierarchy: ${refusal?.message}`); return; }
      assert.ok(refusal, `accepted a contradiction (${want.join(', ')})`);
      for (const n of names) assert.match(refusal.message, new RegExp(`"${n}"`), `the refusal does not name "${n}": ${refusal.message}`);
    });

    it(`${name}: the same issues and refusal in reversed key order`, () => {
      assert.deepEqual(schema.typeRelationIssues(reversed(map), true).map(shown).sort(), schema.typeRelationIssues(map, true).map(shown).sort());
      assert.equal(schema.typeSchemasRefusal(reversed(map), { library: [], rdf: ON })?.message ?? null,
        schema.typeSchemasRefusal(map, { library: [], rdf: ON })?.message ?? null);
    });
  }

  it('a cycle names each type on it and not the tail that leads into it', () => {
    const issues = schema.typeRelationIssues(CASES[5][1], true).filter(i => i.reason === 'cycle');
    assert.deepEqual(issues.map(i => i.type).sort(), ['A', 'B', 'C']);
  });

  it('a contradiction the schema already held is not this write\'s; a new one beside it is', () => {
    const before = E({ A: { subTypeOf: ['B'] }, B: { subTypeOf: ['A'] } });
    const after = E({ ...before.entity, C: {} });
    assert.equal(schema.typeSchemasRefusal({ entity: { C: {} } }, { library: [], rdf: ON, after, before }), null);
    const worse = E({ ...after.entity, D: { subTypeOf: ['D2'] } });
    assert.ok(schema.typeSchemasRefusal({ entity: { D: worse.entity.D } }, { library: [], rdf: ON, after: worse, before }), 'a new contradiction beside an old one was accepted');
  });

  it('a contradiction that only another type\'s change uncovers is this write\'s: a type that leaves a ring inherits again', () => {
    // On the ring no parent is read, so nobody could see that `Cat` and `Animal` disagree about `legs`.
    const legs = (type) => ({ propertySchemas: { legs: { type } } });
    const held = { Animal: { subTypeOf: ['Being'], ...legs('number') }, Being: { subTypeOf: ['Cat'] }, Cat: { subTypeOf: ['Animal'], ...legs('string') } };
    const refusal = schema.typeSchemasRefusal(E({ ...held, Being: { subTypeOf: ['Animal'] } }), { before: E(held), library: [], rdf: ON });
    assert.deepEqual(refusal?.causes.relations.map(r => `${r.type} ${r.field} ${r.reason} ${r.other}`), ['Cat propertySchemas.legs redefined-type Animal']);
  });

  it('each of several types below the same parents is named for their contradiction, and a type below one of them is not named for it again', () => {
    const colour = (...values) => ({ propertySchemas: { colour: { enum: values } } });
    // `Low` meets a third list that shares a value with each of the two, so only what `Second` holds already keeps the three from having one in common.
    const map = E({ Left: colour('red', 'blue'), Right: colour('green'), Third: colour('red', 'green'),
      First: { subTypeOf: ['Left', 'Right'] }, Second: { subTypeOf: ['Left', 'Right'] }, Low: { subTypeOf: ['Second', 'Third'] } });
    assert.deepEqual(schema.typeRelationIssues(map, true).map(i => `${i.type} ${i.field} ${i.reason} ${i.name}`),
      ['First propertySchemas.colour parents-disagree Left', 'Second propertySchemas.colour parents-disagree Left']);
  });

  it('a $ref type is judged by its library definition', () => {
    const library = [{ name: 'cat', knowledgeType: 'entity', schema: { subTypeOf: ['Animal'] } }];
    const refusal = schema.typeSchemasRefusal({ entity: { Cat: { $ref: 'library:cat' } } }, { library, rdf: ON });
    assert.ok(refusal, 'a $ref type naming a missing parent was accepted');
    assert.match(refusal.message, /"Animal"/);
  });
});

describe('where the fields may stand', () => {
  for (const field of ['subTypeOf', 'equivalentTo', 'disjointWith']) {
    it(`${field} on an edge type is refused by the strict body with the reason`, () => {
      const parsed = schema.TypeSchemasZ.safeParse({ edge: { owns: { [field]: ['holds'] } } });
      assert.ok(!parsed.success, `${field} on an edge type was accepted`);
      assert.match(parsed.error.issues.map(i => i.message).join(' '), new RegExp(`${field} may only be set on an entity, fact or chrono type`));
    });

    it(`${field} is kept by the strict body on entity, fact and chrono types`, () => {
      for (const kind of ['entity', 'fact', 'chrono']) {
        const parsed = schema.TypeSchemasZ.safeParse({ [kind]: { A: {}, B: { [field]: ['A'] } } });
        assert.ok(parsed.success, `${kind}: ${parsed.error?.issues?.map(i => i.message).join('; ')}`);
        assert.deepEqual(parsed.data[kind].B[field], ['A'], `${kind}: the strict body dropped ${field}`);
      }
    });

    it(`${field} while RDF is off is refused naming the switch`, () => {
      const refusal = schema.typeSchemasRefusal(E({ A: {}, B: { [field]: ['A'] } }), { library: [], rdf: { before: false, after: false } });
      assert.ok(refusal, `${field} was accepted with RDF off`);
      assert.match(refusal.message, /RDF/);
      assert.match(refusal.message, /"B"/);
    });
  }

  it('a type naming itself is refused by the strict body; a duplicate target too', () => {
    assert.ok(!schema.TypeSchemasZ.safeParse(E({ Cat: { subTypeOf: ['Cat'] } })).success, 'a self relation passed the strict body');
    assert.ok(!schema.TypeSchemasZ.safeParse(E({ A: {}, Cat: { subTypeOf: ['A', 'A'] } })).success, 'a duplicate target passed the strict body');
  });
});

describe('a subtype\'s rules read what it inherits', () => {
  const LEGS = { rule: 'self.properties.legs > 0', message: 'legs' };

  it('a rule of Cat reading Animal\'s legs is accepted by the strict body and the save; one reading a property nobody declares is refused', () => {
    const map = E({ Animal: { propertySchemas: { legs: { type: 'number' } } }, Cat: { subTypeOf: ['Animal'], rules: { legs: LEGS } } });
    const parsed = schema.TypeSchemasZ.safeParse(map);
    assert.ok(parsed.success, `the strict body refused an inherited property: ${parsed.error?.issues?.map(i => i.message).join('; ')}`);
    assert.equal(schema.typeSchemasRefusal(map, { library: [], rdf: ON }), null);
    const orphan = E({ Animal: {}, Cat: { subTypeOf: ['Animal'], rules: { legs: LEGS } } });
    const refusal = schema.typeSchemasRefusal(orphan, { library: [], rdf: ON });
    assert.ok(refusal, 'a rule reading a property no ancestor declares was accepted');
    assert.match(refusal.message, /legs/);
  });

  it('fifty own rules and one inherited are refused: the rules that apply to a subtype count its ancestor\'s', () => {
    const own = Object.fromEntries(Array.from({ length: schema.MAX_APPLICABLE_RULES }, (_, n) => [`r${n}`, { rule: 'true', message: 'm' }]));
    const map = E({ Animal: { rules: { inherited: { rule: 'true', message: 'm' } } }, Cat: { subTypeOf: ['Animal'], rules: own } });
    const refusal = schema.typeSchemasRefusal(map, { library: [], rdf: ON });
    assert.ok(refusal, `${schema.MAX_APPLICABLE_RULES} own rules and one inherited were accepted`);
    assert.match(refusal.message, new RegExp(`${schema.MAX_APPLICABLE_RULES + 1} rules apply`));
    assert.match(refusal.message, /"Cat"/);
  });
});
