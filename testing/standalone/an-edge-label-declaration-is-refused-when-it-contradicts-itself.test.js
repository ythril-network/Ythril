/**
 * An edge label's declarations (`inverseOf`, `symmetric`, `transitive`, Q-765) are refused at every schema save door when they contradict
 * themselves or each other, with the reason, and nothing is stored.
 *
 * ## What it prevents
 *
 * The readings later traversals and writes take from these fields (`labelReadings`, `schema/src/schema-closure.ts`) are one meaning per
 * label. A contradiction that reaches a stored schema (an inverse name that is also a label, a name two labels claim, an inverse that is
 * also symmetric) makes a label read two ways, and a door that saves one unchecked hands that ambiguity to every later read and write.
 *
 * ## What holds
 *
 * - The contradiction table (the 16 cases of `probe-contradictions.mjs`): each case gives exactly its reasons, read through
 *   `labelDeclarationIssues`, and `typeSchemasRefusal` refuses a case iff it has a reason, naming the labels involved.
 * - The strict body (`TypeSchemasZ`) checks SHAPE only: it accepts every contradiction, the one-type ones and the cross-label ones (a stored meta
 *   is parsed by it, so a refusal there would refuse a whole stored meta, and zod issues carry no code a client words them by); every one is
 *   refused by `typeSchemasRefusal` as a cause by its id (Q-775 review F1). It still refuses the three fields off an edge type, with the why.
 * - A `$ref` edge entry is judged by its library definition.
 * - Every save door (space PATCH, `schema_update`, `PUT .../schema`, the single-type PUT judged on the merged map, space creation, both dry
 *   runs) and the schema library's group apply refuse a contradiction and store nothing; a reserved label (`supersedes`, a synthetic link
 *   label) is refused as an inverse name.
 *
 * Run: node --test testing/standalone/an-edge-label-declaration-is-refused-when-it-contradicts-itself.test.js   (after the schema and server builds)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { tempInstanceDir, callRoute } from './_vote-round-instance.mjs';
import { bootSchemaInstance, INLINE_DOORS, CREATE_DOOR, VALIDATE_DOORS } from './_schema-doors.mjs';
import { labelDeclarationReasons, OF_ALL_LABELS_TOGETHER } from './_label-declaration-reasons.mjs';

const RESERVED = new Set(['supersedes']);
/** The switch these label rows are judged by: off, so no fixed definition takes part (Q-769's rows are `an-rdf-space-has-the-fixed-definitions`). */
const RDF_OFF = Object.freeze({ before: false, after: false });

