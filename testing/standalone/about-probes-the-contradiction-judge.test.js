/**
 * `GET /api/about/health` reports a real reachability for the contradiction judge (NLI), cached and time-bounded (Q-63).
 *
 * The row was `reachable: null` whenever a judge was configured ("no cheap liveness probe"), and `summariseHealth`
 * reads a configured component with an unknown state as degraded-unknown, so every instance with a judge showed its
 * Components card amber for ever. The board already probes the judge's endpoint by listing its models; About now asks
 * the same shared slot probe, through the probe cache, so:
 *
 *  - configured means what the judge's client needs to call anything: a base URL AND a model (`nliConfigured`);
 *  - reachable is true for an endpoint that lists, false for one that refuses, null only while not configured;
 *  - one probe per TTL, keyed by the base URL (forgotten here by its prefix between cases);
 *  - bounded: a judge that accepts the connection and never answers is false within About's 3 s race, so opening
 *    About never waits the probe's two 5 s attempts.
 *
 * Run: npm run build:server && node --test testing/standalone/about-probes-the-contradiction-judge.test.js
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { listenOnLoopback } from '../_shared/local-server.mjs';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-q63-'));
const CONFIG_PATH = path.join(scratch, 'config.json');
process.env['CONFIG_PATH'] = CONFIG_PATH;
for (const k of Object.keys(process.env)) if (k.startsWith('NLI_') || k.startsWith('YTHRIL_ALLOW_PRIVATE_')) delete process.env[k];

/** One stub per behaviour: it lists, it refuses every path with a 5xx, or it never answers. */
const counts = { listing: 0, refusing: 0, hanging: 0 };
const listing = http.createServer((req, res) => {
  counts.listing++;
  if ((req.url ?? '').startsWith('/v1/models')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ data: [{ id: 'judge' }] }));
    return;
  }
  res.writeHead(404); res.end();
});
const refusing = http.createServer((_req, res) => { counts.refusing++; res.writeHead(503); res.end(); });
const hanging = http.createServer(() => { counts.hanging++; /* accepts, never answers */ });

let stubs = {}, loader, about, forgetCachedProbes;
const configure = (nli) => {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify({
    spaces: [{ id: 'general', label: 'General' }], networks: [], tokens: [], mediaEmbedding: { nli },
  }, null, 2));
  loader.loadConfig();
};

before(async () => {
  stubs = {
    listing: await listenOnLoopback(listing),
    refusing: await listenOnLoopback(refusing),
    hanging: await listenOnLoopback(hanging),
  };
  loader = await import('../../server/dist/config/loader.js');
  about = await import('../../server/dist/api/about.js');
  ({ forgetCachedProbes } = await import('../../server/dist/util/cached-probe.js'));
});
after(async () => { for (const s of Object.values(stubs)) await s.close(); });
beforeEach(() => {
  forgetCachedProbes('model:nli:');
  for (const k of Object.keys(counts)) counts[k] = 0;
});

const row = async () => {
  assert.equal(typeof about.nliHealthRow, 'function', 'about.ts exports no nliHealthRow: the NLI row is still a constant');
  return about.nliHealthRow();
};

describe('the NLI row of GET /api/about/health', () => {
  it('configured needs a base URL and a model; reachable is null until then', async () => {
    configure({ baseUrl: stubs.listing.url });
    const r = await row();
    assert.equal(r.configured, false, 'a URL without a model is nothing the judge can call');
    assert.equal(r.reachable, null);
    assert.equal(counts.listing, 0, 'an unconfigured judge is not probed');
  });

  it('a judge whose endpoint lists models is reachable', async () => {
    configure({ baseUrl: stubs.listing.url, model: 'judge' });
    const r = await row();
    assert.equal(r.configured, true);
    assert.equal(r.reachable, true, JSON.stringify(r));
  });

  it('a judge whose endpoint refuses is not reachable', async () => {
    configure({ baseUrl: stubs.refusing.url, model: 'judge' });
    const r = await row();
    assert.equal(r.reachable, false, JSON.stringify(r));
    assert.ok(counts.refusing > 0, 'the refusing endpoint was never asked');
  });

  it('is probed once per TTL, not once per About open', async () => {
    configure({ baseUrl: stubs.listing.url, model: 'judge' });
    await row();
    const afterFirst = counts.listing;
    await row();
    await row();
    assert.equal(afterFirst, 1, 'one listing request per probe');
    assert.equal(counts.listing, afterFirst, 'a second and third About open within the TTL probed again');
  });

  it('the cache is keyed by the base URL: a changed endpoint is probed at once', async () => {
    configure({ baseUrl: stubs.listing.url, model: 'judge' });
    assert.equal((await row()).reachable, true);
    configure({ baseUrl: stubs.refusing.url, model: 'judge' });
    assert.equal((await row()).reachable, false, 'the answer for the old endpoint was served for the new one');
  });

  it('a judge that never answers is unreachable within the 3 s race', async () => {
    configure({ baseUrl: stubs.hanging.url, model: 'judge' });
    const started = Date.now();
    const r = await row();
    const took = Date.now() - started;
    assert.equal(r.reachable, false, JSON.stringify(r));
    assert.ok(took < 4_500, `About waited ${took} ms for a judge that never answers; its race is 3 s`);
  });
});
