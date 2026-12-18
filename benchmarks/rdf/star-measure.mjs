#!/usr/bin/env node
/**
 * The star engine measured in process on data and queries it was not built against (Q-961, LUBM arm): the 14 LUBM queries and a seeded
 * corpus of generated star queries (`star-queries.mjs`), each answered by the star evaluator over the space's snapshot and by the existing
 * path (Comunica over the same triple index, through the SPARQL door), compared row for row and timed.
 *
 * Runs inside the test runner, which gives it a built server and a harness Mongo of its own (cwd the checkout copy):
 *
 *   node benchmarks/rdf/star-measure.mjs --datasets lubm1=<nt>,lubm10=<nt>,bsbm1000=<nt> --lubm lubm1,lubm10 --queries <lubm query file>
 *     --corpus lubm1:300,bsbm1000:300 [--seed 961] [--runs 50] [--door-runs 10] [--corpus-runs 5] [--corpus-door-runs 3] --out <json>
 *
 * ## What it does, per dataset in the order given
 *
 * 1. Writes the N-Triples file straight into a space's triple index (dictionary, `rdf_quads`, state row `ready`), every statement in the
 *    knowledge layer, as the S4 measurements did; the SPARQL door then reads that index, and the star snapshot is loaded from it.
 * 2. The LUBM queries (`lubm.mjs` `lubmQueries`): the router's verdict (`star` or its refusal code); the reference answer, the engine's
 *    own Comunica (`runSparql`) over an in-memory store of the same statements; the door's answer (the existing path: Comunica over the
 *    index), judged against the reference, and its median time over `--door-runs`; for a star, the evaluator's answer judged against the
 *    reference and the evaluator's median and p95 over `--runs` warm runs.
 * 3. The corpus: `--corpus name:count` queries from `--seed` over the dataset's vocabulary, each compared and timed the same way, with
 *    fewer runs. An ordered query is compared tie-aware against the reference's whole answer without its slice.
 *
 * The reference is Comunica over a store and not the door because on an index written this way the door answered a join of two patterns
 * with no rows while each pattern alone answered its rows (probe of 2026-11-27, LUBM at 1 university): the door's answer is recorded and
 * judged, never trusted as the reference.
 *
 * ## What it prevents
 *
 * - **A difference counted as a time.** Every star answer is compared first; a difference is recorded with both sizes and the first differing
 *   row, and is reported as a defect, never folded into a median.
 * - **A truncated reference.** The door's limits are raised to their ceilings before any query, and a door answer that is not 200 is
 *   recorded as the door's error, never as an empty answer.
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { parseArgs } from './env.mjs';
import { lubmQueries } from './lubm.mjs';
import { starQueries, vocabularyOf } from './star-queries.mjs';

const cwd = process.cwd();
const requireServer = createRequire(`${cwd}/server/package.json`);
const { StreamParser, Store } = requireServer('n3');
const { Binary } = requireServer('mongodb');

const { flags } = parseArgs(process.argv.slice(2));
const datasets = Object.fromEntries(String(flags.datasets).split(',').map(x => x.split('=')));
const lubm = new Set(String(flags.lubm ?? '').split(',').filter(Boolean));
const corpus = Object.fromEntries(String(flags.corpus ?? '').split(',').filter(Boolean).map(x => { const [n, c] = x.split(':'); return [n, Number(c)]; }));
const SEED = Number(flags.seed ?? 961);
const RUNS = Number(flags.runs ?? 50);
const DOOR_RUNS = Number(flags['door-runs'] ?? 10);
const CORPUS_RUNS = Number(flags['corpus-runs'] ?? 5);
const CORPUS_DOOR_RUNS = Number(flags['corpus-door-runs'] ?? 3);

await import(`${cwd}/testing/standalone/_mongo-harness.mjs`);
const { openSparqlDoors, rdfMeta } = await import(`${cwd}/testing/standalone/_sparql-doors.mjs`);
const d = await openSparqlDoors({ suite: 'q961-lubm-bench', spaces: Object.keys(datasets).map(id => ({ id, meta: rdfMeta(id) })) });
const { termText } = await import(`${cwd}/testing/standalone/_star-evaluator.mjs`);
const { getConfig } = await import(`${cwd}/server/dist/config/loader.js`);
const { SPARQL_LIMIT_BOUNDS } = await import(`${cwd}/server/dist/config/sparql-limits.js`);
const { storedKeyOf } = await import(`${cwd}/server/dist/rdf/triple-index/terms.js`);
const { packStatement, formKeyOf } = await import(`${cwd}/server/dist/rdf/triple-index/store.js`);
const { getSpaceMeta } = await import(`${cwd}/server/dist/spaces/schema-validation.js`);
const { checkSparqlAlgebra, runSparql } = await import(`${cwd}/server/dist/rdf/sparql-engine.js`);
const { starPlanOf } = await import(`${cwd}/server/dist/rdf/star/plan.js`);
const { evaluateStar } = await import(`${cwd}/server/dist/rdf/star/evaluate.js`);
const { SnapshotCache } = await import(`${cwd}/server/dist/rdf/star/limits.js`);

// The door's limits at their ceilings: the reference answer is never cut by a bound.
getConfig().sparql = Object.fromEntries(['timeoutMs', 'maxRecordsRead', 'maxResults', 'maxResultBytes', 'maxIndexRowsRead'].map(k => [k, SPARQL_LIMIT_BOUNDS[k].max]));

const XSD_STRING = 'http://www.w3.org/2001/XMLSchema#string';
const LANG_STRING = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#langString';
const keyOf = (t) => {
  if (t.termType === 'NamedNode') return `I${t.value}`;
  if (t.termType === 'Literal') {
    const dt = t.datatype.value === XSD_STRING || t.datatype.value === LANG_STRING ? '' : t.datatype.value;
    return `L${JSON.stringify([t.value, dt, t.language ?? ''])}`;
  }
  return null;
};

/** The file written into `space`'s triple index (S4's loader); the statements themselves are kept when `keep` (the corpus reads them). */
async function loadIndex(space, file, keep) {
  const ids = new Map();
  let termRows = [];
  let quadRows = [];
  let skipped = 0;
  let quads = 0;
  const kept = [];
  const store = new Store();
  const terms = d.col(`${space}_rdf_terms`);
  const rdfQuads = d.col(`${space}_rdf_quads`);
  const flush = async (force) => {
    if (termRows.length >= 20_000 || (force && termRows.length > 0)) { await terms.insertMany(termRows, { ordered: false }); termRows = []; }
    if (quadRows.length >= 20_000 || (force && quadRows.length > 0)) {
      try { await rdfQuads.insertMany(quadRows, { ordered: false }); } catch (err) { if (!/E11000/.test(String(err))) throw err; }
      quadRows = [];
    }
  };
  const idOf = (t) => {
    const key = keyOf(t);
    if (key === null) return null;
    let id = ids.get(key);
    if (id === undefined) {
      id = ids.size;
      ids.set(key, id);
      const stored = storedKeyOf(key);
      termRows.push(stored === key ? { _id: id, k: key } : { _id: id, k: stored, v: key });
    }
    return id;
  };
  const t0 = Date.now();
  const parser = new StreamParser({ format: 'N-Triples' });
  fs.createReadStream(file).pipe(parser);
  for await (const q of parser) {
    const s = idOf(q.subject); const p = idOf(q.predicate); const o = idOf(q.object);
    if (s === null || p === null || o === null) { skipped++; continue; }
    if (keep) kept.push(q);
    store.addQuad(q);
    quadRows.push({ _id: new Binary(packStatement(s, p, o)), s, p, o, nK: 1, nF: 0 });
    quads++;
    if (quadRows.length >= 20_000) { parser.pause(); await flush(false); parser.resume(); }
  }
  await flush(true);
  await terms.insertOne({ _id: -1, top: ids.size - 1 });
  // The state a rebuild leaves: built (`buildId`), ready, and of the space's form now, so the SPARQL door reads this index (the S4
  // measurement read only the snapshot and left the form key empty, which the door reads as another form and answers from the records).
  await d.col(`${space}_rdf_state`).updateOne({ _id: 'state' },
    { $set: { status: 'ready', buildId: `q961-lubm-${space}`, appliedPos: 0, formKey: formKeyOf(getSpaceMeta(space)), seq: 1 } }, { upsert: true });
  return { load: { quads, terms: ids.size, skipped, writeMs: Date.now() - t0 }, statements: kept, store };
}

