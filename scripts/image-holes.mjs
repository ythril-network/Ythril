/**
 * Which critical security holes with a published fix are in what Ythril ships: the decision over a scanner's report, for the
 * weekly job of `.github/workflows/image-pin-check.yml`.
 *
 * ## What it prevents
 *
 * An image that stays at an old version while the fixes for its holes are out, with nothing here saying so. The conversion image,
 * which reads files anybody uploads, stood for months at a version with critical holes, and the weekly check asked only whether
 * it can still be pulled (Q-1224).
 *
 * ## The rules
 *
 * - A report that names no package is refused, never read as clean: the search read nothing.
 * - Only critical holes with a fix count. Without a fix there is nothing to raise.
 * - Holes rated high are a warning with the names of their packages, never red. Some of them anybody can use without a login,
 *   and a rating does not say which: somebody has to read the names.
 * - A hole in a maker's image counts also where our sidecar on that image raises the package: the Kubernetes manifests run the
 *   maker's image as it is. docs/dependencies.md names what stays open there.
 * - What is in the finished images beyond that is not read: the system packages our Dockerfiles install (ffmpeg in the app,
 *   LibreOffice), and Python packages that the named ones pull in.
 * - A hole somebody looked at and accepted stands in `scripts/image-holes.allow.json`, for one image, with its reason and a day
 *   to look again. After that day it is open again.
 *
 * ## The command line
 *
 * - `targets [--only <target>]` prints what to search as JSON: every upstream image, every sidecar's requirements file, and
 *   `package-lock.json` (the scanner leaves its development packages out: they are not shipped).
 * - `judge --target <target> --report <trivy json>` exits 0 when nothing is open, 1 with one line per open hole, and 2 when it
 *   cannot tell.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isEntryPoint, readFlags } from './_shared/script-cli.mjs';
import { pinnedImages, trackedFiles } from './pinned-images.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ACCEPTED_FILE = 'scripts/image-holes.allow.json';
/** The furthest ahead a day to look again may be. */
const LONGEST_ACCEPTANCE_DAYS = 60;
/** The shortest reason that can say something: "known" and "not relevant" do not. */
const SHORTEST_REASON = 25;
const DAY_MS = 86_400_000;

/** An image without its tag and digest: an acceptance outlives a new version of the image, up to its day. */
const withoutVersion = (target) => target.replace(/@sha256:[0-9a-f]+$/, '').replace(/:[^:/]+$/, '');

/** Whether `text` is a real calendar day, written `YYYY-MM-DD`. */
function isDay(text) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text ?? '')) return false;
  const at = Date.parse(`${text}T00:00:00Z`);
  return !Number.isNaN(at) && new Date(at).toISOString().startsWith(text);
}

/** The holes of one severity with a fix that a report names, each package and id once. */
function holesOf(severity, report) {
  const lists = Array.isArray(report?.Results) ? report.Results : [];
  if (!lists.some((list) => list.Packages?.length)) throw new Error('the report names no package: the search read nothing, which is not the same as no holes');
  const found = new Map();
  for (const list of lists) {
    for (const v of list.Vulnerabilities ?? []) {
      if (v.Severity !== severity || !v.FixedVersion) continue;
      const row = { id: v.VulnerabilityID, package: v.PkgName, installed: v.InstalledVersion, fixed: v.FixedVersion, title: v.Title ?? '', list: list.Type };
      found.set(JSON.stringify([row.list, row.id, row.package, row.installed]), row);
    }
  }
  return [...found.values()];
}

/**
 * Sort the critical holes of one report, and list the ones rated high.
 *
 * @param {object} o
 * @param {string} o.target      the image or requirements file that was searched
 * @param {object} o.report      the scanner's JSON report
 * @param {object[]} o.accepted  the accepted holes of every target
 * @param {string} o.today       `YYYY-MM-DD`
 * @returns {{ open: object[], accepted: object[], unused: object[], high: object[] }} `unused`: acceptances of this target that
 *   match no hole any more
 */
export function judge({ target, report, accepted, today }) {
  const here = accepted.filter((a) => withoutVersion(a.target) === withoutVersion(target));
  const used = new Set();
  const verdict = { open: [], accepted: [], unused: [], high: holesOf('HIGH', report) };
  for (const hole of holesOf('CRITICAL', report)) {
    const acceptance = here.find((a) => a.id === hole.id && a.package === hole.package);
    if (acceptance) used.add(acceptance);
    if (acceptance && today <= acceptance.reviewBy) verdict.accepted.push(hole);
    else verdict.open.push(hole);
  }
  verdict.unused = here.filter((a) => !used.has(a));
  return verdict;
}

