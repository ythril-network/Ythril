/**
 * A network that is created with a sync schedule runs on it from that moment, as a joined one does and as one whose schedule is changed does.
 *
 * What it prevents: the schedule was stored and answered, and nothing started it. The network then synced on it only after the next start of the
 * server or after the schedule was set a second time, and until then nobody was told that it did not.
 *
 * The act is what both doors call (`POST /api/networks`, `network_create`; `a-sync-schedule-either-runs-or-is-refused.test.js` holds that), so
 * it is driven here, and what runs is read from the scheduler's own memory.
 *
 * Run: node --test testing/standalone/a-created-network-runs-its-schedule-at-once.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-created-schedule-'));
process.env['CONFIG_PATH'] = path.join(dir, 'config.json');
const CRON = '*/15 * * * *';
const ADMIN = { id: 't', name: 'test', rights: { instanceAdmin: true, createSpaces: true, perSpace: {}, floor: null } };

let acts, scheduler, config;
const create = (extra) => acts.createNetworkAct(ADMIN, { label: 'Net', type: 'club', spaces: ['notes'], votingDeadlineHours: 24, ...extra });

describe('a created network runs its schedule at once', () => {
  before(async () => {
    fs.writeFileSync(process.env['CONFIG_PATH'], JSON.stringify({ instanceId: 'here', instanceLabel: 'Here', tokens: [], networks: [],
      spaces: [{ id: 'notes', label: 'Notes', folders: [] }] }), { mode: 0o600 });
    config = await import('../../server/dist/config/loader.js');
    config.loadConfig();
    acts = await import('../../server/dist/networks/network-acts.js');
    scheduler = await import('../../server/dist/sync/scheduler.js');
  });
  after(() => {
    scheduler?.stopSyncScheduler();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  afterEach(() => { scheduler.stopSyncScheduler(); config.getConfig().networks.length = 0; });

  it('one created with a schedule has it running before the answer', () => {
    const made = create({ syncSchedule: CRON });
    assert.equal(made.status, 201, JSON.stringify(made));
    assert.deepEqual(scheduler.scheduledSyncNetworks(), [made.body.id], 'the schedule was stored and answered, and nothing runs it');
  });

  it('one created without a schedule, or with an empty one, syncs by hand', () => {
    for (const extra of [{}, { syncSchedule: '' }]) assert.equal(create(extra).status, 201);
    assert.deepEqual(scheduler.scheduledSyncNetworks(), []);
  });

  it('one that is refused starts nothing', () => {
    assert.equal(create({ syncSchedule: 'hourly' }).status, 400);
    assert.equal(create({ syncSchedule: CRON, spaces: ['not-here'] }).status >= 400, true);
    assert.deepEqual(scheduler.scheduledSyncNetworks(), []);
    assert.deepEqual(config.getConfig().networks, []);
  });
});
