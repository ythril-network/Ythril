/**
 * The room an upload is promised is what it still lacks, in whatever order its ranges come, fail and are removed (Q-982).
 *
 * ## The rule
 *
 * An upload asks for room once, for the whole file, at its first range (`storeChunk`, `files/chunks.ts`). As long as a range of it is staged, what is
 * staged and what is promised are together the whole file; when nothing is staged, nothing is promised. So:
 *
 *  - an upload that was taken is not refused later, unless its ranges were removed: a range that fails gives away no room that the others need;
 *  - a wipe that removes its ranges does not leave the next ones without a promise, and the limit is not passed;
 *  - a range that was answered as staged is not removed by a cleaning that began beside it;
 *  - a file whose ranges all came is put together, whatever else is sent for it at that moment;
 *  - room is promised to nobody who is gone.
 *
 * What a file brings can change while it comes: a version that lies here already is not stored, and between two ranges it can be gone. An upload that was
 * promised nothing for that reason is asked for the whole when its last range is here. So however often that changes, the files never pass the limit.
 *
 * ## How it is checked
 *
 * The upload door's own functions run over a real folder: ranges of two files from several senders, ranges whose write fails, a wipe, a discarded upload,
 * a cleaning of idle uploads and other saves. The operations come from a seed, in rounds of up to three at one moment, and each look at the file system
 * waits for its turn, which the seed draws too. What a file brings changes between two rounds. The oracles read the folder and what each operation
 * answered, and nothing of the server's own sums. A failing run is cut down to the operations it needs and printed with its seed.
 *
 * Each mix states the least share of its ranges that has to be taken and, where room is short, the least that has to be refused, so that a door which
 * refuses everything, or nothing, fails here.
 *
 * The decision itself (`RoomLedger`) has a checker of its own: `promised-room-never-passes-a-limit-in-any-order`.
 *
 * Run: node --test testing/standalone/an-upload-is-promised-what-it-still-lacks-in-any-order.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { importOrFail } from '../_shared/import-or-fail.mjs';
import { openStagedUploads, filesBelow, bytesBelow, ageUploads } from './_staged-uploads.mjs';
import { logLinesDuring } from './_log-lines.mjs';
import { random } from './_made-up-hierarchies.mjs';
import { flush } from './_virtual-time.mjs';

const HOUR = 60 * 60_000;
const SEEDS = 40;
const ROUNDS = 7;
/** Bytes of a range: small, the server only adds and compares. */
const PART = 100;
const FILES = { 'film.bin': 4 * PART, 'book.bin': 3 * PART };

/**
 * `limit`: of the space, in bytes. `weights`: how often each kind of operation is drawn; `turn`: a file that brought nothing brings all of itself, or the
 * other way round. `taken`, `refused`: the least share of the ranges, over all seeds.
 */
const MIXES = {
  'with room for everything': { limit: 100_000, weights: { range: 12, failing: 3, wipe: 1, discard: 1, idle: 2 }, taken: 0.6, refused: 0 },
  'with room for little more than one file': { limit: 650, weights: { range: 12, failing: 2, save: 5, wipe: 1, idle: 2 }, taken: 0.2, refused: 0.05 },
  'while what a file brings changes': { limit: 650, weights: { range: 14, failing: 1, save: 4, wipe: 1, turn: 4 }, taken: 0.2, refused: 0.05 },
};

/** The operations of one run, drawn from its seed. */
function drawn({ weights }, seed) {
  const r = random(seed);
  const bag = Object.entries(weights).flatMap(([kind, n]) => Array(n).fill(kind));
  const pick = (from) => from[Math.floor(r() * from.length)];
  const next = Object.fromEntries(Object.keys(FILES).map((name) => [name, 0]));
  const one = (round) => {
    const kind = pick(bag), name = pick(Object.keys(FILES)), parts = FILES[name] / PART;
    // Mostly the range that follows, as a sender does it; now and then one that was sent before.
    const part = r() < 0.8 ? next[name]++ % parts : Math.floor(r() * parts);
    return { round, kind, name, part, bytes: PART * (1 + Math.floor(r() * 3)) };
  };
  return Array.from({ length: ROUNDS }, (_, round) => Array.from({ length: 1 + Math.floor(r() * 3) }, () => one(round))).flat();
}

