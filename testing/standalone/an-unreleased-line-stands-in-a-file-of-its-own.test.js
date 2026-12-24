/**
 * The lines of the next release stand in `changelog/UNRELEASED.md`, and the checks hold them there.
 *
 * ## What it prevents
 *
 * They stood in `CHANGELOG.md`, under its limits in bytes and in lines, and both were reached: each branch that added a line
 * shortened lines it did not write, and some lost their meaning unseen. A line that lands under `[Unreleased]` in
 * `CHANGELOG.md` again brings that back, and a release cut from `changelog/UNRELEASED.md` would leave it out.
 *
 * ## How it is tested
 *
 * `scripts/check-changelog.mjs` is run as a program in a scratch repository, over each kind of branch: a line in the new file, one in
 * the old place, none, a patch release's own section, the release cut, and the branch that moved the lines. The two files of this
 * checkout are read for their form. What the release gate refuses is asked of the function it calls, and that it calls it is read from its code.
 *
 * Run: node --test testing/standalone/an-unreleased-line-stands-in-a-file-of-its-own.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, copyFileSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { makeScratchRepo } from '../_shared/scratch-git-repo.mjs';
import { testChildEnv } from '../_shared/test-child-env.mjs';
import { REPO_ROOT } from './_sources.mjs';
import { stripComments } from './_strip-comments.mjs';
import { blockAfter } from './_structural-window.mjs';
import { CHANGELOG_KINDS } from '../../scripts/changelog-section.mjs';
import {
  CHANGELOG_FILE, UNRELEASED_FILE, UNRELEASED_POINTER, UPGRADE_TABLE_HEAD, unreleasedBounds, unreleasedLines, misplacedLines, waitingLines, wholeChangelog,
} from '../../scripts/_changelog-files.mjs';

const RELEASED = '## [1.0.0] — 2026-01-01\n\n- first\n';
const CHANGELOG = `# Changelog\n\n## [Unreleased]\n\n${UNRELEASED_POINTER}\n\n${RELEASED}`;
const UNRELEASED = `# Changelog: the next release\n\n## [Unreleased]\n\n${UPGRADE_TABLE_HEAD.join('\n')}\n\n### Added\n\n- **Sync:** waiting.\n\n### Fixed\n`;
const NEEDED = ['scripts/check-changelog.mjs', 'scripts/_changelog-sections.mjs', 'scripts/_changelog-files.mjs', 'testing/_shared/running-under-ci.mjs'];

describe('the changelog check reads the unreleased file', () => {
  let repo;
  const write = (rel, text) => { mkdirSync(dirname(join(repo.dir, rel)), { recursive: true }); writeFileSync(join(repo.dir, rel), text); };

  before(() => {
    repo = makeScratchRepo({ prefix: 'ythril-unreleased-', branch: 'main' });
    for (const rel of NEEDED) { mkdirSync(dirname(join(repo.dir, rel)), { recursive: true }); copyFileSync(join(REPO_ROOT, rel), join(repo.dir, rel)); }
    write(CHANGELOG_FILE, CHANGELOG);
    write(UNRELEASED_FILE, UNRELEASED);
    write('server/src/index.ts', 'export {};\n');
    write('docs/guide.md', '# guide\n');
    repo.git('add', '-A');
    repo.git('commit', '-q', '-m', 'base');
  });
  after(() => repo?.cleanup());

  /** The working tree as the branch's commit has it: what the case before this one wrote is gone. */
  function reset() {
    repo.git('reset', '-q', '--hard');
    repo.git('clean', '-fdq');
  }
  /** Run the check against `base` over a working tree that starts at the base commit and is changed by `edit`. */
  function check(edit, base = 'main') {
    reset();
    edit();
    repo.git('add', '-A', '-N');
    const r = spawnSync(process.execPath, ['scripts/check-changelog.mjs', base], { cwd: repo.dir, encoding: 'utf8', env: testChildEnv({}) });
    return { status: r.status, err: r.stderr.trim(), out: `${r.stdout}${r.stderr}` };
  }
  const ship = () => write('server/src/index.ts', 'export const x = 1;\n');
  const oldPlace = (...lines) => write(CHANGELOG_FILE, CHANGELOG.replace(UNRELEASED_POINTER, `${UNRELEASED_POINTER}\n\n${lines.join('\n')}`));
  const newPlace = (line) => write(UNRELEASED_FILE, UNRELEASED.replace('### Fixed\n', `### Fixed\n\n${line}\n`));

  it('a shipped change with a line in the unreleased file passes', () => {
    const r = check(() => { ship(); newPlace('- **Sync:** a line.'); });
    assert.equal(r.status, 0, r.out);
  });

  it('a row of the upgrade table is a line too', () => {
    const r = check(() => { ship(); write(UNRELEASED_FILE, UNRELEASED.replace(UPGRADE_TABLE_HEAD[1], `${UPGRADE_TABLE_HEAD[1]}\n| A field is gone | None |`)); });
    assert.equal(r.status, 0, r.out);
  });

  it('a shipped change with no line is refused, and told the file the line belongs in', () => {
    const r = check(ship);
    assert.equal(r.status, 1, r.out);
    assert.ok(r.err.includes('server/src/index.ts') && r.err.includes(UNRELEASED_FILE), r.out);
  });

  it('a heading, a blank line or the head of the table is no entry', () => {
    const r = check(() => { ship(); write(UNRELEASED_FILE, `${UNRELEASED}\n### Security\n\n${UPGRADE_TABLE_HEAD.join('\n')}\n`); });
    assert.equal(r.status, 1, r.out);
  });

  it('a line under [Unreleased] in CHANGELOG.md is refused with one sentence that says where it belongs', () => {
    const r = check(() => { ship(); oldPlace('- **Sync:** an old-style line.'); });
    assert.equal(r.status, 1, r.out);
    assert.equal(r.err, `check-changelog: line 7 of ${CHANGELOG_FILE} stands under [Unreleased], and a line that is not released belongs in ${UNRELEASED_FILE}, under the heading of its kind.`);
  });

  it('it is refused on a branch that ships nothing, and beside a line in the right file', () => {
    const docsOnly = check(() => { write('docs/guide.md', '# guide 2\n'); oldPlace('- **Docs:** one.', '- **Docs:** two.'); });
    assert.equal(docsOnly.status, 1, docsOnly.out);
    assert.match(docsOnly.err, /^check-changelog: lines 7, 8 of CHANGELOG\.md stand under \[Unreleased\]/);
    const both = check(() => { ship(); newPlace('- **Sync:** right.'); oldPlace('- **Sync:** wrong.'); });
    assert.equal(both.status, 1, both.out);
  });

  it('a patch release that adds its own version section passes, and a line in a released section is still no entry', () => {
    const patch = check(() => { ship(); write(CHANGELOG_FILE, CHANGELOG.replace('## [1.0.0]', '## [1.0.1] — 2026-01-02\n\n- the patch\n\n## [1.0.0]')); });
    assert.equal(patch.status, 0, patch.out);
    const typo = check(() => { ship(); write(CHANGELOG_FILE, CHANGELOG.replace('- first\n', '- first\n- a typo fix\n')); });
    assert.equal(typo.status, 1, typo.out);
  });

  it('a release cut passes: the lines leave the unreleased file for a section the change adds', () => {
    const r = check(() => {
      ship();
      write(UNRELEASED_FILE, UNRELEASED.replace('- **Sync:** waiting.\n\n', ''));
      write(CHANGELOG_FILE, CHANGELOG.replace('## [1.0.0]', '## [1.1.0] — 2026-01-03\n\n### Added\n\n- **Sync:** waiting.\n\n## [1.0.0]'));
    });
    assert.equal(r.status, 0, r.out);
  });

  it('the pointer is no line of its own: the branch that moves the lines passes, one that adds only the pointer has no entry', () => {
    reset();
    repo.git('checkout', '-q', '-b', 'before');
    write(CHANGELOG_FILE, CHANGELOG.replace(UNRELEASED_POINTER, '- **Sync:** waiting.'));
    rmSync(join(repo.dir, UNRELEASED_FILE));
    repo.git('commit', '-q', '-a', '-m', 'the old form');
    const moved = check(() => { ship(); write(CHANGELOG_FILE, CHANGELOG); write(UNRELEASED_FILE, UNRELEASED); }, 'before');
    const pointerOnly = check(() => { ship(); write(CHANGELOG_FILE, CHANGELOG); write(UNRELEASED_FILE, UNRELEASED.replace('- **Sync:** waiting.\n\n', '')); }, 'before');
    const noFile = check(ship, 'before');
    repo.git('checkout', '-q', '-f', 'main');
    assert.equal(moved.status, 0, moved.out);
    assert.equal(pointerOnly.status, 1, pointerOnly.out);
    assert.equal(noFile.status, 1, `a checkout without ${UNRELEASED_FILE} must fail, never pass: ${noFile.out}`);
    assert.ok(noFile.err.includes(UNRELEASED_FILE), noFile.out);
  });
});

