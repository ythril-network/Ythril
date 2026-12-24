#!/usr/bin/env node
/**
 * A change to shipped code needs a changelog line in `changelog/UNRELEASED.md`.
 *
 * ## Why this exists
 *
 * The rule was already the house rule, and it was followed — 28 PRs in the batch that added this check, every one
 * with an entry. Nothing enforced it. A rule kept alive by memory alone is one distracted afternoon from lapsing,
 * and the lapse is invisible: nobody notices the entry that was never written.
 *
 * ## What counts
 *
 * A diff that touches `server/src/`, `client/src/`, `sidecars/` or `scripts/` — the code that ships, and the programs
 * an operator runs — must also add at least one line to `changelog/UNRELEASED.md`. `sidecars/`
 * and `scripts/` were exempt or unlisted until Q-611/Q-612: a change to how much memory a rendered page may take, or to
 * which mode a script writes a secret with, went through with no line and nothing noticed.
 *
 * Deliberately NOT required for: tests, `testing/`, `docs/`, workflows, `todo/`, or a `*.spec.ts`
 * anywhere. Those change without changing what a user gets. The exemption is **by path**, with no "skip changelog"
 * escape hatch: if a source change genuinely has no user-facing effect, saying so in one CHANGELOG line is cheap and
 * leaves a record, whereas a marker in a PR title leaves nothing and is used the moment it is inconvenient.
 *
 * ## Why "a line there" rather than "a changelog file changed"
 *
 * Touching `CHANGELOG.md` is easy to satisfy accidentally — a released section gets a typo fix and the check passes
 * while the actual change goes unrecorded. The added line has to describe what is not shipped yet: a line of the unreleased
 * file, or, on a patch release, a line of the version section the same change adds to `CHANGELOG.md`.
 *
 * ## A line under `[Unreleased]` in `CHANGELOG.md` is refused, whatever else the branch holds
 *
 * That was its place before the unreleased lines had a file of their own. A release is cut from that file, so a line left in
 * the old place would be in no release, and `CHANGELOG.md` would grow against its limit on every branch again.
 *
 * ## The unreleased file is also held as a whole, on every branch
 *
 * A line no rule reads is refused: the cut would leave it behind or delete it. A line that stands word for word in a released
 * section is refused: a conflict resolved wrongly brought it back. A line the branch dropped is asked about and refuses nothing,
 * because a line may be corrected before its release; what counts as dropped is read at the merge base, so a branch that is only
 * behind is not asked about what it never had. The last two are asked only when the unreleased file stood there.
 *
 * Usage: node scripts/check-changelog.mjs <base-ref>
 *   e.g. node scripts/check-changelog.mjs origin/main
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { linesUnderUnshippedSections } from './_changelog-sections.mjs';
import {
  CHANGELOG_FILE, UNRELEASED_FILE, UNRELEASED_POINTER, describeStrayLines, isContentLine, lostLines, misplacedLines, releasedAgain,
  strayLines, unreleasedBounds, unreleasedLines,
} from './_changelog-files.mjs';
import { runningUnderCi } from '../testing/_shared/running-under-ci.mjs';

const base = process.argv[2] ?? 'origin/main';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });

/** Paths whose change never needs a user-facing note. */
const EXEMPT = [
  /^testing\//,
  /^docs\//,
  /^todo\//,
  /^\.github\//,
  /\.spec\.ts$/,
  /\.test\.js$/,
];

/**
 * Paths that ship to a user, and therefore need one: the server and client, the page-render and office sidecars
 * (they run in the product's own containers and parse untrusted documents), and `scripts/` (the programs an operator
 * runs on their own machine, `enable-networks-workstation.*` among them, which write that operator's secrets).
 */
