/**
 * What the release gate asks of the text of the changelog, as a function of the two files and the version.
 *
 * ## Why it is not in `release-gate.mjs`
 *
 * The gate reads this checkout and runs on start, so a test could only read its source or repeat its rules, and either stays
 * green when a rule is taken out. The day a section is dated stays in the gate, because it asks git for the tag.
 */
import {
  RELEASE_VERSION, SECTION_MAX_LINES, changelogSection, sectionContentLines, sectionLineCount, headingFor,
} from './changelog-section.mjs';
import { changelogMechanisms, describeMechanisms } from './_changelog-mechanisms.mjs';
import { codeSurfaces } from './_changelog-surfaces.mjs';
import { CHANGELOG_FILE, UNRELEASED_FILE, describeStrayLines, strayLines, unreleasedBounds, waitingLines } from './_changelog-files.mjs';

/**
 * Why `version` may not be released with these two texts; empty when nothing in them stands against it.
 *
 * @param {string} changelog   the text of `CHANGELOG.md`
 * @param {string} unreleased  the text of `changelog/UNRELEASED.md`, empty when there is no such file
 * @param {string} version     the version of the manifests
 * @param {{ releasing?: boolean }} [o]  whether a release is being cut: only then may no line wait
 * @returns {string[]} one sentence or block per problem
 */
export function changelogProblems(changelog, unreleased, version, { releasing = false } = {}) {
  const text = changelog.split(/\r?\n/).join('\n');
  const waiting = unreleased.split(/\r?\n/).join('\n');
  const files = [[CHANGELOG_FILE, text], [UNRELEASED_FILE, waiting]];
  const problems = [];

  const headless = files.filter(([, body]) => !unreleasedBounds(body.split('\n')));
  for (const [file] of headless) problems.push(`the [Unreleased] heading of ${file} is gone. It must exist so the next change has somewhere to go.`);

  const stray = strayLines(waiting);
  if (stray.length > 0) problems.push(`${describeStrayLines(stray)}.`);

  // (a) a dated section for THIS version.
  //
  // The locating is `changelog-section.mjs`'s, shared with `release-notes.mjs`, which turns the same section into a GitHub
  // Release body. Two copies of "where does this version's section start and stop" would let the gate keep passing on a correct
  // CHANGELOG while the workflow published a truncated one, and nobody compares a release body against anything.
  if (!headingFor(version).test(text)) {
    problems.push(`no dated section for ${version}. Expected a line like "## [${version}] — YYYY-MM-DD". `
      + `The version was bumped without taking the lines of ${UNRELEASED_FILE} into it, so every change in this release is `
      + 'filed as not released.'
      + (RELEASE_VERSION.test(version) ? ` Run: node scripts/cut-changelog.mjs ${version} YYYY-MM-DD` : ''));
    return problems;
  }

  // (b) that section has real content: a version can be tagged with an empty one, and an empty release section is worse than
  //     none, because it asserts that nothing changed.
  const contentLines = sectionContentLines(changelogSection(text, version));
  if (contentLines.length < 3) {
    problems.push(`the ${version} section has ${contentLines.length} content line(s). An empty release section `
      + 'claims nothing changed, which is a stronger and falser statement than saying nothing at all.');
  }

  // The limit of a released section, which the cut only says: a tag is where it holds.
  const size = sectionLineCount(text, version);
  if (size > SECTION_MAX_LINES) {
    problems.push(`the ${version} section takes ${size} lines, over the limit of ${SECTION_MAX_LINES}. Tighten it before the tag.`);
  }

  // (b2) the text it publishes names no internal mechanism (Q-975). The release notes are cut from this section, so what the
  //      rule refuses must not get as far as the tag. It holds the unreleased lines and every release after 6.5.7, so a mid-cycle
  //      run checks the entries before the cut, and a released section up to 6.5.7 stays as published.
  const surfaces = codeSurfaces();
  for (const [file, body] of files) {
    const mechanisms = changelogMechanisms(body, surfaces);
    if (mechanisms.length > 0) problems.push(describeMechanisms(mechanisms, file));
  }

  // (c) the unreleased lines have been taken into it, but ONLY at release time.
  //
  // Between releases `changelog/UNRELEASED.md` is supposed to be full; that is what it is for. The first version of this check
  // demanded it be empty unconditionally and failed on a perfectly healthy mid-cycle tree, which would have taught everyone to
  // ignore the gate. So the question is not "is it empty" but "are we cutting a release right now".
  if (!releasing || headless.length > 0) return problems;
  const leftovers = waitingLines(text, waiting);
  if (leftovers.length > 0) {
    const [first] = leftovers;
    problems.push(`[Unreleased] still holds ${leftovers.length} line(s) at release time. Those changes are `
      + `IN ${version} but documented as unreleased.\n      first: ${first.file}:${first.n}  ${first.text.trim().slice(0, 90)}`);
  }
  return problems;
}
