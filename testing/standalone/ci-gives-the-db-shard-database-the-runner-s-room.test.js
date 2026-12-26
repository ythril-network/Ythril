/**
 * CI's database shard job gives its one database at least twice the memory and the CPU that the test stack gives it by default, and reports the peak of
 * its memory on every run.
 *
 * ## What it prevents
 *
 * The test stack's ceiling for `ythril-mongo-a` is sized so four databases and four instances fit one machine. A database
 * shard job of CI starts ONE database on a runner of its own and inherited that ceiling. In shard 2 of Full run 43772201689
 * (2026-11-15) the kernel killed mongod inside the container's memory group (`Memory cgroup out of memory: Killed process
 * (mongod)`, 1.96 GB held beside the search process's heap, ceiling 3072m), and every later file of the shard was refused
 * with "needs the test MongoDB". Nothing had said how near the ceiling the shards run: a green shard printed no figure.
 *
 *  - **The job starts the database at the stack's default memory**: the ceiling that was reached.
 *  - **The job starts the database at the stack's one CPU**: four test files use it at once, and they wait for it while the runner's other CPUs are idle.
 *  - **The peak is not reported, or only when the job failed, or before the tests ran**: the next shard that nears its
 *    ceiling is green and silent until the kernel kills it.
 *
 * ## How it is written
 *
 * `roomProblems(workflow, compose)` reads the PARSED workflow and compose file. The job is the one whose steps run
 * `test:standalone:db`; each knob's name and default are what the compose file's `mem_limit` and `cpus` say, never a literal here.
 * The same function runs over a conforming miniature and single breakages of it, so each rule is seen to fire.
 *
 * ## Seen red
 *
 * On 4d5e7c23 (before the change): `the database shard job starts ythril-mongo-a at the test stack's default ceiling
 * (3072 MiB): YTHRIL_TEST_MONGO_A_MEM is not set where the database is started` and `no step after the tests reports the
 * database's peak memory on every run`.
 *
 * Run: node --test testing/standalone/ci-gives-the-db-shard-database-the-runner-s-room.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { loadCi, parseWorkflow, stepsOf, shellOf, expressionOf, DB_SHARD_SCRIPT as DB_SCRIPT, jobRunning, stepEnv } from '../_shared/ci-workflow.mjs';
import { loadCompose, memoryMiB } from '../_shared/compose-file.mjs';
import { upCommands } from '../_shared/compose-start-sets.mjs';

const DB_SERVICE = 'ythril-mongo-a';
const COMPOSE_FILE = 'testing/docker-compose.test.yml';
/** How many times the stack's default the job's one database gets: the job has the runner to itself. */
const ROOM_FACTOR = 2;

/** What the compose file holds the database to: the key it is written under, how a value reads as a number, and the unit a sentence names. */
const CEILINGS = [
  { key: 'mem_limit', read: memoryMiB, unit: 'MiB' },
  { key: 'cpus', read: cpuCount, unit: 'CPU' },
];

/** A number of CPUs, as compose takes it (`3`, `"1.5"`). Throws on one it cannot read. */
function cpuCount(value) {
  const n = Number(value);
  if (!(n > 0)) throw new Error(`unreadable number of CPUs: ${value}`);
  return n;
}

/** The knob and the default the compose file gives one of the database's ceilings: `${NAME:-default}`. Throws when it is written another way. */
function ceilingOf(compose, { key, read }) {
  const raw = String(compose.services?.[DB_SERVICE]?.[key] ?? '');
  const m = /^\$\{([A-Z0-9_]+):-([^}]+)\}$/.exec(raw.trim());
  if (!m) throw new Error(`${DB_SERVICE}'s ${key} (${raw || 'absent'}) is not one \${NAME:-default}: this rule cannot read the knob`);
  return { knob: m[1], byDefault: read(m[2]) };
}

/** Every way the workflow fails the rule, as sentences; none means it holds. */
function roomProblems(workflow, compose) {
  const { job } = jobRunning(workflow, DB_SCRIPT);
  const steps = stepsOf(job);
  const problems = [];

  const starts = steps.filter(s => upCommands(shellOf(s)).some(up => up.services.includes(DB_SERVICE)));
  if (starts.length !== 1) return [`${starts.length} step(s) of the database shard job start ${DB_SERVICE}: exactly one is the subject of this rule`];
  for (const ceiling of CEILINGS) {
    const { read, unit } = ceiling;
    const { knob, byDefault } = ceilingOf(compose, ceiling);
    const value = stepEnv(job, starts[0], knob);
    if (value === undefined) {
      problems.push(`the database shard job starts ${DB_SERVICE} at the test stack's default ceiling (${byDefault} ${unit}): ${knob} is not set where the database is started`);
    } else if (read(value) < ROOM_FACTOR * byDefault) {
      problems.push(`the database shard job gives ${DB_SERVICE} ${read(value)} ${unit}: under ${ROOM_FACTOR} times the test stack's default (${byDefault} ${unit})`);
    }
  }

  const testAt = steps.findIndex(s => shellOf(s).includes(DB_SCRIPT));
  const reports = steps.filter((s, i) => i > testAt
    && expressionOf(s.if) === 'always()'
    && /docker exec\s+ythril-mongo-a\s+cat\s+\S*memory\.peak/.test(shellOf(s))
    && /docker exec\s+ythril-mongo-a\s+cat\s+\S*memory\.max/.test(shellOf(s))
    && shellOf(s).includes('::warning::'));
  if (reports.length === 0) problems.push('no step after the tests reports the database\'s peak memory on every run (if: always(), reading memory.peak and memory.max of the container, with a warning line)');
  return problems;
}

