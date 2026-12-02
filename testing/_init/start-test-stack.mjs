#!/usr/bin/env node
/**
 * Start the test stack with the command given, and start it again when, and only when, a mongodb-atlas-local container died inside its
 * own first-start restart (Q-1036).
 *
 * Usage: node testing/_init/start-test-stack.mjs docker compose -p <project> -f testing/docker-compose.test.yml up -d --wait ...
 *
 * ## What it prevents
 *
 * Main's push run 46781621466 went red before any test ran: the image's runner stops mongod and mongot once while it initialises, and
 * there mongot did not exit, so the runner panicked (`panic: error initializing: error stopping server processes: [/opt/mongot/mongot]
 * error waiting for process to exit`) and the container exited. Compose then failed the whole start (`dependency failed to start:
 * container ythril-mongo-b exited (2)`). The same tree passed on its Full run and on a rerun: the boot is flaky in the image, so one such
 * boot turned main red with nothing to fix.
 *
 * ## What it decides
 *
 * - The command runs unchanged, its output straight to this process's. It must name its compose project (`-p`/`--project-name`): only
 *   that project's exited containers are looked at, so a container of another project (the owner's instance) is never removed.
 * - When the command fails, each exited container of the project whose log holds the panic is removed with the volumes its own mounts
 *   name (they are named per service in the compose file, and a half-initialised one would fail the next start), the retry is said, and
 *   the command runs again: at most {@link MAX_RETRIES} times.
 * - Any other failure, or a failure after the last retry, ends the start with the command's own status.
 */
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

/** How many times a start is run again after the mongo first-start death. */
export const MAX_RETRIES = 2;

/** The panic the mongodb-atlas-local runner prints when mongot does not stop during its first-start restart. */
const MONGOT_STOP_PANIC = /panic: error initializing: error stopping server processes: \[\/opt\/mongot\/mongot\] error waiting for process to exit/;

/** Whether a container's log ends in the mongot stop panic of the image's first-start restart. */
export const isMongoFirstStartDeath = (logText) => MONGOT_STOP_PANIC.test(String(logText ?? ''));

/** The compose project a `docker compose` command names, or undefined. */
function projectOf(argv) {
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].split(/=(.*)/s);
    if (flag === '-p' || flag === '--project-name') return inline ?? argv[i + 1];
  }
  return undefined;
}

/** The exited containers of the project that died with the panic, each `{ id, volumes }`. */
function deadMongos(project, docker) {
  const listed = docker(['ps', '-a', '-q', '--filter', `label=com.docker.compose.project=${project}`, '--filter', 'status=exited']);
  const ids = String(listed.stdout ?? '').split(/\s+/).filter(Boolean);
  const dead = [];
  for (const id of ids) {
    const logs = docker(['logs', '--tail', '400', id]);
    if (!isMongoFirstStartDeath(`${logs.stdout ?? ''}\n${logs.stderr ?? ''}`)) continue;
    const mounts = docker(['inspect', '--format', '{{range .Mounts}}{{if eq .Type "volume"}}{{.Name}} {{end}}{{end}}', id]);
    dead.push({ id, volumes: String(mounts.stdout ?? '').split(/\s+/).filter(Boolean) });
  }
  return dead;
}

/**
 * Run the start command `argv`; on the mongo first-start death, remove the dead containers and their volumes and run it again, at most
 * {@link MAX_RETRIES} times. Returns the last run's exit status.
 *
 * @param {string[]} argv the `docker compose ... up ...` command, as words
 * @param {{ run: (argv: string[]) => number, docker: (args: string[]) => { status: number, stdout?: string, stderr?: string }, log: (line: string) => void }} io
 */
export function startTestStack(argv, { run, docker, log }) {
  const project = projectOf(argv);
  if (!project) throw new Error(`start-test-stack: the command names no compose project (-p): ${argv.join(' ')}`);
  let status = run(argv);
  for (let retry = 1; status !== 0 && retry <= MAX_RETRIES; retry++) {
    const dead = deadMongos(project, docker);
    if (dead.length === 0) return status;
    for (const { id, volumes } of dead) {
      log(`start-test-stack: retry ${retry} of ${MAX_RETRIES}: container ${id} died in its first-start restart (mongot stop panic); removing it and its volumes ${volumes.join(', ') || '(none)'}`);
      docker(['rm', '-f', id]);
      if (volumes.length) docker(['volume', 'rm', '-f', ...volumes]);
    }
    status = run(argv);
  }
  return status;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const argv = process.argv.slice(2);
  const run = ([cmd, ...args]) => spawnSync(cmd, args, { stdio: 'inherit' }).status ?? 1;
  const docker = (args) => {
    const r = spawnSync('docker', args, { encoding: 'utf8' });
    return { status: r.status ?? 1, stdout: r.stdout, stderr: r.stderr };
  };
  process.exit(startTestStack(argv, { run, docker, log: (line) => console.error(line) }));
}
