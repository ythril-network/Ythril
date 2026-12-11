/**
 * A script that writes to an instance runs only against a loopback scratch instance, never the owner's (bundle-442, Q-1087).
 *
 * ## What it prevents
 *
 * testing/graph-cloud-bench.mjs seeds three spaces of up to 100,000 records, and testing/data-model-3d-bench.mjs makes and removes spaces.
 * Pointed by mistake at the owner's instance on port 3210, or at a remote one, they would write there. `unsafeBase`
 * (testing/_shared/scratch-base.mjs) refuses both, unless the override names that exact base. The guard stands inside `benchApi`
 * (testing/_shared/bench-browser.mjs), the one door every bench writes through, so a bench that forgets to ask cannot write to the wrong
 * instance: this runs that door against a stub `fetch` and sees no request leave for a refused base, and holds that every script of the
 * repository that makes spaces gets its door from it (review lens C2: the first version of this read one bench's text).
 *
 * Run: node --test testing/standalone/a-script-that-writes-to-an-instance-refuses-the-owners.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { unsafeBase } from '../_shared/scratch-base.mjs';
import { Unmeasured, benchApi } from '../_shared/bench-browser.mjs';
import { readTrackedSources } from './_sources.mjs';
import { stripComments } from './_strip-comments.mjs';

/** `fetch` replaced by `answer` while `run` runs; answers the URLs asked. */
async function withFetch(answer, run) {
  const real = globalThis.fetch, asked = [];
  globalThis.fetch = (url, init) => { asked.push(String(url)); return answer(url, init); };
  try { await run(); } finally { globalThis.fetch = real; }
  return asked;
}
const ok = () => Promise.resolve(new Response('{}', { status: 200 }));
/** An answer that never comes unless the request's signal aborts it, so a call with no time limit hangs; the test gives up on it itself. */
const hangs = (_url, init) => new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal.reason)));
/** `promise`, or a rejection saying it hung once `ms` passed. */
const within = (promise, ms) => {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`still waiting after ${ms} ms`)), ms); })]).finally(() => clearTimeout(timer));
};

describe('a script that writes to an instance refuses the owner\'s', () => {
  it('a loopback scratch port is allowed', () => {
    assert.equal(unsafeBase('http://127.0.0.1:3270'), null);
    assert.equal(unsafeBase('http://localhost:3260/'), null);
  });

  it('the owner\'s port and a remote host are refused, each saying why', () => {
    assert.match(String(unsafeBase('http://127.0.0.1:3210')), /owner's instance/);
    assert.match(String(unsafeBase('http://localhost:3210')), /owner's instance/);
    assert.match(String(unsafeBase('https://ythril.home.example')), /not loopback/);
    assert.match(String(unsafeBase('not a url')), /not a URL/);
  });

  it('the override admits only the base it names', () => {
    assert.equal(unsafeBase('http://127.0.0.1:3210', 'http://127.0.0.1:3210/'), null);
    assert.match(String(unsafeBase('http://127.0.0.1:3210', 'http://127.0.0.1:3270')), /owner's instance/);
  });

  it('every door of benchApi refuses the owner\'s port, a remote host and a non-URL before any request leaves, as a measurement not taken', async () => {
    for (const base of ['http://127.0.0.1:3210', 'https://ythril.home.example', 'not a url']) {
      const { api, bulk, contentsOf, ensureSpace } = benchApi(base, () => 'tok', { allowed: '' });
      const doors = { api: () => api('POST', '/api/spaces', {}), bulk: () => bulk('s', { entities: [] }), contentsOf: () => contentsOf('s'), ensureSpace: () => ensureSpace('s', [1], async () => {}) };
      for (const [name, call] of Object.entries(doors)) {
        const asked = await withFetch(ok, async () => {
          await assert.rejects(call(), (e) => e instanceof Unmeasured, `${name} on ${base} did not refuse`);
        });
        assert.deepEqual(asked, [], `${name} on ${base} sent a request`);
      }
    }
  });

  it('a loopback scratch base is used, and the owner\'s only when the override names that exact base', async () => {
    let status = 0;
    await withFetch(ok, async () => { status = (await benchApi('http://127.0.0.1:3270', () => 'tok', { allowed: '' }).api('GET', '/x')).status; });
    assert.equal(status, 200);
    const owner = 'http://127.0.0.1:3210';
    await withFetch(ok, async () => { status = (await benchApi(owner, () => 'tok', { allowed: owner }).api('GET', '/x')).status; });
    assert.equal(status, 200, 'the override naming the base did not admit it');
    await withFetch(ok, async () => {
      await assert.rejects(benchApi(owner, () => 'tok', { allowed: 'http://127.0.0.1:3270' }).api('GET', '/x'), Unmeasured, 'an override naming another base admitted it');
    });
  });

  it('a call that gets no answer ends as a measurement not taken, naming the request, for a plain call and for a bulk one (lens C1)', async () => {
    const { api, bulk } = benchApi('http://127.0.0.1:3270', () => 'tok', { allowed: '', timeoutMs: 40, bulkTimeoutMs: 40 });
    await withFetch(hangs, async () => {
      await assert.rejects(within(api('GET', '/api/spaces'), 1500), (e) => e instanceof Unmeasured && /GET \/api\/spaces.*timed out/.test(e.message), 'api did not time out');
      await assert.rejects(within(bulk('s', { entities: [] }), 1500), (e) => e instanceof Unmeasured && /timed out/.test(e.message), 'bulk did not time out');
    });
  });

  it('every script that makes spaces gets its door from benchApi: none writes its own, so none can skip the guard (lens C2)', () => {
    const users = readTrackedSources(['testing'], { ext: ['.mjs'], floor: 100 })
      .filter((f) => f.file !== 'testing/_shared/bench-browser.mjs')
      .map((f) => ({ file: f.file, src: stripComments(f.text) }))
      .filter((f) => /\bensureSpace\s*\(|\bbenchApi\s*\(/.test(f.src));
    assert.ok(users.length >= 2, `only ${users.length} script uses ensureSpace or benchApi: the graph-cloud and Data model benches both do`);
    const own = users.filter((f) => !/\bbenchApi\s*\(/.test(f.src) || /function\s+ensureSpace\b/.test(f.src)).map((f) => f.file);
    assert.deepEqual(own, [], 'these scripts make spaces without the shared door');
  });
});
