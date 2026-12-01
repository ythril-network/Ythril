/**
 * A read that finds a space's converted values stale never starts the restamp: it waits for one already running, else it answers
 * `503 converted_values_building` at once (Q-996, Q-997), against the real store.
 *
 * ## The defect
 *
 * `recall`, `filter` and a quantity sort asked for the space's converted values through `convertedValuesCurrent`, which started the restamp
 * (`restampConvertedIfStale`) when none was running. The restamp writes `_converted` into the space, so a token holding only `read` could
 * cause a write: `a-read-never-writes-a-space` and `every-door-that-stores-a-record-reaches-a-validator` both failed on it. The waits of
 * the members of one call were also awaited one after the other, so N stale members cost N times the wait.
 *
 * ## What this pins
 *
 *  - A stale space with no restamp running: `filter` and `recall`, on both doors, answer 503 `converted_values_building` `retryable: true`
 *    in less than the wait, and nothing was written: the stored value is as it was and the space's marker is the stale one.
 *  - A restamp already running that finishes inside the wait: the read joins it and answers the converted values.
 *  - A restamp that outlasts the wait (a write in flight holds it): the read answers 503 after the wait, and the pass, released, finishes.
 *  - Members that are all stale with a restamp running each: one call waits once, under one shared deadline, not once per member.
 *
 * Fixture spaces validate in `warn`: a strict space refuses companion keys until the write doors take them (bundle-389).
 *
 * Run: a Mongo the harness accepts (atlas-local), npm run build:server, then
 *      node --test testing/standalone/a-read-never-starts-the-converted-restamp-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { elapse } from '../_shared/sleep.mjs';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openToolDoor } from './_tool-door.mjs';
import { listenOnLoopback } from '../_shared/local-server.mjs';

const skip = await mongoSkipReason();
const DIMS = 32;
process.env['EMBEDDING_DIMENSIONS'] = String(DIMS);
for (const k of ['SKIP_GLOBAL_RATE_LIMIT', 'SKIP_AUTH_RATE_LIMIT']) process.env[k] = 'true';

const SOLO = 'q996solo';
const MEMBERS = ['q996m1', 'q996m2', 'q996m3'];
const kg = { type: 'number', carries: { kind: 'quantity', unit: 'kg' } };
const META = { validationMode: 'warn', typeSchemas: { entity: { Parcel: { propertySchemas: { weight: kg } } } } };
const GE_HALF_KG = { type: 'Parcel', 'properties.weight': { $gte: 0.5 } };

/** A constant vector: every record and query is equally near, so a recall's answer is decided by its filter alone. */
async function startEmbedder() {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      const input = JSON.parse(body || '{}').input;
      const texts = Array.isArray(input) ? input : [input];
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: texts.map((_, index) => ({ index, embedding: Array.from({ length: DIMS }, (__, i) => (i === 0 ? 1 : 0)) })) }));
    });
  });
  const { url, close } = await listenOnLoopback(server);
  process.env['EMBEDDING_URL'] = url;
  return { close };
}

let door, embedder, getConfig, sweep, position, positionStream, wait;
const entry = (id) => getConfig().spaces.find(s => s.id === id);
const stored = (space, name) => door.coll(space, 'entities').findOne({ name });

async function save(space, name, properties) {
  const r = await door.call('save_entity', { space, name, type: 'Parcel', properties });
  assert.ok(!r.result.isError, `save_entity refused: ${r.text.slice(0, 300)}`);
}

/** One call: how long it took, its status and its structured answer. */
async function timed(transport, tool, args) {
  const t0 = Date.now();
  const r = await door.call(tool, args, { transport });
  return { ms: Date.now() - t0, status: r.status, body: r.structured, text: r.text };
}
const names = (r) => (r.body?.results ?? []).map(x => String(x.name ?? x.record?.name)).sort();

/** The space as the sweep leaves it: current, values stated. */
async function makeCurrent(id) {
  const result = await sweep.restampConvertedIfStale(id);
  assert.equal(result.finished, true, `the restamp of ${id} did not finish: ${JSON.stringify(result)}`);
}

