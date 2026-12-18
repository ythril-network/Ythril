/**
 * Work a door starts and answers before it ends, and a route whose body is read by a parser of its own, each write in a write request (Q-961 S15 fix round 4,
 * the third barrier review's R4 and the unproven items; `server/src/extractor/ingest.ts`, `server/src/extractor/conversation/write-extraction.ts`,
 * `server/src/api/brain/sparql-update.ts`, `server/src/api/files-upload.ts`, `server/src/rdf/triple-index/write-request.ts`).
 *
 * ## The rule (ticket Q-961)
 *
 * A write committed and not yet acknowledged is seen by an index answer whole or not at all, per write request. In strict mode (`YTHRIL_WRITE_REQUEST_STRICT=1`,
 * which the -db runner sets) a write of a space with RDF on that no request holds is refused, naming its door. So a door that writes after its answer, or after a
 * parser read its body in a callback, must still write inside a request, or the refusal shows it.
 *
 * ## The cases (each fails on 24bcc4347, run in strict mode)
 *
 * 1. **R4: an ingest whose bulk write runs after the 202**, on REST and on MCP: the run is done, the records are stored and no marker stays open.
 * 2. **A SPARQL Update whose body `express.text` read**: the write is made inside the request.
 * 3. **A raw file upload whose body `express.raw` read**: the write is made inside the request.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/a-detached-ingest-and-a-route-body-parser-keep-their-write-requests-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openSparqlDoors, rdfMeta, baseOf } from './_sparql-doors.mjs';
import { buildIndexes } from './_triple-index-read.mjs';
import { rawCollection } from './_star-path.mjs';
import { backgroundSettled } from '../_shared/background-settled.mjs';

const skip = await mongoSkipReason();
const S = 'q961-r4-doors';
const STRICT = 'YTHRIL_WRITE_REQUEST_STRICT';
const SCHEMA_DIR = path.join('server', 'src', 'extractor', 'conversation', 'schemas');

/** The shipped conversation group's types, so the extraction below is valid in the space. */
function conversationTypes() {
  const typeSchemas = {};
  for (const f of fs.readdirSync(SCHEMA_DIR).filter(n => n.endsWith('.json')).sort()) {
    const e = JSON.parse(fs.readFileSync(path.join(SCHEMA_DIR, f), 'utf8'));
    (typeSchemas[e.knowledgeType] ??= {})[e.typeName] = e.schema;
  }
  return typeSchemas;
}

/** An extraction of two entities, an edge, a chrono entry and a claim: one bulk write per kind. */
const extraction = (conversationId) => ({
  conversationId,
  sessions: [{ date: '2023-05-10', turns: ['s1:1', 's1:2'] }],
  entities: [
    { key: 'ada', type: 'person', name: 'Ada', description: 'Ada adopted Luna.', properties: { aliases: 'Adelaide' }, sourceTurns: ['s1:1'] },
    { key: 'luna', type: 'animal', name: 'Luna', description: 'Luna is a cat.', properties: { aliases: 'the cat' } },
  ],
  edges: [{ label: 'owns', from: 'ada', to: 'luna', properties: { since: '2023-05-09' } }],
  chrono: [{ key: 'adoption', type: 'event', title: 'Ada adopted Luna', date: '2023-05-09', status: 'completed', entities: ['ada', 'luna'], sourceTurns: ['s1:1'] }],
  claims: [{ key: 'c1', text: 'Luna lives with Ada.', speaker: 'Ada', statedOn: '2023-05-10', entities: ['luna', 'ada'], chrono: ['adoption'], sourceTurns: ['s1:1', 's1:2'] }],
  producedBy: { extractor: 'ythril-conversation', unattended: true, backends: ['jev'] },
});

let d;
let admin;
let was;
const openMarkers = () => rawCollection(d, `${S}_rdf_state`).find({ _id: { $regex: '^open:' }, ended: { $exists: false } }).toArray();

