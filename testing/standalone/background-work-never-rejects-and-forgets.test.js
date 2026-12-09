/**
 * Background work never rejects for whoever waits on it, and is forgotten once it settles (Q-1096, bundle-446).
 *
 * ## The rules
 *
 * `server/src/util/background-work.ts` holds every piece of work the server starts and does not wait for, so a test and the shutdown can.
 *
 * 1. **A failure is logged once and leaves.** `startInBackground` catches a rejection, and a synchronous throw, logs one error line naming
 *    the kind and the key, and drops the entry; nothing becomes an unhandled rejection.
 * 2. **An entry leaves on success too**, and the registry keeps no value of the work.
 * 3. **Tracked work stays the caller's.** `trackInBackground` hands back the work's own value or rejection, logs nothing, and is gone
 *    before the caller resumes.
 * 4. **A follow-on started before its parent settles is waited for**; one armed on a timer is not (class c, a timer's next round).
 * 5. **Every wait is bounded by its caller.** `withinMs` is required; `backgroundSettledWithin` answers `pending` with each job's kind, key
 *    and age and never throws on the bound; `untilBackgroundSettled` throws `BackgroundStillRunning` naming each job.
 * 6. **A wait reads its own filter**: by key, by kind; work of another space is not waited for.
 * 7. **The kinds are a closed list**: an unknown kind is refused when the work starts, and in a wait's filter (a typo'd kind would match
 *    nothing and the wait would pass without waiting).
 * 8. **Work begun in the caller's turn is held with the same guard** (`holdInBackground`): registered at once, a failure logged once.
 * 9. **The test helper** (`testing/_shared/background-settled.mjs`) refuses a wait with neither a space nor a kind, and records its wait in
 *    the timing log as `waitFor` does.
 *
 * ## Seen red
 *
 * Before the module: `server/dist/util/background-work.js` does not exist, and every case fails naming it.
 *
 * Run: npm run build:server, then node --test testing/standalone/background-work-never-rejects-and-forgets.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { logLinesDuring } from './_log-lines.mjs';
import { WAIT_TIMING_ENV } from '../_shared/wait-for.mjs';

const MODULE = '../../server/dist/util/background-work.js';

let bg, missing;
const unhandled = [];
const onUnhandled = (reason) => { unhandled.push(String(reason)); };

/** A promise the case settles by hand. */
function held() {
  let release, fail;
  const promise = new Promise((resolve, reject) => { release = resolve; fail = reject; });
  return { promise, release, fail };
}

/** Let every promise job of this turn, and the unhandled-rejection pass, run. */
const drain = async () => { for (let i = 0; i < 4; i++) await new Promise(r => setImmediate(r)); };

const need = () => assert.ok(bg?.startInBackground, `${MODULE} cannot be loaded or exports no startInBackground: ${missing?.message ?? 'no module'}`);

