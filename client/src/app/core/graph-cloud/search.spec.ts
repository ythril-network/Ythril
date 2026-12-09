/**
 * Search by name over the cloud (bundle-441, Q-1082; design 5.4 and guard G2, with the amendments on Q-1082's plan).
 *
 * Each case is a clause of R1, R9 or R16, or of an amendment:
 * - a name matches when it holds the text, whatever the case of either; a space and a dash are the same on both sides (design section 2), and
 *   both sides are NFC-normalised (vet g3 S6);
 * - the matches come most connected first, ties by index (R9; vet g2 P1 builds that order once, at load);
 * - an empty or blank text matches nothing;
 * - a hidden record is never a match, and the visibility is required: a bitset of the wrong length throws (G2);
 * - a record renamed through `editRecord` is found by its new name and not by its old one in the next pass (vet g2 P5: editRecord refolds it).
 * Identities are asserted, never counts alone.
 */
import { describe, expect, it } from 'vitest';
import { editRecord, parseGraphCloud, type GraphCloud } from './cloud';
import { foldName, searchMatches } from './search';

/** A cloud of the given names; `pairs` joins records by index. */
function cloudOf(names: string[], pairs: Array<[number, number]> = []): GraphCloud {
  const ids = names.map((_, i) => `r${i}`);
  return parseGraphCloud({
    space: 's', revision: 'r', members: ['s'], memberRecords: [names.length], ids, names, types: ['T'], type: names.map(() => 0),
    labels: ['joins'], edges: pairs.flat(), edgeLabel: pairs.map(() => 0), edgesLeftOut: 0,
  });
}
const all = (c: GraphCloud): Uint8Array => new Uint8Array(c.ids.length).fill(1);
const found = (c: GraphCloud, text: string, dot = all(c)): string[] => Array.from(searchMatches(c, text, dot), (i) => c.names[i]);
const sorted = (xs: string[]): string[] => [...xs].sort();

describe('matching (R1)', () => {
  const c = cloudOf(['Alpha', 'alphabet', 'ALPHONSE', 'Beta', 'gamma-alp', 'delta']);

  it('finds every record whose name holds the text, whatever its case', () => {
    expect(sorted(found(c, 'alp'))).toEqual(sorted(['Alpha', 'alphabet', 'ALPHONSE', 'gamma-alp']));
    expect(sorted(found(c, 'ALP'))).toEqual(sorted(found(c, 'alp')));
    expect(sorted(found(c, 'bet'))).toEqual(sorted(['alphabet', 'Beta']));
    expect(found(c, 'zeta')).toEqual([]);
  });

  it('reads a space in the text as a dash, and a space in a name as a dash', () => {
    const notes = cloudOf(['my note', 'my-note', 'My  Note', 'my\tnote', 'mynote', 'my notes kept']);
    const want = sorted(['my note', 'my-note', 'My  Note', 'my\tnote', 'my notes kept']);
    expect(sorted(found(notes, 'my note')), 'a space in the text').toEqual(want);
    expect(sorted(found(notes, 'my-note')), 'a dash in the text finds the names with a space').toEqual(want);
    expect(found(notes, 'my note')).not.toContain('mynote');
  });

  it('matches a composed and a decomposed accent alike (NFC on both sides)', () => {
    const decomposed = 'Café notes', composed = 'Café menu';
    const cafes = cloudOf([decomposed, composed, 'cafeteria']);
    expect(sorted(found(cafes, 'café'))).toEqual(sorted([decomposed, composed]));
    expect(sorted(found(cafes, 'café'))).toEqual(sorted([decomposed, composed]));
  });

  it('foldName lowercases and turns every whitespace run into one dash', () => {
    expect(foldName('My  Note')).toBe('my-note');
    expect(foldName('A\tB\nC')).toBe('a-b-c');
    expect(foldName('already-folded')).toBe('already-folded');
  });
});

describe('order and edges of the text (R9)', () => {
  /** degrees: Hub 3, Ann 2, Abe 1, Ada 1, Al 1, Bo 0; every name but Bo holds "a". */
  const c = cloudOf(['Ada', 'Hub-a', 'Abe', 'Ann', 'Al', 'Bo'], [[1, 0], [1, 2], [1, 3], [3, 4]]);

  it('orders the matches by degree, most connected first, ties by index', () => {
    expect(found(c, 'a')).toEqual(['Hub-a', 'Ann', 'Ada', 'Abe', 'Al']);
  });

  it('an empty or blank text matches nothing', () => {
    for (const text of ['', ' ', '   ', '\t\n']) {
      const m = searchMatches(c, text, all(c));
      expect(m, JSON.stringify(text)).toBeInstanceOf(Int32Array);
      expect(Array.from(m), JSON.stringify(text)).toEqual([]);
    }
  });

  it('a renamed record is found by its new name in the next pass, and no longer by its old one', () => {
    const r = cloudOf(['Alpha', 'Beta', 'Gamma']);
    expect(found(r, 'alpha')).toEqual(['Alpha']);
    editRecord(r, 1, 'Alphorn', 'T');
    expect(sorted(found(r, 'alph'))).toEqual(['Alpha', 'Alphorn']);
    editRecord(r, 0, 'Omega', 'T');
    expect(found(r, 'alpha'), 'the old name is gone from the next pass').toEqual([]);
    expect(found(r, 'omega')).toEqual(['Omega']);
  });
});

describe('hidden records (R16, G2)', () => {
  const c = cloudOf(['Alpha', 'Alpine', 'Alps', 'Beta']);

  it('a hidden record is never a match', () => {
    const dot = all(c);
    dot[1] = 0;
    expect(sorted(found(c, 'alp', dot))).toEqual(['Alpha', 'Alps']);
    dot.fill(0);
    expect(found(c, 'alp', dot)).toEqual([]);
  });

  it('a visibility of the wrong length is refused, never read as "everything shown"', () => {
    expect(() => searchMatches(c, 'alp', new Uint8Array(c.ids.length - 1).fill(1))).toThrow(RangeError);
    expect(() => searchMatches(c, 'alp', new Uint8Array(0))).toThrow(RangeError);
  });
});
