/**
 * An OWL file that states a pairing of property kinds the label table refuses (`labelDeclarationIssues`) is IMPORTED: each pairing OWL 2 allows is
 * mapped to the field that holds exactly what it says, or the statement the table drops is named not taken; the answer never carries a schema a
 * save door then refuses whole (bundle-276, Q-773 fix round, finding F1).
 *
 * ## The defect this prevents
 *
 * C1 made `owl:InverseFunctionalProperty` the label's `inverseFunctional` and refuses it beside `symmetric` (a symmetric label reads the same from both
 * ends, so its inverse-functional is its functional). `ex:marriedTo a owl:SymmetricProperty, owl:InverseFunctionalProperty` is a pairing OWL 2 DL
 * allows, and it imported before C1; the reader handed the pair on, and the save door refused the WHOLE import (`label_declaration_refused`).
 * The reader is the one place a file's statements become fields, so it settles every pairing the table refuses, the way the arrival reader does
 * (`labelReadings` ignores exactly the fields the table names): never a refusal of a file for what it states.
 *
 * ## What is asserted
 *
 * - **A table of every pairing the table refuses that an OWL file can state** (one row per reason, from the contradiction table of
 *   `an-edge-label-declaration-is-refused-when-it-contradicts-itself`): the unmapped schema gives exactly the row's reasons (so the row is a refusing
 *   shape), and the import gives no refusal, the row's exact edge map, no issue left in it (`labelDeclarationIssues`), and every dropped statement
 *   named not taken.
 * - **A mapping is exact**: symmetric with inverse-functional is `functional` (and the inverse-functional statement is taken as `functional`);
 *   an inverse name that is the label itself is `symmetric`.
 * - `unequal-endpoints` is not a row: the endpoints come from shapes only, never from OWL statements.
 *
 * Seen red at 0c1c5af10: the reader hands `{ symmetric: true, inverseFunctional: true }` (and every other row's pair) on unmapped, so each row
 * is left with the issues the table finds in it.
 *
 * Run: node --test testing/standalone/an-owl-property-pairing-the-label-table-refuses-is-mapped-or-named-never-refused.test.js (after the schema and server builds)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { VOCAB, read, Q } from './_schema-from-rdf-doors.mjs';
import { labelDeclarationReasons, OF_ALL_LABELS_TOGETHER } from './_label-declaration-reasons.mjs';

const internal = await import('../../schema/dist/internal.js');

const RESERVED = new Set(['supersedes']);
const label = (name) => `${VOCAB}edge/${name}`;
/** Statements declaring `name` an object property with the given kinds (`owl:SymmetricProperty`, ...). */
const property = (name, ...kinds) => [Q(label(name), 'rdf:type', 'owl:ObjectProperty'), ...kinds.map(k => Q(label(name), 'rdf:type', `owl:${k}`))];
const inverse = (name, other) => Q(label(name), 'owl:inverseOf', label(other));
const subProperty = (name, parent) => Q(label(name), 'rdfs:subPropertyOf', label(parent));
const equivalent = (name, other) => Q(label(name), 'owl:equivalentProperty', label(other));

/**
 * `statements`: the file. `raw`: the edge map the statements state taken one for one (what the table is asked of). `reasons`: what the table finds in it.
 * `edge`: what the import answers. `named`: the statements dropped, as `[constraint, object]`.
 */
