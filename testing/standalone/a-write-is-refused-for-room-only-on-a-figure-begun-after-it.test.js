/**
 * What `RoomLedger` measures, when, and what it does without a measurement (Q-982).
 *
 * ## The rules
 *
 *  1. A write that fits by the kept figure is not kept waiting for a measurement; the figure is renewed behind it, 10 s after the last one at the
 *     earliest and never sooner than ten times as long as the last one took.
 *  2. A write that does not fit by it is refused only on a figure whose measurement began after the question. All who wait at one moment share one.
 *  3. What a write replaces is read only when the write does not fit without it, or comes near a limit: then it is promised only what it adds.
 *  4. A write that makes nothing bigger passes at any figure.
 *  5. What a writer promised counts until a measurement begun after its end has seen it, and never twice in a refusal.
 *  6. What arrives from another member is turned away by the kept figure, however old, since it comes again; only a first figure is waited for. Behind the
 *     refusal what can be freed is freed and the figure is renewed, and the store has its rest after it as after any other. Also after a first figure
 *     nothing is waited for that has yet to be freed: what arrives can hold a turn that others wait for.
 *  7. A measurement that fails, or takes over 5 s, refuses nobody, and it is said. While one hangs, nobody waits for it a second time. While one hangs, and
 *     for 10 s after one failed, however long that took, the store gives no figure: what arrives then passes at once, whether a kept figure stands or not.
 *  8. A figure that is off lets through and refuses by what it says, and corrects itself with the next measurement.
 *  9. Who only says how full it is gets a figure of the age it asks for, and does not ask a store again that has just failed.
 *
 * The orders these rules can meet in are the seeded checker's (`promised-room-never-passes-a-limit-in-any-order`); here each rule stands alone.
 *
 * Run: node --test testing/standalone/a-write-is-refused-for-room-only-on-a-figure-begun-after-it.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { importOrFail } from '../_shared/import-or-fail.mjs';
import { createVirtualTime } from './_virtual-time.mjs';

const LIMIT = [{ name: 'space', bytes: 100 }];
const HANGS = () => new Promise(() => {});

/** A ledger over virtual time whose measurement is `stored` as it stands at its begin, `takes` ms long. */
async function ledgerOf({ brain = 0, files = 0, takes = 10, measure } = {}) {
  const { RoomLedger } = await importOrFail('server/dist/quota/room-ledger.js', 'the decision whether there is room for a write');
  const time = createVirtualTime();
  /** Lets virtual time pass: no clock of the machine is waited for. */
  const pass = time.sleep;
  const it = { time, pass, stored: { brain, files }, takes, measured: 0, said: [], measure };
  it.ledger = new RoomLedger({
    now: time.now,
    within: (work, ms) => Promise.race([work.then((value) => ({ finished: true, value })), pass(ms).then(() => ({ finished: false }))]),
    unmeasured: (why) => { it.said.push(why); },
    measure: async () => {
      it.measured++;
      if (it.measure) return it.measure();
      const figure = { ...it.stored };
      await pass(it.takes);
      return figure;
    },
  });
  it.ask = (growth, opts) => time.drive(it.ledger.ask(growth, LIMIT, opts), { stepMs: 10 });
  return it;
}
/** The same with a figure already kept. */
async function measured(of) {
  const it = await ledgerOf(of);
  (await it.ask({ brain: 1 })).held.cancel();
  assert.equal(it.measured, 1, 'fixture: the first question measures, nothing was known');
  return it;
}

describe('a write that fits by the kept figure', () => {
  it('passes at once, and the figure is renewed behind it after 10 s, not before', async () => {
    const it_ = await measured({ brain: 50 });
    assert.ok(await it_.time.settledWithoutWaiting(it_.ledger.ask({ brain: 10 }, LIMIT)), 'it waited for a measurement');
    await it_.time.advance(9_000);
    await it_.ask({ brain: 1 });
    assert.equal(it_.measured, 1, 'renewed before 10 s had passed');
    await it_.time.advance(1_500);
    await it_.ask({ brain: 1 });
    await it_.time.advance(50);
    assert.equal(it_.measured, 2, 'not renewed after 10 s');
  });

  it('leaves a store that answers slowly ten times as long alone as its last measurement took', async () => {
    const it_ = await measured({ brain: 50, takes: 3_000 });
    await it_.time.advance(29_000);
    await it_.ask({ brain: 1 });
    await it_.time.advance(100);
    assert.equal(it_.measured, 1, 'measured again after 29 s, though the last one took 3 s');
    await it_.time.advance(1_500);
    await it_.ask({ brain: 1 });
    await it_.time.advance(100);
    assert.equal(it_.measured, 2);
  });
});

