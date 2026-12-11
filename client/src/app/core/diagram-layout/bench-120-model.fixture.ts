/**
 * The type model of the data-model bench's 120-type space (`testing/data-model-3d-bench.mjs` seeding through
 * `testing/_shared/synthetic-graph-seed.mjs`: 120 types, 2400 records, 1.6 edges per record, two bulk calls in flight, seed 20261204), rebuilt
 * here without a server: the type names, the unordered pairs of different types its edges join, and card heights of one to nine property rows.
 *
 * Its focus planes are the slow ones that bought Q-1113 (a pick routed its lines in 3 to 29 s): the router's stepping and its exact speed-ups
 * are held to today's routes on them. The draws repeat the seeder's own linear congruential generator, so the model is the same on every run.
 */
import type { DiagramModelFixture } from './yflows-model.fixture';

/** The seeder's type bases, each repeated with a number suffix until there are enough names. */
const BASES = ['Phase', 'Gate', 'Work-Item', 'Check-Item', 'Jev-Decision', 'Question', 'Convention', 'Assignment', 'Flow', 'Pitfall'];
/** The bench's space: its types, its records, edges per record, records per bulk call, bulk calls in flight, and the seeder's seed. */
const TYPES = 120, RECORDS = 2400, EDGES_PER_RECORD = 1.6, BATCH = 500, IN_FLIGHT = 2, SEED = 20261204;
/** The seeder's generator: glibc's multiplier and increment over 32 bits. */
const LCG_MUL = 1103515245, LCG_INC = 12345, TWO_32 = 4294967296;
/** A card: 26 px of head, 8 px of padding, one 15 px row per property (one to nine), 4 px below. */
const CARD_HEAD = 26, CARD_PAD = 8, CARD_ROW = 15, CARD_FOOT = 4, ROW_KINDS = 9, ROW_STRIDE = 7;

const typeNames = (n: number): string[] =>
  Array.from({ length: n }, (_, i) => { const b = BASES[i % BASES.length], r = Math.floor(i / BASES.length); return r === 0 ? b : `${b}-${r + 1}`; });

export function bench120Model(): DiagramModelFixture {
  const types = typeNames(TYPES);
  let state = SEED;
  const next = (n: number) => { state = (Math.imul(state, LCG_MUL) + LCG_INC) >>> 0; return Math.floor((state / TWO_32) * n); };
  const edgeCount = Math.round(RECORDS * EDGES_PER_RECORD), calls = Math.ceil(RECORDS / BATCH), first = Math.min(IN_FLIGHT, calls) * BATCH, carriers = RECORDS - first;
  const seen = new Set<string>(), pairs: (readonly [string, string])[] = [];
  for (let g = 0; g * IN_FLIGHT < calls; g++) {
    const group = Array.from({ length: Math.min(IN_FLIGHT, calls - g * IN_FLIGHT) }, (_, k) => g * IN_FLIGHT + k);
    for (const c of group) for (let k = 0; k < Math.min(BATCH, RECORDS - c * BATCH); k++) {
      const i = c * BATCH + k;
      if (i < first) continue; // the first calls' records have no earlier record to point at
      const j = i - first, owed = Math.round(((j + 1) * edgeCount) / carriers) - Math.round((j * edgeCount) / carriers);
      for (let e = 0; e < owed; e++) {
        const t = next(g * IN_FLIGHT * BATCH), a = types[i % TYPES], b = types[t % TYPES];
        if (a === b) continue;
        const key = a < b ? `${a}|${b}` : `${b}|${a}`;
        if (!seen.has(key)) { seen.add(key); pairs.push([a, b]); }
      }
    }
  }
  const heights = types.map((_, i) => CARD_HEAD + CARD_PAD + (1 + ((i * ROW_STRIDE) % ROW_KINDS)) * CARD_ROW + CARD_FOOT);
  return { names: types, pairs, heights };
}
