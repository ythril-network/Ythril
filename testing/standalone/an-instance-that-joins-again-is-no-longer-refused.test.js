/**
 * An instance that was removed from a network by vote refuses every sync call for it. When its own operator puts the network on the list again,
 * by a join or by creating it under its id, that refusal ends, or the instance would be a member nobody can sync with.
 *
 * Every network enters the config through `addNetwork` (`networks/add-network.ts`), so no door can leave the refusal behind.
 *
 * Run: node --test testing/standalone/an-instance-that-joins-again-is-no-longer-refused.test.js  (requires a prior server build)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { trackedSources, REPO_ROOT } from './_sources.mjs';

const OWNER = 'server/src/networks/add-network.ts';

describe('a network that is on the list again', () => {
  it('is no longer one this instance was removed from, and other removals stay', async () => {
    const { addNetwork } = await import('../../server/dist/networks/add-network.js');
    const cfg = { networks: [], ejectedFromNetworks: ['other', 'again'] };
    addNetwork(cfg, { id: 'again' });
    assert.deepEqual(cfg, { networks: [{ id: 'again' }], ejectedFromNetworks: ['other'] });
  });

  it('is added without a list of removals where there is none', async () => {
    const { addNetwork } = await import('../../server/dist/networks/add-network.js');
    const cfg = { networks: [] };
    addNetwork(cfg, { id: 'first' });
    assert.deepEqual(cfg, { networks: [{ id: 'first' }] });
  });

  it('is added in one place', () => {
    const adds = trackedSources(['server/src'], { untracked: true }).filter(f => /\.networks\.push\(/.test(readFileSync(`${REPO_ROOT}/${f}`, 'utf8')));
    assert.deepEqual(adds, [OWNER], 'a network is put on the list past addNetwork');
  });
});
