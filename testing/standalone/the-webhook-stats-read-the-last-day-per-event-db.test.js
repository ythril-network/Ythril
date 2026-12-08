/**
 * `GET /api/admin/webhooks/stats` answers, per subscription, the last 24 hours of delivery attempts grouped by event, and the
 * subscription's latest attempt (Q-149, bundle-35 design question 7).
 *
 * ## What was true before
 *
 * The Settings page could not colour an event of a subscription by how it fares: `GET /:id/deliveries` is one subscription's newest
 * 100 attempts, so a busy subscription's figures were wrong and the page would ask once per row. Nothing grouped attempts by event.
 *
 * ## What holds now
 *
 * - **The window counts only**: an attempt older than 24 hours is not counted in `sent` or `failed`; one inside is.
 * - **Per event**: `sent` counts the attempts of the event in the window, `failed` the failed ones.
 * - **The latest attempt decides, however old**: an event whose latest attempt failed reads `lastSuccess: false` even after earlier
 *   successes, and still does when that attempt is older than the window (a failing subscription is sent no real delivery, so its last
 *   failure leaves the window and the slot must not turn green with it); one whose latest attempt succeeded after failures reads
 *   `lastSuccess: true`. An event whose attempts are all older than the window is listed with `sent: 0, failed: 0` and its latest.
 * - **Per subscription**: `lastAt`, `lastStatus` and `lastSuccess` are its latest attempt still retained, also when that is older than the
 *   window (the page's Last delivery column), and nothing of another subscription is mixed in.
 * - **Rights**: the route stays instance-admin with MFA, like its siblings: a token that is no admin is refused, and with MFA enabled a
 *   request without a code is refused `MFA_REQUIRED`.
 *
 * The real application over a socket, real subscriptions and real delivery rows in the harness database (`recordDelivery`, the
 * dispatcher's own writer); nothing is faked.
 *
 * Run: node --test testing/standalone/the-webhook-stats-read-the-last-day-per-event-db.test.js
 * (requires a prior server build and the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { removeInstanceDir } from './_vote-round-instance.mjs';
import { listenApp } from '../_shared/in-process-app.mjs';
import { tempInstance, boot, databaseTakesCollections } from './_round-open-fixtures.mjs';

const dir = tempInstance('ythril-q149-stats-');
const skip = await mongoSkipReason();
const HOUR_MS = 60 * 60 * 1000;
const SINK = 'https://sink-q149.ythril-test.invalid/hook';

describe('the webhook stats read the last day of attempts per event', { skip }, () => {
  let mongo, server, store, tokens, totp, key;
  let busy, quiet, other, stale;
  let seq = 0;
  const ago = (hours) => new Date(Date.now() - hours * HOUR_MS).toISOString();
  /** One delivery attempt of `event` to `webhookId`, `hours` ago, through the dispatcher's own writer. */
  const attempt = (webhookId, event, hours, ok) => store.recordDelivery({
    id: `q149-${++seq}`, webhookId, event, spaceId: 'notes', timestamp: ago(hours),
    responseStatus: ok ? 200 : 502, latencyMs: 5, success: ok, ...(ok ? {} : { error: 'Bad Gateway' }),
  });

  before(async () => {
    mongo = await openTestMongo('q149_stats');
    await databaseTakesCollections(mongo);
    await boot(dir, { spaces: ['notes'] });
    store = await import('../../server/dist/webhooks/store.js');
    tokens = await import('../../server/dist/auth/tokens.js');
    totp = await import('../../server/dist/auth/totp.js');
    key = (await tokens.createToken({ name: 'q149-admin', admin: true })).plaintext;
    server = await listenApp();
    busy = (await store.createWebhook({ url: SINK, secret: 'whsec_q149_busy', events: ['fact.created', 'entity.created', 'edge.created'] })).id;
    quiet = (await store.createWebhook({ url: SINK, secret: 'whsec_q149_quiet', events: [] })).id;
    other = (await store.createWebhook({ url: SINK, secret: 'whsec_q149_other', events: [] })).id;
    stale = (await store.createWebhook({ url: SINK, secret: 'whsec_q149_stale', events: [] })).id;
    // fact.created: two successes, then the latest fails; and one failure 30 hours ago that the window drops.
    await attempt(busy, 'fact.created', 30, false);
    await attempt(busy, 'fact.created', 5, true);
    await attempt(busy, 'fact.created', 3, true);
    await attempt(busy, 'fact.created', 1, false);
    // entity.created: two failures, then the latest succeeds.
    await attempt(busy, 'entity.created', 6, false);
    await attempt(busy, 'entity.created', 4, false);
    await attempt(busy, 'entity.created', 2, true);
    // edge.created: only an attempt 25 hours ago, outside the window.
    await attempt(busy, 'edge.created', 25, true);
    // The quiet subscription's only attempt is three days old.
    await attempt(quiet, 'fact.created', 72, true);
    // A failing subscription is sent nothing real: its last failures are older than the window.
    await attempt(stale, 'fact.created', 50, true);
    await attempt(stale, 'fact.created', 25, false);
    await attempt(stale, 'entity.created', 40, false);
    await attempt(stale, 'entity.created', 30, true);
    await attempt(stale, 'edge.created', 29 * 24, false);
    // Another subscription's recent failures must not reach the busy one.
    await attempt(other, 'fact.created', 0.5, false);
    await attempt(other, 'entity.created', 0.5, false);
  });
  after(async () => {
    totp?.disableMfa();
    await server?.close();
    await closeTestMongo();
    removeInstanceDir(dir);
  });

  const stats = async ({ auth = key } = {}) => {
    const r = await fetch(`${server.url}/api/admin/webhooks/stats`, { headers: { Authorization: `Bearer ${auth}` } });
    const text = await r.text();
    let body; try { body = JSON.parse(text); } catch { body = { raw: text }; }
    return { status: r.status, body };
  };
  const hookOf = (body, id) => (Array.isArray(body.webhooks) ? body.webhooks : []).find(w => w.id === id);
  const eventOf = (hook, event) => (hook?.events ?? []).find(e => e.event === event);

  it('drops attempts older than 24 hours and counts per event inside the window', async () => {
    const r = await stats();
    assert.equal(r.status, 200, `the stats route answered ${r.status}: ${JSON.stringify(r.body)}`);
    const hook = hookOf(r.body, busy);
    assert.ok(hook, `no stats for the busy subscription: ${JSON.stringify(r.body)}`);
    const fact = eventOf(hook, 'fact.created');
    assert.deepEqual([fact?.sent, fact?.failed], [3, 1], `fact.created counted the 30-hour-old failure or missed one: ${JSON.stringify(fact)}`);
    const entity = eventOf(hook, 'entity.created');
    assert.deepEqual([entity?.sent, entity?.failed], [3, 2], `entity.created miscounted: ${JSON.stringify(entity)}`);
    const edge = eventOf(hook, 'edge.created');
    assert.deepEqual([edge?.sent, edge?.failed], [0, 0], `an event whose only attempt is 25 hours old is counted in the window, or is not listed: ${JSON.stringify(edge)}`);
  });

  it('reads an event failed from its latest attempt even when that attempt is older than the window, and good after a later success', async () => {
    const hook = hookOf((await stats()).body, stale);
    assert.ok(hook, 'no stats for the stale subscription');
    const fact = eventOf(hook, 'fact.created');
    assert.deepEqual([fact?.sent, fact?.failed, fact?.lastSuccess, fact?.lastStatus], [0, 0, false, 502], `fact.created's failure 25 hours ago does not read failed: ${JSON.stringify(fact)}`);
    const entity = eventOf(hook, 'entity.created');
    assert.deepEqual([entity?.sent, entity?.lastSuccess], [0, true], `entity.created's success after a failure reads failed: ${JSON.stringify(entity)}`);
    const edge = eventOf(hook, 'edge.created');
    assert.deepEqual([edge?.sent, edge?.lastSuccess], [0, false], `a failure 29 days ago, still retained, does not read failed: ${JSON.stringify(edge)}`);
    assert.ok(Date.parse(fact.lastAt) < Date.parse(ago(24)), `fact.created's lastAt is not the attempt 25 hours ago: ${fact.lastAt}`);
  });

  it('reads an event failed when its latest attempt failed after successes, and good when its latest succeeded after failures', async () => {
    const hook = hookOf((await stats()).body, busy);
    const fact = eventOf(hook, 'fact.created');
    assert.deepEqual([fact?.lastSuccess, fact?.lastStatus], [false, 502], `fact.created's latest attempt failed: ${JSON.stringify(fact)}`);
    const entity = eventOf(hook, 'entity.created');
    assert.deepEqual([entity?.lastSuccess, entity?.lastStatus], [true, 200], `entity.created's latest attempt succeeded: ${JSON.stringify(entity)}`);
    assert.ok(Date.parse(entity.lastAt) > Date.parse(ago(2.5)) && Date.parse(entity.lastAt) < Date.parse(ago(1.5)),
      `entity.created's lastAt is not its latest attempt (2 hours ago): ${entity.lastAt}`);
  });

  it('gives each subscription its latest retained attempt, older than the window too, and mixes in no other subscription', async () => {
    const body = (await stats()).body;
    const hook = hookOf(body, busy);
    assert.ok(hook, `no stats for the busy subscription: ${JSON.stringify(body)}`);
    assert.deepEqual([hook.lastStatus, hook.lastSuccess], [502, false], `the busy subscription's latest attempt (fact.created, 1 h ago) failed: ${JSON.stringify(hook)}`);
    assert.ok(Date.parse(hook.lastAt) > Date.parse(ago(1.5)), `the busy subscription's lastAt is another subscription's or an older attempt: ${hook.lastAt}`);
    const q = hookOf(body, quiet);
    assert.ok(q, 'a subscription with no attempt in the window is missing from the stats');
    assert.deepEqual(q.events.map(e => [e.event, e.sent, e.failed]), [['fact.created', 0, 0]], `the quiet subscription's three-day-old attempt is counted in the window, or its event is not listed: ${JSON.stringify(q)}`);
    assert.equal(q.lastStatus, 200, `the quiet subscription's last delivery is not its three-day-old attempt: ${JSON.stringify(q)}`);
    assert.ok(Date.parse(q.lastAt) < Date.parse(ago(71)), `the quiet subscription's lastAt is not three days ago: ${q.lastAt}`);
    assert.deepEqual(hookOf(body, other)?.events?.map(e => e.event).sort(), ['entity.created', 'fact.created'], 'the other subscription lost its own attempts');
  });

  it('reads each event\'s latest attempt from one key per event: 300 retained attempts older than the window are not read', async () => {
    const bulk = (await store.createWebhook({ url: SINK, secret: 'whsec_q149_bulk', events: [] })).id;
    for (const event of ['fact.created', 'entity.created', 'edge.created']) {
      for (let i = 0; i < 100; i++) await attempt(bulk, event, 48 + i / 10, i % 2 === 0);
    }
    await store.initWebhookDeliveryIndexes();
    const proto = Object.getPrototypeOf(mongo.col('_webhook_deliveries'));
    const original = proto.aggregate;
    const cursors = [];
    proto.aggregate = function (...args) { const c = original.apply(this, args); if (this.collectionName === '_webhook_deliveries') cursors.push(c); return c; };
    let figures;
    try { figures = await store.webhookDeliveryStats([bulk]); } finally { proto.aggregate = original; }
    assert.deepEqual(figures[0].events.map(e => [e.event, e.sent]), [['edge.created', 0], ['entity.created', 0], ['fact.created', 0]], `the figures of the bulk subscription: ${JSON.stringify(figures)}`);
    assert.ok(cursors.length >= 2, `the stats made ${cursors.length} aggregates of the deliveries: the spy saw none of them`);
    const stages = []; const examined = [];
    const walk = (n) => {
      if (!n || typeof n !== 'object') return;
      if (typeof n.stage === 'string') stages.push(n.stage);
      if (typeof n.totalDocsExamined === 'number') examined.push(n.totalDocsExamined);
      for (const v of Object.values(n)) { if (Array.isArray(v)) v.forEach(walk); else walk(v); }
    };
    for (const c of cursors) walk(await c.clone().explain('executionStats'));
    assert.ok(stages.includes('DISTINCT_SCAN'), `no read of the stats is a DISTINCT_SCAN on the event index: ${[...new Set(stages)].join(', ')}`);
    assert.ok(Math.max(...examined) <= 10, `a read of the stats examined ${Math.max(...examined)} documents of the 300 retained for 3 events: it is not bounded by the events`);
  });

  it('stays instance-admin with MFA: no admin is refused, and with MFA on a request without a code is refused', async () => {
    const plain = (await tokens.createToken({ name: 'q149-reader', admin: false })).plaintext;
    const noAdmin = await stats({ auth: plain });
    assert.equal(noAdmin.status, 403, `a token that is no admin read the stats: ${JSON.stringify(noAdmin.body)}`);
    totp.enableMfa('Ythril', 'admin');
    try {
      const r = await stats();
      assert.deepEqual([r.status, r.body.error], [403, 'MFA_REQUIRED'], `with MFA enabled a request without a code read the stats: ${JSON.stringify(r.body)}`);
    } finally {
      totp.disableMfa();
    }
  });
});