/** The probe's table: name, edge map, the reasons it must give (order-free). */
const CASES = [
  ['plain inverse', { owns: { inverseOf: 'ownedBy' } }, []],
  ['inverse names itself', { knows: { inverseOf: 'knows' } }, ['self']],
  ['inverse names an existing label', { owns: { inverseOf: 'ownedBy' }, ownedBy: {} }, ['names-a-label']],
  ['both directions declared', { owns: { inverseOf: 'ownedBy' }, ownedBy: { inverseOf: 'owns' } }, ['names-a-label', 'names-a-label']],
  ['claimed by two labels', { owns: { inverseOf: 'heldBy' }, keeps: { inverseOf: 'heldBy' } }, ['claimed-twice', 'claimed-twice']],
  ['inverse plus symmetric', { owns: { inverseOf: 'ownedBy', symmetric: true } }, ['inverse-and-symmetric']],
  ['transitive plus functional', { partOf: { transitive: true, functional: true } }, ['transitive-and-functional']],
  ['symmetric, unequal endpoints', { knows: { symmetric: true, endpoints: { from: ['Person'], to: ['Pet'] } } }, ['unequal-endpoints']],
  ['symmetric, one end only', { knows: { symmetric: true, endpoints: { from: ['Person'] } } }, ['unequal-endpoints']],
  ['symmetric, equal endpoints (order differs)', { knows: { symmetric: true, endpoints: { from: ['A', 'B'], to: ['B', 'A'] } } }, []],
  // R7: `entity:Person` and `Person` are one member (`endpointAllows`), so a symmetric label naming one on each side has equal ends.
  ['symmetric, one end spelled entity:Person', { knows: { symmetric: true, endpoints: { from: ['Person'], to: ['entity:Person'] } } }, []],
  ['symmetric + transitive (sameAs shape)', { sameAs: { symmetric: true, transitive: true } }, []],
  ['inverse + transitive', { partOf: { inverseOf: 'hasPart', transitive: true } }, []],
  ['inverse + functional', { owns: { inverseOf: 'ownedBy', functional: true } }, []],
  ['inverse names a server-written label', { supersededBy: { inverseOf: 'supersedes' } }, ['reserved']],
  ['server-written label declares an inverse', { supersedes: { inverseOf: 'supersededBy' } }, []],
  ['$ref label is not judged without its library', { owns: { $ref: 'library:owns' } }, []],
  // Q-773 (D-75 C1): inverse-functional is functional read from the other end, so the three combinations that make a label read two ways.
  ['transitive plus inverse-functional', { partOf: { transitive: true, inverseFunctional: true } }, ['transitive-and-inverse-functional']],
  ['inverse-functional plus symmetric', { knows: { symmetric: true, inverseFunctional: true } }, ['inverse-functional-and-symmetric']],
  ['functional on an inverse name', { keeps: { inverseOf: 'keptBy' }, keptBy: { functional: true } }, ['functional-on-inverse-name']],
  ['inverse-functional on an inverse name', { owns: { inverseOf: 'ownedBy' }, ownedBy: { inverseFunctional: true } }, ['functional-on-inverse-name']],
  ['inverse + inverse-functional', { owns: { inverseOf: 'ownedBy', inverseFunctional: true } }, []],
  ['functional + inverse-functional (one to one)', { spouseOf: { functional: true, inverseFunctional: true } }, []],
  // Q-778 (design c, A6): a label hierarchy (`subLabelOf`, `equivalentLabel`). The valid shapes first, then one row per way it contradicts.
  ['a chain of sub-labels', { relatedTo: {}, owns: { subLabelOf: ['relatedTo'] }, holds: { subLabelOf: ['owns'] } }, []],
  ['an equivalent of a label', { knows: {}, acquaintedWith: { equivalentLabel: ['knows'] } }, []],
  ['a functional sub-label of a plain parent', { relatedTo: {}, spouseOf: { functional: true, subLabelOf: ['relatedTo'] } }, []],
  ['equivalents that read alike', { knows: { symmetric: true }, pal: { symmetric: true, equivalentLabel: ['knows'] } }, []],
  ['a sub-label whose endpoints are among the parent\'s', { locatedIn: { endpoints: { from: ['Person', 'Pet'], to: ['Place'] } },
    livesIn: { subLabelOf: ['locatedIn'], endpoints: { from: ['Person'], to: ['Place'] } } }, []],
  ['a sub-label with endpoints under a parent with none', { relatedTo: {}, livesIn: { subLabelOf: ['relatedTo'], endpoints: { from: ['Person'], to: ['Place'] } } }, []],
  ['sub-label of itself', { selfish: { subLabelOf: ['selfish'] } }, ['sub-label-self']],
  ['equivalent of itself', { selfish: { equivalentLabel: ['selfish'] } }, ['sub-label-self']],
  ['sub-label of no label', { orphan: { subLabelOf: ['nowhere'] } }, ['sub-label-missing']],
  ['equivalent of no label', { twin: { equivalentLabel: ['nowhere'] } }, ['sub-label-missing']],
  // An inverse name is no key of the map: a hierarchy joins stored relationships, so naming one is naming no label (design c).
  ['sub-label of an inverse name', { owns: { inverseOf: 'ownedBy' }, holds: { subLabelOf: ['ownedBy'] } }, ['sub-label-missing']],
  ['a ring of sub-labels', { ringA: { subLabelOf: ['ringB'] }, ringB: { subLabelOf: ['ringA'] } }, ['sub-label-cycle', 'sub-label-cycle']],
  // A6: named at both labels, each with name set to the other, as claimed-twice is.
  ['a sub-label of a functional label', { spouseOf: { functional: true }, partner: { subLabelOf: ['spouseOf'] } }, ['functional-hierarchy', 'functional-hierarchy']],
  ['a sub-label of an inverse-functional label', { employerOf: { inverseFunctional: true }, hires: { subLabelOf: ['employerOf'] } }, ['functional-hierarchy', 'functional-hierarchy']],
  ['an equivalent of a functional label', { spouseOf: { functional: true }, wedTo: { equivalentLabel: ['spouseOf'] } }, ['functional-hierarchy', 'functional-hierarchy']],
  ['a functional label that declares an equivalent', { spouseOf: { functional: true, equivalentLabel: ['wedTo'] }, wedTo: {} }, ['functional-hierarchy', 'functional-hierarchy']],
  // A6: a fixed or reserved label is neither end of a hierarchy, judged by name whatever the RDF switch says.
  ['a sub-label of sameAs', { mirrors: { subLabelOf: ['sameAs'] } }, ['fixed-in-hierarchy']],
  ['an equivalent of differentFrom', { distinct: { equivalentLabel: ['differentFrom'] } }, ['fixed-in-hierarchy']],
  ['sameAs as a sub-label', { relatedTo: {}, sameAs: { subLabelOf: ['relatedTo'] } }, ['fixed-in-hierarchy']],
  ['a sub-label of a server-written label', { follows: { subLabelOf: ['supersedes'] } }, ['fixed-in-hierarchy']],
  // A2: one equivalence class reads one way; named once, at the label that declares the equivalent.
  ['an equivalent of a symmetric label that is not', { knows: { symmetric: true }, pal: { equivalentLabel: ['knows'] } }, ['equivalent-reads-differently']],
  ['an equivalent of a transitive label that is not', { partOf: { transitive: true }, within: { equivalentLabel: ['partOf'] } }, ['equivalent-reads-differently']],
  // A6: under a parent with endpoints, a sub-label's endpoints are among the parent's; none at all is refused too.
  ['a sub-label with an endpoint outside the parent\'s', { locatedIn: { endpoints: { from: ['Person'], to: ['Place'] } },
    livesIn: { subLabelOf: ['locatedIn'], endpoints: { from: ['Pet'], to: ['Place'] } } }, ['endpoints-outside-parent']],
  ['a sub-label with no endpoints under a parent with endpoints', { locatedIn: { endpoints: { from: ['Person'], to: ['Place'] } },
    situatedIn: { subLabelOf: ['locatedIn'] } }, ['endpoints-outside-parent']],
];
/** The reasons one type alone decides, which the strict body refuses. */
const ONE_TYPE = new Set(['self', 'inverse-and-symmetric', 'transitive-and-functional', 'unequal-endpoints',
  'transitive-and-inverse-functional', 'inverse-functional-and-symmetric', 'sub-label-self']);

