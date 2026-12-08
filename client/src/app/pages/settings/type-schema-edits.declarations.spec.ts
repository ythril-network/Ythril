/**
 * Q-775 (C3, the owner's green-lit mockup, edge pane variant 1 and entity pane layout A): the pure edits behind the D-75 controls.
 *
 * ## What it prevents
 *
 * - An inverse name and `symmetric` declared together from the editor: the server refuses the pair (`inverse-and-symmetric`), and the
 *   mockup makes it impossible by holding the readings that exclude each other in one dropdown, so its edit must clear the other one.
 * - A hierarchy picker that offers a type of another kind or the type itself (the server refuses both, `other-kind` and `self`), or that
 *   drops a target the space no longer declares, so the stale declaration could not be seen or removed (the ends picker's B-16).
 */
import { describe, it, expect } from 'vitest';
import { emptyTypeSchemaState } from './space-settings-state.service';
import { readingOf, setReading, relationChoicesFor, isStaleRelationTarget, addRelation, removeRelation } from './type-schema-edits';

describe('the reading dropdown holds one of the readings that exclude each other', () => {
  it('"another name" clears symmetric, and "the same label" clears the inverse name', () => {
    const s = emptyTypeSchemaState({ symmetric: true });
    expect(readingOf(s)).toBe('symmetric');
    setReading(s, 'inverseOf');
    expect(readingOf(s)).toBe('inverseOf');
    expect(s.symmetric).toBe(false);
    s.inverseOf = 'knownBy';
    setReading(s, 'symmetric');
    expect(s.inverseOf).toBeUndefined();
    expect(s.symmetric).toBe(true);
  });

  it('"not read" leaves neither, and states nothing a label never stated', () => {
    const s = emptyTypeSchemaState({ inverseOf: 'ownedBy' });
    setReading(s, 'none');
    expect(readingOf(s)).toBe('none');
    expect(s.inverseOf).toBeUndefined();
    expect('symmetric' in s && s.symmetric !== undefined).toBe(false);
  });

  it('"another name" with no name typed yet still reads as another name, so its name field stays shown', () => {
    const s = emptyTypeSchemaState();
    setReading(s, 'inverseOf');
    expect(readingOf(s)).toBe('inverseOf');
  });
});

describe('the hierarchy pickers offer same-kind types only', () => {
  it('offers the kind\'s other types, never the type itself nor one already picked, sorted', () => {
    expect(relationChoicesFor(['Kitten', 'Cat', 'Animal', 'Dog'], 'Cat', ['Dog'])).toEqual(['Animal', 'Kitten']);
  });

  it('a picked target the kind no longer declares is stale, and stays in the list it is in', () => {
    const s = emptyTypeSchemaState({ subTypeOf: ['Pet'] });
    expect(isStaleRelationTarget(['Animal', 'Cat'], 'Pet')).toBe(true);
    expect(isStaleRelationTarget(['Animal', 'Cat'], 'Animal')).toBe(false);
    addRelation(s, 'subTypeOf', 'Animal');
    expect(s.subTypeOf).toEqual(['Pet', 'Animal']);
  });

  it('adds once, and an emptied list is dropped, so the save sends no empty list', () => {
    const s = emptyTypeSchemaState();
    addRelation(s, 'disjointWith', 'Place');
    addRelation(s, 'disjointWith', 'Place');
    expect(s.disjointWith).toEqual(['Place']);
    removeRelation(s, 'disjointWith', 'Place');
    expect(s.disjointWith).toBeUndefined();
  });
});
