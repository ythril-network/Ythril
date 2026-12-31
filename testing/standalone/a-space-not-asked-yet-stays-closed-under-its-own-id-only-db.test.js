/**
 * A space that was added by hand and not served yet is closed under the id it has, for as long as it is there, and no other id is closed for it.
 *
 * ## The rule
 *
 * The server keeps in memory which ids wait for the question about links from before 5.0. What happens to such a space meanwhile keeps that right:
 *
 * | what happens | what is closed afterwards |
 * | --- | --- |
 * | it is renamed | the new id; the old one is free |
 * | a rename fails in the write that ends it | what was closed before, and nothing else |
 * | it is deleted, or removed by `removeSpaces` | nothing: a space made under the id later takes writes |
 * | it is wiped | the space, until the next reload has asked it |
 * | the file holds an unfinished deletion of it | nothing: the deletion is finished |
 * | the file holds an unfinished rename of it | both ids are asked first, and with such a link under one of them nothing moves |
 *
 * The built-in space is a space like any other: one that the settings file removed is listed again by the reload, and asked.
 *
 * Requires a prior `npm run build` in server/. Skips when no harness Mongo is reachable.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { NOT_ASKED, byHand, openEditedServer, reloadsSettled, saved, savedRow } from './_edit-by-hand.mjs';
import { failTheCommitOf } from './_refused-rename.mjs';
import { deferred } from './_space-act-harness.mjs';

// The driver that the server loads: the server knows a failure of the store by the class of its error, not by a name.
const { MongoNetworkError } = createRequire(path.resolve('server/package.json'))('mongodb');
const skip = await mongoSkipReason();
const AT = '2026-12-01T00:00:00.000Z';

let s;
const waits = (id) => s.refusalOf(id)?.code === NOT_ASKED;
/** Add `id` by hand over an old list, and reload: it is closed. */
async function addClosed(id) {
  await s.plantOldList(id);
  await s.edit(file => { file.spaces.push(byHand(id, { completeLinkage: true })); });
  assert.equal((await s.reload()).status, 500, `the reload applied although '${id}' holds an old list`);
  s.closed(id, 'after the reload');
}
/** One reload that applies whole: nothing waits for the question any more. */
async function reloadsWhole() {
  const answer = await s.reload();
  assert.equal(answer.status, 200, answer.text);
}
const rename = (id, newId) => s.door.rest('PATCH', `/api/spaces/${id}/rename`, { newId });
/** Nobody opened `id`: it takes no write, for the rename that stands over it, and carries no mark, so no link of it is read. */
function keptFromServing(id) {
  assert.notEqual(s.refusalOf(id), null, `'${id}' takes writes`);
  assert.notEqual(s.loader.getConfig().spaces.find(x => x.id === id)?.completeLinkage, true, `'${id}' was marked`);
}
/** `work`, with `change` made at the first read of `collection` and before that read reaches the database. */
async function atTheFirstReadOf(collection, change, work) {
  const proto = Object.getPrototypeOf(s.db.collection('x'));
  const real = proto.findOne;
  let made = false;
  proto.findOne = async function held(...args) {
    if (!made && this.collectionName === collection) { made = true; await change(); }
    return real.apply(this, args);
  };
  try {
    const answer = await work();
    assert.ok(made, `'${collection}' was never read`);
    return answer;
  } finally { proto.findOne = real; }
}
/** A space made through the door under `id` takes writes: no mark of an earlier one closes it. */
async function madeAnew(id) {
  const made = await s.door.rest('POST', '/api/spaces', { id, label: 'Made anew', meta: { suppressEmbeddings: true } });
  assert.ok([200, 201].includes(made.status), `'${id}' could not be made anew: ${made.text}`);
  await s.served(id, 'made anew');
}

