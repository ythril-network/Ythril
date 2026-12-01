/**
 * `lang` gives one language under the plain key on every read tool that returns record bodies, on both doors, and `languages` is refused
 * as a write field (Q-998), against the real store.
 *
 * ## What this pins
 *
 *  - `filter`, `recall` (plain and traversed: a `_graph` node too), `similar` and `graph_traverse`, each on MCP and on `POST /api/<tool>`
 *    (both `callTool`): German present answers German with `languages.label: "de"`; `de-AT` falls back to `de`; a record with only French and
 *    a plain value answers the plain value and `null`; `lang` with `projection: {"properties.label": 1}` on `filter` still answers German.
 *  - `lang: "*"` and an invalid tag are refused with the tag reader's sentence.
 *  - Without `lang` nothing changes: the companion keys are answered as stored and no `languages` field appears.
 *  - `save_entity` and a bulk item with a top-level `languages` are refused by name.
 *
 * Fixture spaces validate in `warn`: a strict space refuses companion keys until the write doors take them (bundle-389).
 *
 * Run: a Mongo the harness accepts (atlas-local), npm run build:server, then
 *      node --test testing/standalone/a-lang-read-answers-in-one-language-on-every-read-door-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { waitUntilServing } from './_vector-harness.mjs';
import { openToolDoor } from './_tool-door.mjs';
import { listenOnLoopback } from '../_shared/local-server.mjs';

const skip = await mongoSkipReason();
const DIMS = 32;
process.env['EMBEDDING_DIMENSIONS'] = String(DIMS);
for (const k of ['SKIP_GLOBAL_RATE_LIMIT', 'SKIP_AUTH_RATE_LIMIT']) process.env[k] = 'true';
delete process.env['YTHRIL_HYBRID_SEARCH'];

const S = 'q998lang';
const META = {
  validationMode: 'warn',
  typeSchemas: {
    entity: { Thing: { propertySchemas: { label: { type: 'string', carries: { kind: 'languages' } } } } },
    edge: { near: { propertySchemas: { note: { type: 'string', carries: { kind: 'languages' } } } } },
  },
};
const AXIS = Array.from({ length: DIMS }, (_, i) => (i === 0 ? 1 : 0));

/** A constant vector: every record and query is equally near, so each answer holds every fixture record. */
async function startEmbedder() {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      const input = JSON.parse(body || '{}').input;
      const texts = Array.isArray(input) ? input : [input];
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: texts.map((_, index) => ({ index, embedding: AXIS })) }));
    });
  });
  const { url, close } = await listenOnLoopback(server);
  process.env['EMBEDDING_URL'] = url;
  return { close };
}

let door, embedder;
const CHAIR = randomUUID();
const TABLE = randomUUID();
const RECORDS = [
  { _id: CHAIR, name: 'chair', properties: { label: 'Chair', 'label@de': 'Stuhl', 'label@fr': 'Chaise' } },
  { _id: TABLE, name: 'table', properties: { label: 'Table', 'label@fr': 'Table FR' } },
];

async function ask(transport, tool, args) {
  const r = await door.call(tool, { space: S, ...args }, { transport });
  const failed = r.result.isError === true;
  return { status: r.status, failed, error: failed ? r.text : '', body: r.structured ?? (failed ? {} : JSON.parse(r.text)) };
}
const byId = (rows, pick) => Object.fromEntries(rows.map(r => [String(pick(r).name), pick(r)]));

