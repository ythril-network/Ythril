#!/usr/bin/env node
/**
 * The LUBM arm of the RDF benchmark (Q-961): the Lehigh University Benchmark's data at a number of universities, loaded into Oxigraph and
 * timed on its 14 queries, beside the star engine's own measurement (`star-measure.mjs`).
 *
 *   node benchmarks/rdf/lubm.mjs generate --univ 1,10 [--work <dir>]          the data: <work>/data/lubm<N>/{variant.nt,manifest.json}
 *   node benchmarks/rdf/lubm.mjs oxigraph --univ 1 [--work <dir>] [--name-prefix p] [--runs 50]
 *                                                                               load, 3 warm-up and --runs measured runs per query, remove
 *   node benchmarks/rdf/lubm.mjs report --work <dir> --inprocess <json> --out <md>   the tables of both arms as markdown
 *
 * ## The data
 *
 * The generator is UBA 1.7, fetched by URL and refused unless its sha256 is the one in `pin.json` (GPL-2.0-or-later: it is run to make data
 * and never added to the repository). It runs in the pinned temurin image with `-index 0 -seed 0` (the setting the LUBM papers use) and the
 * ontology address the queries name, and writes one RDF/XML file per department. Each file is turned into N-Triples by the pinned Oxigraph
 * (`convert`, read with the base `http://www.UniversityU.edu/<file name>`, since each file's ontology header names the file itself as
 * `rdf:about=""`), and the files are joined in university and department order into `variant.nt`, which both engines load. Nothing is changed:
 * no inference is applied, so the data holds what the generator states (one class per subject, the most specific one; `memberOf`,
 * `worksFor`, `headOf` and the three degree properties as stated; no `hasAlumnus`, no transitive `subOrganizationOf`).
 *
 * ## The queries
 *
 * The 14 queries are read from the pinned `queries-sparql.txt`, never typed here. That file is not valid SPARQL as published: some IRIs are
 * written bare, and the SELECT clause and Q7's pattern separate terms with commas. `lubmQueries` wraps each bare IRI in angle brackets and
 * drops every comma (the queries hold no literal and no IRI with a comma), and counts what it changed per query. Without inference, the
 * queries that assume a class or property hierarchy, a transitive or inverse property or a realised class answer fewer rows (often none) on
 * every engine alike; the report prints each query's rows beside the class and property it names.
 *
 * ## What it prevents
 *
 * - **Two engines over different triples.** Both load `variant.nt`; its sha256 is in the manifest and in every result.
 * - **An unpinned generator or query text.** Both downloads are refused unless their bytes are the pinned ones.
 * - **A container left behind.** Every container is started through `env.mjs` `docker()` (booked) and named by the run's prefix; `oxigraph`
 *   removes its container and volume when it is done, also after a failure.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fetchPinned, readPinnedDataset } from '../dataset-pin.mjs';
import { dockerOk, namePrefixOf, parseArgs, pinnedImage, workDir, PIN, PIN_PATH } from './env.mjs';
import { oxigraphDown, oxigraphUp } from './oxigraph.mjs';
import { unzip } from './unzip.mjs';

/** The ontology address the 14 queries name (`ub:`); the generator writes it into every file. */
export const LUBM_ONTOLOGY = 'http://www.lehigh.edu/~zhp2/2004/0401/univ-bench.owl';
/** The name of the dataset both engines load: the generator's output turned into N-Triples, nothing else changed. */
export const LUBM_VARIANT = 'lubm-plain-1';
const sizeName = (univ) => `lubm${univ}`;

async function pinned(work, name) {
  const path = join(work, PIN.datasets[name].cachePath);
  if (existsSync(path)) readPinnedDataset(work, PIN_PATH, name); // throws when the cached bytes are not the pinned ones
  else { console.log(`fetching ${PIN.datasets[name].url}`); await fetchPinned(work, PIN_PATH, name); }
  return path;
}

/**
 * The 14 queries of the pinned query file as SPARQL the engines parse: `[{ id: 'Q1', text, edits: { iris, commas } }]`. A block is the
 * lines after a `# QueryN` heading, its comment lines dropped.
 */
