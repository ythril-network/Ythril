/**
 * Which database test files make the database run JavaScript, and whether this processor lets it: the ONE place both runners ask.
 *
 * ## What it prevents
 *
 * The JavaScript engine of the test database needs a processor with AVX2. Without it one query with `$function` or `$where` ends the whole
 * database, and every test file after it fails with it, so a check failed for a reason that had nothing to do with the change. A list of
 * those files kept by hand missed the ones that reach such a query through a shared helper.
 *
 * ## The rule
 *
 * - A file runs JavaScript in the database when it, or a test helper it reaches through any chain of imports, writes one of the operators as a
 *   KEY (`$function:`). Prose, a quoted name and a server module that refuses the operators do not count. So a helper that sends such a query
 *   stands in a module of its own: every importer of that module counts as a user of it.
 * - The processor cannot run them when `/proc/cpuinfo` has a `flags` line without `avx2`. No such file or line (Windows, ARM): not known, and
 *   nothing is left out.
 * - On GitHub nothing is ever left out: a runner there without AVX2 THROWS, naming the files, because no later run would make up for them.
 *
 * Limits: a helper loaded by a computed path is not seen, and a database on another machine is judged by this one's processor.
 */
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { reachingTo } from '../../tools/flow-checks/_import-graph.mjs';
import { stripComments } from '../standalone/_strip-comments.mjs';
import { graphSources, testGraph } from './reached-test-files.mjs';
import { ciSignal } from './running-under-ci.mjs';

/** An operator that makes the database run JavaScript, written as an object key. */
const OPERATOR_KEY = /\$(?:where|function|accumulator)['"]?\s*:/;

/**
 * The files of `tests` that make the database run JavaScript, in the order given.
 *
 * @param {string[]} tests repository paths of database test files
 * @param {{ sources: { file: string, code: string }[], edges: Map<string, string[]> }} tree the sources and their import graph (`testGraph`)
 */
export function serverSideJsTests(tests, { sources, edges }) {
  const senders = sources.filter(s => s.file.startsWith('testing/') && OPERATOR_KEY.test(stripComments(s.code))).map(s => s.file);
  const users = new Set([...senders, ...reachingTo(edges, senders)]);
  return tests.filter(f => users.has(f));
}

/** Whether the processor `cpuinfo` describes runs the database's JavaScript: true, false, or null when the text does not say. */
export function runsServerSideJs(cpuinfo) {
  const flags = /^flags\s*:\s*(.*)$/m.exec(cpuinfo ?? '')?.[1];
  return flags === undefined ? null : flags.split(/\s+/).includes('avx2');
}

/** `/proc/cpuinfo`, or null where there is none. */
function readCpuinfo() {
  try { return readFileSync('/proc/cpuinfo', 'utf8'); } catch { return null; }
}

/** The sources of the checkout this process runs in, and their import graph. */
function checkoutTree() {
  const sources = graphSources(process.cwd());
  return { sources, edges: testGraph(sources) };
}

/**
 * `tests` without the files this processor's database cannot run: `{ run, leftOut }`. `treeOf` is called only where the processor cannot, so a
 * machine that can pays nothing for the graph.
 *
 * @param {string[]} tests repository paths of database test files
 * @param {{ treeOf?: () => { sources: { file: string, code: string }[], edges: Map<string, string[]> }, cpuinfo?: string | null, env?: NodeJS.ProcessEnv }} [o]
 *   `treeOf` is the checkout the process runs in unless a test hands in another
 */
export function leaveOutHere(tests, { treeOf = checkoutTree, cpuinfo = readCpuinfo(), env = process.env } = {}) {
  if (runsServerSideJs(cpuinfo) !== false) return { run: tests, leftOut: [] };
  const leftOut = serverSideJsTests(tests, treeOf());
  if (leftOut.length > 0 && ciSignal(env) === 'GITHUB_ACTIONS') {
    throw new Error(`this runner's processor has no AVX2, so its database cannot run JavaScript, and ${leftOut.length} test file(s) need that: ${leftOut.join(', ')}`);
  }
  const gone = new Set(leftOut);
  return { run: tests.filter(f => !gone.has(f)), leftOut };
}

/** The sentence a run's verdict adds for the files it left out, or '' when it left out none: a pass must never read as "all ran". */
export function leftOutNote(leftOut) {
  if (leftOut.length === 0) return '';
  return `NOT RUN HERE, only on GitHub (this processor has no AVX2, so the database cannot run their JavaScript): ${leftOut.map(f => posix.basename(f)).join(', ')}`;
}
