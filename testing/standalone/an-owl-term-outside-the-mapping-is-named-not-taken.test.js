/**
 * Every OWL or RDFS term outside the D-75 term set (b1) is named not taken, never left outside the answer (bundle-277, Q-776; D-75
 * decomposition b1 "Not asked for ... exported/imported as not taken"; interfaces §4, §5).
 *
 * ## The rule, over the whole set
 *
 * b1 maps inverseOf, Symmetric, Transitive, InverseFunctional, subClassOf, equivalentClass, disjointWith, the fixed sameAs and differentFrom,
 * and AllDisjointClasses read as pairwise disjointWith. Every other OWL or RDFS term a file states, about a class or property the reader takes
 * or as a node of its own, is a named not-taken entry: the counts say `outside: 0`, and an entry names the term. A term no row of the reader
 * knows is the case this prevents: a file's axiom that vanishes from the answer without a word.
 *
 * One case per term, judged together so the set is held whole: a term that is named today and one that is not fail or pass as one rule.
 *
 * ## Seen red
 *
 * Expected on 05fb57eb7: the nodes typed owl:AllDifferent, owl:AllDisjointProperties and owl:NegativePropertyAssertion declare nothing the
 * reader takes, so their statements are counted outside (probe p2 counted AllDisjointClasses the same way: outside 8).
 *
 * Run: node --test testing/standalone/an-owl-term-outside-the-mapping-is-named-not-taken.test.js (after the server and schema builds)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { read, Q, N, I, LIST, INT, ex, VOCAB } from './_schema-from-rdf-doors.mjs';

const A = ex('Person');
const B = ex('Agent');
const base = [
  Q(A, 'rdf:type', 'owl:Class'), Q(B, 'rdf:type', 'owl:Class'),
  Q(ex('knows'), 'rdf:type', 'owl:ObjectProperty'), Q(ex('likes'), 'rdf:type', 'owl:ObjectProperty'),
];

/** [the term as the answer spells it, the statements that state it]. Every term the b1 table lists as not asked for, and the node forms. */
const TERMS = [
  ['owl:AsymmetricProperty', [Q(ex('knows'), 'rdf:type', 'owl:AsymmetricProperty')]],
  ['owl:ReflexiveProperty', [Q(ex('knows'), 'rdf:type', 'owl:ReflexiveProperty')]],
  ['owl:IrreflexiveProperty', [Q(ex('knows'), 'rdf:type', 'owl:IrreflexiveProperty')]],
  // Q-778 (design h, A8): between two edge labels the file or the space declares, these two are taken (below); to a target that is no edge
  // label (an undeclared address, a datatype property) they stay outside the mapping, named by the label reader.
  ['rdfs:subPropertyOf', [Q(ex('knows'), 'rdfs:subPropertyOf', ex('related'))]],
  ['owl:equivalentProperty', [Q(ex('name'), 'rdf:type', 'owl:DatatypeProperty'), Q(ex('knows'), 'owl:equivalentProperty', ex('name'))]],
  ['owl:propertyDisjointWith', [Q(ex('knows'), 'owl:propertyDisjointWith', ex('likes'))]],
  ['owl:propertyChainAxiom', [Q(ex('knows'), 'owl:propertyChainAxiom', LIST(I(ex('likes')), I(ex('likes'))))]],
  ['owl:hasKey', [Q(A, 'owl:hasKey', LIST(I(ex('knows'))))]],
  ['owl:disjointUnionOf', [Q(A, 'owl:disjointUnionOf', LIST(I(B)))]],
  ['owl:complementOf', [Q(A, 'owl:complementOf', B)]],
  ['owl:unionOf', [Q(A, 'owl:unionOf', LIST(I(B)))]],
  ['owl:intersectionOf', [Q(A, 'owl:intersectionOf', LIST(I(B)))]],
  ['owl:oneOf', [Q(A, 'owl:oneOf', LIST(I(ex('ada'))))]],
  ['owl:minCardinality', [
    Q(A, 'rdfs:subClassOf', N('r')), Q(N('r'), 'rdf:type', 'owl:Restriction'), Q(N('r'), 'owl:onProperty', ex('knows')), Q(N('r'), 'owl:minCardinality', INT(2)),
  ]],
  ['owl:AllDifferent', [Q(N('d'), 'rdf:type', 'owl:AllDifferent'), Q(N('d'), 'owl:members', LIST(I(ex('ada')), I(ex('bob'))))]],
  ['owl:AllDisjointProperties', [Q(N('p'), 'rdf:type', 'owl:AllDisjointProperties'), Q(N('p'), 'owl:members', LIST(I(ex('knows')), I(ex('likes'))))]],
  ['owl:NegativePropertyAssertion', [
    Q(N('n'), 'rdf:type', 'owl:NegativePropertyAssertion'), Q(N('n'), 'owl:sourceIndividual', ex('ada')),
    Q(N('n'), 'owl:assertionProperty', ex('knows')), Q(N('n'), 'owl:targetIndividual', ex('bob')),
  ]],
];

