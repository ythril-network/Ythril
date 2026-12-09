/**
 * Round-trip a space through OWL over a running instance's routes, and say whether it came back equal (bundle-277, Q-777).
 *
 * Usage, from the repo root:
 *
 *     node scripts/owl-round-trip.mjs --instance <url> --token-file <path> --source <space id> --target <space id>
 *     node scripts/owl-round-trip.mjs --instance <url> --token-file <path> --source <space id> --target <space id> --timeout-ms 300000
 *
 * Exit code: **0** the round trip is equal; **1** it differs, and each difference is printed; **2** the command line is wrong (an
 * argument missing, unknown or given twice, or the token file unreadable), and the usage is printed; **3** the run could not finish (a
 * refusal, a timeout, a space that is not as below), and why is printed. A deploy step or a test reads the code, never the text.
 *
 * ## What it does
 *
 * 1. reads the source's schema as OWL and SHACL (`GET /api/spaces/:id/schema-rdf?format=turtle`) and its records as TriG
 *    (`GET /api/brain/spaces/:id/export/rdf?format=trig`, the whole export, checked to end with its closing `# ythril-export:` line);
 * 2. imports both, as one TriG document, into the target (`POST /api/brain/spaces/:id/import/rdf?format=trig&schema=generate&from=declared
 *    &from=shacl&sourceBase=<the source's base>`), so the schema is built from the declarations and the records land under it;
 * 3. waits for the import on its status door (`GET .../import/rdf/:importId`) under the bound `--timeout-ms`, one deadline for the wait for
 *    a busy door and the wait for the end together;
 * 4. compares the two spaces: the type schemas, every record in what a round trip promises (`testing/_shared/round-trip-records.mjs`:
 *    by name or text, an edge by the names of its ends, never by id), and the traversal answers (`graph_traverse` from every entity, both
 *    directions two hops, and one hop outbound under every label the source stores or declares, an inverse name included), so an edge
 *    written under its inverse name and stored turned round is compared as the reader meets it, not only as it is stored.
 *
 * The source must have RDF on and hold a record. The target must have RDF on and hold no type and no record (the schema step is
 * `generate`); a strict target is the useful one, because it refuses what the schema does not admit. The token needs read on the source
 * and `knowledge: write` and `schema: write` on the target (`schema: admin` when the shapes give a type rules). Lists of names in a schema
 * (`subTypeOf`, `equivalentTo`, `disjointWith`) are compared as sets. Files are not in RDF and are not compared.
 *
 * ## The forgettable parts, each here by name
 *
 * - **Every request ends**: one fetch is abandoned after `FETCH_TIMEOUT_MS` (`fetchTimeoutMs` from code), body included.
 * - **The import poll is bounded**: by `--timeout-ms` (`timeoutMs`), through the suite's one wait (`testing/_shared/wait-for.mjs`); a
 *   busy import door (`409 rdf_import_busy`) is waited for under the same bound, never one more. The traversal comparison has the same
 *   bound once more, over at most `WALK_STARTS_MAX` entities and `WALK_LABELS_MAX` labels (a space past either is walked in part, with a
 *   note), and a read of a collection that ends short of its total ends the run.
 * - **A space id is a path segment**: every id in a path goes through `encodeURIComponent`, so an id cannot walk to another route.
 * - **The token travels safely**: read from a file (a command line is shown to every user of the machine), sent only to an `https`
 *   or loopback URL (`assertBearerSafeUrl`), never after a redirect, and masked out of every line printed.
 * - **An equal over nothing is refused**: an empty source, or a target that is not empty, ends the run with exit 3, never 0.
 *
 * From code: `owlRoundTrip({ instance, token, source, target, timeoutMs, fetchTimeoutMs })` resolves `{ equal, differences, notes }`,
 * `differences` a list of texts (empty when equal) and `notes` what was left uncompared and why; it rejects when the run cannot finish.
 */
