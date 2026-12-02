/**
 * What a plain recall costs on a large space — the measurement `Q-105` is priced on.
 *
 * ## Why this exists
 *
 * Recall's lexical channel sends the query to MongoDB's `$text`, and the store fetches every document a query token matches before it
 * ranks and limits (`TEXT_OR` examines all matches; bundle-29's probe: "NMK-1234 widget" 13 ms at 4k, 1 499 ms at 40k). Nothing measured
 * a recall past a few hundred records, so the growth went unseen until operators felt it.
 *
 * This seeds one space with N entities whose `matchedText` shares common words ("record", "catalogue", "part", "widget", the part prefix
 * "NMK") and carries one rare identifier each, with random 768-d vectors behind a real vector index that serves all N, and times:
 *
 *  - `recallMedianMs`: `recall()` topK 10 over entities (vector + text + fusion), the median over the queries of each query's median of 3;
 *  - `textMedianMs`: `lexicalSearch` alone with recall's limit, the same way — the text phase apart from the rest;
 *  - per query its top lexical hit, so a bound that changes the answer shows.
 *
 * Pass (Q-105): `recallMedianMs` at 40 000 is at most twice the one at 4 000. Run on the unchanged code and on the change, each size in its
 * own process, with nobody else's heavy run on the machine (`docker-booking.js status`). It needs a Mongo with a search process (the test
 * stack's image) and a built server:
 *
 *   npm run build:server
 *   YTHRIL_TEST_MONGO_PORT=<port> node testing/bench/recall-cost.mjs 4000 <scratch dir>
 */
import fs from 'node:fs';
import path from 'node:path';
import { openTestMongo, closeTestMongo } from '../standalone/_mongo-harness.mjs';
import { startStubEmbedder, createSpaceCollections, waitUntilServing } from '../standalone/_vector-harness.mjs';

const N = Number(process.argv[2] ?? 4000);
const scratch = process.argv[3];
if (!Number.isInteger(N) || N < 2000 || !scratch) {
  console.error('usage: node testing/bench/recall-cost.mjs <N records, >= 2000> <scratch dir outside the checkout>');
  process.exit(2);
}
const DIMS = 768;
const SPACE = 'rbench';
const WORDS = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta', 'iota', 'kappa', 'lambda', 'mu'];
/** Identifiers, common words only, and both mixed; every identifier names a seeded record at both sizes. */
const QUERIES = ['NMK-1234 widget', 'NMK-1234', 'NMK-77', 'catalogue widget part', 'record part', 'alpha record 77',
  'beta catalogue 1500', 'gamma NMK-999 part', 'widget', 'theta 42 lambda'];

const root = path.resolve(scratch, `recall-${N}`);
fs.mkdirSync(root, { recursive: true });
process.env['CONFIG_PATH'] = path.join(root, 'config.json');
process.env['DATA_ROOT'] = path.join(root, 'data');
process.env['EMBEDDING_DIMENSIONS'] = String(DIMS);
fs.mkdirSync(process.env['DATA_ROOT'], { recursive: true });
fs.writeFileSync(process.env['CONFIG_PATH'], JSON.stringify({
  instanceId: 'recall-bench', instanceLabel: 'bench', tokens: [], networks: [],
  spaces: [{ id: SPACE, label: SPACE, folders: [], completeLinkage: true }],
}, null, 2), { mode: 0o600 });

/** A seeded pseudo-random unit vector, so both runs of the bench seed the same corpus. */
function vectorOf(seed) {
  let x = (seed * 2654435761) >>> 0;
  const v = new Array(DIMS);
  let norm = 0;
  for (let j = 0; j < DIMS; j++) { x = (x * 1664525 + 1013904223) >>> 0; v[j] = x / 4294967296 - 0.5; norm += v[j] * v[j]; }
  norm = Math.sqrt(norm);
  for (let j = 0; j < DIMS; j++) v[j] /= norm;
  return v;
}

