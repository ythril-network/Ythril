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
import yflows from './yflows-cloud.fixture.json';
import { threadCpuMs } from '../../testing/thread-cpu-time';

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

describe('parseGraphCloud at 100k records', () => {
  it(`parses a synthetic cloud of ${SYNTH_RECORDS} records within ${PARSE_BUDGET_MS} ms`, () => {
    const answer = synthetic(SYNTH_RECORDS);
    // The thread's own CPU time: the wall clock counts a wait for a CPU on a fully booked host as parse time.
    const started = threadCpuMs();
    const cloud = parseGraphCloud(answer);
    const took = threadCpuMs() - started;
    expect(cloud.ids.length).toBe(SYNTH_RECORDS);
    expect(cloud.src.length + cloud.selfLoops).toBe(answer.edgeLabel.length);
    expect(took).toBeLessThanOrEqual(PARSE_BUDGET_MS);
  });
});
