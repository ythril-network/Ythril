/**
 * A hand edit of `config.json` that a write of the server took in before the watcher looked is reloaded as every other hand edit.
 *
 * ## The rule
 *
 * Many writes of the server read the file, change it and write it back. Such a write takes a hand edit into memory and into the file it writes, so
 * the watcher finds the server's own version afterwards. The edit still has to have its full effect without anybody asking: a space it adds is closed
 * from that very turn, asked and initialised, and a schedule it changes is armed. That holds when the write fails, when another write of the server is
 * under way, and when a reload is running that read the file before the edit.
 *
 * ## What it reads
 *
 * No case polls the file or calls the reload door for the edit it is about: what happens, the server does by itself.
 *
 * Requires a prior `npm run build` in server/. Skips when no harness Mongo is reachable.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { byHand, openEditedServer, reloadsSettled, saved, savedRow, whileUnwritable } from './_edit-by-hand.mjs';
import { logLinesDuring } from './_log-lines.mjs';
import { deferred, netFixture } from './_space-act-harness.mjs';
import { waitFor } from '../_shared/wait-for.mjs';

const skip = await mongoSkipReason();
const NET = 'net-taken-in';

let s, scheduled;
const relabel = (label) => s.loader.mutateConfig(cfg => { cfg.instanceLabel = label; });

describe('a hand edit that a write of the server took in', { skip }, () => {
  before(async () => {
    s = await openEditedServer({ name: 'takenin', networks: [netFixture(NET, { spaces: ['home'] })] });
    ({ scheduledSyncNetworks: scheduled } = await import('../../server/dist/sync/scheduler.js'));
  });
  after(async () => { await s?.close(); });

  it('has its full effect also when it adds no space: a schedule that it sets is armed', async () => {
    await s.edit(file => { file.networks[0].syncSchedule = '0 5 * * *'; });
    assert.deepEqual(scheduled(), [], 'the schedule was armed before any part of the server read the edit');
    relabel('beside a schedule');
    await reloadsSettled();
    assert.deepEqual(scheduled(), [NET], 'the edit was taken in and never reloaded: its schedule is not armed');
  });

  it('closes the added space in the same turn, and is then reloaded without a look at the file', async () => {
    await s.plantOldList('holds-links');
    const before = await s.held('holds-links');
    await s.edit(file => {
      file.spaces.push(byHand('holds-links', { completeLinkage: true }), byHand('holds-none', { completeLinkage: true }));
      file.networks[0].syncSchedule = '0 4 * * *';
    });
    const { lines } = await logLinesDuring(async () => {
      relabel('by the server');
      for (const id of ['holds-links', 'holds-none']) {
        s.closed(id, 'in the turn of the write that took it in');
        assert.notEqual(s.loader.getConfig().spaces.find(x => x.id === id).completeLinkage, true, `the links of '${id}' are read before anybody asked it`);
      }
      await reloadsSettled();
    });
    assert.deepEqual(scheduled(), [NET], 'the schedule that the edit changed is not armed');
    await s.served('holds-none', 'after the reload that the edit was owed');
    s.closed('holds-links', 'after the reload that the edit was owed');
    assert.ok(lines.some(l => l.includes('[ERROR]') && l.includes("'holds-links'") && l.includes('before 5.0')), lines.join('\n'));
    assert.deepEqual(await s.held('holds-links'), before);
    assert.equal(saved().instanceLabel, 'by the server', 'the change of the server was lost');

    await s.dropLists('holds-links');
    assert.equal((await s.reload()).status, 200);
    await s.served('holds-links', 'after its lists were gone');
  });

  it('is reloaded also when that write could not be saved', async () => {
    await s.edit(file => { file.spaces.push(byHand('beside-a-failed-save')); });
    await whileUnwritable(() => {
      assert.throws(() => relabel('never saved'), 'the settings file could be written');
      s.closed('beside-a-failed-save', 'in the turn of the write that failed');
    });
    await reloadsSettled();
    await s.served('beside-a-failed-save', 'after the reload that the edit was owed');
  });

  it('is reloaded only after a change that waits for its background write was saved, so the reload does not drop that change', async () => {
    await s.edit(file => { file.spaces.push(byHand('beside-a-flush')); });
    relabel('with the edit');
    s.closed('beside-a-flush', 'in the turn of the write that took it in');
    // As a sync cycle stores its marks: in memory now, in the file some turns later. A reload reads the file.
    const cfg = s.loader.getConfig();
    cfg.networks[0].label = 'waits for its background write';
    s.loader.saveConfigSoon(cfg);
    await reloadsSettled();
    await s.served('beside-a-flush', 'after the reload that the edit was owed');
    assert.equal(s.loader.getConfig().networks[0].label, 'waits for its background write', 'the reload dropped a change that was not saved yet');
    assert.equal(saved().networks[0].label, 'waits for its background write');
  });

  it('is reloaded once more when it came in while a reload was asking the space of an earlier edit', async () => {
    const proto = Object.getPrototypeOf(s.db.collection('x'));
    const real = proto.findOne;
    const gate = deferred();
    proto.findOne = async function parked(...args) {
      if (this.collectionName === 'edited-first_memories') { gate.arrive(); await gate.promise; }
      return real.apply(this, args);
    };
    let first;
    try {
      await s.edit(file => { file.spaces.push(byHand('edited-first')); });
      first = s.reload();
      await Promise.race([gate.reached, first.then(a => assert.fail(`the reload answered ${a.status} without asking the space`))]);
      await s.edit(file => { file.spaces.push(byHand('edited-second')); });
      relabel('while a reload runs');
      s.closed('edited-first', 'while it is asked');
      s.closed('edited-second', 'in the turn of the write that took it in');
    } finally { gate.release(); proto.findOne = real; }
    assert.equal((await first).status, 200);
    await reloadsSettled();
    for (const id of ['edited-first', 'edited-second']) await s.served(id, 'after both reloads');
    await waitFor(() => savedRow('edited-second').indexStatus !== undefined, 15_000, 50, undefined, { what: 'the second space to be initialised' });
  });
});
