/**
 * Which dots and lines a filter state shows (bundle-441, Q-1083; design 5.4, vet g3 S3 and S4).
 *
 * Each case is a clause of R14, R15, R18 or R19, or of an amendment:
 * - a hidden type hides its records and every edge at them; a hidden label hides its edges and leaves their records shown (R15);
 * - the visibility is one byte per record and one per edge, 1 shown and 0 hidden, with the shown and total counts (R18, R19);
 * - the filter is keyed by name, so a type `editRecord` adds is hidden when its name is (R19);
 * - the menus' entries count each type and label, most first then by name, and drop a type no record holds any more (S3);
 * - "only this type" hides every other type and keeps the labels (R14);
 * - types named `__proto__`, `constructor` and `toString` count and hide like any other (S4: counted by index or Map, never a plain object).
 */
import { describe, expect, it } from 'vitest';
import { editRecord, parseGraphCloud, type GraphCloud } from './cloud';
import { NO_FILTER, cloudVisibility, labelEntries, onlyType, typeEntries, type CloudFilter } from './filters';

/**
 * Six records: p0 and p1 are people, t2, t3 and t4 things, o5 an org. Edges: p0-t2 knows, p0-p1 knows, t2-t3 cites, t3-t4 cites, p1-o5 works.
 */
const IDS = ['p0', 'p1', 't2', 't3', 't4', 'o5'];
const TYPES = ['person', 'thing', 'org'];
const TYPE = [0, 0, 1, 1, 1, 2];
const LABELS = ['knows', 'cites', 'works'];
const PAIRS: Array<[number, number, number]> = [[0, 2, 0], [0, 1, 0], [2, 3, 1], [3, 4, 1], [1, 5, 2]];

function sample(): GraphCloud {
  return parseGraphCloud({
    space: 's', revision: 'r', members: ['s'], memberRecords: [IDS.length], ids: IDS, names: IDS, types: [...TYPES], type: [...TYPE],
    labels: LABELS, edges: PAIRS.flatMap(([a, b]) => [a, b]), edgeLabel: PAIRS.map(([, , l]) => l), edgesLeftOut: 0,
  });
}
const filter = (hiddenTypes: string[] = [], hiddenLabels: string[] = []): CloudFilter => ({ hiddenTypes: new Set(hiddenTypes), hiddenLabels: new Set(hiddenLabels) });
const shownIds = (c: GraphCloud, dot: Uint8Array): string[] => c.ids.filter((_, i) => dot[i] === 1);
const shownEdges = (c: GraphCloud, edge: Uint8Array): string[] =>
  Array.from(c.src, (s, e) => `${c.ids[s]}-${c.ids[c.dst[e]]}`).filter((_, e) => edge[e] === 1);

describe('the visibility of a filter (R15)', () => {
  it('a hidden type hides its records and every edge at them; a hidden label hides its edges only', () => {
    const c = sample();
    const byType = cloudVisibility(c, filter(['thing']));
    expect(shownIds(c, byType.dot)).toEqual(['p0', 'p1', 'o5']);
    expect(shownEdges(c, byType.edge), 'p0-t2 goes with t2; t2-t3 and t3-t4 with their things').toEqual(['p0-p1', 'p1-o5']);
    const byLabel = cloudVisibility(c, filter([], ['cites']));
    expect(shownIds(c, byLabel.dot), 'a hidden label hides no record').toEqual(IDS);
    expect(shownEdges(c, byLabel.edge)).toEqual(['p0-t2', 'p0-p1', 'p1-o5']);
  });

  it('shows everything with no filter, and ignores a name the cloud does not hold', () => {
    const c = sample();
    for (const f of [NO_FILTER, filter(['planet'], ['orbits'])]) {
      const v = cloudVisibility(c, f);
      expect(shownIds(c, v.dot)).toEqual(IDS);
      expect(shownEdges(c, v.edge)).toHaveLength(PAIRS.length);
    }
  });
});

