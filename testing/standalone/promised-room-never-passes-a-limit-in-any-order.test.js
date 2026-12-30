/**
 * Room that is promised to writers never passes the limit, in whatever order they ask, write, end and delete (Q-982).
 *
 * ## The rule
 *
 * `RoomLedger` (`quota/room-ledger.ts`) decides whether an operation that makes a space bigger may run. It knows a figure that was measured some
 * time ago and what it has promised since. Two things have to hold in every order of events:
 *
 *  - **Never too much:** while every measurement comes back, what is stored never passes the limit, whatever runs at one moment.
 *  - **Never refused without cause:** a refusal rests on a measurement that began after the question, and at no moment while the question was open
 *    was there room for it beside what was stored and promised. What arrives from another member is the exception: an older figure may refuse it, and it is
 *    taken with its second try once there is room, or with its third when the first came while the store had its rest from a measurement.
 *
 * Both hold for a write that replaces something too, near a limit and far from it: it is promised at least what it adds.
 *
 * And every question is answered, also when a measurement fails or never comes back; then nobody is refused for it.
 *
 * ## How it is checked
 *
 * A model of a store, with writers and deletes drawn from a seed, runs over virtual time against the real ledger. A measurement reads the store at
 * one instant between its begin and its end, as a real one does. The two oracles are computed from the model alone: they know what is stored and
 * whose operation is open, and nothing of the ledger's own sums. A failing run is cut down to the operations it needs and printed with its seed.
 *
 * Each mix states the least share of its questions that has to pass and, where the space is short, the least that has to be refused: a ledger that
 * refuses everything, or nothing, fails here.
 *
 * Run: node --test testing/standalone/promised-room-never-passes-a-limit-in-any-order.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { importOrFail } from '../_shared/import-or-fail.mjs';
import { random } from './_made-up-hierarchies.mjs';
import { createVirtualTime } from './_virtual-time.mjs';

const SEEDS = 60;
/** The time between two tries of a member. */
const CYCLE_MS = 60_000;
/** The store rests for this many times as long as a measurement took (`REST_PER_MEASURED` in `quota/room-ledger.ts`). */
const REST_PER_MEASURED = 10;
/** The whole and the files' own share, in bytes: small numbers, the ledger only adds and compares. */
const LIMITS = [{ name: 'space', bytes: 1000 }, { name: 'files', bytes: 600 }];
const COVERS = { space: (a) => a.files + a.brain, files: (a) => a.files };
/** From here on what a write replaces is read before it is promised anything, as the server asks it. */
const NEAR = LIMITS.map(({ name, bytes }) => ({ name, bytes: bytes * 0.9 }));

/**
 * `start`: what the space holds first. `grows`: the size of a write. `span`: the time in which all begin. `runs`: how long a write takes. `reads`: how
 * long a measurement takes. `fails`: the share of measurements that fail. `replaces`: the share of writes that take the place of something stored.
 * `arrives`: the share that comes from another member. `passes` and `refuses`: the least share of the questions, over all seeds.
 */
const MIXES = {
  'a space with plenty of room': { start: 50, writes: 10, deletes: 2, grows: [1, 40], span: 60_000, runs: [5, 400], reads: [5, 60], passes: 1, refuses: 0 },
  'steady writes and deletes near the limit': { start: 850, writes: 24, deletes: 8, grows: [20, 120], span: 90_000, runs: [5, 2_000], reads: [5, 200], passes: 0.3, refuses: 0.1 },
  'all at one moment with room for a few': { start: 700, writes: 16, deletes: 1, grows: [60, 200], span: 40, runs: [20, 900], reads: [5, 120], passes: 0.05, refuses: 0.5 },
  'measurements that take seconds': { start: 800, writes: 16, deletes: 6, grows: [20, 120], span: 90_000, runs: [5, 9_000], reads: [900, 4_500], passes: 0.3, refuses: 0.05 },
  'half of the measurements fail': { start: 850, writes: 20, deletes: 6, grows: [20, 120], span: 90_000, runs: [5, 2_000], reads: [5, 200], fails: 0.5, passes: 0.5, refuses: 0.02 },
  'replacements near the limit': { start: 850, writes: 24, deletes: 6, grows: [20, 120], replaces: 0.6, span: 90_000, runs: [5, 2_000], reads: [5, 200], passes: 0.4, refuses: 0.05 },
  'pages of another member beside own writes': { start: 850, writes: 24, deletes: 8, grows: [20, 120], replaces: 0.3, arrives: 0.5, span: 90_000, runs: [5, 2_000], reads: [5, 200], passes: 0.3, refuses: 0.1 },
  'measurements that outlast every wait': { start: 850, writes: 14, deletes: 3, grows: [20, 120], span: 90_000, runs: [5, 2_000], reads: [6_000, 40_000], passes: 1, refuses: 0 },
};

