/**
 * The whole-space cloud as typed arrays (Q-1071): the compact answer of `GET /api/brain/spaces/:spaceId/graph-cloud` goes in, typed arrays with a
 * neighbour index and degrees come out, and an answer of the wrong shape is refused by name.
 *
 * Each case is a clause of the ticket's doneWhen: on the y-flows export (1946 records, 3117 edges between two different records) the arrays and the
 * neighbours match a count made the plain way; an edge end, a type index or a table that is wrong throws and names the field, never an empty cloud;
 * a synthetic cloud of 100k records parses within the budget the owner set (DEC-F48-2: 300 ms).
 */
import { describe, expect, it } from 'vitest';
import { parseGraphCloud, GraphCloudShapeError, type GraphCloudAnswer } from './cloud';
import { kindsAnswerOf, syntheticAnswer100k, type KindsAnswer, type KindsGraph } from './synthetic-cloud.fixture';
import yflows from './yflows-cloud.fixture.json';
import { leastGithubMs } from '../../testing/machine-speed';

const YFLOWS = yflows as unknown as GraphCloudAnswer;
/** The y-flows export of 2026-12-04: its records, its edges between two different records, and the one edge from a record to itself. */
const YFLOWS_RECORDS = 1946;
const YFLOWS_EDGES = 3117;
const YFLOWS_SELF_LOOPS = 1;
/** DEC-F48-2: a 100k cloud parses in at most this many milliseconds in the client unit tests. */
const PARSE_BUDGET_MS = 300;
/** The synthetic cloud: records, edges per record (y-flows has 1.6), types and labels (y-flows has 20 and 24). */
const SYNTH_RECORDS = 100_000;
const SYNTH_EDGES_PER_RECORD = 1.6;
const SYNTH_TYPES = 20;
const SYNTH_LABELS = 24;
/** A 32-bit linear congruential generator (the glibc constants), so the synthetic cloud is the same on every run. */
const LCG_MULTIPLIER = 1103515245, LCG_INCREMENT = 12345, LCG_RANGE = 4294967296, SEED = 20261204;

const copy = (a: GraphCloudAnswer): GraphCloudAnswer => JSON.parse(JSON.stringify(a)) as GraphCloudAnswer;

/** The neighbours of every record and its degree, counted the plain way: each edge between two different records, each end once. */
function naive(a: GraphCloudAnswer): { degree: number[]; neighbours: number[][]; kept: number } {
  const degree = a.ids.map(() => 0);
  const neighbours: number[][] = a.ids.map(() => []);
  let kept = 0;
  for (let e = 0; e < a.edgeLabel.length; e++) {
    const from = a.edges[e * 2], to = a.edges[e * 2 + 1];
    if (from === to) continue;
    kept++;
    degree[from]++; degree[to]++;
    neighbours[from].push(to); neighbours[to].push(from);
  }
  return { degree, neighbours, kept };
}

function synthetic(records: number): GraphCloudAnswer {
  let s = SEED >>> 0;
  const next = (n: number): number => {
    s = (Math.imul(s, LCG_MULTIPLIER) + LCG_INCREMENT) >>> 0;
    return Math.floor((s / LCG_RANGE) * n);
  };
  const edgeCount = Math.round(records * SYNTH_EDGES_PER_RECORD);
  const edges: number[] = [], edgeLabel: number[] = [];
  for (let e = 0; e < edgeCount; e++) { edges.push(next(records), next(records)); edgeLabel.push(next(SYNTH_LABELS)); }
  return {
    space: 'synthetic', revision: 'synthetic', members: ['synthetic'], memberRecords: [records],
    ids: Array.from({ length: records }, (_, i) => `s-${i}`), names: Array.from({ length: records }, (_, i) => `synthetic record ${i}`),
    types: Array.from({ length: SYNTH_TYPES }, (_, i) => `Type-${i}`), type: Array.from({ length: records }, () => next(SYNTH_TYPES)),
    labels: Array.from({ length: SYNTH_LABELS }, (_, i) => `label-${i}`), edges, edgeLabel, edgesLeftOut: 0,
  };
}