import fs from 'node:fs';
import { assertBearerSafeUrl, createYthrilApi } from './_shared/ythril-api.mjs';
import { readCappedBody } from './_shared/capped-body.mjs';
import { isEntryPoint, readFlags } from './_shared/script-cli.mjs';
import { maskSecrets } from '../testing/_shared/secret-masking.mjs';
import { waitForValue } from '../testing/_shared/wait-for.mjs';
import { RECORD_COLLECTIONS, recordDifferences } from '../testing/_shared/round-trip-records.mjs';

/** How long one request may take, its body included, before it is abandoned. */
export const FETCH_TIMEOUT_MS = 60_000;

/** How long the import may take, from its first attempt to its end, unless `--timeout-ms` says otherwise. */
export const IMPORT_TIMEOUT_MS = 120_000;

/** The pause between two looks at the import's status door. */
const POLL_INTERVAL_MS = 500;

/** The largest answer read: an export larger than this is refused by name, never cut. */
const MAX_ANSWER_BYTES = 64 * 1024 * 1024;

/** Records per page of a read, and the most pages one collection is read in: a space past their product is refused by name. */
const PAGE_LIMIT = 500;
const MAX_PAGES = 200;

/**
 * The traversal from each entity: hops, the most nodes one walk visits, the most entities walked from, and the most labels walked over from
 * each (so the requests are at most `WALK_STARTS_MAX * (1 + WALK_LABELS_MAX) * 2`; a space past either is walked in part and says so).
 */
const WALK_DEPTH = 2;
const WALK_LIMIT = 500;
export const WALK_STARTS_MAX = 200;
export const WALK_LABELS_MAX = 50;

/** Characters of a server's sentence or a value kept in a printed line. */
const SHOWN_MAX = 300;

/** The flags the command line takes, each followed by one value. */
const FLAGS = ['--instance', '--token-file', '--source', '--target', '--timeout-ms'];
const REQUIRED = ['--instance', '--token-file', '--source', '--target'];

const USAGE = [
  'usage: node scripts/owl-round-trip.mjs --instance <url> --token-file <path> --source <space id> --target <space id> [--timeout-ms <ms>]',
  '  --instance    the instance URL: https, or http to 127.0.0.1, localhost or [::1]',
  '  --token-file  a file holding the bearer token (read on the source, knowledge and schema write on the target)',
  '  --source      the space to round-trip: RDF on, at least one record',
  '  --target      an empty space with RDF on, strict for the useful answer',
  `  --timeout-ms  how long the import may take in all (the wait for a busy door and for the end share one bound), and how long the traversal comparison may take (a bound of its own); the reads of the schema, the export and the snapshots are bounded one by one, not by this (default ${IMPORT_TIMEOUT_MS})`,
  'exit: 0 equal, 1 differs (each difference printed), 2 command line wrong, 3 the run could not finish',
].join('\n');

/** A run that could not finish: a refusal, a timeout, a space that is not as the usage says. */
export class RoundTripError extends Error {
  constructor(message) {
    super(message);
    this.name = 'RoundTripError';
  }
}

/** A space id as a path segment. */
const seg = (id) => encodeURIComponent(id);

const cut = (s) => (s.length > SHOWN_MAX ? `${s.slice(0, SHOWN_MAX)}...` : s);

/** The server's code and one-line sentence from a refusal, with the token removed and anything token-shaped masked. */
function sentenceOf(body, token) {
  if (body === null || typeof body !== 'object') return '';
  const said = [body.code, typeof body.error === 'string' ? body.error.split(/\r?\n/)[0] : undefined].filter(Boolean).join(': ');
  return said ? `: ${cut(maskSecrets(said.split(token).join('***')))}` : '';
}