let schema;
before(async () => {
  schema = await import('../../schema/dist/internal.js');
});

describe('the contradiction table', () => {
  for (const [name, edges, want] of CASES) {
    it(`${name}: ${want.length === 0 ? 'no reason' : want.join(', ')}`, () => {
      assert.equal(typeof schema.labelDeclarationIssues, 'function', 'labelDeclarationIssues is not exported by the schema package');
      const got = schema.labelDeclarationIssues(edges, RESERVED).map(i => i.reason).sort();
      assert.deepEqual(got, [...want].sort());
    });
  }

  for (const [name, edges, want] of CASES.filter(([, edges]) => !Object.values(edges).some(d => d.$ref))) {
    it(`typeSchemasRefusal ${want.length === 0 ? 'accepts' : 'refuses'}: ${name}`, () => {
      assert.equal(typeof schema.typeSchemasRefusal, 'function', 'typeSchemasRefusal is not exported by the schema package');
      const refusal = schema.typeSchemasRefusal({ edge: edges }, { library: [], reserved: RESERVED, rdf: RDF_OFF });
      if (want.length === 0) { assert.equal(refusal, null, `refused a valid declaration: ${refusal?.message}`); return; }
      assert.ok(refusal, `accepted a contradiction (${want.join(', ')})`);
      for (const label of Object.keys(edges)) assert.match(refusal.message, new RegExp(`"${label}"`), `the refusal does not name "${label}"`);
    });
  }

  // S4, decided by reading: a label that declares both a symmetric reverse and an inverse name is a contradiction, and the tolerant reading drops the
  // `symmetric` half, so a relationship has at most TWO other spellings and never both: the one other label `spellingsOf` and the SPARQL and subject-change
  // finders try is all there is.
  it('S4: a label declaring both symmetric and an inverse name reads as the inverse only, so its relationship has one other spelling', async () => {
    const { spellingsOf } = await import('../../server/dist/brain/write-plan/edge-declared-form.js');
    const readings = schema.labelReadings({ marriedTo: { symmetric: true, inverseOf: 'marriedBy' } }, RESERVED);
    assert.equal(readings.of('marriedTo')?.symmetric, false, 'the contradictory symmetric declaration was read');
    assert.equal(readings.inverseNameOf('marriedTo'), 'marriedBy');
    const spelled = spellingsOf(readings, { from: 'a', to: 'b', label: 'marriedTo' });
    assert.deepEqual(spelled.map(t => `${t.from}-${t.label}->${t.to}`), ['a-marriedTo->b', 'b-marriedBy->a']);
    assert.equal(spellingsOf(readings, { from: 'b', to: 'a', label: 'marriedBy' }).length, 2);
  });

  // Q-775 review F1: the strict body checks SHAPE only. A one-type contradiction used to be refused there as zod issues, which carry no code, so a
  // client could not word it; it is refused by `typeSchemasRefusal` with the reason as a cause, on every door, like a cross-label one.
  it('the strict body checks shape only: it accepts every contradiction of the table, and typeSchemasRefusal refuses each one-type one with its cause', () => {
    for (const [name, edges, want] of CASES.filter(([, edges]) => !Object.values(edges).some(d => d.$ref))) {
      const parsed = schema.TypeSchemasZ.safeParse({ edge: edges });
      assert.ok(parsed.success, `${name}: the strict body refused it: ${parsed.error?.issues?.map(i => i.message).join('; ')}`);
      const oneType = want.filter(r => ONE_TYPE.has(r));
      if (oneType.length === 0) continue;
      const refusal = schema.typeSchemasRefusal({ edge: edges }, { library: [], reserved: RESERVED, rdf: RDF_OFF });
      assert.equal(refusal?.code, 'label_declaration_refused', `${name}: ${refusal?.message}`);
      assert.deepEqual(oneType.filter(r => !refusal.causes.labels.some(c => c.reason === r)), [], `${name}: a one-type reason is not named as a cause`);
    }
  });

  it('the strict body still refuses a malformed declaration (a wrong type for a field)', () => {
    for (const bad of [{ inverseOf: 5 }, { symmetric: 'yes' }, { transitive: {} }]) {
      assert.ok(!schema.TypeSchemasZ.safeParse({ edge: { knows: bad } }).success, `${JSON.stringify(bad)} was accepted`);
    }
  });

  it('an inverse naming itself is told to declare symmetric', () => {
    const refusal = schema.typeSchemasRefusal({ edge: { knows: { inverseOf: 'knows' } } }, { library: [], reserved: RESERVED, rdf: RDF_OFF });
    assert.equal(refusal?.code, 'label_declaration_refused');
    assert.match(refusal.message, /symmetric: true/);
    assert.deepEqual(refusal.causes.labels, [{ label: 'knows', field: 'inverseOf', reason: 'self' }]);
  });

  /*
   * Q-773: each new reason names the field it refuses and says how to clear it; a functional declaration on an inverse name names the STORED
   * label, the one place the rule can be declared (an inverse name is never a key of its own).
   */
  it('each inverse-functional contradiction says its field and how to clear it, naming the stored label', () => {
    const issues = (edges) => schema.labelDeclarationIssues(edges, RESERVED).map(i => ({ label: i.label, field: i.field, reason: i.reason, message: i.message }));
    const [trans] = issues({ partOf: { transitive: true, inverseFunctional: true } });
    assert.deepEqual([trans?.label, trans?.field], ['partOf', 'transitive']);
    assert.match(trans.message, /transitive/); assert.match(trans.message, /inverse-functional|inverseFunctional/);
    const [sym] = issues({ knows: { symmetric: true, inverseFunctional: true } });
    assert.deepEqual([sym?.label, sym?.field], ['knows', 'inverseFunctional']);
    assert.match(sym.message, /declare functional/);
    const [onInverse] = issues({ keeps: { inverseOf: 'keptBy' }, keptBy: { functional: true } });
    assert.deepEqual([onInverse?.label, onInverse?.field], ['keeps', 'inverseOf']);
    assert.match(onInverse.message, /"keptBy" is the inverse name of "keeps"/);
    assert.match(onInverse.message, /declare inverseFunctional: true on "keeps"/);
    const [ifOnInverse] = issues({ owns: { inverseOf: 'ownedBy' }, ownedBy: { inverseFunctional: true } });
    assert.match(ifOnInverse.message, /declare functional: true on "owns"/);
  });

  it('the readings carry inverseFunctional, and drop it where it contradicts', () => {
    const readings = schema.labelReadings({ owns: { inverseOf: 'ownedBy', inverseFunctional: true }, knows: { symmetric: true, inverseFunctional: true } }, RESERVED);
    assert.equal(readings.of('owns')?.inverseFunctional, true, 'the declared label does not read inverse-functional');
    assert.equal(readings.of('knows')?.inverseFunctional, false, 'a symmetric label read inverse-functional: its rule is functional');
    assert.ok(readings.ignored.includes('edge:knows.inverseFunctional'), `the ignored declarations: ${readings.ignored}`);
  });

  /*
   * Q-778 (A6): the reason table is derived. Every member of `LabelDeclarationReason` has a row of the table that gives it, or is a reason of all
   * labels together (`OF_ALL_LABELS_TOGETHER`), and every reason a row gives is a member: a reason added to the union with neither, or a row for a
   * reason the package does not have, fails here.
   */
  it('every LabelDeclarationReason has a row of the contradiction table, and every row\'s reason is one', () => {
    const declared = labelDeclarationReasons();
    const given = new Set(CASES.flatMap(([, , want]) => want)), named = new Set([...given, ...Object.keys(OF_ALL_LABELS_TOGETHER)]);
    assert.deepEqual(declared.filter(r => !named.has(r)), [], 'a reason the package declares has no row that gives it');
    assert.deepEqual([...named].filter(r => !declared.includes(r)).sort(), [], 'a row gives a reason LabelDeclarationReason does not declare');
  });

  it('a hierarchy contradiction names the hierarchy field it refuses, and the label it names', () => {
    const issues = (edges) => schema.labelDeclarationIssues(edges, RESERVED).map(i => `${i.label}.${i.field}:${i.reason}:${i.name ?? ''}`).sort();
    assert.deepEqual(issues({ selfish: { subLabelOf: ['selfish'] } }), ['selfish.subLabelOf:sub-label-self:selfish']);
    assert.deepEqual(issues({ twin: { equivalentLabel: ['nowhere'] } }), ['twin.equivalentLabel:sub-label-missing:nowhere']);
    assert.deepEqual(issues({ orphan: { subLabelOf: ['nowhere'] } }), ['orphan.subLabelOf:sub-label-missing:nowhere']);
    assert.deepEqual(issues({ mirrors: { subLabelOf: ['sameAs'] } }), ['mirrors.subLabelOf:fixed-in-hierarchy:sameAs']);
  });

  it('functional-hierarchy is named at both labels, each with name set to the other', () => {
    const named = schema.labelDeclarationIssues({ spouseOf: { functional: true }, partner: { subLabelOf: ['spouseOf'] } }, RESERVED)
      .filter(i => i.reason === 'functional-hierarchy').map(i => `${i.label}->${i.name}`).sort();
    assert.deepEqual(named, ['partner->spouseOf', 'spouseOf->partner']);
  });

  it('a cycle tells the declarer to declare equivalentLabel instead', () => {
    const issues = schema.labelDeclarationIssues({ ringA: { subLabelOf: ['ringB'] }, ringB: { subLabelOf: ['ringA'] } }, RESERVED);
    assert.deepEqual(issues.map(i => `${i.label}.${i.field}`).sort(), ['ringA.subLabelOf', 'ringB.subLabelOf']);
    for (const i of issues) assert.match(i.message, /equivalentLabel/, i.message);
  });

  // A9: both fields are a TypeRelationListZ (at most 32 names, unique), on an edge type only.
  it('the strict body takes a hierarchy list of names, and refuses one over 32, one with a name twice, and one that is no list of names', () => {
    for (const field of ['subLabelOf', 'equivalentLabel']) {
      const ok = schema.TypeSchemasZ.safeParse({ edge: { owns: { [field]: ['relatedTo'] }, relatedTo: {} } });
      assert.ok(ok.success, `${field}: a list of one label was refused: ${ok.error?.issues?.map(i => i.message).join('; ')}`);
      assert.deepEqual(ok.data.edge.owns[field], ['relatedTo'], `${field} was not kept by the parse`);
      const many = Array.from({ length: 33 }, (_, i) => `l${i}`);
      for (const bad of [many, ['a', 'a'], 'relatedTo', [5]]) {
        assert.ok(!schema.TypeSchemasZ.safeParse({ edge: { owns: { [field]: bad } } }).success, `${field}: ${JSON.stringify(bad).slice(0, 60)} was accepted`);
      }
    }
  });

  for (const field of [['inverseOf', 'ownedBy'], ['symmetric', true], ['transitive', true], ['inverseFunctional', true],
    ['subLabelOf', ['relatedTo']], ['equivalentLabel', ['twin']]]) {
    for (const kind of ['entity', 'fact', 'chrono']) {
      it(`${field[0]} on a ${kind} type is refused with the why`, () => {
        const parsed = schema.TypeSchemasZ.safeParse({ [kind]: { T: { [field[0]]: field[1] } } });
        assert.ok(!parsed.success, `${field[0]} on ${kind} was accepted`);
        const text = parsed.error.issues.map(i => i.message).join(' ');
        assert.match(text, new RegExp(`${field[0]} may only be set on an edge type`), text);
      });
    }
  }

  it('a $ref edge entry is judged by its library definition', () => {
    const library = [{ name: 'owns-entry', knowledgeType: 'edge', schema: { inverseOf: 'ownedBy' } }];
    const refusal = schema.typeSchemasRefusal({ edge: { owns: { $ref: 'library:owns-entry' }, ownedBy: {} } }, { library, reserved: RESERVED, rdf: RDF_OFF });
    assert.ok(refusal, 'a $ref entry declaring an inverse that names an existing label was accepted');
    assert.match(refusal.message, /"owns"/);
    assert.match(refusal.message, /"ownedBy"/);
  });

  it('a contradiction already in the schema before the write is not this write\'s to answer for', () => {
    const before = { edge: { owns: { inverseOf: 'heldBy' }, keeps: { inverseOf: 'heldBy' } } };
    const after = { edge: { ...before.edge, plain: {} } };
    assert.equal(schema.typeSchemasRefusal({ edge: { plain: {} } }, { library: [], reserved: RESERVED, rdf: RDF_OFF, after, before }), null);
    const worse = { edge: { ...before.edge, ownedBy: {}, has: { inverseOf: 'ownedBy' } } };
    assert.ok(schema.typeSchemasRefusal({ edge: { has: worse.edge.has } }, { library: [], reserved: RESERVED, rdf: RDF_OFF, after: worse, before }),
      'a new contradiction beside an old one was accepted');
  });
});

