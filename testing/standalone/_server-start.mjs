/**
 * One start of the real entry process (`server/dist/index.js`), until it ended or listens, and everything it said.
 *
 * ## The question it answers
 *
 * "Does this data and this settings file let the server start, and what is the last thing it says when not?" It is asked by every test of what a
 * start does before the first service runs, where a call of one function would leave out what stands before and behind it.
 *
 * ## What it prevents
 *
 * - **A start that listened for a moment and ended afterwards reads as one that never served.** A preloaded module writes a line at the first
 *   `listen` of the process, whatever port it is for.
 * - **The last line of one stream is not the last line written.** Both streams go into one file, so `lastLine` is the last the process wrote.
 * - **A process that outlives its test.** `stop` ends it and waits for the end; a start that neither ended nor listened in time is ended too.
 *
 * Requires a prior `npm run build` in server/, and `CONFIG_PATH` and `DATA_ROOT` in the environment of the test.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { testMongoUri } from './_mongo-harness.mjs';
import { closedLoopbackPort } from '../_shared/closed-port.mjs';
import { testChildEnv } from '../_shared/test-child-env.mjs';
import { waitFor } from '../_shared/wait-for.mjs';

const ENTRY = fileURLToPath(new URL('../../server/dist/index.js', import.meta.url));
/** The time one start may take: loading the modules alone takes about ten seconds on a busy machine. */
export const START_MS = 120_000;

/** The line that says that the process began to listen. */
export const LISTENS = 'THE PROCESS LISTENS';
const SAYS_WHEN_IT_LISTENS = `data:text/javascript,${encodeURIComponent(
  `import net from 'node:net'; const real = net.Server.prototype.listen; `
  + `net.Server.prototype.listen = function (...args) { process.stderr.write('${LISTENS}\\n'); return Reflect.apply(real, this, args); };`,
)}`;

let starts = 0;

/** Start the server on the database of `suite` (`openTestMongo`); its output goes into a file under `root`. */
export async function startServer({ root, suite }) {
  const port = await closedLoopbackPort();
  const file = path.join(root, `start-${++starts}.log`);
  const to = fs.openSync(file, 'a');
  const child = spawn(process.execPath, ['--import', SAYS_WHEN_IT_LISTENS, ENTRY], {
    env: testChildEnv({ PORT: String(port), MONGO_URI: testMongoUri(`ythril_harness_${suite}`), CONFIG_PATH: process.env['CONFIG_PATH'], DATA_ROOT: process.env['DATA_ROOT'] }),
    stdio: ['ignore', to, to],
  });
  fs.closeSync(to);
  const ended = () => child.exitCode !== null || child.signalCode !== null;
  const said = () => fs.readFileSync(file, 'utf8');
  const stop = async () => {
    if (!ended()) child.kill('SIGKILL');
    await waitFor(ended, 30_000, 50, undefined, { what: 'the killed server to end' });
  };
  try {
    await waitFor(() => ended() || said().includes(LISTENS), START_MS, 100, () => said().slice(-1500), { what: 'the start to end or to listen' });
  } catch (err) { await stop(); throw err; }
  return { port, child, said, stop, listened: () => said().includes(LISTENS), lastLine: () => said().trimEnd().split('\n').at(-1) };
}
