/**
 * A schema this product exports reads back as an equal schema (bundle-270, slice S8, Q-754; amendments A7 and A13).
 *
 * ## The defect this prevents
 *
 * A user who exports a space's schema and imports the file into an empty space expects the same types. A reader that drops a field the export
 * wrote gives a space that looks imported and is not; one that reads a field looser (a required property that comes back optional, a one-only
 * edge label that comes back many, an allowed-values list that comes back open) gives a strict space that accepts what the schema forbade.
 * `schemaFromRdf` in `server/src/rdf/schema-from-rdf.ts` is the inverse of `schemaGraph` (`schema-owl-shacl.ts`); this file holds that inverse
 * against the forward mapping's own output, never against a hand-written copy of it.
 *
 * ## What it holds
 *
 * - **Each knowledge type**: the entity, fact, chrono and edge types of the export's fixture space come back equal, field by field, from the
 *   shapes, from the shapes and the OWL axioms together, and through the text the writers write (Turtle and JSON-LD, read by the import parser).
 * - **Every field of a type and a property is in the fixture**: the field lists are read from the schema package's own zod shapes, so a field
 *   added to the schema fails here until the fixture states it and the export carries it.
 * - **What the export does not carry** is written out below as a list; each entry is shown to be what it says (the schema states it, the read
 *   back has it not), and the forward mapping's own list of fields it does not export must equal the space-level part of it.
 * - **OWL alone** reads back what OWL carries (the own terms, their labels, comments, ranges, enumerations and restrictions), as a literal
 *   expected schema.
 * - **A property's mark** (`carries`, Q-991) comes back whole or not at all: a quantity without its usual unit, or in a unit that is no
 *   UCUM code, is named unreadable and the property comes back unmarked, never with half a mark.
 * - **The answer is type schemas only** (A7): no validation mode, strict linkage, purpose or space rule is an answer field; the ontology's
 *   statements about them are named as not taken.
 *
 * Run: node --test testing/standalone/a-schema-export-imports-back-as-an-equal-schema.test.js (after the server and schema builds)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { META, FP, read, exported, throughText, forward } from './_schema-from-rdf-doors.mjs';

const schemaPackage = await import('../../schema/dist/index.js');
const vocab = await import('../../server/dist/rdf/ythril-vocabulary.js').catch(() => ({}));

const clone = (x) => structuredClone(x);

/** The fixture space with the fields its base lacks: a type's rules, embedding suppression, and retention on an entity. */
const FULL = (() => {
  const meta = clone(META);
  meta.typeSchemas.entity.person.rules = { adult: { rule: 'self.age >= 18', message: 'must be an adult' }, named: { rule: 'size(self.name) > 0', message: 'a name is needed' } };
  meta.typeSchemas.entity.gadget = { suppressEmbeddings: true, retention: { days: 90 }, description: 'A thing that is not embedded' };
  meta.typeSchemas.fact.note.suppressEmbeddings = false;
  // Q-991: both marks, so a space imported elsewhere keeps what its companion keys and unit-less values mean.
  meta.typeSchemas.entity.person.propertySchemas.bio = { type: 'string', carries: { kind: 'languages' } };
  meta.typeSchemas.entity.person.propertySchemas.mass = { type: 'number', carries: { kind: 'quantity', unit: 'kg' } };
  // Q-1009: a type's and a property's earlier names come back in their order, newest first.
  meta.typeSchemas.entity.gadget.renamedFrom = ['device', 'widget'];
  meta.typeSchemas.entity.person.propertySchemas.score.renamedFrom = ['rating', 'grade'];
  // Q-765: an edge label's readings, all three fields in one schema (an inverse name beside a symmetric label and a transitive one), and
  // two labels that each declare their own inverse name, neither of which is a label key (a declared label's key as an inverse name is refused).
  Object.assign(meta.typeSchemas.edge, {
    owns: { inverseOf: 'ownedBy', description: 'One person owns another' },
    // Q-773: one manager per person managed, `owl:InverseFunctionalProperty`.
    manages: { inverseOf: 'managedBy', inverseFunctional: true },
    part_of: { inverseOf: 'has_part', transitive: true },
    friend_of: { symmetric: true, endpoints: { from: ['person'], to: ['person'] } },
  });
  // Q-778: an edge label's hierarchy, both fields: a sub-label of a plain label, and an equivalent of that sub-label.
  Object.assign(meta.typeSchemas.edge, {
    holds: { subLabelOf: ['owns'] },
    keeps: { equivalentLabel: ['holds'] },
  });
  // Q-770: a record type's relations, all three, one with two targets (written back in code-unit order).
  meta.typeSchemas.entity.robot.subTypeOf = ['gadget'];
  meta.typeSchemas.entity.individual = { equivalentTo: ['person'] };
  meta.typeSchemas.entity.person.disjointWith = ['gadget', 'robot'];
  return meta;
})();