/** The error a malformed answer throws: a GraphCloudShapeError naming `field`, never a cloud. */
function refusal(answer: unknown): GraphCloudShapeError {
  try {
    parseGraphCloud(answer);
  } catch (err) {
    expect(err).toBeInstanceOf(GraphCloudShapeError);
    return err as GraphCloudShapeError;
  }
  throw new Error('a malformed answer was parsed into a cloud');
}

describe('parseGraphCloud on the y-flows export', () => {
  const cloud = parseGraphCloud(YFLOWS);

  it('holds every record and every edge between two different records, the self-loop counted apart', () => {
    expect(cloud.ids.length).toBe(YFLOWS_RECORDS);
    expect(cloud.type.length).toBe(YFLOWS_RECORDS);
    expect(cloud.src.length).toBe(YFLOWS_EDGES);
    expect(cloud.dst.length).toBe(YFLOWS_EDGES);
    expect(cloud.label.length).toBe(YFLOWS_EDGES);
    expect(cloud.selfLoops).toBe(YFLOWS_SELF_LOOPS);
    expect(cloud.edgesLeftOut).toBe(YFLOWS.edgesLeftOut);
    expect(cloud.revision).toBe(YFLOWS.revision);
  });

  it('keeps each record its type and name, and each edge its ends and label, as the answer gave them', () => {
    for (let i = 0; i < YFLOWS_RECORDS; i++) {
      expect(cloud.types[cloud.type[i]]).toBe(YFLOWS.types[YFLOWS.type[i]]);
      expect(cloud.names[i]).toBe(YFLOWS.names[i]);
    }
    const answered = new Map<string, number>();
    for (let e = 0; e < YFLOWS.edgeLabel.length; e++) {
      const from = YFLOWS.edges[e * 2], to = YFLOWS.edges[e * 2 + 1];
      if (from === to) continue;
      const key = `${from}>${to}:${YFLOWS.labels[YFLOWS.edgeLabel[e]]}`;
      answered.set(key, (answered.get(key) ?? 0) + 1);
    }
    for (let e = 0; e < cloud.src.length; e++) {
      const key = `${cloud.src[e]}>${cloud.dst[e]}:${cloud.labels[cloud.label[e]]}`;
      answered.set(key, (answered.get(key) ?? 0) - 1);
    }
    expect([...answered.values()].every((n) => n === 0)).toBe(true);
  });

  // bundle-442, Q-1088: the built tab beside mockup C showed Phase, Convention and Assignment grey. The palette's ten colours go by the type's index,
  // and the server sends the types in the order it met them; mockup C indexed them by how many records hold each, so the ten commonest are coloured.
  it('orders the types by how many records hold each, most first, so the commonest take the palette as in mockup C', () => {
    const held = cloud.types.map((_, t) => cloud.type.filter((x) => x === t).length);
    for (let t = 1; t < held.length; t++) expect(held[t], `${cloud.types[t]} after ${cloud.types[t - 1]}`).toBeLessThanOrEqual(held[t - 1]);
    expect(cloud.types.slice(0, 4)).toEqual(['Check-Item', 'Phase', 'Option', 'Gate']);
  });

  it('puts the empty type of a memory, chrono entry or file last, whatever its count: it is drawn in its kind\'s colour, not a type\'s', () => {
    const answer = copy(YFLOWS);
    answer.types = [...answer.types, ''];
    const blank = answer.types.length - 1;
    answer.type = answer.type.map((t, i) => (i % 2 === 0 ? blank : t));
    const parsed = parseGraphCloud(answer);
    expect(parsed.types[parsed.types.length - 1]).toBe('');
    for (let i = 0; i < parsed.ids.length; i++) expect(parsed.types[parsed.type[i]]).toBe(answer.types[answer.type[i]]);
  });

  it('gives every record the degree and the neighbours a plain count gives', () => {
    const plain = naive(YFLOWS);
    expect(plain.kept).toBe(YFLOWS_EDGES);
    expect(Array.from(cloud.degree)).toEqual(plain.degree);
    expect(cloud.neighbourStart.length).toBe(YFLOWS_RECORDS + 1);
    for (let i = 0; i < YFLOWS_RECORDS; i++) {
      const own = Array.from(cloud.neighbours.subarray(cloud.neighbourStart[i], cloud.neighbourStart[i + 1])).sort((a, b) => a - b);
      expect(own).toEqual([...plain.neighbours[i]].sort((a, b) => a - b));
    }
  });
});

