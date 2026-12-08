/**
 * Integration tests: Webhook subscription API + real dispatch path (S8.4)
 *
 * The former standalone `webhooks.test.js` re-implemented the dispatcher's URL
 * validation, HMAC, and subscription-matching logic and asserted against those
 * copies — so it would pass even if the real code broke. These tests drive the
 * REAL compiled path through the admin API:
 *   - URL validation (https-only, SSRF-safe) and secret/event validation live
 *     in the CreateBody schema (server/src/api/webhooks.ts).
 *   - Subscription matching (space + event filters) lives in the store's
 *     getMatchingWebhooks, exercised by a real brain mutation that fires
 *     emitWebhookEvent.
 *   - Delivery + HMAC signing + delivery-logging run in the dispatcher; we
 *     observe the recorded delivery via GET /:id/deliveries.
 *
 * True HTTP receipt is NOT assertable in the test stack: webhook delivery uses
 * ssrfSafeFetch, which refuses private/loopback targets, so a host/container
 * listener can never be reached. The webhooks therefore point at an
 * unresolvable public-form host (`*.invalid`) — creation passes the SSRF shape
 * check, and delivery fails fast at DNS, leaving a RECORDED delivery that
 * proves the emit→match→sign→deliver→log path ran.
 *
 * MFA note: requireAdminMfa only enforces a TOTP code when MFA is enabled on
 * the instance; the test stack has none, so the admin token passes through.
 *
 * Run: node --test testing/integration/webhooks.test.js
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'url';
import { INSTANCES, post, get, del, delWithBody, waitFor } from '../sync/helpers.js';
import { elapse } from '../_shared/sleep.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TOKEN_FILE = path.join(__dirname, '..', 'sync', 'configs', 'a', 'token.txt');

let token;
const RUN = Date.now();
const SINK = `https://sink-${RUN}.ythril-test.invalid/hook`; // public-form, never resolves

describe('Webhook admin API — validation', () => {
  before(() => {
    token = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
  });

  it('rejects a non-HTTPS URL (400)', async () => {
    const r = await post(INSTANCES.a, token, '/api/admin/webhooks', {
      url: 'http://example.com/hook', secret: 'whsec_12345678',
    });
    assert.equal(r.status, 400, `Expected 400, got ${r.status}: ${JSON.stringify(r.body)}`);
    assert.match(r.body.error ?? '', /HTTPS/i, `Error should mention HTTPS: ${r.body.error}`);
  });

  it('rejects a private / SSRF-unsafe URL (400)', async () => {
    const r = await post(INSTANCES.a, token, '/api/admin/webhooks', {
      url: 'https://127.0.0.1/hook', secret: 'whsec_12345678',
    });
    assert.equal(r.status, 400, `Expected 400, got ${r.status}: ${JSON.stringify(r.body)}`);
  });

  it('rejects a secret shorter than 8 chars (400)', async () => {
    const r = await post(INSTANCES.a, token, '/api/admin/webhooks', {
      url: SINK, secret: 'short',
    });
    assert.equal(r.status, 400, `Expected 400, got ${r.status}: ${JSON.stringify(r.body)}`);
  });

  it('rejects an unknown event type (400)', async () => {
    const r = await post(INSTANCES.a, token, '/api/admin/webhooks', {
      url: SINK, secret: 'whsec_12345678', events: ['fact.upserted'],
    });
    assert.equal(r.status, 400, `Expected 400, got ${r.status}: ${JSON.stringify(r.body)}`);
  });

  it('accepts a valid https public-form URL (201) and never leaks the secret', async () => {
    const r = await post(INSTANCES.a, token, '/api/admin/webhooks', {
      url: SINK, secret: 'whsec_valid_1234', events: ['fact.created'],
    });
    assert.equal(r.status, 201, `Expected 201, got ${r.status}: ${JSON.stringify(r.body)}`);
    assert.ok(r.body.id, 'created webhook must return an id');
    // The store strips the secret from responses (stripSecret) — the plaintext
    // must never round-trip back to the client.
    assert.ok(!r.body.secret || !String(r.body.secret).includes('whsec_valid'),
      `plaintext secret must not be returned: ${JSON.stringify(r.body.secret)}`);
    await del(INSTANCES.a, token, `/api/admin/webhooks/${r.body.id}`).catch(() => {});
  });
});

describe('Webhook dispatch — real match + sign + deliver + log', () => {
  let spaceX, spaceY;
  let hookMatch;   // subscribed to spaceX / fact.created
  let hookOther;   // subscribed to spaceX / entity.created (must NOT get fact.created)

  before(async () => {
    token = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
    spaceX = `wh-x-${RUN}`;
    spaceY = `wh-y-${RUN}`;
    for (const s of [spaceX, spaceY]) {
      const c = await post(INSTANCES.a, token, '/api/spaces', { id: s, label: `Webhook ${s}` });
      assert.equal(c.status, 201, `create space ${s}: ${JSON.stringify(c.body)}`);
    }

    const m = await post(INSTANCES.a, token, '/api/admin/webhooks', {
      url: `${SINK}?w=match`, secret: 'whsec_match_1234',
      spaces: [spaceX], events: ['fact.created'],
    });
    assert.equal(m.status, 201, `create match hook: ${JSON.stringify(m.body)}`);
    hookMatch = m.body.id;

    const o = await post(INSTANCES.a, token, '/api/admin/webhooks', {
      url: `${SINK}?w=other`, secret: 'whsec_other_1234',
      spaces: [spaceX], events: ['entity.created'],
    });
    assert.equal(o.status, 201, `create other hook: ${JSON.stringify(o.body)}`);
    hookOther = o.body.id;
  });

  after(async () => {
    for (const id of [hookMatch, hookOther]) {
      if (id) await del(INSTANCES.a, token, `/api/admin/webhooks/${id}`).catch(() => {});
    }
    for (const s of [spaceX, spaceY]) {
      await delWithBody(INSTANCES.a, token, `/api/spaces/${s}`, { confirm: true }).catch(() => {});
    }
  });

  it('a matching fact.created fires a real delivery that is recorded', async () => {
    const created = await post(INSTANCES.a, token, `/api/brain/spaces/${spaceX}/facts`, {
      fact: `webhook-match-${RUN}`, tags: ['wh'],
    });
    assert.equal(created.status, 201, `create fact: ${JSON.stringify(created.body)}`);

    // The dispatcher matched, signed, attempted delivery (DNS-fails on .invalid),
    // and recorded the attempt. Poll the delivery log for the fact.created row.
    let delivery;
    await waitFor(async () => {
      const r = await get(INSTANCES.a, token, `/api/admin/webhooks/${hookMatch}/deliveries`);
      delivery = r.body.deliveries?.find(d => d.event === 'fact.created');
      return Boolean(delivery);
    }, 20_000, 500, 'no fact.created delivery was recorded — emit/match/dispatch path did not run');

    assert.equal(delivery.webhookId, hookMatch, 'delivery is attributed to the matching webhook');
    assert.equal(delivery.spaceId, spaceX, 'delivery records the originating space');
    // Delivery to an unresolvable host must fail — proving a real network
    // attempt occurred (not a fabricated log row).
    assert.equal(delivery.success, false, 'delivery to *.invalid must fail');
    assert.ok(delivery.error, 'a failed delivery must record an error');
  });

  it('event-filter mismatch means NO fact.created delivery on the other hook', async () => {
    // hookOther is subscribed to entity.created only; the fact.created above
    // (same space) must not have matched it. getMatchingWebhooks is the real
    // filter under test.
    const r = await get(INSTANCES.a, token, `/api/admin/webhooks/${hookOther}/deliveries`);
    assert.equal(r.status, 200);
    const leaked = (r.body.deliveries ?? []).find(d => d.event === 'fact.created');
    assert.ok(!leaked, 'a webhook filtered to entity.created must not receive fact.created');
  });

  it('a REST entity create fires entity.created via the centralized upsertEntity emit', async () => {
    // hookOther is subscribed to entity.created in spaceX. Creating an entity must deliver —
    // proving emission now lives in the shared upsertEntity function (not the route).
    const created = await post(INSTANCES.a, token, `/api/brain/spaces/${spaceX}/entities`, {
      name: `wh-ent-${RUN}`, type: 'concept',
    });
    assert.equal(created.status, 201, `create entity: ${JSON.stringify(created.body)}`);

    let delivery;
    await waitFor(async () => {
      const r = await get(INSTANCES.a, token, `/api/admin/webhooks/${hookOther}/deliveries`);
      delivery = r.body.deliveries?.find(d => d.event === 'entity.created');
      return Boolean(delivery);
    }, 20_000, 500, 'no entity.created delivery — centralized upsertEntity emission did not run');
    assert.equal(delivery.spaceId, spaceX, 'entity.created delivery records the originating space');
  });

  it('the test-delivery endpoint records a test.ping attempt', async () => {
    const t = await post(INSTANCES.a, token, `/api/admin/webhooks/${hookMatch}/test`, {});
    assert.equal(t.status, 200, `test endpoint: ${JSON.stringify(t.body)}`);

    await waitFor(async () => {
      const r = await get(INSTANCES.a, token, `/api/admin/webhooks/${hookMatch}/deliveries`);
      return (r.body.deliveries ?? []).some(d => d.event === 'test.ping');
    }, 20_000, 500, 'the test endpoint never produced a test.ping delivery record');
  });

  it('a space-filter mismatch does not deliver (a fact in an unsubscribed space)', async () => {
    // The positive control: a hook that DOES match spaceY. One dispatch pass offers an event to every hook that
    // matches it (`_emitAsync`), so once this hook holds the spaceY delivery, the pass that would have leaked it to
    // the spaceX-scoped hook has run.
    const y = await post(INSTANCES.a, token, '/api/admin/webhooks', {
      url: `${SINK}?w=control-y`, secret: 'whsec_control_1234',
      spaces: [spaceY], events: ['fact.created'],
    });
    assert.equal(y.status, 201, `create control hook: ${JSON.stringify(y.body)}`);
    const hookY = y.body.id;
    try {
      const created = await post(INSTANCES.a, token, `/api/brain/spaces/${spaceY}/facts`, {
        fact: `webhook-nomatch-${RUN}`, tags: ['wh'],
      });
      assert.equal(created.status, 201);

      await waitFor(async () => {
        const r = await get(INSTANCES.a, token, `/api/admin/webhooks/${hookY}/deliveries`);
        return (r.body.deliveries ?? []).some(d => d.spaceId === spaceY && d.event === 'fact.created');
      }, 30_000, 100, 'the spaceY-scoped control hook never recorded the spaceY fact.created',
      { what: 'the control hook to record the spaceY delivery' });
      await elapse(500, 'absence window: after the control hook recorded the spaceY delivery, the same pass may not record one on the spaceX hook');

      const r = await get(INSTANCES.a, token, `/api/admin/webhooks/${hookMatch}/deliveries`);
      const leaked = (r.body.deliveries ?? []).find(d => d.spaceId === spaceY);
      assert.ok(!leaked, 'a webhook scoped to spaceX must not receive spaceY events');
    } finally {
      await del(INSTANCES.a, token, `/api/admin/webhooks/${hookY}`).catch(() => {});
    }
  });
});

describe('Webhook event catalogue and network events (Q-147)', () => {
  let hookSync;
  let networkId;

  before(async () => {
    token = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
  });

  after(async () => {
    if (hookSync) await del(INSTANCES.a, token, `/api/admin/webhooks/${hookSync}`).catch(() => {});
    if (networkId) await del(INSTANCES.a, token, `/api/networks/${networkId}`).catch(() => {});
  });

  it('GET /api/admin/webhooks/events lists every event with its group, display name, description and kind', async () => {
    const r = await get(INSTANCES.a, token, '/api/admin/webhooks/events');
    assert.equal(r.status, 200, `GET /events: ${r.status} ${JSON.stringify(r.body)}`);
    const events = r.body.events ?? [];
    const ids = events.map(e => e.id);
    for (const id of ['fact.created', 'test.ping', 'sync.cycle.failed', 'sync.cycle.partial', 'sync.cycle.completed', 'sync.file_conflict.created',
      'network.member.joined', 'network.member.left', 'network.member.ejected', 'vote.round.opened', 'vote.round.concluded']) {
      assert.ok(ids.includes(id), `GET /events does not list ${id}`);
    }
    for (const e of events) {
      assert.ok(['crud', 'data_quality', 'networks', 'testing'].includes(e.group), `${e.id}: group ${e.group}`);
      assert.ok(['needs_attention', 'for_the_record'].includes(e.kind), `${e.id}: kind ${e.kind}`);
      assert.ok(e.displayName && e.description, `${e.id}: display name and description`);
    }
  });

  it('a real sync cycle delivers sync.cycle.completed to a subscription that names it, recorded against the network and no space', async () => {
    const n = await post(INSTANCES.a, token, '/api/networks', { label: `q147-${RUN}`, type: 'club', spaces: ['general'] });
    assert.equal(n.status, 201, `create network: ${JSON.stringify(n.body)}`);
    networkId = n.body.id;
    const h = await post(INSTANCES.a, token, '/api/admin/webhooks', {
      url: `${SINK}?w=sync`, secret: 'whsec_sync_12345', events: ['sync.cycle.completed', 'sync.cycle.partial', 'sync.cycle.failed'],
    });
    assert.equal(h.status, 201, `create sync hook: ${JSON.stringify(h.body)}`);
    hookSync = h.body.id;
    const s = await post(INSTANCES.a, token, `/api/networks/${networkId}/sync?wait=true`, {});
    assert.ok(s.status < 300, `trigger sync: ${s.status} ${JSON.stringify(s.body)}`);
    let delivery;
    await waitFor(async () => {
      const r = await get(INSTANCES.a, token, `/api/admin/webhooks/${hookSync}/deliveries`);
      delivery = (r.body.deliveries ?? []).find(d => d.event === 'sync.cycle.completed');
      return Boolean(delivery);
    }, 20_000, 500, 'no sync.cycle.completed delivery was recorded: the cycle raised no event, or it did not reach the subscription');
    assert.equal(delivery.networkId, networkId, 'the delivery row does not name the network');
    assert.equal('spaceId' in delivery, false, `a network event's delivery row names a space: ${JSON.stringify(delivery.spaceId)}`);
  });
});

describe('A join still held by a vote is not announced as joined (Q-147)', () => {
  const BDIR = path.join(__dirname, '..', 'sync', 'configs', 'b', 'token.txt');
  const onA = [];
  const onB = [];
  let tokenA, tokenB, hookB;

  before(async () => {
    tokenA = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
    tokenB = fs.readFileSync(BDIR, 'utf8').trim();
    const h = await post(INSTANCES.b, tokenB, '/api/admin/webhooks', { url: `${SINK}?w=joined`, secret: 'whsec_joined_12345', events: ['network.member.joined'] });
    assert.equal(h.status, 201, `create the joiner's hook: ${JSON.stringify(h.body)}`);
    hookB = h.body.id;
  });

  after(async () => {
    if (hookB) await del(INSTANCES.b, tokenB, `/api/admin/webhooks/${hookB}`).catch(() => {});
    for (const id of onA) await del(INSTANCES.a, tokenA, `/api/networks/${id}`).catch(() => {});
    for (const id of onB) await del(INSTANCES.b, tokenB, `/api/networks/${id}`).catch(() => {});
  });

  /** A closed network on A, and B joining it by invite. `withVoter` adds a second voter first, so the join opens a round and waits. */
  async function joinOnB(withVoter) {
    const n = await post(INSTANCES.a, tokenA, '/api/networks', { label: `q147-join-${withVoter ? 'held' : 'open'}-${RUN}`, type: 'closed', spaces: ['general'], votingDeadlineHours: 1 });
    assert.equal(n.status, 201, `create the network: ${JSON.stringify(n.body)}`);
    onA.push(n.body.id);
    if (withVoter) {
      const m = await post(INSTANCES.a, tokenA, `/api/networks/${n.body.id}/members`, { instanceId: `q147-voter-${RUN}`, label: 'q147 voter', url: 'https://peer.example.com', token: `ythril_q147_voter_${RUN}` });
      assert.equal(m.status, 201, `a solo closed network admits its first member at once: ${JSON.stringify(m.body)}`);
    }
    const gen = await post(INSTANCES.a, tokenA, '/api/invite/generate', { networkId: n.body.id });
    assert.equal(gen.status, 201, `generate the invite: ${JSON.stringify(gen.body)}`);
    const joined = await post(INSTANCES.b, tokenB, '/api/networks/join-remote', {
      handshakeId: gen.body.handshakeId, inviteUrl: 'http://ythril-a:3200/api/invite/apply',
      rsaPublicKeyPem: gen.body.rsaPublicKeyPem, networkId: n.body.id, myUrl: 'http://ythril-b:3200',
    });
    assert.equal(joined.status, 200, `join-remote: ${JSON.stringify(joined.body)}`);
    onB.push(n.body.id);
    return { networkId: n.body.id, status: joined.body.status };
  }

  const joinedDeliveries = async () => (await get(INSTANCES.b, tokenB, `/api/admin/webhooks/${hookB}/deliveries`)).body.deliveries?.filter(d => d.event === 'network.member.joined') ?? [];

  it('a join answered vote_pending sends no network.member.joined, and one answered joined sends one', async () => {
    const held = await joinOnB(true);
    assert.equal(held.status, 'vote_pending', `the premise failed: the join was answered ${held.status}`);
    const open = await joinOnB(false);
    assert.equal(open.status, 'joined', `the premise failed: the control join was answered ${open.status}`);
    await waitFor(async () => (await joinedDeliveries()).some(d => d.networkId === open.networkId), 20_000, 500,
      'the join that was admitted raised no network.member.joined: the event path is silent, so an absence below proves nothing');
    await elapse(500, 'absence window: after the admitted join was recorded, the held join\'s event, queued before it, may not appear');
    const ids = (await joinedDeliveries()).map(d => d.networkId);
    assert.deepEqual(ids.filter(id => id === held.networkId), [], 'a join still held by a vote was announced as joined');
    assert.deepEqual(ids.filter(id => id === open.networkId).length, 1, 'the admitted join was announced other than once');
  });
});