/** What is wrong with the list of accepted holes: one line for each entry with a fault. A day that has passed is no fault. */
export function acceptanceFaults(list, today) {
  const latest = Date.parse(`${today}T00:00:00Z`) + LONGEST_ACCEPTANCE_DAYS * DAY_MS;
  return list.flatMap((entry, i) => {
    const wrong = ['target', 'id', 'package'].filter((k) => !entry[k]).map((k) => `no ${k}`);
    if ((entry.reason ?? '').trim().length < SHORTEST_REASON) wrong.push('no reason that says why the hole is accepted');
    if (!isDay(entry.reviewBy)) wrong.push('reviewBy is not a day (YYYY-MM-DD)');
    else if (Date.parse(`${entry.reviewBy}T00:00:00Z`) > latest) wrong.push(`reviewBy is more than ${LONGEST_ACCEPTANCE_DAYS} days ahead`);
    return wrong.length ? [`entry ${i + 1} (${entry.id || 'no id'}): ${wrong.join('; ')}`] : [];
  });
}

/** The accepted holes this repository records. */
export function readAccepted(root = ROOT) {
  return JSON.parse(readFileSync(join(root, ACCEPTED_FILE), 'utf8'));
}

const requirementsFiles = (root) => trackedFiles(root, ['sidecars']).filter((f) => f.endsWith('/requirements.txt'));

/** Everything to search: every upstream image, the requirements file of every sidecar built here, and the server's and client's own packages. */
export function searchTargets(root) {
  return [...pinnedImages(root).upstream, ...requirementsFiles(root), ...trackedFiles(root, ['package-lock.json'])];
}

/**
 * One line that the workflow runner reads as plain text. A report's texts come from outside: a line break could start a line with
 * a command (`::`), and the runner finds its older form (`##[`) anywhere in a line.
 */
const plain = (text) => text.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').replaceAll('##[', '## [');
const say = (text) => console.log(plain(text));

const line = (h) => `${h.id}  ${h.package} ${h.installed}, fixed in ${h.fixed}  ${h.title}`.trimEnd();

function runJudge(argv) {
  const { values, stray } = readFlags(argv, ['--target', '--report']);
  const target = values['--target'];
  if (stray.length || !target || !values['--report']) throw new Error('usage: node scripts/image-holes.mjs judge --target <image or requirements file> --report <trivy json>');
  const today = new Date().toISOString().slice(0, 10);
  const accepted = readAccepted();
  const faults = acceptanceFaults(accepted, today);
  if (faults.length) throw new Error(`${ACCEPTED_FILE}: ${faults.join(' | ')}`);
  const verdict = judge({ target, report: JSON.parse(readFileSync(values['--report'], 'utf8')), accepted, today });
  say(`${target}: ${verdict.open.length} critical hole(s) with a fix open, ${verdict.accepted.length} accepted`);
  for (const h of verdict.open) say(`OPEN      ${line(h)}`);
  for (const h of verdict.accepted) say(`accepted  ${line(h)}`);
  if (verdict.high.length) {
    const names = [...new Set(verdict.high.map((h) => h.package))].sort();
    say(`warning   ${verdict.high.length} hole(s) rated high with a fix, in ${names.length} package(s) of ${target}: ${names.join(', ')}`);
  }
  for (const a of verdict.unused) say(`no longer there, take it out of ${ACCEPTED_FILE}: ${a.id} ${a.package}`);
  if (verdict.open.length) {
    say(`Raise the package or the image, or record in ${ACCEPTED_FILE} why the hole is accepted.`);
    process.exitCode = 1;
  }
}

function runTargets(argv) {
  const { values, stray } = readFlags(argv, ['--only']);
  if (stray.length) throw new Error('usage: node scripts/image-holes.mjs targets [--only <target>]');
  console.log(JSON.stringify(values['--only'] ? [values['--only']] : searchTargets(ROOT)));
}

if (isEntryPoint(import.meta.url)) {
  const [command, ...rest] = process.argv.slice(2);
  try {
    if (command === 'targets') runTargets(rest);
    else if (command === 'judge') runJudge(rest);
    else throw new Error('usage: node scripts/image-holes.mjs targets | judge');
  } catch (err) {
    console.error(plain(`image-holes: ${err.message}`));
    process.exitCode = 2;
  }
}