/**
 * The fields OWL states and no shape does: an edge label's reading (Q-765: `owl:inverseOf`, `owl:SymmetricProperty`, `owl:TransitiveProperty`)
 * and a record type's relations (Q-770: `rdfs:subClassOf`, `owl:equivalentClass`, `owl:disjointWith`).
 */
const OWL_ONLY_LABEL_FIELDS = ['inverseOf', 'symmetric', 'transitive', 'inverseFunctional', 'subTypeOf', 'equivalentTo', 'disjointWith',
  // Q-778: an edge label's hierarchy (`rdfs:subPropertyOf`, `owl:equivalentProperty`).
  'subLabelOf', 'equivalentLabel'];
/** The schema a read from the shapes alone gives: `types` without what only the OWL axioms carry. */
const withoutOwlOnly = (types) => Object.fromEntries(Object.entries(types).map(([name, def]) => [name, Object.fromEntries(Object.entries(def).filter(([field]) => !OWL_ONLY_LABEL_FIELDS.includes(field)))]));
const shapesOnly = (typeSchemas) => Object.fromEntries(Object.entries(typeSchemas).map(([kind, types]) => [kind, withoutOwlOnly(types)]));

/** What the export does not carry, written out (amendment A13): a list in this test, never read from the reader. */
const NOT_CARRIED_TYPE_LEVEL = [
  { field: 'required: false', stated: m => { m.typeSchemas.entity.person.propertySchemas.name.required = false; }, reads: m => { delete m.typeSchemas.entity.person.propertySchemas.name.required; } },
  { field: 'functional: false', stated: m => { m.typeSchemas.edge.reports_to.functional = false; }, reads: m => { delete m.typeSchemas.edge.reports_to.functional; } },
  { field: 'enum: []', stated: m => { m.typeSchemas.entity.person.propertySchemas.status.enum = []; }, reads: m => { delete m.typeSchemas.entity.person.propertySchemas.status.enum; } },
  { field: 'an empty description', stated: m => { m.typeSchemas.entity.robot.description = ''; }, reads: m => { delete m.typeSchemas.entity.robot.description; } },
  { field: 'an enum member that does not fit its declared type', stated: m => { m.typeSchemas.entity.person.propertySchemas.level.enum = [1, 'two', 3]; }, reads: m => { m.typeSchemas.entity.person.propertySchemas.level.enum = [1, 3]; } },
  { field: 'a default that does not fit its declared type', stated: m => { m.typeSchemas.entity.person.propertySchemas.active.default = 'yes'; }, reads: m => { delete m.typeSchemas.entity.person.propertySchemas.active.default; } },
  { field: 'an endpoints member spelled entity:<type>, and a member twice', stated: m => { m.typeSchemas.edge.knows.endpoints = { from: ['entity:person', 'person'], to: ['person', 'UNTYPED'] }; }, reads: m => { m.typeSchemas.edge.knows.endpoints = { from: ['person'], to: ['person', 'UNTYPED'] }; } },
];
/** The fields of the space the export does not write at all, each by the forward mapping's own reason. */
const NOT_EXPORTED_SPACE_FIELDS = ['usageNotes', 'suppressEmbeddings', 'whenDuePasses', 'stampSkew', 'rdf'];
/** The fields of the space the export carries and this reader leaves to the space's own door (amendment A7: type schemas only). */
const SPACE_FIELDS_LEFT_TO_THE_SPACE = { purpose: 'rdfs:comment', validationMode: 'ythril:validationMode', strictLinkage: 'ythril:strictLinkage', rules: 'ythril:rule' };

