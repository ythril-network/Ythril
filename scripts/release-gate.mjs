#!/usr/bin/env node
/**
 * The documentation release gate.
 *
 * Owner rule, 2026-08-04: *"i want the documentation lens to be a release gate from now on. docs/ MUST match code
 * and changelog must be carrying and notice MUST contain all attribution."*
 *
 * ## Why this is a RELEASE gate and not just more CI
 *
 * The individual coverage gates already run per PR. What nothing checked was **the tag itself**. A tag push goes
 * straight to `publish.yml`, so the sequence "cut the tag → build → push to two registries" had no documentation
 * precondition at all. Every one of these failures could have shipped:
 *
 *  - a version tagged with `changelog/UNRELEASED.md` still holding the entries, so the released CHANGELOG section is empty
 *    and every change in the release is filed as not released;
 *  - a version tagged where the four manifests disagree, so the image reports one number and the notes another;
 *  - a tag that names another number than the manifests (`v6.5.1` cut on a tree that says 6.5.0), so the image, the Release and
 *    the schema package's npm version all go out under the wrong number, and none of them can be taken back (Q-683);
 *  - a dependency added and attributed nowhere, published to two public registries under a licence that requires
 *    attribution.
 *
 * The per-PR gates catch the second and third *eventually*. A release is the moment they stop being recoverable:
 * an image on GHCR and Docker Hub cannot be un-published, and a missing attribution in a shipped artefact is a
 * licence problem rather than a tidiness one.
 *
 * ## What it enforces, in the owner's three terms
 *
 *  1. **docs/ MUST match code** — every documentation-coverage gate, plus markdownlint.
 *  2. **CHANGELOG must be carrying** — this version has a dated section, that section has real content, and
 *     `changelog/UNRELEASED.md` has been emptied into it (`cut-changelog.mjs`).
 *  3. **NOTICE MUST contain all attribution** — every direct dependency of the redistributed trees.
 *
 * Run: `npm run release:gate`
 * Also runs in `publish.yml` BEFORE the build, so a bad tag fails in seconds instead of publishing.
 */
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { changelogSection, sectionContentLines, headingFor } from './changelog-section.mjs';
import { changelogMechanisms, describeMechanisms } from './_changelog-mechanisms.mjs';
import { codeSurfaces } from './_changelog-surfaces.mjs';
import { CHANGELOG_FILE, UNRELEASED_FILE, unreleasedBounds, waitingLines } from './_changelog-files.mjs';
import { tagMatchesVersion, releaseTagOf } from './_shared/release-tags.mjs';
import { releaseDateProblem } from './_shared/release-date.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const R = '\x1b[0m';
const RED = '\x1b[31m';
const GREEN = '\x1b[32m';
const YELLOW = '\x1b[33m';
const DIM = '\x1b[2m';

const RELEASING = detectReleasing();
const failures = [];
const fail = (gate, why) => failures.push({ gate, why });
/** What a release must hear before it tags but that is not yet wrong (a date that is not today, before the tag): said, never failing. */
const warnings = [];
const warn = (gate, why) => warnings.push({ gate, why });

const read = (p) => readFileSync(join(ROOT, p), 'utf8');

// ─────────────────────────────────────────────────── 1. the version, everywhere
/**
 * One version, in every manifest.
 *
 * Not pedantry: the image reports `package.json`'s version from inside itself (that is how a release is verified
 * after publish), while the CHANGELOG heading and the git tag come from elsewhere. A disagreement means the
 * artefact and its notes describe different releases, and the pull that proves the release is fine passes anyway.
 */
/**
 * A stored shape that only a 4.x peer understands may not ship under a 3.x version.
 *
 * `D-6` removed the legacy `excludeFromVectorSearch` spelling of the per-record never-embed mark. A peer
 * below 3.1.0 does not know the current spelling, strips it on ingest, and replicates its unsuppressed
 * copy onward — so content an author marked never-embed reaches an embedding model and returns to ranked
 * search, silently, on every instance.
 *
 * The peer floor is this instance's own MAJOR, so a 4.x build refuses every 3.x peer and the hazard
 * cannot occur. A 3.x build's floor is 3.0.0, which admits exactly the peer that strips it.
 *
 * ## Why this lives at the TAG and not in the test suite
 *
 * It was an always-on gate first, and that was wrong: it made the development tree — 3.4.0 with the key
 * removed — permanently red, for a hazard that needs a RELEASE to reach anybody. Owner, 2026-09-05:
 * *"no it does not need a second bound. there will not be a release before 4.0 so it doesnt matter"*.
 *
 * He is right, and the check belongs where the assumption is actually tested: the moment a tag is cut. A
 * gate that fires during development for a risk that only exists at release teaches people to weaken it.
 */
function checkStoredShapeMatchesMajor(version) {
  if (!version) return;
  const suppression = read('server/src/brain/suppress-embeddings.ts');
  const legacyGone = !suppression.includes('excludeFromVectorSearch');
  const major = Number.parseInt(String(version).split('.')[0], 10);
  if (legacyGone && Number.isFinite(major) && major < 4) {
    fail('stored shape',
      `the legacy suppression key is removed but this release is ${version}. The peer floor is the running `
      + `major, so a ${major}.x build admits a pre-3.1.0 peer — which does not know the current spelling, `
      + 'strips the never-embed mark on ingest, and replicates the unsuppressed copy back. Release this as '
      + '4.0.0 or later, or restore the key.');
  }
}
function checkVersion() {
  // `schema/package.json` is the schema package, versioned with the release it is cut from: a package that says 6.3.0 validates what a 6.3.0
  // server accepts, so it is bumped with the others or it lies about which server it speaks for.
  const manifests = ['package.json', 'server/package.json', 'client/package.json', 'schema/package.json'];
  const versions = new Map();
  for (const m of manifests) versions.set(m, JSON.parse(read(m)).version);

  const distinct = [...new Set(versions.values())];
  if (distinct.length !== 1) {
    fail('version', `manifests disagree: ${[...versions].map(([f, v]) => `${f}=${v}`).join(', ')}`);
    return null;
  }
  const version = distinct[0];

  // The tag names the version. The manifests agreeing with EACH OTHER is not enough: a `v6.5.1` cut on a tree that says 6.5.0
  // publishes an image, a Release and an npm version under a number nobody bumped, and none of the three can be taken back. Only
  // when releasing, and only when there is a tag: a hand `--releasing` check before the tag exists has none to compare, and a
  // mid-cycle run on a tagged commit is not a release. The comparison and the tag's discovery are `release-tags.mjs`'s.
  if (RELEASING) {
    const tag = currentReleaseTag();
    if (tag && !tagMatchesVersion(tag, version)) {
      fail('version', `the tag ${tag} does not match the manifests' version ${version} (a release tag is a "v" followed by the version)`);
    }
  }

  // The lockfile carries the workspace versions too, and it is the one that gets forgotten because nobody edits
  // it by hand.
  const lock = read('package-lock.json');
  const lockHits = (lock.match(new RegExp(`"version": "${version.replace(/\./g, '\\.')}"`, 'g')) ?? []).length;
  if (lockHits < manifests.length) {
    fail('version', `package-lock.json names ${version} ${lockHits} time(s), expected at least ${manifests.length}`
      + ' — run `npm install` after a version bump so the lockfile follows');
  }
  return version;
}

// ─────────────────────────────────────────────────── 2. the CHANGELOG carries the release
/**
 * "Carrying" means three separate things, and only the first is obvious.
 */
function checkChangelog(version) {
  if (!version) return;
  const eolSplit = read(CHANGELOG_FILE).split(/\r?\n/);
  const text = eolSplit.join('\n');
  const waiting = existsSync(join(ROOT, UNRELEASED_FILE)) ? read(UNRELEASED_FILE).split(/\r?\n/).join('\n') : '';

  // (a) a dated section for THIS version.
  //
  // The locating is `changelog-section.mjs`'s, shared with `release-notes.mjs`, which turns the same section
  // into a GitHub Release body. Two copies of "where does this version's section start and stop" would let
  // this gate keep passing on a correct CHANGELOG while the workflow published a truncated one — and nobody
  // compares a release body against anything.
  const m = headingFor(version).exec(text);
  if (!m) {
    fail('changelog', `no dated section for ${version}. Expected a line like "## [${version}] — YYYY-MM-DD". `
      + `The version was bumped without taking the lines of ${UNRELEASED_FILE} into it, so every change in this release is `
      + `filed as not released. Run: node scripts/cut-changelog.mjs ${version} YYYY-MM-DD`);
    return;
  }

  // (a2) dated the day its tag is cut, on the Europe/Berlin calendar (Q-717): 6.4.0 and 6.5.0 were dated the day their bump was
  //      written and each needed a follow-up commit. On the tag a wrong date fails; before the tag exists it is said, not failed,
  //      because a bump may be written the evening before it is tagged. A mid-cycle run after the version's tag exists asks nothing:
  //      that release is out, and its date was checked when it was cut.
  const datedBy = releaseDateMoment(version);
  if (datedBy) {
    const problem = releaseDateProblem({ sectionDate: m[1], tagInstant: datedBy.tagInstant, now: new Date() });
    if (problem?.level === 'fail') fail('changelog', problem.why);
    else if (problem) warn('changelog', problem.why);
  }

  // (b) that section has real content — a version can be tagged with an empty one, and an empty release section
  //     is worse than none: it asserts that nothing changed.
  const body = changelogSection(text, version);
  const contentLines = sectionContentLines(body);
  if (contentLines.length < 3) {
    fail('changelog', `the ${version} section has ${contentLines.length} content line(s). An empty release section `
      + 'claims nothing changed, which is a stronger and falser statement than saying nothing at all.');
  }

  // (b2) the text it publishes names no internal mechanism (Q-975). The release notes are cut from this section, so what the
  //      rule refuses must not get as far as the tag. It holds the unreleased lines and every release after 6.5.7, so a mid-cycle
  //      run checks the entries before the cut, and a released section up to 6.5.7 stays as published.
  const surfaces = codeSurfaces();
  for (const [file, body] of [[CHANGELOG_FILE, text], [UNRELEASED_FILE, waiting]]) {
    const mechanisms = changelogMechanisms(body, surfaces);
    if (mechanisms.length > 0) fail('changelog', describeMechanisms(mechanisms, file));
  }

  // (c) the unreleased lines have been taken into it — but ONLY at release time.
  //
  // Between releases `changelog/UNRELEASED.md` is supposed to be full; that is what it is for. The first version of this
  // check demanded it be empty unconditionally and failed on a perfectly healthy mid-cycle tree, which would have
  // taught everyone to ignore the gate. So the question is not "is it empty" but "are we cutting a release right
  // now", and that has an answer in git rather than in a flag somebody remembers to pass.
  for (const [file, body] of [[CHANGELOG_FILE, text], [UNRELEASED_FILE, waiting]]) {
    if (unreleasedBounds(body.split('\n'))) continue;
    fail('changelog', `the [Unreleased] heading of ${file} is gone. It must exist so the next change has somewhere to go.`);
    return;
  }
  if (!RELEASING) return;

  const leftovers = waitingLines(text, waiting);
  if (leftovers.length > 0) {
    const [first] = leftovers;
    fail('changelog', `[Unreleased] still holds ${leftovers.length} line(s) at release time. Those changes are `
      + `IN ${version} but documented as unreleased.\n      first: ${first.file}:${first.n}  ${first.text.trim().slice(0, 90)}`);
  }
}

/**
 * Are we cutting a release right now?
 *
 * `true` when HEAD is exactly a tag (which is the state `publish.yml` runs in, since a tag push is what triggers
 * it) or when `--releasing` is passed by hand for a pre-tag check. Everything else is mid-cycle, where a populated
 * `changelog/UNRELEASED.md` is correct and demanding otherwise would just train people to ignore this.
 *
 * It answers a different question from `releaseTagOf` (which `v*` tag a run is on): this asks whether HEAD is on ANY tag, so it
 * names no `--match` and shares nothing with it.
 */
/** The `v*` tag this run is on (the publish workflow's ref, else git's exact tag of HEAD), or none. */
function currentReleaseTag() {
  return releaseTagOf({
    ref: process.env.GITHUB_REF,
    refName: process.env.GITHUB_REF_NAME,
    describe: () => execFileSync('git', ['describe', '--exact-match', '--tags', '--match', 'v*', 'HEAD'],
      { cwd: ROOT, encoding: 'utf8', stdio: 'pipe' }),
  });
}

/**
 * Which moment `version`'s section must be dated by: `{ tagInstant }` with the instant its tag was cut when this run is on that
 * tag, `{ tagInstant: null }` before the tag exists (the release branch, a hand `--releasing` run), or `null` once the version is
 * tagged and this run is not on it (mid-cycle after the release: nothing to ask).
 *
 * The instant is the tag's own date (`creatordate`: the tagger date of an annotated tag, the commit's of a lightweight one), so a
 * publish re-run days later still checks the day the tag was cut.
 */
function releaseDateMoment(version) {
  const git = (args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: 'pipe' }).trim();
  const tag = RELEASING ? currentReleaseTag() : null;
  if (tag) {
    const when = git(['for-each-ref', `refs/tags/${tag}`, '--format=%(creatordate:iso-strict)']);
    return { tagInstant: when || new Date() };
  }
  let tagged = '';
  try { tagged = git(['tag', '--list', `v${version}`]); } catch { /* no git: treat as not tagged yet */ }
  return tagged ? null : { tagInstant: null };
}

