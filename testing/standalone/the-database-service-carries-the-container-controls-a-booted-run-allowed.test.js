/**
 * The database service of the shipped compose file and of the test stack carries every container control a booted run of it allowed,
 * and each control it does not carry is excused by the failing run that proved it cannot.
 *
 * ## What this prevents
 *
 * `check-i-security-containers-hardened` listed the bundled database's missing controls (`user`, `cap_drop`, `read_only`,
 * `no-new-privileges`, the process ceiling) as allow-list entries whose reason was a guess ("not measured here", "the flag has not been
 * run against the image"), so a compromised database process had more of the host than it needed while the check reported green. A control
 * added without a booted proof can instead stop the database on an owner's machine: a read-only root that leaves one path mongod or
 * mongot writes unnamed is a crash loop at the first start. Both are the same fault, a control decided by a guess.
 *
 * ## The rule, per database service (the service whose image names mongo, read out of each compose file by `rolesOf`)
 *
 * - Each of `user` (non-root), `cap_drop: [ALL]`, `read_only: true`, `security_opt: [no-new-privileges:true]` and a `pids_limit` is
 *   carried by `docker-compose.yml`, OR the allow list of the hardening check holds an entry `docker-compose.yml#<service>#<control>`
 *   whose reason is the failing run: it starts `failing run` and quotes the line the database logged without the control.
 * - The limit on open files (`ulimits.nofile`) is stated, soft and hard, at what MongoDB asks for. Unstated it is the Docker daemon's default, which
 *   differs per host: under a soft limit of 1024 mongod aborted ("Too many open files") in the second database test file, and the container
 *   ended with exit code 0. The same files under 64000 peaked at 2788 and ran to the end.
 * - The entry for `limits` stays (the cpus ceiling is refused by Docker on a smaller host than the default assumed), and it too names its run.
 * - The test stack's database services carry what production carries and what production's reasons did not excuse, and every tmpfs path
 *   production names, so a suite that runs against the test stack runs against the controlled database.
 * - The health check leaves no file behind: mongosh writes a log file per run under $HOME (measured: one more every ten seconds in the
 *   container's own layer), so each call runs with a HOME of its own that the check removes afterwards.
 *
 * The scope is read from the compose files and the allow list, never a list of services here: a database service added tomorrow is held.
 *
 * Run: node --test testing/standalone/the-database-service-carries-the-container-controls-a-booted-run-allowed.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadCompose } from '../_shared/compose-file.mjs';
import { resolvedValue } from '../_shared/compose-values.mjs';
import { REPO_ROOT } from './_sources.mjs';
import { rolesOf } from '../../tools/flow-checks/_compose-probe.mjs';

const PRODUCTION = loadCompose('docker-compose.yml');
const TEST = loadCompose('testing/docker-compose.test.yml');
const ALLOW = JSON.parse(readFileSync(join(REPO_ROOT, 'tools/flow-checks/check-i-security-containers-hardened.allow.json'), 'utf8'));

/** The open files MongoDB asks for at its start (its warning names 64000); mongod holds one per collection and per index, and aborts when it can open no more. */
const OPEN_FILES = 64000;

/** The controls a database service must carry, each with the id the hardening check gives its missing form and the test that it holds. */
const CONTROLS = [
  ['user', 'user', (s) => s.user !== undefined && s.user !== null && !/^(root|0)(:.*)?$/.test(String(s.user).trim())],
  ['cap_drop', 'cap_drop', (s) => (s.cap_drop ?? []).map((c) => String(c).toUpperCase()).includes('ALL')],
  ['read_only', 'read_only', (s) => s.read_only === true],
  ['no-new-privileges', 'no-new-privileges', (s) => (s.security_opt ?? []).some((o) => /^no-new-privileges(:true)?$/.test(String(o)))],
  ['pids_limit', null, (s) => Boolean(s.pids_limit)],
  ['nofile', null, (s) => ['soft', 'hard'].every((k) => Number(resolvedValue(s.ulimits?.nofile, k)) >= OPEN_FILES)],
];

const excuse = (service, control) => ALLOW.find((e) => e.id === `docker-compose.yml#${service}#${control}`);

/** A reason that is a run, not a guess: it begins `failing run` and quotes what the database logged. */
const namesARun = (reason) => /^failing run\b/i.test(reason ?? '') && /"[^"]{12,}"/.test(reason);

/** The tmpfs paths of a service. */
const tmpfsPaths = (s) => [].concat(s.tmpfs ?? []).map((e) => String(e).split(':')[0]);

const databases = (doc) => [...rolesOf(doc).database].map((name) => [name, doc.services[name]]);

