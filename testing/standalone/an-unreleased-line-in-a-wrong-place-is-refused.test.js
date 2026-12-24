/**
 * A line of `changelog/UNRELEASED.md` that no rule reads is named and refused.
 *
 * ## What it prevents
 *
 * Every rule of that file reads what stands under `## [Unreleased]`, up to the next `## ` heading, and a release takes the parts
 * under the six kind headings. A line above the heading, below a further `## ` heading or under a heading of another level was
 * read by no rule: it stayed behind at the cut or was deleted by it, and the release gate passed.
 *
 * ## How it is tested
 *
 * One function names each such place with its line. The branch check and the cut are run as programs, and the release gate's
 * function is asked; all three must refuse in that function's words.
 *
 * Run: node --test testing/standalone/an-unreleased-line-in-a-wrong-place-is-refused.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, copyFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { makeScratchRepo } from '../_shared/scratch-git-repo.mjs';
import { testChildEnv } from '../_shared/test-child-env.mjs';
import { REPO_ROOT } from './_sources.mjs';
import { changelogProblems } from '../../scripts/_changelog-release.mjs';
import {
  CHANGELOG_FILE, UNRELEASED_FILE, UNRELEASED_OPENING, UNRELEASED_POINTER, UPGRADE_TABLE_HEAD, strayLines, describeStrayLines,
} from '../../scripts/_changelog-files.mjs';

const CHANGELOG = ['# Changelog', '', '## [Unreleased]', '', UNRELEASED_POINTER, '',
  '## [1.0.0] — 2026-01-01', '', '- a', '- b', '- c', ''].join('\n');
const UNRELEASED = [...UNRELEASED_OPENING, '## [Unreleased]', '', ...UPGRADE_TABLE_HEAD, '', '### Added', '', '- **Sync:** waiting.', '',
  '### Fixed', ''].join('\n');
/** The number, in `text`, of the one line that reads `line`. */
const numberOf = (text, line) => text.split('\n').indexOf(line) + 1;

/** Each wrong place: what is planted, and the one line of it that is named. */
const WRONG = [
  ['above the heading', UNRELEASED.replace('## [Unreleased]', '- **Sync:** above.\n\n## [Unreleased]'), '- **Sync:** above.'],
  ['below a further "## " heading', `${UNRELEASED}\n## Notes\n\n- **Sync:** below.\n`, '## Notes'],
  ['a second [Unreleased] heading', `${UNRELEASED}\n## [Unreleased]\n\n- **Sync:** twice.\n`, '## [Unreleased]'],
  ['under a "#### " heading', `${UNRELEASED}\n#### Sync\n\n- **Sync:** deeper.\n`, '#### Sync'],
  ['under a kind that is none of the six', `${UNRELEASED}\n### Deprecated\n\n- **Sync:** old.\n`, '### Deprecated'],
];
const namedAt = (text, line) => text.split('\n').lastIndexOf(line) + 1;

describe('a line in a wrong place is named', () => {
  it('nothing is named in a file in order, with either line end, nor in the file of this checkout', () => {
    assert.deepEqual(strayLines(UNRELEASED), []);
    assert.deepEqual(strayLines(UNRELEASED.replaceAll('\n', '\r\n')), []);
    assert.deepEqual(strayLines(readFileSync(join(REPO_ROOT, UNRELEASED_FILE), 'utf8')), []);
  });

  for (const [what, text, line] of WRONG) {
    it(`${what}, with its line`, () => {
      for (const t of [text, text.replaceAll('\n', '\r\n')]) {
        const found = strayLines(t);
        assert.deepEqual(found.map(f => [f.n, f.text]), [[namedAt(text, line), line]]);
      }
      assert.ok(describeStrayLines(strayLines(text)).includes(`line ${namedAt(text, line)}`));
    });
  }
});

describe('the branch check, the cut and the release gate refuse it in the same words', () => {
  let repo;
  const PROGRAMS = ['scripts/check-changelog.mjs', 'scripts/cut-changelog.mjs', 'scripts/_changelog-sections.mjs', 'scripts/_changelog-files.mjs',
    'scripts/changelog-section.mjs', 'scripts/_shared/script-cli.mjs', 'testing/_shared/running-under-ci.mjs'];
  const write = (rel, text) => { mkdirSync(dirname(join(repo.dir, rel)), { recursive: true }); writeFileSync(join(repo.dir, rel), text); };
  const read = (rel) => readFileSync(join(repo.dir, rel), 'utf8');
  const run = (...args) => spawnSync(process.execPath, args, { cwd: repo.dir, encoding: 'utf8', env: testChildEnv({}) });

  before(() => {
    repo = makeScratchRepo({ prefix: 'ythril-stray-', branch: 'main' });
    for (const rel of PROGRAMS) { mkdirSync(dirname(join(repo.dir, rel)), { recursive: true }); copyFileSync(join(REPO_ROOT, rel), join(repo.dir, rel)); }
    write(CHANGELOG_FILE, CHANGELOG);
    write(UNRELEASED_FILE, UNRELEASED);
    repo.git('add', '-A');
    repo.git('commit', '-q', '-m', 'base');
  });
  after(() => repo?.cleanup());

  for (const [what, text, line] of WRONG) {
    it(what, () => {
      const words = describeStrayLines(strayLines(text));
      assert.equal(numberOf(text, line) > 0, true);
      write(UNRELEASED_FILE, text);
      write(CHANGELOG_FILE, CHANGELOG);
      // A branch that ships nothing: the file is held on every branch.
      const check = run('scripts/check-changelog.mjs', 'main');
      assert.equal(check.status, 1, check.stdout);
      assert.equal(check.stderr.trim(), `check-changelog: ${words}.`);
      const cut = run('scripts/cut-changelog.mjs', '2.0.0', '2026-01-02');
      assert.equal(cut.status, 1, cut.stdout);
      assert.equal(cut.stderr.trim(), `cut-changelog: nothing changed: ${words}.`);
      assert.equal(read(UNRELEASED_FILE), text);
      assert.equal(read(CHANGELOG_FILE), CHANGELOG);
      assert.ok(changelogProblems(CHANGELOG, text, '1.0.0').includes(`${words}.`));
    });
  }
});
