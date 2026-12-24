/**
 * The two files the changelog of the current major stands in, and how to read them as one.
 *
 * `CHANGELOG.md` holds the released sections. The lines of the next release stand in `changelog/UNRELEASED.md`, under the same
 * `## [Unreleased]` heading, table and `### ` kinds a release section has, until `scripts/cut-changelog.mjs` moves them.
 *
 * ## What it prevents
 *
 * The unreleased lines stood in `CHANGELOG.md`, under its limit in bytes and its limit in lines, and both were reached. Each
 * branch that added a line then shortened lines it did not write, and that lost their meaning unseen. The file of its own has no
 * limit on its length: a line is held to its form when it is written, and a section to its size when it is released.
 *
 * ## Which reading a caller wants
 *
 *  - {@link unreleasedLines}: what is waiting for the next release, with the line numbers of its own file.
 *  - {@link misplacedLines}: what stands under `[Unreleased]` in `CHANGELOG.md` beside the sentence that points here.
 *  - {@link waitingLines}: both of these together, which is what a release may not leave behind.
 *  - {@link strayLines}: what stands in the unreleased file where none of the readings above reaches it.
 *  - {@link readWholeChangelog}: both files as one text, for a gate that asks what the changelog SAYS. Its line numbers are no
 *    file's own, so a gate that names a line reads the two files one after the other instead.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHANGELOG_KINDS } from './changelog-section.mjs';

export const CHANGELOG_FILE = 'CHANGELOG.md';
export const UNRELEASED_FILE = 'changelog/UNRELEASED.md';

/** The one sentence `CHANGELOG.md` keeps under `## [Unreleased]`, for a reader who looks there. */
export const UNRELEASED_POINTER = `The changes of the next release are in [${UNRELEASED_FILE}](${UNRELEASED_FILE}).`;

/** The head of the table of breaking changes, in a release section and in the unreleased one. */
export const UPGRADE_TABLE_HEAD = Object.freeze(['| Changes on upgrade | Action |', '|---|---|']);

/** What stands above `## [Unreleased]` in {@link UNRELEASED_FILE}. A new wording is written here and there in one change. */
export const UNRELEASED_OPENING = Object.freeze([
  '# Changelog: the next release',
  '',
  'The changes that are in no release yet. Add a line under the heading of its kind, and a row to the table when an upgrade needs',
  'an action or changes what a caller sees. A release takes these lines over word for word: `node scripts/cut-changelog.mjs <version> <date>`',
  'moves them into [CHANGELOG.md](../CHANGELOG.md), where the releases are.',
  '',
]);

const UNRELEASED_HEADING = /^## \[Unreleased\]/i;

/**
 * Where the `## [Unreleased]` section of `lines` starts and ends, as 0-based indexes: `{ heading, end }` with `end` exclusive, or
 * `null` when there is no such heading.
 */
