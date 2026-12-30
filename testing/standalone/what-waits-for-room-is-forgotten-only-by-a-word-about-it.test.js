/**
 * What of a space waits for room is known by the last word of each transfer, and only a word about room takes it back (Q-982).
 *
 * ## What it prevents
 *
 * A side at its storage limit says so beside its Merkle root, and the member then takes a difference for no loss. A word forgotten too early turns a full
 * space into a possible data loss in the log. One kept for ever hides a real loss. And a member that has no room for one large file could be sent every
 * other file of the space whole, to refuse each.
 *
 * ## What it holds
 *
 * - `sync/waits-for-room.ts`: a refusal for room notes the transfer, a transfer that ended or reached the bound of its cycle takes it back, and one that
 *   broke off for another reason changes nothing. A word nobody repeats counts for a day.
 * - A file pushed here takes back the refusal of one before it only when it is as large.
 * - What is pushed here and what is fetched from here are two transfers. A small page a member sends finds room where the page this instance asked it for
 *   had none, and says nothing about that one. The other way round it does: once this instance has every file that the member held when it was asked for its
 *   list, one that was sent and refused before that is among them, and the member does not send it again. One that was refused since is not.
 * - `sync/files-without-room.ts`: after a refusal files of at most half the size are offered. How many wait is said once per window, and again after all
 *   of them went over. What is no answer to the question for room is thrown on.
 *
 * Run: node --test testing/standalone/what-waits-for-room-is-forgotten-only-by-a-word-about-it.test.js (requires a prior `npm run build:server`)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { importOrFail } from '../_shared/import-or-fail.mjs';
import { logLinesDuring } from './_log-lines.mjs';

let waits, files, QuotaError;
before(async () => {
  waits = await importOrFail('server/dist/sync/waits-for-room.js', 'what of a space waits for room, and with which member');
  files = await importOrFail('server/dist/sync/files-without-room.js', 'which files are still offered to a member without room');
  ({ QuotaError } = await importOrFail('server/dist/quota/quota.js'));
});

let spaces = 0;
/** A space no other case has noted anything of. */
const freshSpace = () => `waits${++spaces}`;
const MEMBER = 'peer-1', OTHER = 'peer-2';

describe('what waits for room is known by the last word of each transfer', () => {
  it('a refusal is known on its own side only, with its member, until the same transfer is taken', () => {
    const spaceId = freshSpace();
    const facts = { spaceId, memberId: MEMBER, side: 'here', door: 'pull', what: 'facts' };
    const pushed = { spaceId, memberId: OTHER, side: 'there', door: 'push', what: 'facts' };
    const seen = () => [waits.waitsHere(spaceId), waits.waitsWith(spaceId, MEMBER), waits.waitsWith(spaceId, OTHER)];
    assert.deepEqual(seen(), [false, false, false]);
    waits.noteRoom(pushed, true);
    assert.deepEqual(seen(), [false, false, true], 'what waits at the member is told as waiting here, or with another member');
    waits.noteRoom(facts, true);
    waits.noteRoom({ ...facts, what: 'edges' }, false);
    assert.deepEqual(seen(), [true, true, true], 'the word of one family took back that of another');
    waits.noteRoom(facts, false);
    assert.deepEqual(seen(), [false, false, true]);
  });

  it('a word nobody repeats counts for a day', () => {
    const spaceId = freshSpace();
    waits.noteRoom({ spaceId, memberId: MEMBER, side: 'here', door: 'pull', what: 'facts' }, true, 1_000);
    assert.equal(waits.waitsHere(spaceId, 1_000 + waits.COUNTS_FOR_MS - 1), true);
    assert.equal(waits.waitsHere(spaceId, 1_000 + waits.COUNTS_FOR_MS), false);
  });

  for (const [how, outcome, waiting] of [
    ['ended', { truncated: false }, false],
    ['reached the bound of its cycle', { truncated: true, stoppedBy: 'cap' }, false],
    ['had no room again', { truncated: true, stoppedBy: 'room' }, true],
    ['broke off with a fault', { truncated: true, stoppedBy: 'error' }, true],
    ['was held for another reason', { truncated: true, stoppedBy: 'held' }, true],
  ]) {
    it(`a transfer that ${how} ${waiting ? 'leaves it waiting' : 'takes it back'}`, () => {
      const spaceId = freshSpace();
      const transfer = { spaceId, memberId: MEMBER, side: 'here', door: 'pull', what: 'facts' };
      waits.noteTransfer(transfer, { truncated: true, stoppedBy: 'room' });
      waits.noteTransfer(transfer, outcome);
      assert.equal(waits.waitsHere(spaceId), waiting);
    });
  }

  it('a file pushed here takes back the refusal of one before it only when it is as large', () => {
    const spaceId = freshSpace();
    waits.notePushedFile(spaceId, MEMBER, 100, true);
    waits.notePushedFile(spaceId, MEMBER, 10, false);
    assert.equal(waits.waitsHere(spaceId), true, 'a small file that found room says that the large one has some');
    waits.notePushedFile(spaceId, MEMBER, 100, false);
    assert.equal(waits.waitsHere(spaceId), false);
  });

  it('what a member sends here and finds room says nothing about what this instance asked it for and had no room for', () => {
    const pages = freshSpace(), bytes = freshSpace();
    const facts = { spaceId: pages, memberId: MEMBER, side: 'here', what: 'facts' };
    waits.noteRoom({ ...facts, door: 'pull' }, true);
    waits.noteRoom({ ...facts, door: 'push' }, false);
    assert.equal(waits.waitsHere(pages), true, 'a page that was sent here takes back the refusal of one that was fetched');
    const leg = new files.FilesWithoutRoom(bytes, { instanceId: MEMBER, label: 'The member' });
    leg.here(new QuotaError('files', 2, 1));
    leg.ended('here', true);
    waits.notePushedFile(bytes, MEMBER, 1_000_000, false);
    assert.equal(waits.waitsHere(bytes), true, 'a file that was sent here takes back the refusal of one that was to be fetched');
  });

  it('a file that was refused here waits no longer once every file is here that its member held then', () => {
    const spaceId = freshSpace();
    const leg = (memberId = MEMBER) => new files.FilesWithoutRoom(spaceId, { instanceId: memberId, label: 'The member' });
    const refusedAt = Date.now();
    waits.notePushedFile(spaceId, MEMBER, 1_000_000, true);
    // When the member was asked for its list, by a leg that has every file of it.
    const before = refusedAt - 1_000, after = refusedAt + 60_000;
    leg().ended('here', false);
    assert.equal(waits.waitsHere(spaceId), true, 'a cycle that broke off says that nothing waits');
    leg().ended('here', true);
    assert.equal(waits.waitsHere(spaceId), true, 'a leg that came to every file it was told of, and may not have been told of all, says that nothing waits');
    leg().ended('here', true, before);
    assert.equal(waits.waitsHere(spaceId), true, 'it was refused after the member was asked for its list, and counts as one that is here');
    leg().ended('there', true, after);
    assert.equal(waits.waitsHere(spaceId), true, 'what was sent to the member says something about room here');
    leg(OTHER).ended('here', true, after);
    assert.equal(waits.waitsHere(spaceId), true, 'the files of another member say something about this one\'s');
    leg().ended('here', true, after);
    assert.equal(waits.waitsHere(spaceId), false, 'it waits for a file that is here');
  });
});