/** Let `work` run with each call of `LOOKS` waiting until the seed draws it. */
const LOOKS = ['readdir', 'open', 'rename', 'rm', 'stat', 'mkdir'];
async function inDrawnOrder(r, fails, work) {
  const waiting = [];
  const real = Object.fromEntries(LOOKS.map((name) => [name, fsp[name]]));
  for (const name of LOOKS) {
    fsp[name] = async (...args) => {
      await new Promise((go) => { waiting.push(go); });
      if (name === 'rename' && fails(String(args[1]))) throw Object.assign(new Error('EIO: i/o error, rename'), { code: 'EIO' });
      return real[name].apply(fsp, args);
    };
  }
  let over = false;
  const all = Promise.all(work.map((run) => run())).finally(() => { over = true; });
  try {
    while (!over) {
      await flush(); await flush();
      if (waiting.length > 0) waiting.splice(Math.floor(r() * waiting.length), 1)[0]();
    }
    return await all;
  } finally { Object.assign(fsp, real); }
}

describe('an upload is promised what it still lacks', () => {
  let up, room, chunks, fence, runs = 0;
  before(async () => {
    up = await openStagedUploads('ythril-upload-room-');
    ({ room, chunks } = up);
    fence = await importOrFail('server/dist/sync/space-transfer-fence.js', 'the count of writes a wipe waits for');
  });
  after(() => up?.close());

  /** One run of `ops` in a space of its own. Answers what went wrong (`null`: nothing) and how many ranges were taken and refused. */
  async function run(mix, seed, ops) {
    const space = `run-${++runs}`;
    up.addSpace(space, mix.limit);
    const r = random(seed ^ 0x5bd1e995);
    const tree = up.treeOf(space), staging = up.stagingOf(space);
    const folderOf = (name) => up.folderOf(space, name, FILES[name]);
    let wrong = null, taken = 0, refused = 0;
    const fault = (text) => { wrong ??= text; };
    /** The uploads that were answered as going on, and had none of their ranges removed since, with what each brought at its first range: it was taken for that. */
    const going = new Map();
    /** The files whose bytes lie here already, so that they are not stored again. */
    const here = new Set();
    const brings = (name) => (here.has(name) ? 0 : FILES[name]);

    for (let round = 0; round < ROUNDS && !wrong; round++) {
      const beside = ops.filter((op) => op.round === round && op.kind !== 'turn');
      const at = `round ${round + 1}`;
      for (const { name } of ops.filter((op) => op.round === round && op.kind === 'turn')) if (!here.delete(name)) here.add(name);
      const failing = new Set(beside.filter((op) => op.kind === 'failing').map((op) => path.join(folderOf(op.name), `${op.part * PART}-${PART}.bin`)));
      const removes = (name) => beside.some((op) => op.kind === 'wipe' || (op.kind === 'discard' && op.name === name));
      const cleans = beside.some((op) => op.kind === 'idle');
      const answered = [], finished = new Set(), turnedAway = new Set();
      /** The uploads that may not be refused in this round: each was taken for all it brings now. */
      const owed = new Set([...going].filter(([name, takenFor]) => takenFor >= brings(name)).map(([name]) => name));

      const doing = {
        range: async ({ name, part, kind }) => {
          let stored;
          try {
            stored = await chunks.storeChunk(space, name, Buffer.alloc(PART), part * PART, FILES[name], { growth: () => ({ files: brings(name) }) });
          } catch (err) {
            if (err.name === 'QuotaError') {
              refused++;
              turnedAway.add(name);
              if (owed.has(name) && !finished.has(name) && !removes(name) && !cleans) fault(`${at}: ${name} was taken before, and its range ${part} is refused: ${err.message}`);
              going.delete(name);
            } else if (err.code !== 'EIO' && !removes(name) && !finished.has(name)) fault(`${at}: range ${part} of ${name} failed: ${err.stack}`);
            return;
          }
          taken++;
          if (!stored.complete) { answered.push({ name, part, kind }); going.set(name, going.get(name) ?? brings(name)); return; }
          finished.add(name); going.delete(name);
          // As the door ends an upload. Nobody else works on it until then, but a wipe asks no upload.
          if (brings(name) === 0) { await stored.room.discard(); stored.room.end(); return; }
          await chunks.assembleChunks(space, name, FILES[name], path.join(tree, name), undefined, stored.room)
            .catch((err) => { if (!removes(name)) fault(`${at}: ${name} was complete and could not be put together: ${err.message}`); });
          stored.room.end();
        },
        failing: (op) => doing.range(op),
        save: ({ bytes }) => room.withRoom(space, { files: bytes }, async () => {
          fs.mkdirSync(tree, { recursive: true });
          fs.writeFileSync(path.join(tree, `save-${filesBelow(tree).length}`), Buffer.alloc(bytes));
        }).catch((err) => { assert.equal(err.name, 'QuotaError', err.stack); }),
        // As the act does it: nothing is removed while a write that was let in is not over.
        wipe: async () => {
          while (fence.spaceTransfersRunning(space) > 0) await flush();
          for (const what of [staging, tree]) fs.rmSync(what, { recursive: true, force: true });
          going.clear();
        },
        discard: async ({ name }) => { await chunks.discardStagedChunks(space, name, FILES[name]).catch(() => {}); going.delete(name); },
        idle: async () => {
          ageUploads(staging, 2 * HOUR);
          going.clear();
          await chunks.dropIdleUploads(space);
        },
      };
      // A mark that is met once: the same range sent again is written.
      const fails = (to) => failing.delete(to);
      await inDrawnOrder(r, fails, beside.map((op) => () => doing[op.kind](op)));

      // Answered before its ranges were removed, or old enough for the next cleaning: nothing is owed to it.
      for (const name of [...going.keys()]) if (cleans || filesBelow(folderOf(name)).length === 0) going.delete(name);
      // The ranges of a file that was promised nothing are above the limit until the last one is here.
      const stored = bytesBelow(tree) + (mix.weights.turn ? 0 : bytesBelow(staging));
      if (stored > mix.limit) fault(`${at}: ${stored} bytes are stored under a limit of ${mix.limit}`);
      for (const { name, part } of answered) {
        if (removes(name) || finished.has(name) || (mix.weights.turn && turnedAway.has(name))) continue;
        if (!fs.existsSync(path.join(folderOf(name), `${part * PART}-${PART}.bin`))) fault(`${at}: range ${part} of ${name} was answered as staged and is gone`);
      }
      if (mix.refused === 0) {
        // What is promised to an upload that a wipe removed is given back when somebody needs room, and this asks for it.
        await chunks.dropIdleUploads(space);
        room.storedWithoutAsking(space);
        await room.holdingOfSpace(space);
        const counted = Math.round(room.usedShares().get(space) * mix.limit);
        const expected = bytesBelow(tree) + Object.keys(FILES).filter((name) => filesBelow(folderOf(name)).length > 0).reduce((sum, name) => sum + FILES[name], 0);
        if (counted !== expected) fault(`${at}: ${counted} bytes are stored and promised, and the files with the uploads that go on are ${expected}`);
      }
    }

    // Everything is gone: the whole room is there for one writer, however the run before it went.
    for (const what of [staging, tree]) fs.rmSync(what, { recursive: true, force: true });
    if (!wrong) await room.withRoom(space, { files: mix.limit }, async () => {}).catch((err) => fault(`an empty space refused what fits in it: ${err.message}`));
    up.removeSpace(space);
    return { wrong, taken, refused };
  }

  /** The operations of a failing run that it still needs to fail: each is left out in turn, and stays out when the run fails without it. */
  async function cutDown(mix, seed, ops) {
    let needed = ops;
    for (const op of ops) {
      const without = needed.filter((o) => o !== op);
      if ((await run(mix, seed, without)).wrong) needed = without;
    }
    return needed;
  }

  for (const [name, mix] of Object.entries(MIXES)) {
    it(name, { timeout: 120_000 }, async () => {
      let taken = 0, refused = 0, asked = 0;
      await logLinesDuring(async () => {
        for (let seed = 1; seed <= SEEDS; seed++) {
          const ops = drawn(mix, seed);
          const out = await run(mix, seed, ops);
          if (out.wrong) {
            const needed = await cutDown(mix, seed, ops);
            const again = await run(mix, seed, needed);
            assert.fail(`seed ${seed}: ${again.wrong ?? out.wrong}\nneeded for it, ${needed.length} of ${ops.length} operations:\n${needed.map((op) => JSON.stringify(op)).join('\n')}`);
          }
          taken += out.taken; refused += out.refused; asked += ops.filter((op) => ['range', 'failing'].includes(op.kind)).length;
        }
      });
      assert.ok(taken / asked >= mix.taken, `${taken} of ${asked} ranges were taken, at least ${mix.taken} of them have to be`);
      assert.ok(refused / asked >= mix.refused, `${refused} of ${asked} ranges were refused, at least ${mix.refused} of them have to be: the mix never came to the limit`);
    });
  }
});
