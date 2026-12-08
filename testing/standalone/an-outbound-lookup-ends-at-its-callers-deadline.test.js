/**
 * An outbound lookup that resolves a host before a fetch ends at the caller's own deadline, whatever the resolver does (Q-366).
 *
 * ## The defect it closes
 *
 * `assertUrlSafeResolved` (util/ssrf.ts) awaited `dns.lookup` with no deadline, and the SSRF-safe fetch that calls it before every hop
 * did not hand it the request's signal. A webhook delivery starts its abort timer (`DELIVERY_TIMEOUT_MS` in webhooks/dispatcher.ts,
 * 10 s) before the fetch, but the abort reached only the request, never the lookup: a resolver that never answered held the delivery
 * past its timeout, and the retry poll, which skips a tick while the last one runs, held every queued retry behind it.
 *
 * ## What is pinned
 *
 * - `assertUrlSafeResolved` with a signal that is already aborted rejects at once, with the abort, and a lookup still waiting when its
 *   signal aborts rejects then;
 * - a webhook retry whose resolver never answers fails at its delivery timeout, recorded as the abort and not as an SSRF refusal, and
 *   the poll's next tick runs and delivers the next retry;
 * - the SSRF checks are unchanged under a live signal: a host resolving to a blocked address is still refused.
 *
 * The delivery case drives the production delivery (`productionRetryPollDeps().deliver`) through the retry poll with the queue faked
 * (`_retry-poll-rig.mjs`) and the system resolver the default lookup reads (`node:dns/promises`) replaced for one host by one that never
 * answers, restored after. It waits the delivery's real 10 s timeout once.
 *
 * Run: node --test testing/standalone/an-outbound-lookup-ends-at-its-callers-deadline.test.js
 * (requires a prior `npm run build:server`)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import { settle } from './_virtual-time.mjs';
import { armedRetryWorker } from './_retry-poll-rig.mjs';

/** The webhook delivery's timeout, `DELIVERY_TIMEOUT_MS` in webhooks/dispatcher.ts. */
const DELIVERY_TIMEOUT_MS = 10_000;
/** How far past its timeout a delivery may end on a loaded runner before it counts as held. */
const MARGIN_MS = 5_000;

const HANGING_HOST = 'never-answers.example.invalid';
const neverAnswers = () => new Promise(() => {});

/** Whether `p` settled within `ms`: `{ settled: false }` when it did not, else its value or error. The timer is cleared either way. */
async function within(ms, p) {
  let timer;
  const late = new Promise(resolve => { timer = setTimeout(() => resolve({ settled: false }), ms); });
  try {
    return await Promise.race([
      p.then(value => ({ settled: true, value }), error => ({ settled: true, error })),
      late,
    ]);
  } finally { clearTimeout(timer); }
}

let ssrf, dispatcher;

before(async () => {
  ssrf = await import('../../server/dist/util/ssrf.js');
  dispatcher = await import('../../server/dist/webhooks/dispatcher.js');
});

describe('assertUrlSafeResolved runs its lookup under the caller\'s signal (Q-366)', () => {
  it('rejects at once, with the abort, when the signal is already aborted', async () => {
    const r = await within(1_000, ssrf.assertUrlSafeResolved(`https://${HANGING_HOST}/hook`, { lookup: neverAnswers, signal: AbortSignal.abort() }));
    assert.ok(r.settled, 'assertUrlSafeResolved was still waiting on a lookup 1000 ms after it was called with an aborted signal');
    assert.equal(r.error?.name, 'AbortError', `rejected with the abort, not ${r.error ?? 'a result'}`);
  });

  it('rejects when its signal aborts while the lookup is still waiting', async () => {
    const controller = new AbortController();
    const pending = ssrf.assertUrlSafeResolved(`https://${HANGING_HOST}/hook`, { lookup: neverAnswers, signal: controller.signal });
    setTimeout(() => controller.abort(), 20);
    const r = await within(1_000, pending);
    assert.ok(r.settled, 'assertUrlSafeResolved was still waiting on a lookup 1000 ms after its signal aborted');
    assert.equal(r.error?.name, 'AbortError', `rejected with the abort, not ${r.error ?? 'a result'}`);
  });

  it('still refuses a host that resolves to a blocked address when the signal is live', async () => {
    await assert.rejects(
      ssrf.assertUrlSafeResolved('https://rebinds.example.invalid/hook', {
        lookup: async () => [{ address: '169.254.169.254', family: 4 }], signal: new AbortController().signal,
      }),
      (err) => err instanceof ssrf.SsrfBlockedError);
  });
});