describe('a write that does not fit by the kept figure', () => {
  it('passes at once after a delete: it is judged by a measurement begun after it asked', async () => {
    const it_ = await measured({ brain: 95 });
    it_.stored.brain = 10;
    assert.ok((await it_.ask({ brain: 20 })).held, 'refused by a figure from before the delete');
    assert.equal(it_.measured, 2);
  });

  it('is refused with the limit it met and what it would have taken', async () => {
    const it_ = await measured({ brain: 60, files: 35 });
    const { short } = await it_.ask({ brain: 20 });
    assert.deepEqual(short, { limit: LIMIT[0], wouldTake: 115 });
  });

  it('shares its measurement with all who wait, and one that began before it is not enough', async () => {
    const it_ = await measured({ brain: 95, takes: 100 });
    const first = it_.ledger.ask({ brain: 20 }, LIMIT);
    await it_.time.advance(50);
    // Asked while the first one's measurement runs: that one read the store before these asked.
    it_.stored.brain = 10;
    const later = [it_.ledger.ask({ brain: 20 }, LIMIT), it_.ledger.ask({ brain: 20 }, LIMIT)];
    const [a, b, c] = await it_.time.drive(Promise.all([first, ...later]), { stepMs: 10 });
    assert.ok(a.short, 'the first was judged by what stood when it asked');
    assert.ok(b.held && c.held, 'refused on a measurement that began before the question');
    assert.equal(it_.measured, 3, 'the two that waited together share one measurement');
  });

  it('is asked what it replaces only then, and passes when that makes the room', async () => {
    const it_ = await measured({ brain: 90 });
    let read = 0;
    const replaced = async () => { read++; return { brain: 30 }; };
    assert.ok((await it_.ask({ brain: 5, replaced })).held);
    assert.equal(read, 0, 'what it replaces was read although it fits');
    assert.ok((await it_.ask({ brain: 30, replaced })).held, '30 for 30 makes nothing bigger');
    assert.equal(read, 1);
    assert.ok((await it_.ask({ brain: 60, replaced })).short, '60 for 30 needs 30, and there is no room for it');
  });

  it('passes when something could be freed for it, which is asked for once', async () => {
    const it_ = await measured({ brain: 95 });
    let freed = 0;
    const makeRoom = async () => { freed++; if (freed > 1) return false; it_.stored.brain = 40; return true; };
    assert.ok((await it_.ask({ brain: 20 }, { makeRoom })).held);
    assert.equal(freed, 1);
    it_.stored.brain = 95;
    assert.ok((await it_.ask({ brain: 50 }, { makeRoom })).short);
    assert.equal(freed, 2);
  });
});

it('a write that makes nothing bigger passes far over the limit', async () => {
  const it_ = await measured({ brain: 90 });
  it_.stored.brain = 500;
  await it_.time.advance(11_000); await it_.ask({ brain: 1 }); await it_.time.advance(50);
  assert.ok((await it_.ask({ brain: 0 })).held);
  assert.ok((await it_.ask({ files: -20, brain: 5 })).held, 'less in one part than more in the other');
  assert.ok((await it_.ask({ brain: 1 })).short, 'and one byte more does not');
});

