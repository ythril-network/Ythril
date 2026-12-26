/**
 * After a start, a file deletion takes its place above every place that a member has acknowledged.
 *
 * ## The rule
 *
 * A file deletion made here takes a place (`positionAt`) from this instance's own clock. A member that took a page of deletions is recorded with the
 * place it has acknowledged, and the prune removes what every member has acknowledged. So a new deletion needs a place above every acknowledged one, or
 * the prune takes it for one that every member has. The clock's first read in a process looks at two things: the highest place that is stored, and the
 * highest place that a member has acknowledged for the space. The second one counts when the prune has removed the rows that carried the first, and when
 * the stored places cannot be read.
 *
 * Its date (`deletedAt`) is another thing than its place: the time at which it was made, which a member compares with the creation of a file at the same
 * path when the deletion names no version. So the date stays the time of now, however far ahead the place lies.
 *
 * ## How the case is reached
 *
 * The clock of a space is read once per process, so every case has a space of its own that nothing stamped in before: that is what a start looks like.
 * A cycle reads the clock of every space it carries, so what the members have acknowledged stands in their records before the first case, as the push
 * writes it. No row carries those places any more, as after a prune. The case of the read that fails comes before the first cycle, and says that its
 * read did fail.
 *
 * Run: node --test testing/standalone/a-deletion-takes-its-place-above-what-a-member-acknowledged-db.test.js   (requires a prior build of server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { elapse } from '../_shared/sleep.mjs';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { build } from './_push-door.mjs';
import { openPullDoor, LATERAL } from './_pull-door.mjs';
import { toolDoor } from './_file-act-doors.mjs';
import { failTheSeedRead } from './_b81c-seed-fault.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();

const SPACES = ['kept', 'highest', 'unreadable', 'last-year', 'foreign', 'usual', 'again', 'unread'];
const HOUR_MS = 3_600_000;
const MARK = 'lastFileTombstoneAckedAt';
const inHours = (h) => new Date(Date.now() + h * HOUR_MS).toISOString();
const hashOf = (text) => createHash('sha256').update(text).digest('hex');
/** What the first member has acknowledged at the start, by space. In `highest` a second member has acknowledged more. */
const ACKNOWLEDGED = {
  kept: inHours(1), highest: inHours(1), unreadable: 'not an instant', 'last-year': '9999-12-31T23:59:59.999Z', usual: inHours(1), again: inHours(1),
  unread: inHours(1),
};
const HIGHER = inHours(2);

