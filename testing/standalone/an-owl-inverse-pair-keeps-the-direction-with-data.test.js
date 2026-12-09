/**
 * An owl:inverseOf pair keeps one direction: the one with data, else the code-point-earlier IRI, and a stored declaration wins (bundle-277,
 * Q-776; design 3B, F9, amendments A6, A13, A16).
 *
 * ## The rule
 *
 * owl:inverseOf is symmetric, so which of the two properties is the stored label and which its inverse name is a storage choice. A file that
 * says it (one triple) is followed: the subject is the stored side, as the export writes it (A6), unless only the object's label has data in
 * the space (A13). A file that does not say it (the pair stated both ways) is decided by the data: the label with stored edges keeps its
 * direction; with data on both or on neither, the IRI that is first in code-point order (never UTF-16 order, where an astral character sorts
 * before U+FF5E). On expand or update the space's stored declaration wins. The IRI that is dropped is named in the answer by a reason code of
 * its own, never silently lost and never one of the codes a statement is named by today.
 *
 * The data is handed in (`labelsWithData`, a Set of label names): the import act probes the store and the reader stays pure.
 *
 * ## Seen red
 *
 * Expected on 05fb57eb7: readInverse reads only the space's own vocabulary, so a foreign pair is named no-field and two separate labels come
 * back, neither holding the other as its inverse name.
 *
 * Run: node --test testing/standalone/an-owl-inverse-pair-keeps-the-direction-with-data.test.js (after the server and schema builds)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { read, Q, LIT, ex } from './_schema-from-rdf-doors.mjs';

/** U+FF5E, in the Basic Multilingual Plane. */
const WIDE = ex('p\u{FF5E}');
/** U+1F600, astral: its UTF-16 code units (D83D DE00) sort before FF5E, its code point after. */
const SMILE = ex('p\u{1F600}');
const NAME = { [WIDE]: 'wide', [SMILE]: 'smile' };
/** The reason codes a statement is named by before this bundle: the dropped side's code is none of them. */
const EARLIER_WHYS = ['no-field', 'looser-field', 'unreadable-value', 'space-level', 'export-description', 'second-value', 'kept-as-stored', 'no-owner'];

const base = [Q(ex('Thing'), 'rdf:type', 'owl:Class')];
/** The pair, the object-first triple stated first so "first in the file" is neither answer; `both` states it the other way too. */
const pair = ({ both }) => [
  ...base,
  Q(WIDE, 'rdf:type', 'owl:ObjectProperty'), Q(SMILE, 'rdf:type', 'owl:ObjectProperty'),
  Q(WIDE, 'rdfs:label', LIT('wide')), Q(SMILE, 'rdfs:label', LIT('smile')),
  Q(SMILE, 'owl:inverseOf', WIDE), ...(both ? [Q(WIDE, 'owl:inverseOf', SMILE)] : []),
];

/** The stored label and its inverse name, from an answer: the one edge type that holds an inverse name. */
function storedSide(answer) {
  const holders = Object.entries(answer.typeSchemas.edge ?? {}).filter(([, def]) => typeof def?.inverseOf === 'string');
  assert.equal(holders.length, 1, `one label holds the other as its inverse name: ${JSON.stringify(answer.typeSchemas.edge)}; named: ${JSON.stringify(answer.notTaken.filter(n => n.constraint === 'owl:inverseOf'))}`);
  const [stored, def] = holders[0];
  return { stored, inverse: def.inverseOf, edge: answer.typeSchemas.edge };
}

/** The entry naming the dropped IRI. */
const droppedEntries = (answer, iri) => answer.notTaken.filter(n => n.subject === iri && !EARLIER_WHYS.includes(n.why));

const CASES = [
  // [what, both ways?, labels with data, the stored label]
  ['stated both ways, no data: the code-point-earlier IRI (U+FF5E before U+1F600, which UTF-16 order puts first)', true, [], 'wide'],
  ['stated both ways, data on the code-point-later label: that label keeps its direction', true, ['smile'], 'smile'],
  ['stated both ways, data on the code-point-earlier label: that label keeps its direction', true, ['wide'], 'wide'],
  ['stated both ways, data on both: the code-point-earlier IRI', true, ['wide', 'smile'], 'wide'],
  ['one triple, no data: its subject is the stored side, as the export writes it (A6)', false, [], 'smile'],
  ['one triple, data on its object only: the object keeps its direction (A13)', false, ['wide'], 'wide'],
  ['one triple, data on its subject only: the subject stays the stored side', false, ['smile'], 'smile'],
];

