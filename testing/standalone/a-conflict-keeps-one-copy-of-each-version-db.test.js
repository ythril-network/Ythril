/**
 * While we and a member hold different versions of a file that both changed, the member's version lies beside ours once (Q-1228).
 *
 * ## The rule
 *
 * While a conflict lasts, a version the member keeps is one copy and one conflict record, however many cycles pass. Another version of the member is another
 * copy. A conflict that is over is forgotten: in a new one the same version is shown again. What is known of the copies lies in memory, so a restart costs at
 * most one more of each.
 *
 * Run: a Mongo the harness accepts, then node --test testing/standalone/a-conflict-keeps-one-copy-of-each-version-db.test.js
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { openPullDoor } from './_pull-door.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();

const S = 'onecopy';
const FILE = 'note.txt';
const OURS = 'our version';

let door, memory, lifecycle;
/** Other texts in every case: what was learned of a version is kept in memory from one case to the next. */
let theirs, theirsLater;
let cases = 0;

const here = () => fs.readFileSync(path.join(door.localFilesRoot(S), FILE), 'utf8');
/** The text of every conflict copy beside the file here. */
const copies = () => fs.readdirSync(door.localFilesRoot(S)).filter(n => n !== FILE && n.startsWith('note_'))
  .map(n => fs.readFileSync(path.join(door.localFilesRoot(S), n), 'utf8')).sort();
const dropCopies = () => { for (const n of fs.readdirSync(door.localFilesRoot(S))) if (n.startsWith('note_')) fs.rmSync(path.join(door.localFilesRoot(S), n)); };
const records = () => door.coll(S, 'conflicts').countDocuments({ originalPath: FILE });
const cycles = async (n) => { for (let i = 0; i < n; i++) await door.sync(); };

describe('a conflict keeps one copy of each version of the member', { skip }, () => {
  before(async () => {
    door = await openPullDoor({ suite: S, spaces: [S], files: true, direction: 'pull', meta: { [S]: { suppressEmbeddings: true } } });
    memory = await import('../../server/dist/sync/told-tombstoned.js');
    lifecycle = await import('../../server/dist/spaces/lifecycle.js');
  });
  after(async () => { await door?.close(); });
  beforeEach(async () => {
    await door.reset({ direction: 'pull' });
    cases++;
    theirs = `the member's version, ${cases}`;
    theirsLater = `the member's later version, ${cases}`;
    door.writeLocalFile(S, FILE, OURS);
    door.seedPeerFile(S, FILE, theirs);
  });

  it('one copy and one record after three cycles, and the unchanged version is not fetched again', async () => {
    await cycles(3);
    assert.deepEqual(copies(), [theirs], 'the same version was stored again');
    assert.equal(await records(), 1, 'the same version was recorded again');
    assert.equal(door.state.fileDownloads.length, 1, 'the same version was fetched again');
    assert.equal(here(), OURS);
  });

  it('another version of the member is one more copy', async () => {
    await cycles(2);
    door.seedPeerFile(S, FILE, theirsLater);
    await cycles(2);
    assert.deepEqual(copies(), [theirs, theirsLater].sort(), 'not one copy of each version');
    assert.equal(await records(), 2);
    assert.equal(here(), OURS);
  });

  it('a restart costs at most one more copy', async () => {
    await cycles(2);
    assert.equal(copies().length, 1, 'control: one copy before the restart');
    memory.forgetConflictCopies();
    await cycles(3);
    assert.ok(copies().length <= 2, `${copies().length} copies after a restart`);
  });

  it('a version of an earlier conflict that comes back in a new one lies beside ours again', async () => {
    await cycles(1);
    assert.deepEqual(copies(), [theirs], 'control: no conflict to begin with');
    dropCopies();
    door.writeLocalFile(S, FILE, theirs);                  // we took theirs: the conflict is over
    await cycles(1);
    door.seedPeerFile(S, FILE, theirsLater);
    await cycles(1);
    assert.equal(here(), theirsLater, 'control: the member\'s change alone did not arrive');
    door.writeLocalFile(S, FILE, OURS);
    door.seedPeerFile(S, FILE, theirs);                    // both changed, the member back to the version we once had beside ours
    await cycles(1);
    assert.deepEqual(copies(), [theirs], 'the member\'s version is shown nowhere');
    assert.equal(here(), OURS);
  });

  it('after a wipe of the files the member\'s version lies beside a new file of ours again', async () => {
    await cycles(1);
    assert.deepEqual(copies(), [theirs], 'control: no conflict to begin with');
    await lifecycle.wipeSpace(S, ['files']);
    assert.deepEqual(copies(), [], 'control: the wipe left the copy');
    door.writeLocalFile(S, FILE, OURS);
    await cycles(1);
    assert.deepEqual(copies(), [theirs], 'the member\'s version is shown nowhere');
  });

  it('control: a file we lost is fetched, whatever lay beside it', async () => {
    await cycles(1);
    fs.rmSync(path.join(door.localFilesRoot(S), FILE));
    await door.coll(S, 'files').deleteOne({ _id: FILE });
    await cycles(1);
    assert.equal(here(), theirs);
  });
});
