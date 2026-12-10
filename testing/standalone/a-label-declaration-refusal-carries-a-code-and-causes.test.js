/**
 * A refusal of edge-label declarations carries a code and its causes by id, as a refusal of type relations does (Q-775, design 4.3, O-1 (a)).
 *
 * ## What it prevents
 *
 * A save refused for contradicting label declarations (an inverse name that is already a label, a name two labels claim) answered only
 * English prose. The editor cannot find the field a sentence names, nor word it in German or Polish, so it showed the server's English.
 * The code and the causes are built where the refusal is (`typeSchemasRefusal`), so every door answers them through the one body.
 *
 * ## What holds
 *
 * - A refusal of label declarations alone answers `label_declaration_refused` with `causes.labels`: one cause per contradiction the label
 *   table finds that the map before the write did not hold, as `{label, field, reason, other?}` (the issue without its sentence).
 * - A save that is refused for labels AND relations answers `label_declaration_refused` with `causes.relations` beside `causes.labels`;
 *   relations alone keep `type_relation_refused` (its meaning is unchanged).
 * - No member is named `issues` (the client reads `issues` as zod issues).
 * - U-7, pinned: a refusal that also holds an inherited-rule issue keeps its prose and carries no code, and so does an own definition of a
 *   fixed label (`sameAs` while RDF is on), which no cause names.
 *
 * Run: node --test testing/standalone/a-label-declaration-refusal-carries-a-code-and-causes.test.js   (after the schema build)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';

const CODE = 'label_declaration_refused';
const ON = Object.freeze({ before: true, after: true });
const OFF = Object.freeze({ before: false, after: false });
const CAUSE_KEYS = ['label', 'field', 'reason', 'other'];

let schema;
before(async () => { schema = await import('../../schema/dist/internal.js'); });

const key = (c) => `${c.label}.${c.field}:${c.reason}:${c.other ?? c.name ?? ''}`;
const relKey = (c) => `${c.kind}:${c.type}.${c.field}:${c.reason}:${c.other ?? c.name ?? ''}`;

/** One edge map per cross-label contradiction a save door refuses (the strict body refuses a type's own), and the reasons it must give. */
const MAPS = [
  ['an inverse name that is already a label', { owns: { inverseOf: 'ownedBy' }, ownedBy: {} }, ['names-a-label']],
  ['a name two labels claim', { parentOf: { inverseOf: 'childOf' }, fatherOf: { inverseOf: 'childOf' } }, ['claimed-twice', 'claimed-twice']],
  ['a cardinality on an inverse name', { owns: { inverseOf: 'ownedBy' }, ownedBy: { functional: true } }, ['functional-on-inverse-name']],
  ['an inverse that is symmetric too', { knows: { inverseOf: 'known', symmetric: true } }, ['inverse-and-symmetric']],
  // Q-778 (A6): each reason of a label hierarchy is a cause by its id, as every other label reason is.
  ['a sub-label of itself', { selfish: { subLabelOf: ['selfish'] } }, ['sub-label-self']],
  ['a sub-label of no label', { orphan: { subLabelOf: ['nowhere'] } }, ['sub-label-missing']],
  ['a ring of sub-labels', { ringA: { subLabelOf: ['ringB'] }, ringB: { subLabelOf: ['ringA'] } }, ['sub-label-cycle', 'sub-label-cycle']],
  ['a sub-label of a functional label', { spouseOf: { functional: true }, partner: { subLabelOf: ['spouseOf'] } }, ['functional-hierarchy', 'functional-hierarchy']],
  ['an equivalent of sameAs', { mirrors: { equivalentLabel: ['sameAs'] } }, ['fixed-in-hierarchy']],
  ['an equivalent that reads differently', { knows: { transitive: true }, within: { equivalentLabel: ['knows'] } }, ['equivalent-reads-differently']],
  ['a sub-label with an endpoint outside the parent\'s', { locatedIn: { endpoints: { from: ['Person'], to: ['Place'] } },
    livesIn: { subLabelOf: ['locatedIn'], endpoints: { from: ['Pet'], to: ['Place'] } } }, ['endpoints-outside-parent']],
];