describe('a schema this product exports reads back as an equal schema', () => {
  for (const kind of ['entity', 'fact', 'chrono', 'edge']) {
    it(`the ${kind} types come back equal from the shapes`, () => {
      const answer = read(exported(FULL), { from: ['shacl'] });
      assert.deepEqual(answer.refusals, []);
      assert.deepEqual(answer.typeSchemas[kind], withoutOwlOnly(FULL.typeSchemas[kind]));
    });
  }

  it('an edge label\'s inverse name, symmetric and transitive come back from the OWL axioms alone, and from no shape', () => {
    const fromAxioms = read(exported(FULL), { from: ['declared'] });
    assert.deepEqual(fromAxioms.refusals, []);
    for (const label of ['owns', 'manages', 'part_of', 'friend_of', 'holds', 'keeps']) {
      for (const field of OWL_ONLY_LABEL_FIELDS) {
        assert.deepEqual(fromAxioms.typeSchemas.edge[label]?.[field], FULL.typeSchemas.edge[label][field], `${label}.${field} from the OWL axioms`);
      }
    }
    const fromShapes = read(exported(FULL), { from: ['shacl'] });
    for (const def of Object.values(fromShapes.typeSchemas.edge)) for (const field of OWL_ONLY_LABEL_FIELDS) assert.ok(!Object.hasOwn(def, field), `a shape read gave ${field}`);
  });

  it('an inverse name that is no edge of the space\'s vocabulary is named, not kept', () => {
    const quads = exported(FULL);
    const foreign = { kind: 'iri', value: 'http://schema.org/isOwnedBy' };
    const planted = quads.map(q => (q.predicate.value.endsWith('#inverseOf') && q.object.value.endsWith('/ownedBy') ? { ...q, object: foreign } : q));
    const answer = read(planted, { from: ['declared'] });
    assert.deepEqual(answer.refusals, []);
    assert.equal(answer.typeSchemas.edge.owns?.inverseOf, undefined);
    assert.ok(answer.notTaken.some(n => n.constraint === 'owl:inverseOf' && n.why === 'no-field'), 'the foreign inverse is not named');
  });

  it('the whole schema comes back equal from the shapes and the OWL axioms together', () => {
    const answer = read(exported(FULL), { from: ['declared', 'shacl'] });
    assert.deepEqual(answer.refusals, []);
    assert.deepEqual(answer.typeSchemas, FULL.typeSchemas);
  });

  for (const format of ['turtle', 'jsonld']) {
    it(`the whole schema comes back equal through the ${format} the writers write`, async () => {
      const answer = read(await throughText(FULL, format), { from: ['declared', 'shacl'] });
      assert.deepEqual(answer.refusals, []);
      assert.deepEqual(answer.typeSchemas, FULL.typeSchemas);
    });
  }

  it('every field of a type and of a property is stated by the fixture, read from the schema package\'s own shapes', () => {
    const propertyFields = Object.keys(schemaPackage.PropertySchemaZ.shape);
    const typeFields = Object.keys(schemaPackage.InlineTypeSchemaZ.shape);
    const properties = Object.values(FULL.typeSchemas).flatMap(types => Object.values(types)).flatMap(def => Object.values(def.propertySchemas ?? {}));
    const types = Object.values(FULL.typeSchemas).flatMap(types => Object.values(types));
    const missing = [
      ...propertyFields.filter(f => !properties.some(p => Object.hasOwn(p, f))).map(f => `property.${f}`),
      ...typeFields.filter(f => !types.some(t => Object.hasOwn(t, f))).map(f => `type.${f}`),
    ];
    assert.deepEqual(missing, [], `the fixture does not state: ${missing.join(', ')}; the round trip does not hold them`);
  });

  it('the answer is the same whatever order the quads come in', () => {
    const quads = exported(FULL);
    const shuffled = [...quads].reverse();
    assert.deepEqual(read(shuffled, { from: ['declared', 'shacl'] }).typeSchemas, FULL.typeSchemas);
  });
});

