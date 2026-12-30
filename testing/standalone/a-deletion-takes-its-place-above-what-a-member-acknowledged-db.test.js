/**
 * After a start, a file deletion takes its place above every place that a member has acknowledged.
 *
 * ## The rule
 *
 * A file deletion made here takes a place (`positionAt`) from this instance's own clock. A member that took a page of deletions is recorded with the
 * place it has acknowledged, and the prune removes what every member has acknowledged. So a new deletion needs a place above every acknowledged one, or
 * the prune takes it for one that every member has. The clock's first read in a process looks at two things: the highest place that is stored, and the
 * highest place that a member has acknowledged for the space. The second one counts when the prune has removed the rows that carried the first.
 *
 * Its date (`deletedAt`) is another thing than its place: the time at which it was made, which a member compares with the creation of a file at the same
 * path when the deletion names no version. So the date stays the time of now, however far ahead the place lies. A deletion that an earlier release stored
 * carries its place as its date: the start and every prune lower a date of this instance's own that lies ahead to now.
 *
 * ## How the case is reached
 *
 * The clock of a space is read once per process, so every case has a space of its own that nothing stamped in before: that is what a start looks like.
 * A cycle reads the clock of every space it carries, so what the members have acknowledged stands in their records before the first case, as the push
 * writes it. No row carries those places any more, as after a prune.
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
import { openPullDoor, LATERAL, PEER } from './_pull-door.mjs';
import { toolDoor } from './_file-act-doors.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();

const SPACES = ['kept', 'highest', 'unreadable', 'last-year', 'foreign', 'usual', 'again', 'stored'];
const HOUR_MS = 3_600_000;
const MARK = 'lastFileTombstoneAckedAt';
const inHours = (h) => new Date(Date.now() + h * HOUR_MS).toISOString();
const hashOf = (text) => createHash('sha256').update(text).digest('hex');
/** What the first member has acknowledged at the start, by space. In `highest` a second member has acknowledged more. */
const ACKNOWLEDGED = {
  kept: inHours(1), highest: inHours(1), unreadable: '2099-01-01T00:00:00+02:00', 'last-year': '9999-12-31T23:59:59.999Z', usual: inHours(1), again: inHours(1),
  stored: inHours(-1),
};
const HIGHER = inHours(2);
/** Deletions as an earlier release stored them: the place is the date. One of its own is not ahead, and the last two are another instance's. */
const [AHEAD, PAST] = [inHours(1), inHours(-0.5)];
const STORED = [
  ['marked', AHEAD, { origin: 'own' }], ['unmarked', AHEAD, {}], ['gone', AHEAD, { origin: 'own' }], ['past', PAST, { origin: 'own' }],
  ['passedon', AHEAD, { origin: 'relayed', issuer: 'another-instance', storedVia: PEER }], ['passedbefore', AHEAD, { issuer: 'another-instance', storedVia: PEER }],
].map(([id, at, extra]) => ({ _id: id, spaceId: 'stored', path: `${id}.txt`, deletedAt: at, positionAt: at, ...extra }));

describe('a file deletion takes its place above what a member acknowledged', { skip }, () => {
  let door, prune, ack;

  before(async () => {
    door = await openPullDoor({ suite: 'ackedplace', spaces: SPACES, files: true, direction: 'both', lateral: ['highest'] });
    prune = await import('../../server/dist/brain/tombstone-prune.js');
    ack = await import('../../server/dist/sync/file-tombstone-ack.js');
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

  it('a stored deletion of its own that is dated ahead is dated now by a prune, so a file made again after that stays', async () => {
    const S = 'stored';
    const self = { instanceId: door.instanceId, instanceLabel: 'Receiver' };
    // The first case of all: an exchange reads the clock of every space it carries, and a start reads the clock after such rows were stored. The rows
    // stand in no `before`, so that this case alone sends them.
    await door.coll(S, 'file_tombstones').insertMany(STORED);
    const from = inHours(0);
    await pruneNow(S);
    const rows = Object.fromEntries((await stored(S)).map(t => [t._id, t]));
    const lowered = Object.keys(rows).filter(id => rows[id].deletedAt >= from && rows[id].deletedAt <= inHours(0)).sort();
    assert.deepEqual(lowered, ['gone', 'marked', 'unmarked'], 'the dates that were lowered to now');
    assert.deepEqual(STORED.map(t => rows[t._id].positionAt), STORED.map(t => t.positionAt), 'a place moved with its date');
    assert.deepEqual(['passedon', 'passedbefore', 'past'].map(id => rows[id].deletedAt), [AHEAD, AHEAD, PAST], 'a date was changed that another clock gave, or that is not ahead');
    await elapse(5, 'timestamps differ: the files made again are created after the date that was lowered');
    const now = inHours(0);
    for (const id of ['marked', 'unmarked']) await putAFile(S, `${id}.txt`, { author: self, createdAt: now, updatedAt: now });
    await door.sync();
    assert.deepEqual(sentPaths(S).filter(p => ['marked.txt', 'unmarked.txt', 'gone.txt'].includes(p)), ['gone.txt'],
      'the member was sent a deletion that takes a new file');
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

  it('a record that is not spelled as a place is passed over, and the deletion takes the place of now', async () => {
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
