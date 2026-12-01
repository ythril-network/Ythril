/**
 * A space whose converted values are owed always has a restamp running or scheduled, and a read never has to start one (Q-996, Q-997), against
 * the real store.
 *
 * ## The defects
 *
 *  - **A space created with a quantity mark answered 503 until a restart.** `createClaimedSpace` stored the meta without the marker the sweep
 *    compares (`convertedKey`), and nothing ran for it, so `filter {"properties.weight": {"$gte": 0.5}}` answered `converted_values_building`
 *    until the next boot. Both db fixtures of the quantity tests started the sweep by hand, which hid it.
 *  - **A failed pass was never retried for a standalone space.** It waited for the next meta save, sync cycle or boot; readers answered 503
 *    meanwhile. A pass that fails now schedules its own retry, 30 s then doubling to 15 min, and a read after the back-off finds it running.
 *  - **Boot and restore ran passes nobody could see.** A reader answered 503 at once instead of waiting for the pass, and a meta save started a
 *    duplicate. Every pass the sweep runs is registered, so a reader waits for it and a second call joins it.
 *  - **A rename left the new id stale with nothing running.**
 *
 * Seen red on 449c268b0: the created space answered 503 `converted_values_building`; after a failed pass and 30 s the space was still owed with
 * nothing running; `convertedStateOf` showed no running pass after `restampConvertedAtBoot()` and `forgetConvertedKeys`; the renamed space answered 503.
 *
 * Fixture spaces validate in `warn`: a strict space refuses companion keys until the write doors take them (bundle-389).
 *
 * Run: a Mongo the harness accepts (atlas-local), npm run build, then
 *      node --test testing/standalone/a-space-owed-a-restamp-always-has-one-running-or-scheduled-db.test.js
 */
import { describe, it, before, after, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { listenOnLoopback } from '../_shared/local-server.mjs';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openToolDoor } from './_tool-door.mjs';
import * as schema from '../../schema/dist/index.js';
import { setDefaultUcumTableLoader, UcumTableRefused } from '../../schema/dist/ucum.js';

const skip = await mongoSkipReason();
process.env['EMBEDDING_DIMENSIONS'] = '32';
for (const k of ['SKIP_GLOBAL_RATE_LIMIT', 'SKIP_AUTH_RATE_LIMIT']) process.env[k] = 'true';

const kg = { type: 'number', carries: { kind: 'quantity', unit: 'kg' } };
const META = { validationMode: 'warn', typeSchemas: { entity: { Parcel: { propertySchemas: { weight: kg } } } } };
const GE_HALF_KG = { type: 'Parcel', 'properties.weight': { $gte: 0.5 } };
const RETRY = 'q996retry';
const BOOT = 'q996boot';
const RENAMED = 'q996ren';
const RENAMED_TO = 'q996renamed';
const SECOND = 30_000;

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

let door, sweep, getConfig, saveConfig;
const entry = (id) => getConfig().spaces.find(s => s.id === id);
const GRAM_ROWS = [['600g', { weight: 600, 'weight@unit': 'g' }], ['400g', { weight: 400, 'weight@unit': 'g' }]];

async function save(space, name, properties) {
  const r = await door.call('save_entity', { space, name, type: 'Parcel', properties });
  assert.ok(!r.result.isError, `save_entity refused: ${r.text.slice(0, 300)}`);
}
/** The names `filter >= 0.5 kg` answers on `space`, or the status when it is not a 200. */
async function heavy(space) {
  const r = await door.call('filter', { space, collection: 'entities', filter: GE_HALF_KG });
  if (r.status !== 200) return { status: r.status, code: r.structured?.code };
  return { status: 200, names: r.structured.results.map(x => x.name).sort() };
}
/** Make `id` owed as a stale marker with its values gone, the way a changed table leaves a space. */
async function makeOwed(id) {
  await door.coll(id, 'entities').updateMany({}, { $unset: { _converted: '' } });
  entry(id).convertedKey = 'stale';
  // Stored, as a changed table leaves it: a rename re-reads the config from its file.
  saveConfig(getConfig());
}

