/**
 * One request at a time works on an upload that comes in ranges, from storing its range to the stored file (Q-982; found by the reader of Q-1268).
 *
 * ## The defect
 *
 * Two senders upload the same path with the same length at one moment. Their ranges share one folder, so a range of the one took away a range of the other
 * while the file was put together from them, and that upload ended with a fault of the server. A last range that arrived twice had two requests put the
 * file together, and the slower one found the ranges gone.
 *
 * ## The rule
 *
 *  - The request that gets the last range has the upload to itself until it ends its room: other ranges wait, a discard and a cleaning leave it alone.
 *  - Whoever drops ranges that do not fit together drops those it saw, and none that was answered as staged later.
 *  - The wait ends before the sender gives up its own (ten minutes, `sync/file-push.ts`), with an answer that says to send the range again.
 *  - Few wait at a time, because each holds the bytes of its range in memory: whoever comes after them gets that answer at once.
 *  - Ranges that could not be removed keep their room until somebody has removed them, also those of a finished file, which is refused then. A file keeps its
 *    own room between its ranges and its place, where no measurement finds it.
 *  - A range whose sender left while it waited is not stored: it would begin a new upload, whose room is promised for an hour to nobody.
 *  - A limit that is set while an upload goes on is asked for the rest of it, and until that is known the upload keeps the room it had.
 *  - What a file brings can change while it comes: what it was to replace is gone, or it was here already and is no more. So it is worked out again when all
 *    ranges are here, and only what goes beyond the promise is asked for.
 *  - What a save is told of the space and of the instance is waited for at one moment, not one after the other.
 *  - Saves that find no room at one moment share the cleaning: none is refused for room that is being made.
 *
 * What the ranges of one upload do to its room in any order is held by `an-upload-is-promised-what-it-still-lacks-in-any-order`.
 *
 * Run: node --test testing/standalone/requests-for-one-upload-run-one-after-another.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { raceDeadline } from '../_shared/sleep.mjs';
import { openStagedUploads, filesBelow, bytesBelow, ageUploads } from './_staged-uploads.mjs';
import { logLinesDuring } from './_log-lines.mjs';

const GiB = 1024 ** 3;
const MINUTE = 60_000;
const PART = 100;
const TOTAL = 2 * PART;
const FIRST = Buffer.alloc(PART, 'a'), SECOND = Buffer.alloc(PART, 'b'), WHOLE = Buffer.concat([FIRST, SECOND]);
/** A range of a sender that cuts the file differently. */
const OTHER = Buffer.alloc(PART + PART / 2, 'c');
/** How many ranges wait for one upload, as the guide says it (`docs/integration-guide/05-files-api.md`). */
const WAITING = 8;

