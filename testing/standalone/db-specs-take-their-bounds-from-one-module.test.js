/**
 * A `-db` spec takes every time bound it waits with from `testing/_shared/db-bounds.mjs`, never a number of its own (Q-961, rule A of the timing design).
 *
 * ## What it prevents
 *
 * A database shard runs four files at once on one Mongo, so a bound written for a quiet machine ends a wait that was only slow. Three reds of one bundle were
 * that, each fixed where it failed and each back in the next round: `a-write-the-bound-ended-never-lands-db.test.js` waited for hold + 2 500 ms, and a spec's
 * `sparql.timeoutMs` 4 000 refused a query with `sparql_timeout`. The module is the one place a bound grows (the shard runner sets
 * `YTHRIL_TEST_DB_BOUND_FACTOR`, at most 2); this gate is how a bound written as a literal does not appear again.
 *
 * ## The rule
 *
 * Over every tracked `-db` spec (and the helpers named in `HELPERS`), with comments blanked, no bound is a literal (`_db-bound-literals.mjs` says which spellings):
 *
 * 1. A file that holds one is named in the allow file, and a file the allow file names holds one: the list can only shrink. A file that imports the module holds none.
 * 2. A literal that is the thing under test, not a wait, ends its line in `// literal-bound: <reason>`.
 * 3. The module's factor is 1 when unset, at most 2, and a value outside that throws; the shard runner gives its files the maximum.
 *
 * Every spelling has a planted source the detector must flag (the positive control), and a source taking its bounds from the module it must not.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT, trackedSources } from './_sources.mjs';
import { blankComments } from './_strip-comments.mjs';
import { literalBounds } from './_db-bound-literals.mjs';
import { BOUND_FACTOR_ENV, BOUND_FACTOR_MAX, SHARD_BOUND_FACTOR, boundFactor, bound, runsBesideOtherFiles } from '../_shared/db-bounds.mjs';

/** Helpers a `-db` spec waits through, scanned beside the specs. */
const HELPERS = ['testing/standalone/_write-landing-experiment.mjs'];
const ALLOW = JSON.parse(readFileSync(new URL('./db-specs-take-their-bounds-from-one-module.allow.json', import.meta.url), 'utf8'));
const MODULE_IMPORT = /from\s+'\.\.\/_shared\/db-bounds\.mjs'/;

const scanned = [...trackedSources(['testing/standalone'], { ext: ['.js', '.mjs'], floor: 500 }).filter(f => f.endsWith('-db.test.js')), ...HELPERS];
const read = (file) => readFileSync(join(REPO_ROOT, file), 'utf8');