describe('what a writer promised', () => {
  it('counts for the next one while it runs, and one of two is refused when there is room for one', async () => {
    const it_ = await measured({ brain: 50 });
    const answers = await it_.time.drive(Promise.all([it_.ledger.ask({ brain: 40 }, LIMIT), it_.ledger.ask({ brain: 40 }, LIMIT)]), { stepMs: 1 });
    assert.deepEqual(answers.map((a) => Boolean(a.held)), [true, false]);
  });

  it('counts after its end until a measurement begun later has seen it', async () => {
    const it_ = await measured({ brain: 50 });
    const { held } = await it_.ask({ brain: 40 });
    it_.stored.brain = 90; held.end();
    it_.measure = HANGS;
    const { held: passed } = await it_.time.drive(it_.ledger.ask({ brain: 5 }, LIMIT), { stepMs: 1 });
    assert.ok(passed, '50 kept, 40 landed and 5 asked');
    assert.ok(await it_.time.settledWithoutWaiting(it_.ledger.ask({ brain: 1 }, LIMIT)));
    assert.equal(it_.said.length, 0, 'none of them needed a measurement');
    void it_.ledger.ask({ brain: 20 }, LIMIT);
    await it_.time.advance(10);
    assert.equal(it_.measured, 2, '50 kept and 40 landed leave no room for 20, so a measurement is asked for');
  });

  it('is not counted twice when it lands while a measurement runs', async () => {
    const it_ = await measured({ brain: 40, takes: 100 });
    const { held } = await it_.ask({ brain: 30 });
    // 10 deleted and the 30 written, but the operation is still open when the next one's measurement begins.
    it_.stored.brain = 60;
    const next = it_.ledger.ask({ brain: 25, files: 10 }, LIMIT);
    await it_.time.advance(50);
    held.end();
    const answer = await it_.time.drive(next, { stepMs: 10 });
    assert.ok(answer.held, '60 stored and 35 asked fit; 60 measured, 30 landed and 35 asked count the 30 twice');
  });

  it('lands in parts, and is gone when it is cancelled', async () => {
    const it_ = await measured({ files: 20 });
    const { held } = await it_.ask({ files: 60 });
    held.landed({ files: 40 });
    it_.stored.files = 60;
    await it_.time.advance(11_000); await it_.ask({ files: 1 }); await it_.time.advance(50);
    assert.ok((await it_.ask({ files: 25 })).short, '60 stored, 20 of the promise to come and 25 asked');
    held.cancel();
    assert.ok((await it_.ask({ files: 25 })).held);
    const before = it_.measured;
    held.end(); held.landed({ files: 20 });
    assert.ok((await it_.ask({ files: 13 })).held);
    assert.equal(it_.measured, before, 'an end after the end was counted: the question had to be measured');
  });

  it('is no bound for what counts: what is written beyond it takes room too', async () => {
    const it_ = await measured({ files: 40 });
    const { held } = await it_.ask({ files: 0 });
    it_.stored.files = 90; held.landed({ files: 50 });
    assert.ok((await it_.ask({ files: 20 })).short, '90 stored and 20 asked');
    it_.stored.files = 40; held.cancel();
    assert.ok((await it_.ask({ files: 20 })).held, 'what was written is gone again');
  });
});

/*
 * An upload in parts asks when its first part comes, and again when all are here: only then is it known what the whole file brings. `had` is what it was
 * promised before, `stored` how much of it is written by now.
 */
describe('an operation that is asked again', () => {
  /** 40 stored, and an operation that was promised `promised` of which `landed` are written. */
  const begun = async (promised, landed) => {
    const it_ = await measured({ files: 40 });
    const { held } = await it_.ask({ files: promised });
    held.landed({ files: landed });
    it_.stored.files += landed;
    return { ...it_, held };
  };

  it('is asked only for what goes beyond what it was promised', async () => {
    const it_ = await begun(30, 30);
    const again = (files) => it_.ask({ files }, { had: { files: 30, brain: 0 }, stored: { files: 30 } });
    const { short } = await again(61);
    assert.deepEqual(short && [short.limit.name, short.wouldTake], ['space', 101], '40 and 61 are one too many');
    const { held } = await again(60);
    assert.ok(held, '40 and 60 fit, and 30 of them are stored');
    held.cancel();
    assert.ok((await again(30)).held, 'it is promised that much already');
  });

  it('is not asked for what it was promised, also when the space is over its limit by now', async () => {
    const it_ = await begun(30, 30);
    it_.stored.files = 500;
    it_.ledger.outdate();
    assert.ok((await it_.ask({ files: 1 })).short, 'fixture: the figure that is kept from here on is over the limit');
    const again = (files) => it_.ask({ files }, { had: { files: 30, brain: 0 }, stored: { files: 30 } });
    assert.ok((await again(30)).held);
    assert.ok((await again(10)).held, 'nor when it brings less than it was promised');
    assert.ok((await again(31)).short, 'control: one byte beyond the promise is asked for');
  });

  it('does not count twice what is written beyond what it was promised', async () => {
    // It was to bring nothing, since the file lies here already; its parts are written all the same.
    const it_ = await begun(0, 50);
    const again = (files, stored = 50) => it_.ask({ files }, { had: { files: 0, brain: 0 }, stored: { files: stored } });
    const { held } = await again(60);
    assert.ok(held, '90 stored, and 10 of the 60 are still to come');
    assert.ok((await it_.ask({ files: 1 })).short, 'those 10 are promised');
    held.cancel();
    assert.ok((await again(61)).short, '90 stored and 11 to come');
  });

  it('is told what it takes the place of, and is asked for the difference', async () => {
    const it_ = await begun(0, 50);
    const again = (files, gone) => it_.ask({ files, replaced: async () => ({ files: gone }) }, { had: { files: 0, brain: 0 }, stored: { files: 50 } });
    assert.ok((await again(80, 20)).held, '90 stored, and 80 less 20 bring 10 more than what is stored of it');
    assert.ok((await again(80, 19)).short);
  });
});

