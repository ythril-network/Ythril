/**
 * The settle pass leaves the deletion notes of an act that is still at work alone, however long the act takes.
 *
 * ## What it prevents
 *
 * A delete or a move writes one pending note per path before it touches a file, and publishes each once its bytes are gone. The settle pass reads a
 * note that is older than ten minutes as one its act left behind, and lets the disk decide: a file that is still there means the act did not happen,
 * and the note is dropped. That is right for an act that ended, and wrong for one that is still running, because its files go later.
 *
 * ## The rule
 *
 * The server knows which acts are at work, and the pass settles none of their notes. An act that ended, in whatever way, is settled as before, and so is
 * one a restart ended: after a restart no act is at work, and the disk decides.
 *
 * Every case drives the real delete or the real move and slows only the step that takes the bytes (`_held-removal.mjs`, `setMoveStepsForTest`).
 * The ten minutes are not waited for: the pass is called with a later time.
 *
 * Run: node --test testing/standalone/a-running-act-keeps-its-deletion-notes-db.test.js
 */
import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { openFileActDoors } from './_file-act-doors.mjs';
import { holdRemovalOf } from './_held-removal.mjs';
import { testChildEnv } from '../_shared/test-child-env.mjs';
import { waitFor } from '../_shared/wait-for.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();
const S = 'runningact';
const HOUR = 3_600_000;
const CHILD = path.join(path.dirname(fileURLToPath(import.meta.url)), '_held-delete-child.mjs');
const SHA = 'ab'.repeat(32);
const FILES = ['folder/a.txt', 'folder/b.txt', 'folder/c.txt'];
const REMOVED = FILES.slice(0, 2);
const TEXTS = FILES.map(p => `_converted/${p}.md`);
/** More notes than one batch of the pass holds (`FILE_TOMBSTONE_SETTLE_BATCH`), read from the server when the suite opens. */
let overOneBatch;

let acts, cascade, tombstones, stored;
let held = null;

const seedFolder = async () => { for (const p of FILES) await acts.seed(p, { seq: 7, sha256: SHA }); };
const seedTexts = async () => { for (const p of TEXTS) await acts.files.writeFile(S, p, `# ${p}`); };
/** The pass as it comes round more than ten minutes later. */
const passComesRound = () => tombstones.settleStalePendingFileTombstones(S, new Date(Date.now() + HOUR));
const pendingPaths = async () => (await acts.raw()).filter(t => t.pending).map(t => t.path).sort();
const servedPaths = async () => (await acts.served()).map(t => t.path).sort();
/** Which of `paths` this instance would refuse from a member that still holds them. */
const refusedFromAMember = async (paths) =>
  [...(await tombstones.decideArrivals(S, paths.map(p => ({ id: p, path: p, kind: 'bytes', sha256: SHA })))).shadowed].sort();
/** The act a case holds. A case that fails lets go of it unended, and it writes on: the next case starts only when it is over. */
let atWork = null;
/** `moment` of a held act, or the act's own failure when it ends before it: a case that is not reached says so and does not hang. */
const reached = (moment, act, what) => {
  atWork = act;
  return Promise.race([moment, act.then(() => { throw new Error(`the act ended before ${what}: the case is not reached`); })]);
};

