/**
 * A sync cycle's outcome and a file conflict raise their webhooks, from the code that decides them, without waiting on delivery (Q-147).
 *
 * ## What was true before
 *
 * A cycle's verdict went to the history row and the cycle metric, and a file conflict to the conflicts collection and one log line. No
 * webhook fired for either, so an operator could not alert on a network that stopped syncing.
 *
 * ## What holds now
 *
 * - **The verdict maps to one event** (`cycleWebhookEvent`, truth table below, written by hand): success -> `sync.cycle.completed`,
 *   partial -> `sync.cycle.partial`, failed and refused -> `sync.cycle.failed` (the status in the entry), interrupted -> none.
 * - **A real cycle raises it once**, from `runSyncForNetwork`: a network with no members completes; one whose members have no token here
 *   fails. The entry carries the status, both times, the per-collection counts and each member with its outcome and our fixed reason
 *   sentence (never a raw error); the envelope carries the catalogue's fields and `network`, and no `spaceId`.
 * - **The subscription's events list is EMPTY** (see `_webhook-capture.mjs`), so `sync.cycle.completed` reaching it is "empty means every
 *   event" for the one event receivers were never sent before.
 * - **A cycle does not wait on delivery:** with every delivery parked, `runSyncForNetwork` resolves.
 * - **A file conflict** recorded through `recordFileConflict` raises `sync.file_conflict.created` with the space, the path, the conflict
 *   copy's path, the peer and every network that carries the space with that peer.
 * - **An emit that throws inside the dispatcher reaches no caller:** with the network emit made to throw, the cycle and the conflict both
 *   finish, and the drop is counted.
 * - **The dispatcher refuses an id the catalogue does not hold**, on both emit doors: nothing is delivered for it.
 *
 * ## Seen red
 *
 * On 2d9b14d72 no cycle or conflict event exists: `cycleWebhookEvent` is not exported, no `sync.cycle.*` body arrives, and an unknown id
 * emitted through `emitWebhookEvent` is delivered.
 *
 * Run: node --test testing/standalone/sync-cycles-and-file-conflicts-raise-their-webhooks-db.test.js
 * (requires a prior server build and the test MongoDB)
 */