export function lubmQueries(fileText) {
  const out = [];
  const blocks = fileText.replace(/\r\n?/g, '\n').split(/^# Query(?=\d+\s*$)/m).slice(1);
  for (const block of blocks) {
    const [num, ...rest] = block.split('\n');
    let text = rest.filter(l => !l.trimStart().startsWith('#')).join('\n').trim();
    let iris = 0;
    text = text.replace(/(^|[\s{,])(http:\/\/[^\s<>{},]+)/g, (_, pre, iri) => { iris++; return `${pre}<${iri}>`; });
    const commas = (text.match(/,/g) ?? []).length;
    text = text.replace(/,/g, ' ');
    out.push({ id: `Q${num.trim()}`, text, edits: { iris, commas } });
  }
  if (out.length !== 14 || out.some((q, i) => q.id !== `Q${i + 1}`)) throw new Error(`the query file holds ${out.map(q => q.id).join(', ')}, not Q1 to Q14`);
  return out;
}

/** The university and department numbers of a generated file name (`University3_12.owl`), for the order the files are joined in. */
const fileOrder = (name) => (name.match(/University(\d+)_(\d+)\.owl$/) ?? []).slice(1).map(Number);

async function generate(work, univ) {
  const out = join(work, 'data', sizeName(univ));
  if (existsSync(join(out, 'manifest.json'))) { console.log(`${sizeName(univ)}: already generated`); return; }
  const zip = await pinned(work, 'lubm-uba');
  const tools = join(work, 'tools', 'uba1.7');
  if (!existsSync(join(tools, 'classes'))) unzip(zip, tools);
  const partial = `${out}.partial`;
  rmSync(partial, { recursive: true, force: true });
  mkdirSync(join(partial, 'owl'), { recursive: true });
  // The generator joins user.dir and the file name with a backslash (it was written on Windows), so on Linux each file lands in / as
  // `w\UniversityU_D.owl`; the script moves them to /out by their name.
  const script = [
    'set -e', 'mkdir -p /w', 'cd /w',
    `java -cp /uba/classes edu.lehigh.swat.bench.uba.Generator -univ ${univ} -index 0 -seed 0 -onto ${LUBM_ONTOLOGY} > /w/gen.log 2>&1`,
    'cd /', 'for f in w*University*.owl; do cp "$f" "/out/owl/${f#w?}"; done', 'cp /w/gen.log /out/',
  ].join('; ');
  console.log(`generating ${univ} universities`);
  dockerOk(['run', '--rm', '-m', '2g', '-v', `${tools}:/uba:ro`, '-v', `${partial}:/out`, pinnedImage('temurin'), 'sh', '-c', script], { mem: 2 });
  const files = readdirSync(join(partial, 'owl')).filter(f => f.endsWith('.owl'))
    .sort((a, b) => { const [ua, da] = fileOrder(a); const [ub, db] = fileOrder(b); return ua - ub || da - db; });
  if (files.length === 0) throw new Error(`the generator wrote no file (see ${join(partial, 'gen.log')})`);
  const oxigraph = pinnedImage('oxigraph');
  const hash = createHash('sha256');
  const parts = [];
  let triples = 0;
  for (const f of files) {
    // Each file names itself `rdf:about=""` (its owl:Ontology header), so it is read with a base: the file's name under its university.
    const base = `http://www.University${fileOrder(f)[0]}.edu/${f}`;
    const r = dockerOk(['run', '--rm', '-m', '1g', '-v', `${join(partial, 'owl')}:/in:ro`, oxigraph, 'convert', '--from-file', `/in/${f}`, '--from-format', 'rdf',
      '--from-base', base, '--to-format', 'nt'], { mem: 1 });
    const nt = r.stdout.endsWith('\n') || r.stdout === '' ? r.stdout : `${r.stdout}\n`;
    hash.update(nt);
    parts.push(nt);
    for (let i = 0; i < nt.length; i++) if (nt.charCodeAt(i) === 10) triples++;
  }
  writeFileSync(join(partial, 'variant.nt'), parts.join(''));
  rmSync(join(partial, 'owl'), { recursive: true, force: true });
  writeFileSync(join(partial, 'manifest.json'), `${JSON.stringify({
    generator: { name: 'UBA 1.7', sha256: PIN.datasets['lubm-uba'].sha256, univ, index: 0, seed: 0, ontology: LUBM_ONTOLOGY, files: files.length },
    variant: { name: LUBM_VARIANT, sha256: hash.digest('hex'), triples },
  }, null, 2)}\n`);
  renameSync(partial, out);
  console.log(`${sizeName(univ)}: ${files.length} files, ${triples} triples`);
}

const pct = (xs, q) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)]; };

