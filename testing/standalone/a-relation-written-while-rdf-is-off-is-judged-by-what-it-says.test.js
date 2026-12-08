/**
 * A type relation is judged by what the write says of it, while RDF is off and on the switch-off (Q-1069 review, L1 and L2).
 *
 * ## What it prevents
 *
 * - **A changed relation stored while RDF is off (L1).** With RDF off before and after, every relation is an `rdf-off` issue and the issue has
 *   no name, so its key was only its place. A changed list matched what `before` held at that place and was dropped before the rule "a kept
 *   relation is plain data, a changed one is refused" was asked. The changed relation was stored, and read the moment RDF came on again, which
 *   the owner's decision forbids. An `rdf-off` or `edge-scoped` issue (a refusal of the field as written) is excused only by the field's value
 *   being what `before` held, never by its place.
 * - **A reordered list counted as a change (L2).** The closure reads a relation list as a set, so a switch-off that sends `['Pet','Animal']`
 *   over a stored `['Animal','Pet']` keeps the relation: it is no change.
 * - A label declaration edited while off is judged as before: a new contradiction is refused, an unchanged declaration is not.
 *
 * Run: node --test testing/standalone/a-relation-written-while-rdf-is-off-is-judged-by-what-it-says.test.js   (after the schema build)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';

const OFF = Object.freeze({ before: false, after: false });
const SWITCH_OFF = Object.freeze({ before: true, after: false });
const zoo = (cat, extra = {}) => ({ entity: { Animal: {}, Pet: {}, Cat: cat }, ...extra });

let schema;
before(async () => { schema = await import('../../schema/dist/internal.js'); });

/** What a write leaves refused: the causes as `kind:type.field reason`, or `null` for accepted. */
function refused(written, before_, rdf) {
  const out = schema.typeSchemasRefusal(written, { library: [], rdf, before: before_, after: written });
  return out === null ? null : [...(out.causes?.relations ?? []).map(r => `${r.kind}:${r.type}.${r.field} ${r.reason}`), ...(out.causes?.labels ?? []).map(l => `edge:${l.label}.${l.field} ${l.reason}`)];
}

describe('L1: an edit made while RDF is already off is judged by its value', () => {
  const stored = zoo({ subTypeOf: ['Animal'] });
  it('a changed list is refused rdf-off', () => {
    assert.deepEqual(refused(zoo({ subTypeOf: ['Animal', 'Pet'] }), stored, OFF), ['entity:Cat.subTypeOf rdf-off']);
  });
  it('every relation field is judged so, and a field newly declared is refused', () => {
    for (const field of ['subTypeOf', 'equivalentTo', 'disjointWith']) {
      const was = zoo({ [field]: ['Animal'] });
      assert.deepEqual(refused(zoo({ [field]: ['Pet'] }), was, OFF), [`entity:Cat.${field} rdf-off`], `${field}: a changed list was accepted while off`);
      assert.equal(refused(zoo({ [field]: ['Animal'] }), was, OFF), null, `${field}: an unchanged list was refused while off`);
      assert.deepEqual(refused(zoo({ [field]: ['Animal'] }), zoo({}), OFF), [`entity:Cat.${field} rdf-off`], `${field}: a new list was accepted while off`);
    }
  });
  it('an unchanged relation is accepted, with other types edited beside it', () => {
    assert.equal(refused(zoo({ subTypeOf: ['Animal'] }, { fact: { Note: {} } }), stored, OFF), null);
  });
  it('an edge type that declares a relation (stored before the refusal existed) is judged the same: changed is refused, unchanged is not', () => {
    const was = { edge: { knows: { subTypeOf: ['x'] } } };
    assert.deepEqual(refused({ edge: { knows: { subTypeOf: ['x', 'y'] } } }, was, OFF), ['edge:knows.subTypeOf edge-scoped']);
    assert.equal(refused({ edge: { knows: { subTypeOf: ['x'] } } }, was, OFF), null);
  });
  it('an edge-label declaration edited while off: a new contradiction is refused, an unchanged declaration is not', () => {
    const was = { edge: { knows: { transitive: true } } };
    assert.deepEqual(refused({ edge: { knows: { inverseOf: 'knows' } } }, was, OFF), ['edge:knows.inverseOf self']);
    assert.equal(refused({ edge: { knows: { transitive: true } } }, was, OFF), null);
    assert.deepEqual(refused({ edge: { knows: { transitive: true }, likes: { inverseOf: 'likes' } } }, was, OFF), ['edge:likes.inverseOf self']);
  });
});