const ROWS = [
  { name: 'symmetric and inverse-functional (F1)', reasons: ['inverse-functional-and-symmetric'],
    statements: property('marriedTo', 'SymmetricProperty', 'InverseFunctionalProperty'),
    raw: { marriedTo: { symmetric: true, inverseFunctional: true } },
    edge: { marriedTo: { symmetric: true, functional: true } }, named: [] },
  { name: 'symmetric, functional and inverse-functional', reasons: ['inverse-functional-and-symmetric'],
    statements: property('marriedTo', 'SymmetricProperty', 'InverseFunctionalProperty', 'FunctionalProperty'),
    raw: { marriedTo: { symmetric: true, functional: true, inverseFunctional: true } },
    edge: { marriedTo: { symmetric: true, functional: true } }, named: [] },
  { name: 'an inverse that is the label itself', reasons: ['self'],
    statements: [...property('knows'), inverse('knows', 'knows')],
    raw: { knows: { inverseOf: 'knows' } },
    edge: { knows: { symmetric: true } }, named: [] },
  { name: 'an inverse that is a label of the file', reasons: ['names-a-label'],
    statements: [...property('owns'), inverse('owns', 'ownedBy'), ...property('ownedBy')],
    raw: { owns: { inverseOf: 'ownedBy' }, ownedBy: {} },
    // Q-776 (06f, OWL pairs): a pair of two labels the file declares is ONE label holding the other as its inverse name; the other is no label of its own.
    edge: { owns: { inverseOf: 'ownedBy' } }, named: [] },
  { name: 'each of two labels the inverse of the other', reasons: ['names-a-label', 'names-a-label'],
    statements: [...property('owns'), inverse('owns', 'ownedBy'), ...property('ownedBy'), inverse('ownedBy', 'owns')],
    raw: { owns: { inverseOf: 'ownedBy' }, ownedBy: { inverseOf: 'owns' } },
    // Stated both ways with no stored edges: the property whose address comes first in code-point order is the label (06f).
    edge: { ownedBy: { inverseOf: 'owns' } }, named: [] },
  { name: 'an inverse name two labels claim', reasons: ['claimed-twice', 'claimed-twice'],
    statements: [...property('owns'), inverse('owns', 'heldBy'), ...property('keeps'), inverse('keeps', 'heldBy')],
    raw: { owns: { inverseOf: 'heldBy' }, keeps: { inverseOf: 'heldBy' } },
    edge: { owns: {}, keeps: {} }, named: [['owl:inverseOf', undefined], ['owl:inverseOf', undefined]] },
  { name: 'an inverse that is also symmetric', reasons: ['inverse-and-symmetric'],
    statements: [...property('owns', 'SymmetricProperty'), inverse('owns', 'ownedBy')],
    raw: { owns: { inverseOf: 'ownedBy', symmetric: true } },
    edge: { owns: { inverseOf: 'ownedBy' } }, named: [['rdf:type', 'owl:SymmetricProperty']] },
  { name: 'transitive and functional', reasons: ['transitive-and-functional'],
    statements: property('partOf', 'TransitiveProperty', 'FunctionalProperty'),
    raw: { partOf: { transitive: true, functional: true } },
    edge: { partOf: { functional: true } }, named: [['rdf:type', 'owl:TransitiveProperty']] },
  { name: 'transitive and inverse-functional', reasons: ['transitive-and-inverse-functional'],
    statements: property('partOf', 'TransitiveProperty', 'InverseFunctionalProperty'),
    raw: { partOf: { transitive: true, inverseFunctional: true } },
    edge: { partOf: { inverseFunctional: true } }, named: [['rdf:type', 'owl:TransitiveProperty']] },
  { name: 'an inverse name the server writes itself', reasons: ['reserved'],
    statements: [...property('supersededBy'), inverse('supersededBy', 'supersedes')],
    raw: { supersededBy: { inverseOf: 'supersedes' } },
    edge: { supersededBy: {} }, named: [['owl:inverseOf', undefined]] },
  { name: 'a functional label that is the inverse name of another', reasons: ['functional-on-inverse-name'],
    statements: [...property('keeps'), inverse('keeps', 'keptBy'), ...property('keptBy', 'FunctionalProperty')],
    raw: { keeps: { inverseOf: 'keptBy' }, keptBy: { functional: true } },
    // The other side of the pair is the inverse name, not a label: its own statements are named `inverse-name` (06f), the functional one among them.
    edge: { keeps: { inverseOf: 'keptBy' } }, named: [['rdf:type', 'owl:FunctionalProperty', 'inverse-name']] },
  { name: 'an inverse-functional label that is the inverse name of another', reasons: ['functional-on-inverse-name'],
    statements: [...property('owns'), inverse('owns', 'ownedBy'), ...property('ownedBy', 'InverseFunctionalProperty')],
    raw: { owns: { inverseOf: 'ownedBy' }, ownedBy: { inverseFunctional: true } },
    edge: { owns: { inverseOf: 'ownedBy' } }, named: [['rdf:type', 'owl:InverseFunctionalProperty', 'inverse-name']] },
  // Q-778 (design h, A7): the hierarchy statements, between two labels the file declares, in every pairing the table refuses. A `why` of null
  // is any reason; `edge: undefined` with `namedOneOf` is a row whose plan settles that the import is not refused and leaves no issue, but
  // not which of the two statements goes: one of them is named.
  { name: 'a sub-property of itself', reasons: ['sub-label-self'],
    statements: [...property('selfish'), subProperty('selfish', 'selfish')],
    raw: { selfish: { subLabelOf: ['selfish'] } },
    edge: { selfish: {} }, named: [['rdfs:subPropertyOf', undefined, null]] },
  { name: 'a ring of sub-properties', reasons: ['sub-label-cycle', 'sub-label-cycle'],
    statements: [...property('ringA'), ...property('ringB'), subProperty('ringA', 'ringB'), subProperty('ringB', 'ringA')],
    raw: { ringA: { subLabelOf: ['ringB'] }, ringB: { subLabelOf: ['ringA'] } },
    edge: { ringA: {}, ringB: {} }, named: [['rdfs:subPropertyOf', undefined, null]] },
  { name: 'a sub-property of a functional property', reasons: ['functional-hierarchy', 'functional-hierarchy'],
    statements: [...property('spouseOf', 'FunctionalProperty'), ...property('partner'), subProperty('partner', 'spouseOf')],
    raw: { spouseOf: { functional: true }, partner: { subLabelOf: ['spouseOf'] } },
    edge: undefined, namedOneOf: [['rdfs:subPropertyOf', undefined], ['rdf:type', 'owl:FunctionalProperty']] },
  { name: 'an equivalent of an inverse-functional property', reasons: ['functional-hierarchy', 'functional-hierarchy'],
    statements: [...property('employerOf', 'InverseFunctionalProperty'), ...property('hires'), equivalent('hires', 'employerOf')],
    raw: { employerOf: { inverseFunctional: true }, hires: { equivalentLabel: ['employerOf'] } },
    edge: undefined, namedOneOf: [['owl:equivalentProperty', undefined], ['rdf:type', 'owl:InverseFunctionalProperty']] },
  { name: 'a sub-property of owl:sameAs', reasons: ['fixed-in-hierarchy'],
    statements: [...property('mirrors'), Q(label('mirrors'), 'rdfs:subPropertyOf', 'owl:sameAs')],
    raw: { mirrors: { subLabelOf: ['sameAs'] } },
    edge: { mirrors: {} }, named: [['rdfs:subPropertyOf', undefined, null]] },
  { name: 'an equivalent of a symmetric property that is not', reasons: ['equivalent-reads-differently'],
    statements: [...property('knows', 'SymmetricProperty'), ...property('pal'), equivalent('pal', 'knows')],
    raw: { knows: { symmetric: true }, pal: { equivalentLabel: ['knows'] } },
    edge: undefined, namedOneOf: [['owl:equivalentProperty', undefined], ['rdf:type', 'owl:SymmetricProperty']] },
  { name: 'an equivalent of a transitive property that is not', reasons: ['equivalent-reads-differently'],
    statements: [...property('partOf', 'TransitiveProperty'), ...property('within'), equivalent('within', 'partOf')],
    raw: { partOf: { transitive: true }, within: { equivalentLabel: ['partOf'] } },
    edge: undefined, namedOneOf: [['owl:equivalentProperty', undefined], ['rdf:type', 'owl:TransitiveProperty']] },
];

