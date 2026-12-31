/**
 * "Does this deletion refuse the content of the file that stands here" is ONE question. This file is its pure half; what every door does with the answer
 * is held by `the-content-of-a-file-is-refused-only-with-its-record-db.test.js`.
 *
 * ## The rule (`deletionSpeaksAgainstRecordHere`, `files/tombstone-shadow.ts`)
 *
 * A held deletion lets the content of a file pass only when all of these hold: a live record with a version stands at the path; the deletion was not made
 * on this instance, by its mark or by its issuer; the member that brings the content delivered the record or wrote it; and the deletion does not refuse
 * the record from that member (`heldTombstoneRefuses`). Anything missing is a refusal. One deletion made here lets content pass: that of a file without a
 * record, which names no version, once the record of a file stands there that was made after it.
 *
 * A deletion made here of an entry that had no content names none (`deletedHereWithoutContent`). It refuses the content of that entry, whether its record
 * comes again or not, and of no other file: not of one whose record says that it was made after the deletion, not of a later version, and not where the
 * deletion names no version at all.
 *
 * Which deletions are not sent to members is a question of its own (`passedByTheFileHere`): the ones a member would take the new file away for.
 *
 * ## What it prevents
 *
 * A record that stands for ever without its content; and, on the other side, a file that comes back although it was deleted here.
 *
 * Run: node --test testing/standalone/a-deletion-refuses-a-files-content-by-one-question.test.js   (requires a prior `npm run build:server`)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { loadDistModule, needModule } from './_load-dist-module.mjs';

const HERE = 'this-instance', P = 'the-member-that-brings-it', Q = 'another-member', T = 'a-third-instance';
const HASH = 'a'.repeat(64);
const DELETED = '2026-09-01T00:00:00.000Z', EARLIER = '2026-08-01T00:00:00.000Z', LATER = '2026-10-01T00:00:00.000Z';

let loaded;
before(async () => { loaded = await loadDistModule('../../server/dist/files/tombstone-shadow.js', import.meta.url); });
const speaks = (t, row, from) => needModule(loaded, ['deletionSpeaksAgainstRecordHere'], 'the question for the content of a file').deletionSpeaksAgainstRecordHere(t, row, { from, self: HERE });
const ownEntry = (t, row) => needModule(loaded, ['deletedHereWithoutContent'], 'the entry that was deleted here without its content').deletedHereWithoutContent(t, row);
const passed = (t, row) => needModule(loaded, ['passedByTheFileHere'], 'the deletions that a file here is past').passedByTheFileHere(t, row, HERE);

/** Another member's deletion, and the live record that the member P wrote and delivered: the pair whose content passes. */
const deletion = { issuer: Q, rowSeq: 500, contentHash: HASH, deletedAt: DELETED };
const record = { seq: 7, author: { instanceId: P }, deliveredBy: P, createdAt: EARLIER };
/** A deletion made here of a file that had no record: it names the content, and no version. */
const unrecorded = { issuer: HERE, issuedHere: true, contentHash: HASH, deletedAt: DELETED };

describe('does a held deletion refuse the content of the record that stands here', () => {
  it('no, when the member that wrote and delivered the record brings its content and another one had deleted the file', () => {
    assert.equal(speaks(deletion, record, P), false);
  });

  /** One thing changed in the pair above, and P brings the content. `true`: it is refused. */
  const CHANGED = [
    ['no record', deletion, undefined, true],
    ['a record that a soft delete flagged', deletion, { ...record, deletedAt: DELETED }, true],
    ['a row that arriving bytes made', deletion, { ...record, seq: 0 }, true],
    ['a row without a version', deletion, { ...record, seq: undefined }, true],
    ['a deletion made here', { ...deletion, issuer: HERE, issuedHere: true }, record, true],
    ['a deletion made here that carries no mark', { ...deletion, issuer: HERE }, record, true],
    ['a deletion that is marked as made here, whoever it names', { ...deletion, issuedHere: true }, record, true],
    ['the member itself had deleted the file', { ...deletion, issuer: P }, record, true],
    ['a deletion that names nobody', { ...deletion, issuer: undefined }, record, true],
    ['a record that names no author', deletion, { ...record, author: undefined }, true],
    ['a third instance wrote the record, the member passed it on', deletion, { ...record, author: { instanceId: T } }, true],
    ['another member passed the record on, its author brings the content', deletion, { ...record, deliveredBy: Q }, false],
    ['the member brings the content of a record that another one wrote and delivered', deletion, { ...record, author: { instanceId: Q }, deliveredBy: Q }, true],
    ['the deletion came from the member as this instance\'s parent, and so did the record', { ...deletion, issuer: T, storedVia: P }, { ...record, author: { instanceId: T } }, false],
    ['the deletion came from the member as this instance\'s parent, and another one wrote and delivered the record', { ...deletion, issuer: T, storedVia: P }, { ...record, author: { instanceId: Q }, deliveredBy: Q }, true],
    ['the deletion came from another parent',{ ...deletion, issuer: T, storedVia: Q }, { ...record, author: { instanceId: T } }, true],
    ['a deletion that names no version', { ...deletion, rowSeq: undefined }, record, false],
    ['a deletion made here of a file without a record, and the file was made after it', { ...unrecorded }, { ...record, createdAt: LATER }, false],
    ['a deletion made here of a file without a record, and the file was made before it', { ...unrecorded }, record, true],
    ['a deletion made here of a file without a record, and the time of the file cannot be read', { ...unrecorded }, { ...record, createdAt: 'yesterday' }, true],
    ['a deletion made here of a file without a record, and the member neither wrote nor delivered the later file', { ...unrecorded },
      { ...record, createdAt: LATER, author: { instanceId: Q }, deliveredBy: Q }, true],
    ['a deletion made here of a version, and the file was made after it', { ...unrecorded, rowSeq: 500 }, { ...record, createdAt: LATER }, true],
  ];
  for (const [what, t, row, refused] of CHANGED) {
    it(`${refused ? 'yes' : 'no'}: ${what}`, () => assert.equal(speaks(t, row, P), refused));
  }

  it('yes, when nobody is known to bring it: an own write, or a caller that cannot say who', () => {
    assert.equal(speaks(deletion, record, undefined), true);
    assert.equal(speaks(deletion, { ...record, deliveredBy: '' }, ''), true);
  });
});