const COMPOSE = { services: { [DB_SERVICE]: { mem_limit: '${YTHRIL_TEST_MONGO_A_MEM:-3072m}', cpus: '${YTHRIL_TEST_MONGO_CPUS:-1.0}' } } };
const START = 'docker compose -p ythril-test -f testing/docker-compose.test.yml up -d --wait ythril-mongo-a';
const REPORT = 'peak=$(docker exec ythril-mongo-a cat /sys/fs/cgroup/memory.peak)\nmax=$(docker exec ythril-mongo-a cat /sys/fs/cgroup/memory.max)\necho "::warning::near the ceiling"';
/** A conforming miniature of the job, built from parts so a breakage changes exactly one of them. */
function miniature({ mem = '6144m', cpus = '3', reportIf = 'always()', report = REPORT, reportFirst = false } = {}) {
  const env = { ...(mem === null ? {} : { YTHRIL_TEST_MONGO_A_MEM: mem }), ...(cpus === null ? {} : { YTHRIL_TEST_MONGO_CPUS: cpus }) };
  const start = { name: 'Start the database', run: START, env };
  const tests = { name: 'Tests', run: `npm run ${DB_SCRIPT}` };
  const reportStep = { name: 'Report', ...(reportIf === null ? {} : { if: reportIf }), run: report };
  const steps = reportFirst ? [start, reportStep, tests] : [start, tests, reportStep];
  return parseWorkflow(JSON.stringify({ on: { push: {} }, jobs: { 'standalone-db': { 'runs-on': 'ubuntu-latest', steps } } }), 'miniature');
}

describe('the database shard job gives its database the runner\'s room', () => {
  it('holds of the real ci.yml and the real test compose file', () => {
    assert.deepEqual(roomProblems(loadCi(), loadCompose(COMPOSE_FILE)), []);
  });

  it('each of the real compose file\'s ceilings is one knob with a default this rule can read', () => {
    const [mem, cpus] = CEILINGS.map(ceiling => ceilingOf(loadCompose(COMPOSE_FILE), ceiling));
    for (const { knob } of [mem, cpus]) assert.match(knob, /^YTHRIL_TEST_/);
    assert.notEqual(mem.knob, cpus.knob, 'one knob is read for both ceilings');
    assert.ok(mem.byDefault >= 1024, `the default ceiling reads as ${mem.byDefault} MiB`);
    assert.ok(cpus.byDefault > 0 && cpus.byDefault < 64, `the default ceiling reads as ${cpus.byDefault} CPU`);
  });

  it('the conforming miniature passes', () => {
    assert.deepEqual(roomProblems(miniature(), COMPOSE), []);
  });

  for (const [what, opts, expected] of [
    ['the database is started without the knob', { mem: null }, /default ceiling \(3072 MiB\)/],
    ['the knob is set to the default', { mem: '3072m' }, /gives ythril-mongo-a 3072 MiB/],
    ['the knob is set under twice the default, in another unit', { mem: '5g' }, /gives ythril-mongo-a 5120 MiB/],
    ['the database is started without the knob of its CPU', { cpus: null }, /default ceiling \(1 CPU\)/],
    ['the CPU is set to the default', { cpus: '1.0' }, /gives ythril-mongo-a 1 CPU/],
    ['the CPU is set under twice the default', { cpus: 1.5 }, /gives ythril-mongo-a 1.5 CPU/],
    ['the report runs only on success', { reportIf: null }, /no step after the tests reports/],
    ['the report runs only on failure', { reportIf: 'failure()' }, /no step after the tests reports/],
    ['the report runs before the tests', { reportFirst: true }, /no step after the tests reports/],
    ['the report reads no ceiling', { report: REPORT.replace('memory.max', 'memory.high') }, /no step after the tests reports/],
    ['the report warns nobody', { report: REPORT.replace('::warning::', '') }, /no step after the tests reports/],
  ]) {
    it(`red: ${what}`, () => {
      const problems = roomProblems(miniature(opts), COMPOSE);
      assert.equal(problems.length, 1, problems.join('; '));
      assert.match(problems[0], expected);
    });
  }

  it('twice the default exactly is enough, in either unit', () => {
    assert.deepEqual(roomProblems(miniature({ mem: '6g' }), COMPOSE), []);
    assert.deepEqual(roomProblems(miniature({ mem: '6144m' }), COMPOSE), []);
    assert.deepEqual(roomProblems(miniature({ cpus: 2 }), COMPOSE), []);
  });
});