describe('F1 (final review): while RDF is off a list that only shrinks, or follows a rename, is plain data kept', () => {
  const pets = (cat, types = ['Animal', 'Dog', 'Bird']) => ({ entity: { ...Object.fromEntries(types.map(t => [t, {}])), Cat: cat } });
  const stored = pets({ disjointWith: ['Dog', 'Bird'] });
  it('deleting a type the list names saves: the list lost an entry, which weakens the declaration', () => {
    assert.equal(refused(pets({ disjointWith: ['Bird'] }, ['Animal', 'Bird']), stored, OFF), null);
  });
  it('renaming a type the list names saves: the new name stands where the old one stood', () => {
    assert.equal(refused(pets({ disjointWith: ['Hound', 'Bird'] }, ['Animal', 'Hound', 'Bird']), stored, OFF), null);
  });
  it('every relation field follows so', () => {
    for (const field of ['subTypeOf', 'equivalentTo', 'disjointWith']) {
      const was = pets({ [field]: ['Dog', 'Bird'] });
      assert.equal(refused(pets({ [field]: ['Bird'] }, ['Animal', 'Bird']), was, OFF), null, `${field}: a delete was refused while off`);
      assert.equal(refused(pets({ [field]: ['Hound', 'Bird'] }, ['Animal', 'Hound', 'Bird']), was, OFF), null, `${field}: a rename was refused while off`);
    }
  });
  it('adding a type to the list is still refused, a new type or one the space already holds', () => {
    assert.deepEqual(refused(pets({ disjointWith: ['Dog', 'Bird', 'Animal'] }), stored, OFF), ['entity:Cat.disjointWith rdf-off']);
    assert.deepEqual(refused(pets({ disjointWith: ['Dog', 'Bird', 'Fish'] }, ['Animal', 'Dog', 'Bird', 'Fish']), stored, OFF), ['entity:Cat.disjointWith rdf-off']);
  });
  it('a name added beside a deleted one is no rename when the added type is old, or when nothing was renamed', () => {
    assert.deepEqual(refused(pets({ disjointWith: ['Animal', 'Bird'] }, ['Animal', 'Bird']), stored, OFF), ['entity:Cat.disjointWith rdf-off']);
    assert.deepEqual(refused(pets({ disjointWith: ['Bird', 'Animal'] }), pets({ disjointWith: ['Bird'] }), OFF), ['entity:Cat.disjointWith rdf-off']);
  });
  it('one deleted type does not pay for two new names', () => {
    assert.deepEqual(refused(pets({ disjointWith: ['Hound', 'Pup', 'Bird'] }, ['Animal', 'Hound', 'Pup', 'Bird']), stored, OFF), ['entity:Cat.disjointWith rdf-off']);
  });
});

describe('L2: a reordered list is no change', () => {
  const stored = zoo({ subTypeOf: ['Animal', 'Pet'] });
  it('a switch-off sending the same names in another order is accepted', () => {
    assert.equal(refused(zoo({ subTypeOf: ['Pet', 'Animal'] }), stored, SWITCH_OFF), null);
  });
  it('while already off, a reordered list is accepted too', () => {
    assert.equal(refused(zoo({ subTypeOf: ['Pet', 'Animal'] }), stored, OFF), null);
  });
  it('a really changed list is still refused, a name more or another (a name fewer only weakens it: F1 below)', () => {
    assert.deepEqual(refused(zoo({ subTypeOf: ['Pet', 'Cat'] }), stored, SWITCH_OFF), ['entity:Cat.subTypeOf rdf-off']);
    assert.deepEqual(refused(zoo({ subTypeOf: ['Pet', 'Animal', 'Cat'] }), stored, SWITCH_OFF), ['entity:Cat.subTypeOf rdf-off']);
  });
});