describe('the entry that was deleted here while its content was missing', () => {
  const own = { issuer: HERE, issuedHere: true, rowSeq: 7, deletedAt: DELETED };
  const CASES = [
    ['the entry comes again', own, record, true],
    ['an earlier version of it comes', { ...own, rowSeq: 9 }, record, true],
    ['no record stands: the deletion took it away', own, undefined, true],
    ['only the record that a soft delete flagged is left', own, { ...record, deletedAt: DELETED }, true],
    ['a member sent the deletion back: it names this instance and carries no mark', { ...own, rowSeq: 500, issuedHere: undefined }, record, false],
    ['a member sent it back, and no record stands', { ...own, issuedHere: undefined }, undefined, false],
    ['a row that arriving bytes made stands there', own, { ...record, seq: 0, sha256: HASH }, false],
    ['a later version of it comes', own, { ...record, seq: 8 }, false],
    ['the file was made after the deletion, with a lower version', { ...own, rowSeq: 500 }, { ...record, createdAt: LATER }, false],
    ['the deletion names no version: what was deleted had no record', { ...own, rowSeq: undefined }, record, false],
    ['a record that names neither a version nor its content', { ...own, rowSeq: 500 }, { ...record, seq: undefined }, false],
    ['the record has its content already', own, { ...record, sha256: HASH }, false],
    ['the deletion names the content: the other question answers', { ...own, contentHash: HASH }, record, false],
    ['another member deleted it', { ...own, issuer: Q, issuedHere: undefined }, record, false],
    ['the deletion names no version, and no record stands', { ...own, rowSeq: undefined }, undefined, false],
    ['the time of the record cannot be read: it counts as the deleted one', own, { ...record, createdAt: 'yesterday' }, true],
  ];
  for (const [what, t, row, refused] of CASES) it(`${refused ? 'refused' : 'not refused'}: ${what}`, () => assert.equal(ownEntry(t, row), refused));
});

describe('is the file that stands here past a deletion, so that no member is sent it', () => {
  const madeHere = { seq: 501, author: { instanceId: HERE }, createdAt: EARLIER };
  const own = { ...deletion, issuer: HERE, issuedHere: true };
  const CASES = [
    ['a member\'s file whose content the deletion lets pass', deletion, record, true],
    ['a file uploaded here at the path that another member had deleted', deletion, madeHere, true],
    ['a member\'s file that was moved to the path here', deletion, { ...madeHere, author: { instanceId: P }, deliveredBy: '' }, true],
    ['a member\'s file that was moved here to a path that had been deleted here', own, { ...madeHere, author: { instanceId: P }, deliveredBy: '' }, true],
    ['a file of this instance at the version the deletion names', deletion, { ...madeHere, seq: 500 }, false],
    ['a file made here again after its own deletion: a member sees by itself that it is newer', own, madeHere, false],
    ['the deletion names no version, and another member wrote the file here', { ...deletion, rowSeq: undefined, issuer: P }, { ...madeHere, createdAt: LATER }, false],
    ['the deletion names no version, and its issuer made the file after it', { ...own, rowSeq: undefined }, { ...madeHere, createdAt: LATER }, true],
    ['a deletion made here, beside the record a member sent again', own, record, false],
    ['a deletion made here of a file without a record, and a member made the file here after it', unrecorded, { ...record, createdAt: LATER }, true],
    ['a deletion made here of a file without a record, and the member\'s file is older', unrecorded, record, false],
    ['no record', deletion, undefined, false],
    ['a record that a soft delete flagged', deletion, { ...madeHere, deletedAt: DELETED }, false],
    ['a row that arriving bytes made', deletion, { ...record, seq: 0 }, false],
  ];
  for (const [what, t, row, isPast] of CASES) it(`${isPast ? 'not sent' : 'sent'}: ${what}`, () => assert.equal(passed(t, row), isPast));
});