/** The projected variable names of a SELECT's algebra (the `project` node under slice and DISTINCT). */
function projectedOf(algebra) {
  for (let n = algebra; n !== null && typeof n === 'object'; n = n.input) if (n.type === 'project') return n.variables.map(v => v.value);
  return [];
}

/**
 * The reference answer: the engine's own Comunica (`runSparql`) over an in-memory store of the same statements, `{ ms, variables, rows }`
 * with each term as text, or `{ ms, error }`. It reads no index, so a fault of the index read path cannot reach it.
 */
async function reference(store, text) {
  const t = performance.now();
  try {
    const checked = await checkSparqlAlgebra(text, {});
    if (!('algebra' in checked)) return { ms: performance.now() - t, error: `parse ${checked.refusal.code}` };
    const result = await runSparql(checked.algebra, store, { deadline: Date.now() + 600_000 });
    const variables = projectedOf(checked.algebra);
    const rows = (await result.rows()).map(r => variables.map(v => termText(r[v])));
    return { ms: performance.now() - t, variables, rows };
  } catch (err) {
    return { ms: performance.now() - t, error: String(err?.message ?? err).slice(0, 200) };
  }
}

const pct = (xs, q) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)]; };
const unsliced = (text) => text.replace(/\bLIMIT\s+\d+/gi, '').replace(/\bOFFSET\s+\d+/gi, '');

