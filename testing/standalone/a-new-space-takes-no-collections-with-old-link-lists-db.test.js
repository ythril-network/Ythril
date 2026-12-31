/**
 * A space is not created over collections that still hold links in the form from before 5.0, and no space is renamed onto them.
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
 * built-in space; the last case holds that no other place puts a row into the list of spaces, by a call or by an assignment.
 *
 * **A rename asks the same of its new id before it moves anything.** Moving a collection onto one that stands fails or mixes the two, and a space
 * that kept its mark over such lists would lose their links. A refused rename leaves both ids, the settings file and the list of operations as they
 * were; a store that does not answer the question is a store failure, which leaves nothing owed.
 *
 * Run: `node --test testing/standalone/a-new-space-takes-no-collections-with-old-link-lists-db.test.js` (a Mongo the harness accepts, a prior
 * `npm run build` in server/).
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { MongoNetworkError } from 'mongodb';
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
const saved = () => JSON.parse(fs.readFileSync(process.env['CONFIG_PATH'], 'utf8'));
const savedRow = (id) => saved().spaces.find(s => s.id === id);
/** The operations that the settings file still owes: a marker, and the acts that are registered. */
const owed = () => { const { pendingSpaceOp, pendingSpaceActs = [] } = saved(); return { pendingSpaceOp, pendingSpaceActs }; };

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

  /** Try to rename `from`, a new space with a record, to `to`, which is refused, and hold that nothing of the two was changed. Answers the refusal. */
  async function renameRefused(from, to, rename) {
    assert.equal((await door.rest('POST', '/api/spaces', { id: from, label: from })).status, 201);
    await plant(from, 'entities', { name: 'E', type: 'thing' });
    const before = { from: await held(from), to: await held(to), row: savedRow(from) };
    const answer = await rename();
    assert.equal(savedRow(to), undefined, `'${from}' was renamed onto the old lists: ${JSON.stringify(answer)}`);
    assert.deepEqual({ from: await held(from), to: await held(to), row: savedRow(from) }, before, 'the refused rename moved or changed something');
    assert.deepEqual(owed(), { pendingSpaceOp: undefined, pendingSpaceActs: [] }, 'the refused rename is still owed');
    return answer;
  }
  /** The same rename once the collections of `to` are gone. */
  async function renamedOnceFree(from, to, rename) {
    for (const name of Object.keys(await held(to))) await db.collection(name).drop();
    const answer = await rename();
    assert.equal(savedRow(from), undefined, `the refused rename left something behind: ${JSON.stringify(answer)}`);
    createdAndMarked(to);
    assert.equal((await db.collection(`${to}_entities`).findOne({ _id: `${from}-row` }))?.name, 'E', 'the record of the space did not move');
  }

  for (const [how, from, to, collection, call, refused] of [
    ['PATCH /api/spaces/:id/rename answers 409', 'by-patch', 'by-patch-to', 'chrono', (a, b) => door.rest('PATCH', `/api/spaces/${a}/rename`, { newId: b }),
      answer => { assert.equal(answer.status, 409, answer.text); return answer.body?.error; }],
    ['space_rename answers a 409', 'by-its-tool', 'by-its-tool-to', 'memories', (a, b) => door.mcp('space_rename', { space: a, newId: b }),
      answer => { assert.equal(answer.isError, true, answer.text); assert.match(answer.text, /^Error \(409\): /); return answer.text; }],
  ]) {
    it(`${how} for a new id whose collections hold old lists: nothing moves, and it goes through once they are gone`, T, async () => {
      await plant(to, collection);
      const rename = () => call(from, to);
      saysWhichAndWhy(refused(await renameRefused(from, to, rename)), to);
      await renamedOnceFree(from, to, rename);
    });
  }

  it('a store that does not answer the question of a rename: 503, nothing moved and nothing owed; the same rename then goes through', T, async () => {
    const [from, to] = ['store-gone', 'store-gone-to'];
    await plant(to);
    const rename = () => door.rest('PATCH', `/api/spaces/${from}/rename`, { newId: to });
    const proto = Object.getPrototypeOf(db.collection('probe'));
    const real = proto.findOne;
    let met = 0;
    const answer = await renameRefused(from, to, async () => {
      proto.findOne = async function asked(...args) {
        // Only the question reads the name from before 5.0: a rename looks into the others of its new id for reasons of its own.
        if (this.collectionName === `${to}_memories`) { met += 1; throw new MongoNetworkError('scripted: the connection is gone'); }
        return Reflect.apply(real, this, args);
      };
      try { return await rename(); } finally { proto.findOne = real; }
    });
    assert.ok(met > 0, 'the rename did not ask what the collections of its new id hold');
    assert.equal(answer.status, 503, answer.text);
    await renamedOnceFree(from, to, rename);
  });

  it('no other place of the server puts a row into the list of spaces, and each that writes the mark asks before it writes anything', () => {
    /** What changes the list of spaces of the settings, by a call or by an assignment. A network has a list of ids under the same name. */
    const writers = [];
    /** Who has the row of the built-in space written: with the mark, or without it. */
    const callers = [];
    for (const [file, src] of serverSources()) {
      for (const [name, { body }] of topLevelFunctionSpans(src)) {
        const found = (m) => ({ at: `${file.replace('server/src/', '')}#${name}`, before: body.slice(0, m.index) });
        for (const m of body.matchAll(/\b(\w+)\.spaces(?:\.(?:push|unshift|splice)\(|(?:\[[^\]]+\])?\s*=(?![=>]))/g)) if (!/^net/.test(m[1])) writers.push(found(m));
        for (const m of body.matchAll(/\blistGeneralSpace\(([^)]*)\)/g)) callers.push({ ...found(m), marked: /completeLinkage/.test(m[1]) });
      }
    }
    assert.deepEqual([...new Set(writers.map(w => w.at))].sort(), [
      'app.ts#createApp',   // a reload puts back the rows it held, which a start or a creation has asked
      // These bring no id into the list: they take rows out, or set the same rows in another order.
      'config/migrate-proxies-to-views.ts#convertProxies', 'config/space-rows-by-id.ts#takeRepeatedSpaceRows',
      'spaces/lifecycle.ts#removeSpaceFromConfig', 'spaces/spaces.ts#reorderSpaces',
      // The reach of a token, which has the same name.
      'auth/middleware.ts#requireBodyScopedSpace', 'config/move-space-in-token.ts#moveSpaceInToken',
      'spaces/lifecycle.ts#createClaimedSpace',
      'spaces/lifecycle.ts#listGeneralSpace',   // the one that builds the row of the built-in space: its callers are held below
    ].sort());
    assert.deepEqual(callers.filter(c => c.marked).map(c => c.at), ['spaces/lifecycle.ts#ensureGeneralSpace']);
    assert.deepEqual(callers.filter(c => !c.marked).map(c => c.at.split('#')[0]), ['db/drop-link-arrays.ts', 'spaces/lifecycle.ts'],
      'the start lists the space with its old lists, and a reload one that the file lost, both without the mark');

    const marking = [...writers.filter(w => w.at.endsWith('#createClaimedSpace')), ...callers.filter(c => c.marked)];
    assert.equal(marking.length, 2);
    for (const { at, before } of marking) {
      const asks = before.search(/\bassertNoOldLinkLists\(/);
      assert.ok(asks >= 0, `${at} writes a marked row without asking what its collections hold`);
      const writes = before.search(/\b(?:initSpace|createReadyCounter|finishPositionsOf|saveConfig)\(/);
      assert.ok(writes < 0 || asks < writes, `${at} writes before it asks`);
    }
  });
});