describe('an owl:inverseOf pair keeps one direction', () => {
  for (const [what, both, data, expected] of CASES) {
    it(what, () => {
      const answer = read(pair({ both }), { from: ['declared'], labelsWithData: new Set(data) });
      assert.deepEqual(answer.refusals, []);
      assert.deepEqual(answer.notTaken.filter(n => n.constraint === 'owl:inverseOf' && n.why === 'no-field'), [], 'owl:inverseOf between two declared properties is named no-field');
      const { stored, inverse, edge } = storedSide(answer);
      assert.equal(stored, expected, `the stored label: ${JSON.stringify(edge)}`);
      assert.equal(inverse, expected === 'wide' ? 'smile' : 'wide');
      assert.deepEqual(Object.keys(edge), [expected], 'the inverse name is no label of its own');
      assert.equal(edge[expected].iri, expected === 'wide' ? WIDE : SMILE, 'the stored label keeps its own IRI');
      assert.equal(answer.counts.outside, 0, 'a statement of the pair was left outside');
    });
  }

  it('the dropped IRI is named, by one reason code of its own, in every case', () => {
    const whys = new Set();
    for (const [what, both, data, expected] of CASES) {
      const answer = read(pair({ both }), { from: ['declared'], labelsWithData: new Set(data) });
      const dropped = expected === 'wide' ? SMILE : WIDE;
      const entries = droppedEntries(answer, dropped);
      assert.ok(entries.length >= 1, `${what}: the dropped IRI ${NAME[dropped]} is not named by a code of its own: ${JSON.stringify(answer.notTaken.filter(n => n.subject === dropped))}`);
      for (const e of entries) whys.add(e.why);
    }
    assert.equal(whys.size, 1, `the dropped IRI is named by one code: ${[...whys].join(', ')}`);
  });

  it('on expand the space\'s stored declaration wins over the data and the order', () => {
    const stored = { entity: {}, fact: {}, chrono: {}, edge: { smile: { iri: SMILE, inverseOf: 'wide' } } };
    for (const mode of ['expand', 'update']) {
      const answer = read(pair({ both: true }), { from: ['declared'], mode, stored, labelsWithData: new Set(['wide']) });
      assert.deepEqual(answer.refusals, [], mode);
      assert.equal(answer.typeSchemas.edge?.smile?.inverseOf, 'wide', `${mode}: the stored declaration did not win: ${JSON.stringify(answer.typeSchemas.edge)}`);
      // The inverse name is no label of its own (as in the cases above): a read that adds `wide` beside the stored `smile` stores the pair twice.
      assert.equal(answer.typeSchemas.edge?.wide, undefined, `${mode}: the inverse name was added as a label of its own: ${JSON.stringify(answer.typeSchemas.edge)}`);
    }
  });

  // R2 (fix round 1): a side whose name is already a stored label (no inverseOf, no edges) cannot become an inverse name (Q-765 refuses it), so
  // it is the stored side before the data and the code-point rule; the other is its inverse name.
  it('a side already stored as a plain label is the stored side, whatever the order and the data: update gives it the inverse name, expand keeps it as it is and names the claim', () => {
    const stored = { entity: {}, fact: {}, chrono: {}, edge: { smile: { iri: SMILE } } };
    for (const mode of ['expand', 'update']) {
      for (const data of [[], ['wide'], ['wide', 'smile']]) {
        const answer = read(pair({ both: true }), { from: ['declared'], mode, stored, labelsWithData: new Set(data) });
        assert.deepEqual(answer.refusals, [], mode);
        // `update` changes the stored label to carry the claim; `expand` adds no field to a stored type (06f): it keeps `smile` as it is and names the claim.
        if (mode === 'update') assert.equal(answer.typeSchemas.edge?.smile?.inverseOf, 'wide', `${mode}, data ${JSON.stringify(data)}: the stored label smile did not become the stored side: ${JSON.stringify(answer.typeSchemas.edge)}`);
        else {
          assert.equal(answer.typeSchemas.edge?.smile?.inverseOf, undefined, `${mode}, data ${JSON.stringify(data)}: expand added a field to the stored type: ${JSON.stringify(answer.typeSchemas.edge)}`);
          // K5: the claim kept is the pair's owl:inverseOf (not any kept field), and R2-1: the other side's statements follow it. The stored label keeps no
          // inverse name, so the other side is held as none: its statements are named kept-as-stored, never `inverse-name` ("inverse name of smile").
          assert.ok(answer.notTaken.some(n => n.why === 'kept-as-stored' && n.constraint.endsWith('inverseOf')), `${mode}, data ${JSON.stringify(data)}: the kept inverseOf claim is not named: ${JSON.stringify(answer.notTaken)}`);
          assert.deepEqual(answer.notTaken.filter(n => n.why === 'inverse-name'), [], `${mode}, data ${JSON.stringify(data)}: a statement is named an inverse name of a label that holds none: ${JSON.stringify(answer.notTaken)}`);
          assert.ok(answer.notTaken.some(n => n.why === 'kept-as-stored' && n.subject === WIDE), `${mode}, data ${JSON.stringify(data)}: the other side's statements are not named kept-as-stored: ${JSON.stringify(answer.notTaken)}`);
        }
        if (mode === 'update') assert.ok(answer.notTaken.some(n => n.why === 'inverse-name'), `${mode}, data ${JSON.stringify(data)}: the dropped side is not named an inverse name: ${JSON.stringify(answer.notTaken)}`);
        assert.equal(answer.typeSchemas.edge?.wide, undefined, `${mode}: the inverse name was added as a label of its own: ${JSON.stringify(answer.typeSchemas.edge)}`);
      }
    }
  });

  it('the answer is the same whatever order the quads come in', () => {
    const quads = pair({ both: true });
    const forward = read(quads, { from: ['declared'], labelsWithData: new Set() });
    const backward = read([...quads].reverse(), { from: ['declared'], labelsWithData: new Set() });
    assert.deepEqual(backward.typeSchemas, forward.typeSchemas);
    assert.equal(storedSide(forward).stored, 'wide');
  });
});
