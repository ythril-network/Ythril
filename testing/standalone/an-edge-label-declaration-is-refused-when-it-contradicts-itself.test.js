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
];
/** The reasons one type alone decides, which the strict body refuses. */
const ONE_TYPE = new Set(['self', 'inverse-and-symmetric', 'transitive-and-functional', 'unequal-endpoints',
  'transitive-and-inverse-functional', 'inverse-functional-and-symmetric']);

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

  for (const field of [['inverseOf', 'ownedBy'], ['symmetric', true], ['transitive', true], ['inverseFunctional', true]]) {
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

describe('every schema save door refuses a contradicting declaration and stores nothing', () => {
  let inst, schemaLibraryRouter, linkLabels;
  before(async () => {
    inst = await bootSchemaInstance(dir, {
      spaces: [
        { id: SPACE, label: 'Pets', folders: [], meta: structuredClone(META) },
        { id: 'general', label: 'General', builtIn: true, folders: [] },
      ],
      library: [OWNS_ENTRY],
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
});