describe('a webhook retry whose resolver never answers fails at its timeout, and the next retry goes out (Q-366)', () => {
  const realLookup = dns.lookup;
  before(() => {
    // The system resolver the server's default lookup calls: the hanging host never answers, every other host resolves to a blocked
    // address, so the second retry is refused at once by the SSRF check and makes no connection.
    dns.lookup = (host, opts) => (host === HANGING_HOST ? neverAnswers() : Promise.resolve([{ address: '127.0.0.1', family: 4 }]));
  });
  after(() => { dns.lookup = realLookup; });

  it('the hung delivery ends at its timeout as an abort, and the poll\'s next tick delivers the next retry', async (t) => {
    const job = (n, webhookId) => ({
      _id: `job-${n}`, webhookId, body: '{}', event: 'entity.created', spaceId: 's', deliveryId: `d-${n}`,
      attempt: 2, scheduledAt: new Date(0), createdAt: new Date(0),
    });
    const ticks = [[job(1, 'sink-hangs')], [job(2, 'sink-answers')]];
    const delivered = new Map();
    const done = {};
    for (const id of ['job-1', 'job-2']) done[id] = new Promise(resolve => { done[`${id}:resolve`] = resolve; });
    const production = dispatcher.productionRetryPollDeps();
    const state = { dueCalls: 0 };
    const deps = {
      dueJobs: async () => ticks[state.dueCalls++] ?? [],
      removeJob: async () => {},
      getWebhook: async (id) => ({
        id, secret: 's', spaces: [], events: [], enabled: true,
        url: id === 'sink-hangs' ? `https://${HANGING_HOST}/hook` : 'https://answers.example.invalid/hook',
      }),
      deliver: async (sub, j) => {
        const started = Date.now();
        const result = await production.deliver(sub, j);
        delivered.set(j._id, { ms: Date.now() - started, result });
        done[`${j._id}:resolve`]();
        return result;
      },
      markSuccess: async () => {},
      markFailure: async () => false,
      requeue: async () => {},
    };
    const { worker, fire } = armedRetryWorker(dispatcher, deps, {});
    worker.job.start();
    t.after(() => worker.job.stop());

    await fire();
    const first = await within(DELIVERY_TIMEOUT_MS + MARGIN_MS, done['job-1']);
    assert.ok(first.settled,
      `the delivery whose resolver never answers was still running ${DELIVERY_TIMEOUT_MS + MARGIN_MS} ms after it started; its ${DELIVERY_TIMEOUT_MS} ms timeout did not end it`);
    const hung = delivered.get('job-1');
    assert.equal(hung.result.success, false, 'the hung delivery is a failure');
    assert.ok(hung.ms >= DELIVERY_TIMEOUT_MS - 500, `it ended at its timeout, not before it (${hung.ms} ms)`);
    assert.match(hung.result.error ?? '', /abort/i, `recorded as the abort: ${hung.result.error}`);
    assert.doesNotMatch(hung.result.error ?? '', /SSRF/i, 'not recorded as an SSRF refusal');

    await settle();
    await fire();
    const second = await within(MARGIN_MS, done['job-2']);
    assert.ok(second.settled, 'the poll\'s next tick did not deliver the next retry');
    assert.equal(state.dueCalls, 2, 'the next tick read the queue: it was not skipped behind the hung one');
    assert.match(delivered.get('job-2').result.error ?? '', /SSRF/i, 'the next retry reached its own SSRF check');
  });
});