describe('parseGraphCloud refuses an answer of the wrong shape, by name', () => {
  it('an edge end out of range', () => {
    const bad = copy(YFLOWS);
    bad.edges[bad.edges.length - 1] = bad.ids.length;
    const err = refusal(bad);
    expect(err.field).toBe('edges');
    expect(err.message).toMatch(/edges/);
  });

  it('a type index out of range', () => {
    const bad = copy(YFLOWS);
    bad.type[0] = bad.types.length;
    const err = refusal(bad);
    expect(err.field).toBe('type');
    expect(err.message).toMatch(/type/);
  });

  it('a label index out of range', () => {
    const bad = copy(YFLOWS);
    bad.edgeLabel[0] = -1;
    expect(refusal(bad).field).toBe('edgeLabel');
  });

  it('a missing table', () => {
    const bad = copy(YFLOWS) as unknown as Record<string, unknown>;
    delete bad['labels'];
    const err = refusal(bad);
    expect(err.field).toBe('labels');
    expect(err.message).toMatch(/labels/);
  });

  it('a per-record list whose length is not the record count', () => {
    const bad = copy(YFLOWS);
    bad.names.pop();
    expect(refusal(bad).field).toBe('names');
  });

  it('member counts that do not add up to the records', () => {
    const bad = copy(YFLOWS);
    bad.memberRecords[0] -= 1;
    expect(refusal(bad).field).toBe('memberRecords');
  });

  it('an empty or absent answer, which is never read as an empty cloud', () => {
    expect(refusal({}).field).toBe('ids');
    expect(refusal(null).field).toBe('answer');
  });
});

/**
 * bundle-443, the kinds answer (`kinds=all`): each record's kind from `memberKindRecords`, links as lines after the edges, the cut carried, and an
 * answer of the old shape read as entities only. The kinds list is the wire's own: `kinds[k]` names the kind of index k.
 */