/** The routes this script reads and writes, each request bounded, never redirected, its answer capped. */
function routesOf({ instance, token, fetchTimeoutMs }) {
  const root = assertBearerSafeUrl(instance);
  const tools = createYthrilApi({ url: root, token, timeoutMs: fetchTimeoutMs });

  async function request(method, path, { body, contentType } = {}) {
    const what = `${method} ${path.split('?')[0]}`;
    let res;
    let text;
    try {
      res = await fetch(`${root}${path}`, {
        method,
        redirect: 'manual',
        signal: AbortSignal.timeout(fetchTimeoutMs),
        headers: { authorization: `Bearer ${token}`, ...(contentType ? { 'content-type': contentType } : {}) },
        body,
      });
      if (res.status >= 300 && res.status < 400) {
        await res.body?.cancel().catch(() => {});
        throw new RoundTripError(`${what}: refused a redirect (${res.status}); the token is never sent to a second address`);
      }
      text = (await readCappedBody(res, MAX_ANSWER_BYTES, { refuse: (cap) => new RoundTripError(`${what}: answer larger than ${cap} bytes`) })).toString('utf8');
    } catch (err) {
      if (err instanceof RoundTripError) throw err;
      // The transport's own error is not chained: it can carry the request it was sending.
      const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError';
      throw new RoundTripError(`${what}: ${timedOut ? `no whole answer within ${fetchTimeoutMs} ms` : `request failed (${err?.cause?.code ?? err?.code ?? err?.name ?? 'error'})`}`);
    }
    let json = null;
    try { json = JSON.parse(text); } catch { /* not every answer is JSON: an export is RDF */ }
    return { status: res.status, text, json, refused: (doing) => new RoundTripError(`${doing}: HTTP ${res.status}${sentenceOf(json, token)}`) };
  }

  /** A tool through the generic door; a refusal becomes this script's error, its message already scrubbed by the door's client. */
  async function tool(name, args) {
    try {
      return (await tools.call(name, args)).data;
    } catch (err) {
      throw new RoundTripError(err?.message ?? `${name} failed`);
    }
  }

  return { request, tool };
}

/** A space's meta, as `GET /api/spaces/:id/meta` answers it. */
async function readMeta(routes, space) {
  const r = await routes.request('GET', `/api/spaces/${seg(space)}/meta`);
  if (r.status !== 200 || r.json === null) throw r.refused(`the meta of ${space}`);
  return r.json;
}

/** Every record of a space by kind, paged through `filter`, bounded by {@link MAX_PAGES}. */
async function snapshot(routes, space) {
  const snap = {};
  for (const [kind, collection] of Object.entries(RECORD_COLLECTIONS)) {
    const rows = [];
    let total = Infinity;
    for (let page = 0; rows.length < total; page++) {
      if (page === MAX_PAGES) throw new RoundTripError(`${collection} of ${space}: more than ${MAX_PAGES} pages of ${PAGE_LIMIT}; this script compares smaller spaces`);
      const data = await routes.tool('filter', { space, collection, limit: PAGE_LIMIT, skip: rows.length });
      const results = data?.results;
      if (!Array.isArray(results)) throw new RoundTripError(`${collection} of ${space}: the read answered no rows`);
      total = Number.isInteger(data.total) ? data.total : rows.length + results.length;
      // A page with no row while the total says more is a space that changed under the read, or a read that is wrong: never compared as if whole.
      if (results.length === 0 && rows.length < total) throw new RoundTripError(`${collection} of ${space}: the read ended at ${rows.length} of ${total} rows`);
      if (results.length === 0) break;
      rows.push(...results);
    }
    snap[kind] = rows;
  }
  return snap;
}

const countOf = (snap) => Object.values(snap).reduce((n, rows) => n + rows.length, 0);
const typeNames = (typeSchemas) => Object.entries(typeSchemas ?? {}).flatMap(([kind, types]) => Object.keys(types ?? {}).map(t => `${kind}:${t}`));

/** A value with its keys sorted and its lists of plain values sorted: a schema's name lists are sets. */
function canonical(v) {
  if (Array.isArray(v)) {
    const items = v.map(canonical);
    return items.every(x => x === null || typeof x !== 'object') ? [...items].sort((a, b) => String(a).localeCompare(String(b))) : items;
  }
  if (v !== null && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map(k => [k, canonical(v[k])]));
  return v;
}