describe('a contradiction swapped for another on the same label and field is a new contradiction (A2)', () => {
  it('inverseOf moved from one existing label to another is refused, naming the new one', () => {
    const before = { edge: { owns: { inverseOf: 'x' }, x: {}, y: {} } };
    const after = { edge: { owns: { inverseOf: 'y' }, x: {}, y: {} } };
    const refusal = schema.typeSchemasRefusal({ edge: { owns: after.edge.owns } }, { library: [], reserved: RESERVED, rdf: RDF_OFF, after, before });
    assert.ok(refusal, 'a write that swaps one contradiction for another on the same label and field was accepted');
    assert.match(refusal.message, /"y"/);
  });

  it('the same contradiction, unchanged, is still not this write\'s', () => {
    const before = { edge: { owns: { inverseOf: 'x' }, x: {} } };
    const after = { edge: { owns: { inverseOf: 'x' }, x: {}, plain: {} } };
    assert.equal(schema.typeSchemasRefusal({ edge: { plain: {} } }, { library: [], reserved: RESERVED, rdf: RDF_OFF, after, before }), null);
  });
});

const dir = tempInstanceDir('ythril-label-declarations-');
const SPACE = 'pets';
const AT = '2026-01-01T00:00:00.000Z';
const OWNS_ENTRY = Object.freeze({
  name: 'owns-entry', knowledgeType: 'edge', typeName: 'owns', schemaGroup: 'ownership', schema: { inverseOf: 'ownedBy' }, createdAt: AT, updatedAt: AT,
});
const META = Object.freeze({ typeSchemas: { entity: { Person: {}, Pet: {} }, edge: { ownedBy: {} } } });