describe('a running act keeps its deletion notes', { skip }, () => {
  before(async () => {
    acts = await openFileActDoors({ suite: 'runningact', space: S });
    cascade = await import('../../server/dist/files/delete-cascade.js');
    tombstones = await import('../../server/dist/files/tombstones.js');
    stored = await import('../../server/dist/files/stored-bytes.js');
    overOneBatch = (await import('../../server/dist/files/tombstone-store.js')).FILE_TOMBSTONE_SETTLE_BATCH + 1;
  });
  after(async () => { held?.restore(); stored?.setMoveStepsForTest(null); cascade?.setDeleteStepsForTest(null); await acts?.close(); });
  beforeEach(async () => { await acts.reset(); });
  afterEach(async () => {
    held?.restore(); held = null; stored.setMoveStepsForTest(null); cascade.setDeleteStepsForTest(null);
    await atWork?.catch(() => {}); atWork = null;
  });

  it('a folder delete: while it runs a member brings back no file it has removed, and every deletion is told at the end', async () => {
    await seedFolder();
    held = holdRemovalOf(path.join(acts.root(), 'folder'), { unlinks: REMOVED.length });
    const act = cascade.deletePath(S, 'folder', { confirm: true });
    await reached(held.atStart, act, 'its removal began');
    assert.deepEqual(await pendingPaths(), FILES, 'premise: the act wrote one note per file before it removed any');
    await passComesRound();
    assert.deepEqual(await pendingPaths(), FILES, 'the pass took the notes of an act that is still at work');
    held.goOn();
    await reached(held.afterSome, act, 'its first files were gone');
    assert.deepEqual(FILES.map(p => acts.onDisk(p)), [false, false, true], 'premise: the act stands in the middle of its removal');
    assert.deepEqual(await refusedFromAMember(REMOVED), REMOVED, 'a member can bring back what the running delete has already removed');
    held.goOn();
    await act;
    assert.deepEqual(await servedPaths(), FILES);
    assert.deepEqual(await pendingPaths(), [], 'the act ended and left notes behind');
  });

  it('a folder delete whose converted texts go last: they are covered until the act ends', async () => {
    await seedFolder();
    await seedTexts();
    held = holdRemovalOf(path.join(acts.root(), '_converted/folder'), { unlinks: REMOVED.length });
    const act = cascade.deletePath(S, 'folder', { confirm: true });
    await reached(held.atStart, act, 'the removal of the converted texts began');
    assert.deepEqual(await pendingPaths(), TEXTS, 'premise: the files are told, the texts are still noted');
    await passComesRound();
    // The deletions already told cover the texts against a member; the notes are what a restart in the middle would leave to settle them by.
    assert.deepEqual(await pendingPaths(), TEXTS, 'the pass took the notes of an act that is still at work');
    held.goOn();
    await reached(held.afterSome, act, 'the first converted texts were gone');
    const gone = TEXTS.filter(p => !acts.onDisk(p));
    assert.equal(gone.length, REMOVED.length, 'premise: the act stands in the middle of the converted texts');
    assert.deepEqual(await refusedFromAMember(gone), gone, 'a member can bring back a converted text the running delete has removed');
    held.goOn();
    await act;
    assert.deepEqual(await servedPaths(), [...TEXTS, ...FILES]);
  });

  it('a single file: its note stays until the act has told the deletion', async () => {
    await acts.seed('one.txt', { seq: 7, sha256: SHA });
    let seen;
    // Between the removal of the bytes and the publication: the file is gone, so the pass would publish the note of an act that is not over.
    cascade.setDeleteStepsForTest({ afterLinks: async () => {
      const settled = await passComesRound();
      seen = { settled, pending: await pendingPaths(), served: await servedPaths() };
    } });
    await cascade.deletePath(S, 'one.txt');
    assert.ok(seen, 'the step between the removal and the publication was not reached');
    assert.deepEqual(seen.pending, ['one.txt'], `the pass settled a note of a running act: ${JSON.stringify(seen.settled)}`);
    assert.deepEqual(seen.served, [], 'the deletion was told before its act had taken the links');
    assert.deepEqual(await servedPaths(), ['one.txt']);
  });

  it('a folder move whose converted texts go last: every path it leaves is told', async () => {
    await seedFolder();
    await seedTexts();
    let came = 0;
    stored.setMoveStepsForTest({ beforeLink: async (srcAbs) => {
      if (!srcAbs.includes(`${path.sep}_converted${path.sep}`)) return;
      came++;
      await passComesRound();
    } });
    const m = await acts.move('REST', 'folder', 'other');
    assert.ok(!acts.failed(m), JSON.stringify(m.body));
    assert.ok(came > 0, 'premise: the pass came round before the converted texts were moved');
    assert.ok(TEXTS.every(p => !acts.onDisk(p)), 'premise: the converted texts moved');
    assert.deepEqual(await servedPaths(), [...TEXTS, ...FILES], 'a path the move left was never told, so every member keeps it and sends it back');
  });

  // Files without records leave nothing at the source once their bytes have moved, so only the memory of the running move keeps the pass from its marker.
  for (const spelled of ['folder', '/folder', 'folder/']) {
    it(`a move of a folder without records, called with '${spelled}': the pass knows the running move, and the move tells every path itself`, async () => {
      for (const p of FILES) await acts.files.writeFile(S, p, p);
      await seedTexts();
      let came = 0;
      stored.setMoveStepsForTest({ beforeLink: async (srcAbs) => {
        if (!srcAbs.includes(`${path.sep}_converted${path.sep}`)) return;
        came++;
        await passComesRound();
      } });
      const m = await acts.move('REST', spelled, 'other');
      assert.ok(!acts.failed(m), JSON.stringify(m.body));
      assert.ok(came > 0 && TEXTS.every(p => !acts.onDisk(p)), 'premise: the pass came round, and the converted texts moved after it');
      assert.deepEqual(await servedPaths(), [...TEXTS, ...FILES], 'the pass took the running move for an ended one, and the move did not find its notes');
    });
  }

  /** What the move `act` answers while the file system refuses `call` for every path that `names` picks. */
  async function whileRefused(call, names, act) {
    const real = fs.promises[call];
    let refused = 0;
    fs.promises[call] = async (p, ...rest) => {
      if (!names(path.resolve(String(p)))) return real(p, ...rest);
      refused++;
      throw Object.assign(new Error(`EIO: i/o error, ${call}`), { code: 'EIO', syscall: call });
    };
    let answer;
    try { answer = await act(); } finally { fs.promises[call] = real; }
    assert.ok(refused > 0 && acts.failed(answer), `premise: the file system refused ${call} (${refused} times): ${JSON.stringify(answer.body)}`);
    return answer;
  }

  it('a later try that cannot read the folder it is about to take says that the move is not finished, and a try after it finishes', async () => {
    await seedFolder();
    await seedTexts();
    const inTexts = `${path.sep}_converted${path.sep}`;
    stored.setMoveStepsForTest({ rename: async (srcAbs, dstAbs) => {
      if (dstAbs.includes(inTexts)) throw Object.assign(new Error('EIO: i/o error, rename'), { code: 'EIO' });
      await fs.promises.rename(srcAbs, dstAbs);
    } });
    const first = await acts.move('REST', 'folder', 'other');
    assert.ok(acts.failed(first) && acts.onDisk('other/a.txt') && TEXTS.every(p => acts.onDisk(p)), 'premise: the files moved and their converted texts could not');
    stored.setMoveStepsForTest(null);
    const second = await whileRefused('readdir', p => `${p}${path.sep}`.includes(inTexts), () => acts.move('REST', 'folder', 'other'));
    assert.equal(second.body.code, 'move_still_owed', JSON.stringify(second.body));
    assert.ok(TEXTS.every(p => acts.onDisk(p)), 'a text was moved without a note, so its old path is told to nobody');
    const third = await acts.move('REST', 'folder', 'other');
    assert.ok(!acts.failed(third), JSON.stringify(third.body));
    assert.deepEqual(await servedPaths(), [...TEXTS, ...FILES]);
  });

  /** A move of `one.txt` to `two.txt` whose file has moved and whose converted text could not: it is owed. */
  async function oweAConvertedText() {
    await acts.seed('one.txt', { seq: 7, sha256: SHA });
    await acts.files.writeFile(S, '_converted/one.txt.md', '# converted');
    stored.setMoveStepsForTest({ link: async (srcAbs, dstAbs) => {
      if (path.basename(dstAbs) === 'two.txt.md') throw Object.assign(new Error('EIO: i/o error, link'), { code: 'EIO' });
      await fs.promises.link(srcAbs, dstAbs);
    } });
    const first = await acts.move('REST', 'one.txt', 'two.txt');
    assert.ok(acts.failed(first) && acts.onDisk('_converted/one.txt.md'), 'premise: the converted text could not be moved, so the move is owed');
    stored.setMoveStepsForTest(null);
  }

  it('a later try that cannot note what it is about to take moves nothing and says that the move is not finished', async () => {
    await oweAConvertedText();
    const coll = Object.getPrototypeOf(acts.door.mongo.col('probe'));
    const { insertMany } = coll;
    coll.insertMany = async function (...a) {
      if (this.collectionName.endsWith('_file_tombstones')) throw new Error('refused by the test');
      return insertMany.apply(this, a);
    };
    let second;
    try { second = await acts.move('REST', 'one.txt', 'two.txt'); } finally { coll.insertMany = insertMany; }
    assert.ok(acts.failed(second), 'the converted text was moved without a note, so its old path is told to nobody');
    assert.equal(second.body.code, 'move_still_owed', JSON.stringify(second.body));
    assert.ok(acts.onDisk('_converted/one.txt.md') && acts.onDisk('two.txt'));
  });

  it('a later try that cannot look at the converted text it is about to take says the same, and a try after it finishes', async () => {
    await oweAConvertedText();
    const second = await whileRefused('lstat', p => path.basename(p) === 'one.txt.md', () => acts.move('REST', 'one.txt', 'two.txt'));
    assert.equal(second.body.code, 'move_still_owed', JSON.stringify(second.body));
    assert.ok(acts.onDisk('_converted/one.txt.md') && acts.onDisk('two.txt'));
    const third = await acts.move('REST', 'one.txt', 'two.txt');
    assert.ok(!acts.failed(third), JSON.stringify(third.body));
    assert.deepEqual(await servedPaths(), ['_converted/one.txt.md', 'one.txt']);
  });

  it('a move finished on a later try tells the converted text it moved then', async () => {
    await oweAConvertedText();
    const second = await acts.move('REST', 'one.txt', 'two.txt');
    assert.ok(!acts.failed(second), JSON.stringify(second.body));
    assert.ok(!acts.onDisk('_converted/one.txt.md'), 'premise: the second try moved it');
    assert.deepEqual(await servedPaths(), ['_converted/one.txt.md', 'one.txt'], 'the path that went on the second try was never told');
  });

  it('a running delete with more notes than one batch does not keep another act\'s old note waiting', async () => {
    fs.mkdirSync(path.join(acts.root(), 'many'), { recursive: true });
    const many = Array.from({ length: overOneBatch }, (_, i) => `many/${String(i).padStart(5, '0')}.txt`);
    for (const p of many) fs.writeFileSync(path.join(acts.root(), p), 'x');
    held = holdRemovalOf(path.join(acts.root(), 'many'), { unlinks: 1 });
    const act = cascade.deletePath(S, 'many', { confirm: true });
    await reached(held.atStart, act, 'its removal began');
    // A note whose act is over, written after all of the running ones, so it stands behind them in the pass's order. Its file is gone.
    await tombstones.writePendingFileTombstones(S, ['left-behind.txt']);
    await passComesRound();
    assert.deepEqual(await servedPaths(), ['left-behind.txt'], 'the notes of a running act filled the pass, and the note of an ended one waits for ever');
    assert.equal((await pendingPaths()).length, many.length, 'the pass took notes of the running act');
    held.restore();
    await act;
    assert.equal((await acts.raw()).filter(t => !t.pending && t.path.startsWith('many/')).length, many.length);
  });

  it('an act that failed is settled as before: notes that it could not settle itself are not kept for ever', async () => {
    await seedFolder();
    // The act fails after two files and cannot settle: its notes stay, and it is over.
    held = holdRemovalOf(path.join(acts.root(), 'folder'), { unlinks: REMOVED.length });
    const act = cascade.deletePath(S, 'folder', { confirm: true });
    const ended = act.then(() => null, err => err);
    await reached(held.atStart, act, 'its removal began');
    held.goOn();
    await held.afterSome;
    const coll = Object.getPrototypeOf(acts.door.mongo.col('probe'));
    const { bulkWrite, deleteMany } = coll;
    const refuse = function (real) { return async function (...a) { if (this.collectionName.endsWith('_file_tombstones')) throw new Error('refused by the test'); return real.apply(this, a); }; };
    coll.bulkWrite = refuse(bulkWrite); coll.deleteMany = refuse(deleteMany);
    // The rest of the folder goes from under the act: its removal finds no folder, and `mustExist` makes that a failure.
    fs.rmSync(path.join(acts.root(), 'folder'), { recursive: true });
    held.goOn();
    const err = await ended;
    coll.bulkWrite = bulkWrite; coll.deleteMany = deleteMany;
    assert.ok(err, 'premise: the act failed');
    assert.deepEqual(await pendingPaths(), FILES, 'premise: its notes are left');
    await passComesRound();
    assert.deepEqual(await servedPaths(), FILES, 'the pass still takes an act that failed for one at work');
  });

  /** A delete in a second process, ended after its first files. The parent is the server that starts again: it remembers no act. */
  async function restartInTheMiddle({ pass }) {
    await seedFolder();
    const child = fork(CHILD, [], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'], env: testChildEnv({
      MONGO_URI: process.env['MONGO_URI'], CONFIG_PATH: process.env['CONFIG_PATH'], DATA_ROOT: process.env['DATA_ROOT'],
      HELD_DELETE: JSON.stringify({ space: S, dir: 'folder', unlinks: REMOVED.length, pass, later: HOUR }),
    }) });
    const said = [];
    child.on('message', m => said.push(m));
    const ended = new Promise(r => child.once('exit', r));
    try {
      await waitFor(() => said.some(m => m.type === 'held' || m.type === 'error'), 60_000, 50, () => `the child said ${JSON.stringify(said)}`, { what: 'the held delete' });
    } finally {
      child.kill('SIGKILL');
      await ended;
    }
    assert.equal(said.find(m => m.type === 'error'), undefined, said.find(m => m.type === 'error')?.message);
    assert.deepEqual(FILES.map(p => acts.onDisk(p)), [false, false, true], 'premise: the delete was ended after its first files');
  }
  for (const pass of [false, true]) {
    const when = pass ? 'after the pass came round while it ran' : 'control, without the pass';
    it(`a restart in the middle of a delete, ${when}: the next pass tells what was removed and nothing else`, async () => {
      await restartInTheMiddle({ pass });
      await passComesRound();
      assert.deepEqual(await servedPaths(), REMOVED, 'a removed file is told to nobody, or one that is still there is');
      assert.ok(acts.onDisk('folder/c.txt'));
    });
  }
  it('a restart in the middle of a delete, after the pass came round: deleting the folder again tells every file', async () => {
    await restartInTheMiddle({ pass: true });
    assert.equal(await cascade.deletePath(S, 'folder', { confirm: true }), 'directory');
    await passComesRound();
    assert.deepEqual(await servedPaths(), FILES);
  });
});
