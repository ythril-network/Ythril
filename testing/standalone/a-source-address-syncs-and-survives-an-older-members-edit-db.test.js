/**
 * A record's source addresses replicate, and are never lost to a member on the previous release or to a merge (Q-967, design §5 T7, D9, U3;
 * the lead's review of the design).
 *
 * ## The defect it prevents
 *
 * `sourceAddresses` is a replicated, hashed field (`sync/incoming-schemas.ts`), so a push must declare it or lose it. A member on the release
 * before this one does not know it: its `Incoming*` schema strips it on arrival, so the copy it stores lacks it, and when it edits the record it
 * sends that copy on, without the key. Stored over the upgraded member's copy whole, that edit would erase the addresses on every member, which
 * is worse than never keeping them. So an arriving copy that LACKS the key keeps the stored addresses (absent is not empty), and a copy that
 * states `[]` clears them (the release that knows the field removed them). The precedent is the file metadata's (`Q-256`: "a key the sender
 * removed is a key its document lacks, and absence says nothing on its own"); no earlier record field had one.
 *
 * An entity merge rewrote the survivor's tags and properties and deleted the absorbed record, so the absorbed record's addresses were lost.
 *
 * ## What this spec holds
 *
 * - A pushed copy with `sourceAddresses` stores it, and a pull serves it.
 * - An older-shaped copy (a newer seq, no `sourceAddresses` key) lands its edit and leaves the stored addresses in place.
 * - A copy with `sourceAddresses: []` clears them.
 * - A merge keeps the union of the survivor's and the absorbed record's addresses.
 *
 * Run: node --test testing/standalone/a-source-address-syncs-and-survives-an-older-members-edit-db.test.js (server build and the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openRdfImportDoors } from './_rdf-import-doors.mjs';
import { build } from './_push-door.mjs';
import { shopMeta, P1, P2 } from './_source-address-fixture.mjs';

const skip = await mongoSkipReason();
const S = 'srcaddrsync';
const ID = 'peer-entity-with-addresses';

describe('a source address syncs and survives an older member\'s edit (real routes, real MongoDB)', { skip, timeout: 120_000 }, () => {
  let d, writer;
  const stored = (id) => d.col(d.spaceCollection(S, 'entities')).findOne({ _id: id });
  const push = (doc) => d.door.push('/batch-upsert', { entities: [doc] }, { spaceId: S });
  before(async () => {
    d = await openRdfImportDoors({ suite: 'src_addr_sync', spaces: [{ id: S, meta: shopMeta(S) }] });
    writer = await d.mint('src-addr-sync-writer', { [S]: d.row({ knowledge: 'write', schema: 'read' }) });
  });
  after(async () => { await d?.close(); });

  it('a pushed copy with sourceAddresses stores it, and a pull serves it', async () => {
    const r = await push(build.entity(S, ID, 1, { name: 'Alpha', type: 'product', sourceAddresses: [P1] }));
    assert.equal(r.code, 200, JSON.stringify(r.body));
    assert.deepEqual((await stored(ID)).sourceAddresses, [P1], 'push keeps the field');
    const page = await d.door.pull('/entities', { spaceId: S, afterPos: '0' });
    const served = (page.items ?? page.docs ?? page.entities ?? []).find(x => x._id === ID);
    assert.ok(served, `the record is served: ${JSON.stringify(page).slice(0, 300)}`);
    assert.deepEqual(served.sourceAddresses, [P1], 'pull serves the field');
  });

  it('an older-shaped copy without the key lands its edit and leaves the addresses in place', async () => {
    const r = await push(build.entity(S, ID, 2, { name: 'Alpha edited on the older member', type: 'product' }));
    assert.equal(r.code, 200, JSON.stringify(r.body));
    const doc = await stored(ID);
    assert.equal(doc.name, 'Alpha edited on the older member', 'the edit landed');
    assert.deepEqual(doc.sourceAddresses, [P1], 'absent is not empty: the addresses stay');
  });

  it('a copy with sourceAddresses: [] clears them', async () => {
    const r = await push(build.entity(S, ID, 3, { name: 'Alpha', type: 'product', sourceAddresses: [] }));
    assert.equal(r.code, 200, JSON.stringify(r.body));
    assert.deepEqual((await stored(ID)).sourceAddresses, [], 'a stated empty list is a removal');
  });

  it('a merge keeps the union of both records\' addresses', async () => {
    const a = await d.rest(writer.key, 'POST', `/api/brain/spaces/${S}/entities`, { name: 'Survivor', type: 'product' });
    const b = await d.rest(writer.key, 'POST', `/api/brain/spaces/${S}/entities`, { name: 'Absorbed', type: 'product' });
    assert.ok(a.status < 300 && b.status < 300, `${a.text.slice(0, 200)} ${b.text.slice(0, 200)}`);
    const survivor = a.body._id ?? a.body.id ?? a.body.entity?._id;
    const absorbed = b.body._id ?? b.body.id ?? b.body.entity?._id;
    await d.col(d.spaceCollection(S, 'entities')).updateOne({ _id: survivor }, { $set: { sourceAddresses: [P1] } });
    await d.col(d.spaceCollection(S, 'entities')).updateOne({ _id: absorbed }, { $set: { sourceAddresses: [P2] } });
    const m = await d.rest(writer.key, 'POST', `/api/brain/spaces/${S}/entities/${survivor}/merge/${absorbed}`, {});
    assert.ok(m.status < 300, `${m.status} ${m.text.slice(0, 300)}`);
    assert.deepEqual([...(await stored(survivor)).sourceAddresses].sort(), [P1, P2].sort(), 'the survivor holds both addresses');
    // The answer carries what was stored (the survivor the caller reads back is the survivor the store holds).
    const answered = m.body?.merged;
    assert.deepEqual([...(answered?.sourceAddresses ?? [])].sort(), [P1, P2].sort(), `the merge's answer leaves the joined addresses out: ${m.text.slice(0, 300)}`);
  });
});