describe('the database service of docker-compose.yml', () => {
  const found = databases(PRODUCTION);

  it('is found (a floor: an empty scan holds nothing)', () => {
    assert.ok(found.length >= 1, 'no service whose image names mongo');
  });

  for (const [name, svc] of found) {
    for (const [control, , holds] of CONTROLS) {
      it(`${name}: ${control} is carried, or excused by the failing run that proved it cannot be`, () => {
        const entry = excuse(name, control);
        if (entry) {
          assert.equal(holds(svc), false, `${name} carries ${control} AND keeps an allow entry for it: remove the entry`);
          assert.ok(namesARun(entry.reason), `the entry for ${name}#${control} gives no failing run: ${entry.reason}`);
        } else {
          assert.ok(holds(svc), `${name}: no \`${control}\` and no allow entry whose reason is the failing run`);
        }
      });
    }

    it(`${name}: the limits entry names its run (the cpus ceiling Docker refused)`, () => {
      const entry = excuse(name, 'limits');
      assert.ok(entry, `${name} has no cpus ceiling and no limits entry`);
      assert.ok(namesARun(entry.reason), `the limits entry gives no failing run: ${entry.reason}`);
    });

    it(`${name}: a read-only root names every writable mount (the data, config and log volumes, and /tmp)`, () => {
      if (svc.read_only !== true) return;
      const mounts = [...(svc.volumes ?? []).map((v) => String(v).split(':')[1]), ...tmpfsPaths(svc)];
      for (const path of ['/data/db', '/data/configdb', '/data/mongot', '/var/log/mongodb', '/tmp']) {
        assert.ok(mounts.includes(path), `${name} is read-only and mounts nothing at ${path}: mongod or mongot writes there (mounts: ${mounts})`);
      }
    });
  }
});

describe('the test stack\'s database services, held to production', () => {
  const production = databases(PRODUCTION);
  const test = databases(TEST);

  it('are found (a floor: the stack has four)', () => {
    assert.ok(test.length >= 4, `only ${test.length} database service(s) in testing/docker-compose.test.yml`);
  });

  for (const [name, svc] of test) {
    for (const [control, , holds] of CONTROLS) {
      it(`${name}: ${control} is carried unless production's allow entry excuses it`, () => {
        const excused = production.some(([p]) => excuse(p, control));
        if (excused) return;
        assert.ok(holds(svc), `${name} runs the database without \`${control}\`, which production's database carries`);
      });
    }

    it(`${name}: a read-only root names every path mongod and mongot write (a failing run: "unable to create directory at /data/mongot/trash")`, () => {
      if (svc.read_only !== true) return;
      const mounts = [...(svc.volumes ?? []).map((v) => String(v).split(':')[1]), ...tmpfsPaths(svc)];
      for (const path of ['/data/db', '/data/configdb', '/data/mongot', '/tmp']) {
        assert.ok(mounts.includes(path), `${name} is read-only and mounts nothing at ${path} (mounts: ${mounts})`);
      }
    });

    it(`${name}: carries every tmpfs path production's database names`, () => {
      for (const [, prod] of production) {
        for (const path of tmpfsPaths(prod)) {
          assert.ok(tmpfsPaths(svc).includes(path), `${name} has no tmpfs at ${path}, which production's database has`);
        }
      }
    });
  }
});

describe('the health check leaves no file in the container, whether its root is writable or not', () => {
  const all = [...databases(PRODUCTION), ...databases(TEST)];
  /**
   * What a health check leaves behind per run: mongosh writes a log file and its history under $HOME, so every call of it must run with
   * a HOME of its own (`HOME=<dir> mongosh`) and the check must remove that directory (`rm -rf`). Returns what is wrong, empty when sound.
   */
  const leavesFiles = (text) => {
    const t = String(text);
    const calls = [...t.matchAll(/\bmongosh\b/g)].length;
    const homed = [...t.matchAll(/\bHOME=\S+\s+mongosh\b/g)].length;
    const problems = [];
    if (calls === 0) problems.push('it never calls mongosh, so it does not check the replica set primary');
    if (homed !== calls) problems.push(`${calls - homed} of ${calls} mongosh call(s) run with the shared HOME, which keeps a log file per run`);
    if (calls > 0 && !/\brm -rf\b/.test(t)) problems.push('it never removes the home it made');
    return problems;
  };

  for (const [name, svc] of all) {
    it(`${name}: every mongosh of the health check has a home of its own, removed afterwards`, () => {
      const test = [].concat(svc.healthcheck?.test ?? []).join(' ');
      assert.ok(test.length > 0, `${name} has no health check`);
      assert.deepEqual(leavesFiles(test), [], `${name}'s health check leaves a file in the container on each run`);
    });
  }

  it('the matcher flags a shared HOME and a home never removed, and passes the shipped shape', () => {
    assert.equal(leavesFiles('runner healthcheck && mongosh --quiet --eval x').length, 2);
    assert.equal(leavesFiles('h=$(mktemp -d); HOME=$h mongosh --eval x; mongosh --eval y; rm -rf $h').length, 1);
    assert.equal(leavesFiles('h=$(mktemp -d); HOME=$h mongosh --eval x').length, 1);
    assert.equal(leavesFiles('runner healthcheck').length, 1);
    assert.deepEqual(leavesFiles('h=$$(mktemp -d) && { HOME="$$h" mongosh --eval x; rc=$$?; rm -rf "$$h"; exit $$rc; }'), []);
  });
});
