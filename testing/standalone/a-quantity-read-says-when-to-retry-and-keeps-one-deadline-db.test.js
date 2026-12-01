/**
 * Three behaviours of a quantity read on a view or a wire, against the real store (Q-996, Q-997).
 *
 * ## The defects
 *
 *  - **The REST 503 carried no Retry-After.** `callTool` answered `converted_values_building` without `retryAfterSeconds`, so `sendToolAnswer`
 *    wrote no header on `POST /api/filter`, `/api/tools/filter` and `/api/recall`; the test of the refusal read `readNotReadyAnswer` alone.
 *  - **The time bound ran per member.** One `filter` over N members of a view started N clocks (`queryBrain`) and N counts each took the whole
 *    `maxTimeMS`, so a call could run N times its bound. One start is taken for the call, and every member read and count takes what is left.
 *  - **A sort by a quantity was refused where the filter had chosen the type** (see the pure file); here it is read end to end.
 *
 * ## What it pins besides
 *
 * A member of a view that does NOT mark the quantity holds no converted value: its rows sort as missing, after every row of a member that marks
 * it, whatever raw number they hold (a raw 0.1 is not ordered as if it were 0.1 kg).
 *
 * Seen red on 449c268b0: no `Retry-After` header on the wire; the `maxTimeMS` of the reads of one call did not fall (5000 on every one); a
 * one-type sort answered the refusal naming both units.
 *
 * Fixture spaces validate in `warn`: a strict space refuses companion keys until the write doors take them (bundle-389).
 *
 * Run: a Mongo the harness accepts (atlas-local), npm run build, then
 *      node --test testing/standalone/a-quantity-read-says-when-to-retry-and-keeps-one-deadline-db.test.js
 */
import { describe, it, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { listenOnLoopback } from '../_shared/local-server.mjs';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openToolDoor } from './_tool-door.mjs';

const skip = await mongoSkipReason();
process.env['EMBEDDING_DIMENSIONS'] = '32';
for (const k of ['SKIP_GLOBAL_RATE_LIMIT', 'SKIP_AUTH_RATE_LIMIT']) process.env[k] = 'true';

const kg = { type: 'number', carries: { kind: 'quantity', unit: 'kg' } };
const g = { type: 'number', carries: { kind: 'quantity', unit: 'g' } };
const META_KG = { validationMode: 'warn', typeSchemas: { entity: { Parcel: { propertySchemas: { weight: kg } } } } };
const META_RAW = { validationMode: 'warn', typeSchemas: { entity: { Parcel: { propertySchemas: { weight: { type: 'number' } } } } } };
const META_MIXED = { validationMode: 'warn', typeSchemas: { entity: { Parcel: { propertySchemas: { weight: kg } }, Bead: { propertySchemas: { weight: g } } } } };
const SPACES = { stale: 'q996stale', m1: 'q996v1', m2: 'q996v2', m3: 'q996v3', mixed: 'q996mixed', raw: 'q996raw' };
const GE_HALF_KG = { type: 'Parcel', 'properties.weight': { $gte: 0.5 } };
const rightsOver = (...spaces) => ({
  instanceAdmin: false, createSpaces: false, floor: null,
  perSpace: Object.fromEntries(spaces.map(s => [s, { knowledge: 'read', files: 'none', schema: 'none', dataQuality: 'none', networks: 'none' }])),
});

/** A constant vector: every record and query is equally near; a write only needs an embedder that answers. */
async function startEmbedder() {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      const input = JSON.parse(body || '{}').input;
      const texts = Array.isArray(input) ? input : [input];
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: texts.map((_, index) => ({ index, embedding: Array.from({ length: 32 }, (__, i) => (i === 0 ? 1 : 0)) })) }));
    });
  });
  const { url, close } = await listenOnLoopback(server);
  process.env['EMBEDDING_URL'] = url;
  return { close };
}
let embedder;

let door, sweep, getConfig, tools, search;

async function save(space, name, type, properties) {
  const r = await door.call('save_entity', { space, name, type, properties });
  assert.ok(!r.result.isError, `save_entity refused: ${r.text.slice(0, 300)}`);
}

/** One REST request through a route handler, with the headers it set: `{ status, headers, body }`. */
async function wire(handler, { params = {}, body = {} } = {}) {
  const headers = {};
  const res = {
    statusCode: 200, body: undefined,
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    end() { return this; },
    setHeader(k, v) { headers[String(k).toLowerCase()] = String(v); return this; }, set() { return this; }, get() { return undefined; },
  };
  const req = {
    params, query: {}, body, headers: {}, ip: '127.0.0.1', method: 'POST', originalUrl: '/api', path: '/',
    authToken: { id: 'q996wire', name: 'q996wire', rights: door.ADMIN }, get: () => undefined,
  };
  await handler(req, res);
  return { status: res.statusCode, headers, body: res.body };
}

