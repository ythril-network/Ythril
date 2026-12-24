/**
 * `scripts/cut-changelog.mjs` moves the unreleased lines into the section of a version and loses none.
 *
 * ## What it prevents
 *
 * A release was cut by hand: the heading `[Unreleased]` was renamed and a new one written above it. With the lines in a file of their
 * own the cut is a move between two files, and a line dropped, reordered or filed under another heading in that move is a change
 * nobody announced. The script does the move, and this file proves it over planted files and over the two files of this checkout.
 *
 * ## How it is tested
 *
 * The script is run as a program in a folder of its own that holds only the two files. Every case reads both back from disk.
 *
 * Run: node --test testing/standalone/a-release-takes-over-every-unreleased-line.test.js
 */
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REPO_ROOT } from './_sources.mjs';
import { testChildEnv } from '../_shared/test-child-env.mjs';
import { CHANGELOG_KINDS, SECTION_MAX_LINES, changelogSection } from '../../scripts/changelog-section.mjs';
import { CHANGELOG_FILE, UNRELEASED_FILE, UNRELEASED_OPENING, UNRELEASED_POINTER, UPGRADE_TABLE_HEAD, isContentLine, unreleasedLines } from '../../scripts/_changelog-files.mjs';

const VERSION = '7.0.0';
const DATE = '2026-12-30';
const CHANGELOG = ['# Changelog', '', '## [Unreleased]', '', UNRELEASED_POINTER, '', '## [6.5.6] — 2026-11-20', '', '**A patch.**', '', '### Fixed', '',
  '- **Sync:** old.', '', '## Earlier releases', '', '- 5.x', ''].join('\n');
const OPENING = [...UNRELEASED_OPENING];
/** The unreleased file with these table rows and these lines per kind; every kind keeps its heading. */
const unreleasedOf = (rows, byKind) => [...OPENING,'## [Unreleased]', '', ...UPGRADE_TABLE_HEAD, ...rows, '',
  ...CHANGELOG_KINDS.flatMap(k => [`### ${k}`, '', ...(byKind[k]?.length ? [...byKind[k], ''] : [])])].join('\n').replace(/\n+$/, '\n');
const EMPTY = unreleasedOf([], {});
const PLANTED = unreleasedOf(['| A field is gone | Send `x`  |', '| A row with trailing space |  None | '], {
  Added: ['- **Sync:** one entry that', '  wraps over two lines — with “quotes” and `$&`, `$1`.', '- **Sync:** one entry that', '- **Brain:** another.'],
  Fixed: ['- **Sync:** one entry that', '', '- **Zeta:** last, after a blank line.\t'],
  Internal: ['- **Tests:** an internal one.'],
});

/** The content lines of a section's text, each with the `### ` heading it stands under (null in the table). */
function linesByHeading(text) {
  let heading = null;
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    if (/^### /.test(line)) heading = line;
    else if (isContentLine(line)) out.push([heading, line]);
  }
  return out;
}
/** The same over the unreleased file: only what stands under `## [Unreleased]`. */
const waitingByHeading = (text) => linesByHeading(text.slice(text.indexOf('## [Unreleased]')));