/*
 * Q-778 (design c, A6): the hierarchy rows of the save doors. A space `hier` holds every label a row names besides the one it writes, so the
 * single-type PUT (which writes the first type of the map) is judged on the same merged map as every other door; each row's map carries those
 * labels as held, so a door that replaces the map judges the same map too. `want`: the causes the answer must carry, as `label:reason`.
 */
const HIER = 'hier';
const HIER_ENTITIES = Object.freeze({ Person: {}, Pet: {}, Place: {} });
const HIER_HELD = Object.freeze({
  ringB: { subLabelOf: ['ringA'] },
  spouseOf: { functional: true },
  employerOf: { inverseFunctional: true },
  knows: { symmetric: true },
  partOf: { transitive: true },
  locatedIn: { endpoints: { from: ['Person'], to: ['Place'] } },
});
const held = (...labels) => Object.fromEntries(labels.map(l => [l, structuredClone(HIER_HELD[l])]));
const HIER_ROWS = [
  ['sub-label-self', { selfish: { subLabelOf: ['selfish'] } }, ['selfish:sub-label-self']],
  ['sub-label-missing', { orphan: { subLabelOf: ['nowhere'] } }, ['orphan:sub-label-missing']],
  ['sub-label-cycle', { ringA: { subLabelOf: ['ringB'] }, ...held('ringB') }, ['ringA:sub-label-cycle']],
  ['functional-hierarchy (a sub-label of a functional label)', { partner: { subLabelOf: ['spouseOf'] }, ...held('spouseOf') },
    ['partner:functional-hierarchy', 'spouseOf:functional-hierarchy']],
  ['functional-hierarchy (an equivalent of an inverse-functional label)', { hires: { equivalentLabel: ['employerOf'] }, ...held('employerOf') },
    ['hires:functional-hierarchy', 'employerOf:functional-hierarchy']],
  ['fixed-in-hierarchy (sameAs)', { mirrors: { subLabelOf: ['sameAs'] } }, ['mirrors:fixed-in-hierarchy']],
  ['fixed-in-hierarchy (differentFrom)', { distinct: { equivalentLabel: ['differentFrom'] } }, ['distinct:fixed-in-hierarchy']],
  ['equivalent-reads-differently (symmetric)', { pal: { equivalentLabel: ['knows'] }, ...held('knows') }, ['pal:equivalent-reads-differently']],
  ['equivalent-reads-differently (transitive)', { within: { equivalentLabel: ['partOf'] }, ...held('partOf') }, ['within:equivalent-reads-differently']],
  ['endpoints-outside-parent (an endpoint outside)', { livesIn: { subLabelOf: ['locatedIn'], endpoints: { from: ['Pet'], to: ['Place'] } }, ...held('locatedIn') },
    ['livesIn:endpoints-outside-parent']],
  ['endpoints-outside-parent (none under a parent with endpoints)', { situatedIn: { subLabelOf: ['locatedIn'] }, ...held('locatedIn') },
    ['situatedIn:endpoints-outside-parent']],
];
/** The library entries the group apply rows apply: the row's written label alone, one group per row. */
const HIER_ENTRIES = HIER_ROWS.map(([, edges], i) => {
  const [typeName, schema] = Object.entries(edges)[0];
  return { name: `hier-entry-${i}`, knowledgeType: 'edge', typeName, schemaGroup: `hier-${i}`, schema, createdAt: AT, updatedAt: AT };
});

