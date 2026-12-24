/**
 * A test unit whose only failures are time-outs runs once more, alone, after the pool; only a second time-out, or any other failure, fails
 * the run, and every retry is printed (`pitfall-slow-load-reported-as-failure`, b440).
 *
 * ## The rule
 *
 * Two standalone files each hit the 120 s test timeout while other agents' runners loaded the machine (preflight at aaa844c61: 3
 * `testTimeoutFailure` and 6 `cancelledByParent`, no assertion failure), and the stage failed on a missed time bound, not on a defect.
 * `runTestUnits` (`testing/_shared/run-test-units.mjs`) is the one pool every unit runner uses, so the rule lives there:
 *
 *  1. a unit whose failures are all `testTimeoutFailure` (and the `cancelledByParent` / `subtestsFailed` records under them) runs once more
 *     after the pool, with no other unit alive; the retry is printed;
 *  2. the retry passing makes the unit pass; the retry failing, by time-out or otherwise, fails it, and it is not run a third time;
 *  3. a unit with any other failure (an assertion, a throw, a load error, an exit with no TAP at all) fails at once and is never run again;
 *  4. a unit killed at its own batch bound is not retried (it did not finish in 15 minutes, which is not load);
 *  5. the retry's timing file replaces the first run's: two runs in one file would be two sentinels, which readers refuse;
 *  6. the retries of one call share one wall-clock budget (`RETRY_BUDGET_MS`, one file's bound): a unit whose first run took what is left of it
 *     is not retried and fails with its time-out, and a retry is ended where the budget ends. Each retry used to get a whole file bound of
 *     its own, so a run with several such units ran past its job's `timeout-minutes` and was cancelled, naming no unit (fix round 4, item 8).
 *     The budget cases run on a clock the fake children move, so no case waits for real time.
 *
 * The planted cases drive a fake child over TAP as node writes it (the failure types are the ones in the preflight log); three more run the
 * real `node --test` over fixture files with a short `--test-timeout`, so a fake that agrees with the module but not with node is seen.
 *
 * ## Seen red
 *
 * On aaa844c61 a unit that fails by time-out is counted failed with no second run: the planted slow-once case ends with `failed: 1` and one
 * spawn instead of `failed: 0` and two.
 *
 * A runner whose own stdout is a terminal names the spec reporter for its children (`timingReporterFlags` follows the runner's stdout), but a child
 * runTestUnits starts writes to a pipe, and the spec reporter writes no `failureType` line, so the retry never fired on a console (review of eac3cb6ac,
 * item 7; the retry's tests all forced tap). The two `terminal` cases run the real node with the flags a terminal gets, forcing nothing: on
 * eac3cb6ac the slow-once case ends `failed: 1` with no retry line.
 *
 * Run: node --test testing/standalone/a-test-unit-whose-only-failures-are-time-outs-runs-once-more-alone.test.js
 */
import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { TIMING_ENV } from '../_shared/timing-reporter.mjs';
import { timingReporterFlags } from '../_shared/timing-reporter-flags.mjs';
import { scratchRoot as scratchRootOf } from '../../scripts/_shared/scratch-root.mjs';

const loadUnits = () => import('../_shared/run-test-units.mjs');

/** One failed test as node's TAP reporter writes it. */
const notOk = (n, name, failureType, error) => `    not ok ${n} - ${name}
      ---
      duration_ms: 120001.7
      type: 'test'
      location: '/wc/testing/standalone/x.test.js:${n}:3'
      failureType: '${failureType}'
      error: '${error}'
      code: 'ERR_TEST_FAILURE'
      ...
`;
const TIMEOUT = notOk(1, 'slow case', 'testTimeoutFailure', 'test timed out after 120000ms');
const CANCELLED = notOk(2, 'next case', 'cancelledByParent', 'test did not finish before its parent and was cancelled');
const SUITE = notOk(3, 'the suite', 'subtestsFailed', '2 subtests failed');
const ASSERTION = notOk(4, 'wrong answer', 'testCodeFailure', 'Expected values to be strictly equal');
const tap = (...records) => `TAP version 13\n# Subtest: file\n${records.join('')}`;

/** A child as `spawn` answers it. */
function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.killed = [];
  child.kill = (signal) => { child.killed.push(signal); queueMicrotask(() => child.emit('close', null, signal)); return true; };
  return child;
}

/**
 * A `spawn` whose child for a unit's first file follows `script[file]`, a list of runs: the n-th spawn of that file takes the n-th entry (the
 * last one repeats). An entry is `{ code, out }`, or 'hang'. Each call keeps the number of children alive when it started and the unit
 * files, and appends a line to the timing destination in its environment, as the reporter does.
 */
