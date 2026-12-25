/**
 * Which standalone test files a branch's changes reach: the ONE place local preflight asks (Q-1094, Q-1095).
 *
 * ## What it prevents
 *
 * Local preflight ran every pure standalone file and every client spec whatever the diff (a median 25.9 minutes), and none of the database
 * files, which then failed the first Full run of 3 of 19 bundles. A branch that changes one leaf module need run only the files that import
 * it; a branch that changes the harness, the dependencies or something no import names must run everything. Getting that second half wrong
 * is the failure this module exists against: an empty selection where the answer is unknown is a green preflight about nothing.
 *
 * ## The rule
 *
 * - A file is reached when it imports a changed file, directly or through any chain of relative imports (`tools/flow-checks/_import-graph.mjs`,
 *   `reachingTo`), with `server/dist/<x>.js` read as `server/src/<x>.ts` (the standalone files import the built server, premise P1) and `.mjs`
 *   helpers beside the tests as nodes of the graph (premise P3).
 * - **Everything** (the guard, inside, so no caller can drop it): a package file, a lockfile, a tsconfig, a harness file (`testing/_init/**`,
 *   `testing/_shared/**`, `scripts/preflight.mjs`, `scripts/_shared/**`), the `schema/` workspace (imported by package name, which no relative
 *   edge shows), no merge base with `origin/main`, or a changed file the graph cannot place. `why` names the file.
 * - Placed without an import edge: docs and Markdown (the text-only files and the source gates read them, and run whatever this answers), a
 *   client file (the client stage asks vitest's own `--changed`), and a file a standalone test or helper names by its path or file name (a
 *   test that reads it as text).
 * - A deleted file answers everything, because what imported it is not in the graph any more, unless it was a test of any kind (`isTestFile`):
 *   nothing imports a test, so a deleted one reaches the tests that name it and no others.
 * - **Tree readers** (Q-1100), returned apart as `readers` and run beside the reached files by the pure stage (`pureSelection`): a test that
 *   lists the tracked tree or walks a folder reads files no import names, so the import walk never selects it. bundle-429's preflight passed
 *   while its first Full run failed four such gates. A test is a reader when it, or a module it reaches by import in any directory, calls
 *   trackedSources, readTrackedSources, testFiles or testBodies, runs `git ls-files`, or walks a folder (`TREE_LISTING`, comments stripped).
 *   Limit: a reader that loads its lister by a dynamic import or spawns it by a path is not seen. The database stage keeps the reached files
 *   alone (Q-1094's owner answer "Run reached ones"); CI's Full run runs every file.
 *
 * Built-ins only, plus the graph module, the tracked-file listing and the comment stripper.
 */
import { execFileSync } from 'node:child_process';
import { posix } from 'node:path';
import { graphOf, reachingTo } from '../../tools/flow-checks/_import-graph.mjs';
import { readTrackedSources, trackedSources, isTestFile, REPO_ROOT } from '../standalone/_sources.mjs';
import { stripComments } from '../standalone/_strip-comments.mjs';

