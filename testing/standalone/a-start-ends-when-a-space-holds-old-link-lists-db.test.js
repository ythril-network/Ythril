/**
 * The server does not start over a space that still holds its links in the form from before 5.0, and says which, why and what to do last.
 *
 * ## The defect
 *
 * Before 5.0 a link was an id in a list on the record. No start of this version converts such a list, and no writer of this version knows it:
 * a server that served the space lost links for good at the first merge, delete or copy that did not see them.
 *
 * ## The rule
 *
 * The real entry process (`server/dist/index.js`) asks every space before any service runs. When one must not be served:
 *
 * - the process ends with exit code 1, and its last line names the space, the reason and the step;
 * - the list, the space's records, its collections and its row in the settings file are as they were;
 * - nothing ever listened: a preloaded module writes a line at the first `listen` of the process, whatever port it is for;
 * - the next start says the same and writes nothing, so a container that is started again and again changes nothing.
 *
 * Without such a list the same instance is served, and the same preloaded module says so: the control of the third point.
 *
 * Which spaces stop a start is `a-start-is-stopped-by-each-space-that-must-not-be-served-db.test.js`.
 *
 * Run: `node --test testing/standalone/a-start-ends-when-a-space-holds-old-link-lists-db.test.js` (a Mongo the harness accepts, a prior
 * `npm run build` in server/).
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openTestMongo, closeTestMongo, mongoSkipReason, testMongoUri } from './_mongo-harness.mjs';
import { closedLoopbackPort } from '../_shared/closed-port.mjs';
import { testChildEnv } from '../_shared/test-child-env.mjs';
import { waitFor } from '../_shared/wait-for.mjs';

const skip = await mongoSkipReason();
const SUITE = 'startends';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-start-ends-'));
const CONFIG = path.join(root, 'config.json');
// The loader reads CONFIG_PATH when it is first imported, which the harness does.
process.env['CONFIG_PATH'] = CONFIG;
process.env['DATA_ROOT'] = path.join(root, 'data');

const ENTRY = fileURLToPath(new URL('../../server/dist/index.js', import.meta.url));
const ENTITY = 'aaaaaaaa-0000-4000-8000-000000000071';
const OLD = 'holds-an-old-list';
const CLEAN = 'holds-none';
/** The time one start may take: loading the modules alone takes about ten seconds on a busy machine. */
const START_MS = 120_000;
const T = { timeout: 2 * START_MS };

const LISTENS = 'THE PROCESS LISTENS';
const SAYS_WHEN_IT_LISTENS = `data:text/javascript,${encodeURIComponent(
  `import net from 'node:net'; const real = net.Server.prototype.listen; `
  + `net.Server.prototype.listen = function (...args) { process.stderr.write('${LISTENS}\\n'); return Reflect.apply(real, this, args); };`,
)}`;

let mongo, db;
let starts = 0;