const between = (r, [low, high]) => Math.round(low + r() * (high - low));

/** What the space holds first, by part. */
const startOf = (mix) => ({ files: Math.round(mix.start * 0.4), brain: Math.round(mix.start * 0.6) });

/** The operations of one run, drawn from its seed. What a write replaces is stored from the start and nobody else's to delete. */
function drawn(mix, seed) {
  const r = random(seed);
  const left = startOf(mix);
  const write = () => {
    const op = { kind: 'write', at: between(r, [0, mix.span]), area: r() < 0.4 ? 'files' : 'brain', bytes: between(r, mix.grows), runs: between(r, mix.runs), landsAt: r(), written: r() < 0.85, replaces: 0, arrives: false };
    if (r() < (mix.replaces ?? 0)) left[op.area] -= op.replaces = Math.min(left[op.area], between(r, [1, op.bytes * 1.2]));
    op.arrives = r() < (mix.arrives ?? 0);
    return op;
  };
  const remove = () => ({ kind: 'delete', at: between(r, [0, mix.span]), area: r() < 0.4 ? 'files' : 'brain', bytes: between(r, [20, 300]) });
  return [...Array.from({ length: mix.writes }, write), ...Array.from({ length: mix.deletes }, remove)];
}

/** One run of `ops` against a new ledger. Answers what went wrong (`null`: nothing) and how many questions passed and were refused. */
async function run(RoomLedger, mix, seed, ops) {
  const time = createVirtualTime();
  /** Lets virtual time pass: no clock of the machine is waited for. */
  const pass = time.sleep;
  const r = random(seed ^ 0x5bd1e995);
  const stored = startOf(mix);
  /** Of `stored`: what a write that has not landed will replace. */
  const kept = { files: 0, brain: 0 };
  for (const op of ops) if (op.kind === 'write') kept[op.area] += op.replaces;
  let step = 0, wrong = null, passed = 0, refused = 0, unmeasured = 0;
  /** The begin of every measurement that came back, and what each open question has seen while it was open. */
  const cameBack = [];
  const questions = new Set();
  const open = new Set();
  const fault = (text) => { wrong ??= `${text} (at ${time.now()})`; };
  const seen = () => { for (const q of questions) for (const { name } of LIMITS) q.stored[name] = Math.max(q.stored[name], COVERS[name](stored)); };

  const ledger = new RoomLedger({
    now: time.now,
    within: (work, ms) => Promise.race([work.then((value) => ({ finished: true, value })), pass(ms).then(() => ({ finished: false }))]),
    unmeasured: () => { unmeasured++; },
    measure: async () => {
      const begun = ++step, takes = between(r, mix.reads), reads = Math.round(takes * r()), fails = r() < (mix.fails ?? 0);
      await pass(reads);
      const figure = { ...stored };
      await pass(takes - reads);
      if (fails) throw new Error('the store did not answer');
      cameBack.push(begun);
      return figure;
    },
  });

  const doing = {
    delete: async (op) => { await pass(op.at); stored[op.area] -= Math.min(stored[op.area] - kept[op.area], op.bytes); },
    write: async (op) => {
      await pass(op.at);
      const reads = between(r, [1, 30]);
      const growth = { [op.area]: op.bytes, ...(op.replaces > 0 ? { replaced: async () => { await pass(reads); return { [op.area]: op.replaces }; } } : {}) };
      const question = { asked: ++step, stored: { space: 0, files: 0 }, beside: new Set(open) };
      questions.add(question); seen();
      const answer = await ledger.ask(growth, LIMITS, { near: NEAR, arriving: op.arrives });
      if (answer.short) {
        // Judged once all that was decided at this instant is entered: a writer that passed beside this one may have heard its answer later.
        await pass(0);
        questions.delete(question);
        refused++;
        if (op.arrives) return;   // an older figure may refuse it: that it is taken later is asked at the end
        const { name, bytes } = answer.short.limit;
        const beside = [...question.beside].reduce((sum, w) => sum + COVERS[name]({ files: 0, brain: 0, [w.area]: w.bytes }), 0);
        const most = question.stored[name] + beside + COVERS[name]({ files: 0, brain: 0, [op.area]: op.bytes - op.replaces });
        if (most <= bytes) fault(`refused ${op.bytes} of ${op.area} by the ${name} limit of ${bytes}, though stored, open and asked together never passed ${most}`);
        if (!cameBack.some((begun) => begun > question.asked)) fault(`refused ${op.bytes} of ${op.area} on no measurement begun after the question`);
        return;
      }
      questions.delete(question);
      passed++;
      open.add(op);
      for (const q of questions) q.beside.add(op);
      await pass(Math.round(op.runs * op.landsAt));
      if (op.written) { stored[op.area] += op.bytes - op.replaces; kept[op.area] -= op.replaces; seen(); }
      if (unmeasured === 0) for (const { name, bytes } of LIMITS) if (COVERS[name](stored) > bytes) fault(`${COVERS[name](stored)} stored under the ${name} limit of ${bytes}`);
      await pass(op.runs - Math.round(op.runs * op.landsAt));
      open.delete(op);
      answer.held.end();
    },
  };

  try { await time.drive(Promise.all(ops.map((op) => doing[op.kind](op))), { stepMs: 5_000, limitMs: 30 * 60_000 }); } catch (err) { fault(`not every question was answered: ${err.message}`); }
  // Quiet again and everything deleted: the whole room is there for one writer, however the run before it went.
  stored.files = 0; stored.brain = 0;
  const settle = (question) => time.drive(question, { stepMs: 5_000, limitMs: 30 * 60_000 });
  const page = () => settle(ledger.ask({ brain: 1000 }, LIMITS, { near: NEAR, arriving: true }));
  // A member offers its page again a cycle later. The store rests for ten times as long as a measurement took, and only the try after that rest begins
  // the measurement that lets the next one in. Where measurements fail, more tries are needed.
  const cyclesOfRest = Math.floor(REST_PER_MEASURED * mix.reads[1] / CYCLE_MS);
  try {
    let taken = await page();
    for (let cycles = mix.fails ? 20 : 2 + cyclesOfRest; taken.short && cycles > 0; cycles--) { await settle(pass(CYCLE_MS)); taken = await page(); }
    if (taken.short) fault('an empty space with nobody writing refuses for ever what another member sends'); else taken.held.cancel();
    const last = await settle(ledger.ask({ brain: 1000 }, LIMITS, { near: NEAR }));
    if (last.short) fault('an empty space with nobody writing refused what fits in it');
  } catch (err) { fault(`the last question was not answered: ${err.message}`); }
  return { wrong, passed, refused };
}