it('near a limit a write is promised only what it adds: what it replaces would count twice until the next measurement', async () => {
  const it_ = await measured({ brain: 50 });
  let read = 0;
  const replacing = (brain) => it_.ask({ brain, replaced: async () => { read++; return { brain }; } }, { near: [{ name: 'space', bytes: 90 }] });
  (await replacing(20)).held.cancel();
  assert.equal(read, 0, 'what it replaces was read far below the limit');
  assert.ok((await replacing(45)).held);
  assert.equal(it_.ledger.used('space'), 50, 'a replacement of the same size is told as growth');
});

describe('an arriving page', () => {
  const arriving = { arriving: true };
  /** The same with the rest over that the store has after its measurement. */
  const rested = async (of) => { const it_ = await measured(of); await it_.time.advance(1_000); return it_; };

  it('does not wait for a newer figure: the kept one decides, and the next page finds the renewed one', async () => {
    const it_ = await rested({ brain: 95 });
    it_.stored.brain = 10;
    const page = it_.ledger.ask({ brain: 20 }, LIMIT, arriving);
    assert.ok(await it_.time.settledWithoutWaiting(page), 'it waited');
    assert.ok((await page).short);
    await it_.time.advance(50);
    assert.ok((await it_.ledger.ask({ brain: 20 }, LIMIT, arriving)).held);
  });

  it('waits for the first figure, or whatever arrives first after a start would be stored past every limit', async () => {
    const it_ = await ledgerOf({ brain: 95 });
    assert.ok((await it_.ask({ brain: 20 }, arriving)).short);
    assert.equal(it_.measured, 1);
  });

  it('passes on a full store when it takes the place of what is stored, or it would hold its sender for ever', async () => {
    const it_ = await measured({ brain: 99 });
    assert.ok((await it_.ledger.ask({ brain: 20 }, LIMIT, arriving)).short, 'fixture: a page that replaces nothing has no room');
    const page = it_.ledger.ask({ brain: 20, replaced: async () => ({ brain: 20 }) }, LIMIT, arriving);
    assert.ok(await it_.time.settledWithoutWaiting(page), 'it waited for a measurement');
    assert.ok((await page).held);
  });

  it('has the store measured again behind it, and many that find no room leave the store its rest', async () => {
    const it_ = await rested({ brain: 95, takes: 100 });
    for (let i = 0; i < 40; i++) {
      assert.ok((await it_.ledger.ask({ brain: 20 }, LIMIT, arriving)).short);
      await it_.time.advance(100);
    }
    // 4 s of refusals: a measurement of 0.1 s, then a second without one.
    assert.ok(it_.measured >= 3 && it_.measured <= 6, `${it_.measured} measurements`);
  });

  it('has what can be freed removed behind it, so the next page finds the room', async () => {
    const it_ = await rested({ brain: 95 });
    let freed = 0;
    const makeRoom = async () => { freed++; it_.stored.brain = 10; return true; };
    const page = it_.ledger.ask({ brain: 20 }, LIMIT, { arriving: true, makeRoom });
    assert.ok(await it_.time.settledWithoutWaiting(page), 'it waited');
    assert.ok((await page).short);
    await it_.time.advance(50);
    assert.ok((await it_.ledger.ask({ brain: 20 }, LIMIT, { arriving: true, makeRoom })).held, 'nothing was freed for a member');
    assert.equal(freed, 1);
  });

  it('that waited for the first figure is refused by it, and what can be freed is removed behind that too', async () => {
    const it_ = await ledgerOf({ brain: 95 });
    const FREEING = 60_000, asked = it_.time.now();
    const makeRoom = async () => { await it_.pass(FREEING); it_.stored.brain = 10; return true; };
    assert.ok((await it_.ask({ brain: 20 }, { arriving: true, makeRoom })).short, 'it waited until room was made');
    assert.ok(it_.time.now() - asked < FREEING, 'it was refused only after room was made');
    await it_.time.advance(FREEING + 1_000);
    assert.ok((await it_.ledger.ask({ brain: 20 }, LIMIT, { arriving: true, makeRoom })).held, 'nothing was freed for a member');
  });

  it('has the store left its rest behind the first figure too, where nothing could be freed', async () => {
    const it_ = await ledgerOf({ brain: 95, takes: 1_000 });
    assert.ok((await it_.ask({ brain: 20 }, { arriving: true, makeRoom: async () => false })).short);
    await it_.time.advance(5_000);
    assert.equal(it_.measured, 1, 'measured again at once, although nothing had changed');
  });

  for (const [how, measure] of [['fails', async () => { throw new Error('the store did not answer'); }], ['hangs', HANGS]]) {
    it(`is not turned away for ever by an old figure: once the measurement behind it ${how}, it passes and that is said`, async () => {
      const it_ = await rested({ brain: 95 });
      it_.measure = measure;
      assert.ok((await it_.ledger.ask({ brain: 20 }, LIMIT, arriving)).short, 'fixture: the kept figure has no room');
      await it_.time.advance(6_000);
      assert.ok((await it_.ask({ brain: 20 }, arriving)).held);
      assert.equal(it_.said.length, 1);
    });
  }

  const FAILS_AFTER = 3_000;
  /** A store that says after a while that it has no answer. */
  const failingSlowly = (it_) => async () => { await it_.pass(FAILS_AFTER); throw new Error('the store did not answer'); };

  it('does not wait for a store that fails after a while, however many arrive; 10 s later the kept figure decides, and the store is asked again behind it', async () => {
    const it_ = await rested({ brain: 95 });
    it_.measure = failingSlowly(it_);
    const page = () => it_.ledger.ask({ brain: 20 }, LIMIT, arriving);
    assert.ok((await page()).short, 'fixture: the kept figure has no room');
    await it_.time.advance(FAILS_AFTER + 100);
    for (let i = 0; i < 3; i++) {
      const next = page();
      assert.ok(await it_.time.settledWithoutWaiting(next), `page ${i + 1} waited for the store`);
      (await next).held.cancel();
    }
    assert.equal(it_.measured, 2, 'the store has no rest after a failure');
    await it_.time.advance(10_000);
    assert.ok((await page()).short, `a failure of ${FAILS_AFTER} ms lets everything pass for longer than 10 s`);
    await it_.time.advance(100);
    assert.equal(it_.measured, 3, 'the store is never asked again');
  });

  it('does not wait for that store either when the kept figure cannot be used, since something was stored without asking', async () => {
    const it_ = await rested({ brain: 10 });
    it_.measure = failingSlowly(it_);
    (await it_.ask({ brain: 95 })).held.cancel();
    it_.ledger.outdate();
    const page = it_.ledger.ask({ brain: 20 }, LIMIT, arriving);
    assert.ok(await it_.time.settledWithoutWaiting(page), 'it waited for a store that had just failed');
    assert.ok((await page).held);
  });
});

