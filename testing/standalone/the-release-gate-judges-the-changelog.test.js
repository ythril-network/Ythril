/**
 * What the release gate says about the changelog, asked of the function it calls, over small made-up files.
 *
 * ## What it prevents
 *
 * The gate is a program that reads this checkout and runs on start, so its changelog rules were held by reading its source or by
 * copies of them written into a test. Both stay green when a rule is taken out of the gate.
 *
 * Run: node --test testing/standalone/the-release-gate-judges-the-changelog.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from './_sources.mjs';
import { stripComments } from './_strip-comments.mjs';
import { changelogProblems } from '../../scripts/_changelog-release.mjs';
import { SECTION_MAX_LINES } from '../../scripts/changelog-section.mjs';
import { CHANGELOG_FILE, UNRELEASED_FILE, UNRELEASED_POINTER, UPGRADE_TABLE_HEAD } from '../../scripts/_changelog-files.mjs';

const VERSION = '9.9.9';
const changelogOf = (...body) => ['# Changelog', '', '## [Unreleased]', '', UNRELEASED_POINTER, '',
  `## [${VERSION}] — 2026-01-01`, '', '**A release.**', '', '### Added', '', ...body, ''].join('\n');
const CHANGELOG = changelogOf('- **Sync:** one.', '- **Sync:** two.', '- **Sync:** three.');
const unreleasedOf = (...added) => ['# Changelog: the next release', '', '## [Unreleased]', '', ...UPGRADE_TABLE_HEAD, '', '### Added', '', ...added, ''].join('\n');
const EMPTY = unreleasedOf();
const MECHANISM = '- **RDF:** a journal in `<space>_rdf_dirty` is brought into the index.';
const problems = (changelog, unreleased, o) => changelogProblems(changelog, unreleased, VERSION, o);
const one = (found, why) => { assert.equal(found.length, 1, found.join('\n')); assert.match(found[0], why); };

describe('the changelog check of the release gate', () => {
  it('passes a dated section with content and an empty unreleased file, releasing or not', () => {
    assert.deepEqual(problems(CHANGELOG, EMPTY), []);
    assert.deepEqual(problems(CHANGELOG, EMPTY, { releasing: true }), []);
  });

  it('wants a dated section with real content', () => {
    one(changelogProblems(CHANGELOG, EMPTY, '9.9.8'), /no dated section for 9\.9\.8/);
    one(problems(changelogOf(), EMPTY), /section has 1 content line/);
  });

  it('names the cut command only for a version that command takes', () => {
    one(changelogProblems(CHANGELOG, EMPTY, '9.9.8'), /Run: node scripts\/cut-changelog\.mjs 9\.9\.8 /);
    const found = changelogProblems(CHANGELOG, EMPTY, '7.0.0-rc.1');
    one(found, /no dated section for 7\.0\.0-rc\.1/);
    assert.doesNotMatch(found[0], /cut-changelog/);
  });

  it('refuses a section over its limit of lines, the heading and the blank lines counted', () => {
    /** Heading, blank, sentence, blank, kind heading, blank and the closing blank stand around the entries. */
    const entries = (n) => Array.from({ length: n }, (_, i) => `- **Sync:** entry ${i}.`);
    assert.deepEqual(problems(changelogOf(...entries(SECTION_MAX_LINES - 7)), EMPTY), []);
    one(problems(changelogOf(...entries(SECTION_MAX_LINES - 6)), EMPTY), new RegExp(`takes ${SECTION_MAX_LINES + 1} lines, over the limit of ${SECTION_MAX_LINES}`));
  });

  it('refuses a mechanism name in the section and in an unreleased line', () => {
    one(problems(changelogOf('- a', '- b', MECHANISM), EMPTY), /name an internal mechanism[\s\S]*CHANGELOG\.md:15/);
    one(problems(CHANGELOG, unreleasedOf(MECHANISM)), /name an internal mechanism[\s\S]*UNRELEASED\.md:10/);
  });

  it('refuses a missing [Unreleased] heading in either file', () => {
    one(problems(CHANGELOG.replace('## [Unreleased]\n', ''), EMPTY), new RegExp(`heading of ${CHANGELOG_FILE} is gone`));
    one(problems(CHANGELOG, EMPTY.replace('## [Unreleased]\n', '')), new RegExp(`heading of ${UNRELEASED_FILE} is gone`));
    one(problems(CHANGELOG, ''), new RegExp(`heading of ${UNRELEASED_FILE} is gone`));
  });

  it('refuses a waiting line at release time only, in either file', () => {
    assert.deepEqual(problems(CHANGELOG, unreleasedOf('- **Sync:** waiting.')), []);
    one(problems(CHANGELOG, unreleasedOf('- **Sync:** waiting.'), { releasing: true }), /still holds 1 line\(s\)[\s\S]*UNRELEASED\.md:10 {2}- \*\*Sync:\*\* waiting\./);
    const misplaced = CHANGELOG.replace(UNRELEASED_POINTER, '- **Sync:** misplaced.');
    one(problems(misplaced, EMPTY, { releasing: true }), /still holds 1 line\(s\)[\s\S]*CHANGELOG\.md:5 /);
  });

  it('release-gate.mjs asks it with the two files, the version and whether it is releasing', () => {
    const code = stripComments(readFileSync(join(REPO_ROOT, 'scripts/release-gate.mjs'), 'utf8'));
    assert.match(code, /changelogProblems\(text, waiting, version, \{ releasing: RELEASING \}\)/);
    assert.match(code, /fail\('changelog', why\)/);
  });
});