/** Every type the two schemas do not hold alike: one side only, or a declaration that differs. */
function schemaDifferences(source, target) {
  const out = [];
  const kinds = [...new Set([...Object.keys(source ?? {}), ...Object.keys(target ?? {})])].sort();
  for (const kind of kinds) {
    const s = source?.[kind] ?? {};
    const t = target?.[kind] ?? {};
    for (const type of [...new Set([...Object.keys(s), ...Object.keys(t)])].sort()) {
      if (!(type in t)) { out.push(`schema ${kind}:${type}: only in the source`); continue; }
      if (!(type in s)) { out.push(`schema ${kind}:${type}: only in the target`); continue; }
      const [a, b] = [JSON.stringify(canonical(s[type])), JSON.stringify(canonical(t[type]))];
      if (a !== b) out.push(`schema ${kind}:${type} differs: source ${cut(a)}, target ${cut(b)}`);
    }
  }
  return out;
}

/** A walk's answer as names: each node with its depth, each edge as the names of its ends say it, and whether the walk was cut. */
function walkAnswer(data) {
  const nodes = Array.isArray(data?.nodes) ? data.nodes : [];
  const names = new Map(nodes.map(n => [n.id ?? n._id, n.name]));
  return JSON.stringify({
    nodes: nodes.map(n => `${n.kind ?? 'entity'}:${n.name} @${n.depth}`).sort(),
    edges: (Array.isArray(data?.edges) ? data.edges : []).map(e => `${names.get(e.from)} -${e.label}-> ${names.get(e.to)}`).sort(),
    limitReached: data?.limitReached === true,
  });
}

/** The entity names that name one entity in a snapshot, to the id. */
function uniqueNames(snap) {
  const seen = new Map();
  for (const e of snap.entity) seen.set(e.name, seen.has(e.name) ? null : e._id);
  return new Map([...seen].filter(([, id]) => id !== null));
}

/** Every traversal answer the two spaces give differently, walked from the entities whose name names one entity on both sides. */
async function walkDifferences(routes, { source, target, sourceSnap, targetSnap, sourceTypes, notes, timeoutMs }) {
  const declared = Object.entries(sourceTypes?.edge ?? {}).flatMap(([label, t]) => [label, ...(typeof t?.inverseOf === 'string' ? [t.inverseOf] : [])]);
  let labels = [...new Set([...sourceSnap.edge.map(e => e.label), ...declared])].sort();
  if (labels.length > WALK_LABELS_MAX) {
    notes.push(`walked over the first ${WALK_LABELS_MAX} of ${labels.length} edge labels`);
    labels = labels.slice(0, WALK_LABELS_MAX);
  }
  // The whole walk is bounded, as the import is: one deadline, never one per request. A walk that ran out is a run that could not finish.
  const deadline = Date.now() + timeoutMs;
  const [s, t] = [uniqueNames(sourceSnap), uniqueNames(targetSnap)];
  const ambiguous = sourceSnap.entity.length - s.size;
  if (ambiguous > 0) notes.push(`${ambiguous} entities share a name with another and are not walked from`);
  let starts = [...s.keys()].filter(n => t.has(n)).sort();
  if (starts.length > WALK_STARTS_MAX) {
    notes.push(`walked from the first ${WALK_STARTS_MAX} of ${starts.length} entities by name`);
    starts = starts.slice(0, WALK_STARTS_MAX);
  }
  const out = [];
  const walks = [{ what: 'both ways', args: { direction: 'both', maxDepth: WALK_DEPTH } },
    ...labels.map(label => ({ what: `over ${label}`, args: { direction: 'outbound', maxDepth: 1, edgeLabels: [label] } }))];
  for (const name of starts) {
    for (const walk of walks) {
      if (Date.now() > deadline) throw new RoundTripError(`the traversals of ${source} and ${target} were not all compared within ${timeoutMs} ms (--timeout-ms)`);
      const common = { limit: WALK_LIMIT, includeChrono: false, ...walk.args };
      const a = walkAnswer(await routes.tool('graph_traverse', { space: source, startId: s.get(name), ...common }));
      const b = walkAnswer(await routes.tool('graph_traverse', { space: target, startId: t.get(name), ...common }));
      if (a !== b) out.push(`traversal from ${JSON.stringify(name)} ${walk.what} differs: source ${cut(a)}, target ${cut(b)}`);
    }
  }
  return out;
}

