/**
 * The booted app beside a hand that edits `config.json`: when the server looks at the file is the test's to say.
 *
 * ## The question it answers
 *
 * "Another hand changed the settings file. Which part of the server met the edit first, and what did the server make of it?" The watcher polls every
 * two seconds, so a test that lets it run cannot say whether the watcher, a reload it asked for or another write took the edit in.
 *
 * ## What it prevents
 *
 * - **A poll that nobody asked for.** `fs.watchFile` is replaced before the app starts, so the watcher looks when `poll` says so and at no other time.
 * - **An edit made on a stale copy.** `edit` waits for the background flush, reads the file as it stands, changes it and writes it back, as an editor does.
 * - **An answer read before its work ended.** `reloadsSettled` waits for every reload the server started by itself.
 *
 * Old lists are planted straight into the database, because no door of this version writes one.
 *
 * Requires a prior `npm run build` in server/.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { openB81cDoor } from './_b81c-door.mjs';
import { backgroundSettled } from '../_shared/background-settled.mjs';

export const ENTITY = 'aaaaaaaa-0000-4000-8000-000000000061';
export const OTHER_ENTITY = 'aaaaaaaa-0000-4000-8000-000000000062';
export const FACT = 'bbbbbbbb-0000-4000-8000-000000000061';
/** The code a write is refused with while its space was not asked for links from before 5.0. */
export const NOT_ASKED = 'space_being_checked';

const CONFIG = process.env['CONFIG_PATH'];
export const saved = () => JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
export const savedRow = (id) => saved().spaces.find(s => s.id === id);
/** The row a hand writes for a space; `over` adds to it. */
export const byHand = (id, over = {}) => ({ id, label: `By hand ${id}`, folders: [], meta: { suppressEmbeddings: true }, ...over });

/** Every reload that the server started by itself has ended. */
export const reloadsSettled = () => backgroundSettled({ kind: 'config-reload' }, { what: 'the reloads of the settings file', timeout: 60_000 });

/** While `fn` runs, no write of the settings file succeeds: its temporary file is a directory, which fails for every user. */
export async function whileUnwritable(fn) {
  const blocked = `${CONFIG}.tmp`;
  fs.mkdirSync(blocked);
  try { return await fn(); } finally { fs.rmSync(blocked, { recursive: true, force: true }); }
}

/** Open the app over the served space `home`, with nobody polling the file. `close` gives `fs` its own functions back. */
export async function openEditedServer({ name, networks = [], spaces = ['home'] }) {
  const [realWatch, realUnwatch] = [fs.watchFile, fs.unwatchFile];
  let listener;
  fs.watchFile = (_file, _opts, fn) => { listener = fn; };
  fs.unwatchFile = () => {};
  const restore = () => { fs.watchFile = realWatch; fs.unwatchFile = realUnwatch; };
  let door;
  try { door = await openB81cDoor({ name, spaces, networks, app: true }); } catch (err) { restore(); throw err; }
  assert.equal(typeof listener, 'function', 'the app does not watch the settings file');
  const db = door.mongo.getDb();
  const loader = await import('../../server/dist/config/loader.js');
  const gate = await import('../../server/dist/spaces/space-write-gate.js');

  /** What a write of `id` is refused with, now and in this turn; null when the space takes writes. */
  const refusalOf = (id) => { try { gate.assertSpaceTakesWrites(id); return null; } catch (err) { return { code: err.code, message: err.message }; } };

  return {
    door, db, loader, refusalOf,
    /** Change the file as another hand does. The server has not looked at it when this ends. */
    async edit(change) {
      await loader.flushConfig();
      const file = saved();
      change(file);
      fs.writeFileSync(CONFIG, JSON.stringify(file, null, 2), { mode: 0o600 });
    },
    /** One look of the watcher, with the reload that it starts. */
    async poll() { listener({ mtimeMs: Date.now() }, { mtimeMs: 0 }); await reloadsSettled(); },
    reload: () => door.rest('POST', '/api/admin/reload-config', {}),
    /** A fact with a link in an old list, which is the only copy of it, in `collection`, and the entities of `id`: the one it names and another. */
    async plantOldList(id, collection = `${id}_facts`) {
      await db.collection(collection).insertOne({ _id: FACT, spaceId: id, fact: 'a fact with a link', type: 'note', entityIds: [ENTITY], seq: 1 });
      await db.collection(`${id}_entities`).insertMany([ENTITY, OTHER_ENTITY].map((_id, i) => (
        { _id, spaceId: id, name: `E${i}`, type: 'thing', tags: [], properties: {}, seq: 2 + i })));
    },
    dropLists: (id, collection = `${id}_facts`) => db.collection(collection).updateMany({}, { $unset: { entityIds: '' } }),
    /** Every collection of `id` with its records. */
    async held(id) {
      const names = (await db.listCollections({}, { nameOnly: true }).toArray()).map(c => c.name).filter(n => n.startsWith(`${id}_`)).sort();
      return Object.fromEntries(await Promise.all(names.map(async n => [n, await db.collection(n).find({}).sort({ _id: 1 }).toArray()])));
    },
    /** Hold that `id` takes no write now, for the reason that it was not asked. */
    closed(id, when) {
      const refusal = refusalOf(id);
      assert.equal(refusal?.code, NOT_ASKED, `'${id}' ${when}: ${refusal ? `refused with ${refusal.code}, ${refusal.message}` : 'it takes writes'}`);
      assert.ok(refusal.message.includes(`'${id}'`), `the refusal does not name the space: ${refusal.message}`);
    },
    /** Hold that `id` is served: the file marks it, and a write through a door lands. */
    async served(id, when) {
      assert.equal(refusalOf(id), null, `'${id}' ${when}: a write is refused, ${JSON.stringify(refusalOf(id))}`);
      assert.equal(savedRow(id)?.completeLinkage, true, `'${id}' ${when}: the settings file does not mark it`);
      const answer = await door.mcp('save_entity', { space: id, name: `written ${when}`, type: 'thing' });
      assert.equal(answer.isError, false, `'${id}' ${when}: ${answer.text}`);
      assert.equal(await db.collection(`${id}_entities`).countDocuments({ name: `written ${when}` }), 1, `'${id}' ${when}: the write did not land`);
    },
    async close() { try { await door.close(); } finally { restore(); } },
  };
}