describe('the two files of this checkout', () => {
  const changelog = readFileSync(join(REPO_ROOT, CHANGELOG_FILE), 'utf8');
  const unreleased = readFileSync(join(REPO_ROOT, UNRELEASED_FILE), 'utf8');

  it('CHANGELOG.md keeps its [Unreleased] heading with the one sentence that names the file, and no line', () => {
    const lines = changelog.split(/\r?\n/);
    const at = unreleasedBounds(lines);
    assert.ok(at, `${CHANGELOG_FILE} has no "## [Unreleased]" heading`);
    assert.deepEqual(lines.slice(at.heading + 1, at.end).filter(l => l.trim()), [UNRELEASED_POINTER]);
  });

  it('the unreleased file has the form of a release section: the upgrade table, then every kind of heading in order', () => {
    const lines = unreleased.split(/\r?\n/);
    const at = unreleasedBounds(lines);
    assert.ok(at, `${UNRELEASED_FILE} has no "## [Unreleased]" heading`);
    const body = lines.slice(at.heading + 1, at.end).filter(l => l.trim());
    assert.deepEqual(body.slice(0, 2), [...UPGRADE_TABLE_HEAD], 'the table of changes on upgrade comes first');
    assert.deepEqual(body.filter(l => /^### /.test(l)), CHANGELOG_KINDS.map(k => `### ${k}`));
  });
});

describe('a release is refused while a line waits', () => {
  it('names every waiting line with its file and its number, in either file, and none when both are empty', () => {
    const misplaced = CHANGELOG.replace(UNRELEASED_POINTER, `${UNRELEASED_POINTER}\n\n- **Sync:** misplaced.`);
    assert.deepEqual(waitingLines(misplaced, UNRELEASED), [
      { file: UNRELEASED_FILE, n: 10, text: '- **Sync:** waiting.' },
      { file: CHANGELOG_FILE, n: 7, text: '- **Sync:** misplaced.' },
    ]);
    assert.deepEqual(waitingLines(CHANGELOG, UNRELEASED.replace('- **Sync:** waiting.\n', '')), []);
  });

  it('release-gate.mjs asks that of the two files, after its mid-cycle return, and fails the changelog gate on each', () => {
    const code = stripComments(readFileSync(join(REPO_ROOT, 'scripts/release-gate.mjs'), 'utf8'));
    const midCycle = code.indexOf('if (!RELEASING) return;');
    const asked = code.indexOf('waitingLines(text, waiting)');
    assert.ok(midCycle > 0 && asked > midCycle, 'the gate does not ask for the waiting lines, or asks on a tree that is not releasing');
    assert.match(blockAfter(code, asked, 'what the gate does with a waiting line'), /fail\('changelog'/);
  });
});

describe('the two files read as one', () => {
  it('the unreleased lines stand where the pointer was, and the released sections are as they were', () => {
    const whole = wholeChangelog(CHANGELOG.replaceAll('\n', '\r\n'), UNRELEASED);
    assert.deepEqual(unreleasedLines(whole).map(l => l.text), ['- **Sync:** waiting.']);
    assert.ok(whole.endsWith(RELEASED) && !whole.includes(UNRELEASED_POINTER), whole);
  });

  it('a line in the old place is not lost from the reading, and a file without the heading is refused', () => {
    const old = CHANGELOG.replace(UNRELEASED_POINTER, '- **Sync:** old.');
    assert.deepEqual(misplacedLines(old).map(l => l.text), ['- **Sync:** old.']);
    assert.deepEqual(unreleasedLines(wholeChangelog(old, UNRELEASED)).map(l => l.text), ['- **Sync:** waiting.', '- **Sync:** old.']);
    assert.throws(() => wholeChangelog(RELEASED, UNRELEASED), /CHANGELOG\.md has no/);
    assert.throws(() => wholeChangelog(CHANGELOG, RELEASED), /UNRELEASED\.md has no/);
  });
});