import { describe, it, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { removeInstanceDir } from './_vote-round-instance.mjs';
import { M1, M2, tempInstance, networkOf, boot, databaseTakesCollections } from './_round-open-fixtures.mjs';
import { captureWebhooks, networkEnvelope } from './_webhook-capture.mjs';

const dir = tempInstance('ythril-q147-sync-');
const skip = await mongoSkipReason();

describe('sync cycles and file conflicts raise their webhooks', { skip }, () => {
  let dispatcher, store, engine, catalogue, cycleOutcome, fileAgreement, history, rig;
  before(async () => {
    const mongo = await openTestMongo('q147_sync');
    await databaseTakesCollections(mongo);
    dispatcher = await import('../../server/dist/webhooks/dispatcher.js');
    store = await import('../../server/dist/webhooks/store.js');
    engine = await import('../../server/dist/sync/engine.js');
    cycleOutcome = await import('../../server/dist/sync/cycle-outcome.js');
    fileAgreement = await import('../../server/dist/sync/file-agreement.js');
    history = await import('../../server/dist/sync/history.js');
    catalogue = await import('../../server/dist/webhooks/event-catalogue.js').catch(() => null);
  });
  afterEach(async () => { dispatcher?.setNetworkEmitFaultForTest?.(null); dispatcher?.setEmitObserverForTest?.(null); await rig?.stop(); rig = null; });
  after(async () => { await closeTestMongo(); removeInstanceDir(dir); });

  const row = (id) => { assert.ok(catalogue, 'webhooks/event-catalogue.js is not built'); return catalogue.catalogueRow(id); };
  const netA = networkOf('club', [], { id: 'net-empty', spaces: ['notes'] });
  const netB = networkOf('club', [M1, M2], { id: 'net-tokenless', spaces: ['notes'] });
  const start = async () => {
    await boot(dir, { networks: [netA, netB], peerTokens: {} });
    rig = await captureWebhooks({ dispatcher, store });
  };

  it('the verdict maps to one event: success, partial, failed, refused, and none for a shutdown', async () => {
    const mod = await import('../../server/dist/sync/cycle-webhook.js').catch(err => ({ missing: err }));
    assert.equal(typeof mod.cycleWebhookEvent, 'function', `sync/cycle-webhook.ts exports no cycleWebhookEvent: ${mod.missing?.message ?? ''}`);
    assert.deepEqual(
      ['success', 'partial', 'failed', 'refused', 'interrupted'].map(o => mod.cycleWebhookEvent(o)),
      ['sync.cycle.completed', 'sync.cycle.partial', 'sync.cycle.failed', 'sync.cycle.failed', null],
    );
  });

  it('a cycle of a network with no members raises sync.cycle.completed once, to a subscription with an empty events list', async () => {
    await start();
    const result = await engine.runSyncForNetwork('net-empty');
    const [body] = await rig.seen('sync.cycle.completed');
    await rig.settle('notes');
    assert.equal(rig.of('sync.cycle.completed').length, 1, 'one cycle raised its event more than once');
    networkEnvelope(assert, body, row('sync.cycle.completed'), { id: 'net-empty', label: 'Net net-empty' });
    assert.equal(body.entry.status, 'success');
    assert.equal(result.status ?? 'success', 'success');
    for (const k of ['triggeredAt', 'completedAt']) assert.match(body.entry[k], /^\d{4}-\d{2}-\d{2}T/, `entry.${k}`);
    assert.equal(typeof body.entry.pulled, 'object', 'entry.pulled: the per-collection counts');
    assert.equal(typeof body.entry.pushed, 'object', 'entry.pushed: the per-collection counts');
    assert.deepEqual(body.entry.members, []);
  });

  it('a cycle whose members cannot be reached raises sync.cycle.failed, each member with its outcome and our fixed reason sentence', async () => {
    await start();
    await engine.runSyncForNetwork('net-tokenless');
    const [body] = await rig.seen('sync.cycle.failed');
    networkEnvelope(assert, body, row('sync.cycle.failed'), { id: 'net-tokenless', label: 'Net net-tokenless' });
    assert.equal(body.entry.status, 'failed');
    assert.deepEqual(body.entry.members.map(m => m.instanceId).sort(), [M1, M2].sort());
    const sentences = new Set(Object.values(cycleOutcome.REASONS));
    for (const m of body.entry.members) {
      assert.equal(typeof m.outcome, 'string', `member ${m.instanceId}: outcome`);
      assert.ok(sentences.has(m.reason), `member ${m.instanceId}: reason ${JSON.stringify(m.reason)} is not one of our fixed sentences`);
    }
    assert.ok(body.entry.errorCount >= 2, `entry.errorCount ${body.entry.errorCount}`);
    assert.equal(rig.of('sync.cycle.completed').length, 0, 'a failed cycle also raised completed');
  });

  it('a cycle does not wait on delivery: with every delivery parked, runSyncForNetwork resolves', async () => {
    await start();
    rig.hold();
    await engine.runSyncForNetwork('net-empty');
    await rig.seen('sync.cycle.completed');
    rig.release();
  });

  it('a file conflict raises sync.file_conflict.created with the space, both paths, the peer and the networks carrying it', async () => {
    await start();
    await fileAgreement.recordFileConflict('notes', 'docs/a.md', 'docs/a.conflict-m1.md', { instanceId: M1, label: 'ma1' });
    const [body] = await rig.seen('sync.file_conflict.created');
    const r = row('sync.file_conflict.created');
    assert.deepEqual([body.group, body.kind, body.displayName, body.description], [r.group, r.kind, r.displayName, r.description]);
    assert.deepEqual([body.spaceId, body.spaceName], ['notes', 'notes']);
    assert.deepEqual(
      { path: body.entry.path, conflictPath: body.entry.conflictPath, peer: body.entry.peer, networks: body.entry.networks },
      { path: 'docs/a.md', conflictPath: 'docs/a.conflict-m1.md', peer: { instanceId: M1, label: 'ma1' }, networks: [{ id: 'net-tokenless', label: 'Net net-tokenless' }] },
    );
    assert.match(body.entry.detectedAt, /^\d{4}-\d{2}-\d{2}T/);
  });

  // ── Q-147 fix round ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

  it('the cycle\'s completedAt is the one its history row records, not the moment the event was built', async () => {
    await start();
    await engine.runSyncForNetwork('net-empty');
    const [body] = await rig.seen('sync.cycle.completed');
    const [stored] = await history.getSyncHistory('net-empty', 1);
    assert.ok(stored, 'the premise failed: the cycle wrote no history row');
    assert.equal(body.entry.completedAt, stored.completedAt, 'the event\'s completedAt differs from the history row\'s');
  });

  it('a file conflict hands the networks that carry its space to the queue, so a network filter can match it', async () => {
    await start();
    assert.equal(typeof dispatcher.setEmitObserverForTest, 'function', 'the dispatcher has no seam to read what the queue was handed');
    const seen = [];
    dispatcher.setEmitObserverForTest(e => seen.push(e));
    await fileAgreement.recordFileConflict('notes', 'docs/c.md', 'docs/c.conflict-m1.md', { instanceId: M1, label: 'ma1' });
    await rig.seen('sync.file_conflict.created');
    assert.deepEqual(seen.filter(e => e.event === 'sync.file_conflict.created').map(e => e.networkIds), [['net-tokenless']]);
  });

  it('what a peer wrote into a label is cut to 200 characters: the network\'s, a member\'s and a conflict peer\'s', async () => {
    const long = (c) => c.repeat(5000);
    await boot(dir, { networks: [networkOf('club', [M1], { id: 'net-long', spaces: ['notes'], extra: { label: long('N') }, memberExtra: { label: long('M') } })], peerTokens: {} });
    rig = await captureWebhooks({ dispatcher, store });
    await engine.runSyncForNetwork('net-long');
    const [cycle] = await rig.seen('sync.cycle.failed');
    assert.equal(cycle.network.label, 'N'.repeat(200), 'the cycle\'s network label was not cut');
    assert.equal(cycle.entry.members[0].label, 'M'.repeat(200), 'a cycle member\'s label was not cut');
    await fileAgreement.recordFileConflict('notes', 'docs/d.md', 'docs/d.conflict-m1.md', { instanceId: M1, label: long('P') });
    const [conflict] = await rig.seen('sync.file_conflict.created');
    assert.equal(conflict.entry.peer.label, 'P'.repeat(200), 'the conflict peer\'s label was not cut');
    assert.equal(conflict.entry.networks[0].label, 'N'.repeat(200), 'a conflict\'s network label was not cut');
  });

  it('an instance id a peer wrote is cut to 200 characters too: a cycle member\'s and a conflict peer\'s', async () => {
    const longId = 'I'.repeat(5000);
    await boot(dir, { networks: [networkOf('club', [longId], { id: 'net-longid', spaces: ['notes'] })], peerTokens: {} });
    rig = await captureWebhooks({ dispatcher, store });
    await engine.runSyncForNetwork('net-longid');
    const [cycle] = await rig.seen('sync.cycle.failed');
    assert.equal(cycle.entry.members[0].instanceId, 'I'.repeat(200), 'a cycle member\'s id was not cut');
    await fileAgreement.recordFileConflict('notes', 'docs/e.md', 'docs/e.conflict-m1.md', { instanceId: longId, label: 'ma1' });
    const [conflict] = await rig.seen('sync.file_conflict.created');
    assert.equal(conflict.entry.peer.instanceId, 'I'.repeat(200), 'the conflict peer\'s id was not cut');
  });

  it('a network emit that throws inside the dispatcher reaches neither the cycle nor the conflict, and is counted', async () => {
    await start();
    assert.equal(typeof dispatcher.setNetworkEmitFaultForTest, 'function', 'the dispatcher has no seam to make its network emit throw');
    const before = dispatcher.networkEmitsDropped();
    dispatcher.setNetworkEmitFaultForTest(() => { throw new Error('emit fault'); });
    await engine.runSyncForNetwork('net-empty');
    await fileAgreement.recordFileConflict('notes', 'docs/b.md', 'docs/b.conflict-m1.md', { instanceId: M1, label: 'ma1' });
    assert.ok(dispatcher.networkEmitsDropped() >= before + 2, 'the dropped emits were not counted');
    // The count is on /metrics too, as the retries dropped are: a count only a test reads is one nobody alerts on.
    const { register } = await import('../../server/dist/metrics/registry.js');
    const scraped = await register.getSingleMetricAsString('ythril_webhook_network_emits_dropped_total');
    const value = Number(/^ythril_webhook_network_emits_dropped_total (\d+)$/m.exec(scraped)?.[1]);
    assert.equal(value, dispatcher.networkEmitsDropped(), `/metrics says ${value} dropped network emits, the dispatcher ${dispatcher.networkEmitsDropped()}: ${scraped}`);
    dispatcher.setNetworkEmitFaultForTest(null);
    await rig.settle('notes');
    assert.equal(rig.of('sync.cycle.completed').length + rig.of('sync.file_conflict.created').length, 0, 'an emit that threw still delivered');
  });

  it('the dispatcher refuses an event id the catalogue does not hold, on both emit doors', async () => {
    await start();
    assert.equal(typeof dispatcher.emitNetworkWebhookEvent, 'function', 'the dispatcher has no emitNetworkWebhookEvent');
    dispatcher.emitWebhookEvent({ event: 'no.such_event', spaceId: 'notes', entry: {} });
    assert.doesNotThrow(() => dispatcher.emitNetworkWebhookEvent({ event: 'no.such_event', network: { id: 'net-empty', label: 'x' }, entry: {} }));
    await rig.settle('notes');
    assert.deepEqual(rig.of('no.such_event'), [], 'an event the catalogue does not hold was delivered');
  });
});