describe('a space owed a restamp always has one running or scheduled', { skip }, () => {
  before(async () => {
    embedder = await startEmbedder();
    door = await openToolDoor({ suite: 'q996owed', spaces: [RETRY, BOOT, RENAMED].map(id => ({ id, label: id, folders: [], meta: META })) });
    ({ getConfig, saveConfig } = await import('../../server/dist/config/loader.js'));
    sweep = await import('../../server/dist/brain/converted-sweep.js');
    // What the wiring does at start (`bootstrap.ts`): a meta write, and a rename, ask the sweep to look at the space.
    const { onSpaceMetaStored } = await import('../../server/dist/spaces/meta-stored-listeners.js');
    onSpaceMetaStored((spaceId) => { void sweep.restampConvertedIfStale(spaceId); });
    for (const id of [RETRY, BOOT, RENAMED]) for (const [n, p] of GRAM_ROWS) await save(id, `${id}-${n}`, p);
    await sweep.restampConvertedAtBoot();
  });
  afterEach(() => { setDefaultUcumTableLoader(schema.defaultUcumTable); mock.timers.reset(); });
  after(async () => { await door?.close(); await embedder?.close(); });

  it('a space created with a quantity mark answers quantity reads at once, with no sweep started by hand', async () => {
    const made = await door.call('save_space', { id: 'q996fresh', label: 'fresh', meta: META });
    assert.ok(!made.result.isError, made.text.slice(0, 300));
    await save('q996fresh', 'fresh-600g', { weight: 600, 'weight@unit': 'g' });
    await save('q996fresh', 'fresh-400g', { weight: 400, 'weight@unit': 'g' });
    const answer = await heavy('q996fresh');
    assert.deepEqual(answer, { status: 200, names: ['fresh-600g'] }, `a created space answered ${JSON.stringify(answer)}`);
  });

  it('boot and restore register the pass they run: a reader waits for it and a second call joins it', async () => {
    await makeOwed(BOOT);
    const booting = sweep.restampConvertedAtBoot();
    const state = sweep.convertedStateOf(BOOT);
    assert.ok(state.running, 'the boot pass of an owed space is not registered as running: a reader answers 503 at once');
    assert.equal(Object.is(sweep.restampConvertedIfStale(BOOT), state.running), true, 'a meta save started a second pass beside the boot\'s');
    await booting;
    assert.deepEqual(await heavy(BOOT), { status: 200, names: [`${BOOT}-600g`] });

    await makeOwed(BOOT);
    sweep.forgetConvertedKeys([BOOT]);
    const restored = sweep.convertedStateOf(BOOT);
    assert.ok(restored.running, 'the restore pass of a space is not registered as running');
    assert.equal(Object.is(sweep.restampConvertedIfStale(BOOT), restored.running), true, 'a sync cycle started a second pass beside the restore\'s');
    assert.equal((await restored.running).finished, true);
    assert.deepEqual(await heavy(BOOT), { status: 200, names: [`${BOOT}-600g`] });
  });

  it('a renamed space that was owed is restamped under its new id', async () => {
    await makeOwed(RENAMED);
    const renamed = await door.call('space_rename', { space: RENAMED, newId: RENAMED_TO });
    assert.ok(!renamed.result.isError, renamed.text.slice(0, 300));
    assert.deepEqual(await heavy(RENAMED_TO), { status: 200, names: [`${RENAMED}-600g`] }, 'the new id answered stale with nothing running');
  });

  it('a pass that fails is retried after 30 s, then 60 s, by itself; a read after the back-off finds it running and answers', async () => {
    await makeOwed(RETRY);
    // The retry timer is the module's own setTimeout; its clock is faked from before the failing pass, so no real half-minute is waited.
    mock.timers.enable({ apis: ['setTimeout'] });
    setDefaultUcumTableLoader(() => { throw new UcumTableRefused('The UCUM table is gone.'); });
    assert.equal((await sweep.restampConvertedIfStale(RETRY)).finished, false, 'a pass over a table that cannot load said it finished');
    setDefaultUcumTableLoader(schema.defaultUcumTable);
    assert.equal(sweep.convertedStateOf(RETRY).running, undefined, 'fixture: nothing runs now');
    mock.timers.tick(SECOND - 1);
    assert.equal(sweep.convertedStateOf(RETRY).running, undefined, 'the retry came before its 30 s back-off');
    // Failing again doubles the wait: the table is gone when the first retry fires.
    setDefaultUcumTableLoader(() => { throw new UcumTableRefused('The UCUM table is gone.'); });
    mock.timers.tick(1);
    assert.equal((await sweep.restampConvertedIfStale(RETRY)).finished, false, 'the first retry was not run');
    setDefaultUcumTableLoader(schema.defaultUcumTable);
    mock.timers.tick(2 * SECOND - 1);
    assert.equal(sweep.convertedStateOf(RETRY).running, undefined, 'the second retry came before its 60 s back-off');
    mock.timers.tick(1);
    const running = sweep.convertedStateOf(RETRY).running;
    assert.ok(running, 'a failed pass was not retried: the space stays owed until a meta save, a sync cycle or a restart');
    assert.equal((await running).finished, true);
    mock.timers.reset();
    assert.deepEqual(await heavy(RETRY), { status: 200, names: [`${RETRY}-600g`] });
  });
});