describe('who only says how full it is', () => {
  const MINUTE = 60_000;
  it('gets the kept figure while it is young enough, and waits for a newer one when it is not', async () => {
    const it_ = await measured({ brain: 95 });
    it_.stored.brain = 10;
    assert.ok(await it_.time.settledWithoutWaiting(it_.ledger.known(5 * MINUTE)), 'it waited though the figure is new');
    assert.equal(it_.ledger.used('space'), 95);
    await it_.time.advance(6 * MINUTE);
    assert.equal(await it_.time.settledWithoutWaiting(it_.ledger.known(5 * MINUTE)), false, 'it was told a figure of six minutes ago');
    await it_.time.advance(50);
    assert.equal(it_.ledger.used('space'), 10);
  });

  it('does not ask a store again that has just failed: the write before it has waited for it already', async () => {
    const it_ = await ledgerOf({ measure: async () => { throw new Error('the store did not answer'); } });
    assert.ok((await it_.ask({ brain: 20 })).held);
    await it_.time.drive(it_.ledger.known(5 * MINUTE), { stepMs: 10 });
    assert.equal(it_.measured, 1, 'measured a second time for the same write');
    await it_.time.advance(11_000);
    await it_.time.drive(it_.ledger.known(5 * MINUTE), { stepMs: 10 });
    assert.equal(it_.measured, 2, 'never asked again after a failure');
  });
});