/** One start of the real entry process, until it ended or listens. Both its streams go into one file, so its last line is the last it wrote. */
async function start() {
  const port = await closedLoopbackPort();
  const file = path.join(root, `start-${++starts}.log`);
  const to = fs.openSync(file, 'a');
  const child = spawn(process.execPath, ['--import', SAYS_WHEN_IT_LISTENS, ENTRY], {
    env: testChildEnv({ PORT: String(port), MONGO_URI: testMongoUri(`ythril_harness_${SUITE}`), CONFIG_PATH: CONFIG, DATA_ROOT: process.env['DATA_ROOT'] }),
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
  return { port, child, said, stop, lastLine: () => said().trimEnd().split('\n').at(-1) };
}

/** Everything the space has in the database: each collection's name with its records. */
async function held(space) {
  const names = (await db.listCollections({}, { nameOnly: true }).toArray()).map(c => c.name).filter(n => n.startsWith(`${space}_`)).sort();
  return Object.fromEntries(await Promise.all(names.map(async n => [n, await db.collection(n).find({}).sort({ _id: 1 }).toArray()])));
}
const savedRow = (space) => JSON.parse(fs.readFileSync(CONFIG, 'utf8')).spaces.find(s => s.id === space);

/** The start ended by itself, for the old list, and served nobody. */
function endedForTheList(run) {
  assert.ok(!run.said().includes(LISTENS), `the server went on to serve a space whose links are still in an old list:\n${run.said().slice(-1200)}`);
  assert.equal(run.child.exitCode, 1, run.said().slice(-1200));
  const last = run.lastLine();
  assert.match(last, /FATAL/, `the last line is not the reason: ${last}`);
  assert.ok(last.includes(OLD), `the last line does not name the space: ${last}`);
  assert.ok(!last.includes(CLEAN), `the last line names a space that holds nothing old: ${last}`);
  assert.match(last, /before 5\.0/, `the last line does not say why: ${last}`);
  assert.match(last, /6\.5/, `the last line does not say what to do: ${last}`);
}

describe('a start over a space with an old link list ends (the real entry process)', { skip }, () => {
  before(async () => {
    mongo = await openTestMongo(SUITE);
    db = mongo.getDb();
    await db.collection(`${OLD}_facts`).insertMany([
      { _id: 'f-1', spaceId: OLD, fact: 'a fact', seq: 1 },
      { _id: 'f-2', spaceId: OLD, fact: 'a fact with a link', entityIds: [ENTITY], seq: 2 },
    ]);
    await db.collection(`${OLD}_entities`).insertOne({ _id: ENTITY, spaceId: OLD, name: 'E', type: 'thing', seq: 3 });
    await db.collection(`${CLEAN}_facts`).insertOne({ _id: 'f-1', spaceId: CLEAN, fact: 'a fact', seq: 1 });
    fs.writeFileSync(CONFIG, JSON.stringify({
      instanceId: 'start-ends-test', instanceLabel: 'test', tokens: [], networks: [],
      spaces: [
        { id: 'general', label: 'General', builtIn: true, folders: [], completeLinkage: true },
        { id: CLEAN, label: CLEAN, folders: [], meta: { suppressEmbeddings: true } },
        { id: OLD, label: OLD, folders: [], meta: { suppressEmbeddings: true } },
      ],
    }), { mode: 0o600 });
  });
  after(async () => {
    await closeTestMongo();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('with exit code 1, the reason in its last line, nothing listening and nothing of the space changed', T, async () => {
    const [data, row] = [await held(OLD), savedRow(OLD)];
    const run = await start();
    try {
      endedForTheList(run);
      assert.deepEqual(await held(OLD), data, 'the start changed the records or the collections of the space');
      assert.deepEqual(savedRow(OLD), row, 'the start changed the row of the space');
    } finally { await run.stop(); }
  });

  it('and the start after it says the same and writes nothing', T, async () => {
    const [data, settings] = [await held(OLD), fs.readFileSync(CONFIG, 'utf8')];
    const run = await start();
    try {
      endedForTheList(run);
      assert.deepEqual(await held(OLD), data);
      assert.equal(fs.readFileSync(CONFIG, 'utf8'), settings, 'a start that ends again wrote the settings file again');
    } finally { await run.stop(); }
  });

  it('while the same instance without the list is served, and answers that it is well', T, async () => {
    await db.collection(`${OLD}_facts`).updateOne({ _id: 'f-2' }, { $unset: { entityIds: '' } });
    const run = await start();
    try {
      assert.ok(run.said().includes(LISTENS), `an instance without an old list was not served:\n${run.said().slice(-1500)}`);
      let status = 0;
      await waitFor(async () => { status = (await fetch(`http://127.0.0.1:${run.port}/health`)).status; return true; }, 30_000, 100, undefined,
        { what: 'the health door to answer', tolerate: (err) => err instanceof TypeError });
      assert.equal(status, 200);
      assert.doesNotMatch(run.said(), /FATAL/);
      assert.equal(savedRow(OLD).completeLinkage, true, 'a space without old lists was not marked');
    } finally { await run.stop(); }
  });
});