describe('lang answers one language on every read door (Q-998)', { skip }, () => {
  before(async () => {
    embedder = await startEmbedder();
    door = await openToolDoor({ suite: 'q998lang', monitorCommands: true, spaces: [{ id: S, label: S, folders: [], meta: META, completeLinkage: true }] });
    const model = (await import('../../server/dist/config/loader.js')).getEmbeddingConfig().model;
    const now = new Date(Date.now() - 3_600_000).toISOString();
    await door.coll(S, 'entities').insertMany(RECORDS.map((r, i) => ({
      ...r, spaceId: S, type: 'Thing', tags: [], matchedText: r.name, embedding: AXIS, embeddingModel: model,
      seq: i + 1, pos: i + 1, posAtSeq: i + 1, createdAt: now, updatedAt: now,
    })));
    const e = await door.call('save_edge', { space: S, from: CHAIR, to: TABLE, label: 'near', properties: { note: 'Note', 'note@de': 'Notiz', 'note@fr': 'Remarque' } });
    assert.ok(!e.result.isError, e.text);
    const presence = await import('../../server/dist/spaces/search-index-presence.js');
    await presence.reconcileSpaceSearchIndexes(S, { waitForReady: true });
    await waitUntilServing(door.mongo, `${S}_entities`, `${S}_entities_embedding`, { dims: DIMS, n: RECORDS.length });
    await (await import('../../server/dist/db/mongo.js')).checkVectorSearchAvailability();
  });

  after(async () => {
    await door?.close();
    await embedder?.close();
  });

  /** Each tool's records by id, from one answer. */
  const READS = {
    filter: { args: { collection: 'entities', filter: { type: 'Thing' } }, rows: b => byId(b.results, r => r) },
    recall: { args: { query: 'thing', topK: 10, types: ['entity'] }, rows: b => byId(b.results, r => r.record) },
    similar: { args: { entryId: CHAIR, entryType: 'entity', topK: 10 }, rows: b => ({ chair: undefined, ...byId(b.results, r => r.record) }) },
    // A lean walk answers no bodies; the projection asks for them, so the read without `lang` has keys to compare.
    graph_traverse: { args: { startId: CHAIR, maxDepth: 1, projection: { name: 1, properties: 1 } }, rows: b => byId(b.nodes ?? [], r => r) },
  };

  for (const transport of ['mcp', 'rest']) {
    for (const [tool, read] of Object.entries(READS)) {
      it(`${tool}: German, de-AT falling back, the plain value and null, and nothing without lang (${transport})`, async () => {
        const de = await ask(transport, tool, { ...read.args, lang: 'de' });
        assert.equal(de.failed, false, de.error);
        const rows = read.rows(de.body);
        if (rows.chair) {
          assert.equal(rows.chair.properties.label, 'Stuhl');
          assert.equal('label@de' in rows.chair.properties, false);
          assert.equal('label@fr' in rows.chair.properties, false);
          assert.deepEqual(rows.chair.languages, { label: 'de' });
        }
        assert.ok(rows.table, `${tool} answered no table: ${JSON.stringify(de.body).slice(0, 300)}`);
        assert.equal(rows.table.properties.label, 'Table');
        assert.deepEqual(rows.table.languages, { label: null });
        const at = read.rows((await ask(transport, tool, { ...read.args, lang: 'de-AT' })).body);
        if (at.chair) assert.equal(at.chair.properties.label, 'Stuhl');
        const plain = read.rows((await ask(transport, tool, read.args)).body);
        assert.equal(plain.table.properties['label@fr'], 'Table FR', 'a read without lang changed the stored keys');
        assert.equal('languages' in plain.table, false, 'a read without lang carried languages');
      });
    }

    it(`filter with a projection still answers German; a recall's _graph node answers German (${transport})`, async () => {
      const p = await ask(transport, 'filter', { collection: 'entities', filter: { _id: CHAIR }, projection: { 'properties.label': 1 }, lang: 'de' });
      assert.deepEqual(p.body.results, [{ _id: CHAIR, properties: { label: 'Stuhl' }, languages: { label: 'de' } }]);
      const t = await ask(transport, 'recall', { query: 'thing', topK: 10, types: ['entity'], traverse: 1, lang: 'de' });
      assert.equal(t.failed, false, t.error);
      const under = (hops) => (hops ?? []).flatMap(h => [h.node, ...under(h._graph)]);
      const nodes = t.body.results.flatMap(r => under(r._graph));
      const chair = nodes.find(n => String(n?._id) === CHAIR);
      assert.ok(chair, `no _graph node for chair: ${JSON.stringify(t.body).slice(0, 400)}`);
      assert.equal(chair.properties.label, 'Stuhl');
    });

    it(`a recall's _graph edges answer in the asked language too, and say which (${transport})`, async () => {
      const t = await ask(transport, 'recall', { query: 'thing', topK: 10, types: ['entity'], traverse: 1, lang: 'de' });
      assert.equal(t.failed, false, t.error);
      const under = (hops) => (hops ?? []).flatMap(h => [h, ...under(h._graph)]);
      const edges = t.body.results.flatMap(r => under(r._graph)).flatMap(h => h.edges ?? []);
      assert.ok(edges.length > 0, `no edge in any _graph: ${JSON.stringify(t.body).slice(0, 300)}`);
      for (const edge of edges) {
        assert.equal(edge.properties.note, 'Notiz');
        assert.equal('note@de' in edge.properties, false, 'an edge kept the German key beside the chosen text');
        assert.equal('note@fr' in edge.properties, false, 'an edge kept a language the caller did not ask for');
        assert.deepEqual(edge.languages, { note: 'de' });
      }
      const plain = await ask(transport, 'recall', { query: 'thing', topK: 10, types: ['entity'], traverse: 1 });
      const kept = plain.body.results.flatMap(r => under(r._graph)).flatMap(h => h.edges ?? []);
      assert.equal(kept[0].properties['note@fr'], 'Remarque', 'a recall without lang changed the stored edge keys');
      assert.equal('languages' in kept[0], false);
    });

    it(`* and an invalid tag are refused with the tag reader's sentence and a code (${transport})`, async () => {
      for (const lang of ['*', 'xx-invalid-tag-!!']) {
        const r = await ask(transport, 'filter', { collection: 'entities', lang });
        assert.equal(r.failed, true, `${lang} was read`);
        assert.match(r.error, /language tag/i);
        assert.equal(r.body.code, 'bad_lang', `the refusal of ${lang} carries no code: ${JSON.stringify(r.body)}`);
      }
    });

    it(`graph_traverse refuses a bad lang before it walks (${transport})`, async () => {
      let r;
      const commands = await door.commandsDuring(async () => { r = await ask(transport, 'graph_traverse', { startId: CHAIR, maxDepth: 2, lang: '*' }); });
      assert.equal(r.failed, true, '* was read');
      assert.match(r.error, /language tag/i);
      const walked = commands.filter(c => new RegExp(`^(find|aggregate) ${S}_`).test(c));
      assert.deepEqual(walked, [], 'the walk read the space and then refused the language');
    });

    it(`a write with a top-level languages is refused by name (${transport})`, async () => {
      const one = await door.call('save_entity', { space: S, name: 'w', type: 'Thing', languages: { label: 'de' } }, { transport });
      assert.equal(one.result.isError, true, 'save_entity stored languages');
      assert.match(one.text, /`languages`/);
      // The REST record routes judge the body with this function and send its refusal as their 400: the code is beside the sentence there.
      const { answerUnknownWriteFields } = await import('../../server/dist/contract/write-accepts.js');
      const judged = answerUnknownWriteFields({ name: 'w', type: 'Thing', languages: { label: 'de' } }, 'entity.create', S, 'rest');
      assert.equal(judged.refused, true);
      assert.equal(judged.refusal?.code, 'languages_not_stored', `the REST refusal carries no code: ${JSON.stringify(judged.refusal)}`);
      const bulk = await door.call('save_bulk', { space: S, entities: [{ name: 'w2', type: 'Thing', languages: { label: 'de' } }] }, { transport });
      assert.match(JSON.stringify(bulk.structured ?? bulk.text), /`languages`/);
    });
  }
});