describe('detached work and body-parsed routes write inside a write request', { skip }, () => {
  before(async () => {
    d = await openSparqlDoors({ suite: 'q961-r4-doors', spaces: [{ id: S, meta: rdfMeta(S, { suppressEmbeddings: true, typeSchemas: conversationTypes() }) }] });
    await (await import('../../server/dist/brain/links-conversion.js')).convertAndMarkSpaces([{ id: S }]);
    await buildIndexes([S]);
    admin = await d.mint('q961-r4-doors-admin', {}, { admin: true });
    was = process.env[STRICT];
    process.env[STRICT] = '1';
  });
  after(async () => {
    if (was === undefined) delete process.env[STRICT]; else process.env[STRICT] = was;
    await d?.close();
  });

  /** The run a tool answer states: its structured half, its JSON body or one of its blocks. */
  const stateOf = (r) => {
    for (const b of [r.structured, r.body, r.summary]) if (b?.phase !== undefined) return b;
    for (const t of r.blocks) { try { const j = JSON.parse(t); if (j?.phase !== undefined) return j; } catch { /* not JSON */ } }
    return { phase: undefined, error: r.text };
  };
  const runOf = async (runId, how) => {
    await backgroundSettled({ kind: 'ingest' }, { what: `ingest run ${runId} to end`, timeout: 30_000 });
    return how === 'rest'
      ? (await d.rest(admin.key, 'GET', `/api/brain/spaces/${S}/ingest/${runId}`)).body
      : stateOf(await d.toolCall(admin.key, 'ingest_status', { space: S, runId }));
  };

  it('(1) R4: an ingest whose bulk write runs after the 202 stores its records inside requests of its own', async () => {
    const rest = await d.rest(admin.key, 'POST', `/api/brain/spaces/${S}/ingest`, { kind: 'conversation', extraction: extraction('r4-rest') });
    assert.ok(rest.status === 202 || rest.status === 200, `the REST ingest was accepted: ${rest.status} ${rest.text}`);
    const restRun = await runOf(rest.body.runId, 'rest');
    assert.equal(restRun?.phase, 'done', `the REST ingest's run was refused its write: ${restRun?.error ?? JSON.stringify(restRun?.writeErrors)}`);

    const mcp = await d.toolCall(admin.key, 'ingest', { space: S, kind: 'conversation', extraction: extraction('r4-mcp') });
    assert.ok(!mcp.isError, `the MCP ingest was accepted: ${mcp.text}`);
    const mcpRun = await runOf(/runId: ([\w-]+)/.exec(mcp.text)?.[1], 'mcp');
    assert.equal(mcpRun?.phase, 'done', `the MCP ingest's run was refused its write: ${mcpRun?.error ?? JSON.stringify(mcpRun?.writeErrors)}`);

    assert.ok((await d.col(`${S}_entities`).countDocuments({ name: 'Ada' })) >= 1, 'the ingest stored its entities');
    assert.deepEqual((await openMarkers()).map(m => m._id), [], 'no marker stays open after the runs');
  });

  it('(2) a SPARQL Update posted as application/sparql-update writes inside the request', async () => {
    const at = (kind, id) => `${baseOf(S)}${kind}/${id}`;
    const update = `INSERT DATA { <${at('entity', 'r4g1')}> <${baseOf(S)}vocab/entity/person#nick> "gee" . <${at('entity', 'r4g1')}> a <${baseOf(S)}vocab/entity/person> . `
      + `<${at('entity', 'r4g1')}> <http://www.w3.org/2000/01/rdf-schema#label> "R4 Gee" }`;
    const a = await d.sparqlUpdate('rest', admin.key, S, update);
    assert.equal(a.status, 200, `the Update's write was refused: ${a.text.slice(0, 400)}`);
    assert.equal(await d.col(`${S}_entities`).countDocuments({ name: 'R4 Gee' }), 1, 'the Update wrote its entity');
  });

  it('(3) a raw file upload writes inside the request', async () => {
    const res = await fetch(`${d.server.url}/api/files/${S}?path=r4/upload.bin`, {
      method: 'POST', headers: { Authorization: `Bearer ${admin.key}`, 'Content-Type': 'application/octet-stream' }, body: Buffer.from('r4 raw bytes'), signal: AbortSignal.timeout(30_000),
    });
    const text = await res.text();
    assert.ok(res.status === 200 || res.status === 201, `the upload's write was refused: ${res.status} ${text.slice(0, 400)}`);
    assert.ok((await d.col(`${S}_files`).countDocuments({})) >= 1, 'the upload stored its file row');
  });
});