describe('a mark the file states half is named, never stored half', () => {
  const usualUnit = `${vocab.YTHRIL_NS}usualUnit`;
  const cases = [
    ['a quantity without its usual unit', (quads) => quads.filter(q => q.predicate.value !== usualUnit)],
    ['a quantity in a unit that is no UCUM code', (quads) => quads.map(q => (q.predicate.value === usualUnit ? { ...q, object: { ...q.object, value: 'kilo' } } : q))],
  ];
  for (const [what, plant] of cases) {
    for (const from of [['shacl'], ['declared'], ['declared', 'shacl']]) {
      it(`${what}, read from ${from.join(' and ')}: the property comes back without the mark, each ythril:carries named unreadable`, () => {
        assert.equal(typeof vocab.YTHRIL_NS, 'string', 'the vocabulary module did not load');
        const answer = read(plant(exported(FULL)), { from });
        assert.deepEqual(answer.refusals, []);
        const carries = answer.notTaken.filter(n => n.constraint === 'ythril:carries');
        assert.ok(carries.length > 0 && carries.every(n => n.why === 'unreadable-value'), `ythril:carries is not named unreadable: ${JSON.stringify(carries)}`);
        assert.ok(!answer.taken.some(t => t.field === 'carries' && t.where?.prop === 'mass'), 'the half mark was taken');
        // What an unreadable mark leaves: the property itself, unmarked; the other mark of the file is still read.
        assert.deepEqual(answer.typeSchemas.entity.person.propertySchemas.mass, { type: 'number' });
        assert.deepEqual(answer.typeSchemas.entity.person.propertySchemas.bio, FULL.typeSchemas.entity.person.propertySchemas.bio);
      });
    }
  }
});

describe('what the export does not carry', () => {
  for (const row of NOT_CARRIED_TYPE_LEVEL) {
    it(`${row.field}: stated by the schema, written as nothing, read back without it`, () => {
      const stated = clone(FULL);
      row.stated(stated);
      const expected = clone(FULL);
      row.reads(expected);
      assert.notDeepEqual(stated.typeSchemas, expected.typeSchemas, 'the row states nothing the read back differs in');
      assert.deepEqual(read(exported(stated), { from: ['shacl'] }).typeSchemas, shapesOnly(expected.typeSchemas));
    });
  }

  it('the space fields the forward mapping does not export are the ones this list names, no more', () => {
    const rows = forward.SCHEMA_FIELD_EXPORT.space;
    const notExported = Object.entries(rows).filter(([, row]) => row.reason !== undefined).map(([name]) => name).filter(name => name !== 'typeSchemas');
    assert.deepEqual(notExported.sort(), [...NOT_EXPORTED_SPACE_FIELDS].sort());
  });

  it('the answer holds type schemas only: the space fields the export carries are named as not taken, never answered', () => {
    const meta = clone(FULL);
    meta.purpose = 'A space of people';
    meta.validationMode = 'strict';
    meta.strictLinkage = true;
    meta.rules = { cap: { rule: 'true', message: 'always', kinds: ['entity'] } };
    const answer = read(exported(meta), { from: ['declared', 'shacl'] });
    assert.deepEqual(Object.keys(answer).sort(), ['changes', 'counts', 'notTaken', 'refusals', 'taken', 'typeSchemas']);
    assert.deepEqual(Object.keys(answer.typeSchemas).sort(), ['chrono', 'edge', 'entity', 'fact']);
    const space = answer.notTaken.filter(n => n.why === 'space-level');
    for (const [field, constraint] of Object.entries(SPACE_FIELDS_LEFT_TO_THE_SPACE)) {
      assert.ok(space.some(n => n.constraint === constraint), `the space's ${field} (the ontology's ${constraint}) is not named as a space-level statement left to the space`);
    }
  });

  it('the space fields the export carries are exactly the ones left to the space', () => {
    const carried = Object.entries(forward.SCHEMA_FIELD_EXPORT.space).filter(([, row]) => row.reason === undefined).map(([name]) => name);
    assert.deepEqual(carried.sort(), Object.keys(SPACE_FIELDS_LEFT_TO_THE_SPACE).sort());
  });
});