describe('counts and bitsets (R18, R19)', () => {
  it('counts the records and edges shown and their totals', () => {
    const c = sample();
    const v = cloudVisibility(c, filter(['person'], ['cites']));
    expect(shownIds(c, v.dot)).toEqual(['t2', 't3', 't4', 'o5']);
    expect({ shownRecords: v.shownRecords, totalRecords: v.totalRecords, shownEdges: v.shownEdges, totalEdges: v.totalEdges })
      .toEqual({ shownRecords: 4, totalRecords: 6, shownEdges: 0, totalEdges: 5 });
    const none = cloudVisibility(c, NO_FILTER);
    expect([none.shownRecords, none.shownEdges]).toEqual([6, 5]);
  });

  it('the dot and edge bitsets hold one byte per record and per edge, 1 shown and 0 hidden', () => {
    const c = sample();
    const v = cloudVisibility(c, filter(['org'], ['knows']));
    expect(v.dot).toBeInstanceOf(Uint8Array);
    expect(v.edge).toBeInstanceOf(Uint8Array);
    expect(v.dot.length).toBe(c.ids.length);
    expect(v.edge.length).toBe(c.src.length);
    expect(Array.from(v.dot)).toEqual([1, 1, 1, 1, 1, 0]);
    expect(Array.from(v.edge)).toEqual([0, 0, 1, 1, 0]);
  });

  it('a filter keyed by type name holds after editRecord adds a type', () => {
    const c = sample();
    const f = filter(['robot']);
    expect(shownIds(c, cloudVisibility(c, f).dot)).toEqual(IDS);
    editRecord(c, 3, 't3', 'robot');
    expect(shownIds(c, cloudVisibility(c, f).dot), 'the record retyped to the hidden name is hidden').toEqual(['p0', 'p1', 't2', 't4', 'o5']);
    editRecord(c, 3, 't3', 'thing');
    expect(shownIds(c, cloudVisibility(c, f).dot), 'and shown again when retyped away').toEqual(IDS);
  });
});

describe('the menus\' entries (R11, vet g3 S3)', () => {
  it('counts each type and label, most first, then by name', () => {
    const c = sample();
    expect(typeEntries(c).map((e) => [e.key, e.count])).toEqual([['thing', 3], ['person', 2], ['org', 1]]);
    expect(labelEntries(c).map((e) => [e.key, e.count])).toEqual([['cites', 2], ['knows', 2], ['works', 1]]);
  });

  it('drops a type no record holds any more after a retype', () => {
    const c = sample();
    editRecord(c, 5, 'o5', 'thing');
    expect(typeEntries(c).map((e) => e.key)).toEqual(['thing', 'person']);
  });
});

describe('only this type (R14)', () => {
  it('onlyType hides every other type and keeps the labels as they were', () => {
    const c = sample();
    const before = filter(['person'], ['cites']);
    const after = onlyType(c, 'person', before);
    expect([...after.hiddenTypes].sort()).toEqual(['org', 'thing']);
    expect([...after.hiddenLabels]).toEqual(['cites']);
    expect([...before.hiddenTypes], 'the filter it was given is not changed').toEqual(['person']);
    expect(shownIds(c, cloudVisibility(c, after).dot)).toEqual(['p0', 'p1']);
  });
});

describe('prototype-named types and labels (vet g3 S4)', () => {
  const NAMES = ['__proto__', 'constructor', 'toString'];
  function hostile(): GraphCloud {
    const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
    return parseGraphCloud({
      space: 's', revision: 'r', members: ['s'], memberRecords: [ids.length], ids, names: ids, types: NAMES, type: [0, 0, 0, 1, 1, 2],
      labels: NAMES, edges: [0, 3, 1, 4, 2, 5, 3, 5], edgeLabel: [0, 0, 1, 2], edgesLeftOut: 0,
    });
  }

  it('prototype-named types count right', () => {
    const c = hostile();
    expect(typeEntries(c).map((e) => [e.key, e.count])).toEqual([['__proto__', 3], ['constructor', 2], ['toString', 1]]);
    expect(labelEntries(c).map((e) => [e.key, e.count])).toEqual([['__proto__', 2], ['constructor', 1], ['toString', 1]]);
  });

  it('a prototype-named type or label hides exactly its own records and edges', () => {
    const c = hostile();
    const v = cloudVisibility(c, filter(['__proto__'], ['toString']));
    expect(shownIds(c, v.dot)).toEqual(['d', 'e', 'f']);
    expect(shownEdges(c, v.edge), 'd-f is toString, so hidden; the rest touch a __proto__ record').toEqual([]);
    const only = onlyType(c, 'constructor', NO_FILTER);
    expect([...only.hiddenTypes].sort()).toEqual(['__proto__', 'toString']);
    expect(({} as Record<string, unknown>)['polluted'], 'nothing reached Object.prototype').toBeUndefined();
  });
});