function fakeSpawn(script) {
  const fake = { calls: [], live: 0 };
  const seen = new Map();
  fake.spawn = (command, args, options) => {
    const file = args.filter((a) => a.endsWith('.js'))[0];
    const n = seen.get(file) ?? 0;
    seen.set(file, n + 1);
    const runs = script[file] ?? [{ code: 0 }];
    const how = runs[Math.min(n, runs.length - 1)];
    const call = { file, run: n + 1, args, child: fakeChild(), liveAtStart: ++fake.live };
    fake.calls.push(call);
    call.child.once('close', () => { fake.live--; });
    const destination = options.env?.[TIMING_ENV.destination];
    if (destination) appendFileSync(destination, `run ${n + 1}\n`);
    if (how === 'hang') return call.child;
    setImmediate(() => {
      if (how.out) call.child.stdout.emit('data', Buffer.from(how.out));
      setImmediate(() => call.child.emit('close', how.code, null));
    });
    return call.child;
  };
  return fake;
}

async function run(units, script, over = {}) {
  const { runTestUnits } = await loadUnits();
  const fake = fakeSpawn(script);
  const written = [];
  const done = [];
  const result = await runTestUnits(units, {
    width: 2,
    labelOf: (files, index) => `unit-${index}`,
    header: ({ label, code }) => `HDR ${label} exit ${code}\n`,
    onUnitDone: () => { done.push(1); },
    spawn: fake.spawn,
    write: (chunk) => { written.push(String(chunk)); },
    ...over,
  });
  return { result, fake, text: written.join(''), done: done.length };
}

