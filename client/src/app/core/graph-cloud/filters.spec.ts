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
import { NO_FILTER, cloudVisibility, kindEntries, labelEntries, onlyType, typeEntries, type CloudFilter, type MenuEntry } from './filters';
import type { RecordKind } from '../record-kinds';
import { kindsCloudOf, type KindsGraph } from './synthetic-cloud.fixture';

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
const filter = (hiddenTypes: string[] = [], hiddenLabels: string[] = []): CloudFilter => ({ hiddenTypes: new Set(hiddenTypes), hiddenLabels: new Set(hiddenLabels), hiddenKinds: new Set() });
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

/**
 * bundle-443: kinds. A dot is shown when its kind is not hidden and, for an entity only, its type is not hidden; a fact, a chrono entry or a file
 * carries the empty type and is never hidden or counted by an entity type. Lines to a hidden kind go with it, links included.
 */
describe('the kinds in a filter (bundle-443)', () => {
  /** Entities p0 and p1 (person), t2 (thing); a fact f3 and a file x4 (type ''); a fact f5 that carries the entity type `person` by mistake of its answer. */
  const GRAPH: KindsGraph = {
    records: [
      { id: 'p0', kind: 'entity', type: 'person' }, { id: 'p1', kind: 'entity', type: 'person' }, { id: 't2', kind: 'entity', type: 'thing' },
      { id: 'f3', kind: 'fact' }, { id: 'f5', kind: 'fact', type: 'person' }, { id: 'x4', kind: 'file' },
    ],
    edges: [[0, 1], [1, 2]],
    links: [[3, 0], [4, 2], [5, 1]],
  };
  const kindsFilter = (hiddenKinds: RecordKind[], hiddenTypes: string[] = [], hiddenLabels: string[] = []): CloudFilter =>
    ({ hiddenTypes: new Set(hiddenTypes), hiddenLabels: new Set(hiddenLabels), hiddenKinds: new Set(hiddenKinds) });

  it('NO_FILTER hides no kind', () => {
    expect(NO_FILTER.hiddenKinds).toBeInstanceOf(Set);
    expect(NO_FILTER.hiddenKinds.size).toBe(0);
  });

  it('a hidden kind hides its records while their empty type is not hidden, and leaves the entities', () => {
    const c = kindsCloudOf(GRAPH);
    const v = cloudVisibility(c, kindsFilter(['fact']));
    expect(shownIds(c, v.dot)).toEqual(['p0', 'p1', 't2', 'x4']);
    expect(c.types, 'the empty type is a type of the cloud, and not a hidden one').toContain('');
  });

  it('a hidden entity type does not hide a fact, a chrono entry or a file, not even one that carries that type name', () => {
    const c = kindsCloudOf(GRAPH);
    const v = cloudVisibility(c, kindsFilter([], ['person']));
    expect(shownIds(c, v.dot)).toEqual(['t2', 'f3', 'f5', 'x4']);
  });

  it('hiding the empty type hides no record of any kind: it is no entity type', () => {
    const c = kindsCloudOf(GRAPH);
    expect(shownIds(c, cloudVisibility(c, kindsFilter([], [''])).dot)).toEqual(c.ids);
  });

  it('a line to a hidden kind is hidden with it, a link as an edge; the lines between shown records stay', () => {
    const c = kindsCloudOf(GRAPH);
    const lines = (v: Uint8Array): string[] => Array.from(c.src, (s, e) => `${c.ids[s]}>${c.ids[c.dst[e]]}`).filter((_, e) => v[e] === 1);
    expect(lines(cloudVisibility(c, kindsFilter([])).edge)).toEqual(['p0>p1', 'p1>t2', 'f3>p0', 'f5>t2', 'x4>p1']);
    expect(lines(cloudVisibility(c, kindsFilter(['fact'])).edge)).toEqual(['p0>p1', 'p1>t2', 'x4>p1']);
    expect(lines(cloudVisibility(c, kindsFilter(['file', 'fact'])).edge)).toEqual(['p0>p1', 'p1>t2']);
  });

  it('a hidden label hides the links that carry it, as it hides edges', () => {
    const c = kindsCloudOf(GRAPH);
    const v = cloudVisibility(c, kindsFilter([], [], ['about']));
    expect(Array.from(v.edge)).toEqual([1, 1, 0, 0, 0]);
  });

  it('counts the records and lines shown with a kind hidden', () => {
    const c = kindsCloudOf(GRAPH);
    const v = cloudVisibility(c, kindsFilter(['file']));
    expect({ shownRecords: v.shownRecords, totalRecords: v.totalRecords, shownEdges: v.shownEdges, totalEdges: v.totalEdges })
      .toEqual({ shownRecords: 5, totalRecords: 6, shownEdges: 4, totalEdges: 5 });
  });

  it('the type menu counts entities only: the empty type of the other kinds, and an entity type a fact carries, are not counted', () => {
    const c = kindsCloudOf(GRAPH);
    expect(typeEntries(c).map((e) => [e.key, e.count])).toEqual([['person', 2], ['thing', 1]]);
  });

  it('the kind menu lists each kind present with its count, and none that is absent', () => {
    const c = kindsCloudOf(GRAPH);
    const asCounts = (entries: MenuEntry[]): Record<string, number> => Object.fromEntries(entries.map((e) => [e.key, e.count]));
    expect(asCounts(kindEntries(c))).toEqual({ entity: 3, fact: 2, file: 1 });
    const none = kindsCloudOf({ records: [{ id: 'a', kind: 'entity' }, { id: 'c', kind: 'chrono' }] });
    expect(asCounts(kindEntries(none))).toEqual({ entity: 1, chrono: 1 });
    expect(kindEntries(none).every((e) => e.count > 0)).toBe(true);
  });

  it('a cloud of the old shape is all entities: one kind entry, every type counted', () => {
    const c = sample();
    expect(kindEntries(c).map((e) => [e.key, e.count])).toEqual([['entity', IDS.length]]);
    expect(typeEntries(c).map((e) => e.count).reduce((a, b) => a + b, 0)).toBe(IDS.length);
  });

  it('only this type keeps the kinds and labels as they were', () => {
    const c = kindsCloudOf(GRAPH);
    const after = onlyType(c, 'person', kindsFilter(['file'], [], ['about']));
    expect([...after.hiddenKinds]).toEqual(['file']);
    expect([...after.hiddenLabels]).toEqual(['about']);
    expect([...after.hiddenTypes]).toContain('thing');
    expect([...after.hiddenTypes]).not.toContain('person');
    expect(shownIds(c, cloudVisibility(c, after).dot), 'the entities of the other type go, the facts stay').toEqual(['p0', 'p1', 'f3', 'f5']);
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