/**
 * The reasons no OWL file can state, each with why (Q-778): every other member of `LabelDeclarationReason` has a row above, read from the
 * package's own union, so a reason added with neither fails the gate below.
 */
const NOT_STATABLE = {
  'unequal-endpoints': 'the endpoints come from shapes only, never from OWL statements',
  'endpoints-outside-parent': 'the endpoints come from shapes only, never from OWL statements',
  'sub-label-missing': 'A7: the pairing pass skips it; a target that is no edge label of the file or the space is named by the label reader itself (an-owl-term-outside-the-mapping-is-named-not-taken)',
};

const reasonsOf = (edge) => internal.labelDeclarationIssues(edge, RESERVED).map(i => i.reason).sort();

describe('every pairing the label table refuses that an OWL file can state is imported', () => {
  it('every LabelDeclarationReason has a row here or is named as one no OWL file can state or no pairing, and every row\'s reason is one', () => {
    const declared = labelDeclarationReasons();
    const given = new Set(ROWS.flatMap(r => r.reasons)), named = { ...NOT_STATABLE, ...OF_ALL_LABELS_TOGETHER };
    assert.deepEqual(declared.filter(r => !given.has(r) && !Object.hasOwn(named, r)), [], 'a reason has neither a pairing row nor a why');
    assert.deepEqual([...given, ...Object.keys(named)].filter(r => !declared.includes(r)).sort(), [], 'a row or a why names a reason LabelDeclarationReason does not declare');
  });

  it('the rows are refusing shapes: the table finds exactly each row\'s reasons in the unmapped schema', () => {
    for (const row of ROWS) assert.deepEqual(reasonsOf(row.raw), [...row.reasons].sort(), `${row.name}: the row is no refusing shape`);
  });

  for (const row of ROWS) {
    it(`${row.name}: no refusal, the row's edge map, no issue left, and what was dropped is named`, () => {
      const answer = read(row.statements, { from: ['declared'] });
      assert.deepEqual(answer.refusals, [], `${row.name}: the import is refused`);
      if (row.edge !== undefined) assert.deepEqual(answer.typeSchemas.edge, row.edge);
      assert.deepEqual(reasonsOf(answer.typeSchemas.edge), [], `${row.name}: the import hands on a schema the save door refuses`);
      for (const [constraint, object, why = 'no-field'] of row.named ?? []) {
        assert.ok(answer.notTaken.some(n => n.constraint === constraint && (object === undefined || n.object === object) && (why === null || n.why === why)),
          `${row.name}: no statement ${constraint}${object ? ` ${object}` : ''} is named not taken`);
      }
      if (row.namedOneOf) {
        assert.ok(row.namedOneOf.some(([constraint, object]) => answer.notTaken.some(n => n.constraint === constraint && (object === undefined || n.object === object))),
          `${row.name}: neither statement of the pairing is named not taken`);
      }
      assert.equal(answer.counts.statements, answer.counts.taken + answer.counts.notTaken + answer.counts.outside, `${row.name}: a statement is neither taken nor named`);
    });
  }

  it('the inverse-functional statement of a symmetric label is taken as its functional, not named', () => {
    const answer = read(property('marriedTo', 'SymmetricProperty', 'InverseFunctionalProperty'), { from: ['declared'] });
    const taken = answer.taken.find(t => t.constraint === 'rdf:type' && t.object === 'owl:InverseFunctionalProperty');
    assert.equal(taken?.field, 'functional', `taken as ${taken?.field}`);
    assert.deepEqual(answer.notTaken.filter(n => n.object === 'owl:InverseFunctionalProperty'), []);
  });

  it('a label that is only inverse-functional is not changed', () => {
    const answer = read(property('owns', 'InverseFunctionalProperty'), { from: ['declared'] });
    assert.deepEqual(answer.typeSchemas.edge, { owns: { inverseFunctional: true } });
  });
});