/** The import's answer once it ended: at once (200), or from its status door under the bound (202). A busy door is waited for. */
async function importDocument(routes, { target, query, document, timeoutMs }) {
  const path = `/api/brain/spaces/${seg(target)}/import/rdf?${query}`;
  // One deadline for the import, from its first attempt: the wait for the door and the wait for the end share it, so `--timeout-ms` is what it says.
  const deadline = Date.now() + timeoutMs;
  const left = () => Math.max(1, deadline - Date.now());
  const answer = await waitForValue(async () => {
    const r = await routes.request('POST', path, { body: document, contentType: 'application/trig' });
    return r.status === 409 && r.json?.code === 'rdf_import_busy' ? false : r;
  }, left(), POLL_INTERVAL_MS, undefined, { what: `the import door of ${target} to be free` }).catch(rethrowTimeout);
  if (answer.status === 200 && answer.json) return answer.json;
  if (answer.status !== 202 || typeof answer.json?.importId !== 'string') throw answer.refused(`the import into ${target}`);
  const statusPath = `/api/brain/spaces/${seg(target)}/import/rdf/${encodeURIComponent(answer.json.importId)}`;
  return waitForValue(async () => {
    const s = await routes.request('GET', statusPath);
    if (s.status !== 200 || s.json === null) throw s.refused(`the status of the import into ${target}`);
    return s.json.status && s.json.status !== 'running' ? s.json : false;
  }, left(), POLL_INTERVAL_MS, undefined, { what: `the import into ${target} to end` }).catch(rethrowTimeout);
}

/** A wait that ran out is a run that could not finish, said in the wait's own words. */
function rethrowTimeout(err) {
  if (err instanceof RoundTripError) throw err;
  throw new RoundTripError(err?.message ?? String(err));
}

const needText = (v, what) => {
  if (typeof v !== 'string' || v === '') throw new TypeError(`${what} is required`);
  return v;
};

/**
 * Round-trip `source` through OWL into `target` on `instance`, and compare.
 *
 * @param {{ instance: string, token: string, source: string, target: string, timeoutMs?: number, fetchTimeoutMs?: number }} opts
 * @returns {Promise<{ equal: boolean, differences: string[], notes: string[] }>}
 */
