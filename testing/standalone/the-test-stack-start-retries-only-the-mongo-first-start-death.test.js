/**
 * Starting the test stack retries one failure only: a mongodb-atlas-local container that died inside its own first-start restart with
 * the mongot stop panic. That container and the volumes it mounts are removed and the start runs again, at most twice, each retry named
 * in the log. Any other failure ends the start at once with the command's own status (Q-1036).
 *
 * ## The failure that bought it
 *
 * Main's push run 46781621466 (merge of PR 1709) went red in Integration shard 2 before any test ran: `dependency failed to start:
 * container ythril-mongo-b exited (2)`, and the container's own log ended in `panic: error initializing: error stopping server
 * processes: [/opt/mongot/mongot] error waiting for process to exit: exit status 1`. The same tree passed its Full run and the rerun of
 * the same run, so the boot is flaky in the image, not in the code; one such boot turned main red with no defect to fix.
 *
 * ## What it holds
 *
 * - The starter (`testing/_init/start-test-stack.mjs`) retries for the planted panic line and removes the dead container and the
 *   volumes its mounts name, and retries for nothing else: a port in use, another panic, a container that exited with no log.
 * - Every `docker compose ... up` of the test compose file in the CI workflow and in the package scripts runs through the starter,
 *   found by the shared start-set reader, so a new start that skips it fails here.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { importOrFail } from '../_shared/import-or-fail.mjs';
import { loadCi, jobEntries, stepsOf, shellOf, shellCommands } from '../_shared/ci-workflow.mjs';
import { startsComposeStack } from '../_shared/compose-start-sets.mjs';
import { REPO_ROOT } from './_sources.mjs';

const STARTER = 'testing/_init/start-test-stack.mjs';
const TEST_COMPOSE = 'testing/docker-compose.test.yml';
const starter = () => importOrFail(STARTER, 'the test stack start that retries only the mongo first-start death');

/** The panic line from the dead container's own log (main run 46781621466, Integration shard 2), and the lines around it. */
const MONGOT_PANIC_LOG = [
  '{"t":{"$date":"2026-12-02T00:51:12.100+00:00"},"s":"I","c":"CONTROL","id":20698,"msg":"***** SERVER RESTARTED *****"}',
  '',
  'panic: error initializing: error stopping server processes: [/opt/mongot/mongot] error waiting for process to exit: exit status 1',
  '',
  'goroutine 1 [running]:',
  'main.main()',
  '\t/app/cmd/runner/main.go:65 +0x165',
].join('\n');

const UP = ['docker', 'compose', '-p', 'ythril-test', '-f', TEST_COMPOSE, 'up', '-d', '--wait', 'ythril-a', 'ythril-b'];

/**
 * A fake Docker and a fake command runner: `exits` is the status of each start in turn, `dead` the exited containers of the project
 * after each failed start, each `{ id, log, volumes }`. Records every call.
 */
function fakes({ exits, dead = [] }) {
  const calls = { runs: 0, docker: [], log: [] };
  let failed = 0;
  const run = (argv) => {
    assert.deepEqual(argv, UP, 'the start command runs unchanged');
    const status = exits[calls.runs++] ?? 0;
    return status;
  };
  const docker = (args) => {
    calls.docker.push(args);
    const containers = dead[Math.min(failed, dead.length - 1)] ?? [];
    if (args[0] === 'ps') {
      failed++;
      return { status: 0, stdout: containers.map((c) => c.id).join('\n') };
    }
    const byId = (id) => dead.flat().find((c) => c.id === id);
    if (args[0] === 'logs') return { status: 0, stdout: '', stderr: byId(args.at(-1))?.log ?? '' };
    if (args[0] === 'inspect') return { status: 0, stdout: (byId(args.at(-1))?.volumes ?? []).join(' ') };
    return { status: 0, stdout: '' };
  };
  const log = (line) => calls.log.push(line);
  return { run, docker, log, calls };
}

const MONGO_B = { id: 'c0ffee01', log: MONGOT_PANIC_LOG, volumes: ['ythril-test_ythril-mongo-b-data', 'ythril-test_ythril-mongo-b-configdb', 'ythril-test_ythril-mongo-b-mongot'] };