describe('a -db spec takes its bounds from one module', () => {
  it('the scan reads the -db specs (a floor, so an empty listing is not a pass)', () => {
    assert.ok(scanned.length > 500, `${scanned.length} -db files scanned`);
  });

  it('a file holds a literal bound only while the allow file names it, and the allow file names only files that hold one', () => {
    const holding = scanned.filter(f => literalBounds(read(f)).found.length > 0);
    const allowed = new Set(ALLOW.files);
    const unlisted = holding.filter(f => !allowed.has(f));
    assert.deepEqual(unlisted, [], `these files write a time bound as a number: take it from testing/_shared/db-bounds.mjs (DB_BOUNDS or bound(...)), or end the line in "// literal-bound: <reason>" when the number is what the spec asserts:\n${unlisted.map(f => `${f}: ${literalBounds(read(f)).found.map(b => `line ${b.line} ${b.text}`).join('; ')}`).join('\n')}`);
    const stale = ALLOW.files.filter(f => !holding.includes(f));
    assert.deepEqual(stale, [], 'these files no longer hold a literal bound (or are gone): remove them from the allow file, which only shrinks');
  });

  it('a file that imports the module holds no literal bound', () => {
    const mixed = scanned.filter(f => MODULE_IMPORT.test(read(f)) && literalBounds(read(f)).found.length > 0);
    assert.deepEqual(mixed, [], 'a file that takes some bounds from the module takes all of them');
  });

  it('every spelling of a literal bound is read (positive control), and the module\'s names are not', () => {
    const planted = {
      'a raceDeadline bound': 'await raceDeadline(work, 30_000, \'race timeout: x\', () => 1);',
      'a raceDeadline bound after a call': 'await raceDeadline(f(a, b), 5000, \'race timeout: x\');',
      'a waitFor timeout': 'await waitFor(async () => ok(), 15_000, 50);',
      'a waitForValue timeout': 'await waitForValue(async () => v(), 60_000, 50, () => \'x\');',
      'a sparql timeout': 'setSparql(sp.d, { timeoutMs: 4_000 });',
      'a bound constant': 'const ACK_WAIT_MS = 30_000;',
      'a bound constant of the write-landing kind': 'let CAP_MS = 2500;',
    };
    for (const [what, src] of Object.entries(planted)) assert.equal(literalBounds(src).found.length, 1, `${what} is flagged: ${src}`);
    const clean = [
      'await raceDeadline(work, DB_BOUNDS.barrierReached, \'race timeout: x\');',
      'await waitFor(async () => ok(), bound(15_000), 50);',
      'setSparql(sp.d, { timeoutMs: DB_BOUNDS.shortQueryTimeout });',
      'const ACK_WAIT_MS = DB_BOUNDS.ackWait;',
      'const PERIOD_MS = 200;',
      '// await waitFor(async () => ok(), 15_000);',
    ].join('\n');
    assert.deepEqual(literalBounds(clean).found, [], 'names from the module, paces, and a comment are not bounds');
    const marked = 'setSparql(sp.d, { timeoutMs: 1_000 }); // literal-bound: the spec asserts the wait ends by this deadline';
    assert.equal(literalBounds(marked).found.length, 0, 'a marked literal is the thing under test');
    assert.equal(literalBounds(marked).marked, 1);
    assert.equal(literalBounds('setSparql(sp.d, { timeoutMs: 1_000 }); // literal-bound: short').found.length, 1, 'a marker without a reason does not count');
  });

  it('the factor is 1 unset, at most 2, and a value outside that throws', () => {
    assert.equal(boundFactor({}), 1);
    assert.equal(boundFactor({ [BOUND_FACTOR_ENV]: '' }), 1);
    assert.equal(boundFactor({ [BOUND_FACTOR_ENV]: '1.5' }), 1.5);
    assert.equal(boundFactor({ [BOUND_FACTOR_ENV]: String(BOUND_FACTOR_MAX) }), BOUND_FACTOR_MAX);
    for (const bad of ['3', '0.5', 'two', 'NaN', '-1']) assert.throws(() => boundFactor({ [BOUND_FACTOR_ENV]: bad }), new RegExp(BOUND_FACTOR_ENV), `${bad} is refused`);
    assert.equal(bound(1_000, {}), 1_000);
    assert.equal(bound(1_000, { [BOUND_FACTOR_ENV]: '2' }), 2_000);
    assert.equal(bound(1_001, { [BOUND_FACTOR_ENV]: '1.5' }), 1_502, 'rounded up to a millisecond');
    assert.equal(runsBesideOtherFiles({}), false);
    assert.equal(runsBesideOtherFiles({ [BOUND_FACTOR_ENV]: '2' }), true);
  });

  it('the shard runner gives its -db files the factor, and the module is the one place that names the variable', () => {
    const runner = blankComments(read('testing/_init/run-standalone.mjs'));
    assert.match(runner, /\[BOUND_FACTOR_ENV\]\s*:\s*String\(SHARD_BOUND_FACTOR\)/, 'run-standalone.mjs sets the factor in the environment of a -db unit');
    assert.doesNotMatch(runner, /YTHRIL_TEST_DB_BOUND_FACTOR/, 'the runner names the variable through the module');
    assert.equal(SHARD_BOUND_FACTOR, BOUND_FACTOR_MAX, 'a shard runs its files at the most a bound may grow');
  });
});