describe('a measurement that gives no figure', () => {
  it('refuses nobody when it fails, and says why', async () => {
    const it_ = await measured({ brain: 95 });
    it_.measure = async () => { throw new Error('the store did not answer'); };
    assert.ok((await it_.ask({ brain: 20 })).held);
    assert.equal(it_.said.length, 1);
    assert.match(String(it_.said[0]), /did not answer/);
  });

  it('refuses nobody when it hangs: the first waits 5 s, those after it not at all', async () => {
    const it_ = await measured({ brain: 95 });
    it_.measure = HANGS;
    const first = it_.ledger.ask({ brain: 20 }, LIMIT);
    await it_.time.advance(4_900);
    assert.equal(await it_.time.settledWithoutWaiting(first), false, 'it did not wait for the figure');
    await it_.time.advance(200);
    assert.ok((await first).held);
    assert.ok(await it_.time.settledWithoutWaiting(it_.ledger.ask({ brain: 20 }, LIMIT)), 'the next one waited for a measurement known to hang');
    assert.equal(it_.measured, 2, 'and none was started beside it');
  });

  it('is taken when it comes late', async () => {
    const it_ = await measured({ brain: 95 });
    it_.takes = 7_000; it_.stored.brain = 10;
    assert.ok((await it_.ask({ brain: 20 })).held);
    await it_.time.advance(3_000);
    assert.ok(await it_.time.settledWithoutWaiting(it_.ledger.ask({ brain: 30 }, LIMIT)), 'the figure that came after 7 s was thrown away');
    assert.equal(it_.said.length, 1);
  });
});

describe('something large that was stored without asking (a restore)', () => {
  it('is seen by the next write: it waits for a new figure, though the kept one had room for it', async () => {
    const it_ = await measured({ brain: 10 });
    it_.stored.brain = 95;
    it_.ledger.outdate();
    assert.ok((await it_.ask({ brain: 20 })).short, 'passed by a figure from before the restore');
    assert.equal(it_.measured, 2);
    assert.ok(await it_.time.settledWithoutWaiting(it_.ledger.ask({ brain: 1 }, LIMIT)), 'the figure measured since was not kept');
  });

  it('is not taken for seen by a measurement that began before it', async () => {
    const it_ = await measured({ brain: 10, takes: 100 });
    // Too much by the kept figure, so a measurement begins, and it reads the store before the restore lands.
    const first = it_.ledger.ask({ brain: 95 }, LIMIT);
    await it_.time.advance(50);
    it_.stored.brain = 95;
    it_.ledger.outdate();
    const [, later] = await it_.time.drive(Promise.all([first, it_.ledger.ask({ brain: 20 }, LIMIT)]), { stepMs: 10 });
    assert.ok(later.short, 'passed by the figure that was being read while the restore landed');
  });
});

it('a figure that is off decides by what it says, and the next right one corrects it', async () => {
  // As after a hard stop of the database: its sizes are off by what the last minute wrote.
  const low = await measured({ brain: 40 });
  assert.ok((await low.ask({ brain: 50 })).held, 'too low: a write within the limit by that figure passes');
  const high = await measured({ brain: 98 });
  const { short } = await high.ask({ brain: 10 });
  assert.equal(short.wouldTake, 108, 'too high: refused, and the figure is named');
  assert.ok((await high.ask({ brain: 0 })).held, 'a delete passes');
  high.stored.brain = 40;
  assert.ok((await high.ask({ brain: 10 })).held, 'the same write passes once the figure is right');
});
