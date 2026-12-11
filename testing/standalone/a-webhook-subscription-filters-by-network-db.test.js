/**
 * A webhook subscription can be limited to chosen networks beside its spaces, and each filter governs only the events that carry what it
 * filters on (Q-148, bundle-35 design questions 6, 8 and 9).
 *
 * ## What was true before
 *
 * A subscription had `spaces` and `events` only. Sync, member and vote events belong to a network and carry no space, so a subscription
 * limited to spaces got none of them, and an operator watching one network got every network's alerts or none. Space ids were stored as
 * given: a subscription to a space that does not exist was taken and never delivered.
 *
 * ## What holds now
 *
 * - **The match** (the real dispatcher, a real subscription in the harness database, only the socket faked): `spaces` checks an event that
 *   carries a space, `networks` checks an event that carries a network (any of a file conflict's networks), an event carrying both must
 *   pass both, and one carrying neither (`test.ping`) passes every subscription. Empty lists mean all. A space-only subscription gets
 *   every network event; a network-only one gets every record event.
 * - **REST** (the real application over a socket): create, update and read carry `networks`; a stored row without the field reads `[]`;
 *   an unknown network id and an unknown space id are refused with one answer shape (`{ error, issues }`, the path naming the field and
 *   index); an id the subscription already holds (a network this instance has left) stays stored and reads back.
 * - **Rows**: the delivery and the retry row of a network event carry `networkId` and no `spaceId` (production's delivery, to a host
 *   that never resolves).
 * - **Rights**: the routes stay instance-admin with MFA: a token that is no admin is refused, and with MFA enabled a request without a
 *   code is refused `MFA_REQUIRED`.
 *
 * ## Seen red
 *
 * On e0adb435c the network-only subscription takes another network's events, the space-only one takes no network event, `networks` is
 * neither stored nor read, and unknown ids are stored. The rows and rights cases are green there: slice 1 built the rows' `networkId`,
 * and the rights are today's, held so the change cannot move them.
 *
 * Run: node --test testing/standalone/a-webhook-subscription-filters-by-network-db.test.js
 * (requires a prior server build and the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { removeInstanceDir } from './_vote-round-instance.mjs';
import { listenApp } from '../_shared/in-process-app.mjs';
import { waitFor } from '../_shared/wait-for.mjs';
import { armedRetryWorker } from './_retry-poll-rig.mjs';
import { M1, tempInstance, networkOf, boot, databaseTakesCollections } from './_round-open-fixtures.mjs';

const dir = tempInstance('ythril-q148-filter-');
const skip = await mongoSkipReason();
const NET1 = { id: 'net-1', label: 'Net net-1' };
const NET2 = { id: 'net-2', label: 'Net net-2' };
const SINK = 'https://sink-q148.ythril-test.invalid/hook';

describe('a webhook subscription filters by network beside its spaces', { skip }, () => {
  let mongo, server, dispatcher, store, tokens, totp, key;
  before(async () => {
    mongo = await openTestMongo('q148_filter');
    await databaseTakesCollections(mongo);
    await boot(dir, { networks: [networkOf('club', [M1], { id: NET1.id }), networkOf('club', [M1], { id: NET2.id })], spaces: ['notes'] });
    dispatcher = await import('../../server/dist/webhooks/dispatcher.js');
    store = await import('../../server/dist/webhooks/store.js');
    tokens = await import('../../server/dist/auth/tokens.js');
    totp = await import('../../server/dist/auth/totp.js');
    key = (await tokens.createToken({ name: 'q148-admin', admin: true })).plaintext;
    server = await listenApp();
  });
  after(async () => {
    dispatcher?.setFirstDeliveryDepsForTest(null);
    totp?.disableMfa();
    await server?.close();
    await closeTestMongo();
    removeInstanceDir(dir);
  });

  const call = async (method, path, body, { auth = key, code } = {}) => {
    const r = await fetch(`${server.url}/api/admin/webhooks${path}`, {
      method,
      headers: { Authorization: `Bearer ${auth}`, 'Content-Type': 'application/json', ...(code ? { 'x-totp-code': code } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await r.text();
    let parsed; try { parsed = JSON.parse(text); } catch { parsed = { raw: text }; }
    return { status: r.status, body: parsed };
  };
  const clearSubscriptions = async () => { for (const s of await store.listWebhooks()) await store.deleteWebhook(s.id); };

  it('each filter governs the events that carry what it filters on; both must pass; neither passes; empty means all', async () => {
    await clearSubscriptions();
    const mk = async (tag, extra) => (await store.createWebhook({ url: `${SINK}?s=${tag}`, secret: `${tag}-secret-123`, ...extra })).id;
    const subs = {
      all: await mk('all', {}),
      net1: await mk('net1', { networks: [NET1.id] }),
      space: await mk('space', { spaces: ['notes'] }),
      both: await mk('both', { spaces: ['notes'], networks: [NET1.id] }),
    };
    const nameOf = Object.fromEntries(Object.entries(subs).map(([k, v]) => [v, k]));
    const got = [];
    dispatcher.setFirstDeliveryDepsForTest({
      async deliver(s, body, event, spaceId, deliveryId) {
        got.push({ sub: nameOf[s.id], tag: JSON.parse(body).entry?.tag });
        return { id: deliveryId, webhookId: s.id, event, timestamp: new Date().toISOString(), responseStatus: 204, latencyMs: 1, success: true };
      },
    });
    try {
      const net = (tag, network) => dispatcher.emitNetworkWebhookEvent({ event: 'sync.cycle.completed', network, entry: { tag } });
      const rec = (tag, spaceId) => dispatcher.emitWebhookEvent({ event: 'fact.created', spaceId, entry: { tag } });
      const note = (tag, spaceId, network) => dispatcher.emitWebhookEvent({ event: 'change_note.received', spaceId, network, entry: { tag } });
      const conflict = (tag, networks) => dispatcher.emitNetworkWebhookEvent({ event: 'sync.file_conflict.created', spaceId: 'notes', networks, entry: { tag } });
      net('n1', NET1); net('n2', NET2);
      rec('r1', 'notes'); rec('r2', 'general');
      note('c1', 'notes', NET1); note('c2', 'notes', NET2); note('c3', 'general', NET1);
      conflict('f1', [NET2, NET1]); conflict('f2', [NET2]);
      rec('settle', 'notes');
      await waitFor(() => got.filter(g => g.tag === 'settle').length === 4, 15_000, 10,
        () => `the settle event reached ${got.filter(g => g.tag === 'settle').map(g => g.sub).join(', ') || 'none'} of the four`, { what: 'settle' });
      const reached = (tag) => got.filter(g => g.tag === tag).map(g => g.sub).sort();
      const expected = {
        n1: ['all', 'both', 'net1', 'space'], // a network event: the space filter does not govern it
        n2: ['all', 'space'],
        r1: ['all', 'both', 'net1', 'space'], // a record event: the network filter does not govern it
        r2: ['all', 'net1'],
        c1: ['all', 'both', 'net1', 'space'], // both carried: both must pass
        c2: ['all', 'space'],
        c3: ['all', 'net1'],
        f1: ['all', 'both', 'net1', 'space'], // any of a file conflict's networks
        f2: ['all', 'space'],
      };
      assert.deepEqual(Object.fromEntries(Object.keys(expected).map(t => [t, reached(t)])), expected, 'which subscriptions each event reached');
      const ping = (await store.getMatchingWebhooks('test.ping', undefined, [])).map(s => nameOf[s.id]).sort();
      assert.deepEqual(ping, ['all', 'both', 'net1', 'space'], 'an event carrying neither a space nor a network passes every subscription');
    } finally {
      dispatcher.setFirstDeliveryDepsForTest(null);
    }
  });

  it('create, update and read carry networks; a stored row without the field reads an empty list', async () => {
    await clearSubscriptions();
    const c = await call('POST', '/', { url: SINK, secret: 'whsec_q148_round', spaces: ['notes'], networks: [NET1.id] });
    assert.equal(c.status, 201, `create: ${JSON.stringify(c.body)}`);
    assert.deepEqual(c.body.networks, [NET1.id], 'the created subscription does not carry its networks');
    const id = c.body.id;
    const r = await call('GET', `/${id}`);
    assert.deepEqual([r.body.spaces, r.body.networks], [['notes'], [NET1.id]], 'the read does not carry the networks it was created with');
    const list = await call('GET', '/');
    assert.deepEqual(list.body.webhooks.find(w => w.id === id)?.networks, [NET1.id], 'the list does not carry networks');
    const u = await call('PATCH', `/${id}`, { networks: [NET2.id] });
    assert.equal(u.status, 200, `update: ${JSON.stringify(u.body)}`);
    assert.deepEqual(u.body.networks, [NET2.id], 'the update answer does not carry the new networks');
    const r2 = await call('GET', `/${id}`);
    assert.deepEqual([r2.body.spaces, r2.body.networks], [['notes'], [NET2.id]], 'the update did not store the networks, or touched the spaces');
    const u2 = await call('PATCH', `/${id}`, { enabled: true });
    assert.deepEqual(u2.body.networks, [NET2.id], 'an update without networks changed them');

    const legacy = (await store.createWebhook({ url: `${SINK}?legacy`, secret: 'legacy-secret-123' })).id;
    await mongo.col('_webhooks').updateOne({ id: legacy }, { $unset: { networks: '' } });
    await store.updateWebhook(legacy, { enabled: true }); // drops this process's copy, so the read is of the row as stored
    const l = await call('GET', `/${legacy}`);
    assert.deepEqual(l.body.networks, [], 'a row stored before networks existed does not read as every network');
  });

  it('an unknown network id and an unknown space id are refused alike, on create and on update, and nothing is stored', async () => {
    await clearSubscriptions();
    const net = await call('POST', '/', { url: SINK, secret: 'whsec_q148_unknown', networks: [NET1.id, 'net-nope'] });
    const space = await call('POST', '/', { url: SINK, secret: 'whsec_q148_unknown', spaces: ['notes', 'nope-space'] });
    assert.deepEqual([net.status, space.status], [400, 400], `unknown ids: network ${JSON.stringify(net.body)}, space ${JSON.stringify(space.body)}`);
    assert.deepEqual(Object.keys(net.body).sort(), Object.keys(space.body).sort(), 'the two refusals do not share one answer shape');
    assert.deepEqual(net.body.issues?.map(i => i.path), [['networks', '1']], 'the network refusal does not name the field and index');
    assert.deepEqual(space.body.issues?.map(i => i.path), [['spaces', '1']], 'the space refusal does not name the field and index');
    assert.match(net.body.error, /net-nope/, 'the network refusal does not name the id');
    assert.match(space.body.error, /nope-space/, 'the space refusal does not name the id');
    assert.deepEqual(await store.listWebhooks(), [], 'a refused create stored a subscription');

    const c = await call('POST', '/', { url: SINK, secret: 'whsec_q148_unknown', networks: [NET1.id] });
    assert.equal(c.status, 201, `create: ${JSON.stringify(c.body)}`);
    const pn = await call('PATCH', `/${c.body.id}`, { networks: ['net-nope'] });
    const ps = await call('PATCH', `/${c.body.id}`, { spaces: ['nope-space'] });
    assert.deepEqual([pn.status, ps.status], [400, 400], `unknown ids on update: ${JSON.stringify(pn.body)} ${JSON.stringify(ps.body)}`);
    assert.deepEqual(Object.keys(pn.body).sort(), Object.keys(net.body).sort(), 'the update refusal is not shaped like the create refusal');
    const r = await call('GET', `/${c.body.id}`);
    assert.deepEqual([r.body.spaces, r.body.networks], [[], [NET1.id]], 'a refused update changed the stored lists');
  });

  it('an id of a network this instance has left, already stored, stays, reads back and survives an edit that keeps it', async () => {
    await clearSubscriptions();
    const c = await call('POST', '/', { url: SINK, secret: 'whsec_q148_left', networks: [NET1.id] });
    const id = c.body.id;
    // A network left: its id is in the subscription and no longer in the config. The store is told directly, as the row would be.
    await store.updateWebhook(id, { networks: ['net-gone', NET1.id] });
    const r = await call('GET', `/${id}`);
    assert.deepEqual(r.body.networks, ['net-gone', NET1.id], 'the left network\'s id did not read back');
    const keep = await call('PATCH', `/${id}`, { networks: ['net-gone', NET1.id, NET2.id] });
    assert.equal(keep.status, 200, `an edit keeping the held id was refused: ${JSON.stringify(keep.body)}`);
    assert.deepEqual(keep.body.networks, ['net-gone', NET1.id, NET2.id]);
    const fresh = await call('POST', '/', { url: SINK, secret: 'whsec_q148_left', networks: ['net-gone'] });
    assert.equal(fresh.status, 400, 'a new subscription took an id this instance does not know and no subscription of it holds');
  });

  it('the delivery and the retry row of a network event name its network and no space', async () => {
    await clearSubscriptions();
    const id = (await store.createWebhook({ url: `${SINK}?rows`, secret: 'rows-secret-1234', networks: [NET1.id] })).id;
    dispatcher.emitNetworkWebhookEvent({ event: 'sync.cycle.failed', network: NET1, entry: { tag: 'rows' } });
    let delivery, retry;
    await waitFor(async () => {
      delivery = await mongo.col('_webhook_deliveries').findOne({ webhookId: id, event: 'sync.cycle.failed' });
      retry = await mongo.col('_webhook_retry_queue').findOne({ webhookId: id, event: 'sync.cycle.failed' });
      return Boolean(delivery && retry);
    }, 20_000, 100, () => `delivery row ${delivery ? 'written' : 'missing'}, retry row ${retry ? 'written' : 'missing'}`, { what: 'the rows' });
    assert.deepEqual([delivery.networkId, 'spaceId' in delivery], [NET1.id, false], `the delivery row: ${JSON.stringify(delivery)}`);
    assert.deepEqual([retry.networkId, 'spaceId' in retry], [NET1.id, false], `the retry row: ${JSON.stringify({ ...retry, body: undefined })}`);
    await store.deleteWebhook(id);
    await mongo.col('_webhook_retry_queue').deleteMany({ webhookId: id });
  });

  // ── Q-148 fix round 2: a retry, a conflict without networks, a repeated id, a long id ───────────────────────────────────────────────

  it('a retry is delivered only while the subscription\'s current filter still takes its event', async () => {
    await clearSubscriptions();
    await mongo.col('_webhook_retry_queue').deleteMany({});
    const mk = async (tag, extra) => (await store.createWebhook({ url: `${SINK}?r=${tag}`, secret: `${tag}-secret-123`, ...extra })).id;
    const subs = { narrowed: await mk('narrowed', { networks: [NET1.id] }), kept: await mk('kept', { networks: [NET1.id] }),
      conflictKept: await mk('ck', { networks: [NET2.id] }), conflictNarrowed: await mk('cn', { networks: [NET2.id] }) };
    const nameOf = Object.fromEntries(Object.entries(subs).map(([k, v]) => [v, k]));
    // Every first delivery fails, so each event leaves a retry row for each subscription that took it.
    dispatcher.setFirstDeliveryDepsForTest({
      async deliver(s, _body, event, spaceId, deliveryId) {
        return { id: deliveryId, webhookId: s.id, event, timestamp: new Date().toISOString(), responseStatus: 500, latencyMs: 1, success: false, error: 'HTTP 500' };
      },
    });
    try {
      dispatcher.emitNetworkWebhookEvent({ event: 'sync.cycle.failed', network: NET1, entry: { tag: 'cycle' } });
      dispatcher.emitNetworkWebhookEvent({ event: 'sync.file_conflict.created', spaceId: 'notes', networks: [NET1, NET2], entry: { tag: 'conflict' } });
      await waitFor(async () => {
        await dispatcher.settledRetryWrites();
        return (await mongo.col('_webhook_retry_queue').countDocuments({})) === 6;
      }, 15_000, 20, 'the six retry rows were not written', { what: 'the retry rows' });
      // The operator narrows two of the subscriptions while the retries wait.
      await store.updateWebhook(subs.narrowed, { networks: [NET2.id] });
      await store.updateWebhook(subs.conflictNarrowed, { networks: ['net-elsewhere'] });
      const delivered = [];
      const deps = {
        ...dispatcher.productionRetryPollDeps(),
        dueJobs: async () => mongo.col('_webhook_retry_queue').find({}).toArray(),
        deliver: async (s, job) => { delivered.push(`${nameOf[s.id]}:${JSON.parse(job.body).entry.tag}`); return { id: job.deliveryId, webhookId: s.id, event: job.event, timestamp: new Date().toISOString(), responseStatus: 204, latencyMs: 1, success: true }; },
      };
      const before = dispatcher.webhookRetriesDroppedCounts().filtered;
      assert.equal(typeof before, 'number', 'the drop counter has no reason for a retry the filter refuses');
      const state = {};
      const { worker, fire } = armedRetryWorker(dispatcher, deps, state);
      worker.job.start();
      await fire();
      // The wait includes the drop count: a refused retry's row can be gone before its drop is counted, so an empty queue
      // alone let the count be read one short (Full run 48731299433: 1 !== 2, with both drops logged).
      await waitFor(async () => (await mongo.col('_webhook_retry_queue').countDocuments({})) === 0 && delivered.length >= 4
        && dispatcher.webhookRetriesDroppedCounts().filtered - before >= 2, 15_000, 20,
        () => `delivered ${JSON.stringify(delivered)}, dropped by the filter ${dispatcher.webhookRetriesDroppedCounts().filtered - before}`, { what: 'the retries' });
      assert.deepEqual(delivered.sort(), ['conflictKept:conflict', 'kept:conflict', 'kept:cycle', 'narrowed:conflict'],
        'which retries were delivered: one the subscription\'s narrowed filter refuses was sent, or one it still takes was not');
      assert.equal(dispatcher.webhookRetriesDroppedCounts().filtered - before, 2, 'the two refused retries were not counted as dropped by the filter');
      worker.job.stop();
    } finally {
      dispatcher.setFirstDeliveryDepsForTest(null);
      await mongo.col('_webhook_retry_queue').deleteMany({});
    }
  });

  it('a file conflict whose networks come out empty reaches no subscription limited to networks, and every other one', async () => {
    await clearSubscriptions();
    const mk = async (tag, extra) => (await store.createWebhook({ url: `${SINK}?e=${tag}`, secret: `${tag}-secret-123`, ...extra })).id;
    const subs = { all: await mk('all', {}), net: await mk('net', { networks: [NET1.id] }), space: await mk('space', { spaces: ['notes'] }), both: await mk('both', { spaces: ['notes'], networks: [NET1.id] }) };
    const nameOf = Object.fromEntries(Object.entries(subs).map(([k, v]) => [v, k]));
    const got = [];
    dispatcher.setFirstDeliveryDepsForTest({
      async deliver(s, body, event, spaceId, deliveryId) {
        got.push({ sub: nameOf[s.id], tag: JSON.parse(body).entry?.tag });
        return { id: deliveryId, webhookId: s.id, event, timestamp: new Date().toISOString(), responseStatus: 204, latencyMs: 1, success: true };
      },
    });
    try {
      dispatcher.emitNetworkWebhookEvent({ event: 'sync.file_conflict.created', spaceId: 'notes', networks: [], entry: { tag: 'orphan' } });
      dispatcher.emitWebhookEvent({ event: 'fact.created', spaceId: 'notes', entry: { tag: 'settle' } });
      await waitFor(() => got.filter(g => g.tag === 'settle').length === 4, 15_000, 10, () => `settled for ${got.filter(g => g.tag === 'settle').map(g => g.sub)}`, { what: 'settle' });
      assert.deepEqual(got.filter(g => g.tag === 'orphan').map(g => g.sub).sort(), ['all', 'space'],
        'a conflict that belongs to no network reached a subscription limited to networks');
    } finally {
      dispatcher.setFirstDeliveryDepsForTest(null);
    }
  });

  it('a repeated id is refused like an unknown one, in spaces and in networks, on create and on update', async () => {
    await clearSubscriptions();
    const net = await call('POST', '/', { url: SINK, secret: 'whsec_q148_dup', networks: [NET1.id, NET2.id, NET1.id] });
    const space = await call('POST', '/', { url: SINK, secret: 'whsec_q148_dup', spaces: ['notes', 'notes'] });
    assert.deepEqual([net.status, space.status], [400, 400], `repeated ids: network ${JSON.stringify(net.body)}, space ${JSON.stringify(space.body)}`);
    assert.deepEqual(Object.keys(net.body).sort(), Object.keys(space.body).sort(), 'the two refusals do not share one answer shape');
    assert.deepEqual(net.body.issues?.map(i => i.path), [['networks', '2']], 'the refusal does not name the field and the index of the repeat');
    assert.deepEqual(space.body.issues?.map(i => i.path), [['spaces', '1']]);
    assert.match(net.body.error, /net-1/, 'the refusal does not name the id');
    assert.deepEqual(await store.listWebhooks(), [], 'a refused create stored a subscription');
    const c = await call('POST', '/', { url: SINK, secret: 'whsec_q148_dup', networks: [NET1.id] });
    const pn = await call('PATCH', `/${c.body.id}`, { networks: [NET2.id, NET2.id] });
    const ps = await call('PATCH', `/${c.body.id}`, { spaces: ['notes', 'general', 'notes'] });
    assert.deepEqual([pn.status, ps.status], [400, 400], `repeated ids on update: ${JSON.stringify(pn.body)} ${JSON.stringify(ps.body)}`);
    assert.deepEqual((await call('GET', `/${c.body.id}`)).body.networks, [NET1.id], 'a refused update changed the stored list');
  });

  it('a subscription an older release stored with a repeated id can be saved by an edit that resends its list: the repeat is dropped, not refused', async () => {
    await clearSubscriptions();
    const id = (await store.createWebhook({ url: SINK, secret: 'whsec_q148_stored_dup', spaces: ['notes'], networks: [NET1.id] })).id;
    // What an older release could store: the list as the caller sent it, a repeat included. The store is told directly, as the row would be.
    await store.updateWebhook(id, { spaces: ['notes', 'notes'], networks: [NET1.id, NET2.id, NET1.id] });
    const resend = await call('PATCH', `/${id}`, { spaces: ['notes', 'notes'], networks: [NET1.id, NET2.id, NET1.id], enabled: true });
    assert.equal(resend.status, 200, `an edit resending the stored list, repeats included, was refused: ${JSON.stringify(resend.body)}`);
    assert.deepEqual([resend.body.spaces, resend.body.networks], [['notes'], [NET1.id, NET2.id]], 'the repeats were stored again');
    assert.deepEqual([(await call('GET', `/${id}`)).body.spaces, (await call('GET', `/${id}`)).body.networks], [['notes'], [NET1.id, NET2.id]]);
    // A repeat of an id the subscription does not hold is still the caller's mistake.
    const fresh = await call('PATCH', `/${id}`, { spaces: ['general', 'general'] });
    assert.equal(fresh.status, 400, `a repeat of an id the subscription never held was accepted: ${JSON.stringify(fresh.body)}`);
  });

  it('an unknown id is escaped once and cut once: its omitted count is the real one', async () => {
    await clearSubscriptions();
    const id = `${'x'.repeat(5_000)}\nline two`;
    const r = await call('POST', '/', { url: SINK, secret: 'whsec_q148_long', spaces: [id] });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.error.includes('\n'), false, 'a line break reached the refusal');
    const message = `${id} is not a space this instance knows`;
    const omitted = Number(/\(\+(\d+) chars\)/.exec(r.body.error)?.[1]);
    // The refusal says it as every refusal does: the sentence cut at 256 characters, with the count of what the cut left out.
    assert.equal(omitted, message.length - 256, `the omitted count is not the sentence's: ${r.body.error.slice(-40)}`);
  });

  it('the routes stay instance-admin with MFA: no admin is refused, and with MFA on a request without a code is refused', async () => {
    const plain = (await tokens.createToken({ name: 'q148-reader', admin: false })).plaintext;
    const noAdmin = await call('GET', '/', undefined, { auth: plain });
    assert.equal(noAdmin.status, 403, `a token that is no admin read the subscriptions: ${JSON.stringify(noAdmin.body)}`);
    totp.enableMfa('Ythril', 'admin');
    try {
      const get = await call('GET', '/');
      const post = await call('POST', '/', { url: SINK, secret: 'whsec_q148_mfa', networks: [NET1.id] });
      assert.deepEqual([get.status, get.body.error, post.status, post.body.error], [403, 'MFA_REQUIRED', 403, 'MFA_REQUIRED'],
        'with MFA enabled a request without a code passed');
    } finally {
      totp.disableMfa();
    }
  });
});