const SHIPPED = [/^server\/src\//, /^client\/src\//, /^client\/public\//, /^sidecars\//, /^scripts\//];

let changed;
try {
  // Committed work UNION the working tree, and the union is the point.
  //
  // `${base}...HEAD` alone is committed-only, which is correct in CI and useless in a local pre-push run: the usual
  // order is `git add` → preflight → commit → push, so the change being checked is not committed yet and the gate
  // sees nothing. It would then report "nothing to require" and pass — vacuously, on exactly the push it exists to
  // stop. That is how this was missed on the one PR in eleven that had no entry.
  //
  // `git diff --name-only ${base}` compares the working tree to the base, so it catches uncommitted and staged files.
  // In CI the two produce the same set, because there is nothing uncommitted there.
  const committed = git('diff', '--name-only', `${base}...HEAD`).split('\n');
  const working = git('diff', '--name-only', base).split('\n');
  changed = [...new Set([...committed, ...working].map(s => s.trim()).filter(Boolean))];
} catch (err) {
  // A diff that cannot run must NOT look like a pass. In CI that is an environment fault worth stopping for — a
  // shallow clone with no merge base would otherwise turn this check into a no-op that reports success, which is
  // precisely the failure mode the check exists to prevent. Locally, skipping is fine.
  const why = err.message.split('\n')[0];
  if (runningUnderCi()) {
    console.error(`check-changelog: cannot diff against ${base} (${why}).`);
    console.error('In CI this is a hard failure: a check that cannot run must not report success. Ensure the base ref');
    console.error('is fetched — actions/checkout needs `fetch-depth: 0` for a merge base to exist.');
    process.exit(1);
  }
  console.log(`check-changelog: cannot diff against ${base} (${why}) — skipping (not CI).`);
  process.exit(0);
}

/** Line numbers added to `file` in this diff. */
function addedLines(file) {
  // `${base}` and NOT `${base}...HEAD`, to match how the changed-FILE list is built above.
  //
  // The two were inconsistent for exactly one commit: the file list was widened to include the working tree, and this
  // was left committed-only. So an uncommitted change to shipped code was SEEN while the uncommitted CHANGELOG entry
  // answering it was not — and the gate failed on correct code, on its own first real use. Half-widening a comparison
  // is worse than not widening it, because the halves disagree in the direction that reports a defect.
  //
  // Line numbers here are compared against the CURRENT file (read from disk below), so a working-tree
  // diff is the consistent choice rather than a convenience.
  let patch;
  try {
    patch = git('diff', '-U0', base, '--', file);
  } catch {
    return [];
  }
  const lines = [];
  // Hunk headers look like `@@ -12,0 +13,4 @@` — the `+start,count` is what we need.
  for (const m of patch.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(m[1]);
    const count = m[2] === undefined ? 1 : Number(m[2]);
    for (let i = 0; i < count; i++) lines.push(start + i);
  }
  return lines;
}

const changelog = readFileSync(CHANGELOG_FILE, 'utf8');
const unreleased = existsSync(UNRELEASED_FILE) ? readFileSync(UNRELEASED_FILE, 'utf8') : '';
const addedToChangelog = addedLines(CHANGELOG_FILE);

// Asked of every branch too: a line no rule reads is left behind or deleted by the release, whoever wrote it.
const stray = strayLines(unreleased);
if (stray.length > 0) {
  console.error(`check-changelog: ${describeStrayLines(stray)}.`);
  process.exit(1);
}

/**
 * The unreleased file where this branch left the comparison base or last merged it (their merge base), or `null` when git
 * finds no merge base or the file did not exist there. The tip of the base would not do: a branch that is only behind it
 * would be asked about every line it never had.
 */
function baseUnreleased() {
  const quiet = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    return quiet('show', `${quiet('merge-base', base, 'HEAD').trim()}:${UNRELEASED_FILE}`);
  } catch {
    return null;
  }
}

// What the added lines do not show: a conflict resolved wrongly brings released lines back, or loses lines of the base.
const before = baseUnreleased();
if (before !== null) {
  const lost = lostLines(before, unreleased, changelog);
  if (lost.length > 0) {
    // A notice and no refusal: a line may be corrected before its release.
    console.log(`check-changelog: ${base} has ${lost.length} line${lost.length === 1 ? '' : 's'} in ${UNRELEASED_FILE} that this branch `
      + `does not have; was that meant?\n${lost.map(l => `  ${l}`).join('\n')}`);
  }
  const again = releasedAgain(changelog, unreleased);
  if (again.length > 0) {
    console.error(`check-changelog: lines of ${UNRELEASED_FILE} stand word for word in a released section of ${CHANGELOG_FILE}; `
      + `remove what is released: ${again.map(l => `line ${l.n}: "${l.text.trim().slice(0, 90)}"`).join('; ')}.`);
    process.exit(1);
  }
}

// Asked of every branch, one that ships nothing included: a line in the old place is in no release, whoever wrote it.
const misplaced = misplacedLines(changelog).map(l => l.n).filter(n => addedToChangelog.includes(n));
if (misplaced.length > 0) {
  const one = misplaced.length === 1;
  console.error(`check-changelog: line${one ? '' : 's'} ${misplaced.join(', ')} of ${CHANGELOG_FILE} stand${one ? 's' : ''} under [Unreleased], `
    + `and a line that is not released belongs in ${UNRELEASED_FILE}, under the heading of its kind.`);
  process.exit(1);
}

const shipped = changed.filter(f => SHIPPED.some(re => re.test(f)) && !EXEMPT.some(re => re.test(f)));

if (shipped.length === 0) {
  console.log(`check-changelog: no shipped-code changes in ${changed.length} changed file(s) — nothing to require.`);
  process.exit(0);
}

if (!unreleasedBounds(unreleased.split(/\r?\n/))) {
  console.error(`check-changelog: ${UNRELEASED_FILE} has no "## [Unreleased]" section — add one.`);
  process.exit(1);
}

// In the unreleased file, or under a version section this change adds — a patch PR into a release branch writes its
// entry under its own new `## [X.Y.Z]` (Q-56). A section that already existed is released and never counts. The one line
// under [Unreleased] in CHANGELOG.md that is not refused above is the sentence that points to the file: no entry either.
const addedToUnreleased = new Set(addedLines(UNRELEASED_FILE));
const changelogLines = changelog.split(/\r?\n/);
const added = [
  ...unreleasedLines(unreleased).filter(l => addedToUnreleased.has(l.n)),
  ...linesUnderUnshippedSections(changelogLines, addedToChangelog)
    .filter(n => isContentLine(changelogLines[n - 1]) && changelogLines[n - 1].trim() !== UNRELEASED_POINTER),
];

if (added.length === 0) {
  console.error('check-changelog: FAILED\n');
  console.error(`These files change what ships, and ${UNRELEASED_FILE} gained no line:\n`);
  for (const f of shipped.slice(0, 20)) console.error(`  ${f}`);
  if (shipped.length > 20) console.error(`  … and ${shipped.length - 20} more`);
  console.error('\nAdd an entry describing the change from a user\'s point of view. If it genuinely has no');
  console.error('user-facing effect, say that in one line — it is cheap, and it leaves a record that someone');
  console.error('considered the question.');
  process.exit(1);
}

console.log(`check-changelog: OK — ${shipped.length} shipped file(s) changed, `
  + `${added.length} line(s) added to ${UNRELEASED_FILE} or a new version section.`);