describe('OWL alone reads back what OWL carries', () => {
  it('the own classes, properties, labels, comments, ranges, enumerations and restrictions, and no more', () => {
    const answer = read(exported(FULL), { from: ['declared'] });
    assert.deepEqual(answer.refusals, []);
    assert.deepEqual(answer.typeSchemas, {
      entity: {
        person: {
          description: 'A person we know',
          disjointWith: ['gadget', 'robot'],
          propertySchemas: {
            name: { type: 'string', description: 'The full name' },
            age: { type: 'number', minimum: 0, maximum: 150, description: 'Age in years' },
            status: { enum: ['active', 'retired'] },
            level: { enum: [1, 2, 3] },
            born: {},
            active: { type: 'boolean' },
            // Q-1009: a property's earlier names are an annotation of its term, as mergeFn is, so OWL alone carries them.
            score: { type: 'number', mergeFn: 'avg', renamedFrom: ['rating', 'grade'] },
            loose: {},
            code: {},
            bio: { type: 'string', carries: { kind: 'languages' } },
            mass: { type: 'number', carries: { kind: 'quantity', unit: 'kg' } },
          },
        },
        // Q-770: a record type's relations are OWL's own terms (rdfs:subClassOf, owl:equivalentClass, owl:disjointWith), so OWL alone carries them.
        robot: { subTypeOf: ['gadget'] },
        gadget: { description: 'A thing that is not embedded' },
        individual: { equivalentTo: ['person'] },
      },
      fact: { note: { propertySchemas: { weight: { type: 'number' } } } },
      chrono: { meeting: { propertySchemas: { room: { type: 'string' } } } },
      edge: {
        knows: { description: 'One person knows another', propertySchemas: { since: {}, strength: { type: 'number', minimum: 0, maximum: 1 } } },
        reports_to: { functional: true },
        // Q-765: the readings are OWL's own terms, so OWL alone carries them.
        owns: { description: 'One person owns another', inverseOf: 'ownedBy' },
        manages: { inverseOf: 'managedBy', inverseFunctional: true },
        part_of: { inverseOf: 'has_part', transitive: true },
        friend_of: { symmetric: true },
        // Q-778: the hierarchy is OWL's own terms, so OWL alone carries it.
        holds: { subLabelOf: ['owns'] },
        keeps: { equivalentLabel: ['holds'] },
      },
    });
  });

  it('what OWL does not carry is named, shape by shape and term by term', () => {
    const answer = read(exported(FULL), { from: ['declared'] });
    assert.ok(answer.notTaken.some(n => n.constraint === 'rdfs:range' && n.why === 'no-field' && n.subject.endsWith('#born')), 'a date property\'s rdfs:Literal range is not named');
    assert.equal(answer.counts.statements, answer.counts.taken + answer.counts.notTaken + answer.counts.outside, 'a statement is neither taken nor named nor outside');
  });
});