describe('A subscription limited to a network gets that network\'s events and no other\'s (Q-148)', () => {
  const made = { hooks: [], networks: [] };

  before(() => {
    token = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
  });

  after(async () => {
    for (const h of made.hooks) await del(INSTANCES.a, token, `/api/admin/webhooks/${h}`).catch(() => {});
    for (const n of made.networks) await del(INSTANCES.a, token, `/api/networks/${n}`).catch(() => {});
  });

  it('an unknown network id is refused like an unknown space id', async () => {
    const net = await post(INSTANCES.a, token, '/api/admin/webhooks', { url: `${SINK}?w=q148u`, secret: 'whsec_q148_12345', networks: [`net-nope-${RUN}`] });
    const space = await post(INSTANCES.a, token, '/api/admin/webhooks', { url: `${SINK}?w=q148u`, secret: 'whsec_q148_12345', spaces: [`space-nope-${RUN}`] });
    assert.deepEqual([net.status, space.status], [400, 400], `unknown ids: ${JSON.stringify(net.body)} ${JSON.stringify(space.body)}`);
    assert.deepEqual(Object.keys(net.body).sort(), Object.keys(space.body).sort(), 'the two refusals are shaped differently');
  });

  it('a real sync cycle of each of two networks reaches the subscription limited to one of them only for that one', async () => {
    const ids = [];
    for (const tag of ['watched', 'other']) {
      const n = await post(INSTANCES.a, token, '/api/networks', { label: `q148-${tag}-${RUN}`, type: 'club', spaces: ['general'] });
      assert.equal(n.status, 201, `create network: ${JSON.stringify(n.body)}`);
      made.networks.push(n.body.id);
      ids.push(n.body.id);
    }
    const [watched, other] = ids;
    const h = await post(INSTANCES.a, token, '/api/admin/webhooks', {
      url: `${SINK}?w=q148`, secret: 'whsec_q148_12345', networks: [watched], events: ['sync.cycle.completed', 'sync.cycle.partial', 'sync.cycle.failed'],
    });
    assert.equal(h.status, 201, `create hook: ${JSON.stringify(h.body)}`);
    made.hooks.push(h.body.id);
    assert.deepEqual(h.body.networks, [watched], 'the created subscription does not carry its networks');
    const read = await get(INSTANCES.a, token, `/api/admin/webhooks/${h.body.id}`);
    assert.deepEqual(read.body.networks, [watched], 'the read does not carry the networks');
    // The other network first: its cycle's event is queued before the watched one's, so it has had its turn when the watched one is seen.
    for (const n of [other, watched]) {
      // `wait=true`: the answer comes after the cycle ran, so its event is queued before the absence check below can look.
      const s = await post(INSTANCES.a, token, `/api/networks/${n}/sync?wait=true`, {});
      assert.ok(s.status < 300, `trigger sync: ${s.status} ${JSON.stringify(s.body)}`);
    }
    let rows = [];
    await waitFor(async () => {
      const r = await get(INSTANCES.a, token, `/api/admin/webhooks/${h.body.id}/deliveries`);
      rows = (r.body.deliveries ?? []).filter(d => d.event.startsWith('sync.cycle.'));
      return rows.some(d => d.networkId === watched);
    }, 20_000, 500, 'the watched network\'s cycle never reached the subscription limited to it');
    assert.deepEqual(rows.filter(d => d.networkId !== watched).map(d => d.networkId), [], 'another network\'s cycle reached the subscription');
  });
});