/** A changed file matching one of these answers everything: `[pattern, what it is]`. */
export const EVERYTHING_TRIGGERS = Object.freeze([
  [/(^|\/)package\.json$/, 'a package file'],
  [/(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml)$/, 'a lockfile'],
  [/(^|\/)tsconfig[^/]*\.json$/, 'a tsconfig'],
  [/(^|\/)\.(npmrc|nvmrc)$/, 'an install setting'],
  [/^testing\/_init\//, 'a test harness file'],
  [/^testing\/_shared\//, 'a test harness file'],
  [/^scripts\/preflight\.mjs$/, 'a test harness file'],
  [/^scripts\/_shared\//, 'a test harness file'],
  [/^schema\//, 'the schema workspace (imported by package name)'],
].map(Object.freeze));

/** Changed files that reach no imported test: the text-only files and the source gates read them, and those run in every preflight. */
const TEXT_ONLY = /^docs\/|\.md$/;

/** The standalone test files: the set a selection is drawn from (a test file, as `_sources.mjs` defines one, directly under testing/standalone). */
const isStandaloneTest = (f) => posix.dirname(f) === 'testing/standalone' && isTestFile(f);

/** The graph's own sources, by extension; a `.json` is a node with no imports, so a JSON import names it. */
const GRAPH_EXT = ['.ts', '.js', '.mjs', '.cjs'];
const GRAPH_DIRS = ['server', 'client/src', 'testing', 'scripts', 'tools'];

/** `server/dist/<x>.js` as the source it is built from, `server/src/<x>.ts`. */
const distToSrc = (target) => (target.startsWith('server/dist/') ? `server/src/${target.slice('server/dist/'.length).replace(/\.js$/, '.ts')}` : null);

/**
 * The import graph of `sources` (`{ file, code }`) with the dist mapping applied: `Map<file, string[]>`.
 *
 * @param {{ file: string, code: string }[]} sources
 */
export function testGraph(sources) {
  const { edges, unresolved } = graphOf(sources);
  for (const { file, target } of unresolved) {
    const src = distToSrc(target);
    if (src && edges.has(src)) edges.get(file).push(src);
  }
  return edges;
}

/**
 * A source that lists the tracked tree or walks a folder: a call of one of the shared listing helpers, `git ls-files`, or a directory walk.
 * Built fresh per use, never shared as a global regex.
 */
const TREE_LISTING = () => /\b(?:trackedSources|readTrackedSources|testFiles|testBodies|readdirSync|readdir|globSync|opendirSync)\s*\(|['"]ls-files['"]/;

/**
 * Where a lister counts: the test side. A server or client module that walks a folder reads its data or build folder, not the tracked tree,
 * and nearly every test imports the server, so a server walk would make every test a reader.
 */
const TEST_SIDE = /^(testing|tools|scripts)\//;

/**
 * A module that defines a listing helper. It is no lister by that alone: a test that imports it for `REPO_ROOT` reads no tree, and one that
 * calls the helper is found by its own call.
 */
const DEFINES_LISTER = () => /\bexport\s+(?:async\s+)?function\s+(?:trackedSources|readTrackedSources|testFiles|testBodies)\b/;

/**
 * The standalone test files that read the tracked tree (the rule in the header): each one that lists it itself or imports, through any chain,
 * a module that does. The listing modules are the seeds and `reachingTo` walks to everything that imports them, as the selection itself
 * does, so an import cycle neither loops nor hides a reader.
 *
 * @param {{ file: string, code: string }[]} sources
 * @param {Map<string, string[]>} [edges] the graph of `sources`, when the caller has built it
 * @returns {string[]} sorted
 */
export function treeReaders(sources, edges = testGraph(sources)) {
  const listers = sources
    .filter(s => TEST_SIDE.test(s.file) && edges.has(s.file))
    .filter(s => { const code = stripComments(s.code); return TREE_LISTING().test(code) && !DEFINES_LISTER().test(code); })
    .map(s => s.file);
  return [...reachingTo(edges, listers)].filter(isStandaloneTest).sort();
}

/** A string that names a server source by its path, as a client spec that reads one spells it. */
const NAMES_SERVER_SOURCE = /['"`][./]*server\/src\//;

/** A call that reads one file. */
const READS_A_FILE = /\breadFile(?:Sync)?\s*\(/;

/** The name of a client source put together at run time (`${tab}-tab.component.ts`): the text does not say which file is read. */
const BUILDS_A_SOURCE_NAME = /\$\{[^`\s/]*\}[^`\s/]*\.(?:ts|html|s?css)\b/;

const inClient = (f) => f.startsWith('client/src/');

/**
 * The client specs that read changed source as text, which no import shows to vitest's `--changed`: a branch was green here and red in the Full
 * run, twice. Each counts by what it, or a helper it imports, does:
 *
 * - `changed` holds a server source: it names a server source (the client holds its hand-written types against the server's text so).
 * - `changed` holds a file of `client/src`: it lists the tree (a rule over the whole client, "this question is asked in one module"), or it
 *   reads files and names a changed one, or builds the name of the file it reads.
 *
 * Narrow on purpose: with every spec that reads any client source the client stage took several times as long. Limits: a spec that reads
 * translations (`client/public`) is not selected by their change, and a built name is not seen when it is joined with `+` or ends in `.json`. One that reads `schema/src` needs no
 * rule here: a schema change runs everything.
 */
function clientSourceReaders(changed, sources, edges) {
  const ofServer = changed.some(f => f.startsWith('server/src/'));
  const names = changed.filter(inClient).map(f => posix.basename(f));
  if (!ofServer && names.length === 0) return [];
  const client = sources.filter(s => inClient(s.file)).map(s => ({ file: s.file, code: stripComments(s.code) }));
  const filesWhere = (holds) => client.filter(holds).map(s => s.file);
  const seeds = ofServer ? filesWhere(s => NAMES_SERVER_SOURCE.test(s.code)) : [];
  if (names.length > 0) {
    const reading = reachingTo(edges, filesWhere(s => READS_A_FILE.test(s.code)));
    seeds.push(...filesWhere(s => TREE_LISTING().test(s.code)
      || reading.has(s.file) && (BUILDS_A_SOURCE_NAME.test(s.code) || names.some(n => s.code.includes(n)))));
  }
  return [...reachingTo(edges, seeds)].filter(f => inClient(f) && isTestFile(f)).sort();
}

/**
 * The selection the pure stage runs: the reached files and the tree readers together, in one sorted list. An `everything` answer already
 * holds every file, and a branch that changed nothing selects nothing.
 *
 * @param {{ everything: boolean, files: string[], readers?: string[] }} reach a `selectReached` answer
 */
export function pureSelection(reach) {
  if (reach.everything || reach.files.length === 0 && (reach.readers ?? []).length === 0) return reach;
  return { ...reach, files: [...new Set([...reach.files, ...(reach.readers ?? [])])].sort() };
}

/** The reason a changed file answers everything, or null. */
export function everythingReason(file) {
  const hit = EVERYTHING_TRIGGERS.find(([re]) => re.test(file));
  return hit ? `${file} is ${hit[1]}` : null;
}

/**
 * The selection for `changed` over `sources`: `{ everything, why, files, near, nearest }`. `files` are the standalone test files reached (every one when
 * `everything`), sorted; `near(steps)` the ones that import a changed file within `steps` imports (a changed test file is 0 steps from itself);
 * `nearest(steps)` the same files nearest first (0 steps, then 1, then 2), which is the order a budget narrows by. A partial answer also
 * carries `readers`, the tree readers (`treeReaders`), which the pure stage adds through `pureSelection`, and `clientReaders`, which the client
 * stage runs beside vitest's `--changed`; `files` stays what imports reach.
 * Never an empty set where the answer is unknown: an unplaced file answers everything, with that file in `why`.
 *
 * @param {{ changed: string[], sources: { file: string, code: string }[], deleted?: string[] }} input
 */
export function selectReached({ changed, sources, deleted = [] }) {
  const edges = testGraph(sources);
  const tests = sources.map(s => s.file).filter(isStandaloneTest).sort();
  const near = (steps) => {
    let frontier = new Set(changed.filter(f => edges.has(f)));
    const seen = new Set(frontier);
    for (let i = 0; i < steps; i++) {
      frontier = reachingTo(edges, [...frontier], { depth: 1 });
      for (const f of frontier) seen.add(f);
    }
    return [...seen].filter(isStandaloneTest).sort();
  };
  // `near`'s files in order of distance: the changed tests themselves, then one import away, then two (what a budget narrows by).
  const nearest = (steps) => {
    const out = [];
    for (let i = 0; i <= steps; i++) for (const f of near(i)) if (!out.includes(f)) out.push(f);
    return out;
  };
  const all = (why) => ({ everything: true, why, files: tests, near, nearest });
  if (changed.length === 0) return { everything: false, why: 'no file changed', files: [], clientReaders: [], near, nearest };

  const gone = new Set(deleted);
  const entries = [];
  const placedBy = [];
  const helpers = sources.filter(s => s.file.startsWith('testing/standalone/'));
  for (const f of changed) {
    const trigger = everythingReason(f);
    if (trigger) return all(trigger);
    if (edges.has(f)) { entries.push(f); continue; }
    if (TEXT_ONLY.test(f)) { placedBy.push(f); continue; }
    if (gone.has(f) && !isTestFile(f)) return all(`${f} was deleted, and what imported it cannot be read from the graph`);
    const base = posix.basename(f);
    const mentions = helpers.filter(s => s.code.includes(f) || s.code.includes(base)).map(s => s.file);
    if (mentions.length > 0) { entries.push(...mentions); continue; }
    // No standalone test names it: a deleted test reaches nothing (nothing imports a test), and a client file is the client stage's to place.
    if (gone.has(f) || f.startsWith('client/')) { placedBy.push(f); continue; }
    return all(`${f} is in no import graph and no standalone test names it, so what it reaches is unknown`);
  }
  const files = [...reachingTo(edges, entries)].filter(isStandaloneTest).sort();
  const why = `${changed.length} changed file(s) reach ${files.length} standalone test file(s) through their imports`
    + (placedBy.length ? `; ${placedBy.length} reach none (docs, client or deleted tests)` : '');
  return { everything: false, why, files, readers: treeReaders(sources, edges), clientReaders: clientSourceReaders(changed, sources, edges), near, nearest };
}

const git = (root, args) => execFileSync('git', args, { cwd: root, maxBuffer: 64 * 1024 * 1024 }).toString('utf8');
const lines = (s) => s.split('\n').map(l => l.trim()).filter(Boolean);

/**
 * The files this branch changes against the merge base with `origin/main`, committed or not (untracked included), and the ones it deletes.
 * A renamed file is both: its old name deleted, its new one changed. Git names only the new one unless told so, and a test that reads the file by
 * its old name was then not selected. `base` null when there is no merge base (then the caller must run everything).
 */
export function changedFiles({ root = REPO_ROOT, upstream = 'origin/main' } = {}) {
  const diff = (...args) => lines(git(root, ['diff', '--name-only', '--no-renames', ...args]));
  let base;
  try { base = git(root, ['merge-base', upstream, 'HEAD']).trim(); } catch { return { base: null, changed: [], deleted: [] }; }
  const committed = diff(`${base}...HEAD`);
  const working = diff('HEAD');
  const untracked = lines(git(root, ['ls-files', '--others', '--exclude-standard']));
  const deleted = diff('--diff-filter=D', base);
  return { base, changed: [...new Set([...committed, ...working, ...untracked])].sort(), deleted };
}

/** The tracked (and untracked, not ignored) graph sources of `root`, read; JSON files as nodes with no code. */
export function graphSources(root = REPO_ROOT) {
  // No floor of its own (1): a listing that came back short leaves the changed files unplaced, and an unplaced file answers everything.
  const code = readTrackedSources(GRAPH_DIRS, { root, ext: GRAPH_EXT, untracked: true, floor: 1 }).map(s => ({ file: s.file, code: s.text }));
  let json = [];
  try { json = trackedSources(GRAPH_DIRS, { root, ext: ['.json'], untracked: true, floor: 1 }).map(file => ({ file, code: '' })); } catch { /* none: a JSON change is then unplaced, and answers everything */ }
  return [...code, ...json];
}

/**
 * The selection for the checkout at `root`: `selectReached` over its changed files and its graph, plus `base` (the merge base, which the
 * client stage hands vitest's `--changed`). No merge base answers everything.
 */
export function reachedTestFiles({ root = REPO_ROOT, upstream = 'origin/main' } = {}) {
  const { base, changed, deleted } = changedFiles({ root, upstream });
  const sources = graphSources(root);
  if (base === null) {
    const r = selectReached({ changed: [], sources });
    return { ...r, everything: true, why: `no merge base with ${upstream}`, files: sources.map(s => s.file).filter(isStandaloneTest).sort(), base, changed };
  }
  return { ...selectReached({ changed, sources, deleted }), base, changed };
}

/**
 * `runs` (the plan's batches, `{ files, ... }`) narrowed to the files `selection` reached, same batches and order, empty batches dropped; the
 * runs unchanged when the selection is everything.
 *
 * @template {{ files: string[] }} R
 * @param {R[]} runs
 * @param {{ everything: boolean, files: string[] }} selection
 * @returns {R[]}
 */
export function onlyReached(runs, selection) {
  if (selection.everything) return runs;
  const keep = new Set(selection.files);
  return runs.map(r => ({ ...r, files: r.files.filter(f => keep.has(f)) })).filter(r => r.files.length > 0);
}

/** The local database budget: the reached database files' recorded seconds may sum to this before the stage narrows them. */
export const DB_BUDGET_SECONDS = 600;

/** The steps of import a file may be from a changed file and still run when the budget narrows the set. */
export const NEAR_STEPS = 2;

/**
 * The database files to run of `reached`, by their recorded seconds (`times`, repository path to seconds; a file it does not name weighs the
 * median of the ones it does, or 60 s with none): all of them within `budget`, else the `near` ones, nearest first, for as long as their own seconds
 * fit the same `budget`, with the rest `left` to the Full run. `near` is `selectReached(...).nearest(NEAR_STEPS)`: nearest first, which is the order kept.
 *
 * @param {string[]} reached database test paths
 * @param {{ times?: Record<string, number> | null, near: string[], budget?: number }} opts
 * @returns {{ run: string[], left: string[], seconds: number, why: string }}
 */
export function boundDatabaseFiles(reached, { times, near, budget = DB_BUDGET_SECONDS }) {
  const known = reached.map(f => times?.[f]).filter(n => typeof n === 'number').sort((a, b) => a - b);
  const fallback = known.length ? known[Math.floor(known.length / 2)] : 60;
  const weight = (f) => (typeof times?.[f] === 'number' ? times[f] : fallback);
  const seconds = Math.round(reached.reduce((s, f) => s + weight(f), 0));
  if (seconds <= budget) return { run: reached, left: [], seconds, why: `${reached.length} reached database file(s), ${seconds} s recorded, within the ${budget / 60}-minute budget` };
  // Over the budget: the near files, nearest first, are summed against the same budget with the same weights, and the first one that does not
  // fit ends the run (a nearer file is never passed over for a farther one), so no path runs past the budget however many files are near.
  const reachedSet = new Set(reached);
  const run = [];
  let runSeconds = 0;
  for (const f of near) {
    if (!reachedSet.has(f) || run.includes(f)) continue;
    if (runSeconds + weight(f) > budget) break;
    run.push(f);
    runSeconds += weight(f);
  }
  const kept = new Set(run);
  const left = reached.filter(f => !kept.has(f));
  return { run, left, seconds, why: `${reached.length} reached database file(s) record ${seconds} s, over the ${budget / 60}-minute budget: the ${run.length} nearest a changed file (within ${NEAR_STEPS} imports, ${Math.round(runSeconds)} s recorded) run, ${left.length} are left to the Full run` };
}