describe('a read never starts the converted restamp', { skip }, () => {
  before(async () => {
    embedder = await startEmbedder();
    door = await openToolDoor({ suite: 'q996restamp', spaces: [SOLO, ...MEMBERS].map(id => ({ id, label: id, folders: [], meta: META })) });
    ({ getConfig } = await import('../../server/dist/config/loader.js'));
    sweep = await import('../../server/dist/brain/converted-sweep.js');
    position = await import('../../server/dist/util/position-clock.js');
    ({ recordPositions: positionStream } = await import('../../server/dist/sync/record-position-stream.js'));
    ({ CONVERTED_WAIT_MS: wait } = await import('../../server/dist/brain/quantity-filter.js'));
    const presence = await import('../../server/dist/spaces/search-index-presence.js');
    for (const s of [SOLO, ...MEMBERS]) await presence.reconcileSpaceSearchIndexes(s, { waitForReady: true });
    await (await import('../../server/dist/db/mongo.js')).checkVectorSearchAvailability();
    for (const s of [SOLO, ...MEMBERS]) {
      await save(s, `${s}-600g`, { weight: 600, 'weight@unit': 'g' });
      await save(s, `${s}-400g`, { weight: 400, 'weight@unit': 'g' });
    }
    // The boot door makes every configured space current, as production does; the cases below make a space owed and start passes by the doors that do.
    await sweep.restampConvertedAtBoot();
    for (const s of [SOLO, ...MEMBERS]) assert.ok(entry(s).convertedKey, `fixture check: the boot left ${s} current`);
  });

  after(async () => {
    await door?.close();
    await embedder?.close();
  });

  for (const transport of ['mcp', 'rest']) {
    it(`a stale space with no restamp running answers 503 at once on filter and recall, and writes nothing (${transport})`, async () => {
      const solo = entry(SOLO);
      assert.ok(solo.convertedKey, 'fixture check: the space is current');
      await door.coll(SOLO, 'entities').updateMany({}, { $unset: { _converted: '' } });
      solo.convertedKey = 'stale';
      try {
        const calls = [
          ['filter', { space: SOLO, collection: 'entities', filter: GE_HALF_KG }],
          ['filter', { space: SOLO, collection: 'entities', sort: 'properties.weight', dir: 'asc' }],
          ['recall', { space: SOLO, query: 'parcel', topK: 10, types: ['entity'], filter: GE_HALF_KG }],
        ];
        for (const [tool, args] of calls) {
          const r = await timed(transport, tool, args);
          assert.equal(r.status, 503, `${tool} ${JSON.stringify(args.sort ?? 'filter')} answered ${r.status}, not 503: ${r.text.slice(0, 200)}`);
          assert.equal(r.body?.code, 'converted_values_building');
          assert.equal(r.body?.retryable, true);
          assert.ok(r.ms < wait, `the 503 came after ${r.ms} ms: a read with nothing running waited for a restamp it should not have started`);
        }
        assert.equal((await stored(SOLO, `${SOLO}-600g`))._converted, undefined, 'a read wrote _converted into the space');
        assert.equal(solo.convertedKey, 'stale', 'a read moved the space\'s marker');
      } finally {
        solo.convertedKey = 'stale';
        await makeCurrent(SOLO);
      }
    });
  }

  it('a restamp that was started elsewhere and finishes inside the wait is joined: the read answers the converted values', async () => {
    const solo = entry(SOLO);
    await door.coll(SOLO, 'entities').updateMany({}, { $unset: { _converted: '' } });
    solo.convertedKey = 'stale';
    const pass = sweep.restampConvertedIfStale(SOLO);
    const r = await timed('mcp', 'filter', { space: SOLO, collection: 'entities', filter: GE_HALF_KG });
    assert.equal(r.status, 200, r.text.slice(0, 200));
    assert.deepEqual(names(r), [`${SOLO}-600g`], '400 g read as >= 0.5 kg, or 600 g missed');
    assert.equal((await pass).finished, true);
  });

  it('a restamp held past the wait is answered 503 after the wait; released, it finishes and the read answers', async () => {
    const solo = entry(SOLO);
    await door.coll(SOLO, 'entities').updateMany({}, { $unset: { _converted: '' } });
    solo.convertedKey = 'stale';
    let pass;
    let r;
    await position.withPositionHeld(positionStream, SOLO, async () => {
      pass = sweep.restampConvertedIfStale(SOLO);
      r = await timed('mcp', 'filter', { space: SOLO, collection: 'entities', filter: GE_HALF_KG });
    }, 'test.restamp-past-the-wait');
    assert.equal(r.status, 503, r.text.slice(0, 200));
    assert.equal(r.body?.code, 'converted_values_building');
    assert.ok(r.ms >= wait - 200, `the 503 came after ${r.ms} ms, before the wait of ${wait} ms ran out`);
    assert.equal((await pass).finished, true);
    const after = await timed('mcp', 'filter', { space: SOLO, collection: 'entities', filter: GE_HALF_KG });
    assert.deepEqual(names(after), [`${SOLO}-600g`]);
  });

  it('members whose restamps finish one after another are waited for under ONE deadline, not one wait each', async () => {
    for (const s of MEMBERS) entry(s).convertedKey = 'stale';
    let r;
    const passes = [];
    // Each member's restamp is held by a write in flight for 1.2 s, 2.4 s and 3.6 s: waited for one after the other, each wait is under the
    // limit and the call answers at 3.6 s; under one deadline it answers 503 at the limit.
    const held = (space, ms) => position.withPositionHeld(positionStream, space, async () => {
      passes.push(sweep.restampConvertedIfStale(space));
      await elapse(ms, 'simulated latency: a write in flight holds the restamp of one member for this long');
    }, `test.member-${space}`);
    await Promise.all([
      held(MEMBERS[0], 1200), held(MEMBERS[1], 2400), held(MEMBERS[2], 3600),
      (async () => {
        await elapse(300, 'simulated latency: the three restamps are running before the read asks');
        r = await timed('mcp', 'filter', { collection: 'entities', filter: GE_HALF_KG, space: MEMBERS });
      })(),
    ]);
    assert.equal(r.status, 503, `the call waited for each member in turn and answered ${r.status} after ${r.ms} ms: ${r.text.slice(0, 120)}`);
    assert.ok(r.ms < wait + 500, `the 503 came after ${r.ms} ms: the waits added up (one wait is ${wait} ms)`);
    for (const p of passes) assert.equal((await p).finished, true);
  });
});
