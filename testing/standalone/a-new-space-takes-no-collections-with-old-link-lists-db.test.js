/**
 * A space is not created over collections that still hold links in the form from before 5.0.
 *
 * ## The defect
 *
 * A new space is marked as converted from birth, because it has nothing to convert. Collections of its id can stand all the same: somebody took
 * the row of a space out of `config.json`, or the instance was set up anew on an old database. The new space took them over, mark included, and
 * the links in their lists were lost.
 *
 * ## The rule
 *
 * The two functions that write the row of a new space (`createClaimedSpace` and `ensureGeneralSpace`, `server/src/spaces/lifecycle.ts`) ask first.
 * When a collection of the id holds such a list, the creation is refused the way a reserved id is (`ReservedSpaceIdError`, `409`), and
 *
 * - the records and the collections of the id are as they were, and the settings file has no row for it;
 * - the id is free again: the same creation goes through once the list is gone.
 *
 * Collections without such a list are taken over as before. The doors asked here are the REST route, the tool, the spaces a network brings and the
 * built-in space; the last case holds that no other place writes the row of a new space, so a join and the first setup are asked too.
 *
 * Run: `node --test testing/standalone/a-new-space-takes-no-collections-with-old-link-lists-db.test.js` (a Mongo the harness accepts, a prior
 * `npm run build` in server/).
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openB81cDoor } from './_b81c-door.mjs';
import { logLinesDuring } from './_log-lines.mjs';
import { serverSources } from './_space-act-sources.mjs';
import { topLevelFunctionSpans } from './_call-graph.mjs';

const skip = await mongoSkipReason();
const ENTITY = 'aaaaaaaa-0000-4000-8000-000000000091';
const NETWORK = { id: 'net-1', label: 'club', type: 'club', spaces: ['home'], members: [], pendingRounds: [], createdAt: '2026-01-01T00:00:00.000Z' };
const T = { timeout: 120_000 };

let door, db, loader, lifecycle;

const row = (id, over = {}) => ({ _id: `${id}-row`, spaceId: id, fact: 'a fact', title: 'an entry', path: 'a.md', seq: 1, ...over });
const plant = (id, collection = 'facts', over = { entityIds: [ENTITY] }) => db.collection(`${id}_${collection}`).insertOne(row(id, over));
const dropLists = (id, collection = 'facts') => db.collection(`${id}_${collection}`).updateMany({}, { $unset: { entityIds: '' } });
async function held(id) {
  const names = (await db.listCollections({}, { nameOnly: true }).toArray()).map(c => c.name).filter(n => n.startsWith(`${id}_`)).sort();
  return Object.fromEntries(await Promise.all(names.map(async n => [n, await db.collection(n).find({}).sort({ _id: 1 }).toArray()])));
}
const savedRow = (id) => JSON.parse(fs.readFileSync(process.env['CONFIG_PATH'], 'utf8')).spaces.find(s => s.id === id);

/** Run the creation of `id`, which is refused, and hold that nothing of the id was changed. Answers what the creation answered. */
async function refusedWithNothingChanged(id, create) {
  const before = await held(id);
  assert.ok(Object.keys(before).length > 0, `fixture: ${id} has no collection`);
  const answer = await create();
  assert.equal(loader.getConfig().spaces.some(s => s.id === id), false, `'${id}' was created over the old list: ${JSON.stringify(answer)}`);
  assert.equal(savedRow(id), undefined, 'the settings file has a row for the refused space');
  assert.deepEqual(await held(id), before, 'the refused creation changed the records or made collections');
  return answer;
}
function saysWhichAndWhy(sentence, id) {
  assert.ok(String(sentence).includes(`'${id}'`), `the refusal does not name the space: ${sentence}`);
  assert.match(String(sentence), /before 5\.0/, `the refusal does not say why: ${sentence}`);
}
const createdAndMarked = (id) => assert.equal(savedRow(id)?.completeLinkage, true, `'${id}' was not created, or not marked`);