describe('a release takes over every unreleased line', () => {
  let dir;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'cut-changelog-')); mkdirSync(join(dir, 'changelog')); });
  afterEach(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));

  const read = () => ({ changelog: readFileSync(join(dir, CHANGELOG_FILE), 'utf8'), unreleased: readFileSync(join(dir, UNRELEASED_FILE), 'utf8') });
  /** Write the two files, run the script with `args`, and answer what it said and what the files hold after it. */
  function cut(changelog, unreleased, args = [VERSION, DATE]) {
    writeFileSync(join(dir, CHANGELOG_FILE), changelog);
    writeFileSync(join(dir, UNRELEASED_FILE), unreleased);
    const r = spawnSync(process.execPath, [join(REPO_ROOT, 'scripts/cut-changelog.mjs'), ...args], { cwd: dir, encoding: 'utf8', env: testChildEnv({}) });
    return { status: r.status, out: r.stdout, err: r.stderr, ...read() };
  }

  const checkMove = (changelog, unreleased) => {
    const before = waitingByHeading(unreleased);
    assert.ok(before.length > 0, 'nothing waits, so nothing is measured');
    const r = cut(changelog, unreleased, ['99.0.0', DATE]);
    assert.equal(r.status, 0, r.err);
    const section = changelogSection(r.changelog, '99.0.0');
    assert.ok(section?.startsWith(`## [99.0.0] — ${DATE}\n`), 'the section has its dated heading');
    assert.deepEqual(linesByHeading(section), before, 'every line, in its order, under its heading, word for word');
    assert.deepEqual(unreleasedLines(r.unreleased), [], 'the unreleased file holds no line after the cut');
    const lf = (s) => s.split(/\r?\n/).join('\n');
    assert.equal(lf(r.changelog).replace(section, ''), lf(changelog), 'the rest of CHANGELOG.md is as it was');
    return { ...r, section };
  };

  it('over planted lines: repeated ones, a wrapped entry, table rows, trailing spaces, and characters a replacement would expand', () => {
    const r = checkMove(CHANGELOG, PLANTED);
    assert.equal(r.unreleased, EMPTY, 'the file is emptied to its table head and headings, its opening text kept');
    assert.ok(r.changelog.indexOf('## [99.0.0]') < r.changelog.indexOf('## [6.5.6]') && r.changelog.indexOf(UNRELEASED_POINTER) < r.changelog.indexOf('## [99.0.0]'),
      'the new section stands above the newest release and under the pointer');
    assert.deepEqual(r.section.match(/^### .+$/gm), ['### Added', '### Fixed', '### Internal'], 'a kind with no line leaves no empty heading in a release');
  });

  it('over the two files of this checkout', () => {
    const own = { changelog: readFileSync(join(REPO_ROOT, CHANGELOG_FILE), 'utf8'), unreleased: readFileSync(join(REPO_ROOT, UNRELEASED_FILE), 'utf8') };
    // Right after a release nothing waits; the script then says so, and the planted case above measures the move.
    if (unreleasedLines(own.unreleased).length === 0) return assert.equal(cut(own.changelog, own.unreleased, ['99.0.0', DATE]).status, 1);
    checkMove(own.changelog, own.unreleased);
  });

  it('keeps each file\'s own line ends', () => {
    const crlf = (s) => s.replaceAll('\n', '\r\n');
    const r = checkMove(crlf(CHANGELOG), PLANTED);
    assert.equal(r.changelog.replaceAll('\r\n', '').includes('\n'), false, 'a CRLF changelog gained a bare LF');
    assert.equal(r.unreleased.includes('\r'), false, 'an LF file gained a CR');
    assert.equal(cut(CHANGELOG, crlf(PLANTED)).changelog, cut(CHANGELOG, PLANTED).changelog, 'the ends of the unreleased file never reach the changelog');
  });

  it('leaves out the table when it holds no row', () => {
    const r = checkMove(CHANGELOG, unreleasedOf([], { Added: ['- **Sync:** one.'] }));
    assert.ok(!r.section.includes(UPGRADE_TABLE_HEAD[0]), r.section);
  });

  describe('it changes nothing, and says why', () => {
    const REFUSED = [
      ['the version has a section already', CHANGELOG, PLANTED, ['6.5.6', DATE], /6\.5\.6 has a section/],
      ['the date has the wrong form', CHANGELOG, PLANTED, [VERSION, '30.12.2026'], /30\.12\.2026.*YYYY-MM-DD/],
      ['the date is no day', CHANGELOG, PLANTED, [VERSION, '2026-02-30'], /2026-02-30.*YYYY-MM-DD/],
      ['CHANGELOG.md has no [Unreleased] heading', CHANGELOG.replace('## [Unreleased]\n', ''), PLANTED, [VERSION, DATE], /CHANGELOG\.md has no "## \[Unreleased\]" heading/],
      ['no line waits', CHANGELOG, EMPTY,[VERSION, DATE], /UNRELEASED\.md holds no line/],
      ['the version is no version', CHANGELOG, PLANTED, ['v7', DATE], /v7.*x\.y\.z/],
      ['an argument is missing', CHANGELOG, PLANTED, [VERSION], /usage:/],
    ];
    for (const [what, changelog, unreleased, args, why] of REFUSED) {
      it(what, () => {
        const r = cut(changelog, unreleased, args);
        assert.notEqual(r.status, 0, r.out);
        assert.match(r.err, why);
        assert.equal(r.changelog, changelog);
        assert.equal(r.unreleased, unreleased);
      });
    }
  });

  describe('it says by how many lines the new section is over its limit', () => {
    const entries = (n) => Array.from({ length: n }, (_, i) => `- **Sync:** entry ${i}.`);
    /** Heading, blank, kind heading, blank and the closing blank stand around the entries; the opening sentence and its blank follow. */
    const AROUND = 7;

    it('when it is over, and it still writes the section', () => {
      const r = cut(CHANGELOG, unreleasedOf([], { Added: entries(SECTION_MAX_LINES - AROUND + 7) }));
      assert.equal(r.status, 0, r.err);
      assert.match(r.out, new RegExp(`\\b7 lines? over the limit of ${SECTION_MAX_LINES}\\b`));
      assert.ok(changelogSection(r.changelog, VERSION));
    });

    it('and says nothing of it at the limit', () => {
      const r = cut(CHANGELOG, unreleasedOf([], { Added: entries(SECTION_MAX_LINES - AROUND) }));
      assert.equal(r.status, 0, r.err);
      assert.doesNotMatch(r.out, /over the limit/);
    });
  });
});