describe('the refusal of label declarations carries the code and the causes', () => {
  for (const [name, edge, reasons] of MAPS) {
    it(`${name}: the code, and one cause per issue the table finds, by id only`, () => {
      const refusal = schema.typeSchemasRefusal({ edge }, { library: [], rdf: OFF });
      assert.ok(refusal, `${name} was not refused`);
      assert.equal(refusal.code, CODE, `no label code: ${refusal.message}`);
      assert.deepEqual(refusal.causes.labels.map(key).sort(), schema.labelDeclarationIssues(edge).map(key).sort());
      assert.deepEqual(refusal.causes.labels.map(c => c.reason).sort(), [...reasons].sort());
      for (const c of refusal.causes.labels) assert.deepEqual(Object.keys(c).filter(k => !CAUSE_KEYS.includes(k)), [], `a cause carries a key the wire does not name: ${JSON.stringify(c)}`);
      assert.equal(refusal.causes.relations, undefined, 'a refusal of labels alone names relations');
      assert.equal('issues' in refusal, false, 'a schema refusal carries `issues`, which the client reads as zod issues');
    });
  }

  it('fixed-in-hierarchy through the labels the server writes: a door that hands the package\'s reserved set refuses a sub-label of `supersedes`, at the sub-label', () => {
    const edge = { follows: { subLabelOf: ['supersedes'] }, supersedes: {} };
    assert.equal(schema.typeSchemasRefusal({ edge }, { library: [], rdf: OFF }), null, 'the control: with no reserved set the hierarchy is no contradiction');
    const refusal = schema.typeSchemasRefusal({ edge }, { library: [], rdf: OFF, reserved: schema.RESERVED_EDGE_LABELS });
    assert.equal(refusal?.code, CODE, `no label code: ${refusal?.message}`);
    assert.ok(refusal.causes.labels.some(c => c.label === 'follows' && c.field === 'subLabelOf' && c.reason === 'fixed-in-hierarchy' && c.other === 'supersedes'), JSON.stringify(refusal.causes.labels));
  });

  it('a hierarchy cause names its field and the label it names as `other`', () => {
    const refusal = schema.typeSchemasRefusal({ edge: { orphan: { equivalentLabel: ['nowhere'] } } }, { library: [], rdf: OFF });
    assert.equal(refusal?.code, CODE, `no label code: ${refusal?.message}`);
    assert.deepEqual(refusal.causes.labels, [{ label: 'orphan', field: 'equivalentLabel', reason: 'sub-label-missing', other: 'nowhere' }]);
  });

  it('the name a cause names is `other`, and the sentence stays the server\'s', () => {
    const refusal = schema.typeSchemasRefusal({ edge: MAPS[0][1] }, { library: [], rdf: OFF });
    assert.deepEqual(refusal.causes.labels, [{ label: 'owns', field: 'inverseOf', reason: 'names-a-label', other: 'ownedBy' }]);
    assert.match(refusal.message, /declares inverseOf "ownedBy"/);
  });

  it('a contradiction the map already held is no cause of this write', () => {
    const before = { edge: { owns: { inverseOf: 'ownedBy' }, ownedBy: {} } };
    const after = { edge: { ...before.edge, parentOf: { inverseOf: 'childOf' }, fatherOf: { inverseOf: 'childOf' } } };
    const refusal = schema.typeSchemasRefusal(after, { library: [], rdf: OFF, before });
    assert.equal(refusal?.code, CODE, refusal?.message);
    assert.deepEqual(refusal.causes.labels.map(c => c.reason), ['claimed-twice', 'claimed-twice']);
  });

  it('the body a door answers is the sentence, the code and the causes, with no `issues`', () => {
    const refusal = schema.typeSchemasRefusal({ edge: MAPS[1][1] }, { library: [], rdf: OFF });
    const body = schema.typeSchemasRefusalBody(refusal);
    assert.deepEqual(body, { error: refusal.message, code: CODE, causes: refusal.causes });
    assert.equal(schema.LABEL_DECLARATION_REFUSED, body.code, 'the package does not export the code a client compares with');
  });
});

describe('a save refused for labels and relations together', () => {
  const MIXED = { edge: { owns: { inverseOf: 'ownedBy' }, ownedBy: {} }, entity: { Cat: { subTypeOf: ['Animal'] } } };

  it('answers the label code with both cause lists, each the table\'s', () => {
    const refusal = schema.typeSchemasRefusal(MIXED, { library: [], rdf: ON });
    assert.equal(refusal?.code, CODE, `a mixed refusal: ${refusal?.code} ${refusal?.message}`);
    assert.deepEqual(refusal.causes.labels, [{ label: 'owns', field: 'inverseOf', reason: 'names-a-label', other: 'ownedBy' }]);
    assert.deepEqual(refusal.causes.relations.map(relKey), schema.typeRelationIssues(MIXED, true).map(relKey));
    assert.deepEqual(refusal.causes.relations, [{ kind: 'entity', type: 'Cat', field: 'subTypeOf', reason: 'missing', other: 'Animal' }]);
  });

  it('relations alone keep type_relation_refused, with no label list', () => {
    const refusal = schema.typeSchemasRefusal({ entity: MIXED.entity }, { library: [], rdf: ON });
    assert.equal(refusal?.code, 'type_relation_refused');
    assert.equal(refusal.causes.labels, undefined);
  });
});

describe('U-7: a part no cause names keeps the prose', () => {
  /** A rule of Cat that reads a property neither Cat nor what it inherits declares: an inherited-rule issue, judged at the save. */
  const RULED = { entity: { Animal: {}, Cat: { subTypeOf: ['Animal'], rules: { reads: { rule: 'self.properties.nope > 0', message: 'm' } } } } };

  it('the inherited-rule issue is refused (a premise: the row below tests nothing if it is not)', () => {
    const refusal = schema.typeSchemasRefusal(RULED, { library: [], rdf: ON });
    assert.ok(refusal, 'the inherited rule reading an undeclared property was accepted');
    assert.equal(refusal.code, undefined, `an inherited-rule refusal carries the code ${refusal.code}`);
  });

  it('labels refused beside an inherited-rule issue keep the prose and carry no code', () => {
    const refusal = schema.typeSchemasRefusal({ ...RULED, edge: { owns: { inverseOf: 'ownedBy' }, ownedBy: {} } }, { library: [], rdf: ON });
    assert.ok(refusal);
    assert.match(refusal.message, /declares inverseOf "ownedBy"/);
    assert.equal(refusal.code, undefined, 'a code hid the inherited-rule part, which no cause names');
    assert.deepEqual(schema.typeSchemasRefusalBody(refusal), { error: refusal.message });
  });

  it('labels refused beside an own definition of a fixed label keep the prose and carry no code', () => {
    const refusal = schema.typeSchemasRefusal({ edge: { owns: { inverseOf: 'ownedBy' }, ownedBy: {}, sameAs: { symmetric: false } } }, { library: [], rdf: ON });
    assert.ok(refusal);
    assert.match(refusal.message, /fixed definition/);
    assert.equal(refusal.code, undefined, 'a code hid the fixed-label part, which no cause names');
  });
});
