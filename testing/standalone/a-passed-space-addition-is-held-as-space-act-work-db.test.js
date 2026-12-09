/**
 * The creation a passed `space_addition` round starts is held as background work while it runs (bundle-446 fix round, finding F16).
 *
 * ## What it prevents
 *
 * A concluded addition round runs `addSpacesToNetwork` (it may create the space, and builds its indexes) in a `setImmediate` of its own, and the
 * promise that says how it ended was left to the caller's `settled`, which the vote doors do not await. The settled acts of the same round were
 * held as `space-act` work, so the gate's rows ("the act a settled round starts runs on the space-act runner, which shutdown waits for") were true
 * of them and not of the addition: a shutdown drained, and closed the store under a space that was being created.
 *
 * ## The case
 *
 * A passed addition of a space this instance proposed and does not have. Once the turn that settled the round has gone on (the addition's own
 * `setImmediate` has run, its creation has not ended), the work held under `space-act` is not empty. Then the round settles, the space exists.
 *
 * Run: node --test testing/standalone/a-passed-space-addition-is-held-as-space-act-work-db.test.js (test Mongo, after `npm run build:server`)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { removeInstanceDir } from './_vote-round-instance.mjs';
import { SELF, M1, tempInstance, networkOf, boot, databaseTakesCollections, warmSpaceCreation } from './_round-open-fixtures.mjs';

const dir = tempInstance('ythril-addheld-');
const skip = await mongoSkipReason();

const addition = {
  roundId: 'add-1', type: 'space_addition', spaceId: 's', openedAt: '2026-10-09T10:00:00.000Z', subjectInstanceId: SELF, subjectLabel: 'self', subjectUrl: '',
  deadline: '2099-01-01T00:00:00.000Z', votes: [{ instanceId: SELF, vote: 'yes', castAt: '2026-10-09T10:01:00.000Z' }], concluded: true, passed: true, outcome: 'passed', proposedHere: true,
};

describe('a passed space addition is held as space-act work while it runs (real MongoDB)', { skip }, () => {
  let mongo;
  before(async () => { mongo = await openTestMongo('addheld'); await databaseTakesCollections(mongo); await boot(dir, { networks: [] }); await warmSpaceCreation(); });
  after(async () => { await closeTestMongo(); removeInstanceDir(dir); });

  it('the creation of the space is work of kind space-act until it ends', async () => {
    const loader = await boot(dir, { spaces: [], networks: [networkOf('club', [M1], { spaces: ['general'], extra: { pendingRounds: [structuredClone(addition)] } })] });
    const work = await import('../../server/dist/util/background-work.js');
    const mod = await import('../../server/dist/networks/round-conclusion.js');
    const cfg = loader.getConfig();
    const net = cfg.networks[0];
    const out = mod.settleRounds(net, cfg, [], 'retry', Date.now(), [...net.pendingRounds]);
    if (out.wrote) loader.saveConfig(cfg);
    // One turn of the loop on: the addition's own setImmediate ran first, and the settled acts (none here) are held and gone.
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(loader.getConfig().spaces.some(s => s.id === 's'), false, 'the creation ended within a turn: the case does not reach what it asks');
    assert.ok(work.backgroundWorkInFlight({ kind: 'space-act' }).length >= 1, 'the creation of the space runs as work nobody holds: a shutdown closes the store under it');
    await out.settled;
    assert.equal(loader.getConfig().spaces.some(s => s.id === 's'), true, 'the addition did not create the space');
  });
});
