/**
 * On a processor without AVX2 a local run leaves out, by name, the database tests that make the database run JavaScript (`Q-1178`).
 *
 * ## What it prevents
 *
 * Without AVX2 one such query ends the whole test database, and every test file after it fails with it. A full check picks database files near the
 * change, so it could pick one of those files and fail for a reason that has nothing to do with the change. A list kept by hand missed the files that
 * reach such a query through a shared helper.
 *
 * ## Cases
 *
 *  - which files: the operator as a key, in the test itself or in a helper it reaches through any chain; prose, a quoted name, a server module that
 *    refuses the operators, and a test that imports only the other write faults do not count;
 *  - where: only a processor known to lack AVX2 leaves files out; one that has it, and one that does not say, runs all and builds no import graph;
 *  - on GitHub nothing is left out: a runner without AVX2 is an error that names the files;
 *  - the real tree: the files that reach the stalled read through the scanners' shared helper are found, and few others are named;
 *  - both runners: the files are left out before the plan that picks or spreads the rest, and the run's last words name them.
 *
 * Run: node --test testing/standalone/a-database-that-cannot-run-javascript-is-never-sent-any.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { serverSideJsTests, runsServerSideJs, leaveOutHere, leftOutNote } from '../_shared/server-side-js.mjs';
import { graphSources, testGraph } from '../_shared/reached-test-files.mjs';
import { REPO_ROOT } from './_sources.mjs';
import { stripComments } from './_strip-comments.mjs';

const T = 'testing/standalone';
const S = (file, code) => ({ file, code });
const OLD = 'processor\t: 0\nflags\t\t: fpu sse4_2 avx\n';
const NEW = 'processor\t: 0\nflags\t\t: fpu sse4_2 avx avx2\n';
const ARM = 'processor\t: 0\nFeatures\t: fp asimd\n';

const TREE = [
  S(`${T}/_stall.mjs`, "export const stall = () => [{ $match: { $expr: { $function: { body: 'x', args: [], lang: 'js' } } } }];"),
  S(`${T}/_scanner.mjs`, "import { stall } from './_stall.mjs';\nexport const scan = () => stall();"),
  S(`${T}/_faults.mjs`, 'export const lock = () => 1;'),
  S('server/src/brain/filter-sanitizer.ts', "export const REFUSED = { $where: 1, '$function': 1 };"),
  S(`${T}/writes-where-db.test.js`, "find({ $where: 'sleep(300) || true' });"),
  S(`${T}/quotes-the-key-db.test.js`, "find({ '$where': 'true' });"),
  S(`${T}/uses-the-stall-db.test.js`, "import { stall } from './_stall.mjs';"),
  S(`${T}/through-a-helper-db.test.js`, "import { scan } from './_scanner.mjs';"),
  S(`${T}/only-a-lock-db.test.js`, "import { lock } from './_faults.mjs';"),
  S(`${T}/prose-db.test.js`, "/** never `$function: {}` here */\n// { $where: 'x' }\nconst refused = ['$where', '$function'];"),
  S(`${T}/imports-the-server-db.test.js`, "import { REFUSED } from '../../server/dist/brain/filter-sanitizer.js';"),
];
const DB = TREE.map(s => s.file).filter(f => f.endsWith('-db.test.js'));
const SENDERS = ['writes-where', 'quotes-the-key', 'uses-the-stall', 'through-a-helper'].map(n => `${T}/${n}-db.test.js`);
const treeOf = (sources) => () => ({ sources, edges: testGraph(sources) });
const noGraph = () => { throw new Error('the import graph was built although nothing can be left out'); };

describe('which database tests make the database run JavaScript', () => {
  it('the test that writes the operator, and every test that reaches a helper that does', () => {
    assert.deepEqual(serverSideJsTests(DB, treeOf(TREE)()), SENDERS);
  });

  it('in the real tree the scanners\' tests are found through their shared helper', () => {
    const sources = graphSources();
    const db = sources.map(s => s.file).filter(f => f.startsWith(`${T}/`) && f.endsWith('-db.test.js'));
    const found = serverSideJsTests(db, treeOf(sources)());
    for (const scanner of ['contradiction', 'dupe']) {
      const file = `${T}/a-failing-space-does-not-stop-the-${scanner}-scanner-db.test.js`;
      assert.ok(found.includes(file), `${file} stalls a read through _scanner-isolation.mjs and was not found`);
    }
    // A helper that also holds other faults would make every importer a user: most database tests would be named, and none would run here.
    assert.ok(found.length < db.length / 10, `${found.length} of ${db.length} database tests are named: a helper of many uses sends JavaScript, move that part into a module of its own`);
  });
});

