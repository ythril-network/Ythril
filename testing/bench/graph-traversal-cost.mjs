/**
 * What a graph walk costs with and without label declarations — the measurement `Q-768` (D-75 row A4) is priced on.
 *
 * ## Why this exists
 *
 * D-75 lets an edge label declare an inverse name, symmetric or transitive (Q-765), and makes traversal and recall read such a label from
 * both ends of the one stored edge (Q-766). The owner's cost rule: computing must be clever, because traversal is already a heavy load, so
 * the declarations may add NO database round trip per hop and NO document read for any flag. Q-766's database test asserts the command
 * count on a tiny graph. This measures the time and the commands on a graph of a realistic size, against today's traversal, and names a
 * regression above 10 % of the median.
 *
 * ## What it seeds and what it times
 *
 * One space of 10 000 entities and 50 000 edges, the same documents on every run (a fixed generator): `owns` (declared `inverseOf: ownedBy`
 * on the build that knows the key) with a hub holding 400 of them, legacy rows stored under `ownedBy`, `knows` (declared symmetric), `partOf`
 * as a 3-level hierarchy (10 roots, 100 middles, 4 000 leaves; declared transitive), and `likes` and `uses` as plain filler. The 3-level
 * hierarchy is a `partOf` chain and NOT a type hierarchy: subTypeOf is D-75 bundle B and is not built, so that arm is added when it is.
 *
 *  - `graph_traverse`: the tool's handler (the MCP door; REST is the same function) over `ownedBy`, `owns`, `knows`, `partOf` and every
 *    label, outbound, inbound and both, at depth 1, 2 and 3, from a fixed set of starting entities per label, `--runs` timed walks each
 *    after a warm-up pass;
 *  - recall's walk with fixed seeds: `traverseFromSeeds` over five seeds, and `rowGraphWalker` over one 16-row window (what a recall
 *    with `traverse` does after ranking; ranking needs a model and a vector index and would drown the signal), depth 1 to 3; the same
 *    16 rows walked one by one (`per seed`) are the window's own baseline, and a row's nodes are counted at every depth of its graph;
 *  - the Mongo commands each walk sends, counted by driver command monitoring (a counted pass of its own, never inside a timed run), and
 *    reported per hop: commands divided by the edge reads, one per hop the walk took.
 *
 * ## How to run it, on both builds
 *
 * It needs a Mongo and a built server (`npm --prefix schema run build && npm --prefix server run build`). The build before is a checkout of
 * the merge base, built the same way; a space on it asks for a declared label and answers it as stored (the key is dropped there, so the
 * script writes the declarations only on a build that has `server/dist/spaces/schema-closure-memo.js`).
 *
 *   node testing/bench/graph-traversal-cost.mjs <before|after>            one arm: prints each case's own median and one BENCH-JSON line
 *   node testing/bench/graph-traversal-cost.mjs --compare --before <log>... --after <log>...
 *                                                                          the comparison table from the logs of those runs, samples pooled
 *
 * Run each arm more than once, alternating (before, after, after, before): one timing of each disagrees by the machine's noise, and the
 * comparison prints that noise (the two halves of each arm's own samples) beside the ratio. Nobody else's heavy run should be on the
 * machine (`docker-booking.js status`).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Marker of the line an arm prints for `--compare` to read. */
