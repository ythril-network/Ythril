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
 * A record of a member that can stand for no place is passed over by the clock and by the prune alike, and the member's next acknowledgement replaces it.
 *
 * A rename carries the stored places and the members' records to another id, so the clock there is read again, of the deletions and of the records
 * (`a-position-clock-read-again-only-rises.test.js` holds the clock itself).
 *
 * Its date (`deletedAt`) is another thing than its place: the time at which it was made, which a member compares with the creation of a file at the same
 * path when the deletion names no version. So the date stays the time of now, however far ahead the place lies. The note that an act writes before it
 * touches a file is dated in the same way: what an act left undone is taken up again by that date. And a move's marker is kept for a day by the date, not
 * by the place.
 *
 * A date that is stored is never changed, also when it lies ahead of the clock, as one can that an earlier release took from the place. Where the clock
 * is the one that is wrong, a lowered date would lie before the creation of the file that the deletion erased, and a member would keep that file. The
 * arrival of a deletion leaves such a date for the same reason (`files/peer-tombstone-apply.ts`).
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

const SPACES = ['kept', 'highest', 'unreadable', 'last-year', 'foreign', 'usual', 'again', 'stored', 'begun', 'moved', 'carried'];
const HOUR_MS = 3_600_000;
const MARK = 'lastFileTombstoneAckedAt';
const inHours = (h) => new Date(Date.now() + h * HOUR_MS).toISOString();
const hashOf = (text) => createHash('sha256').update(text).digest('hex');
/** What the first member has acknowledged at the start, by space. In `highest` a second member has acknowledged more. The value of `last-year` is the first
 *  one that leaves no room. */
const ACKNOWLEDGED = {
  kept: inHours(1), highest: inHours(1), unreadable: '2099-01-01T00:00:00+02:00', 'last-year': '9999-01-01T00:00:00.000Z', usual: inHours(1), again: inHours(1),
  stored: inHours(-1), begun: inHours(1), moved: inHours(2),
};
const HIGHER = inHours(2);
/** Deletions as an earlier release stored them: the place is the date. One is not ahead, and the last two are another instance's. */
const [AHEAD, PAST] = [inHours(1), inHours(-0.5)];
const STORED = [
  ['marked', AHEAD, { origin: 'own' }], ['unmarked', AHEAD, {}], ['gone', AHEAD, { origin: 'own' }], ['past', PAST, { origin: 'own' }],
  ['passedon', AHEAD, { origin: 'relayed', issuer: 'another-instance', storedVia: PEER }], ['passedbefore', AHEAD, { issuer: 'another-instance', storedVia: PEER }],
].map(([id, at, extra]) => ({ _id: id, spaceId: 'stored', path: `${id}.txt`, deletedAt: at, positionAt: at, ...extra }));