export async function owlRoundTrip({ instance, token, source, target, timeoutMs = IMPORT_TIMEOUT_MS, fetchTimeoutMs = FETCH_TIMEOUT_MS } = {}) {
  needText(instance, 'instance');
  needText(token, 'token');
  needText(source, 'source');
  needText(target, 'target');
  if (source === target) throw new TypeError('source and target must be two spaces');
  for (const [v, what] of [[timeoutMs, 'timeoutMs'], [fetchTimeoutMs, 'fetchTimeoutMs']]) {
    if (!Number.isFinite(v) || v <= 0) throw new TypeError(`${what} must be a positive number of milliseconds`);
  }
  const routes = routesOf({ instance, token, fetchTimeoutMs });

  // What the two spaces hold before: the guard that keeps an equal over nothing from passing.
  const sourceMeta = await readMeta(routes, source);
  const base = sourceMeta.rdf?.enabled === true ? sourceMeta.rdf.base : undefined;
  if (typeof base !== 'string' || base === '') throw new RoundTripError(`${source} has RDF off: it has no addresses to export`);
  const targetMeta = await readMeta(routes, target);
  if (targetMeta.rdf?.enabled !== true) throw new RoundTripError(`${target} has RDF off: it cannot import`);
  if (typeNames(targetMeta.typeSchemas).length > 0) throw new RoundTripError(`${target} is not empty: it has types (${cut(typeNames(targetMeta.typeSchemas).join(', '))})`);
  const sourceSnap = await snapshot(routes, source);
  if (countOf(sourceSnap) === 0) throw new RoundTripError(`${source} holds no record: an equal round trip of nothing proves nothing`);
  if (countOf(await snapshot(routes, target)) > 0) throw new RoundTripError(`${target} is not empty: it holds records`);

  // 1. The schema as OWL and SHACL, and the records as TriG, the whole export.
  const schema = await routes.request('GET', `/api/spaces/${seg(source)}/schema-rdf?format=turtle`);
  if (schema.status !== 200) throw schema.refused(`the schema export of ${source}`);
  const records = await routes.request('GET', `/api/brain/spaces/${seg(source)}/export/rdf?format=trig`);
  if (records.status !== 200) throw records.refused(`the records export of ${source}`);
  const lastLine = records.text.trimEnd().split(/\r?\n/).pop() ?? '';
  if (!lastLine.startsWith('# ythril-export:')) throw new RoundTripError(`the records export of ${source} ends before its closing line: it was cut off on the way`);

  // 2 and 3. One document into the target: the records, then the declarations (Turtle is TriG's default graph), the schema built from them.
  const query = new URLSearchParams({ format: 'trig', schema: 'generate', sourceBase: base });
  query.append('from', 'declared');
  query.append('from', 'shacl');
  if (typeof sourceMeta.rdf.vocab === 'string' && sourceMeta.rdf.vocab !== `${base}vocab/`) query.set('sourceVocab', sourceMeta.rdf.vocab);
  const report = await importDocument(routes, { target, query: query.toString(), document: `${records.text}\n${schema.text}`, timeoutMs });
  if (report.status !== 'completed') {
    throw new RoundTripError(`the import into ${target} ended ${report.status}: ${cut(JSON.stringify({ error: report.error, reasonsByCode: report.reasonsByCode }))}`);
  }

  // 4. Compare: the schema, the records, the traversal answers.
  const differences = [];
  const notes = [];
  if (Number(report.reasonCount) > 0) differences.push(`the import named ${report.reasonCount} reason(s): ${cut(JSON.stringify(report.reasonsByCode ?? {}))}`);
  const targetAfter = await readMeta(routes, target);
  differences.push(...schemaDifferences(sourceMeta.typeSchemas, targetAfter.typeSchemas));
  const targetSnap = await snapshot(routes, target);
  differences.push(...recordDifferences(sourceSnap, targetSnap));
  differences.push(...await walkDifferences(routes, { source, target, sourceSnap, targetSnap, sourceTypes: sourceMeta.typeSchemas, notes, timeoutMs }));
  return { equal: differences.length === 0, differences, notes };
}

/** The command line: the exit code {@link USAGE} names. */
async function main(argv) {
  const { values, stray } = readFlags(argv, FLAGS);
  const missing = REQUIRED.filter(f => values[f] === undefined);
  const timeoutMs = values['--timeout-ms'] === undefined ? IMPORT_TIMEOUT_MS : Number(values['--timeout-ms']);
  if (stray.length > 0 || missing.length > 0 || !Number.isInteger(timeoutMs) || timeoutMs <= 0) {
    if (stray.length > 0) console.error(`not understood: ${stray.join(' ')}`);
    if (missing.length > 0) console.error(`missing: ${missing.join(' ')}`);
    console.error(USAGE);
    return 2;
  }
  let token;
  try {
    token = fs.readFileSync(values['--token-file'], 'utf8').trim();
  } catch (err) {
    console.error(`the token file cannot be read (${err?.code ?? 'error'})\n${USAGE}`);
    return 2;
  }
  const scrub = (text) => maskSecrets(token ? text.split(token).join('***') : text);
  try {
    const { equal, differences, notes } = await owlRoundTrip({
      instance: values['--instance'], token, source: values['--source'], target: values['--target'], timeoutMs,
    });
    for (const note of notes) console.log(scrub(`note: ${note}`));
    if (equal) {
      console.log(scrub(`equal: ${values['--source']} round-trips through OWL into ${values['--target']}`));
      return 0;
    }
    console.log(scrub(`the round trip differs in ${differences.length} place(s):`));
    for (const d of differences) console.log(scrub(`- ${d}`));
    return 1;
  } catch (err) {
    console.error(scrub(`owl-round-trip could not finish: ${err?.message ?? String(err)}`));
    return 3;
  }
}

if (isEntryPoint(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