/** The operations of a failing run that it still needs to fail: each is left out in turn, and stays out when the run fails without it. */
async function cutDown(RoomLedger, mix, seed, ops) {
  let needed = ops;
  for (const op of ops) {
    const without = needed.filter((o) => o !== op);
    if ((await run(RoomLedger, mix, seed, without)).wrong) needed = without;
  }
  return needed;
}

describe('promised room never passes a limit, and nobody is refused without cause', () => {
  for (const [name, mix] of Object.entries(MIXES)) {
    it(name, { timeout: 60_000 }, async () => {
      const { RoomLedger } = await importOrFail('server/dist/quota/room-ledger.js', 'the decision whether there is room for a write');
      let passed = 0, refused = 0;
      for (let seed = 1; seed <= SEEDS; seed++) {
        const ops = drawn(mix, seed);
        const out = await run(RoomLedger, mix, seed, ops);
        if (out.wrong) {
          const needed = await cutDown(RoomLedger, mix, seed, ops);
          const { wrong } = await run(RoomLedger, mix, seed, needed);
          assert.fail(`seed ${seed}: ${wrong}\nneeded for it, ${needed.length} of ${ops.length} operations:\n${needed.map((op) => JSON.stringify(op)).join('\n')}`);
        }
        passed += out.passed; refused += out.refused;
      }
      const asked = passed + refused;
      assert.equal(asked, SEEDS * mix.writes, 'every writer asked and was answered');
      assert.ok(passed / asked >= mix.passes, `${passed} of ${asked} questions passed, at least ${mix.passes} of them have to`);
      assert.ok(refused / asked >= mix.refuses, `${refused} of ${asked} questions were refused, at least ${mix.refuses} of them have to be: the mix never came to the limit`);
    });
  }
});
