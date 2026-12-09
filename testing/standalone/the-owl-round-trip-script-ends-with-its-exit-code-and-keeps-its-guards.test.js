/**
 * `scripts/owl-round-trip.mjs` ends with the exit code its usage names and keeps its guards: 0 equal, 1 differs, 3 could not finish; an empty
 * source, a target that is not empty, an `http` URL that is not loopback and a redirect each end the run with 3, and `--timeout-ms` is the one
 * bound of the import (bundle-277, Q-777; fix round 1, L1, L11, L12).
 *
 * ## The rule
 *
 * A deploy step or a test reads the exit code, never the text, so each code is a promise the script keeps by itself, with no instance behind
 * it: the script is run as a child process against a real local HTTP server that answers the routes it reads (a stand-in for an instance;
 * what is tested is the script's own control flow, never Ythril). The cases:
 *
 * - **0 and 1**: the same records on both sides end 0 and print `equal:`; a record that differs ends 1 and prints the difference.
 * - **3, the guards**: a source that holds no record ("an equal over nothing"), a target that already has a type, an `http` URL to a host
 *   that is not this machine (the token is never sent), a redirect (the token is never sent on), and a read of a collection that ends short
 *   of its total (never compared as if whole, L11).
 * - **One deadline** (L1): `--timeout-ms` bounds the import in all. A door busy for most of the bound and an import that then never ends
 *   ends the run at the bound, not at the bound twice over.
 * - **A walk with a bound** (L11): a space with more edge labels than `WALK_LABELS_MAX` is walked over the first of them and says so in a
 *   note; the traversal requests stay within the product the constants state.
 *
 * - **The walk's own bounds** (L1, L11): a space with more entities by name than `WALK_STARTS_MAX` is walked from the first of them and says so;
 *   a traversal comparison that outlasts `--timeout-ms` ends the run with 3 and the walk-deadline line, before the walks that are left.
 *
 * ## Seen red
 *
 * With the walk's cap on starts removed the script sent one request pair for every entity (410 requests where 400 are allowed), and with the walk's
 * deadline check removed a comparison far past `--timeout-ms` ended 0.
 *
 * Expected on the script before fix round 1: the import takes the bound twice (the busy case ends at about 1.8 times `--timeout-ms`), a read
 * that ends short of its total is compared as whole (exit 0 over fewer rows), and no label is capped (the note is missing and the requests
 * go over the product).
 *
 * Run: node --test testing/standalone/the-owl-round-trip-script-ends-with-its-exit-code-and-keeps-its-guards.test.js
 */
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { listenOnLoopback } from '../_shared/local-server.mjs';
import { testChildEnv } from '../_shared/test-child-env.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = path.join(ROOT, 'scripts', 'owl-round-trip.mjs');
const script = await import(SCRIPT);
const TOKEN = 'owlrt-token-0123456789';
const BASE = 'https://rdf.example.org/ld/src/';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-owlrt-'));
const TOKEN_FILE = path.join(tmp, 'token');
fs.writeFileSync(TOKEN_FILE, TOKEN);

const entity = (id, name) => ({ _id: id, name, type: 'Person' });
const PEOPLE = [['1', 'Ada'], ['2', 'Bob']];

/**
 * A local server that answers the routes the script reads, from a scenario: `source` and `target` hold the records each space gives (the
 * target's only once the import ran), `types` the target's before it, `busyMs` how long the import door answers busy and `neverEnds` whether
 * the import it then accepts ever ends.
 */
