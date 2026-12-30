/**
 * The members of a mesh a test plays, each one a child process (`_q624-mesh-instance.mjs`), and the calls the test makes on them.
 *
 * Extracted at its second site. It answers one question: how does a test start several instances of the server and ask each of them something?
 * What a member can be asked, and what about it is real, stands in the header of the child's file.
 *
 * ## What it prevents
 *
 * A call that is never answered fails by its name after 60 s, and a child that ends before it is ready fails its start, so neither holds the run
 * until the runner's own limit. The name of a member's database is written by the test, as a literal: the sweep that keeps two test files off one
 * database (`_harness-names.mjs`) follows it from there through {@link startMember}.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const CHILD = path.join(path.dirname(fileURLToPath(import.meta.url)), '_q624-mesh-instance.mjs');
const ANSWER_MS = 60_000;
const STOP_MS = 5_000;

/** The instance id of the member whose database is `suite`, as the harness derives it. */
export const memberIdOf = (suite) => `${suite}-receiver`;

/** A club network over the members `ids` (`{ name: instanceId }`), as the member `me` sees it: the others are its members. */
export const clubNetworkOf = (netId, space, ids, me) => ({
  id: netId, label: 'Mesh', type: 'club', origin: 'joined', votes: [], votingDeadlineHours: 24, spaces: [space],
  members: Object.entries(ids).filter(([name]) => name !== me)
    .map(([name, instanceId]) => ({ instanceId, label: name.toUpperCase(), url: 'http://192.0.2.1:9', tokenHash: 'x', direction: 'both' })),
});

/**
 * Start one member and answer it once it is ready.
 *
 * @param {{ suite: string, name: string, space: string, networks: object[] }} options  `suite` names its database, `name` is what failures call it
 * @returns {Promise<{ id: string, call: (op: string, args?: object) => Promise<any>, stop: () => Promise<void> }>}
 */
export async function startMember({ suite, name, space, networks }) {
  const pending = new Map();
  let serial = 0;
  const child = spawn(process.execPath, [CHILD], {
    env: { ...process.env, MESH_SUITE: suite, MESH_SPACE: space, MESH_NETWORKS: JSON.stringify(networks) },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  await new Promise((resolve, reject) => {
    child.once('exit', (code) => reject(new Error(`instance ${name} exited ${code} before it was ready`)));
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      let msg; try { msg = JSON.parse(line); } catch { return; }
      if (msg.ready) { resolve(); return; }
      const asked = pending.get(msg.rid);
      if (!asked) return;
      pending.delete(msg.rid);
      clearTimeout(asked.timer);
      if (msg.error) asked.reject(new Error(`${name}: ${msg.error}`)); else asked.resolve(msg.result);
    });
  });
  return {
    id: memberIdOf(suite),
    call(op, args = {}) {
      const rid = ++serial;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(rid); reject(new Error(`instance ${name} did not answer '${op}' in ${ANSWER_MS / 1000} s`)); }, ANSWER_MS);
        pending.set(rid, { resolve, reject, timer });
        child.stdin.write(`${JSON.stringify({ rid, op, ...args })}\n`);
      });
    },
    async stop() {
      if (child.exitCode !== null) return;
      child.stdin.end();
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, STOP_MS);
        child.once('exit', () => { clearTimeout(timer); resolve(); });
      });
    },
  };
}