describe('every schema save door refuses a contradicting declaration and stores nothing', () => {
  let inst, schemaLibraryRouter, linkLabels;
  before(async () => {
    inst = await bootSchemaInstance(dir, {
      spaces: [
        { id: SPACE, label: 'Pets', folders: [], meta: structuredClone(META) },
        { id: HIER, label: 'Hierarchy', folders: [], meta: { typeSchemas: { entity: structuredClone(HIER_ENTITIES), edge: structuredClone(HIER_HELD) } } },
        { id: 'general', label: 'General', builtIn: true, folders: [] },
      ],
      library: [OWNS_ENTRY, ...HIER_ENTRIES],
    });
    ({ schemaLibraryRouter } = await import('../../server/dist/api/schema-library.js'));
    ({ ALL_LINK_LABELS: linkLabels } = await import('../../server/dist/brain/traverse-graph.js'));
  });
  after(() => inst?.close());
  beforeEach(() => inst.reset());

  // The space already holds `ownedBy`; the meta names `owns` first, so the single-type PUT writes `owns` and is judged on the merged map.
  const CONTRADICTION = { typeSchemas: { edge: { owns: { inverseOf: 'ownedBy' }, ownedBy: {} } } };
  for (const door of [...INLINE_DOORS, CREATE_DOOR, ...VALIDATE_DOORS]) {
    it(`${door}: an inverse name that is already a label is refused, naming both, and nothing is stored`, async () => {
      const before = inst.heldTypes(SPACE);
      const out = await inst.doors[door](SPACE, structuredClone(CONTRADICTION));
      assert.equal(out.refused, true, `${door} accepted it (${out.status})`);
      assert.equal(out.status, 422, `${door}: ${out.text}`);
      assert.match(out.text, /\bowns\b/, out.text);
      assert.match(out.text, /\bownedBy\b/, out.text);
      assert.deepEqual(inst.heldTypes(SPACE), before, `${door} stored something`);
      assert.equal(inst.loader.getConfig().spaces.some(s => s.id === `${SPACE}-new`), false, `${door} created a space`);
    });
  }

  it('the group apply refuses a group entry whose inverse names a label the space has, and commits nothing', async () => {
    const before = inst.heldTypes(SPACE);
    const out = await callRoute(schemaLibraryRouter, 'post', '/groups/:group/apply',
      { params: { group: 'ownership' }, body: { spaceId: SPACE }, authToken: { rights: { instanceAdmin: true, perSpace: {} } } });
    assert.equal(out.code, 422, JSON.stringify(out.body));
    assert.match(JSON.stringify(out.body), /owns.*ownedBy|ownedBy.*owns/);
    assert.deepEqual(inst.heldTypes(SPACE), before, 'the group apply stored the contradiction');
  });

  it('a reserved label is refused as an inverse name: supersedes, and every synthetic link label', async () => {
    assert.ok(linkLabels.length >= 6, 'the link labels did not load');
    for (const reserved of ['supersedes', ...linkLabels]) {
      const out = await inst.doors['put-schema'](SPACE, { typeSchemas: { ...META.typeSchemas, edge: { ownedBy: {}, x: { inverseOf: reserved } } } });
      assert.equal(out.status, 422, `${reserved}: ${out.text}`);
      assert.match(out.text, new RegExp(reserved.replace('.', '\\.')));
    }
  });

  it('a valid declaration is stored by the save door', async () => {
    const out = await inst.doors['put-single-type'](SPACE, { typeSchemas: { edge: { owns: { inverseOf: 'ownerOf', transitive: false } } } });
    assert.equal(out.refused, false, out.text);
    assert.deepEqual(inst.heldTypes(SPACE).edge.owns, { inverseOf: 'ownerOf', transitive: false });
  });

  // Q-778 (design c): every hierarchy contradiction is refused at every save door with the label code and its causes, and nothing is stored.
  const causesOf = (out) => (out.body?.causes?.labels ?? []).map(c => `${c.label}:${c.reason}`);
  for (const [name, edges, want] of HIER_ROWS) {
    for (const door of [...INLINE_DOORS, CREATE_DOOR, ...VALIDATE_DOORS]) {
      it(`${door}: ${name} is refused with its causes, and nothing is stored`, async () => {
        const before = inst.heldTypes(HIER);
        const out = await inst.doors[door](HIER, { typeSchemas: { edge: structuredClone(edges), entity: structuredClone(HIER_ENTITIES) } });
        assert.equal(out.refused, true, `${door} accepted it (${out.status})`);
        assert.equal(out.status, 422, `${door}: ${out.text.slice(0, 400)}`);
        assert.equal(out.body?.code, 'label_declaration_refused', `${door} carries no label code: ${out.text.slice(0, 400)}`);
        const causes = causesOf(out);
        assert.deepEqual(want.filter(w => !causes.includes(w)), [], `${door}: a cause is missing: ${out.text.slice(0, 400)}`);
        assert.deepEqual(inst.heldTypes(HIER), before, `${door} stored something`);
        assert.equal(inst.loader.getConfig().spaces.some(s => s.id === `${HIER}-new`), false, `${door} created a space`);
      });
    }
  }

  HIER_ROWS.forEach(([name, , want], i) => {
    it(`the group apply refuses ${name} and commits nothing`, async () => {
      const before = inst.heldTypes(HIER);
      const out = await callRoute(schemaLibraryRouter, 'post', '/groups/:group/apply',
        { params: { group: `hier-${i}` }, body: { spaceId: HIER }, authToken: { rights: { instanceAdmin: true, perSpace: {} } } });
      assert.equal(out.code, 422, JSON.stringify(out.body).slice(0, 400));
      assert.equal(out.body?.code, 'label_declaration_refused', JSON.stringify(out.body).slice(0, 400));
      const causes = (out.body?.causes?.labels ?? []).map(c => `${c.label}:${c.reason}`);
      assert.deepEqual(want.filter(w => !causes.includes(w)), [], JSON.stringify(out.body).slice(0, 400));
      assert.deepEqual(inst.heldTypes(HIER), before, 'the group apply stored the contradiction');
    });
  });

  it('a valid hierarchy is stored by the save door, with both fields', async () => {
    const out = await inst.doors['put-single-type'](HIER, { typeSchemas: { edge: { companion: { subLabelOf: ['knows'], symmetric: true } } } });
    assert.equal(out.refused, false, out.text);
    assert.deepEqual(inst.heldTypes(HIER).edge.companion, { subLabelOf: ['knows'], symmetric: true });
    const twin = await inst.doors['put-single-type'](HIER, { typeSchemas: { edge: { buddy: { equivalentLabel: ['knows'], symmetric: true } } } });
    assert.equal(twin.refused, false, twin.text);
    assert.deepEqual(inst.heldTypes(HIER).edge.buddy, { equivalentLabel: ['knows'], symmetric: true });
  });
});