/** The door's answer (Comunica over the index): `{ variables, rows }` with each term as text, or `{ error }`; and its time. */
async function door(key, space, text) {
  const t = performance.now();
  const r = await d.sparqlPost(key, space, text);
  const ms = performance.now() - t;
  if (r.status !== 200) return { ms, error: `${r.status} ${String(r.text).slice(0, 200)}` };
  const variables = r.body.head.vars;
  return { ms, variables, rows: r.body.results.bindings.map(b => variables.map(v => termText(b[v]))) };
}

/** The first row of one multiset the other lacks, as text, or null when the two are equal as bags. */
function bagDifference(a, b) {
  const count = new Map();
  for (const r of a) { const k = JSON.stringify(r); count.set(k, (count.get(k) ?? 0) + 1); }
  for (const r of b) { const k = JSON.stringify(r); count.set(k, (count.get(k) ?? 0) - 1); }
  for (const [k, n] of count) if (n !== 0) return `${n > 0 ? 'evaluator only' : 'Comunica only'}: ${k}`;
  return null;
}

/**
 * Whether the evaluator's answer is one Comunica could give (as `_star-evaluator.mjs` `sameAnswer` judges, without throwing): as bags, or
 * for an ordered query (`order`: key column, offset, limit) tie-aware against `whole`, Comunica's answer without the slice.
 */
function compare(ours, theirs, order, whole) {
  if (JSON.stringify(ours.variables) !== JSON.stringify(theirs.variables)) return `variables ${ours.variables} against ${theirs.variables}`;
  if (order === null) return bagDifference(ours.rows, theirs.rows);
  const want = whole.rows.slice(order.offset, order.offset + order.limit);
  if (ours.rows.length !== want.length) return `${ours.rows.length} rows against ${want.length}; ${bagDifference(ours.rows, want)}`;
  for (let i = 0; i < want.length; i++) {
    if (ours.rows[i][order.key] !== want[i][order.key]) return `position ${i}: key ${ours.rows[i][order.key]} against ${want[i][order.key]}`;
  }
  const pool = new Map();
  for (const r of whole.rows) { const k = JSON.stringify(r); pool.set(k, (pool.get(k) ?? 0) + 1); }
  for (const r of ours.rows) {
    const k = JSON.stringify(r);
    if (!pool.get(k)) return `evaluator only: ${k}`;
    pool.set(k, pool.get(k) - 1);
  }
  return null;
}

/** The router's verdict for `text`: `{ verdict: 'star', plan }` or `{ verdict: <refusal or parse refusal code> }`. */
async function verdictOf(text) {
  const checked = await checkSparqlAlgebra(text, {});
  if (!('algebra' in checked)) return { verdict: `parse:${checked.refusal.code}` };
  const decided = starPlanOf(checked.algebra, { members: 1, constructView: false });
  return 'plan' in decided ? { verdict: 'star', plan: decided.plan } : { verdict: decided.refused };
}

const out = { at: new Date().toISOString(), commit: process.env.RUNNER_HEAD ?? null, runs: RUNS, doorRuns: DOOR_RUNS, corpusRuns: CORPUS_RUNS,
  corpusDoorRuns: CORPUS_DOOR_RUNS, lubm: {}, corpus: {} };
const lubmTexts = lubm.size > 0 ? lubmQueries(fs.readFileSync(String(flags.queries), 'utf8')) : [];