describe('a file deletion takes its place above what a member acknowledged', { skip }, () => {
  let door, prune, ack, tombstones;

  before(async () => {
    door = await openPullDoor({ suite: 'ackedplace', spaces: SPACES, files: true, direction: 'both', lateral: ['highest'] });
    prune = await import('../../server/dist/brain/tombstone-prune.js');
    ack = await import('../../server/dist/sync/file-tombstone-ack.js');
    tombstones = await import('../../server/dist/files/tombstones.js');
    const other = door.config().networks.find(n => n.id === door.LATERAL_NET).members.find(m => m.instanceId === LATERAL);
    door.member()[MARK] = { ...ACKNOWLEDGED };
    other[MARK] = { highest: HIGHER };
  });
  after(async () => { await door?.close(); });

  const stored = (space) => door.coll(space, 'file_tombstones').find({}).toArray();

  /** Upload-shaped: the bytes and the row. */
  async function putAFile(space, name, extra = {}) {
    const text = `bytes of ${space}/${name}`;
    door.writeLocalFile(space, name, text);
    await door.coll(space, 'files').insertOne(build.filemeta(space, name, 3, { sizeBytes: text.length, sha256: hashOf(text), ...extra }));
  }
  /** A file, or only its bytes (`row: false`), deleted through the real tool. Returns the deletion that is on record. */
  async function deleteAFile(space, { row = true } = {}) {
    const name = 'a.txt';
    if (row) await putAFile(space, name); else door.writeLocalFile(space, name, 'bytes that no row names');
    const { tool } = await toolDoor(space);
    const answer = await tool('delete_file', { path: name });
    assert.equal(answer.code, 200, JSON.stringify(answer.body));
    const rows = (await stored(space)).filter(t => t.path === name);
    assert.equal(rows.length, 1, `fixture: ${rows.length} deletions on record`);
    assert.equal(typeof rows[0].positionAt, 'string', 'fixture: the deletion has no place');
    return rows[0];
  }
  /** The prune as the job runs it for one space: at what the members of the space have acknowledged. */
  async function pruneNow(space) {
    const floor = ack.fileTombstoneFloorForSpace(door.config(), space);
    assert.equal(floor.prune, true, `fixture: the prune is held back: ${JSON.stringify(floor)}`);
    await prune.pruneFileTombstonesToFloor(space, floor);
  }
  const sentPaths = (space) => door.state.fileTombstonesReceived.filter(t => t.spaceId === space).map(t => t.path);

  it('the place is above the acknowledged one also when the stored places cannot be read', async () => {
    const S = 'unread';
    const place = ACKNOWLEDGED[S];
    const restore = failTheSeedRead(door.mongo, S, { field: 'positionAt' });
    try {
      const deletion = await deleteAFile(S);
      assert.ok(tombstones.fileTombstoneSeedFallbackCounts()[S] > 0, 'fixture: the stored places were read');
      assert.ok(deletion.positionAt > place, `the place ${deletion.positionAt} is not above ${place}`);
    } finally { restore(); }
  });

  it('a prune before the next exchange leaves the new deletion, and the exchange sends it', async () => {
    const S = 'kept';
    const place = ACKNOWLEDGED[S];
    const deletion = await deleteAFile(S);
    await pruneNow(S);
    assert.deepEqual((await stored(S)).map(t => t.path), ['a.txt'], `the prune removed a deletion that was sent to nobody: its place ${deletion.positionAt} is not above ${place}`);
    await door.sync();
    assert.deepEqual(sentPaths(S), ['a.txt'], 'the member was not sent the deletion');
    assert.ok(door.member()[MARK][S] > place, 'the member took the deletion, and its place did not move');
  });

  it('two members: the place is above the highest that one of them has acknowledged', async () => {
    const deletion = await deleteAFile('highest');
    assert.ok(deletion.positionAt > HIGHER, `the place ${deletion.positionAt} is not above ${HIGHER}: once the first member takes the deletion, it counts as taken by both`);
  });

  it('a record of a member that names no instant is passed over, and the deletion takes the place of now', async () => {
    const from = inHours(0);
    const { positionAt } = await deleteAFile('unreadable');
    assert.ok(positionAt >= from && positionAt <= inHours(0), `the place is ${positionAt}`);
  });

  it('a record that leaves no room for a place above it is passed over, and the deletion takes the place of now', async () => {
    const from = inHours(0);
    const { positionAt } = await deleteAFile('last-year');
    assert.ok(positionAt >= from && positionAt <= inHours(0), `the place is ${positionAt}`);
  });

  it('its date is the time of now, so a file made again at the path outlives a deletion that names no version', async () => {
    const S = 'again';
    const place = ACKNOWLEDGED[S];
    const from = inHours(0);
    const deletion = await deleteAFile(S, { row: false });
    assert.equal(deletion.rowSeq, undefined, 'fixture: the deletion names a version');
    assert.ok(deletion.positionAt > place, `the place ${deletion.positionAt} is not above ${place}`);
    assert.ok(deletion.deletedAt >= from && deletion.deletedAt <= inHours(0), `the date is ${deletion.deletedAt}`);
    await elapse(5, 'timestamps differ: the file made again is created after the deletion');
    const now = inHours(0);
    await putAFile(S, 'a.txt', { author: { instanceId: door.instanceId, instanceLabel: 'Receiver' }, createdAt: now, updatedAt: now });
    await door.sync();
    assert.deepEqual(sentPaths(S), [], 'the member was sent a deletion that takes the new file');
  });

  it('what a member has acknowledged in another space does not move this one', async () => {
    const from = inHours(0);
    const { positionAt } = await deleteAFile('foreign');
    assert.ok(positionAt >= from && positionAt <= inHours(0), `the place is ${positionAt}`);
  });
});