describe('whether a processor runs them', () => {
  for (const [name, cpuinfo, answer] of [['without avx2', OLD, false], ['with avx2', NEW, true], ['ARM, no flags line', ARM, null], ['no cpuinfo at all', null, null]]) {
    it(`${name}: ${answer}`, () => assert.equal(runsServerSideJs(cpuinfo), answer));
  }
});

describe('what a run leaves out', () => {
  it('without AVX2: exactly those files, and every other one runs, in its order', () => {
    const { run, leftOut } = leaveOutHere(DB, { treeOf: treeOf(TREE), cpuinfo: OLD, env: {} });
    assert.deepEqual(leftOut, SENDERS);
    assert.deepEqual(run, DB.filter(f => !SENDERS.includes(f)));
  });

  it('the local container sets CI and still leaves them out: only GitHub is GitHub', () => {
    assert.deepEqual(leaveOutHere(DB, { treeOf: treeOf(TREE), cpuinfo: OLD, env: { CI: 'true' } }).leftOut, SENDERS);
  });

  for (const [name, cpuinfo] of [['with AVX2', NEW], ['on a processor that does not say', ARM], ['without cpuinfo', null]]) {
    it(`${name}: nothing, and no import graph is built`, () => {
      assert.deepEqual(leaveOutHere(DB, { treeOf: noGraph, cpuinfo, env: {} }), { run: DB, leftOut: [] });
    });
  }

  it('on GitHub a runner without AVX2 is an error that names the files', () => {
    assert.throws(() => leaveOutHere(DB, { treeOf: treeOf(TREE), cpuinfo: OLD, env: { GITHUB_ACTIONS: 'true', CI: 'true' } }),
      (e) => SENDERS.every(f => e.message.includes(f)) && /AVX2/.test(e.message));
  });

  it('on GitHub a run that holds none of them goes on', () => {
    const others = DB.filter(f => !SENDERS.includes(f));
    assert.deepEqual(leaveOutHere(others, { treeOf: treeOf(TREE), cpuinfo: OLD, env: { GITHUB_ACTIONS: 'true' } }), { run: others, leftOut: [] });
  });
});

describe('both runners leave the files out before they plan, and say so at the end', () => {
  // `after`: the call that picks or spreads the database files; `last`: the text the run ends a green run with.
  for (const [file, after, last] of [
    ['scripts/preflight.mjs', 'boundDatabaseFiles(', 'Preflight PASSED.'],
    ['testing/_init/run-standalone.mjs', 'dbFilesThisProcessRuns(', 'standalone finished in'],
  ]) {
    it(file, () => {
      const code = stripComments(readFileSync(join(REPO_ROOT, file), 'utf8'));
      const asked = code.indexOf('leaveOutHere(');
      assert.ok(asked > 0, `${file} does not ask which files this processor's database cannot run`);
      assert.ok(asked < code.indexOf(after), `${file} asks only after ${after}...): a file that cannot run would take the place of one that can`);
      const said = code.lastIndexOf('leftOutNote(');
      assert.ok(said > 0, `${file} never names the files it left out`);
      assert.ok(code.includes(last), `${file} no longer ends with "${last}"`);
      assert.ok(Math.abs(said - code.indexOf(last)) < 600, `${file} names the files it left out far from its verdict, where a green run hides them`);
    });
  }
});

describe('what the verdict says', () => {
  it('names every file left out and why, and nothing when none was', () => {
    const note = leftOutNote(SENDERS);
    for (const f of SENDERS) assert.ok(note.includes(f.split('/').pop()), `${f} is not named: ${note}`);
    assert.match(note, /not run here/i);
    assert.match(note, /AVX2/);
    assert.equal(leftOutNote([]), '');
  });
});