/** Load `lubm<univ>` into a fresh Oxigraph, time every query over HTTP, and remove the store again; the record lands in `<work>/results/`. */
async function oxigraph(work, univ, prefix, runs) {
  const queries = lubmQueries(readFileSync(await pinned(work, 'lubm-queries'), 'utf8'));
  const size = sizeName(univ);
  const record = { engine: 'oxigraph', size, at: new Date().toISOString(), warmups: 3, runs, queries: {} };
  try {
    const state = await oxigraphUp(work, size, prefix);
    Object.assign(record, { loadMs: state.loadMs, digest: state.digest, variant: state.variant, variantSha256: state.variantSha256 });
    for (const q of queries) {
      const ask = async () => {
        const t = performance.now();
        const res = await fetch(state.url, { method: 'POST', headers: { 'content-type': 'application/sparql-query', accept: 'application/sparql-results+json' }, body: q.text });
        const body = await res.text();
        const ms = performance.now() - t;
        if (!res.ok) throw new Error(`${q.id}: oxigraph answered ${res.status}: ${body.slice(0, 300)}`);
        return { ms, rows: JSON.parse(body).results.bindings.length };
      };
      for (let i = 0; i < 3; i++) await ask();
      const times = [];
      let rows = null;
      for (let i = 0; i < runs; i++) { const a = await ask(); times.push(a.ms); rows ??= a.rows; }
      record.queries[q.id] = { median: pct(times, 0.5), p95: pct(times, 0.95), rows, edits: q.edits };
      console.log(size, q.id, JSON.stringify(record.queries[q.id]));
    }
  } finally {
    oxigraphDown(size, prefix);
  }
  mkdirSync(join(work, 'results'), { recursive: true });
  const file = join(work, 'results', `oxigraph-${size}.json`);
  writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
  return file;
}

const ms = (x) => (x === null || x === undefined ? '-' : x < 1 ? x.toFixed(3) : x < 100 ? x.toFixed(1) : String(Math.round(x)));

