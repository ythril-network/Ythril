#!/usr/bin/env node
/**
 * Give the unreleased changelog lines to a release: `changelog/UNRELEASED.md` into a section of `CHANGELOG.md`.
 *
 * ## What it prevents
 *
 * A cut by hand rewrites the text it moves. The lines are what a reader is told about a release, so they are moved word for word, in
 * their order and under their heading, and `a-release-takes-over-every-unreleased-line.test.js` holds that none is lost.
 *
 * ## What it does
 *
 *  - It writes `## [<version>] — <date>` above the newest release, with the upgrade table when it has a row and each kind that has a line.
 *  - It empties the unreleased file to its opening text, the head of the table and one heading per kind.
 *  - It says by how many lines the section is over the limit of a released section (`SECTION_MAX_LINES`). It never shortens one:
 *    which line to tighten is for a person to choose, with the whole section in sight.
 *
 * It changes nothing, says why and exits 1 when the version has a section, the version or the date is not one, no line waits, or
 * a line stands where no rule reads it (`strayLines`).
 * It runs over the two files of the working directory. The one sentence a release opens with is written by hand after it.
 *
 * Usage: node scripts/cut-changelog.mjs <version> <date>
 *   e.g. node scripts/cut-changelog.mjs 7.0.0 2026-12-30
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { CHANGELOG_KINDS, RELEASE_VERSION, SECTION_MAX_LINES } from './changelog-section.mjs';
import {
  CHANGELOG_FILE, UNRELEASED_FILE, UPGRADE_TABLE_HEAD, describeStrayLines, isContentLine, strayLines, unreleasedBounds,
} from './_changelog-files.mjs';
import { isEntryPoint } from './_shared/script-cli.mjs';

/** The body the unreleased file has when nothing waits. */
const EMPTY_BODY = ['', ...UPGRADE_TABLE_HEAD, ...CHANGELOG_KINDS.flatMap(k => ['', `### ${k}`])];

const endOf = (text) => (text.includes('\r\n') ? '\r\n' : '\n');

/** Is this a day of the calendar, written YYYY-MM-DD? */
function isDay(date) {
  const at = new Date(`${date}T00:00:00Z`);
  return !Number.isNaN(at.valueOf()) && at.toISOString().slice(0, 10) === date;
}

/** `lines` without the blank ones at either end. */
function trimmed(lines) {
  const first = lines.findIndex(l => l.trim());
  return first < 0 ? [] : lines.slice(first, lines.findLastIndex(l => l.trim()) + 1);
}

/** The lines before the first `### ` heading, then one part per heading, each part's own blank ends removed. */
function partsOf(body) {
  const parts = [[]];
  for (const line of body) {
    if (/^### /.test(line)) parts.push([]);
    parts.at(-1).push(line);
  }
  return parts.map(trimmed);
}

/**
 * The two files after the release `version` of `date` took the lines over, or why nothing may change.
 *
 * @param {{ changelog: string, unreleased: string, version: string, date: string }} o the two texts and the release
 * @returns {{ refused: string } | { changelog: string, unreleased: string, size: number }} `size` is the lines the new section takes, its opening sentence included
 */
export function cutRelease({ changelog, unreleased, version, date }) {
  if (!RELEASE_VERSION.test(version)) return { refused: `"${version}" is not a version; it is written x.y.z` };
  if (!isDay(date)) return { refused: `"${date}" is not a date; it is a day of the calendar, written YYYY-MM-DD` };
  const lines = changelog.split(/\r?\n/);
  if (lines.some(l => l.startsWith(`## [${version}]`))) return { refused: `${version} has a section in ${CHANGELOG_FILE} already` };
  const at = unreleasedBounds(lines);
  if (!at) return { refused: `${CHANGELOG_FILE} has no "## [Unreleased]" heading to put the release under` };
  const stray = strayLines(unreleased);
  if (stray.length > 0) return { refused: describeStrayLines(stray) };
  const waiting = unreleased.split(/\r?\n/);
  const from = unreleasedBounds(waiting);
  const parts = from ? partsOf(waiting.slice(from.heading + 1, from.end)).filter(part => part.some(isContentLine)) : [];
  if (parts.length === 0) return { refused: `${UNRELEASED_FILE} holds no line under "## [Unreleased]", so there is nothing to release` };

  const section = [`## [${version}] — ${date}`, '', ...parts.flatMap(part => [...part, ''])];
  const above = trimmed(lines.slice(0, at.end));
  const below = lines.slice(at.end);
  const rest = waiting.slice(from.end);
  return {
    changelog: [...above, '', ...section, ...below].join(endOf(changelog)),
    unreleased: [...waiting.slice(0, from.heading + 1), ...EMPTY_BODY, '', ...rest].join(endOf(unreleased)),
    // The one sentence a release opens with and its blank line are written by hand after the cut, and the section holds them.
    size: section.length + 2,
  };
}

if (isEntryPoint(import.meta.url)) {
  const [version, date, ...stray] = process.argv.slice(2);
  if (!version || !date || stray.length > 0) {
    console.error('usage: node scripts/cut-changelog.mjs <version> <date>');
    process.exit(2);
  }
  const cut = cutRelease({ changelog: readFileSync(CHANGELOG_FILE, 'utf8'), unreleased: readFileSync(UNRELEASED_FILE, 'utf8'), version, date });
  if (cut.refused) {
    console.error(`cut-changelog: nothing changed: ${cut.refused}.`);
    process.exit(1);
  }
  // The changelog first: when the second write fails, every line stands in both files and none is lost.
  writeFileSync(CHANGELOG_FILE, cut.changelog);
  writeFileSync(UNRELEASED_FILE, cut.unreleased);
  console.log(`cut-changelog: ${CHANGELOG_FILE} has the section [${version}] of ${cut.size} lines with its opening sentence, and ${UNRELEASED_FILE} is empty.`);
  const over = cut.size - SECTION_MAX_LINES;
  if (over > 0) console.log(`cut-changelog: the section is ${over} line${over === 1 ? '' : 's'} over the limit of ${SECTION_MAX_LINES}; tighten it before the tag.`);
  console.log(`cut-changelog: write the one sentence that says what ${version} is under its heading.`);
}