describe('the test stack start retries only the mongo first-start death', () => {
  it('the mongot stop panic is the death the starter knows, and other ends are not', async () => {
    const { isMongoFirstStartDeath } = await starter();
    assert.equal(isMongoFirstStartDeath(MONGOT_PANIC_LOG), true);
    assert.equal(isMongoFirstStartDeath('Error starting userland proxy: listen tcp4 0.0.0.0:27117: bind: address already in use'), false);
    assert.equal(isMongoFirstStartDeath('panic: runtime error: invalid memory address or nil pointer dereference'), false);
    assert.equal(isMongoFirstStartDeath(''), false);
  });

  it('a start whose mongo died with the panic removes that container and its volumes, names the retry, and starts again', async () => {
    const { startTestStack } = await starter();
    const f = fakes({ exits: [1, 0], dead: [[MONGO_B]] });
    const status = startTestStack(UP, f);
    assert.equal(status, 0);
    assert.equal(f.calls.runs, 2, 'the start ran twice');
    assert.ok(f.calls.docker.some((a) => a[0] === 'rm' && a.includes(MONGO_B.id)), `the dead container is removed: ${JSON.stringify(f.calls.docker)}`);
    const removedVolumes = f.calls.docker.filter((a) => a[0] === 'volume' && a[1] === 'rm').flatMap((a) => a.slice(2)).filter((w) => !w.startsWith('-'));
    assert.deepEqual(removedVolumes.sort(), [...MONGO_B.volumes].sort(), 'every volume the dead container mounted is removed, and no other');
    assert.ok(f.calls.docker.some((a) => a[0] === 'ps' && a.includes('label=com.docker.compose.project=ythril-test')),
      'only the test project\'s containers are looked at');
    assert.ok(f.calls.log.some((l) => /retry 1 of 2/.test(l) && l.includes(MONGO_B.id)), `the retry is named: ${JSON.stringify(f.calls.log)}`);
  });

  it('a start that fails for any other reason ends at once with the command\'s status', async () => {
    const { startTestStack } = await starter();
    for (const other of [
      [],
      [{ id: 'beef0002', log: 'panic: runtime error: invalid memory address or nil pointer dereference', volumes: ['ythril-test_x'] }],
      [{ id: 'beef0003', log: '', volumes: [] }],
    ]) {
      const f = fakes({ exits: [17, 0], dead: [other] });
      assert.equal(startTestStack(UP, f), 17, `the command's own status for ${JSON.stringify(other)}`);
      assert.equal(f.calls.runs, 1, 'no second start');
      assert.ok(!f.calls.docker.some((a) => a[0] === 'rm' || (a[0] === 'volume' && a[1] === 'rm')), 'nothing removed');
    }
  });

  it('a mongo that dies the same way three times ends the start after the second retry', async () => {
    const { startTestStack } = await starter();
    const f = fakes({ exits: [1, 1, 1, 0], dead: [[MONGO_B], [MONGO_B], [MONGO_B]] });
    assert.equal(startTestStack(UP, f), 1);
    assert.equal(f.calls.runs, 3, 'one start and two retries');
    assert.ok(f.calls.log.some((l) => /retry 2 of 2/.test(l)));
  });

  it('a start that names no compose project is refused before it runs, so no other project\'s container is ever removed', async () => {
    const { startTestStack } = await starter();
    const f = fakes({ exits: [0] });
    assert.throws(() => startTestStack(['docker', 'compose', '-f', TEST_COMPOSE, 'up', '-d'], f), /project/);
    assert.equal(f.calls.runs, 0);
  });

  it('every start of the test compose file in CI and in the package scripts runs through the starter', () => {
    const starts = [];
    for (const { id, job } of jobEntries(loadCi())) {
      for (const step of stepsOf(job)) {
        for (const command of shellCommands(shellOf(step))) {
          if (startsComposeStack(command) && command.includes(TEST_COMPOSE)) starts.push({ where: `ci.yml ${id}`, command });
        }
      }
    }
    const scripts = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')).scripts;
    for (const [name, script] of Object.entries(scripts)) {
      for (const command of shellCommands(script)) {
        if (startsComposeStack(command) && command.includes(TEST_COMPOSE)) starts.push({ where: `package.json ${name}`, command });
      }
    }
    assert.ok(starts.length >= 6, `found ${starts.length} starts of ${TEST_COMPOSE}; the four CI jobs and test:up, test:up:rebuild are six`);
    const bare = starts.filter((s) => !s.command.startsWith(`node ${STARTER} docker compose`));
    assert.deepEqual(bare.map((s) => s.where), [], `each start runs as \`node ${STARTER} docker compose ...\``);
  });
});
