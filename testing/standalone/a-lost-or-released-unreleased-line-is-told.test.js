/**
 * The branch check holds the unreleased lines against the comparison base and against the releases, not only the added lines.
 *
 * ## What it prevents
 *
 * A branch that resolved its conflict in `changelog/UNRELEASED.md` wrongly passed: it had lost or shortened lines of the main
 * branch, or brought back lines a release had taken over, and the check read only what the branch added.
 *
 * ## How it is tested
 *
 * `scripts/check-changelog.mjs` is run as a program in a scratch repository. A line that is released is refused; a line the base
 * has and the branch does not is told as a question and refuses nothing, because a line may be corrected before its release.
 *
 * Run: node --test testing/standalone/a-lost-or-released-unreleased-line-is-told.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, copyFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { makeScratchRepo } from '../_shared/scratch-git-repo.mjs';
import { testChildEnv } from '../_shared/test-child-env.mjs';
import { REPO_ROOT } from './_sources.mjs';
import { CHANGELOG_FILE, UNRELEASED_FILE, UNRELEASED_POINTER, UPGRADE_TABLE_HEAD } from '../../scripts/_changelog-files.mjs';

const changelogOf = (...released) => ['# Changelog', '', '## [Unreleased]', '', UNRELEASED_POINTER, '', ...released,
  '## [1.0.0] — 2026-01-01', '', '### Added', '', '- **Sync:** released long ago.', ''].join('\n');
const CHANGELOG = changelogOf();
const ONE = '- **Sync:** the first waiting line.';
const TWO = '- **Brain:** the second waiting line.';
const unreleasedOf = (added, fixed = []) => ['# Changelog: the next release', '', '## [Unreleased]', '', ...UPGRADE_TABLE_HEAD, '',
  '### Added', '', ...added, '', '### Fixed', '', ...fixed, ''].join('\n');
const BASE = unreleasedOf([ONE, TWO]);
const NEEDED = ['scripts/check-changelog.mjs', 'scripts/_changelog-sections.mjs', 'scripts/_changelog-files.mjs', 'scripts/changelog-section.mjs',
  'testing/_shared/running-under-ci.mjs'];
const QUESTION = /main has (\d+) lines? in changelog\/UNRELEASED\.md that this branch does not have; was that meant\?/;

describe('the branch check tells a lost line and refuses a released one', () => {
  let repo;
  const write = (rel, text) => { mkdirSync(dirname(join(repo.dir, rel)), { recursive: true }); writeFileSync(join(repo.dir, rel), text); };

  before(() => {
    repo = makeScratchRepo({ prefix: 'ythril-lost-', branch: 'main' });
    for (const rel of NEEDED) { mkdirSync(dirname(join(repo.dir, rel)), { recursive: true }); copyFileSync(join(REPO_ROOT, rel), join(repo.dir, rel)); }
    write(CHANGELOG_FILE, CHANGELOG);
    repo.git('add', '-A');
    repo.git('commit', '-q', '-m', 'before the unreleased file');
    repo.git('branch', 'old');
    write(UNRELEASED_FILE, BASE);
    repo.git('add', '-A');
    repo.git('commit', '-q', '-m', 'base');
  });
  after(() => repo?.cleanup());

  /** Run the check against `base` over the base commit's files with `unreleased` and `changelog` in their place. */
  function check(unreleased, changelog = CHANGELOG, base = 'main') {
    repo.git('reset', '-q', '--hard');
    repo.git('clean', '-fdq');
    write(UNRELEASED_FILE, unreleased);
    write(CHANGELOG_FILE, changelog);
    const r = spawnSync(process.execPath, ['scripts/check-changelog.mjs', base], { cwd: repo.dir, encoding: 'utf8', env: testChildEnv({}) });
    return { status: r.status, out: r.stdout, err: r.stderr.trim() };
  }

  it('says nothing where no line is missing, with either line end and with a line under another heading', () => {
    for (const text of [BASE, BASE.replaceAll('\n', '\r\n'), unreleasedOf([ONE], [TWO])]) {
      const r = check(text);
      assert.equal(r.status, 0, r.err);
      assert.doesNotMatch(r.out, QUESTION);
      assert.equal(r.err, '');
    }
  });

  it('asks about every line of the base that is lost or shortened, and refuses nothing', () => {
    const r = check(unreleasedOf(['- **Sync:** the first line.']));
    assert.equal(r.status, 0, r.err);
    assert.equal(QUESTION.exec(r.out)?.[1], '2', r.out);
    assert.ok(r.out.includes(ONE) && r.out.includes(TWO), r.out);
  });

  it('refuses an unreleased line that stands word for word in a released section', () => {
    const released = '- **Sync:** released long ago.';
    for (const text of [unreleasedOf([ONE, TWO, released]), unreleasedOf([ONE, TWO, released]).replaceAll('\n', '\r\n')]) {
      const r = check(text);
      assert.equal(r.status, 1, r.out);
      assert.match(r.err, /stand word for word in a released section of CHANGELOG\.md.*line 12: "- \*\*Sync:\*\* released long ago\."/);
    }
  });

  it('prints nothing at a release cut, where the lines stand in a new release section', () => {
    const r = check(unreleasedOf([]), changelogOf('## [1.1.0] — 2026-02-01', '', '### Added', '', ONE, TWO, ''));
    assert.equal(r.status, 0, r.err);
    assert.doesNotMatch(r.out, QUESTION);
  });

  it('asks nothing about a line the base gained after the branch left it, and asks once the branch merged it and dropped it', () => {
    const THREE = '- **Flows:** the line main gained later.';
    repo.git('reset', '-q', '--hard');
    repo.git('clean', '-fdq');
    repo.git('checkout', '-q', '-b', 'ahead');
    write(UNRELEASED_FILE, unreleasedOf([ONE, TWO, THREE]));
    repo.git('commit', '-q', '-a', '-m', 'main gains a line');
    repo.git('checkout', '-q', '-b', 'topic', 'main');
    repo.git('commit', '-q', '--allow-empty', '-m', 'work of the branch');

    const behind = check(BASE, CHANGELOG, 'ahead');
    assert.equal(behind.status, 0, behind.err);
    assert.doesNotMatch(behind.out, /was that meant/);

    repo.git('reset', '-q', '--hard');
    repo.git('merge', '-q', '--no-edit', 'ahead');
    const merged = check(BASE, CHANGELOG, 'ahead');
    assert.equal(merged.status, 0, merged.err);
    assert.match(merged.out, /ahead has 1 line in changelog\/UNRELEASED\.md that this branch does not have/);
    assert.ok(merged.out.includes(THREE), merged.out);
  });

  it('asks nothing and refuses nothing where the base has no unreleased file', () => {
    const r = check(unreleasedOf(['- **Sync:** released long ago.']), CHANGELOG, 'old');
    assert.equal(r.status, 0, r.err);
    assert.equal(r.err, '');
    assert.doesNotMatch(r.out, /was that meant/);
  });
});
