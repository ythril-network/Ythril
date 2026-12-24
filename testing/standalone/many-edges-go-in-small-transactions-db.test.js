/**
 * The edges of a much cited record are re-pointed and removed in SMALL transactions, the latest first (Q-894, Q-1141).
 *
 * ## What it prevents
 *
 * Something else writes to an edge at any time: the embedder stores the vector of each. A transaction that holds hundreds of edges meets such a
 * write nearly every time, is ended by the store and runs again, and while it does the space's record position is held and every reader that
 * pages by it waits. A file with 2300 edges whose vectors were still being made took a minute to move and nearly as long to delete.
 *
 * So a transaction holds few edges, and it begins at the other end from the embedder, which takes the oldest first: small transactions that began
 * at the oldest too met it at every step.
 *
 * ## How it is checked
 *
 * By what the driver sent and the store answered: how many edges each transaction deleted, and which the first of them named. Each way many edges go
 * is a case: a file's move, the removal of the edges of a file, a fact or a chrono entry (one function), and an entity's delete with its cascade,
 * which takes the list its preview named in that list's order.
 *
 * Run: node --test testing/standalone/many-edges-go-in-small-transactions-db.test.js
 * (requires a prior `npm run build` in server/, the test MongoDB, and a private IPv4 on the host)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { openFileActDoors } from './_file-act-doors.mjs';
import { edgesOf } from './_file-edges.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();

const S = 'smalltxn';
/** The most edges one transaction may hold, and how many the record has: more than two full transactions. */
const MOST = 100;
const EDGES = 250;

let acts, edges;

/** The deletes `fn` sent to the space's edges: how many edges each transaction deleted, and what the first command said. */
async function deletesOf(fn) {
  const open = new Map();
  const perTransaction = new Map();
  let first;
  const started = (ev) => {
    if (ev.commandName !== 'delete' || ev.command.delete !== `${S}_edges`) return;
    first ??= JSON.stringify(ev.command.deletes);
    open.set(ev.requestId, `${ev.command.lsid?.id?.toString('hex')}/${ev.command.txnNumber}`);
  };
  const succeeded = (ev) => {
    const txn = open.get(ev.requestId);
    if (txn !== undefined) perTransaction.set(txn, (perTransaction.get(txn) ?? 0) + (ev.reply?.n ?? 0));
  };
  const client = acts.door.mongo.getMongo();
  client.on('commandStarted', started);
  client.on('commandSucceeded', succeeded);
  try { await fn(); } finally { client.off('commandStarted', started); client.off('commandSucceeded', succeeded); }
  return { deleted: [...perTransaction.values()].filter(n => n > 0), first };
}

/** Many edges that name `to`, each from another entity; the ids in the order they landed. */
async function citedBy(to, toKind) {
  const ids = [];
  for (let i = 0; i < EDGES; i++) ids.push((await edges.put({ from: `e${i}`, to, toKind }))._id);
  return ids;
}

/** Hold that the edges went in transactions of at most `MOST`, each edge once. */
function inSmallTransactions({ deleted }, what) {
  assert.equal(deleted.reduce((a, b) => a + b, 0), EDGES, `${what} did not take each edge once: ${deleted.join(', ')}`);
  assert.ok(Math.max(...deleted) <= MOST, `${what} held ${Math.max(...deleted)} edges in one transaction, more than ${MOST}: ${deleted.join(', ')}`);
}

/** Hold that the first transaction named the edge that landed last and not the one that landed first. */
function fromTheLatest({ first }, ids, what) {
  assert.ok(first.includes(ids.at(-1)), `${what} did not begin with the edge that landed last`);
  assert.ok(!first.includes(ids[0]), `${what} began with the oldest edge, where the embedder is at work`);
}

describe('many edges go in small transactions (real MongoDB)', { skip }, () => {
  before(async () => {
    acts = await openFileActDoors({ suite: 'smalltxn', space: S, monitorCommands: true });
    edges = await edgesOf(acts.door, S);
    // A space whose links are records, as every space of a started server is: the cascade's preview reads them.
    (await import('../../server/dist/config/loader.js')).getConfig().spaces.find(s => s.id === S).completeLinkage = true;
  });
  after(async () => { await acts?.close(); });
  beforeEach(async () => { await acts.reset(); await acts.links.reset(); await edges.reset(); });

  it('a move re-points them a few at a time, the latest first', async () => {
    await acts.seed('hub.txt');
    const ids = await citedBy('hub.txt', 'file');
    const sent = await deletesOf(async () => {
      const a = await acts.move('REST', 'hub.txt', 'new.txt');
      assert.ok(!acts.failed(a), `the move was refused: ${JSON.stringify(a.body ?? a.text)}`);
    });
    assert.ok((await edges.all()).every(e => e.endsWith('-> new.txt')), 'an edge was left at the old path');
    inSmallTransactions(sent, 'the move');
    fromTheLatest(sent, ids, 'the move');
  });

  it('the removal of a file, a fact or a chrono entry takes them a few at a time, the latest first', async () => {
    const ids = await citedBy('hub.txt', 'file');
    const { removeEdgesNaming } = await import('../../server/dist/brain/edges-of-removed-records.js');
    const sent = await deletesOf(() => removeEdgesNaming(S, 'file', ['hub.txt']));
    assert.deepEqual(await edges.all(), []);
    inSmallTransactions(sent, 'the removal');
    fromTheLatest(sent, ids, 'the removal');
  });

  it('an entity\'s delete with its cascade takes them a few at a time', async () => {
    const { previewEntityCascade, deleteEntityCascade } = await import('../../server/dist/brain/entity-delete-cascade.js');
    await acts.door.coll(S, 'entities').deleteMany({});
    await acts.door.coll(S, 'entities').insertOne({ _id: 'hub', spaceId: S, name: 'Hub', type: 'person', tags: [], createdAt: '2026-09-01T00:00:00.000Z', updatedAt: '2026-09-01T00:00:00.000Z', seq: 1 });
    await citedBy('hub', 'entity');
    const { token } = await previewEntityCascade(S, 'hub');
    const sent = await deletesOf(async () => {
      const r = await deleteEntityCascade(S, 'hub', token);
      assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300));
    });
    assert.deepEqual(await edges.all(), []);
    inSmallTransactions(sent, 'the cascade');
  });
});