describe('a unit whose only failures are time-outs runs once more, alone', () => {
  it('a unit that times out once and passes on its retry passes the run, and the retry is printed', async () => {
    const { result, fake, text } = await run([['a.js'], ['b.js']], {
      'a.js': [{ code: 1, out: tap(TIMEOUT, CANCELLED, SUITE) }, { code: 0, out: 'TAP version 13\n' }],
    });
    assert.deepEqual(result, { ran: 2, failed: 0 }, text);
    assert.equal(fake.calls.filter((c) => c.file === 'a.js').length, 2, 'the unit did not run exactly twice');
    assert.equal(fake.calls.filter((c) => c.file === 'b.js').length, 1, 'a green unit ran again');
    const lines = text.split('\n').filter((l) => /once more/.test(l));
    assert.equal(lines.length, 1, `exactly one retry line was expected:\n${text}`);
    assert.match(lines[0], /unit-0/);
    assert.match(lines[0], /time-out/);
  });

  it('the retry runs with no other unit alive: it starts after the pool has ended', async () => {
    const { fake } = await run([['a.js'], ['b.js'], ['c.js']], {
      'a.js': [{ code: 1, out: tap(TIMEOUT) }, { code: 0 }],
      'b.js': [{ code: 0, out: 'TAP version 13\n' }],
    });
    const retry = fake.calls.find((c) => c.file === 'a.js' && c.run === 2);
    assert.ok(retry, 'no retry started');
    assert.equal(retry.liveAtStart, 1, 'another child was alive when the retry started');
    assert.equal(fake.calls.indexOf(retry), fake.calls.length - 1, 'the retry did not come after every first run');
  });

  it('a unit that times out twice fails the run after two tries, and is not run a third time', async () => {
    const { result, fake, text } = await run([['a.js']], { 'a.js': [{ code: 1, out: tap(TIMEOUT, CANCELLED) }] });
    assert.deepEqual(result, { ran: 1, failed: 1 }, text);
    assert.equal(fake.calls.length, 2);
    assert.match(text, /once more/);
    assert.match(text, /HDR unit-0 exit 1/);
  });

  it('a unit with an assertion failure fails at once, with no retry', async () => {
    const { result, fake, text } = await run([['a.js']], { 'a.js': [{ code: 1, out: tap(ASSERTION, SUITE) }, { code: 0 }] });
    assert.deepEqual(result, { ran: 1, failed: 1 }, text);
    assert.equal(fake.calls.length, 1);
    assert.ok(!/once more/.test(text), text);
  });

  it('a unit with an assertion failure AND a time-out fails at once, with no retry', async () => {
    const { result, fake } = await run([['a.js']], { 'a.js': [{ code: 1, out: tap(TIMEOUT, ASSERTION, SUITE) }, { code: 0 }] });
    assert.deepEqual(result, { ran: 1, failed: 1 });
    assert.equal(fake.calls.length, 1);
  });

  it('a unit that exits non-zero with no TAP failure, or with only cancellations, fails at once', async () => {
    const { result, fake } = await run([['a.js'], ['b.js']], {
      'a.js': [{ code: 1, out: 'node: a load error\n' }, { code: 0 }],
      'b.js': [{ code: 1, out: tap(CANCELLED) }, { code: 0 }],
    });
    assert.deepEqual(result, { ran: 2, failed: 2 });
    assert.equal(fake.calls.length, 2);
  });

  it('a unit killed at its batch bound is not retried', async () => {
    const { runTestUnits } = await loadUnits();
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const fake = fakeSpawn({ 'a.js': ['hang'] });
      const written = [];
      const { TEST_FILE_TIMEOUT_MS } = await import('../_shared/test-file-bound.mjs');
      const p = runTestUnits([['a.js']], { width: 1, spawn: fake.spawn, write: (c) => written.push(String(c)) });
      await new Promise((r) => setImmediate(r));
      mock.timers.tick(TEST_FILE_TIMEOUT_MS);
      assert.deepEqual(await p, { ran: 1, failed: 1 });
      assert.equal(fake.calls.length, 1);
    } finally {
      mock.timers.reset();
    }
  });

  it('the retry\'s timing file replaces the first run\'s: one run in the file, so one sentinel', async () => {
    const root = scratchRootOf();
    mkdirSync(root, { recursive: true });
    const dir = mkdtempSync(join(root, 'retry-timing-'));
    try {
      const destination = join(dir, 'preflight-pure-1.jsonl');
      const { result } = await run([['a.js']], { 'a.js': [{ code: 1, out: tap(TIMEOUT) }, { code: 0 }] },
        { envOf: () => ({ [TIMING_ENV.destination]: destination }) });
      assert.equal(result.failed, 0);
      assert.equal(readFileSync(destination, 'utf8'), 'run 2\n');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('onUnitDone is called once per unit, a retried one included', async () => {
    const { done } = await run([['a.js'], ['b.js']], { 'a.js': [{ code: 1, out: tap(TIMEOUT) }, { code: 0 }] });
    assert.equal(done, 2);
  });

  it('onUnitDone gets the last run\'s exit code and output, so a caller can quote the unit that failed and not one that passed on its retry', async () => {
    const last = {};
    await run([['a.js'], ['b.js']], { 'a.js': [{ code: 1, out: tap(TIMEOUT) }, { code: 0, out: 'ok 1 - a\n' }], 'b.js': [{ code: 1, out: 'not ok 1 - b\n' }] },
      { onUnitDone: ({ code, output, index }) => { last[index] = [code, String(output)]; } });
    assert.deepEqual(last, { 0: [0, 'ok 1 - a\n'], 1: [1, 'not ok 1 - b\n'] });
  });
});

describe('the retries share one wall-clock budget (fix round 4, item 8)', () => {
  /** A clock the fake children move: a child's run takes the `took` its script entry names, so a unit's first run and its retry have a length. */
  function clockedRun(units, script, over = {}) {
    const clock = { t: 1_000_000 };
    const fake = fakeSpawn(script);
    const spawn = (command, args, options) => {
      const file = args.filter((a) => a.endsWith('.js'))[0];
      const runs = script[file] ?? [{ code: 0 }];
      const how = runs[Math.min((fake.calls.filter((c) => c.file === file).length), runs.length - 1)];
      const child = fake.spawn(command, args, options);
      if (how !== 'hang') clock.t += how.took ?? 0;
      return child;
    };
    const written = [];
    const promise = loadUnits().then(({ runTestUnits }) => runTestUnits(units, {
      width: 2, spawn, write: (chunk) => { written.push(String(chunk)); }, now: () => clock.t, ...over,
    }));
    return { promise, fake, clock, text: () => written.join('') };
  }
  const slow = (took) => ({ code: 1, out: tap(TIMEOUT), took });

  it('a unit whose first run outlasted the retry budget is not retried, and the line says why', async () => {
    const { promise, fake, text } = clockedRun([['a.js']], { 'a.js': [slow(5000), { code: 0 }] }, { retryBudgetMs: 1000 });
    assert.deepEqual(await promise, { ran: 1, failed: 1 }, text());
    assert.equal(fake.calls.length, 1, 'a unit that took longer than the whole budget ran again');
    assert.match(text(), /first run took 5000 ms and 1000 ms of the retry budget \(1000 ms for all retries together\) are left; not run again/);
  });

  it('the retries together take no more than the budget: the unit that no longer fits is failed with its first time-out', async () => {
    const run = () => [slow(400), { code: 0, took: 400 }];
    const { promise, fake, text } = clockedRun([['a.js'], ['b.js'], ['c.js']], { 'a.js': run(), 'b.js': run(), 'c.js': run() }, { retryBudgetMs: 1000, width: 1 });
    const result = await promise;
    const retried = fake.calls.filter((c) => c.run === 2).map((c) => c.file);
    assert.deepEqual(retried, ['a.js', 'b.js'], text());
    assert.deepEqual(result, { ran: 3, failed: 1 });
    // the line a retry that no longer fits is given, not the line written for every retry that runs
    assert.equal(text().split('\n').filter((l) => /not run again/.test(l)).length, 1, text());
  });

  it('a retry that does not end within what is left of the budget is ended there and fails the unit', async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const { promise, fake, text } = clockedRun([['a.js']], { 'a.js': [slow(100), 'hang'] }, { retryBudgetMs: 1000, width: 1 });
      for (let k = 0; k < 50 && fake.calls.length < 2; k++) await new Promise((r) => setImmediate(r));
      assert.equal(fake.calls.length, 2, 'the retry did not start');
      // the budget is 1000 ms and the retry is bounded by it, never by a file's own bound (15 minutes): a tick of the budget alone must end it
      mock.timers.tick(1000);
      assert.ok(fake.calls[1].child.killed.includes('SIGKILL'), 'the retry was not ended where the retry budget ends');
      assert.deepEqual(await promise, { ran: 1, failed: 1 }, text());
      assert.match(text(), /ended at the retry budget \(1000 ms\)/);
    } finally {
      mock.timers.reset();
    }
  });
});