const stub = await startStubEmbedder(text => vectorOf(text.length * 7919 + text.charCodeAt(0)));
const mongo = await openTestMongo('recallbench');
(await import('../../server/dist/config/loader.js')).loadConfig();
const { SPACE_INDEXES, buildDeclaredIndexOn } = await import('../../server/dist/spaces/space-indexes.js');
const vectorIndex = await import('../../server/dist/spaces/vector-index.js');
const { recall } = await import('../../server/dist/brain/recall.js');
const { lexicalSearch } = await import('../../server/dist/brain/lexical-search.js');

const t0 = Date.now();
await createSpaceCollections(mongo, SPACE);
// Old enough that recall's fresh-write scan finds none of them: the vector index answers for every record, as on a settled space.
const written = new Date(Date.now() - 86_400_000).toISOString();
for (let i = 0; i < N; i += 2_000) {
  await mongo.col(`${SPACE}_entities`).insertMany(Array.from({ length: Math.min(2_000, N - i) }, (_, j) => {
    const n = i + j;
    return {
      _id: `e${String(n).padStart(7, '0')}`, spaceId: SPACE, name: `record ${n}`, type: 'part', tags: [], properties: {},
      matchedText: `record ${n} ${WORDS[n % WORDS.length]} catalogue part NMK-${n} widget`,
      embedding: vectorOf(n), embeddingModel: 'stub', seq: n + 1, pos: n + 1, createdAt: written, updatedAt: written,
    };
  }), { ordered: false });
}
for (const ix of SPACE_INDEXES) {
  try { await buildDeclaredIndexOn(SPACE, ix); } catch { /* an index of another part's shape: not this bench's subject */ }
}
await mongo.checkVectorSearchAvailability();
await vectorIndex.ensureVectorSearchIndex(SPACE, 'entities', DIMS, 'cosine', 'embedding', 'embedding', true,
  vectorIndex.vectorFilterFieldsFor(SPACE, 'entities'));
await waitUntilServing(mongo, `${SPACE}_entities`, `${SPACE}_entities_embedding`, { dims: DIMS, n: N, timeoutMs: 900_000 });
const seedMs = Date.now() - t0;

const median = xs => [...xs].sort((a, b) => a - b)[xs.length >> 1];
async function timed(fn) { const s = performance.now(); const v = await fn(); return { ms: performance.now() - s, v }; }

/** Recall's own phase timings of one call (`http/phase-timer.ts`), so the text phase and the vector search are reported apart. */
const phaseTimer = await import('../../server/dist/http/phase-timer.js');
const phaseSums = new Map();
const perQuery = [];
for (const q of QUERIES) {
  await recall(SPACE, q, 10, undefined, ['entity']); // warm: the query vector and the plan cache
  const rs = []; const ts = [];
  let top = null; let topLexical = null; let count = 0;
  for (let i = 0; i < 3; i++) {
    const timer = new phaseTimer.PhaseTimer();
    const r = await timed(() => phaseTimer.runWithPhaseTimer(timer, () => recall(SPACE, q, 10, undefined, ['entity'])));
    for (const [phase, f] of timer.snapshot()) if (!['total', 'door'].includes(phase)) phaseSums.set(phase, (phaseSums.get(phase) ?? 0) + f.dur);
    rs.push(r.ms); top = r.v[0]?._id ?? null; count = r.v.length;
    const t = await timed(() => lexicalSearch(SPACE, 'entity', q, 20));
    ts.push(t.ms); topLexical = t.v[0]?._id ?? null;
  }
  perQuery.push({ q, recallMs: Math.round(median(rs)), textMs: Math.round(median(ts)), results: count, top, topLexical });
}

await closeTestMongo();
await stub.close();
console.log(JSON.stringify({
  bench: 'recall-cost', N, seedMs,
  recallMedianMs: median(perQuery.map(p => p.recallMs)), textMedianMs: median(perQuery.map(p => p.textMs)),
  phaseMeanMs: Object.fromEntries([...phaseSums].map(([p, ms]) => [p, Math.round(ms / (QUERIES.length * 3))])), perQuery,
}));