const JSON_MARKER = 'BENCH-JSON ';
/** The time the container log writes at a split of a long line: `2026-12-03T10:56:55.182285343Z `. */
const LOG_STAMP = /\d{4}-\d{2}-\d{2}T[\d:.]+Z /g;
/** The median ratio past which a walk is named a regression (D-75's cost rule, owner). */
const REGRESSION_RATIO = 1.10;
/** Timed walks per case unless `--runs` says otherwise: the doneWhen asks for at least thirty. */
const DEFAULT_RUNS = 50;
const MIN_RUNS = 30;
const SPACE = 'gbench';
const BENCH_DB = 'ythril_harness_graphbench';
const ENTITIES = 10_000;
const EDGES = 50_000;
const ROOTS = 10;
const MIDDLES = 100;
const LEAVES = 4_000;
const HUB = `e${ENTITIES - 1}`;
const HUB_OWNS = 400;
const HUB_KNOWS = 200;
const LEGACY_OWNED_BY = 3_000;
const OWNS = 11_000;
const KNOWS = 9_000;
const LIKES = 11_000;
const GENERATOR_SEED = 274;
const INSERT_BATCH = 5_000;
/** Starting entities per label family, and walks a case takes the starts from in turn. */
const STARTS = 10;
/** The limit a `graph_traverse` walk is given: the tool's maximum, so a walk is bounded by the graph and not by the default of 100. */
const WALK_LIMIT = 1000;
/** Seeds in one recall walk, and the rows of one `rowGraphWalker` window. */
const RECALL_SEEDS = 5;
const RECALL_LIMIT = 200;
const ROW_WINDOW_ROWS = 16;
const DEADLINE_MS = 600_000;
const DEPTHS = [1, 2, 3];
const DIRECTIONS = ['outbound', 'inbound', 'both'];
/** The asked labels of a case; `family` names which stored labels its starts are drawn from. */
const LABEL_SETS = [
  { name: 'ownedBy', labels: ['ownedBy'], family: 'owns' },
  { name: 'owns', labels: ['owns'], family: 'owns' },
  { name: 'knows', labels: ['knows'], family: 'knows' },
  { name: 'partOf', labels: ['partOf'], family: 'partOf' },
  { name: 'every label', labels: undefined, family: 'owns' },
];
const RECALL_SET_NAMES = ['ownedBy', 'knows', 'every label'];
const FAMILY_LABELS = { owns: ['owns', 'ownedBy'], knows: ['knows'], partOf: ['partOf'] };
const MS_DIGITS = 2;
const RATIO_DIGITS = 2;
const PERCENT = 100;
const HALF = 0.5;
const P95_FRACTION = 0.95;

const argValues = (flag) => {
  const at = process.argv.indexOf(flag);
  if (at < 0) return [];
  const out = [];
  for (let i = at + 1; i < process.argv.length && !process.argv[i].startsWith('--'); i++) out.push(process.argv[i]);
  return out;
};

const quantile = (xs, fraction) => {
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))];
};
const medianOf = (xs) => quantile(xs, HALF);
const p95Of = (xs) => quantile(xs, P95_FRACTION);
const ms = (x) => x.toFixed(MS_DIGITS);

/** The comparison of the logs of several runs of each arm. */
function compare() {
  const read = (files) => files.map((f) => {
    const line = fs.readFileSync(f, 'utf8').split(/\r?\n/).find((l) => l.startsWith(JSON_MARKER));
    if (!line) throw new Error(`${f} holds no ${JSON_MARKER.trim()} line: the run did not finish`);
    // The runner's container log stamps a line it had to split (past 16 KB, as this one is) with a time at the split: taken out again.
    return JSON.parse(line.slice(JSON_MARKER.length).replace(LOG_STAMP, ''));
  });
  const before = read(argValues('--before'));
  const after = read(argValues('--after'));
  if (before.length === 0 || after.length === 0) throw new Error('usage: --compare --before <log>... --after <log>...');
  const pool = (runs, key) => runs.flatMap((r) => r.cases[key].samples);
  /** One half of every run's samples of a case: the machine's own drift inside one arm. */
  const half = (runs, key, i) => runs.flatMap((r) => {
    const s = r.cases[key].samples;
    const mid = s.length >> 1;
    return i === 0 ? s.slice(0, mid) : s.slice(mid);
  });
  const nodesOf = (c) => `${c.nodes}${c.incompleteRows ? ` (+${c.incompleteRows} incomplete rows)` : ''}`;
  const keys = Object.keys(before[0].cases);
  const rows = keys.map((key) => {
    const b = before[0].cases[key];
    const a = after[0].cases[key];
    const pooledBefore = pool(before, key);
    const pooledAfter = pool(after, key);
    return {
      key, group: b.group, nodesBefore: nodesOf(b), nodesAfter: nodesOf(a), kindsBefore: b.kinds, kindsAfter: a.kinds,
      mb: medianOf(pooledBefore), ma: medianOf(pooledAfter), pb: p95Of(pooledBefore), pa: p95Of(pooledAfter),
      cb: b.commandsPerHop, ca: a.commandsPerHop, readsBefore: b.edgeReads, readsAfter: a.edgeReads,
      noise: Math.abs(medianOf(half(after, key, 1)) / medianOf(half(after, key, 0)) - 1),
    };
  });
  console.log(`before: ${before.length} run(s), after: ${after.length} run(s); declarations written on the before arm: ${before[0].declared}, on the after arm: ${after[0].declared}`);
  const total = (runs) => runs.map((r) => ms(Object.values(r.cases).reduce((s, c) => s + medianOf(c.samples), 0))).join(', ');
  console.log(`sum of the case medians per run (ms): before ${total(before)}; after ${total(after)}`);
  console.log(`noise of the machine: the median over cases of |median of the second half of the after samples / the first - 1| = ${(medianOf(rows.map((r) => r.noise)) * PERCENT).toFixed(1)} %`);
  for (const group of [...new Set(rows.map((r) => r.group))]) {
    console.log(`\n### ${group}\n`);
    console.log('| walk | nodes before / after | median ms before | median ms after | ratio | p95 ms before | p95 ms after | commands per hop before / after |');
    console.log('|---|---|---|---|---|---|---|---|');
    for (const r of rows.filter((x) => x.group === group)) {
      const ratio = r.ma / r.mb;
      console.log(`| ${r.key} | ${r.nodesBefore} / ${r.nodesAfter} | ${ms(r.mb)} | ${ms(r.ma)} | ${ratio.toFixed(RATIO_DIGITS)}${ratio > REGRESSION_RATIO ? ' **>10 %**' : ''} | ${ms(r.pb)} | ${ms(r.pa)} | ${r.cb.toFixed(RATIO_DIGITS)} / ${r.ca.toFixed(RATIO_DIGITS)} |`);
    }
  }
  const over = rows.filter((r) => r.ma / r.mb > REGRESSION_RATIO);
  const differ = rows.filter((r) => r.cb !== r.ca || r.readsBefore !== r.readsAfter || JSON.stringify(r.kindsBefore) !== JSON.stringify(r.kindsAfter));
  console.log(`\nwalks above ${Math.round((REGRESSION_RATIO - 1) * PERCENT)} % median: ${over.length} of ${rows.length}${over.length ? ` (${over.map((r) => r.key).join('; ')})` : ''}`);
  console.log(`walks whose commands per hop or edge reads differ: ${differ.length} of ${rows.length}${differ.length ? ` (${differ.map((r) => `${r.key}: ${r.readsBefore} -> ${r.readsAfter} edge reads`).join('; ')})` : ''}`);
}