describe('an OWL or RDFS term outside the D-75 term set', () => {
  it('is named not taken, every one of them, and none is left outside the answer', () => {
    const wrong = [];
    for (const [term, statements] of TERMS) {
      const answer = read([...base, ...statements], { from: ['declared'] });
      if (answer.refusals.length > 0) { wrong.push(`${term}: refused ${JSON.stringify(answer.refusals).slice(0, 200)}`); continue; }
      if (answer.counts.outside !== 0) wrong.push(`${term}: ${answer.counts.outside} statements left outside, neither taken nor named`);
      if (answer.counts.statements !== answer.counts.taken + answer.counts.notTaken + answer.counts.outside) wrong.push(`${term}: the counts do not sum`);
      const naming = answer.notTaken.filter(n => n.constraint === term || n.object === term);
      if (naming.length === 0) wrong.push(`${term}: no not-taken entry names it`);
      if (answer.taken.some(t => t.constraint === term || t.object === term)) wrong.push(`${term}: taken as a field, though D-75 maps it to none`);
    }
    assert.deepEqual(wrong, [], wrong.join('\n'));
  });

  it('the classes and properties beside it are still taken: a term outside the set costs nothing else', () => {
    for (const [term, statements] of TERMS) {
      const answer = read([...base, ...statements], { from: ['declared'] });
      assert.ok(answer.typeSchemas.entity?.Person, `${term}: Person was not taken`);
      assert.ok(answer.typeSchemas.edge?.knows, `${term}: knows was not taken`);
    }
  });

  // Q-778 (design h, A8): rdfs:subPropertyOf and owl:equivalentProperty are in the mapping now, but only between edge labels: one between two
  // labels the file declares, or to a label the space already holds, is taken as the label's field; the not-taken rows above stay named.
  const HIERARCHY = [
    ['rdfs:subPropertyOf', 'subLabelOf'],
    ['owl:equivalentProperty', 'equivalentLabel'],
  ];
  for (const [term, field] of HIERARCHY) {
    it(`${term} between two labels the file declares is taken as ${field}, and nothing is left unnamed`, () => {
      const answer = read([...base, Q(ex('knows'), term, ex('likes'))], { from: ['declared'] });
      assert.deepEqual(answer.refusals, []);
      assert.deepEqual(answer.typeSchemas.edge?.knows?.[field], ['likes'], `knows.${field}: ${JSON.stringify(answer.typeSchemas.edge)}`);
      assert.ok(answer.taken.some(t => t.constraint === term && t.field === field), `${term} is not listed as taken`);
      assert.deepEqual(answer.notTaken.filter(n => n.constraint === term), [], `${term} between two declared labels is still named not taken`);
      assert.equal(answer.counts.outside, 0);
    });

    it(`${term} to a label the space holds is taken as ${field} (expand)`, () => {
      // The space's own vocabulary addresses, so the stored label is found by its address with no `iri` of its own.
      const own = (name) => `${VOCAB}edge/${name}`;
      const file = [Q(own('knows'), 'rdf:type', 'owl:ObjectProperty'), Q(own('knows'), term, own('likes'))];
      const stored = { edge: { likes: {} } };
      const answer = read(file, { from: ['declared'], mode: 'expand', stored });
      assert.deepEqual(answer.refusals, []);
      assert.deepEqual(answer.typeSchemas.edge?.knows?.[field], ['likes'], `knows.${field}: ${JSON.stringify(answer.typeSchemas.edge)}`);
    });

    it(`${term} to an address that is no edge label of the file or the space is named, not taken`, () => {
      const answer = read([...base, Q(ex('knows'), term, ex('nowhere'))], { from: ['declared'] });
      assert.deepEqual(answer.refusals, []);
      assert.equal(answer.typeSchemas.edge?.knows?.[field], undefined, `a target that is no label was taken as ${field}`);
      assert.ok(answer.notTaken.some(n => n.constraint === term), `${term} to no label is not named`);
    });
  }

  // R3 (fix round 1): the sweep names a term OUTSIDE b1. A statement of a b1 predicate (rdfs:label, rdfs:comment, owl:sameAs, ...) about no
  // class or property the reader takes (an individual's, as a data file carries them) is no term outside b1: it is not named with that text.
  it('an individual\'s rdfs:label, rdfs:comment, owl:sameAs and owl:differentFrom are not named as terms outside the set', () => {
    const individual = [
      Q(ex('ada'), 'rdfs:label', { kind: 'literal', value: 'Ada' }), Q(ex('ada'), 'rdfs:comment', { kind: 'literal', value: 'a person' }),
      Q(ex('ada'), 'owl:sameAs', ex('ada2')), Q(ex('ada'), 'owl:differentFrom', ex('bob')),
    ];
    const answer = read([...base, ...individual], { from: ['declared'] });
    assert.deepEqual(answer.refusals, []);
    const wrongly = answer.notTaken.filter(n => n.subject === ex('ada'));
    assert.deepEqual(wrongly, [], `a statement of a b1 predicate about an individual was named as a term outside the D-75 set: ${JSON.stringify(wrongly)}`);
    assert.equal(answer.counts.statements, answer.counts.taken + answer.counts.notTaken + answer.counts.outside);
  });
});