describe('a type relation round trips: a target with its own address, and a list as the store holds it (slice 1 review F6, F7)', () => {
  const OWN_IRI = 'https://example.org/vocab/Gadget';
  const withOwnAddress = () => { const m = clone(FULL); m.typeSchemas.entity.gadget.iri = OWN_IRI; return m; };
  /** The schema as the store holds it: parsed by the strict body every door and every arrival goes through. */
  const stored = (typeSchemas) => schemaPackage.TypeSchemasZ.parse(clone(typeSchemas));

  it('a relation to a type that has its own iri comes back to that type, from the axioms and the shapes together', () => {
    const m = withOwnAddress();
    const answer = read(exported(m), { from: ['declared', 'shacl'] });
    assert.deepEqual(answer.refusals, []);
    assert.deepEqual(answer.typeSchemas.entity.robot.subTypeOf, ['gadget'], 'robot.subTypeOf');
    assert.deepEqual(answer.typeSchemas.entity.person.disjointWith, ['gadget', 'robot'], 'person.disjointWith');
    assert.deepEqual(answer.typeSchemas, m.typeSchemas);
  });

  it('the axioms alone do not declare a type of its own address (its shape does), so the relation to it is named, never guessed', () => {
    const answer = read(exported(withOwnAddress()), { from: ['declared'] });
    assert.equal(answer.typeSchemas.entity.robot.subTypeOf, undefined);
    assert.ok(answer.notTaken.some(n => n.constraint === 'rdfs:subClassOf' && n.why === 'no-field'), 'the relation to an undeclared class is not named');
  });

  it('the strict body stores a relation list in one order, so two members that declare one set agree', () => {
    const a = stored({ entity: { gadget: {}, robot: {}, person: { disjointWith: ['robot', 'gadget'] } } });
    const b = stored({ entity: { gadget: {}, robot: {}, person: { disjointWith: ['gadget', 'robot'] } } });
    assert.deepEqual(a, b, 'one set of types is two stored schemas');
  });

  it('a list declared unsorted comes back as the store holds it, through the export, Turtle and JSON-LD', async () => {
    // The fixture's base space, which the store would hold (FULL's rules read fields no entity has, and are refused by the strict body).
    const m = clone(META);
    m.typeSchemas.entity.gadget = { iri: OWN_IRI };
    m.typeSchemas.entity.person.disjointWith = ['robot', 'gadget'];
    m.typeSchemas.entity.robot.subTypeOf = ['person', 'gadget'];
    const held = stored(m.typeSchemas);
    assert.deepEqual(m.typeSchemas.entity.robot.subTypeOf, ['person', 'gadget'], 'the fixture is not unsorted');
    const heldMeta = { ...m, typeSchemas: held };
    assert.deepEqual(read(exported(heldMeta), { from: ['declared', 'shacl'] }).typeSchemas, held);
    for (const format of ['turtle', 'jsonld']) {
      assert.deepEqual(read(await throughText(heldMeta, format), { from: ['declared', 'shacl'] }).typeSchemas, held, format);
    }
  });
});

/*
 * Q-776 doneWhen 1 as amended (A28): with RDF on, the resolved meta holds the fixed labels sameAs and differentFrom (withRdfFixedDefinitions,
 * the resolution the fingerprint and the export read by). They are OWL's built-in owl:sameAs and owl:differentFrom, so the export writes no own
 * ObjectProperty or NodeShape for them (their edges export under Q-1098), and the export reads back as the space's own type schemas, no fixed
 * label added.
 */
describe('the fixed labels are OWL\'s own properties, never own terms of the schema export (Q-776, A28)', () => {
  const resolved = () => {
    const meta = clone(FULL);
    meta.rdf = { ...(meta.rdf ?? {}), enabled: true };
    return schemaPackage.withRdfFixedDefinitions(meta);
  };

  it('the export writes no own ObjectProperty, no NodeShape and no statement about sameAs or differentFrom', () => {
    const meta = resolved();
    assert.ok(meta.typeSchemas.edge.sameAs && meta.typeSchemas.edge.differentFrom, 'the resolved meta holds the fixed labels (a floor: the case reads them)');
    // The fixed labels live at two addresses: the vocabulary's edge/sameAs (what the export wrote before) and OWL's own IRIs they now resolve to
    // (an export that writes `owl:sameAs a owl:ObjectProperty` or labels the OWL IRI itself makes OWL's property an own term of the space).
    const OWL_FIXED = new Set(['http://www.w3.org/2002/07/owl#sameAs', 'http://www.w3.org/2002/07/owl#differentFrom']);
    const own = exported(meta)
      .filter(q => q.subject.kind === 'iri' && (/\/edge\/(sameAs|differentFrom)(#|$)/.test(q.subject.value) || OWL_FIXED.has(q.subject.value)))
      .map(q => `${q.subject.value} ${q.predicate.value} ${q.object.value ?? q.object.id ?? ''}`);
    assert.deepEqual(own.slice(0, 8), [], `the export writes the fixed labels as own terms (${own.length} statements)`);
  });

  for (const format of [null, 'turtle', 'jsonld']) {
    it(`the export reads back as the space's own type schemas, no fixed label added (${format ?? 'the quads'})`, async () => {
      const quads = format === null ? exported(resolved()) : await throughText(resolved(), format);
      const answer = read(quads, { from: ['declared', 'shacl'] });
      assert.deepEqual(answer.refusals, []);
      assert.deepEqual(answer.typeSchemas, FULL.typeSchemas);
    });
  }
});
