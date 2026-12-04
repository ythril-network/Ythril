/**
 * One probe of a model slot's endpoint, with the address guard inside it, serves every caller (Q-62, Q-63).
 *
 * The SSRF pre-check (`isSsrfSafeUrl` under that slot's `allowPrivateForSlot`) and the catch-to-unreachable used to be
 * written by hand around `probeModelEndpoint` at each call site: the test-connection route and the board's grouped
 * probe. About's NLI row and the decision card were about to be the third and fourth. A caller that forgot the
 * pre-check would probe an address the slot may not reach; one that forgot the catch would 500 a status page. So the
 * guard lives inside `probeSlotEndpoint`, and this file holds its rule:
 *
 *  - a private address on a slot whose private permission is off is BLOCKED (never probed, not "unreachable", which
 *    would send the operator to the network when the fix is a setting);
 *  - the same address on a slot whose permission is on is probed;
 *  - two slots with different permissions answer differently for the one address: the permission is per slot
 *    ("A relaxation must be per slot, never global", docs/decisions/02-two-layer-ssrf-defence.md).
 *
 * The stub listens on the machine's private address (loopback is a crown-jewel range the guard always blocks).
 *
 * Run: npm run build:server && node --test testing/standalone/a-slot-probe-refuses-a-blocked-address-inside.test.js
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { listenOnPrivateAddress } from '../_shared/local-server.mjs';
import { privateHostAddress, privateAddressSkipReason } from './_private-address.mjs';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-slot-probe-'));
const CONFIG_PATH = path.join(scratch, 'config.json');
process.env['CONFIG_PATH'] = CONFIG_PATH;
for (const k of Object.keys(process.env)) if (k.startsWith('YTHRIL_ALLOW_PRIVATE_')) delete process.env[k];

const skip = privateAddressSkipReason();
const seen = [];
const server = http.createServer((req, res) => {
  seen.push(req.url ?? '');
  if ((req.url ?? '').startsWith('/v1/models')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ data: [{ id: 'judge' }] }));
    return;
  }
  res.writeHead(404); res.end();
});

let fake, loader, mediaConfig;
const configure = (bySlot) => {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify({
    spaces: [{ id: 'general', label: 'General' }], networks: [], tokens: [], allowPrivateModelEndpointsBySlot: bySlot,
  }, null, 2));
  loader.loadConfig();
};
const probe = (slot) => mediaConfig.probeSlotEndpoint({ baseUrl: fake.url, model: 'judge', external: true, slot });

describe('probeSlotEndpoint keeps the address guard inside', { skip }, () => {
  before(async () => {
    fake = await listenOnPrivateAddress(server, privateHostAddress());
    loader = await import('../../server/dist/config/loader.js');
    mediaConfig = await import('../../server/dist/api/media-config.js');
    assert.equal(typeof mediaConfig.probeSlotEndpoint, 'function', 'media-config exports no probeSlotEndpoint: the guard still lives at each call site');
  });
  after(() => fake?.close());
  beforeEach(() => { seen.length = 0; });

  it('a private address on a slot whose permission is off is blocked, and the endpoint is never asked', async () => {
    configure({ nli: false });
    const r = await probe('nli');
    assert.equal(r.blocked, true, `expected the blocked outcome, got ${JSON.stringify(r)}`);
    assert.notEqual(r.verdict, 'unreachable', 'a refusal to probe is not a failed probe');
    assert.deepEqual(seen, [], 'a blocked address was fetched');
  });

  it('the same address on a slot whose permission is on is probed', async () => {
    configure({ nli: true });
    const r = await probe('nli');
    assert.equal(r.blocked, undefined, JSON.stringify(r));
    assert.equal(r.verdict, 'listed', JSON.stringify(r));
    assert.ok(seen.length > 0, 'the endpoint was not asked');
  });

  it('two slots with different permissions answer differently for one address', async () => {
    configure({ nli: false, rerank: true });
    const nli = await probe('nli');
    const rerank = await probe('rerank');
    assert.equal(nli.blocked, true, `nli: ${JSON.stringify(nli)}`);
    assert.equal(rerank.verdict, 'listed', `rerank: ${JSON.stringify(rerank)}`);
  });
});