if (process.argv.includes('--compare')) {
  compare();
  process.exit(0);
}

const armLabel = process.argv[2];
if (armLabel !== 'before' && armLabel !== 'after') {
  console.error('usage: node testing/bench/graph-traversal-cost.mjs <before|after> [--runs N]   |   --compare --before <log>... --after <log>...');
  process.exit(2);
}
const runsArg = Number(argValues('--runs')[0] ?? DEFAULT_RUNS);
if (!Number.isInteger(runsArg) || runsArg < MIN_RUNS) {
  console.error(`--runs must be an integer of at least ${MIN_RUNS}`);
  process.exit(2);
}

/** A seeded generator, so both builds are seeded with the same documents. */
function generator(seed) {
  let x = seed >>> 0;
  return () => {
    x = (x + 0x6d2b79f5) >>> 0;
    let t = x;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The seeded edge rows, deterministic. */
function seedEdges() {
  const rnd = generator(GENERATOR_SEED);
  const pick = () => Math.floor(rnd() * ENTITIES);
  const edges = [];
  const seen = new Set();
  const add = (from, label, to) => {
    const key = `${from}\u0000${to}\u0000${label}`;
    if (from === to || seen.has(key)) return false;
    seen.add(key);
    edges.push({ _id: `g${edges.length}`, spaceId: SPACE, from, to, label, fromKind: 'entity', toKind: 'entity', tags: [], description: `${from} ${label} ${to}` });
    return true;
  };
  const fill = (label, count) => {
    let made = 0;
    while (made < count) if (add(`e${pick()}`, label, `e${pick()}`)) made++;
  };
  // The hierarchy: a leaf is part of a middle, a middle part of a root.
  for (let m = 0; m < MIDDLES; m++) add(`e${ROOTS + m}`, 'partOf', `e${m % ROOTS}`);
  for (let l = 0; l < LEAVES; l++) add(`e${ROOTS + MIDDLES + l}`, 'partOf', `e${ROOTS + (l % MIDDLES)}`);
  for (let made = 0; made < HUB_OWNS;) if (add(HUB, 'owns', `e${pick()}`)) made++;
  for (let made = 0; made < HUB_KNOWS;) if (add(HUB, 'knows', `e${pick()}`)) made++;
  fill('ownedBy', LEGACY_OWNED_BY);
  fill('owns', OWNS - HUB_OWNS);
  fill('knows', KNOWS - HUB_KNOWS);
  fill('likes', LIKES);
  fill('uses', EDGES - edges.length);
  return edges;
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-graph-bench-'));
process.env['CONFIG_PATH'] = path.join(tmpDir, 'config.json');
const declared = fs.existsSync(new URL('../../server/dist/spaces/schema-closure-memo.js', import.meta.url));
fs.writeFileSync(process.env['CONFIG_PATH'], JSON.stringify({
  instanceId: 'graph-bench', instanceLabel: 'bench', tokens: [], networks: [],
  spaces: [{
    id: SPACE, label: 'Graph bench', folders: [], completeLinkage: true,
    ...(declared ? { meta: { typeSchemas: { edge: { owns: { inverseOf: 'ownedBy' }, knows: { symmetric: true }, partOf: { transitive: true } } } } } : {}),
  }],
}, null, 2), { mode: 0o600 });

const { openTestMongo, closeTestMongo } = await import('../standalone/_mongo-harness.mjs');
const mongo = await openTestMongo('graphbench', { query: '&monitorCommands=true' });
(await import('../../server/dist/config/loader.js')).loadConfig();
const { graph_traverseTool } = await import('../../server/dist/mcp/tools/edge.js');
const { traverseFromSeeds } = await import('../../server/dist/brain/recall-seed-traversal.js');
const { rowGraphWalker } = await import('../../server/dist/brain/row-graphs.js');
const indexes = await import('../../server/dist/spaces/space-indexes.js');

const edges = seedEdges();
const t0 = Date.now();
const insertAll = async (coll, docs) => {
  for (let i = 0; i < docs.length; i += INSERT_BATCH) await coll.insertMany(docs.slice(i, i + INSERT_BATCH), { ordered: false });
};
const entityType = (i) => (i < ROOTS ? 'root' : i < ROOTS + MIDDLES ? 'middle' : 'thing');
await insertAll(mongo.col(`${SPACE}_entities`), Array.from({ length: ENTITIES }, (_, i) => ({ _id: `e${i}`, spaceId: SPACE, name: `entity ${i}`, type: entityType(i), tags: [] })));
await insertAll(mongo.col(`${SPACE}_edges`), edges);
// The indexes a space is built with: the plan a frontier read gets is theirs.
for (const ix of indexes.SPACE_INDEXES.filter((i) => i.part === 'edges')) await indexes.buildSpaceIndex(SPACE, ix);
console.log(`${armLabel}: seeded ${ENTITIES} entities and ${edges.length} edges in ${Date.now() - t0} ms; declarations written: ${declared}`);

/** The entities the stored labels touch, ascending, so a start is picked the same way on every run. */
const touched = (labels) => {
  const ids = new Set();
  for (const e of edges) if (labels.includes(e.label)) { ids.add(e.from); ids.add(e.to); }
  return [...ids].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
};
const spread = (ids, n) => Array.from({ length: n }, (_, i) => ids[Math.floor((i + HALF) * ids.length / n)]);
/** `n` starts from a label family; the owns family opens with the hub, the walk that reads the most. */
const startsOf = (family, n) => (family === 'owns' ? [HUB, ...spread(touched(FAMILY_LABELS[family]), n - 1)] : spread(touched(FAMILY_LABELS[family]), n));

let counting = false;
let sent = [];
mongo.getMongo().on('commandStarted', (ev) => {
  if (!counting || ev.databaseName !== BENCH_DB) return;
  const target = ev.command?.[ev.commandName];
  sent.push(`${ev.commandName}:${typeof target === 'string' ? target.replace(/^[^_]+_/, '') : ''}`);
});
/** The commands sent while `fn` ran. */
const commandsDuring = async (fn) => {
  sent = [];
  counting = true;
  try { await fn(); } finally { counting = false; }
  return sent;
};

const ctxOf = (args) => ({ callSpace: SPACE, callSpaces: [SPACE], accessibleSpaceIds: [SPACE], viewReads: new Map(), transport: 'mcp', args: { space: SPACE, ...args } });

/**
 * One case: `walkOf(i)` runs the i-th walk of the case and returns how many nodes it found. A warm-up pass over every start, a counted
 * pass, then `runs` timed walks taking the starts in turn.
 */
async function measure(group, key, starts, walkOf, runs) {
  for (let i = 0; i < starts; i++) await walkOf(i);
  let nodes = 0;
  const commands = await commandsDuring(async () => { for (let i = 0; i < starts; i++) nodes += await walkOf(i); });
  const edgeReads = commands.filter((c) => c === 'find:edges').length;
  const kinds = {};
  for (const c of commands) kinds[c] = (kinds[c] ?? 0) + 1;
  const samples = [];
  for (let i = 0; i < runs; i++) {
    const s = performance.now();
    await walkOf(i % starts);
    samples.push(performance.now() - s);
  }
  return [key, { group, nodes, edgeReads, kinds, commands: commands.length, commandsPerHop: edgeReads ? commands.length / edgeReads : 0, samples }];
}

/**
 * Every node of a row's graph, at every depth. A row's `nodes` holds only its first hop; the deeper hops hang under
 * `_graph`. Counting the first hop alone read a walk that found more at each depth as one that found nothing new
 * (bundle-274 clean bench, 2026-12-03).
 */
const nodesIn = (nodes) => nodes.reduce((n, node) => n + 1 + (node._graph ? nodesIn(node._graph) : 0), 0);

const cases = {};
/** Rows a `rowGraphWalker` window answered `incomplete`, summed over a case's walks; reset before each of those cases. */
let incompleteRows = 0;
const record = ([key, c]) => {
  cases[key] = c;
  console.log(`  ${key}: median ${ms(medianOf(c.samples))} ms, p95 ${ms(p95Of(c.samples))} ms, ${c.nodes} nodes, ${c.commandsPerHop.toFixed(RATIO_DIGITS)} commands per hop (${Object.entries(c.kinds).map(([k, n]) => `${k} ${n}`).join(', ')})`);
};

for (const set of LABEL_SETS) {
  const starts = startsOf(set.family, STARTS);
  for (const direction of DIRECTIONS) {
    for (const depth of DEPTHS) {
      record(await measure('graph_traverse', `graph_traverse ${set.name} ${direction} depth ${depth}`, starts.length, async (i) => {
        const r = await graph_traverseTool.handle(ctxOf({ startId: starts[i], direction, maxDepth: depth, limit: WALK_LIMIT, ...(set.labels ? { edgeLabels: set.labels } : {}) }));
        return r.structuredContent?.count ?? 0;
      }, runsArg));
    }
  }
}

for (const set of LABEL_SETS.filter((s) => RECALL_SET_NAMES.includes(s.name))) {
  const seeds = startsOf(set.family, RECALL_SEEDS * STARTS);
  const rows = startsOf(set.family, ROW_WINDOW_ROWS).map((id) => ({ _id: id, spaceId: SPACE }));
  const narrowing = set.labels ? { edgeLabels: set.labels, direction: 'both' } : undefined;
  for (const depth of DEPTHS) {
    // Ten seed sets of five, taken in turn.
    record(await measure('recall walk', `traverseFromSeeds ${set.name} depth ${depth}`, STARTS, async (i) => {
      const walked = await traverseFromSeeds(SPACE, seeds.slice(i * RECALL_SEEDS, (i + 1) * RECALL_SEEDS), depth, RECALL_LIMIT, narrowing);
      return walked.neighbours.length;
    }, runsArg));
    // The window, and the same rows each walked alone: the per-seed walk is the window's own baseline, on the same answer.
    for (const [mode, windowed] of [['window', true], ['per seed', false]]) {
      incompleteRows = 0;
      const walked = await measure('recall walk', `rowGraphWalker ${mode} ${set.name} depth ${depth}`, 1, async () => {
        const walk = rowGraphWalker({ memberIds: [SPACE], maxDepth: depth, narrowing, deadline: () => DEADLINE_MS, ...(windowed ? { seeds: rows } : {}) });
        let found = 0;
        for (let r = 0; r < rows.length; r++) {
          const g = await walk(rows[r], r === 0);
          // A row past the walk's ceiling comes back `incomplete` with no nodes: counted apart, so a ceiling hit reads as one.
          if (g.nodes) found += nodesIn(g.nodes);
          else incompleteRows++;
        }
        return found;
      }, MIN_RUNS);
      // The warm-up pass, the counted pass and the timed walks each walked the window once.
      walked[1].incompleteRows = incompleteRows / (MIN_RUNS + 2);
      record(walked);
    }
  }
}

console.log(`\n${armLabel}: ${Object.keys(cases).length} cases, ${runsArg} timed walks each (${MIN_RUNS} per row window)`);
console.log(`${JSON_MARKER}${JSON.stringify({ arm: armLabel, declared, runs: runsArg, cases })}`);
await closeTestMongo();
try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best effort */ }