describe('the requests of one upload run one after another', { timeout: 60_000 }, () => {
  const S = 'first';
  let up, storedTmpDir, others = 0;
  before(async () => {
    up = await openStagedUploads('ythril-upload-turns-');
    ({ storedTmpDir } = await import('../../server/dist/files/stored-bytes.js'));
  });
  after(() => up?.close());

  const store = (name, data, start) => up.chunks.storeChunk(S, name, data, start, TOTAL);
  const staged = (name) => filesBelow(up.folderOf(S, name, TOTAL)).map((file) => path.basename(file)).sort();
  /** Follow a request without waiting for it. */
  const follow = (request) => {
    const seen = { answer: undefined };
    seen.done = request.then((answer) => { seen.answer = answer; }, (err) => { seen.answer = err; });
    return seen;
  };
  /** Three ranges of other uploads are stored, one after the other: what a range sent before them could do without waiting is done by then. */
  const meanwhile = async () => { for (let i = 0; i < 3; i++) await store(`beside-${++others}`, FIRST, 0); };
  /** Both ranges are staged, and the answer to the second one is the upload. */
  const bothRanges = async (name) => {
    await store(name, FIRST, 0);
    const last = await store(name, SECOND, PART);
    assert.equal(last.complete, true, `the last range of ${name} did not complete it`);
    return last;
  };
  /** As the door does it. Answers what stands in the file then. */
  const putTogether = async (name, last) => {
    const target = path.join(up.treeOf(S), name);
    try { await up.chunks.assembleChunks(S, name, TOTAL, target, undefined, last.room); } finally { last.room.end(); }
    return fs.readFileSync(target);
  };
  /** Do `work` while the folder at `folder` cannot be removed. */
  const withoutRemovalOf = async (folder, work) => {
    const real = fsp.rm;
    fsp.rm = async (at, ...rest) => { if (String(at) === folder) throw Object.assign(new Error('EACCES: permission denied, rm'), { code: 'EACCES' }); return real.call(fsp, at, ...rest); };
    try { return await work(); } finally { fsp.rm = real; }
  };

  it('a range of another sender waits while the file is put together, and the file is the first sender\'s', async () => {
    const last = await bothRanges('two-senders.bin');
    const late = follow(store('two-senders.bin', OTHER, 0));
    await meanwhile();
    assert.equal(late.answer, undefined, 'the range was stored among those the file is put together from');
    assert.deepEqual(await putTogether('two-senders.bin', last), WHOLE);
    await late.done;
    assert.deepEqual(late.answer, { received: OTHER.length, complete: false }, 'the other sender begins an upload of its own');
    assert.deepEqual(staged('two-senders.bin'), [`0-${OTHER.length}.bin`]);
  });

  it('a last range that arrives twice completes the upload once', async () => {
    await store('twice.bin', FIRST, 0);
    const both = [store('twice.bin', SECOND, PART), store('twice.bin', SECOND, PART)];
    const last = await Promise.race(both);
    assert.equal(last.complete, true);
    assert.deepEqual(await putTogether('twice.bin', last), WHOLE);
    const answers = await Promise.all(both);
    assert.deepEqual(answers.map((a) => a.complete).sort(), [false, true], 'two requests were told to put the file together');
  });

  it('ranges that do not fit are dropped by the request that saw them, and a range that waited stays', async () => {
    const name = 'mixed.bin';
    await store(name, FIRST, 0);
    const last = await store(name, OTHER, PART / 2);
    assert.equal(last.complete, true, 'the ranges of two senders are as long as the file');
    const late = follow(store(name, SECOND, PART));
    await meanwhile();
    await assert.rejects(up.chunks.assembleChunks(S, name, TOTAL, path.join(up.treeOf(S), name), undefined, last.room), /coverage/i);
    await up.chunks.discardStagedChunks(S, name, TOTAL, last.room);
    last.room.end();
    await late.done;
    assert.deepEqual(late.answer, { received: PART, complete: false });
    assert.deepEqual(staged(name), [`${PART}-${PART}.bin`], 'a range that was answered as staged is gone');
  });

  it('a range that waits too long is to be sent again, and it staged nothing', async (t) => {
    const name = 'slow.bin';
    const last = await bothRanges(name);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const late = follow(store(name, OTHER, 0));
    t.mock.timers.tick(10 * MINUTE);
    t.mock.timers.reset();
    await late.done;
    assert.equal(late.answer?.code, 'write_race_lost', `it was answered ${JSON.stringify(late.answer)}`);
    assert.match(late.answer.message, /'slow\.bin' is still being written by another request.*nothing was written/);
    assert.deepEqual(staged(name), [`0-${PART}.bin`, `${PART}-${PART}.bin`]);
    // Whoever gave up holds up nobody.
    assert.deepEqual(await putTogether(name, last), WHOLE);
    assert.deepEqual(await store(name, OTHER, 0), { received: OTHER.length, complete: false });
  });

  it('eight ranges wait for one upload at the most, and each further one is to be sent again at once', async () => {
    const name = 'crowd.bin';
    // Twice: whoever waited in the first round must not count in the second.
    for (const round of ['first', 'second']) {
      const last = await bothRanges(name);
      const sent = Array.from({ length: 3 * WAITING }, () => follow(store(name, OTHER, 0)));
      await meanwhile();
      const waits = sent.flatMap((request, i) => (request.answer === undefined ? [i] : []));
      assert.deepEqual(waits, Array.from({ length: WAITING }, (_, i) => i), `${round} round: these of ${sent.length} ranges wait, each with its bytes in memory`);
      for (const { answer } of sent.slice(WAITING)) assert.equal(answer?.code, 'write_race_lost', `it was answered ${JSON.stringify(answer)}`);
      assert.deepEqual(await putTogether(name, last), WHOLE);
      await Promise.all(sent.map((request) => request.done));
      for (const { answer } of sent.slice(0, WAITING)) assert.deepEqual(answer, { received: OTHER.length, complete: false });
      await up.chunks.discardStagedChunks(S, name, TOTAL);
    }
  });

  it('neither a cleaning nor a discard by somebody else takes the ranges of a file that is put together', async () => {
    const name = 'old.bin';
    const last = await bothRanges(name);
    ageUploads(up.stagingOf(S), 120 * MINUTE);
    await logLinesDuring(() => up.chunks.dropIdleUploads(S));
    await up.chunks.discardStagedChunks(S, name, TOTAL);
    assert.deepEqual(staged(name), [`0-${PART}.bin`, `${PART}-${PART}.bin`]);
    assert.deepEqual(await putTogether(name, last), WHOLE);
  });

  it('ranges that cannot be removed keep their room, and the cleaning that removes them gives it back', async () => {
    const space = 'limited', name = 'stuck.bin';
    up.addSpace(space, 2 * TOTAL);
    const save = () => up.room.withRoom(space, { files: TOTAL + PART }, async () => {});
    await up.chunks.storeChunk(space, name, FIRST, 0, TOTAL);

    const folder = up.folderOf(space, name, TOTAL);
    await logLinesDuring(async () => {
      await withoutRemovalOf(folder, () => up.chunks.discardStagedChunks(space, name, TOTAL));
      assert.equal(filesBelow(folder).length, 1, 'the range was to stay');
      await assert.rejects(save(), { name: 'QuotaError' }, 'the room of an upload that still stands was given to a save');
      ageUploads(up.stagingOf(space), 120 * MINUTE);
      await save();
    });
    assert.deepEqual(filesBelow(folder), []);
  });

  it('a finished file whose ranges cannot be removed is refused, and they count until a cleaning takes them', async () => {
    const space = 'refused', name = 'stays.bin';
    up.addSpace(space, 2 * TOTAL);
    const save = () => up.room.withRoom(space, { files: TOTAL + 1 }, async () => {});
    await up.chunks.storeChunk(space, name, FIRST, 0, TOTAL);
    const last = await up.chunks.storeChunk(space, name, SECOND, PART, TOTAL);
    const folder = up.folderOf(space, name, TOTAL);
    await logLinesDuring(async () => {
      await withoutRemovalOf(folder, () => assert.rejects(
        up.chunks.stageAssembledChunks(space, name, TOTAL, path.join(up.treeOf(space), name), undefined, last.room), { code: 'EACCES' }));
      last.room.end();
      assert.equal(filesBelow(folder).length, 2, 'the ranges were to stay');
      assert.deepEqual(filesBelow(storedTmpDir()).filter((file) => path.basename(file).startsWith(name)), [], 'the file that was put together stays, and no measurement finds it');
      await assert.rejects(save(), { name: 'QuotaError' }, 'the bytes that still stand count for nobody');
      ageUploads(up.stagingOf(space), 120 * MINUTE);
      await save();
    });
    assert.deepEqual(filesBelow(folder), []);
  });

  describe('what a file brings is worked out again when all its ranges are here', () => {
    const NAME = 'turns.bin';
    /** An upload into a space of its own. Its first range is stored while the file brings `first`, and `last` stores the other one when it brings `then`. */
    const begun = async (space, limit, first) => {
      let growth = first;
      const send = (data, start) => up.chunks.storeChunk(space, NAME, data, start, TOTAL, { growth: () => growth });
      up.addSpace(space, limit);
      assert.deepEqual(await send(FIRST, 0), { received: PART, complete: false }, 'fixture: the first range was not taken');
      return {
        last: (then) => { growth = then; return send(SECOND, PART); },
        save: (bytes) => up.room.withRoom(space, { files: bytes }, async () => {}),
        ranges: () => filesBelow(up.folderOf(space, NAME, TOTAL)),
      };
    };
    const NOTHING = { files: 0 }, ALL = { files: TOTAL };

    it('and at no range between the first and the last one', async () => {
      const space = 'three-ranges', total = 3 * PART, timesAfterEach = [];
      up.addSpace(space, GiB);
      let times = 0, last;
      for (const start of [0, PART, 2 * PART]) {
        last = await up.chunks.storeChunk(space, NAME, FIRST, start, total, { growth: () => { times++; return { files: total }; } });
        timesAfterEach.push(times);
      }
      assert.deepEqual(timesAfterEach, [1, 1, 2]);
      last.room.cancel();
    });

    it('it is refused when it brings more than at its first one and there is no room for that, and its ranges go', async () => {
      const { last, save, ranges } = await begun('more-now', TOTAL - 1, NOTHING);
      await logLinesDuring(async () => {
        await assert.rejects(last(ALL), { name: 'QuotaError' }, 'the whole file came in without a question');
        assert.deepEqual(ranges(), [], 'its ranges stay, and nothing can complete them');
        await save(TOTAL - 1);
      });
    });

    it('what is stored of it already is counted once, so it finds the room that is there', async () => {
      const { last, save } = await begun('just-enough', TOTAL, NOTHING);
      await logLinesDuring(async () => {
        const { complete, room } = await last(ALL);
        assert.equal(complete, true);
        await assert.rejects(save(1), { name: 'QuotaError' }, 'it counts for nobody');
        room.cancel();
      });
    });

    it('what its record brings beside its bytes is promised from then on, and given back when the upload ends without it', async () => {
      const { last, save } = await begun('with-a-record', 2 * TOTAL, NOTHING);
      await logLinesDuring(async () => {
        const { complete, room } = await last({ files: TOTAL, brain: PART });
        assert.equal(complete, true);
        await assert.rejects(save(TOTAL), { name: 'QuotaError' }, 'the room of its record was given to a save');
        await save(TOTAL - PART);
        room.cancel();
        await save(TOTAL);
      });
    });

    it('it is not asked again for what it was promised, also when the limit is lower by now', async () => {
      const { last } = await begun('lower-now', TOTAL, ALL);
      up.setLimit('lower-now', 1);
      const { complete, room } = await last(ALL);
      assert.equal(complete, true, 'a file that was taken was not taken to its end');
      room.cancel();
    });

    for (const [title, takesTheRoom] of [['and passes while nobody took the room of that', false], ['and is refused when somebody took the room of that', true]]) {
      it(`a file that was to take the place of another one, which is gone by now, counts as a new one, ${title}`, async () => {
        const space = `in-its-place-${takesTheRoom}`, other = path.join(up.treeOf(space), 'other.bin');
        const put = (file) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, WHOLE); };
        const over = () => ({ files: TOTAL, replaced: async () => ({ files: fs.existsSync(other) ? TOTAL : 0 }) });
        put(other);
        const { last } = await begun(space, TOTAL, over());
        await logLinesDuring(async () => {
          fs.rmSync(other);
          if (takesTheRoom) await up.room.withRoom(space, { files: PART }, async () => { fs.writeFileSync(`${other}.next`, FIRST); });
          const answer = last(over());
          if (takesTheRoom) { await assert.rejects(answer, { name: 'QuotaError' }, 'the space holds more than its limit'); return; }
          const { complete, room } = await answer;
          assert.equal(complete, true);
          room.cancel();
        });
      });
    }
  });

  it('a file on its way from its ranges to its place keeps its room', async () => {
    const space = 'between', name = 'moving.bin';
    up.addSpace(space, 2 * TOTAL);
    const save = (bytes) => up.room.withRoom(space, { files: bytes }, async () => {});
    await up.chunks.storeChunk(space, name, FIRST, 0, TOTAL);
    const last = await up.chunks.storeChunk(space, name, SECOND, PART, TOTAL);
    await logLinesDuring(async () => {
      const { file } = await up.chunks.stageAssembledChunks(space, name, TOTAL, path.join(up.treeOf(space), name), undefined, last.room);
      try {
        assert.deepEqual([...filesBelow(up.folderOf(space, name, TOTAL)), ...filesBelow(up.treeOf(space))], [], 'a measurement was to find neither the ranges nor the file');
        await assert.rejects(save(TOTAL + 1), { name: 'QuotaError' }, 'its room was given to a save');
        await save(TOTAL);
      } finally { await file.discard(); last.room.cancel(); }
      await save(2 * TOTAL);
    });
  });

  it('a range whose sender left while it waited is not stored', async () => {
    const name = 'left.bin';
    const last = await bothRanges(name);
    let hasLeft = false;
    const again = follow(up.chunks.storeChunk(S, name, SECOND, PART, TOTAL, { hasLeft: () => hasLeft }));
    await meanwhile();
    assert.equal(again.answer, undefined, 'it was to wait');
    hasLeft = true;
    assert.deepEqual(await putTogether(name, last), WHOLE);
    await again.done;
    assert.deepEqual(staged(name), [], 'it began an upload that nobody goes on with');
  });

  for (const { limit, had, title } of [
    { limit: undefined, had: 'no limit', title: 'a limit that is set while an upload goes on is asked for the rest of it' },
    { limit: 'of the instance', had: 'a limit of the instance alone', title: 'a limit of the space beside one of the instance is asked for the rest of an upload too' },
  ]) {
    it(title, async () => {
      const space = `limited-late-${limit === undefined ? 'alone' : 'beside'}`;
      up.addSpace(space);
      if (limit) up.loader.mutateConfig((cfg) => { cfg.storage = { total: { hardLimitGiB: 1 } }; });
      try {
        await up.chunks.storeChunk(space, 'fits.bin', FIRST, 0, TOTAL);
        await up.chunks.storeChunk(space, 'too-large.bin', FIRST, 0, TOTAL);
        up.setLimit(space, 2 * TOTAL - 1);
        await logLinesDuring(async () => {
          await up.chunks.storeChunk(space, 'fits.bin', FIRST, 0, TOTAL);
          await assert.rejects(up.chunks.storeChunk(space, 'too-large.bin', SECOND, PART, TOTAL), { name: 'QuotaError' }, `an upload that began with ${had} passed the limit`);
          assert.deepEqual(filesBelow(up.folderOf(space, 'too-large.bin', TOTAL)), [], 'its ranges stay, and nothing can complete them');
          // What the other one still lacks is promised to it: beside the whole of it there is room for one byte less than another file.
          const save = (bytes) => up.room.withRoom(space, { files: bytes }, async () => {});
          await assert.rejects(save(TOTAL), { name: 'QuotaError' }, 'the room of the upload that goes on was given to a save');
          await save(TOTAL - 1);
        });
      } finally { if (limit) up.loader.mutateConfig((cfg) => { delete cfg.storage; }); }
    });
  }

  it('an upload keeps the room it has while it is worked out what it needs of a limit that was set since', async () => {
    const space = 'limited-twice', name = 'goes-on.bin';
    up.addSpace(space, 2 * TOTAL - 1);
    await up.chunks.storeChunk(space, name, FIRST, 0, TOTAL);
    up.loader.mutateConfig((cfg) => { cfg.storage = { total: { hardLimitGiB: 1 } }; });
    try {
      let save;
      const growth = async () => {
        save = await up.room.withRoom(space, { files: TOTAL }, async () => 'taken').catch((err) => err.name);
        return { files: TOTAL };
      };
      await logLinesDuring(async () => {
        const last = await up.chunks.storeChunk(space, name, SECOND, PART, TOTAL, { growth });
        assert.equal(save, 'QuotaError', 'its room was given to a save');
        assert.equal(last.complete, true);
        last.room.end();
      });
    } finally { up.loader.mutateConfig((cfg) => { delete cfg.storage; }); }
  });

  it('an upload keeps the room it has while the limit that was set since is measured', async () => {
    const space = 'limited-since', other = 'without-a-limit', name = 'goes-on.bin';
    up.addSpace(space);
    up.addSpace(other);
    // Asked while the instance has no limit: what an earlier case measured of it is dropped.
    assert.equal(up.room.isLimited(space), false, 'fixture: a limit stands before the case sets one');
    // Beside the whole upload the instance has room for one byte less than another file.
    const stored = [up.treeOf(space), up.stagingOf(space)].reduce((sum, of) => sum + bytesBelow(path.dirname(of)), 0);
    up.loader.mutateConfig((cfg) => { cfg.storage = { total: { hardLimitGiB: (stored + 2 * TOTAL - 1) / GiB } }; });
    let save;
    up.room.defineRoomSources({
      ...up.sources,
      measureSpace: async (id) => {
        if (id === space) save ??= await up.room.withRoom(other, { files: TOTAL }, async () => 'taken').catch((err) => err.name);
        return up.sources.measureSpace(id);
      },
    });
    try {
      await logLinesDuring(async () => {
        await up.chunks.storeChunk(space, name, FIRST, 0, TOTAL);
        up.setLimit(space, GiB);
        const last = await up.chunks.storeChunk(space, name, SECOND, PART, TOTAL);
        assert.equal(save, 'QuotaError', 'its room on the instance was given to a save in another space (nothing: the space was not measured)');
        assert.equal(last.complete, true);
        last.room.end();
      });
    } finally {
      up.room.defineRoomSources(up.sources);
      up.loader.mutateConfig((cfg) => { delete cfg.storage; });
    }
  });

  it('the figure of the space and that of the instance are measured at one moment for who is told of both', async () => {
    const space = 'told-twice';
    let instanceIsRead, wasRead = false;
    const both = new Promise((resolve) => { instanceIsRead = resolve; });
    const real = fsp.readdir;
    // The instance's files are read with this call, and nothing else reads any here: the space's figure is the one made below.
    fsp.readdir = async (...args) => { wasRead = true; instanceIsRead('together'); return real.apply(fsp, args); };
    let order;
    up.room.defineRoomSources({
      ...up.sources,
      measureSpace: async (id) => {
        if (id === space) order = await raceDeadline(both, 2_000, 'race timeout: the instance would be read by now', () => 'one after the other');
        return up.sources.measureSpace(id);
      },
    });
    up.addSpace(space, 1);
    // A question while the instance has no limit drops what an earlier case measured of it: a figure that young would be told as it is.
    assert.equal(up.room.isLimited(space), true, 'fixture: the space has a limit of its own');
    up.loader.mutateConfig((cfg) => { cfg.storage = { total: { hardLimitGiB: 1e-9 } }; });
    try {
      // The last step of an upload: its room was asked for long before, so it only says how much is left.
      await logLinesDuring(() => up.room.withHeldRoom(space, undefined, async () => {}));
      assert.equal(wasRead, true, 'fixture: the instance was not measured at all');
      assert.equal(order, 'together');
    } finally {
      fsp.readdir = real;
      up.room.defineRoomSources(up.sources);
      up.loader.mutateConfig((cfg) => { delete cfg.storage; });
    }
  });

  it('saves that find no room at one moment both get what the cleaning frees', async () => {
    const space = 'crowded', name = 'given-up.bin';
    // Neither save has room beside the upload, and without it there is room for both.
    const SAVE = TOTAL - PART / 2;
    up.addSpace(space, 2 * SAVE);
    await up.chunks.storeChunk(space, name, FIRST, 0, TOTAL);
    ageUploads(up.stagingOf(space), 120 * MINUTE);
    const folder = up.folderOf(space, name, TOTAL), real = fsp.rm;
    // The removal takes a while: a save that does not wait for it has its answer by then.
    fsp.rm = async (at, ...rest) => { if (String(at) === folder) await meanwhile(); return real.call(fsp, at, ...rest); };
    try {
      await logLinesDuring(async () => {
        const answers = await Promise.allSettled([1, 2].map(() => up.room.withRoom(space, { files: SAVE }, meanwhile)));
        assert.deepEqual(answers.map((answer) => answer.reason?.message ?? 'passed'), ['passed', 'passed']);
      });
    } finally { fsp.rm = real; }
  });
});