describe('background work never rejects and forgets', () => {
  before(async () => {
    bg = await import(MODULE).catch((err) => { missing = err; return null; });
    process.on('unhandledRejection', onUnhandled);
  });
  after(() => { process.off('unhandledRejection', onUnhandled); });

  it('1. a rejection and a synchronous throw are each logged once, at error, and the entries leave', async () => {
    need();
    const { lines } = await logLinesDuring(async () => {
      bg.startInBackground('audit-row', 'bg-s1', async () => { throw new Error('store-down'); });
      bg.startInBackground('kg-snapshot', null, () => { throw new Error('threw-at-once'); });
      await bg.untilBackgroundSettled({ kind: ['audit-row', 'kg-snapshot'] }, 2_000);
      await drain();
    });
    const failed = lines.filter(l => /store-down|threw-at-once/.test(l));
    assert.equal(failed.length, 2, `one line per failure: ${JSON.stringify(lines)}`);
    assert.match(failed.find(l => /store-down/.test(l)), /audit-row of 'bg-s1' failed: .*store-down/);
    assert.match(failed.find(l => /threw-at-once/.test(l)), /kg-snapshot failed: .*threw-at-once/);
    assert.ok(failed.every(l => /error/i.test(l)), `logged at error: ${failed.join(' | ')}`);
    assert.deepEqual(bg.backgroundWorkInFlight({ kind: ['audit-row', 'kg-snapshot'] }), []);
    assert.deepEqual(unhandled, [], 'a failed start became an unhandled rejection');
  });

  it('2. an entry leaves on success, and the start returns nothing', async () => {
    need();
    const h = held();
    const returned = bg.startInBackground('audit-row', 'bg-s2', () => h.promise);
    assert.equal(returned, undefined);
    assert.deepEqual(bg.backgroundWorkInFlight({ key: 'bg-s2' }).map(j => [j.kind, j.key]), [['audit-row', 'bg-s2']]);
    h.release({ big: 'value' });
    await bg.untilBackgroundSettled({ key: 'bg-s2' }, 2_000);
    assert.deepEqual(bg.backgroundWorkInFlight({ key: 'bg-s2' }), []);
  });

  it('3. tracked work hands back its own value and rejection, logs nothing, and is gone before the caller resumes', async () => {
    need();
    const { lines } = await logLinesDuring(async () => {
      assert.equal(await bg.trackInBackground('sync-cycle', null, Promise.resolve(7)), 7);
      assert.equal(bg.backgroundWorkInFlight({ kind: 'sync-cycle' }).length, 0, 'still counted after the caller resumed');
      await assert.rejects(bg.trackInBackground('sync-cycle', null, Promise.reject(new Error('cycle-failed'))), /cycle-failed/);
      assert.equal(bg.backgroundWorkInFlight({ kind: 'sync-cycle' }).length, 0);
      await drain();
    });
    assert.deepEqual(lines.filter(l => /cycle-failed/.test(l)), [], 'a tracked rejection is the caller\'s, not logged');
    assert.deepEqual(unhandled, []);
  });

  it('4. a follow-on started before its parent settles is waited for; one armed on a timer is not', async () => {
    need();
    const child = held();
    let childDone = false;
    bg.startInBackground('schema-convert', 'bg-s4', async () => {
      bg.startInBackground('unit-stamp', 'bg-s4', async () => { await child.promise; childDone = true; });
    });
    const waiting = bg.untilBackgroundSettled({ key: 'bg-s4' }, 2_000);
    await drain();
    assert.equal(childDone, false);
    child.release();
    await waiting;
    assert.equal(childDone, true, 'the wait ended before the follow-on did');

    const timerChild = held();
    let timer;
    bg.startInBackground('converted-restamp', 'bg-s4t', async () => {
      // The next round is armed far out and cleared below: the wait must end while it is still armed.
      timer = setTimeout(() => bg.startInBackground('converted-restamp', 'bg-s4t', () => timerChild.promise), 60_000);
    });
    await bg.untilBackgroundSettled({ key: 'bg-s4t' }, 2_000);
    assert.deepEqual(bg.backgroundWorkInFlight({ key: 'bg-s4t' }), [], 'a timer\'s next round is not this wait\'s work');
    clearTimeout(timer);
    timerChild.release();
  });

  it('5. withinMs bounds every wait: the verdict names what is pending, the test wait throws naming it; no bound is refused', async () => {
    need();
    const h = held();
    bg.startInBackground('audit-row', 'bg-s5', () => h.promise);
    const verdict = await bg.backgroundSettledWithin({ key: 'bg-s5' }, 30);
    assert.equal(verdict.finished, false);
    assert.deepEqual(verdict.pending.map(j => [j.kind, j.key]), [['audit-row', 'bg-s5']]);
    assert.ok(verdict.pending[0].ageMs >= 0);
    await assert.rejects(bg.untilBackgroundSettled({ key: 'bg-s5' }, 30),
      (err) => err instanceof bg.BackgroundStillRunning && /audit-row of 'bg-s5' \(\d+ ?ms\)/.test(err.message));
    await assert.rejects(async () => bg.backgroundSettledWithin({ key: 'bg-s5' }), TypeError, 'a wait with no bound');
    await assert.rejects(async () => bg.untilBackgroundSettled({ key: 'bg-s5' }), TypeError, 'a test wait with no bound');
    h.release();
    assert.deepEqual(await bg.backgroundSettledWithin({ key: 'bg-s5' }, 2_000), { finished: true });
  });

  it('6. a wait reads its filter: another space\'s work, or another kind, is not waited for', async () => {
    need();
    const other = held();
    bg.startInBackground('audit-row', 'bg-s6-other', () => other.promise);
    bg.startInBackground('ttl-index', 'bg-s6', () => other.promise);
    assert.deepEqual(await bg.backgroundSettledWithin({ key: 'bg-s6', kind: 'audit-row' }, 1_000), { finished: true });
    assert.equal((await bg.backgroundSettledWithin({ key: 'bg-s6' }, 20)).finished, false);
    other.release();
    await bg.untilBackgroundSettled({ key: 'bg-s6' }, 2_000);
    await bg.untilBackgroundSettled({ key: 'bg-s6-other' }, 2_000);
  });

  it('7. an unknown kind is refused when the work starts, and the kinds are a frozen list', () => {
    need();
    assert.throws(() => bg.startInBackground('no-such-kind', null, async () => {}), TypeError);
    assert.throws(() => bg.trackInBackground('no-such-kind', null, Promise.resolve()), TypeError);
    assert.ok(Object.isFrozen(bg.BACKGROUND_KINDS) && bg.BACKGROUND_KINDS.includes('audit-row'));
  });

  it('9. work begun in the caller\'s turn is held at once, never rejects, logs a failure once and leaves on both outcomes (holdInBackground)', async () => {
    need();
    assert.equal(typeof bg.holdInBackground, 'function', 'util/background-work.ts exports no holdInBackground: a site that begins its work itself has only the begin-later start');
    const ok = held();
    assert.equal(bg.holdInBackground('audit-row', 'bg-s9', ok.promise), undefined);
    assert.deepEqual(bg.backgroundWorkInFlight({ key: 'bg-s9' }).map(j => [j.kind, j.key]), [['audit-row', 'bg-s9']], 'not registered in the caller\'s own turn');
    ok.release();
    await bg.untilBackgroundSettled({ key: 'bg-s9' }, 2_000);
    assert.deepEqual(bg.backgroundWorkInFlight({ key: 'bg-s9' }), []);
    const { lines } = await logLinesDuring(async () => {
      bg.holdInBackground('kg-snapshot', 'bg-s9', Promise.reject(new Error('held-store-down')));
      await bg.untilBackgroundSettled({ key: 'bg-s9' }, 2_000);
      await drain();
    });
    const failed = lines.filter(l => /held-store-down/.test(l));
    assert.equal(failed.length, 1, `one line for the failure: ${JSON.stringify(lines)}`);
    assert.match(failed[0], /kg-snapshot of 'bg-s9' failed: .*held-store-down/);
    assert.deepEqual(unhandled, [], 'a held rejection became an unhandled rejection');
    assert.throws(() => bg.holdInBackground('no-such-kind', null, Promise.resolve()), TypeError);
  });

  it('10. an unknown kind in a wait\'s filter throws, in every function that takes a filter: a typo would otherwise match nothing and pass without waiting', async () => {
    need();
    const typo = { kind: 'audit-rows' };
    assert.throws(() => bg.backgroundWorkInFlight(typo), TypeError);
    assert.throws(() => bg.backgroundWorkInFlight({ kind: ['audit-row', 'audit-rows'] }), TypeError);
    await assert.rejects(async () => bg.backgroundSettledWithin(typo, 20), TypeError);
    await assert.rejects(async () => bg.backgroundSettledWithin({ kind: ['no-such'] }, 20), TypeError);
    await assert.rejects(async () => bg.untilBackgroundSettled(typo, 20), TypeError);
    assert.deepEqual(bg.backgroundWorkInFlight({ kind: 'audit-row', key: 'bg-s10-none' }), [], 'a known kind is still read');
  });

  it('11. the test helper refuses a wait with neither space nor kind, and records its wait in the timing log', async () => {
    need();
    const { backgroundSettled } = await import('../_shared/background-settled.mjs');
    await assert.rejects(backgroundSettled({}, { what: 'everything' }), /space or a kind/);
    const dir = mkdtempSync(join(tmpdir(), 'b446-bg-'));
    const file = join(dir, 'waits.jsonl');
    const saved = process.env[WAIT_TIMING_ENV];
    process.env[WAIT_TIMING_ENV] = file;
    try {
      const h = held();
      bg.startInBackground('audit-row', 'bg-s8', () => h.promise);
      setImmediate(() => h.release());
      await backgroundSettled({ space: 'bg-s8' }, { what: 'the audit row of bg-s8' });
      const h2 = held();
      bg.startInBackground('audit-row', 'bg-s8', () => h2.promise);
      await assert.rejects(backgroundSettled({ space: 'bg-s8', kind: 'audit-row' }, { what: 'a row that never lands', timeout: 30 }), /audit-row of 'bg-s8'/);
      h2.release();
      const waits = readFileSync(file, 'utf8').trim().split('\n').map(l => JSON.parse(l));
      assert.deepEqual(waits.map(w => [w.type, w.what, w.held]), [['wait', 'the audit row of bg-s8', true], ['wait', 'a row that never lands', false]]);
      assert.ok(waits.every(w => typeof w.ms === 'number'));
    } finally {
      if (saved === undefined) delete process.env[WAIT_TIMING_ENV]; else process.env[WAIT_TIMING_ENV] = saved;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