export function unreleasedBounds(lines) {
  const heading = lines.findIndex(l => UNRELEASED_HEADING.test(l));
  if (heading < 0) return null;
  const next = lines.findIndex((l, i) => i > heading && /^## /.test(l));
  return { heading, end: next < 0 ? lines.length : next };
}

/** Does this line say something of its own? A blank line, a heading and the head of the upgrade table do not. */
export function isContentLine(line) {
  const text = line.trim();
  return text !== '' && !/^#{1,6} /.test(text) && !UPGRADE_TABLE_HEAD.includes(text);
}

/**
 * The places of {@link UNRELEASED_FILE} that no rule reads, each `{ n, text, why }` with `n` the 1-based line: text above the
 * `## [Unreleased]` heading that is not the {@link UNRELEASED_OPENING}, any further `## ` heading, and any heading under it that is
 * not one of the six kinds. A release would leave a line there behind, or delete it. None without the heading: that is refused
 * as such.
 */
export function strayLines(text) {
  const lines = text.split(/\r?\n/);
  const at = unreleasedBounds(lines);
  if (!at) return [];
  const opening = new Set(UNRELEASED_OPENING);
  const kinds = new Set(CHANGELOG_KINDS.map(k => `### ${k}`));
  const why = (line, i) => {
    if (i === at.heading) return null;
    if (/^\s*## /.test(line)) return 'a further "## " heading';
    if (i < at.heading) return line.trim() === '' || opening.has(line.trimEnd()) ? null : 'text above "## [Unreleased]"';
    return /^\s*#{1,6} /.test(line) && !kinds.has(line.trimEnd()) ? 'a heading that is none of the kinds' : null;
  };
  return lines.map((line, i) => ({ n: i + 1, text: line, why: why(line, i) })).filter(l => l.why);
}

/** The one refusal of {@link strayLines}, in the words the branch check, the cut and the release gate all use; no final period. */
export function describeStrayLines(stray) {
  const places = stray.map(l => `line ${l.n} (${l.why}): "${l.text.trim().slice(0, 90)}"`).join('; ');
  return `${UNRELEASED_FILE} has lines where no rule reads them and a release would lose them; move each under the heading of its `
    + `kind, below "## [Unreleased]": ${places}`;
}

/** The content lines under `## [Unreleased]`: `{ n, text }` with `n` the 1-based line in the file. None without the heading. */
export function unreleasedLines(text) {
  const lines = text.split(/\r?\n/);
  const at = unreleasedBounds(lines);
  if (!at) return [];
  return lines.slice(at.heading + 1, at.end)
    .map((line, i) => ({ n: at.heading + 2 + i, text: line }))
    .filter(l => isContentLine(l.text));
}

/** The lines under `## [Unreleased]` in `CHANGELOG.md` that belong in {@link UNRELEASED_FILE}: all but the pointer. */
export function misplacedLines(changelogText) {
  return unreleasedLines(changelogText).filter(l => l.text.trim() !== UNRELEASED_POINTER);
}

/** Every line that is in no release yet, in either file: `{ file, n, text }`. A release may leave none behind. */
export function waitingLines(changelogText, unreleasedText) {
  return [
    ...unreleasedLines(unreleasedText).map(l => ({ file: UNRELEASED_FILE, ...l })),
    ...misplacedLines(changelogText).map(l => ({ file: CHANGELOG_FILE, ...l })),
  ];
}

/** The unreleased lines that stand word for word in a released section of `CHANGELOG.md`: `{ n, text }` of the unreleased file. */
export function releasedAgain(changelogText, unreleasedText) {
  const released = new Set();
  let inRelease = false;
  for (const line of changelogText.split(/\r?\n/)) {
    if (/^## /.test(line)) inRelease = /^## \[/.test(line) && !UNRELEASED_HEADING.test(line);
    else if (inRelease && isContentLine(line)) released.add(line.trimEnd());
  }
  return unreleasedLines(unreleasedText).filter(l => released.has(l.text.trimEnd()));
}

/**
 * The unreleased lines `baseText` holds and `unreleasedText` does not, as often as they are missing. A line that stands in a
 * released section of `changelogText` is not missing: a release took it over.
 */
export function lostLines(baseText, unreleasedText, changelogText) {
  const held = new Map();
  for (const { text } of unreleasedLines(unreleasedText)) held.set(text.trimEnd(), (held.get(text.trimEnd()) ?? 0) + 1);
  const taken = new Set(releasedAgain(changelogText, baseText).map(l => l.text.trimEnd()));
  return unreleasedLines(baseText).map(l => l.text.trimEnd()).filter(text => {
    const left = held.get(text) ?? 0;
    held.set(text, left - 1);
    return left <= 0 && !taken.has(text);
  });
}

/** `CHANGELOG.md` with the body of the unreleased file in the place of the sentence that points to it. */
export function wholeChangelog(changelogText, unreleasedText) {
  const lines = changelogText.split(/\r?\n/);
  const waiting = unreleasedText.split(/\r?\n/);
  const at = unreleasedBounds(lines);
  const from = unreleasedBounds(waiting);
  if (!at) throw new Error(`${CHANGELOG_FILE} has no "## [Unreleased]" heading`);
  if (!from) throw new Error(`${UNRELEASED_FILE} has no "## [Unreleased]" heading`);
  const kept = lines.slice(at.heading + 1, at.end).filter(l => l.trim() !== UNRELEASED_POINTER);
  return [...lines.slice(0, at.heading + 1), ...waiting.slice(from.heading + 1, from.end), ...kept, ...lines.slice(at.end)].join('\n');
}

/** {@link wholeChangelog} of the checkout at `root`, default the one this module stands in. */
export function readWholeChangelog(root = fileURLToPath(new URL('..', import.meta.url))) {
  const read = (file) => readFileSync(join(root, file), 'utf8');
  return wholeChangelog(read(CHANGELOG_FILE), read(UNRELEASED_FILE));
}
