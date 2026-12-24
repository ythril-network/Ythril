/**
 * A space reorder that names one id twice is refused, and the space stays configured once (Q-1122, design (c), S5/I1).
 *
 * ## What it prevents
 *
 * `reorderSpaces` (`server/src/spaces/spaces.ts`) pushed one row per id it was given, and `ReorderSpacesBody` has no uniqueness check,
 * so `POST /api/spaces/reorder` with `ids: ['a', 'a']` answered 200 and saved the row of `a` twice. The next re-read split it into two
 * objects, a write that resolves a space by `find()` changed only the first, and every tool schema built from the configured ids carried
 * the id twice, so every tool call failed. The route now answers `400 { error, code: 'space_id_repeated' }` naming the id, before
 * anything is written; a refine on the body would answer through `refusalOfParse` with code `custom`, so the check is the route's own.
 *
 * ## Cases
 *
 *  1. `ids: ['ro-a', 'ro-a']`: 400, code `space_id_repeated`, the error names `ro-a`; `ro-a` stays configured once in memory and on disk.
 *  2. (not refused) `ids: ['ro-b', 'ro-a']`: 200, the order asked, each id once.
 *
 * Red at d03b04db8: case 1 is answered 200 and `ro-a` is configured twice.
 *
 * Run: node --test testing/standalone/a-space-reorder-never-names-one-id-twice.test.js   (requires a prior `npm run build` in server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tempInstanceDir, removeInstanceDir, bootInstance, callRoute } from './_vote-round-instance.mjs';

const dir = tempInstanceDir('ythril-reorder-repeat-q1122-');
const ADMIN = { id: 'reorder-admin', name: 'reorder-admin', rights: { instanceAdmin: true, perSpace: {} } };
const space = (id) => ({ id, label: id, folders: [] });

describe('a space reorder never names one id twice', () => {
  let loader, spacesRouter;
  before(async () => {
    loader = await bootInstance(dir, {
      instanceId: 'reorder-repeat',
      spaces: [{ id: 'general', label: 'General', builtIn: true, folders: [] }, space('ro-a'), space('ro-b')],
    });
    ({ spacesRouter } = await import('../../server/dist/api/spaces.js'));
  });
  after(async () => {
    await loader?.flushConfig();
    removeInstanceDir(dir);
  });

  const inMemory = (id) => loader.getConfig().spaces.filter(s => s.id === id).length;
  const onDisk = (id) => JSON.parse(fs.readFileSync(process.env['CONFIG_PATH'], 'utf8')).spaces.filter(s => s.id === id).length;

  it('1. ids naming ro-a twice: 400 space_id_repeated naming the id, and ro-a stays configured once', async () => {
    const r = await callRoute(spacesRouter, 'post', '/reorder', { body: { ids: ['ro-a', 'ro-a'] }, authToken: ADMIN });
    assert.equal(r.code, 400, `a reorder naming one id twice was answered ${r.code}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body?.code, 'space_id_repeated', `the refusal's code: ${JSON.stringify(r.body)}`);
    assert.equal(typeof r.body?.error, 'string', 'the refusal carries no sentence');
    assert.match(r.body.error, /ro-a/, `the refusal does not name the repeated id: ${r.body.error}`);
    assert.equal(inMemory('ro-a'), 1, `ro-a is configured ${inMemory('ro-a')} times in memory`);
    assert.equal(onDisk('ro-a'), 1, `ro-a is written ${onDisk('ro-a')} times in config.json`);
  });

  it('2. (not refused) ids naming each space once reorder them, each id once', async () => {
    const r = await callRoute(spacesRouter, 'post', '/reorder', { body: { ids: ['ro-b', 'ro-a'] }, authToken: ADMIN });
    assert.equal(r.code, 200, `a plain reorder was answered ${r.code}: ${JSON.stringify(r.body)}`);
    assert.deepEqual(r.body.spaces.map(s => s.id).slice(0, 2), ['ro-b', 'ro-a'], 'the order asked is not the order answered');
    assert.deepEqual(loader.getConfig().spaces.map(s => s.id).slice(0, 2), ['ro-b', 'ro-a'], 'the order asked is not the order configured');
    for (const id of ['ro-a', 'ro-b', 'general']) assert.equal(inMemory(id), 1, `${id} is configured ${inMemory(id)} times`);
  });
});