describe('parseGraphCloud on a kinds answer (bundle-443)', () => {
  /** Member `a`: two entities, a fact, a file. Member `b`: an entity, two chrono entries. Edges join entities; links join a non-entity to an entity. */
  const TWO_MEMBERS: KindsGraph = {
    records: [
      { id: 'e0', kind: 'entity', member: 'a' }, { id: 'e1', kind: 'entity', member: 'a' }, { id: 'f0', kind: 'fact', member: 'a' }, { id: 'x0', kind: 'file', member: 'a' },
      { id: 'e2', kind: 'entity', member: 'b' }, { id: 'c0', kind: 'chrono', member: 'b' }, { id: 'c1', kind: 'chrono', member: 'b' },
    ],
    edges: [[0, 1], [1, 4]],
    links: [[2, 0], [3, 1], [5, 4], [6, 2]],
  };
  it('gives every record the kind its member\'s counts put it in, member by member, kind by kind', () => {
    const cloud = parseGraphCloud(kindsAnswerOf(TWO_MEMBERS));
    expect(cloud.kind, 'a kind per record').toBeInstanceOf(Uint8Array);
    expect(Array.from(cloud.kind)).toEqual([0, 0, 1, 3, 0, 2, 2]);
    expect(Array.from(cloud.member), 'the member ranges stay as the member counts give them').toEqual([0, 0, 0, 0, 1, 1, 1]);
  });

  it('appends the links after the edges, each with edgeKind 1, its two ends in the order sent and its class label', () => {
    const answer = kindsAnswerOf(TWO_MEMBERS);
    const cloud = parseGraphCloud(answer);
    expect(cloud.edgeKind, 'a kind per line').toBeInstanceOf(Uint8Array);
    expect(Array.from(cloud.edgeKind)).toEqual([0, 0, 1, 1, 1, 1]);
    const ends = Array.from(cloud.src, (s, e) => `${cloud.ids[s]}>${cloud.ids[cloud.dst[e]]}`);
    expect(ends).toEqual(['e0>e1', 'e1>e2', 'f0>e0', 'x0>e1', 'c0>e2', 'c1>f0']);
    expect(Array.from(cloud.label.subarray(2)).map((l) => cloud.labels[l]), 'a link carries its class label').toEqual(['about', 'about', 'about', 'about']);
    expect(Array.from(cloud.label.subarray(0, 2)).map((l) => cloud.labels[l])).toEqual(['joins', 'joins']);
  });

  it('counts a link in the degrees and the neighbours of both its ends', () => {
    const cloud = parseGraphCloud(kindsAnswerOf(TWO_MEMBERS));
    const at = (id: string): number => cloud.ids.indexOf(id);
    // e0: the edge e0>e1 and the link f0>e0; f0: the links f0>e0 and c1>f0
    expect(cloud.degree[at('e0')]).toBe(2);
    expect(cloud.degree[at('f0')]).toBe(2);
    const near = (id: string): string[] => Array.from(cloud.neighbours.subarray(cloud.neighbourStart[at(id)], cloud.neighbourStart[at(id) + 1]), (j) => cloud.ids[j]).sort();
    expect(near('e2')).toEqual(['c0', 'e1']);
    expect(near('f0')).toEqual(['c1', 'e0']);
  });

  it('carries the cut, and answers null for an answer that was not cut', () => {
    const cut = { records: { shown: 7, total: 40 }, edges: { shown: 6, total: 9 } };
    expect(parseGraphCloud(kindsAnswerOf({ ...TWO_MEMBERS, cut })).cut).toEqual(cut);
    const whole = parseGraphCloud(kindsAnswerOf(TWO_MEMBERS));
    expect(whole.cut).toBeNull();
  });

  // Review of 2026-12-09, M5: `byKind` is one share per kind of the kinds table, in its order, none shown above its total.
  describe('the cut\'s byKind', () => {
    const BY_KIND = [{ shown: 2, total: 2 }, { shown: 0, total: 1 }, { shown: 1, total: 3 }, { shown: 1, total: 1 }];
    const withCut = (byKind: unknown): KindsAnswer => {
      const answer = copy(kindsAnswerOf(TWO_MEMBERS)) as KindsAnswer;
      (answer as { cut?: unknown }).cut = { records: { shown: 4, total: 7, byKind }, edges: { shown: 6, total: 9 } };
      return answer;
    };
    it('names each share\'s kind from the answer\'s kinds table, in its order', () => {
      const cut = parseGraphCloud(withCut(BY_KIND)).cut;
      expect(cut?.records.byKind).toEqual(BY_KIND.map((s, k) => ({ ...s, kind: ['entity', 'fact', 'chrono', 'file'][k] })));
    });
    it('refuses a byKind that is not one share per kind, by name', () => {
      expect(refusal(withCut(BY_KIND.slice(1))).field, 'three shares for four kinds').toBe('cut');
      expect(refusal(withCut('many')).field, 'not a list').toBe('cut');
    });
    it('refuses a share that shows more than it holds, and one that is not a count', () => {
      expect(refusal(withCut(BY_KIND.map((s, k) => (k === 2 ? { shown: 4, total: 3 } : s)))).field, 'shown above total').toBe('cut');
      expect(refusal(withCut(BY_KIND.map((s, k) => (k === 1 ? { shown: 'none', total: 1 } : s)))).field, 'not a count').toBe('cut');
    });
    it('refuses a byKind in an answer that has no kinds table to say what the shares are of', () => {
      const old = copy(YFLOWS);
      (old as { cut?: unknown }).cut = { records: { shown: 1, total: 2, byKind: [{ shown: 1, total: 2 }] }, edges: { shown: 0, total: 0 } };
      expect(refusal(old).field).toBe('cut');
    });
  });

  it('reads an answer of the old shape, with no kinds, as entities only: kind 0 for every record, edgeKind 0 for every line, no cut', () => {
    const cloud = parseGraphCloud(YFLOWS);
    expect(cloud.kind, 'a kind per record even where the answer names none').toBeInstanceOf(Uint8Array);
    expect(cloud.kind).toHaveLength(YFLOWS_RECORDS);
    expect(cloud.kind.every((k) => k === 0)).toBe(true);
    expect(cloud.edgeKind).toHaveLength(YFLOWS_EDGES);
    expect(cloud.edgeKind.every((k) => k === 0)).toBe(true);
    expect(cloud.cut).toBeNull();
  });

  it('refuses member kind counts that do not add up to the member\'s records, by name', () => {
    const bad = copy(kindsAnswerOf(TWO_MEMBERS)) as KindsAnswer;
    bad.memberKindRecords = [2, 1, 0, 0, 1, 0, 2, 0];
    expect(refusal(bad).field).toBe('memberKindRecords');
  });

  it('refuses counts that add up over all members but not member by member', () => {
    const bad = copy(kindsAnswerOf(TWO_MEMBERS)) as KindsAnswer;
    // member a holds 4 records and b 3, the counts below hold 3 and 4: 7 in all
    bad.memberKindRecords = [2, 1, 0, 0, 1, 0, 2, 1];
    expect(refusal(bad).field).toBe('memberKindRecords');
  });

  it('refuses counts that are not four per member', () => {
    const bad = copy(kindsAnswerOf(TWO_MEMBERS)) as KindsAnswer;
    bad.memberKindRecords = [2, 1, 1, 3];
    expect(refusal(bad).field).toBe('memberKindRecords');
  });

  it('refuses a link end that is not a record, and link labels that are not one per link, by name', () => {
    const outOfRange = copy(kindsAnswerOf(TWO_MEMBERS)) as KindsAnswer;
    (outOfRange.links as number[])[1] = outOfRange.ids.length;
    expect(refusal(outOfRange).field).toBe('links');
    const short = copy(kindsAnswerOf(TWO_MEMBERS)) as KindsAnswer;
    (short.linkLabel as number[]).pop();
    expect(refusal(short).field).toBe('linkLabel');
  });

  it('parses a kinds answer of 100k records and its links within the parse budget, every record with its kind', () => {
    const answer = syntheticAnswer100k({ kinds: true });
    const { result: cloud, ms: took } = leastGithubMs(() => parseGraphCloud(answer), 1);
    const counts = [0, 0, 0, 0];
    for (const k of cloud.kind) counts[k]++;
    expect(counts, 'the kinds the answer\'s counts name').toEqual(answer.memberKindRecords);
    expect(cloud.edgeKind.reduce((n, k) => n + k, 0), 'every link is a line').toBe((answer.links ?? []).length / 2);
    expect(took).toBeLessThanOrEqual(PARSE_BUDGET_MS);
  });
});

describe('parseGraphCloud at 100k records', () => {
  it(`parses a synthetic cloud of ${SYNTH_RECORDS} records within ${PARSE_BUDGET_MS} ms`, () => {
    const answer = synthetic(SYNTH_RECORDS);
    // In GitHub's milliseconds of the thread's CPU time: the wall clock counts a wait for a CPU on a fully booked host as parse time.
    // One pass, as a page parses its cloud once. It is not the file's first parse: a table built once for all parses is in no limit here.
    const { result: cloud, ms: took } = leastGithubMs(() => parseGraphCloud(answer), 1);
    expect(cloud.ids.length).toBe(SYNTH_RECORDS);
    expect(cloud.src.length + cloud.selfLoops).toBe(answer.edgeLabel.length);
    expect(took).toBeLessThanOrEqual(PARSE_BUDGET_MS);
  });
});