describe('a file deletion takes its place above what a member acknowledged', { skip }, () => {
  let door, prune, ack, ensureQueryIndexes;

  before(async () => {
    // `there` is in no network, so its id is free for another space once it has a new one.
    door = await openPullDoor({ suite: 'ackedplace', spaces: SPACES, extraSpaces: ['there'], files: true, direction: 'both', lateral: ['highest'] });
    prune = await import('../../server/dist/brain/tombstone-prune.js');
    ack = await import('../../server/dist/sync/file-tombstone-ack.js');
    ({ ensureQueryIndexes } = await import('../../server/dist/spaces/ensure-query-indexes.js'));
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
  async function deleteAFile(space, { row = true, name = 'a.txt' } = {}) {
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

  it('a start and a prune leave the date of every stored deletion as it is, also of one that lies ahead of the clock', async () => {
    const S = 'stored';
    // The first case of all: an exchange reads the clock of every space it carries, and a start reads the clock after such rows were stored. The rows
    // stand in no `before`, so that this case alone sends them.
    await door.coll(S, 'file_tombstones').insertMany(STORED);
    const dates = async () => Object.fromEntries((await stored(S)).map(t => [t._id, t.deletedAt]).sort());
    const asStored = Object.fromEntries(STORED.map(t => [t._id, t.deletedAt]).sort());
    await ensureQueryIndexes();
    assert.deepEqual(await dates(), asStored, 'the start changed a date');
    await pruneNow(S);
    assert.deepEqual(await dates(), asStored, 'the prune changed a date');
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
    const S = 'last-year';
    const from = inHours(0);
    const { positionAt } = await deleteAFile(S);
    assert.ok(positionAt >= from && positionAt <= inHours(0), `the place is ${positionAt}`);
    assert.equal(ack.fileTombstoneFloorForSpace(door.config(), S).prune, false, 'the prune goes by a record that the clock passes over, so it removes a deletion that was sent to nobody');
    await door.sync();
    assert.deepEqual(sentPaths(S), ['a.txt'], 'the member was not sent the deletion');
    assert.equal(door.member()[MARK][S], positionAt, 'the member took the deletion, and its record is not the place it took');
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

  it('the note of an act that has begun is dated by the time of now too', async () => {
    const S = 'begun';
    const { writePendingFileTombstones } = await import('../../server/dist/files/tombstones.js');
    const from = inHours(0);
    await writePendingFileTombstones(S, ['a.txt'], { from: 'a.txt', to: 'b.txt' });
    const [note] = await stored(S);
    assert.ok(note.pending === true && note.writtenAt > ACKNOWLEDGED[S], `fixture: the note is not placed above ${ACKNOWLEDGED[S]}: ${JSON.stringify(note)}`);
    assert.ok(note.deletedAt >= from && note.deletedAt <= inHours(0), `the note is dated ${note.deletedAt}: a move that stops halfway is not finished before that time`);
  });

  it('the marker of a finished move leaves a day after its date, though its place lies ahead', async () => {
    const S = 'moved';
    await door.coll(S, 'file_tombstones').insertMany([['old', inHours(-25)], ['recent', inHours(-1)]].map(([id, deletedAt]) => (
      { _id: id, spaceId: S, path: `${id}.txt`, deletedAt, positionAt: inHours(1), origin: 'own', move: { from: `${id}.txt`, to: `${id}-moved.txt` } })));
    await pruneNow(S);
    assert.deepEqual((await stored(S)).map(t => t._id), ['recent'], 'the deletions that the prune left, both confirmed by the member');
  });

  it('a space that takes the id another one had goes on above what a member has confirmed of it', async () => {
    const { renameSpace } = await import('../../server/dist/spaces/rename.js');
    const { saveConfig } = await import('../../server/dist/config/loader.js');
    const saveAFact = async (fact) => {
      const { tool } = await toolDoor('there');
      const answer = await tool('save_fact', { fact, checkDuplicates: false });
      assert.equal(answer.code, 200, JSON.stringify(answer.body));
      return door.coll('there', 'facts').findOne({ fact });
    };
    await deleteAFile('there');
    await saveAFact('the first');
    await renameSpace('there', 'elsewhere');
    const place = inHours(1), pos = Date.parse(place) * 1000;
    const member = door.member();
    member[MARK] = { ...member[MARK], carried: place };
    member.lastPosPushed = { ...member.lastPosPushed, carried: pos };
    saveConfig(door.config()); // a rename reads the file first
    await renameSpace('carried', 'there');
    assert.deepEqual([door.member()[MARK].there, door.member().lastPosPushed.there], [place, pos], 'fixture: the rename did not carry the records of the member');
    const deletion = await deleteAFile('there', { name: 'b.txt' });
    assert.ok(deletion.positionAt > place, `the deletion's place ${deletion.positionAt} is not above ${place}`);
    const fact = await saveAFact('the second');
    assert.ok(fact.pos > pos, `the record's place ${fact.pos} is not above ${pos}: the member is never sent it`);
  });

  it('what a member has acknowledged in another space does not move this one', async () => {
    const from = inHours(0);
    const { positionAt } = await deleteAFile('foreign');
    assert.ok(positionAt >= from && positionAt <= inHours(0), `the place is ${positionAt}`);
  });
});