// At the same time: each case spends its seconds waiting for a time-out, in a pool and a folder of its own.
describe('the same rule over the real node and a short --test-timeout', { concurrency: true }, () => {
  /**
   * The test timeout of the fixture runs. node holds the whole file to it, the start of its process included, so it has to be several times what a
   * start takes on a loaded machine: at 300 ms a retry was cut at 317 ms, before its test had run (a preflight on 8 busy CPUs, 2026-12-24).
   */
  const LIMIT_MS = 2000;
  /** Runs one fixture file through the real runner with that test timeout and TAP on stdout. */
  async function real(body, { terminal = false } = {}) {
    const { runTestUnits } = await loadUnits();
    const root = scratchRootOf();
    mkdirSync(root, { recursive: true });
    const dir = mkdtempSync(join(root, 'retry-real-'));
    try {
      const marker = join(dir, 'marker');
      const file = join(dir, 'x.test.js');
      writeFileSync(file, `import { it } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { existsSync, writeFileSync } from 'node:fs';\nconst marker = ${JSON.stringify(marker)};\n${body}\n`);
      const written = [];
      // `terminal`: the flags a runner builds when ITS stdout is a terminal (the reporter named is spec), as preflight does on a console; the
      // child's own stdout is a pipe all the same, and nothing here forces the tap reporter.
      const flags = terminal ? timingReporterFlags({ suite: 'retry-terminal', batch: 1, dir: join(dir, 'results'), stdoutIsTTY: true }) : null;
      const result = await runTestUnits([[file]], {
        width: 1,
        args: () => [`--test-timeout=${LIMIT_MS}`,...(flags ? flags.args : ['--test-reporter=tap'])],
        envOf: () => flags?.env ?? {},
        write: (chunk) => { written.push(String(chunk)); },
      });
      return { result, text: written.join(''), marked: existsSync(marker) };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const SLOW = `await new Promise((r) => setTimeout(r, ${LIMIT_MS * 3}));`;

  it('a test slow on its first run only passes the run on the retry, and the retry is printed', async () => {
    const { result, text } = await real(`it('slow once', async () => { if (!existsSync(marker)) { writeFileSync(marker, 'x'); ${SLOW} } });`);
    assert.deepEqual(result, { ran: 1, failed: 0 }, text);
    assert.match(text, /once more/);
  });

  it('with the flags a runner on a terminal builds (spec named), a test slow on its first run only still passes on the retry', async () => {
    const { result, text } = await real(`it('slow once', async () => { if (!existsSync(marker)) { writeFileSync(marker, 'x'); ${SLOW} } });`, { terminal: true });
    assert.deepEqual(result, { ran: 1, failed: 0 }, text);
    assert.match(text, /once more/);
  });

  it('with the flags a runner on a terminal builds, an assertion failure beside a time-out still fails at once', async () => {
    const { result, text } = await real(`it('wrong', () => { assert.equal(1, 2); });\nit('slow', async () => { ${SLOW} });`, { terminal: true });
    assert.deepEqual(result, { ran: 1, failed: 1 }, text);
    assert.ok(!/once more/.test(text), text);
  });

  it('a test that is slow every time fails after two tries', async () => {
    const { result, text } = await real(`it('always slow', async () => { ${SLOW} });`);
    assert.deepEqual(result, { ran: 1, failed: 1 }, text);
    assert.equal(text.split('\n').filter((l) => /once more/.test(l)).length, 1, text);
  });

  it('an assertion failure beside a time-out fails at once, with no retry', async () => {
    const { result, text } = await real(`it('wrong', () => { assert.equal(1, 2); });\nit('slow', async () => { ${SLOW} });`);
    assert.deepEqual(result, { ran: 1, failed: 1 }, text);
    assert.ok(!/once more/.test(text), text);
  });
});
