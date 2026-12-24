/**
 * The start of the test stack makes each instance's config folder, writable by the instance, before Docker does.
 *
 * ## What it prevents
 *
 * `docker-compose.test.yml` mounts `testing/sync/configs/<x>` as `/config`, and git does not track those folders. In a fresh checkout they are
 * missing, and Docker on Linux makes a missing mount source itself, owned by root. The instance runs as uid 1000 and could not write its first
 * `config.json`: `POST /api/setup` answered `500 Internal server error` on all four instances, and no stack suite ran. CI makes the folders in its own
 * steps, so only a local start met it. `testing/_init/reset-test-configs.mjs` runs before every local start, so it makes them.
 *
 * ## Cases
 *
 *  1. In a checkout without the folders, the script makes all four, and the instance's user may write in them.
 *  2. A folder that stands with a config in it is emptied and stays, writable by the instance's user.
 *  3. Started by the instance's own user, the script opens no folder to other users: the folders come to hold the test tokens. The case tells the
 *     script that the user it runs as is the instance's, so it holds for every user and is skipped for none.
 *  4. An argument the script cannot read is refused by name, before it makes a folder.
 *
 * Red before the fix: 1 and 3 leave no folder behind; 2 keeps the folder's mode as it was (red for a user other than the instance's).
 *
 * Run: node --test testing/standalone/the-test-stack-start-makes-the-config-folders-an-instance-can-write.test.js
 */
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '_init', 'reset-test-configs.mjs');
const INSTANCES = ['a', 'b', 'c', 'd'];
const INSTANCE_UID = 1000;
const POSIX = process.platform !== 'win32';
const made = [];

/** An empty checkout root; the script works on the folder it is started in. */
function checkout() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-stack-configs-'));
  made.push(root);
  return root;
}
const folder = (root, x) => path.join(root, 'testing', 'sync', 'configs', x);
const start = (root, args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: root, encoding: 'utf8', timeout: 60_000 });
function reset(root, args = []) {
  const r = start(root, args);
  assert.equal(r.status, 0, `the script ended ${r.status}: ${r.stdout}${r.stderr}`);
}
/** May the instance's user write in `dir`: as its owner, or as anybody. */
function instanceMayWrite(dir) {
  const { uid, mode } = fs.statSync(dir);
  return uid === INSTANCE_UID ? (mode & 0o700) === 0o700 : (mode & 0o007) === 0o007;
}

describe('the test stack start makes the config folders an instance can write', () => {
  afterEach(() => { for (const root of made.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

  it('1. a checkout without the folders gets all four, writable by the instance', () => {
    const root = checkout();
    reset(root);
    for (const x of INSTANCES) {
      assert.ok(fs.existsSync(folder(root, x)), `configs/${x} was not made: Docker would make it, owned by root`);
      if (POSIX) assert.ok(instanceMayWrite(folder(root, x)), `configs/${x} is not writable by the instance's user`);
    }
  });

  it('2. a folder holding a config is emptied, stays, and is writable by the instance', () => {
    const root = checkout();
    fs.mkdirSync(folder(root, 'a'), { recursive: true });
    fs.chmodSync(folder(root, 'a'), 0o755);
    fs.writeFileSync(path.join(folder(root, 'a'), 'config.json'), '{}');
    reset(root);
    assert.deepEqual(fs.readdirSync(folder(root, 'a')), [], 'the old config stayed: the instance would not boot first-run');
    if (POSIX) assert.ok(instanceMayWrite(folder(root, 'a')), 'configs/a is not writable by the instance\'s user');
  });

  it('3. started by the instance\'s own user, no folder is opened to other users', () => {
    const root = checkout();
    reset(root, POSIX ? [`--instance-uid=${process.getuid()}`] : []);
    for (const x of INSTANCES) {
      assert.ok(fs.existsSync(folder(root, x)), `configs/${x} was not made`);
      if (POSIX) assert.equal(fs.statSync(folder(root, x)).mode & 0o002, 0, `configs/${x} may be written by every user of the computer, with the test tokens in it`);
    }
  });

  it('4. an argument the script cannot read is refused, and no folder is made', () => {
    for (const arg of ['--instance-uid=', '--instance-uid=node', '--instance-uid=-1', '--instance-user=1000']) {
      const root = checkout();
      const r = start(root, [arg]);
      assert.equal(r.status, 2, `${arg}: the script ended ${r.status}: ${r.stdout}${r.stderr}`);
      assert.ok(r.stderr.includes(arg), `the refusal does not name ${arg}: ${r.stderr}`);
      assert.deepEqual(fs.readdirSync(root), [], `${arg}: a folder was made all the same`);
    }
  });
});