describe('a quantity read says when to retry and keeps one deadline', { skip }, () => {
  before(async () => {
    embedder = await startEmbedder();
    door = await openToolDoor({
      suite: 'q996wiredoor', monitorCommands: true,
      spaces: [
        { id: SPACES.stale, label: 's', folders: [], meta: META_KG },
        { id: SPACES.m1, label: 'm1', folders: [], meta: META_KG },
        { id: SPACES.m2, label: 'm2', folders: [], meta: META_KG },
        { id: SPACES.m3, label: 'm3', folders: [], meta: META_KG },
        { id: SPACES.mixed, label: 'mixed', folders: [], meta: META_MIXED },
        { id: SPACES.raw, label: 'raw', folders: [], meta: META_RAW },
      ],
    });
    ({ getConfig } = await import('../../server/dist/config/loader.js'));
    sweep = await import('../../server/dist/brain/converted-sweep.js');
    tools = (await import('../../server/dist/api/tools.js')).toolsRouter;
    search = (await import('../../server/dist/api/brain/search.js')).searchRouter;
    await save(SPACES.stale, 's600g', 'Parcel', { weight: 600, 'weight@unit': 'g' });
    for (const m of [SPACES.m1, SPACES.m2, SPACES.m3]) await save(m, `${m}-600g`, 'Parcel', { weight: 600, 'weight@unit': 'g' });
    await save(SPACES.m1, 'q996v1-05kg', 'Parcel', { weight: 0.5 });
    await save(SPACES.mixed, 'x600g', 'Parcel', { weight: 600, 'weight@unit': 'g' });
    await save(SPACES.mixed, 'x05kg', 'Parcel', { weight: 0.5 });
    await save(SPACES.mixed, 'x01kg', 'Parcel', { weight: 0.1 });
    await save(SPACES.mixed, 'xbead', 'Bead', { weight: 700 });
    await save(SPACES.raw, 'r01', 'Parcel', { weight: 0.1 });
    await save(SPACES.raw, 'r900', 'Parcel', { weight: 900 });
    // What the boot does for every configured space.
    await sweep.restampConvertedAtBoot();
  });
  after(async () => { mock.timers.reset(); await door?.close(); await embedder?.close(); });

  it('the REST doors answer converted_values_building with Retry-After, as the tool carries it', async () => {
    getConfig().spaces.find(s => s.id === SPACES.stale).convertedKey = 'stale';
    try {
      const calls = [
        ['POST /api/tools/filter', wire(door.routeHandler(tools, 'post', '/:tool'), { params: { tool: 'filter' }, body: { space: SPACES.stale, collection: 'entities', filter: GE_HALF_KG } })],
        ['POST /api/recall', wire(door.routeHandler(search, 'post', '/recall'), { body: { space: SPACES.stale, query: 'parcel', topK: 5, filter: GE_HALF_KG } })],
      ];
      for (const [name, pending] of calls) {
        const r = await pending;
        assert.equal(r.status, 503, `${name} answered ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);
        assert.equal(r.headers['retry-after'], '3', `${name} wrote no Retry-After on the wire`);
      }
    } finally {
      await sweep.restampConvertedIfStale(SPACES.stale);
    }
  });

  it('one filter over the members of a view runs its reads and counts inside ONE deadline', async () => {
    const { getMongo } = await import('../../server/dist/db/mongo.js');
    const bounds = [];
    const members = [SPACES.m1, SPACES.m2, SPACES.m3];
    const mine = new Set(members.map(m => `${m}_entities`));
    mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const listener = (ev) => {
      const target = ev.command.find ?? ev.command.aggregate;
      if (!mine.has(target) || typeof ev.command.maxTimeMS !== 'number') return;
      bounds.push(ev.command.maxTimeMS);
      // Every read of the call takes 100 ms of the call's clock.
      mock.timers.tick(100);
    };
    getMongo().on('commandStarted', listener);
    let r;
    try {
      r = await door.call('filter', { collection: 'entities', filter: { type: 'Parcel' }, maxTimeMS: 5000 }, { rights: rightsOver(...members) });
    } finally {
      getMongo().off('commandStarted', listener);
      mock.timers.reset();
    }
    assert.equal(r.status, 200, r.text.slice(0, 200));
    assert.ok(bounds.length >= 6, `expected a read and a count per member, saw ${bounds.length} bounded commands: ${bounds}`);
    for (let i = 1; i < bounds.length; i++) {
      assert.ok(bounds[i] < bounds[i - 1], `the bounds of one call's reads were ${bounds.join(', ')}: each member read and count started its own clock`);
    }
  });

  it('a sort by a quantity is admitted when the filter names one type, and refused when it names none or types that disagree', async () => {
    const sorted = await door.call('filter', { space: SPACES.mixed, collection: 'entities', filter: { type: 'Parcel' }, sort: 'properties.weight', dir: 'asc' });
    assert.equal(sorted.status, 200, `a one-type filter was refused: ${sorted.text.slice(0, 200)}`);
    assert.deepEqual(sorted.structured.results.map(x => x.name), ['x01kg', 'x05kg', 'x600g']);
    for (const filter of [{}, { type: { $in: ['Parcel', 'Bead'] } }]) {
      const refused = await door.call('filter', { space: SPACES.mixed, collection: 'entities', filter, sort: 'properties.weight' });
      assert.equal(refused.result.isError, true, `${JSON.stringify(filter)} was answered`);
      assert.match(refused.text, /kg \(Parcel\)/);
    }
  });

  it('a view member that does not mark the quantity sorts as missing, after every row of a member that does', async () => {
    const r = await door.call('filter', {
      collection: 'entities', filter: { type: 'Parcel', name: { $in: ['q996v1-600g', 'q996v1-05kg', 'r01', 'r900'] } }, sort: 'properties.weight', dir: 'asc',
    }, { rights: rightsOver(SPACES.m1, SPACES.raw) });
    assert.equal(r.status, 200, r.text.slice(0, 200));
    const names = r.structured.results.map(x => x.name);
    assert.deepEqual(names.slice(0, 2), ['q996v1-05kg', 'q996v1-600g'], 'the marking member orders by its usual unit');
    assert.deepEqual(names.slice(2).sort(), ['r01', 'r900'], 'raw numbers of a member that does not mark were ordered as if converted');
  });
});