function detectReleasing() {
  if (process.argv.includes('--releasing')) return true;
  try {
    execFileSync('git', ['describe', '--exact-match', '--tags', 'HEAD'],
      { cwd: ROOT, encoding: 'utf8', stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

// ─────────────────────────────────────────────────── 3+4. the gates that already exist
/**
 * The documentation and attribution gates, run as one group.
 *
 * Listed explicitly rather than globbed. A glob would silently shrink if a file were renamed, and this gate's
 * whole job is to not silently shrink — the same reason every enumeration gate in this repo asserts a floor.
 */
const DOC_GATES = [
  ['env-var-docs-coverage', 'every env var the code reads is documented'],
  ['config-key-docs-coverage', 'every config.json key is documented'],
  ['metric-docs-coverage', 'every metric on /metrics is documented'],
  ['metric-docs-are-accurate', "every metric row says what the code's help says"],
  ['mcp-tool-docs-coverage', 'every MCP tool is documented'],
  ['route-path-docs-coverage', 'every route is documented, and every documented route exists'],
  ['help-docs-coverage', 'every in-product Help anchor resolves'],
  ['docs-tables-render', 'no docs table is malformed'],
  ['error-shape-is-json', 'the documented error shape holds'],
  ['rollback-is-documented', 'every boot migration has a documented way back'],
  ['webhook-docs-are-safe', 'the webhook verification example is safe to copy'],
  ['idempotent-writes-contract', 'retry safety is documented for all four record types'],
];

const NOTICE_GATES = [
  ['notice-coverage', 'every redistributed dependency is attributed in NOTICE'],
  ['notice-ships-in-the-image', 'NOTICE and LICENSE are inside the published image'],
  ['ffmpeg-licensing-is-stated', 'ffmpeg runs as a separate process and is attributed'],
  ['the-schema-package-notice-names-its-production-closure', 'schema/NOTICE names every package the schema package pulls into production'],
];

function runTest(name) {
  const path = `testing/standalone/${name}.test.js`;
  // A missing gate file must read as "this gate is gone", not as an ordinary assertion failure. A renamed or
  // deleted gate is exactly the silent shrink this list exists to prevent, so it gets its own message.
  if (!existsSync(join(ROOT, path))) {
    return `MISSING — ${path} does not exist. A gate named here and absent from the tree is a gate that stopped `
      + 'running; restore it or remove the entry deliberately.';
  }
  try {
    execFileSync('node', ['--test', path], { cwd: ROOT, encoding: 'utf8', stdio: 'pipe' });
    return null;
  } catch (e) {
    const out = (e.stdout ?? '') + (e.stderr ?? '');
    const first = out.split('\n').find(l => l.includes('AssertionError') || l.includes('Error:'));
    return first ? first.trim().slice(0, 200) : 'failed (see the full run)';
  }
}

function checkGroup(label, gates) {
  for (const [name, what] of gates) {
    process.stdout.write(`${DIM}  · ${what}…${R}`);
    const err = runTest(name);
    if (err) {
      process.stdout.write(`\r${RED}  ✗ ${what}${R}${' '.repeat(20)}\n`);
      fail(label, `${name}: ${err}`);
    } else {
      process.stdout.write(`\r${GREEN}  ✓${R} ${what}${' '.repeat(20)}\n`);
    }
  }
}

function checkMarkdownLint() {
  process.stdout.write(`${DIM}  · markdown in docs/ lints clean…${R}`);
  try {
    execFileSync('npm', ['run', 'lint:docs'], { cwd: ROOT, encoding: 'utf8', stdio: 'pipe', shell: true });
    process.stdout.write(`\r${GREEN}  ✓${R} markdown in docs/ lints clean${' '.repeat(20)}\n`);
  } catch (e) {
    process.stdout.write(`\r${RED}  ✗ markdown in docs/ lints clean${R}${' '.repeat(20)}\n`);
    const out = (e.stdout ?? '') + (e.stderr ?? '');
    fail('docs', out.split('\n').filter(l => l.includes('error')).slice(0, 3).join(' | ') || 'markdownlint failed');
  }
}

// ─────────────────────────────────────────────────── run
console.log(`\n${YELLOW}Documentation release gate${R}  ${DIM}(owner rule 2026-08-04)${R}\n`);

const version = checkVersion();
const mode = RELEASING
  ? 'RELEASING — [Unreleased] must be empty'
  : 'mid-cycle — [Unreleased] may hold entries';
console.log(`  version: ${version ?? '(inconsistent)'}   mode: ${mode}\n`);

console.log(`${YELLOW}CHANGELOG carries the release${R}`);
checkChangelog(version);
checkStoredShapeMatchesMajor(version);
if (!failures.some(f => f.gate === 'changelog')) {
  // Say what was CHECKED, which is not the same in both modes. This line used to claim "[Unreleased] is
  // empty" unconditionally — five lines after printing "mid-cycle — [Unreleased] may hold entries", and
  // while `checkChangelog` only tests emptiness under RELEASING. So on every mid-cycle run the gate
  // asserted, in green, something it had not looked at and that was usually false.
  //
  // A gate that overstates its coverage is worse than one that covers less: the whole value of a green
  // line is that someone can stop worrying about the thing it names.
  console.log(RELEASING
    ? `${GREEN}  ✓${R} [${version}] is dated, has content, and [Unreleased] is empty\n`
    : `${GREEN}  ✓${R} [${version}] is dated and has content ${DIM}([Unreleased] not checked mid-cycle)${R}\n`);
} else {
  console.log('');
}

console.log(`${YELLOW}docs/ matches code${R}`);
checkGroup('docs', DOC_GATES);
checkMarkdownLint();

console.log(`\n${YELLOW}NOTICE carries all attribution${R}`);
checkGroup('notice', NOTICE_GATES);

console.log(`\n${'='.repeat(78)}`);
for (const w of warnings) console.log(`${YELLOW}  ! [${w.gate}]${R} ${w.why}\n`);
if (failures.length === 0) {
  console.log(`${GREEN}Release gate PASSED${R} — docs match code, the CHANGELOG carries ${version}, NOTICE is complete.\n`);
  process.exit(0);
}
console.log(`${RED}Release gate FAILED${R} — ${failures.length} problem(s). A tag must not go out with these:\n`);
for (const f of failures) console.log(`  ${RED}[${f.gate}]${R} ${f.why}\n`);
console.log(`${DIM}These are the three things a published release can never take back: an image on two public${R}`);
console.log(`${DIM}registries, notes that do not describe it, and an attribution that was owed and not given.${R}\n`);
process.exit(1);