/** The markdown tables of both arms: per LUBM size the 14 queries, then the corpus of generated queries per dataset. */
export function reportOf(oxigraphRecords, inprocess) {
  const agrees = (q) => (q.door === null ? `error ${q.doorError}` : q.doorAgrees ? 'agrees' : `**${q.doorRows} rows**`);
  const lines = ['# LUBM and generated star queries: the star engine against Comunica and Oxigraph', '',
    `In process: ${inprocess.at}, commit ${inprocess.commit}. Times in ms. Evaluator: median and p95 over ${inprocess.runs} warm runs.`,
    'Reference: the engine\'s own Comunica over an in-memory store of the same statements (one run). Existing path: the SPARQL door in',
    `process (Comunica over the triple index, HTTP over loopback), median over ${inprocess.doorRuns} runs, and whether its answer agrees with the`,
    'reference. Oxigraph: median over its runs over HTTP. "Equal": the evaluator\'s rows equal the reference\'s as bags, an ordered query',
    'tie-aware. Rows: the reference\'s, Oxigraph\'s in brackets when it differs.', ''];
  for (const [size, ds] of Object.entries(inprocess.lubm)) {
    const ox = oxigraphRecords.find(r => r.size === size);
    lines.push(`## ${size}: ${ds.load.quads} triples (${ds.load.terms} terms); snapshot ${ds.snapshot.loadMs} ms, ${(ds.snapshot.bytes / 2 ** 20).toFixed(0)} MiB`, '',
      '| query | router | equal | rows | evaluator median | p95 | Comunica (store) | existing path | its answer | Oxigraph | Oxigraph / evaluator |',
      '|---|---|---|---|---|---|---|---|---|---|---|');
    for (const [id, q] of Object.entries(ds.queries)) {
      const o = ox?.queries?.[id];
      const rows = o && o.rows !== q.rows ? `${q.rows} (${o.rows})` : String(q.rows);
      const ratio = q.median !== undefined && o ? `${(o.median / q.median).toFixed(1)}x` : '-';
      lines.push(`| ${id} | ${q.verdict} | ${q.equal === undefined ? '-' : q.equal ? 'yes' : '**NO**'} | ${rows} | ${ms(q.median)} | ${ms(q.p95)} | ${ms(q.referenceMs)} | ${ms(q.door)} | ${agrees(q)} | ${ms(o?.median)} | ${ratio} |`);
    }
    lines.push('');
  }
  lines.push('## Generated star queries', '');
  for (const [name, c] of Object.entries(inprocess.corpus)) {
    const star = c.queries.filter(q => q.verdict === 'star');
    const diffs = star.filter(q => q.equal === false);
    const refusedBy = {};
    for (const q of c.queries) if (q.verdict !== 'star') refusedBy[q.verdict] = (refusedBy[q.verdict] ?? 0) + 1;
    const timed = star.filter(q => q.median !== undefined);
    // The existing path's time counts only where its answer agrees with the reference: a fast empty answer is not a time for the work.
    const door = timed.filter(q => q.door !== null && q.doorAgrees);
    const P = [0.1, 0.5, 0.9, 0.99, 1];
    const row = (label, xs, f = ms) => `| ${label} | ${P.map(p => (xs.length === 0 ? '-' : f(pct(xs, p)))).join(' | ')} |`;
    const disagree = c.queries.filter(q => q.door !== null && q.doorAgrees === false);
    lines.push(`### ${name} (seed ${c.seed}): ${c.queries.length} queries, ${star.length} accepted (${(100 * star.length / c.queries.length).toFixed(1)} %), ${diffs.length} answer differences`, '',
      `Refused: ${Object.keys(refusedBy).length === 0 ? 'none' : JSON.stringify(refusedBy)}. Reference errors: ${c.queries.filter(q => q.referenceError).length}.`,
      `Existing path: ${c.queries.filter(q => q.door === null).length} errors; its answer differs from the reference on ${disagree.length} of ${c.queries.length} queries.`, '',
      '| | p10 | median | p90 | p99 | max |', '|---|---|---|---|---|---|',
      row(`evaluator (median of ${inprocess.corpusRuns})`, timed.map(q => q.median)),
      row('Comunica over the store (one run)', timed.map(q => q.referenceMs)),
      row(`existing path (median of ${inprocess.corpusDoorRuns}; the ${door.length} queries it answers right)`, door.map(q => q.door)),
      row('Comunica (store) / evaluator', timed.map(q => q.referenceMs / q.median), x => `${x.toFixed(0)}x`),
      row('existing path / evaluator', door.map(q => q.door / q.median), x => `${x.toFixed(0)}x`), '');
    const feats = {};
    for (const q of star) for (const [f, v] of Object.entries(q.features)) if (v === true) feats[f] = (feats[f] ?? 0) + 1;
    lines.push(`Features among accepted queries: ${JSON.stringify(feats)}; rows per answer median ${pct(star.map(q => q.rows), 0.5)}, max ${Math.max(...star.map(q => q.rows))}.`, '');
    for (const q of disagree.slice(0, 3)) {
      lines.push(`Existing path differs on ${q.id} (reference ${q.rows} rows, existing path ${q.doorRows}): \`${q.doorDiff}\``, '');
    }
    for (const q of diffs) {
      lines.push(`**Difference ${q.id}**: evaluator ${q.ours} rows, Comunica ${q.theirs} rows; first differing row: \`${q.firstDiff}\``, '', '```sparql', q.text, '```', '');
    }
  }
  return `${lines.join('\n')}\n`;
}

async function main() {
  const { flags, positional } = parseArgs(process.argv.slice(2));
  const work = workDir(flags);
  const cmd = positional[0];
  const univs = String(flags.univ ?? '1').split(',').map(Number);
  if (cmd === 'generate') {
    for (const u of univs) await generate(work, u);
  } else if (cmd === 'oxigraph') {
    const prefix = namePrefixOf(flags, work);
    const runs = Number(flags.runs ?? 50);
    for (const u of univs) console.log(`written ${await oxigraph(work, u, prefix, runs)}`);
  } else if (cmd === 'queries') {
    for (const q of lubmQueries(readFileSync(await pinned(work, 'lubm-queries'), 'utf8'))) console.log(`# ${q.id} ${JSON.stringify(q.edits)}\n${q.text}\n`);
  } else if (cmd === 'report') {
    const dir = join(work, 'results');
    const records = readdirSync(dir).filter(f => /^oxigraph-lubm\d+\.json$/.test(f)).map(f => JSON.parse(readFileSync(join(dir, f), 'utf8')));
    const md = reportOf(records, JSON.parse(readFileSync(String(flags.inprocess), 'utf8')));
    writeFileSync(String(flags.out), md);
    console.log(`written ${flags.out}`);
  } else {
    throw new Error('usage: lubm.mjs generate|oxigraph|queries|report [--univ 1,10] [--work dir] [--inprocess json --out md]');
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main().catch((err) => { console.error(err.message); process.exitCode = 1; });
