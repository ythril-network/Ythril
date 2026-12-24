/**
 * Wipe the bind-mounted per-instance config so the test stack boots a genuine
 * FIRST-RUN instance — exactly like CI, which starts from a fresh checkout with
 * empty config dirs (see .github/workflows/ci.yml).
 *
 * Why this matters: the instance's config.json is gitignored and lives on the host
 * via a bind mount (testing/sync/configs/<x> -> /config). `docker compose down -v`
 * removes Docker volumes but NOT this host bind mount, so a persisted config.json
 * makes the instance boot NON-first-run. That masks first-run-only bugs (e.g.
 * background workers that were gated on `!isFirstRun`) locally while CI — always
 * first-run — fails. Running this before `up` keeps local and CI in lockstep.
 *
 * `testing/_init/stack-down.mjs` (the one take-down of the stack, run first by `test:up`) wipes the configs of the instances whose container it
 * removed, and keeps those of an instance another session holds; this script, which runs after it, wipes all four. A start is refused while
 * anything of the stack is held, so by the time this runs nothing is.
 */
import fs from 'node:fs';
import path from 'node:path';

/**
 * The user the instance runs as in its container: `node` of the official Node image, which the Dockerfile ends on. `--instance-uid=<uid>` names
 * another one, so a test of the folders' rights can name the user it runs as. Any other argument is refused before a folder is made.
 */
let instanceUid = 1000;
for (const arg of process.argv.slice(2)) {
  const uid = /^--instance-uid=(\d+)$/.exec(arg)?.[1];
  if (uid === undefined) {
    console.error(`reset-test-configs: ${arg} is not --instance-uid=<uid>`);
    process.exit(2);
  }
  instanceUid = Number(uid);
}

const instances = ['a', 'b', 'c', 'd'];
let removed = 0;
for (const x of instances) {
  const dir = path.join('testing', 'sync', 'configs', x);
  // Made here, before the start: Docker on Linux makes a missing mount source itself, owned by root, and the instance cannot write its first
  // config.json there. Opened to every user only when this one is not the instance's: the folders come to hold the test tokens.
  fs.mkdirSync(dir, { recursive: true });
  try {
    if (process.getuid !== undefined && process.getuid() !== instanceUid) fs.chmodSync(dir, 0o777);
    fs.accessSync(dir, fs.constants.W_OK);
  } catch (err) {
    console.error(`${dir} belongs to another user (Docker made it at an earlier start), so the instance cannot write its config there: remove the folder and start again. ${err.message}`);
    process.exit(1);
  }
  for (const f of fs.readdirSync(dir)) {
    fs.unlinkSync(path.join(dir, f));
    removed++;
  }
}
console.log(`Test configs wiped (${removed} file(s)) — instances will boot first-run (CI parity).`);