describe('the spaces of a cycle that were held', () => {
  it('one that is held for two reasons is listed with both, with the members and the families of each', async () => {
    const { mergeNotExchanged } = await importOrFail('server/dist/sync/spaces-not-exchanged.js', 'which spaces a cycle did not exchange, and why');
    const held = (reason, member, ...families) => ({ held: [{ spaceId: 'full', members: [member], reason, families }] });
    const merged = mergeNotExchanged([held('no room here', MEMBER, 'facts'), held('no room there', OTHER, 'files'), held('no room here', OTHER, 'edges', 'facts')]);
    assert.deepEqual(merged.held, [
      { spaceId: 'full', members: [MEMBER, OTHER], reason: 'no room here', families: ['facts', 'edges'] },
      { spaceId: 'full', members: [OTHER], reason: 'no room there', families: ['files'] },
    ]);
  });
});

describe('the files of one cycle that wait for room', () => {
  const legOf = (spaceId) => new files.FilesWithoutRoom(spaceId, { instanceId: MEMBER, label: 'The member' });
  const lineOf = async (leg, side, complete) => (await logLinesDuring(async () => { leg.ended(side, complete); })).lines.filter(l => /storage limit/.test(l));

  it('after a refusal only files of at most half the size are offered, and what is not offered waits', () => {
    const leg = legOf(freshSpace());
    assert.equal(leg.offers(1_000), true);
    leg.there(1_000);
    assert.deepEqual([leg.offers(501), leg.offers(500)], [false, true]);
    leg.there(400);
    assert.deepEqual([leg.offers(201), leg.offers(200)], [false, true]);
    assert.deepEqual(leg.sides(), { here: false, there: true });
  });

  it('how many wait is said once per window, and again after all of them went over', async () => {
    const spaceId = freshSpace();
    const waiting = () => { const leg = legOf(spaceId); leg.there(1_000); leg.offers(900); return leg; };
    const [line, ...more] = await lineOf(waiting(), 'there', true);
    assert.ok(line?.includes(spaceId) && line.includes('2 file(s)') && more.length === 0, `said: ${line}`);
    assert.equal(waits.waitsWith(spaceId, MEMBER), true);
    assert.deepEqual(await lineOf(waiting(), 'there', true), [], 'said in every cycle');
    await lineOf(legOf(spaceId), 'there', false);
    assert.equal(waits.waitsWith(spaceId, MEMBER), true, 'a cycle that did not come to every file says that none waits');
    await lineOf(legOf(spaceId), 'there', true);
    assert.equal(waits.waitsWith(spaceId, MEMBER), false);
    assert.equal((await lineOf(waiting(), 'there', true)).length, 1, 'the next time the member is full is never told');
  });

  it('what is no answer to the question for room is thrown on', () => {
    const leg = legOf(freshSpace());
    assert.throws(() => leg.here(new Error('the disk is gone')), /the disk is gone/);
    assert.deepEqual(leg.sides(), { here: false, there: false });
    leg.here(new QuotaError('files', 2, 1));
    assert.deepEqual(leg.sides(), { here: true, there: false });
  });
});
