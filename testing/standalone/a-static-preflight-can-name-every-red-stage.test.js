/**
 * `npm run preflight:static -- --keep-going` runs every static stage even after a red one, and ends with one list of every red stage and
 * its first failure line. Without the argument a run still ends at its first red stage.
 *
 * ## The defect this refuses
 *
 * A build slice reads the static preflight for "what is still red". The run ended at the first red stage, so each round showed one more
 * red gate and the slice paid a round for each of them.
 *
 * ## What it asserts
 *
 * - The runner (`createStageRunner`) with `keepGoing` never stops, and each stage keeps the outcome it caused itself: a green stage after a
 *   red one is `passed`. A stage that ran after a build it needs had failed is named by `stagesOnFailedBuild`, since what it read can be an
 *   older build.
 * - End to end, the REAL `scripts/preflight.mjs` in a scratch folder with two planted red stages: with the argument both are named in one
 *   run, each with the first failure line it printed; the exit status is 1 and the verdict says it is not a push pass. Without it only the
 *   first is named and the second never starts. A reader slower than the output still gets the whole verdict.
 * - A stage that ran on a failed build is recorded as not run and its test results are not recorded: they would move the failure rates.
 * - A scratch folder that cannot be used ends a `--keep-going` run before its first stage, with the reason; a plain run never asks for one.
 * - The argument means nothing without `--static`, and a misspelt one is refused: exit 2, and no stage starts.
 * - The first failure line is found in what each kind of stage prints (`firstFailureLine`, over literal output), and a child's whole output is
 *   held however it exits (`createStageOutput`): a child that calls `process.exit` loses what a pipe has not taken yet, a file loses nothing.
 *
 * Run: node --test testing/standalone/a-static-preflight-can-name-every-red-stage.test.js
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from './_sources.mjs';
import { scratchRoot as scratchRootOf } from '../../scripts/_shared/scratch-root.mjs';
import { testChildEnv } from '../_shared/test-child-env.mjs';
import { importOrFail } from '../_shared/import-or-fail.mjs';
import { plantPreflightTree } from '../_shared/planted-preflight-tree.mjs';
import { jsonlFor } from '../_shared/test-times-harness.mjs';

const PREFLIGHT = join(REPO_ROOT, 'scripts/preflight.mjs');
const stagesModule = () => importOrFail('scripts/_shared/preflight-stages.mjs', 'the runner that goes on past a red stage');
const outputModule = () => importOrFail('scripts/_shared/stage-output.mjs', 'the held output of a stage and its first failure line');

/** A new folder under the project's scratch root, removed after `use`. */
async function inScratch(use) {
  const root = scratchRootOf();
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(join(root, 'preflight-keep-going-'));
  try { return await use(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

describe('the runner goes on past a red stage when it is told to', () => {
  const STAGES = [
    { name: 'cheap', kind: 'source' },
    { name: 'red-one', kind: 'source' },
    { name: 'build', kind: 'build' },
    { name: 'reads-build', kind: 'build', needs: ['build'] },
    { name: 'suite', kind: 'test' },
  ];

  async function drive(red, options) {
    const { createStageRunner } = await stagesModule();
    const failures = [];
    let stops = 0;
    const stopped = new Error('stopped');
    const runner = createStageRunner({ stages: STAGES, failures, isStatic: true, onStop: () => { stops++; throw stopped; }, ...options });
    try {
      for (const s of STAGES) {
        runner.begin(s.name);
        if (red.includes(s.name)) failures.push({ name: s.name, why: 'planted' });
      }
      runner.end();
    } catch (e) { if (e !== stopped) throw e; }
    const timings = runner.timings();
    return { stops, timings, outcomes: Object.fromEntries(timings.map(t => [t.name, t.outcome])) };
  }

  it('with keepGoing every stage runs, nothing stops the run, and each stage has the outcome it caused itself', async () => {
    const { stops, outcomes } = await drive(['red-one', 'suite'], { keepGoing: true });
    assert.equal(stops, 0, 'the run was stopped at a red stage');
    assert.deepEqual(outcomes, { cheap: 'passed', 'red-one': 'failed', build: 'passed', 'reads-build': 'passed', suite: 'failed' });
  });

  it('names a stage that ran after a build it needs had failed, green or red, and no other stage', async () => {
    const { stagesOnFailedBuild } = await stagesModule();
    assert.equal(typeof stagesOnFailedBuild, 'function', 'preflight-stages.mjs does not say which stages ran on a failed build');
    const failedBuild = await drive(['build'], { keepGoing: true });
    assert.deepEqual(stagesOnFailedBuild(STAGES, failedBuild.timings), [{ name: 'reads-build', builds: ['build'] }]);
    const otherRed = await drive(['red-one'], { keepGoing: true });
    assert.deepEqual(stagesOnFailedBuild(STAGES, otherRed.timings), []);
  });
});

describe('the real preflight (end to end, in a scratch folder)', () => {
  /** Runs preflight.mjs with `args` over a tree whose CHANGELOG gate, CI-reach gate and server build are red; the todo gate and the build leave a file when they start. */
  const planted = (args, envOf = () => ({})) => inScratch((dir) => {
    // The planted gate leaves a test result as well, the way a test stage of this run does.
    const results = jsonlFor({
      suite: 'preflight', batch: 'pure-1', scope: 'static', startedAt: new Date().toISOString(), endedAt: new Date(Date.now() + 5).toISOString(),
      files: [{ file: 'testing/standalone/planted.test.js', ms: 4, tests: [{ name: 'a planted test', status: 'fail', message: 'planted', ms: 3 }] }],
    });
    plantPreflightTree(dir, {
      changelog: 1, unrunTests: 1,
      unrunBody: `import { mkdirSync, writeFileSync } from 'node:fs'; mkdirSync('test-results', { recursive: true }); writeFileSync('test-results/preflight-pure-1.jsonl', ${JSON.stringify(results)});`,
    });
    writeFileSync(join(dir, 'scripts/touch.mjs'), "import { writeFileSync } from 'node:fs'; writeFileSync(process.argv[2], ''); process.exit(Number(process.argv[3] ?? 0));\n");
    writeFileSync(join(dir, 'package.json'), JSON.stringify({
      name: 'planted', private: true, type: 'module',
      scripts: { 'todo:check': 'node scripts/touch.mjs ran-todo-check', 'build:server': 'node scripts/touch.mjs ran-build-server 1' },
    }));
    const base = { ...process.env };
    delete base.RUNNER_HEAD;
    const r = spawnSync(process.execPath, [PREFLIGHT, ...args], { cwd: dir, encoding: 'utf8', env: testChildEnv(envOf(dir), base), timeout: 90_000 });
    const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
    const spool = join(dir, 'test-results/unrecorded');
    return {
      status: r.status, out,
      records: existsSync(spool) ? readdirSync(spool).filter(f => f.endsWith('.json')).map(f => JSON.parse(readFileSync(join(spool, f), 'utf8'))) : [],
      // The verdict is what follows the last ruler: a stage's own output above it may name a stage too.
      verdict: out.slice(Math.max(0, out.lastIndexOf('='.repeat(76)))),
      ranTodo: existsSync(join(dir, 'ran-todo-check')), ranBuild: existsSync(join(dir, 'ran-build-server')),
      ranAny: /── /.test(out),
    };
  });

  describe('with --static --keep-going', () => {
    let r;
    before(async () => { r = await planted(['--static', '--keep-going']); });

    it('names both red stages in one run, each with its first failure line, and is no push pass', () => {
      assert.equal(r.status, 1, r.out.slice(-2000));
      assert.match(r.verdict, /check-changelog\n[^\n]+\n\s+first failure line: planted: no \[Unreleased\] line\n/, `the first red stage is not named with its line:\n${r.verdict}`);
      assert.match(r.verdict, /unrun-tests\n[^\n]+\n\s+first failure line: planted: a test no job selects\n/, `the second red stage is not named with its line:\n${r.verdict}`);
      assert.match(r.verdict, /not a push pass/i, 'the verdict does not say it is not a push pass');
      assert.doesNotMatch(r.out, /Not run/, 'a stage was left out');
      assert.ok(r.ranTodo && r.ranBuild, 'a stage after the first red one did not start');
    });

    it('lists no green stage, lists no stage twice, and counts what it lists', () => {
      const listed = [...r.verdict.matchAll(/^ {2}(\S[^\n]*)\n {6}\S/gm)].map(m => m[1]);
      assert.ok(listed.includes('check-changelog') && listed.includes('unrun-tests'), r.verdict);
      assert.equal(listed.includes('todo:check'), false, 'a green stage is listed as red');
      assert.equal(new Set(listed).size, listed.length, 'a stage is listed twice');
      assert.match(r.verdict, new RegExp(`STATIC FAILED — ${listed.length} gate\\(s\\)`), r.verdict);
    });

    it('names a stage that needs the failed server build as one whose result can come from an older build', () => {
      const line = r.verdict.split('\n').find(l => /older build/i.test(l)) ?? '';
      assert.match(line, /build:server/, `no line names the failed build:\n${r.verdict}`);
      assert.match(line, /surface-matrix-audit/, line);
      assert.doesNotMatch(line, /typecheck:client/, 'a stage that does not read the server build is named');
    });

    it('records such a stage as not run, so its result moves no failure rate, and every other stage with its own outcome', () => {
      const run = r.records.find(p => p.type === 'Preflight-Run');
      assert.ok(run, `no stage record was spooled:\n${r.out.slice(-1000)}`);
      const outcomes = Object.fromEntries(JSON.parse(run.properties.stages).map(s => [s.name, s.outcome]));
      assert.equal(outcomes['build:server'], 'failed');
      assert.equal(outcomes['check-changelog'], 'failed');
      assert.equal(outcomes['unrun-tests'], 'failed');
      assert.equal(outcomes['todo:check'], 'passed');
      assert.equal(outcomes['surface-matrix-audit'], 'not-run');
      assert.equal(outcomes['test:standalone (offline subset)'], 'not-run');
    });

    it('records no test result when the suite ran on a failed build, and says why', () => {
      assert.deepEqual(r.records.filter(p => p.type === 'Test-Run'), [], 'a test that failed on an older build would read as flaky on this commit');
      assert.match(r.out, /test results not recorded: [^\n]*build:server/);
    });
  });

  it('with a scratch folder it cannot use, --keep-going says so and starts no stage; a plain run does not need the folder', async () => {
    const unusable = await planted(['--static', '--keep-going'], (dir) => ({ YTHRIL_TEMP_ROOT: join(dir, 'package.json') }));
    assert.equal(unusable.status, 2, unusable.out.slice(-1000));
    assert.match(unusable.out, /--keep-going[^\n]*package\.json/);
    assert.equal(unusable.ranAny, false, 'a stage started, and would have been called red for want of a folder');
    const plain = await planted(['--static'], () => ({ YTHRIL_TEMP_ROOT: 'not/absolute' }));
    assert.equal(plain.status, 1, plain.out.slice(-1000));
    assert.match(plain.verdict, /^ {2}check-changelog$/m, 'a run that holds nothing failed on the scratch folder');
  });

  it('gives a reader slower than its output the whole verdict before it exits', () => inScratch(async (dir) => {
    plantPreflightTree(dir, { unrunTests: 1, unrunBody: "process.stdout.write('x'.repeat(3e6) + '\\n');" });
    const child = spawn(process.execPath, [PREFLIGHT, '--static', '--keep-going'], { cwd: dir, env: testChildEnv(), stdio: ['ignore', 'pipe', 'ignore'], timeout: 90_000 });
    const chunks = [];
    const closed = new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
    // Nothing is read until the run has ended, or has had the time to end: one that exits with its output unwritten loses it here.
    await Promise.race([new Promise(resolve => { child.once('exit', resolve); }), delay(10_000, undefined, { ref: false })]);
    child.stdout.on('data', c => chunks.push(c));
    assert.equal(await closed, 1);
    const out = Buffer.concat(chunks).toString('utf8');
    assert.match(out.slice(out.lastIndexOf('='.repeat(76))), /unrun-tests\n[^\n]+\n\s+first failure line: [\s\S]*Fix before pushing\./, `the verdict was lost; the last that arrived: ${out.slice(-200)}`);
  }));

  it('with --static alone only the first red stage is named, and the later ones never start', async () => {
    const r = await planted(['--static']);
    assert.equal(r.status, 1, r.out.slice(-2000));
    assert.match(r.verdict, /STATIC FAILED — 1 gate\(s\)/);
    assert.match(r.verdict, /^ {2}check-changelog$/m);
    assert.doesNotMatch(r.verdict, /^ {2}unrun-tests$/m);
    assert.match(r.verdict, /Not run[^\n]*unrun-tests/);
    assert.equal(r.ranTodo || r.ranBuild, false, 'a stage after the first red one started');
  });

  for (const [args, says] of [[['--keep-going'], /--keep-going needs --static/], [['--static', '--kep-going'], /unknown argument[^\n]*--kep-going[^\n]*--keep-going/]]) {
    it(`refuses ${args.join(' ')}: exit 2, says why, starts no stage`, async () => {
      const r = await planted(args);
      assert.equal(r.status, 2, r.out.slice(-1000));
      assert.match(r.out, says);
      assert.equal(r.ranAny, false, 'a stage started');
    });
  }
});

describe('the first failure line of what a stage printed', () => {
  const ESC = String.fromCharCode(27);
  const CASES = [
    ['TAP: the failed test, not the suite that reports it', 'TAP version 13\n# Subtest: a\n    ok 1 - fine\n    not ok 2 - refuses a stale base\n      ---\nnot ok 1 - a\n', 'not ok 2 - refuses a stale base'],
    ['TAP: a failed test marked TODO is no failure', 'not ok 1 - later # TODO\nnot ok 2 - now\n', 'not ok 2 - now'],
    ['a passing test that logs an error does not hide the failed one', '# Error: logged on purpose\nok 1 - a\nnot ok 2 - b\n', 'not ok 2 - b'],
    ['the spec reporter', '▶ a\n  ✔ fine (1ms)\n  ✖ refuses (2ms)\n▶ a (3ms)\n', '✖ refuses (2ms)'],
    ['the TypeScript compiler, after npm\'s banner', '\n> server@1.0.0 build\n> tsc -p .\n\nsrc/a.ts(3,7): error TS2322: Type A is not B.\n', 'src/a.ts(3,7): error TS2322: Type A is not B.'],
    ['the Angular compiler, in colour', `${ESC}[96mclient/src/a.ts${ESC}[0m:1:2 - ${ESC}[91merror${ESC}[0m NG8113: unused import\n`, 'client/src/a.ts:1:2 - error NG8113: unused import'],
    ['markdown lint, after its own headings', '> markdownlint-cli2 "docs/**/*.md"\n\nmarkdownlint-cli2 v0.23.1\nFinding: docs/**/*.md\nSummary: 1 error(s)\ndocs/a.md:12:3 error MD009/no-trailing-spaces Trailing spaces\n', 'docs/a.md:12:3 error MD009/no-trailing-spaces Trailing spaces'],
    ['a script that says FAILED after what it counted', 'routes: 4\nAUDIT FAILED — 1 problem(s):\n  · x\n', 'AUDIT FAILED — 1 problem(s):'],
    ['no known mark: the first line that is no npm banner', '\n> todo:check\n> node x\n\n  3 rows point nowhere  \nmore\n', '3 rows point nowhere'],
    ['a test unit ended at its time bound, with no failed test', 'TAP version 13\nok 1 - logs FAILED on purpose\ntext-1 ended at its time bound (900000 ms): testing/standalone/a.test.js\n', 'text-1 ended at its time bound (900000 ms): testing/standalone/a.test.js'],
    ['a test unit that never started', 'pure-3 did not start: spawn E2BIG\n', 'pure-3 did not start: spawn E2BIG'],
    ['nothing printed', '', ''],
    ['only a banner', '\n> a\n> b\n', ''],
  ];
  for (const [name, text, expected] of CASES) {
    it(name, async () => {
      const { firstFailureLine } = await outputModule();
      assert.equal(firstFailureLine(text), expected);
      assert.equal(firstFailureLine(text.replaceAll('\n', '\r\n')), expected, 'with CRLF line ends');
    });
  }

  it('cuts a very long line, so the list stays readable', async () => {
    const { firstFailureLine } = await outputModule();
    const line = firstFailureLine(`Error: ${'x'.repeat(5_000)}`);
    assert.ok(line.startsWith('Error: xxx') && line.length < 400, `${line.length} characters`);
  });
});

describe('the held output of a stage', () => {
  const LAST = 'the last line';
  /** Writes 3 MB and ends with process.exit: through a pipe the tail is lost. */
  const LOUD = `process.stdout.write('x'.repeat(3e6) + '\\n'); console.error('on stderr'); console.log('${LAST}'); process.exit(3);`;

  it('holds everything a child wrote, both streams in order, and leaves no file behind', () => inScratch(async (dir) => {
    const { createStageOutput } = await outputModule();
    const shown = [];
    const output = createStageOutput({ hold: true, root: dir, show: (chunk) => shown.push(String(chunk)) });
    assert.throws(() => execFileSync(process.execPath, ['-e', LOUD], { stdio: output.stdio(), env: testChildEnv() }));
    const text = output.take();
    assert.equal(text.length, 3e6 + 1 + 'on stderr\n'.length + LAST.length + 1);
    assert.ok(text.endsWith(`on stderr\n${LAST}\n`), text.slice(-60));
    assert.ok(shown.join('') === text, 'what the child wrote was not shown whole, once');
    assert.equal(output.take(), '', 'one stage\'s output was given to the next');
    assert.deepEqual(readdirSync(dir), [], 'a held file was left behind');
  }));

  it('has no file name while a stage runs, so a run killed inside one leaves nothing behind', () => inScratch(async (dir) => {
    const { createStageOutput } = await outputModule();
    const output = createStageOutput({ hold: true, root: dir, show: () => {} });
    const stdio = output.stdio();
    assert.deepEqual(readdirSync(dir), [], 'a killed run would leave this behind');
    for (const word of ['one', 'two']) execFileSync(process.execPath, ['-e', `console.log('${word}')`], { stdio, env: testChildEnv() });
    assert.equal(output.take(), 'one\ntwo\n', 'the nameless file lost what the children wrote');
  }));

  it('gives each stage only what its own children wrote', () => inScratch(async (dir) => {
    const { createStageOutput } = await outputModule();
    const output = createStageOutput({ hold: true, root: dir, show: () => {} });
    for (const word of ['first', 'second']) {
      execFileSync(process.execPath, ['-e', `console.log('${word}')`], { stdio: output.stdio(), env: testChildEnv() });
      assert.equal(output.take(), `${word}\n`);
    }
  }));

  it('without hold a child writes straight to the run\'s own output and nothing is kept', () => inScratch(async (dir) => {
    const { createStageOutput } = await outputModule();
    const shown = [];
    const output = createStageOutput({ hold: false, root: dir, show: (chunk) => shown.push(String(chunk)) });
    assert.equal(output.stdio(), 'inherit');
    assert.equal(output.take(), '');
    assert.deepEqual(shown, []);
    assert.deepEqual(readdirSync(dir), []);
  }));
});