describe('the place of a space that was not asked yet', { skip }, () => {
  before(async () => { s = await openEditedServer({ name: 'notasked' }); });
  after(async () => { await s?.close(); });

  it('goes with its rename to the new id, and the old id is free for another space', async () => {
    await addClosed('walks');
    const renamed = await rename('walks', 'walked');
    assert.equal(renamed.status, 200, renamed.text);
    s.closed('walked', 'after the rename');
    assert.notEqual(savedRow('walked').completeLinkage, true, 'the rename marked a space that nobody could ask');
    assert.ok(!waits('walks'));
    await madeAnew('walks');
    assert.equal((await s.reload()).status, 500, 'the reload does not ask the space under its new id');
    s.closed('walked', 'after the next reload');
    await s.dropLists('walked');
    await reloadsWhole();
    await s.served('walked', 'after its lists were gone');
  });

  it('stays where it was when the write that ends a rename fails, and a served space is not closed by that', async () => {
    await s.edit(file => { file.spaces.push(byHand('open')); });
    await reloadsWhole();
    await addClosed('shut');
    for (const id of ['open', 'shut']) {
      const fault = failTheCommitOf(`${id}-2`);
      let answer;
      try { answer = await rename(id, `${id}-2`); } finally { fault.lift(); }
      assert.equal(fault.failed(), 1, `the write that ends the rename of '${id}' did not fail`);
      assert.notEqual(answer.status, 200, answer.text);
      assert.deepEqual(saved().spaces.map(x => x.id).filter(x => x.startsWith(id)), [id], 'the settings file names the space by its new id');
      assert.ok(!waits(`${id}-2`), `'${id}-2' is closed although no space has that id`);
    }
    await s.served('open', 'after its failed rename');
    s.closed('shut', 'after its failed rename');
    await s.dropLists('shut');
    await reloadsWhole();
    await s.served('shut', 'after its lists were gone');
  });

  it('is given up by a deletion and by a removal through the settings file', async () => {
    await addClosed('deleted');
    const gone = await s.door.rest('DELETE', '/api/spaces/deleted', { confirm: true });
    assert.ok(gone.status < 300, gone.text);
    assert.deepEqual(await s.held('deleted'), {}, 'the deletion left collections');
    await reloadsWhole();
    await madeAnew('deleted');

    await addClosed('unlisted');
    await s.edit(file => { file.spaces = file.spaces.filter(x => x.id !== 'unlisted'); file.removeSpaces = ['unlisted']; });
    await reloadsWhole();
    assert.equal(savedRow('unlisted'), undefined);
    await s.dropLists('unlisted');
    await madeAnew('unlisted');
  });

  it('is kept by a wipe until the next reload has asked, and the wipe empties the space', async () => {
    await addClosed('emptied');
    const wiped = await s.door.rest('POST', '/api/admin/spaces/emptied/wipe', { confirm: true });
    assert.equal(wiped.status, 200, wiped.text);
    assert.deepEqual(Object.values(await s.held('emptied')).flat(), [], 'the wipe left records');
    s.closed('emptied', 'after the wipe');
    await reloadsWhole();
    await s.served('emptied', 'after the reload that followed its wipe');
  });

  it('ends with a deletion that the same edit names as unfinished', async () => {
    await s.plantOldList('leaving');
    await s.edit(file => {
      file.spaces.push(byHand('leaving'));
      file.pendingSpaceOp = { type: 'delete', spaceId: 'leaving', startedAt: AT };
    });
    await reloadsWhole();
    assert.equal(savedRow('leaving'), undefined);
    assert.equal(saved().pendingSpaceOp, undefined);
    assert.deepEqual(await s.held('leaving'), {}, 'the deletion was not finished');
    assert.ok(!waits('leaving'));
  });

  it('is asked under both ids of a rename that the same edit names as unfinished, and nothing moves over an old list', async () => {
    for (const [listed, from, to] of [['from', 'part-a', 'part-b'], ['to', 'part-c', 'part-d']]) {
      await s.plantOldList(listed === 'from' ? from : to);
      if (listed === 'to') await s.db.collection(`${from}_facts`).insertOne({ _id: 'f', spaceId: from, fact: 'a fact', type: 'note', seq: 1 });
      const before = [await s.held(from), await s.held(to)];
      await s.edit(file => {
        file.spaces.push(byHand(from, { completeLinkage: true }));
        file.pendingSpaceOp = { type: 'rename', spaceId: from, newId: to, startedAt: AT };
      });
      const answer = await s.reload();
      assert.equal(answer.status, 500, answer.text);
      assert.ok(answer.body.error.includes(from) && answer.body.error.includes('before 5.0'), answer.body.error);
      assert.deepEqual([await s.held(from), await s.held(to)], before, `the rename of '${from}' to '${to}' moved data with an old list under the ${listed === 'from' ? 'old' : 'new'} id`);
      assert.equal(saved().pendingSpaceOp?.newId, to, 'the unfinished rename is not recorded any more');
      assert.ok(savedRow(from) && !savedRow(to), 'the settings file names the space by the new id');
      // The mark in the process counts for a link read. The file keeps what the hand wrote until the next save.
      assert.notEqual(s.loader.getConfig().spaces.find(x => x.id === from)?.completeLinkage, true, 'the space was marked');
      assert.notEqual(s.refusalOf(from), null, `'${from}' takes writes`);

      // What another hand settles, the next reload finishes: under the old id the lists go, under the new one everything that stands in the way.
      if (listed === 'from') await s.dropLists(from);
      else for (const name of Object.keys(await s.held(to))) await s.db.collection(name).drop();
      await reloadsWhole();
      assert.ok(savedRow(to) && !savedRow(from), 'the rename was not finished');
      await s.served(to, 'after its rename was finished');
      assert.ok(!waits(from));
    }
  });

  /** A rename that comes to stand between two reads of a reload's question, with the list moved to the id that was not being asked. */
  it('is not opened when a rename of it begins while it is asked and its list moves to the new id', async () => {
    await s.plantOldList('fwd-a');
    await s.edit(file => { file.spaces.push(byHand('fwd-a', { completeLinkage: true })); });
    const answer = await atTheFirstReadOf('fwd-a_memories', async () => {
      s.loader.mutateConfig(cfg => { cfg.pendingSpaceOp = { type: 'rename', spaceId: 'fwd-a', newId: 'fwd-b', startedAt: AT }; });
      await s.db.collection('fwd-a_facts').rename('fwd-b_facts');
    }, () => s.reload());
    assert.equal(answer.status, 500, `the reload applied although the list lies under the new id: ${answer.text}`);
    keptFromServing('fwd-a');
    assert.ok(savedRow('fwd-a') && !savedRow('fwd-b'), 'the rename went on over an old list');
    await s.dropLists('fwd-a', 'fwd-b_facts');
    await reloadsWhole();
    await s.served('fwd-b', 'after its rename was finished');
  });

  it('is not opened when a list moves back to the old id while it is asked under an unfinished rename', async () => {
    await s.plantOldList('rev-b');
    await s.edit(file => {
      file.spaces.push(byHand('rev-a', { completeLinkage: true }));
      file.pendingSpaceOp = { type: 'rename', spaceId: 'rev-a', newId: 'rev-b', startedAt: AT };
    });
    const answer = await atTheFirstReadOf('rev-b_memories', () => s.db.collection('rev-b_facts').rename('rev-a_facts'), () => s.reload());
    assert.equal(answer.status, 500, `the reload applied although the list lies under the old id again: ${answer.text}`);
    keptFromServing('rev-a');
    await s.dropLists('rev-a');
    await reloadsWhole();
    await s.served('rev-b', 'after its rename was finished');
  });

  it('stays on the new id when another hand finished a rename in the file while the data moved', async () => {
    await s.edit(file => { file.spaces.push(byHand('gives')); });
    await reloadsWhole();
    await s.plantOldList('gives');
    const proto = Object.getPrototypeOf(s.db.collection('x'));
    const real = proto.rename;
    const gate = deferred();
    let parked = false;
    proto.rename = async function held(...args) {
      if (!parked && this.collectionName.startsWith('gives_')) { parked = true; gate.arrive(); await gate.promise; }
      return real.apply(this, args);
    };
    let renaming;
    try {
      renaming = rename('gives', 'given');
      await Promise.race([gate.reached, renaming.then(a => assert.fail(`the rename answered ${a.status} without moving a collection`))]);
      await s.edit(file => {
        file.spaces = file.spaces.map(x => (x.id === 'gives' ? byHand('given', { completeLinkage: true }) : x));
        delete file.pendingSpaceOp;
      });
    } finally { gate.release(); proto.rename = real; }
    const renamed = await renaming;
    assert.equal(renamed.status, 200, renamed.text);
    s.closed('given', 'after the rename that a hand had finished');
    await reloadsSettled();
    s.closed('given', 'after the reload that the edit was owed, its old list still there');
    await s.dropLists('given');
    await reloadsWhole();
    await s.served('given', 'after its lists were gone');
  });

  it('does not keep the stored metas of the other spaces from being announced', async () => {
    const { onSpaceMetaStored } = await import('../../server/dist/spaces/meta-stored-listeners.js');
    const announced = [];
    onSpaceMetaStored(id => announced.push(id));
    await addClosed('held-back');
    assert.ok(announced.includes('home'), `a reload that keeps a space closed announces no meta: ${JSON.stringify(announced)}`);
    await s.dropLists('held-back');
    await reloadsWhole();
  });

  it('is no matter to a space that is made under an id that stood closed', async () => {
    const { closeUntilAsked } = await import('../../server/dist/config/edit-by-another-hand.js');
    closeUntilAsked('reused');
    await madeAnew('reused');
  });

  it('asks a database that does not answer once, and not once for each space', async () => {
    await s.edit(file => { file.spaces.push(byHand('mute-one'), byHand('mute-two')); });
    const proto = Object.getPrototypeOf(s.db.collection('x'));
    const real = proto.findOne;
    const asked = [];
    proto.findOne = function scripted(...args) {
      if (!this.collectionName.startsWith('mute-')) return real.apply(this, args);
      asked.push(this.collectionName);
      return Promise.reject(new MongoNetworkError('lost'));
    };
    let answer;
    try { answer = await s.reload(); } finally { proto.findOne = real; }
    assert.equal(answer.status, 503, answer.text);
    assert.equal(asked.length, 1, `the dead store was asked ${asked.length} times: ${asked}`);
    s.closed('mute-one', 'after a question that failed');
    s.closed('mute-two', 'after a question that was not made');
    await reloadsWhole();
  });

  it('is taken by the built-in space that a reload lists again, which is served at once when it holds nothing old', async () => {
    const removeGeneral = () => s.edit(file => { file.spaces = file.spaces.filter(x => x.id !== 'general'); file.removeSpaces = ['general']; });
    // The row that the server writes has no settings, and a write into it would ask for an embedding model, which a test has not.
    const withoutEmbeddings = () => s.loader.mutateConfig(cfg => { cfg.spaces.find(x => x.id === 'general').meta = { suppressEmbeddings: true }; });
    await removeGeneral();
    await reloadsWhole();
    withoutEmbeddings();
    await s.served('general', 'after it was listed again');

    await s.plantOldList('general');
    await removeGeneral();
    const answer = await s.reload();
    assert.equal(answer.status, 500, answer.text);
    assert.ok(answer.body.error.includes('general') && answer.body.error.includes('before 5.0'), answer.body.error);
    assert.ok(!answer.body.error.includes('6.5'), answer.body.error);
    s.closed('general', 'after it was listed again over an old list');
    assert.equal(savedRow('general')?.builtIn, true, 'the built-in space is not listed');
    assert.notEqual(savedRow('general').completeLinkage, true, 'the built-in space is marked over an old list');
    await s.dropLists('general');
    await reloadsWhole();
    withoutEmbeddings();
    await s.served('general', 'after its lists were gone');
  });
});
