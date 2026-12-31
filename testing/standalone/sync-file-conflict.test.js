/**
 * What happens to a peer's copy of a file, and where a conflicting copy lands.
 *
 * Extracted from `syncFiles` (god-file split, slice 2b). Two pure decisions, both previously untested
 * and both with a failure mode that is quiet rather than loud.
 *
 * ── Why the three-way decision matters ──────────────────────────────────────────────────────────
 *
 * Records are resolved last-writer-wins by `seq`. A FILE has no seq — there is nothing to compare but
 * the bytes — so when both sides have the same path with different content there is no way to tell
 * which is newer. Overwriting would destroy local work with nothing to recover from, so the local copy
 * is kept and the peer's lands beside it. Collapsing that third case into a plain write would look
 * like "sync works" right up until someone loses a file.
 *
 * ── Why the naming half is a security test ──────────────────────────────────────────────────────
 *
 * The conflict filename embeds the PEER'S LABEL, which is whatever that instance's operator typed, and
 * it reaches a filesystem path. A label containing `../`, a drive letter, a colon or a NUL would
 * otherwise escape the space directory or produce a name Windows cannot create. The sanitiser is an
 * allowlist for the same reason the audit change fields are: forgetting an entry in a denylist is a
 * hole, forgetting one in an allowlist is a slightly uglier filename.
 *
 * Run: node --test testing/standalone/sync-file-conflict.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';

let decideFilePull, conflictCopyPath, safePeerLabel, isInstanceLocalFile;

before(async () => {
  ({ decideFilePull, conflictCopyPath, safePeerLabel, isInstanceLocalFile } =
    await import('../../server/dist/sync/file-conflict.js'));
});

const entry = (p, sha) => ({ path: p, sha256: sha });
const WHEN = new Date('2026-07-28T09:15:30.123Z');

describe('deciding what to do with a peer file', () => {
  it('skips a file we already have byte-for-byte', () => {
    assert.equal(decideFilePull(entry('a.txt', 'abc'), entry('a.txt', 'abc')), 'skip');
  });

  it('writes a file we do not have', () => {
    assert.equal(decideFilePull(undefined, entry('a.txt', 'abc')), 'write');
  });

  it('makes a conflict copy when the same path has different bytes', () => {
    // The case that must never become a plain write: a file has no `seq`, so neither side can be shown
    // to be newer. Overwriting destroys local work irrecoverably.
    assert.equal(decideFilePull(entry('a.txt', 'aaa'), entry('a.txt', 'bbb')), 'conflict-copy');
  });

  it('compares content, not path — a matching hash is a match however it got there', () => {
    assert.equal(decideFilePull(entry('a.txt', 'same'), entry('a.txt', 'same')), 'skip');
  });
});

describe('naming the conflict copy', () => {
  it('keeps the directory, the base name and the extension', () => {
    // Beside the file it conflicts with, still openable as whatever it is. A copy dumped in a
    // quarantine folder with a mangled extension is one nobody ever looks at.
    const p = conflictCopyPath('notes/report.pdf', 'Peer A', WHEN);
    assert.match(p, /^notes\/report_.*\.pdf$/);
  });

  it('puts a root-level file at the root, not under "."', () => {
    // `path.dirname` returns '.' for a bare filename; emitting "./x" or ".\x" would create a literal
    // dot-directory on some platforms.
    assert.match(conflictCopyPath('report.pdf', 'Peer', WHEN), /^report_[^/]*\.pdf$/);
  });

  it('replaces colons and dots in the timestamp — Windows cannot create a name with a colon', () => {
    const p = conflictCopyPath('a.txt', 'Peer', WHEN);
    const name = p.split('/').pop();
    assert.equal(name.includes(':'), false, 'a colon makes the file uncreatable on Windows');
    assert.match(p, /2026-07-28T09-15-30-123Z/);
  });

  it('sanitises a peer label that would escape the directory', () => {
    // The label is peer-controlled. This is the case that turns a filename into a path.
    const p = conflictCopyPath('a.txt', '../../etc/passwd', WHEN);
    assert.equal(p.includes('..'), false, 'a traversal sequence must not survive into the path');
    assert.equal(p.split('/').length, 1, 'the label must not introduce directory separators');
  });

  it('sanitises separators, drive letters and NUL out of the label', () => {
    for (const bad of ['a/b', 'a\\b', 'C:', 'a\u0000b', 'a:b', '..']) {
      const label = safePeerLabel(bad);
      assert.match(label, /^[A-Za-z0-9_-]*$/, `"${bad}" left unsafe characters: "${label}"`);
    }
  });

  it('caps the label so a long one cannot blow the filename length limit', () => {
    assert.equal(safePeerLabel('x'.repeat(200)).length, 20);
  });

  it('keeps ordinary labels readable', () => {
    // Sanitising must not be so aggressive that the copy stops saying which peer it came from.
    assert.equal(safePeerLabel('Peer-A_2'), 'Peer-A_2');
  });

  it('is a pure function of its inputs — same inputs, same name', () => {
    // The timestamp is a parameter rather than read from the clock, which is what makes this
    // assertable at all.
    assert.equal(conflictCopyPath('a.txt', 'Peer', WHEN), conflictCopyPath('a.txt', 'Peer', WHEN));
  });

  it('handles a file with no extension', () => {
    const p = conflictCopyPath('LICENSE', 'Peer', WHEN);
    assert.match(p, /^LICENSE_2026-07-28T09-15-30-123Z_Peer$/);
  });

  it('handles a dotfile without treating the whole name as an extension', () => {
    // `path.extname('.gitignore')` is '' and the basename is '.gitignore', so the copy keeps the
    // leading dot rather than producing an empty base name.
    const p = conflictCopyPath('.gitignore', 'Peer', WHEN);
    assert.match(p, /^\.gitignore_/);
  });

  it('shortens a long name, so that the copy of every name a disk can hold can be stored too', () => {
    // A copy whose name does not fit is a version that is never stored. The time, the label and the ending stay whole: the first two
    // say what the file is, here and to every member, and the ending opens it.
    const DISK = 255;                             // bytes of one name on a Linux disk
    const LIMIT = DISK - '.0123456789ab.tmp'.length;   // the store writes a file under its name with this behind it, then renames it
    const MARKER = '_2026-07-28T09-15-30-123Z_a-label-of-twenty-ch';
    const LABEL = 'a-label-of-twenty-ch';
    const room = LIMIT - MARKER.length;
    const names = {
      'letters of one byte': ['n'.repeat(DISK - 4), '.pdf'],
      'letters of three bytes': ['文'.repeat(83), '.txt'],
      'letters of four bytes, which are two units each': [`a${'😀'.repeat(62)}`, '.txt'],
      'no ending': ['n'.repeat(DISK), ''],
      'a dot near the front, so that nearly the whole name looks like an ending': [`a.${'n'.repeat(DISK - 2)}`, ''],
      'one byte more than fits': ['n'.repeat(room - 4 + 1), '.pdf'],
    };
    for (const [what, [stem, ending]] of Object.entries(names)) {
      assert.ok(Buffer.byteLength(stem + ending) <= DISK, `fixture: no disk holds the name (${what})`);
      const p = conflictCopyPath(`notes/${stem}${ending}`, LABEL, WHEN);
      const name = p.slice('notes/'.length);
      assert.ok(p.startsWith('notes/') && name.endsWith(`${MARKER}${ending}`), `${what}: the time, the label or the ending was cut: ${name}`);
      const kept = name.slice(0, name.length - MARKER.length - ending.length);
      assert.ok(kept.length > 0 && stem.startsWith(kept), `${what}: the beginning is not the file's: ${name}`);
      assert.ok(kept.isWellFormed(), `${what}: a letter was cut in two: ${name}`);
      const bytes = Buffer.byteLength(name);
      assert.ok(bytes <= LIMIT && bytes > LIMIT - 4, `${what}: the name has ${bytes} bytes`);
      assert.ok(isInstanceLocalFile(p), `${what}: the name no longer says that it is a conflict copy`);
    }
    const fits = `${'n'.repeat(room - 4)}.pdf`;
    assert.equal(conflictCopyPath(fits, LABEL, WHEN), fits.replace('.pdf', `${MARKER}.pdf`), 'a name that fits was changed');
  });
});