function stub(scenario) {
  const seen = { traversals: 0, posts: 0, paths: [] };
  const started = Date.now();
  const server = http.createServer((req, res) => {
    const json = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    const text = (body) => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end(body); };
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const url = new URL(req.url, 'http://local');
      const body = chunks.length > 0 && req.headers['content-type']?.includes('json') ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
      seen.paths.push(`${req.method} ${url.pathname}`);
      if (scenario.redirect && url.pathname.endsWith('/meta')) { res.writeHead(302, { location: 'http://127.0.0.1:1/elsewhere' }); res.end(); return; }
      if (req.method === 'GET' && url.pathname === '/api/spaces/src/meta') return json(200, { rdf: { enabled: true, base: BASE }, typeSchemas: { entity: { Person: {} } } });
      if (req.method === 'GET' && url.pathname === '/api/spaces/dst/meta') {
        return json(200, { rdf: { enabled: true }, typeSchemas: scenario.imported ? { entity: { Person: {} } } : scenario.types ?? {} });
      }
      if (req.method === 'POST' && url.pathname === '/api/filter') {
        const rows = (body.space === 'src' ? scenario.source : scenario.imported ? scenario.target : {})[body.collection] ?? [];
        const total = scenario.shortRead && body.space === 'src' && body.collection === 'entities' ? rows.length + 1 : rows.length;
        return json(200, { ok: true, data: { results: rows.slice(body.skip ?? 0, (body.skip ?? 0) + (body.limit ?? 500)), total } });
      }
      if (req.method === 'POST' && url.pathname === '/api/graph_traverse') {
        seen.traversals++;
        // A slow traversal (`traverseDelayMs`) answers late, as a store that is slow to walk does.
        const answer = () => json(200, { ok: true, data: { nodes: [{ id: body.startId, name: 'start', depth: 0 }], edges: [], limitReached: false } });
        if (scenario.traverseDelayMs) { setTimeout(answer, scenario.traverseDelayMs); return; }
        return answer();
      }
      if (req.method === 'GET' && url.pathname === '/api/spaces/src/schema-rdf') return text('# the declarations\n');
      if (req.method === 'GET' && url.pathname === '/api/brain/spaces/src/export/rdf') return text('# the records\n# ythril-export: end\n');
      if (req.method === 'POST' && url.pathname === '/api/brain/spaces/dst/import/rdf') {
        seen.posts++;
        if (Date.now() - started < (scenario.busyMs ?? 0)) return json(409, { code: 'rdf_import_busy', error: 'busy' });
        if (scenario.neverEnds) return json(202, { importId: 'i1' });
        scenario.imported = true;
        return json(200, { status: 'completed', reasonCount: 0 });
      }
      if (req.method === 'GET' && url.pathname === '/api/brain/spaces/dst/import/rdf/i1') return json(200, { status: 'running' });
      return json(404, { error: `no route ${req.method} ${url.pathname}` });
    });
  });
  return { server, seen };
}

/** Run the script, collecting what it printed, until it exits or `limitMs` passes (then it is killed, and its code is null). */
function run(args, limitMs = 60_000) {
  return new Promise((resolve) => {
    const began = Date.now();
    const child = spawn(process.execPath, [SCRIPT, ...args], { cwd: ROOT, env: testChildEnv(), stdio: ['ignore', 'pipe', 'pipe'], timeout: limitMs, killSignal: 'SIGKILL' });
    let out = '';
    let err = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    child.on('close', (code) => resolve({ code, out, err, ms: Date.now() - began }));
  });
}

let local;
const args = (extra = []) => ['--instance', local.url, '--token-file', TOKEN_FILE, '--source', 'src', '--target', 'dst', ...extra];

/** Serve `scenario` and run the script against it. */
async function runAgainst(scenario, extra = [], limitMs) {
  const { server, seen } = stub(scenario);
  local = await listenOnLoopback(server);
  try {
    return { ...(await run(args(extra), limitMs)), seen };
  } finally {
    await local.close();
  }
}

const people = () => PEOPLE.map(([id, name]) => entity(`s${id}`, name));
const peopleTarget = () => PEOPLE.map(([id, name]) => entity(`t${id}`, name));