describe('a new space takes no collections with old link lists (real MongoDB)', { skip }, () => {
  before(async () => {
    door = await openB81cDoor({ name: 'oldcreate', spaces: ['home'], app: true, networks: [NETWORK] });
    db = door.mongo.getDb();
    loader = await import('../../server/dist/config/loader.js');
    lifecycle = await import('../../server/dist/spaces/lifecycle.js');
  });
  after(async () => { await door?.close(); });

  it('POST /api/spaces answers 409 with the space and the reason, and creates it once the list is gone', T, async () => {
    const id = 'by-rest';
    await plant(id);
    const create = () => door.rest('POST', '/api/spaces', { id, label: 'By REST' });
    const answer = await refusedWithNothingChanged(id, create);
    assert.equal(answer.status, 409, answer.text);
    saysWhichAndWhy(answer.body?.error, id);
    assert.match(answer.body.error, /6\.5/, 'the refusal does not say what to do');
    await dropLists(id);
    const again = await create();
    assert.equal(again.status, 201, `the refused creation left something behind: ${again.text}`);
    createdAndMarked(id);
    assert.equal((await db.collection(`${id}_facts`).findOne({ _id: `${id}-row` }))?.fact, 'a fact', 'a record without a list was not taken over');
  });

  it('save_space answers the same', T, async () => {
    const id = 'by-tool';
    await plant(id, 'chrono');
    const create = () => door.mcp('save_space', { id, label: 'By tool' });
    const answer = await refusedWithNothingChanged(id, create);
    assert.equal(answer.isError, true, answer.text);
    assert.equal(answer.body?.outcome, 'conflict');
    saysWhichAndWhy(answer.text, id);
    await dropLists(id, 'chrono');
    const again = await create();
    assert.equal(again.isError, false, again.text);
    createdAndMarked(id);
  });

  it('a space that a network brings is not added, and the log says why', T, async () => {
    const id = 'by-network';
    await plant(id, 'files');
    const { addSpacesToNetwork } = await import('../../server/dist/networks/network-spaces.js');
    const add = () => addSpacesToNetwork(NETWORK.id, [{ networkId: id, localId: id }], 'a test', { tokenId: null });
    const { lines, result } = await logLinesDuring(() => refusedWithNothingChanged(id, add));
    assert.deepEqual(result.added, []);
    assert.equal(typeof result.failed, 'string');
    saysWhichAndWhy(lines.find(l => l.includes(id) && /before 5\.0/.test(l)), id);
    assert.deepEqual(loader.getConfig().networks[0].spaces, ['home'], 'the network has a space that does not exist');
    await dropLists(id, 'files');
    assert.deepEqual(await add(), { added: [id] });
    createdAndMarked(id);
  });

  it('facts under the collection name from before 5.0 are asked too, and the refusal says to merge them', T, async () => {
    const id = 'by-older-facts';
    await plant(id, 'facts', {});
    await plant(id, 'memories');
    const answer = await refusedWithNothingChanged(id, () => door.rest('POST', '/api/spaces', { id, label: 'Older facts' }));
    assert.equal(answer.status, 409, answer.text);
    saysWhichAndWhy(answer.body?.error, id);
    assert.match(answer.body.error, /[Mm]erge/);
  });

  it('empty lists and the list of a deleted file are nothing to lose: the space is created over them', T, async () => {
    const id = 'over-leftovers';
    await plant(id, 'facts', { entityIds: [] });
    await plant(id, 'files', { entityIds: [ENTITY], deletedAt: '2026-01-01T00:00:00.000Z' });
    const answer = await door.rest('POST', '/api/spaces', { id, label: 'Over leftovers' });
    assert.equal(answer.status, 201, answer.text);
    createdAndMarked(id);
  });

  it('the built-in space is refused in the same way, and made once the list is gone', T, async () => {
    const { ReservedSpaceIdError } = await import('../../server/dist/spaces/unknown-space.js');
    await plant('general');
    const make = () => lifecycle.ensureGeneralSpace().then(() => null, err => err);
    const refusal = await refusedWithNothingChanged('general', make);
    assert.ok(refusal instanceof ReservedSpaceIdError, `not the refusal of an id that cannot be used: ${refusal}`);
    saysWhichAndWhy(refusal.message, 'general');
    await dropLists('general');
    assert.equal(await make(), null);
    createdAndMarked('general');
  });

  it('no other place of the server writes the row of a new space, and both ask before they write anything', () => {
    /** What puts a row into the list of spaces of the settings. A network has a list of ids under the same name. */
    const writers = [];
    for (const [file, src] of serverSources()) {
      for (const [name, { body }] of topLevelFunctionSpans(src)) {
        for (const m of body.matchAll(/\b(\w+)\.spaces\.(?:push|unshift|splice)\(/g)) {
          if (!/^net/.test(m[1])) writers.push({ at: `${file.replace('server/src/', '')}#${name}`, before: body.slice(0, m.index) });
        }
      }
    }
    assert.deepEqual(writers.map(w => w.at).sort(), [
      'app.ts#createApp',   // a reload puts back the rows it held, which a start or a creation has asked
      'spaces/lifecycle.ts#createClaimedSpace', 'spaces/lifecycle.ts#ensureGeneralSpace',
    ]);
    for (const { at, before } of writers.filter(w => w.at.startsWith('spaces/'))) {
      const asks = before.search(/\bassertNoOldLinkLists\(/);
      assert.ok(asks >= 0, `${at} writes a marked row without asking what its collections hold`);
      const writes = before.search(/\b(?:initSpace|createReadyCounter|finishPositionsOf|saveConfig)\(/);
      assert.ok(writes < 0 || asks < writes, `${at} writes before it asks`);
    }
  });
});