for (const [space, file] of Object.entries(datasets)) {
  const { load, statements, store } = await loadIndex(space, file, space in corpus);
  console.log(space, 'loaded', JSON.stringify(load));
  const cache = new SnapshotCache(() => ({ spaceBytes: 8 * 1024 ** 3, totalBytes: 8 * 1024 ** 3 }));
  const snap = await cache.load(space);
  const key = (await d.mint(`q961-lubm-${space}`, { [space]: d.row({ knowledge: 'read' }) })).key;
  // The door must read this index, not the (empty) records: its count of statements is the index's, or nothing is measured.
  const stored = await d.col(`${space}_rdf_quads`).countDocuments();
  const counted = await door(key, space, 'SELECT (COUNT(*) AS ?n) WHERE { ?s ?p ?o }');
  const doorCount = counted.error ? counted.error : Number(counted.rows[0][0].replace(/^L:|\^\^.*$/g, ''));
  if (doorCount !== stored) throw new Error(`${space}: the SPARQL door counts ${doorCount} statements, the index holds ${stored}: the door does not read the index`);
  load.stored = stored;
  const evaluate = (plan) => evaluateStar(plan, snap, { files: false, cap: 50_000_000, deadline: Date.now() + 600_000 });
  const asText = (a) => ({ variables: a.variables, rows: a.rows.map(r => r.map(termText)) });
  const snapshot = { loadMs: snap.loadMs, bytes: snap.bytes, subjects: snap.subjectCount };

  /**
   * One query measured: the reference (Comunica over the store), the door (its answer judged against the reference, its median over
   * `doorRuns`), and for a star the evaluator (judged against the reference, its median and p95 over `runs`). `order` as `compare` takes it.
   */
  async function measure(text, order, doorRuns, runs) {
    const { verdict, plan } = await verdictOf(text);
    const ref = await reference(store, text);
    const res = { verdict, rows: ref.error ? null : ref.rows.length, referenceMs: ref.ms, referenceError: ref.error ?? null };
    const first = await door(key, space, text);
    if (first.error) Object.assign(res, { door: null, doorError: first.error });
    else {
      const doorTimes = [first.ms];
      for (let i = 1; i < doorRuns; i++) doorTimes.push((await door(key, space, text)).ms);
      const doorDiff = ref.error ? 'no reference' : bagDifference(first.rows, ref.rows);
      Object.assign(res, { door: pct(doorTimes, 0.5), doorRows: first.rows.length, doorAgrees: doorDiff === null, doorDiff });
    }
    if (verdict !== 'star' || ref.error) return res;
    const whole = order === null ? null : await reference(store, unsliced(text));
    const ours = asText(await evaluate(plan));
    const diff = whole?.error ? `no unsliced reference: ${whole.error}` : compare(ours, ref, order, whole);
    Object.assign(res, { equal: diff === null, ours: ours.rows.length, theirs: ref.rows.length, firstDiff: diff });
    const times = [];
    for (let i = 0; i < runs; i++) { const t = performance.now(); await evaluate(plan); times.push(performance.now() - t); }
    return Object.assign(res, { median: pct(times, 0.5), p95: pct(times, 0.95) });
  }

  if (lubm.has(space)) {
    const queries = {};
    for (const q of lubmTexts) {
      queries[q.id] = await measure(q.text, null, DOOR_RUNS, RUNS);
      console.log(space, q.id, JSON.stringify(queries[q.id]));
    }
    out.lubm[space] = { load, snapshot, queries };
  }

  if (space in corpus) {
    const vocabulary = vocabularyOf(statements);
    const queries = [];
    for (const q of starQueries({ seed: SEED, count: corpus[space], vocabulary })) {
      const res = { id: q.id, features: q.features, text: q.text, ...await measure(q.text, q.order, CORPUS_DOOR_RUNS, CORPUS_RUNS) };
      queries.push(res);
      if (res.equal === false || queries.length % 50 === 0) console.log(space, q.id, JSON.stringify({ ...res, text: undefined }));
    }
    out.corpus[space] = { seed: SEED, queries };
  }
  cache.drop(space);
  await d.col(`${space}_rdf_quads`).drop().catch(() => {});
  await d.col(`${space}_rdf_terms`).drop().catch(() => {});
}

fs.mkdirSync(String(flags.out).replace(/[\\/][^\\/]*$/, ''), { recursive: true });
fs.writeFileSync(String(flags.out), `${JSON.stringify(out, null, 1)}\n`);
console.log(`written ${flags.out}`);
await d.close();
process.exit(0);