describe('scripts/owl-round-trip.mjs: its exit codes and its guards', () => {
  after(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

  it('exits 0 and prints equal: when the two spaces hold the same records', async () => {
    const r = await runAgainst({ source: { entities: people() }, target: { entities: peopleTarget() } });
    assert.equal(r.code, 0, `exit ${r.code}\n${r.out}\n${r.err}`);
    assert.match(r.out, /equal:/);
  });

  it('exits 1 and prints the difference when a record differs', async () => {
    const r = await runAgainst({ source: { entities: people() }, target: { entities: [entity('t1', 'Ada'), entity('t2', 'Bobby')] } });
    assert.equal(r.code, 1, `exit ${r.code}\n${r.out}\n${r.err}`);
    assert.match(r.out, /differs in \d+ place/);
    assert.match(r.out, /Bob/, 'the difference names the record');
  });

  it('exits 3 over a source that holds no record, never 0 over nothing', async () => {
    const r = await runAgainst({ source: {}, target: {} });
    assert.equal(r.code, 3, `exit ${r.code}\n${r.out}\n${r.err}`);
    assert.match(r.err, /holds no record/);
  });

  it('exits 3 over a target that already has a type', async () => {
    const r = await runAgainst({ source: { entities: people() }, target: {}, types: { entity: { Old: {} } } });
    assert.equal(r.code, 3, `exit ${r.code}\n${r.out}\n${r.err}`);
    assert.match(r.err, /is not empty/);
  });

  it('exits 3 over an http URL that is not this machine, and never prints the token', async () => {
    const r = await run(['--instance', 'http://example.org:9', '--token-file', TOKEN_FILE, '--source', 'src', '--target', 'dst']);
    assert.equal(r.code, 3, `exit ${r.code}\n${r.out}\n${r.err}`);
    assert.match(r.err, /could not finish/);
    assert.ok(!`${r.out}${r.err}`.includes(TOKEN), 'the token was printed');
  });

  it('exits 3 over a redirect, and the token goes to no second address', async () => {
    const r = await runAgainst({ redirect: true, source: { entities: people() }, target: {} });
    assert.equal(r.code, 3, `exit ${r.code}\n${r.out}\n${r.err}`);
    assert.match(r.err, /redirect/);
  });

  it('exits 3 over a read that ends short of its total, never comparing it as whole (L11)', async () => {
    const r = await runAgainst({ shortRead: true, source: { entities: people() }, target: { entities: peopleTarget() } });
    assert.equal(r.code, 3, `a collection that ended at 2 of 3 rows was compared as whole: exit ${r.code}\n${r.out}\n${r.err}`);
    assert.match(r.err, /ended at 2 of 3 rows/);
  });

  it('--timeout-ms is the one bound of the import: a busy door and an import that never ends together end at the bound (L1)', async () => {
    const bound = 3_000;
    const r = await runAgainst({ source: { entities: people() }, target: {}, busyMs: 2_400, neverEnds: true }, ['--timeout-ms', String(bound)], 30_000);
    assert.equal(r.code, 3, `exit ${r.code}\n${r.out}\n${r.err}`);
    assert.match(r.err, /import into dst to end/, 'the run ends waiting for the import to end');
    // Before: 2.4 s of the door plus the whole bound again for the end, 5.4 s; one deadline ends it near 3 s, the child's start included.
    assert.ok(r.ms < bound * 1.5, `the import took ${r.ms} ms against a bound of ${bound} ms: the door's wait and the end's wait each had the whole bound`);
  });

  it('a space with more edge labels than the walk takes is walked over the first of them, with a note (L11)', async () => {
    const labels = Array.from({ length: script.WALK_LABELS_MAX + 10 }, (_, i) => `l${String(i).padStart(3, '0')}`);
    const edges = (a, b) => labels.map((label, i) => ({ _id: `e${i}`, from: a, to: b, label }));
    const r = await runAgainst({
      source: { entities: people(), edges: edges('s1', 's2') }, target: { entities: peopleTarget(), edges: edges('t1', 't2') },
    }, ['--timeout-ms', '120000']);
    assert.equal(r.code, 0, `exit ${r.code}\n${r.out}\n${r.err}`);
    assert.match(r.out, new RegExp(`note: walked over the first ${script.WALK_LABELS_MAX} of ${labels.length} edge labels`));
    const most = PEOPLE.length * (1 + script.WALK_LABELS_MAX) * 2;
    assert.ok(r.seen.traversals <= most, `${r.seen.traversals} traversal requests over two entities, more than the ${most} the label cap allows`);
  });

  it('a walk over more entities than WALK_STARTS_MAX starts from the first of them only, with a note (L11)', async () => {
    const count = script.WALK_STARTS_MAX + 5;
    const many = (prefix) => Array.from({ length: count }, (_, i) => entity(`${prefix}${i}`, `n${String(i).padStart(4, '0')}`));
    const r = await runAgainst({ source: { entities: many('s') }, target: { entities: many('t') } }, ['--timeout-ms', '120000']);
    assert.equal(r.code, 0, `exit ${r.code}\n${r.out}\n${r.err}`);
    assert.match(r.out, new RegExp(`note: walked from the first ${script.WALK_STARTS_MAX} of ${count} entities by name`));
    // No edge label, so one walk (both ways) per start, one request to each space.
    assert.equal(r.seen.traversals, script.WALK_STARTS_MAX * 2, `${r.seen.traversals} traversal requests over ${count} entities, where ${script.WALK_STARTS_MAX} starts allow ${script.WALK_STARTS_MAX * 2}`);
  });

  it('a traversal comparison that outlasts --timeout-ms ends the run with 3 and the walk-deadline line (L1)', async () => {
    const labels = ['la', 'lb', 'lc'];
    const edges = (a, b) => labels.map((label, i) => ({ _id: `e${i}`, from: a, to: b, label }));
    const bound = 1_500;
    // Four walks per entity at 400 ms a request, two requests a walk: far past the bound, so the check before a walk must end the run.
    const r = await runAgainst({
      traverseDelayMs: 400,
      source: { entities: people(), edges: edges('s1', 's2') }, target: { entities: peopleTarget(), edges: edges('t1', 't2') },
    }, ['--timeout-ms', String(bound)], 60_000);
    assert.equal(r.code, 3, `exit ${r.code}\n${r.out}\n${r.err}`);
    assert.match(r.err, new RegExp(`the traversals of src and dst were not all compared within ${bound} ms \\(--timeout-ms\\)`));
    const all = PEOPLE.length * (1 + labels.length) * 2;
    assert.ok(r.seen.traversals < all, `the walk went on past its deadline: ${r.seen.traversals} of ${all} traversal requests`);
  });
});
