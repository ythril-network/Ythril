/**
 * The graph cloud's revision is exact: equal revisions are equal answers, also while a write is still landing, and a read answers
 * what it can read without caching a thing it cannot vouch for (Q-1070, D-97; the adversarial review of 2026-12-04).
 *
 * ## The rules
 *
 * 1. **A write that lands late does not hide behind an equal revision.** Two writes of one space can commit out of position order: W1 takes
 *    position P (an update of a name), W2 takes P + 1 and commits first. A read in between sees top P + 1 and W1's old name; when W1 lands the
 *    top and the counts are the same, so an `If-None-Match` of that read would answer 304 with the stale name for ever. While a position is held
 *    at or below the top of any member, the answer carries no revision as its `ETag`, `Cache-Control: no-store`, and its body `revision` is empty; the next
 *    conditional read, after the write landed, is a 200 with the new name.
 * 2. **A view's read shares one deadline.** The revision's counts and every member's reads take what is left of one `startedAt`, so a view of
 *    N members costs the bound and not 2N times it.
 * 3. **A refusal carries no revision.** A read over a ceiling is a 400; its answer does not carry the `ETag` of the cloud it did not send.
 * 4. **An edge is between entities of its own member.** An edge whose end is of another kind (`fromKind`/`toKind`) is left out and counted,
 *    though a fact of that id is also an entity id; an edge of one member whose end is an entity of another member only is left out too.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), npm run build:server, then
 *      node --test testing/standalone/the-graph-cloud-revision-is-exact-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openViewDoors } from './_view-doors.mjs';
import { waitFor } from '../_shared/wait-for.mjs';

const skip = await mongoSkipReason();
const A = 'gcrev-a';
const B = 'gcrev-b';
const HOLDER = 'graphcloudtest';
/** How much of the read deadline the deadline case says is already spent, and so the most any read may then be given. */
const SPENT_MS = 6000;
const LEFT_MS = 4000;
/** The reads that carry a deadline when two members are read: a count and a find of each collection of each. */
const DEADLINED_READS = 8;
/** How long a stamp may take to be held, and how often that is looked at. */
const HOLD_OPENS_MS = 10_000;
const HOLD_POLL_MS = 5;
/** More rows of one member than one page of the read holds (`PAGE_ROWS`), so the read must take a second and a third page. */
const PAST_TWO_PAGES = 10_003;

let d, admin, mods;

const cloudUrl = (space) => `${d.server.url}/api/brain/spaces/${encodeURIComponent(space)}/graph-cloud`;
/** The cloud as the route answers it, with the headers `d.rest` does not return. */
async function cloud(space, headers = {}) {
  const r = await fetch(cloudUrl(space), { headers: { Authorization: `Bearer ${admin.key}`, ...headers }, signal: AbortSignal.timeout(60_000) });
  const text = await r.text();
  let body = null; try { body = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  return { status: r.status, body, text, etag: r.headers.get('etag'), cacheControl: r.headers.get('cache-control') };
}
async function createEntity(space, name) {
  const a = await d.rest(admin.key, 'POST', `/api/brain/spaces/${space}/entities`, { name, type: 'Thing' });
  assert.equal(a.status, 201, `entity ${name} in ${space}: ${a.text.slice(0, 300)}`);
  return a.body._id;
}
/**
 * Whether an `ETag` is a cloud revision (`<member>:<tops and counts>`, quoted). The application tags every JSON answer with a hash of its
 * own bytes when none is set; that tag cannot go stale and is not what these cases are about.
 */
const isRevisionTag = (etag) => etag !== null && etag.startsWith(`"${A}:`);
const nameOf = (answer, id) => answer.names[answer.ids.indexOf(id)];

/** Hold a landing position of `space` until `release()`, then write `name` onto `id` carrying that position: a write that lands late. */
async function holdThenRename(space, id, name) {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const entities = mods.spaceCollection(space, 'entities');
  const landed = mods.stream.withLandingStamp(space, [mods.stream.localRow(1)], async ([patch]) => {
    await gate;
    await mods.col(entities).updateOne({ _id: id }, { $set: { name, pos: patch.pos } });
  }, HOLDER);
  await waitFor(() => mods.clock.lowestOpenPosition(mods.stream.recordPositions, space) !== undefined, HOLD_OPENS_MS, HOLD_POLL_MS, undefined, { what: 'the test\'s landing stamp to be held' });
  return { release, landed };
}

describe('the graph cloud revision is exact (Q-1070)', { skip }, () => {
  before(async () => {
    d = await openViewDoors({ suite: 'q1070-graph-cloud-revision', spaces: [A, B] });
    admin = await d.mint('gcrev-admin', {}, { admin: true });
    mods = {
      col: d.col,
      spaceCollection: d.spaceCollection,
      stream: await import('../../server/dist/sync/record-position-stream.js'),
      clock: await import('../../server/dist/util/position-clock.js'),
      cloud: await import('../../server/dist/brain/graph-cloud.js'),
    };
  });
  after(async () => { mods?.cloud.setGraphCloudCeilingsForTest?.(undefined); await d?.close(); });

  it('a write that lands below the top after a read leaves no 304 behind: the conditional read after it answers the new name', async () => {
    const id = await createEntity(A, 'before the late write');
    const settled = await cloud(A);
    assert.equal(settled.status, 200, settled.text.slice(0, 300));
    assert.ok(settled.etag, 'no hold is open: the answer has its revision as its ETag');
    const { release, landed } = await holdThenRename(A, id, 'after the late write');
    try {
      await createEntity(A, 'written above the held position and committed first');
      const during = await cloud(A);
      assert.equal(during.status, 200, during.text.slice(0, 300));
      assert.equal(nameOf(during.body, id), 'before the late write', 'the read under the hold is the old name: the case is the stale one');
      release();
      await landed;
      const after = await cloud(A, { 'If-None-Match': during.etag ?? '"none"' });
      assert.notEqual(after.status, 304, 'a 304 after the held write landed keeps the old name for every later read');
      assert.equal(after.status, 200, after.text.slice(0, 300));
      assert.equal(nameOf(after.body, id), 'after the late write');
    } finally { release(); await landed.catch(() => {}); }
  });

  it('while a position is held at or below the top, the answer has no revision as its ETag, is no-store, and says its revision is empty', async () => {
    const id = await createEntity(A, 'held-case record');
    const { release, landed } = await holdThenRename(A, id, 'held-case renamed');
    try {
      await createEntity(A, 'held-case newer record');
      const during = await cloud(A);
      assert.equal(during.status, 200, during.text.slice(0, 300));
      assert.ok(!isRevisionTag(during.etag), `an answer under an open hold carries a revision as its ETag, which a stale cache would key on: ${during.etag}`);
      assert.equal(during.cacheControl, 'no-store');
      assert.equal(during.body.revision, '');
    } finally { release(); await landed.catch(() => {}); }
    const settled = await cloud(A);
    assert.ok(settled.etag, 'the hold is over: the ETag is back');
    assert.equal(settled.cacheControl, 'private, no-cache');
    assert.equal((await cloud(A, { 'If-None-Match': settled.etag })).status, 304);
  });

  it('a view of two members reads under one deadline: the counts and every read take what is left of the call\'s startedAt', async () => {
    const proto = Object.getPrototypeOf(d.col(d.spaceCollection(A, 'entities')));
    const seen = [];
    const real = { find: proto.find, countDocuments: proto.countDocuments };
    for (const name of ['find', 'countDocuments']) {
      proto[name] = function observed(...args) {
        const given = args[1]?.maxTimeMS;
        if (/^gcrev-[ab]_(entities|edges)$/.test(this.collectionName) && typeof given === 'number') seen.push(`${name} ${this.collectionName} ${given}`);
        return real[name].apply(this, args);
      };
    }
    try {
      const startedAt = Date.now() - SPENT_MS;
      const revision = await mods.cloud.graphCloudRevision([A, B], startedAt);
      await mods.cloud.readGraphCloud('view', [A, B], revision ?? '', startedAt);
    } finally { proto.find = real.find; proto.countDocuments = real.countDocuments; }
    assert.ok(seen.length >= DEADLINED_READS, `the reads were observed (${seen.length}): ${seen.join('; ')}`);
    const over = seen.filter((s) => Number(s.split(' ')[2]) > LEFT_MS);
    assert.deepEqual(over, [], `${SPENT_MS} ms are spent and each read below was still given a clock of its own`);
  });

  it('a read over a ceiling is a 400 that does not carry the cloud\'s revision', async () => {
    await createEntity(A, 'ceiling one');
    await createEntity(A, 'ceiling two');
    assert.equal(typeof mods.cloud.setGraphCloudCeilingsForTest, 'function', 'brain/graph-cloud.ts has no setGraphCloudCeilingsForTest seam');
    mods.cloud.setGraphCloudCeilingsForTest({ records: 1 });
    try {
      const r = await cloud(A);
      assert.equal(r.status, 400, r.text.slice(0, 300));
      assert.ok(!isRevisionTag(r.etag), `a refusal carries the revision of the cloud it did not send as its ETag: ${r.etag}`);
      assert.ok(!/private/.test(r.cacheControl ?? ''), `a refusal is not marked cacheable: ${r.cacheControl}`);
    } finally { mods.cloud.setGraphCloudCeilingsForTest(undefined); }
    assert.equal((await cloud(A)).status, 200, 'the ceiling is back');
  });

  it('an edge to a fact or from a chrono entry that has an entity\'s id is left out and counted; so is an edge to an entity of another member', async () => {
    const one = await createEntity(A, 'edge ends one');
    const two = await createEntity(A, 'edge ends two');
    const onlyInB = await createEntity(B, 'edge ends only in B');
    const baseline = await mods.cloud.readGraphCloud('view', [A, B], '', Date.now());
    const edge = (_id, from, to, extra = {}) => ({ _id, from, to, label: 'gcrev', ...extra });
    // A fact and a chrono entry that have the id of an entity (ids are minted apart; an import or a restore can make them meet).
    await d.col(d.spaceCollection(A, 'facts')).insertOne({ _id: two, fact: 'a fact with the id of an entity' });
    await d.col(d.spaceCollection(A, 'chrono')).insertOne({ _id: one, title: 'a chrono entry with the id of an entity' });
    await d.col(d.spaceCollection(A, 'edges')).insertMany([
      edge('gcrev-to-fact', one, two, { toKind: 'fact' }),
      edge('gcrev-from-chrono', one, two, { fromKind: 'chrono' }),
      edge('gcrev-other-member', one, onlyInB),
      edge('gcrev-entity-entity', one, two),
      edge('gcrev-entity-entity-explicit', two, one, { fromKind: 'entity', toKind: 'entity' }),
    ]);
    const view = await mods.cloud.readGraphCloud('view', [A, B], '', Date.now());
    const drawn = [];
    for (let e = 0; e < view.edgeLabel.length; e++) {
      if (view.labels[view.edgeLabel[e]] === 'gcrev') drawn.push(`${view.ids[view.edges[2 * e]]}>${view.ids[view.edges[2 * e + 1]]}`);
    }
    assert.deepEqual(drawn.sort(), [`${one}>${two}`, `${two}>${one}`].sort(), 'only the two entity-to-entity edges of member A are drawn');
    assert.equal(view.edgesLeftOut - baseline.edgesLeftOut, 3, 'the fact end, the chrono end and the other member\'s entity are counted, not drawn');
    const alone = await mods.cloud.readGraphCloud(A, [A], '', Date.now());
    const aloneDrawn = alone.edgeLabel.filter((l) => alone.labels[l] === 'gcrev').length;
    assert.equal(aloneDrawn, 2, 'read alone, member A draws the same two');
  });

  it('a member with more rows than one page of the read is read whole, each record once and in id order', async () => {
    const entities = d.col(d.spaceCollection(B, 'entities'));
    const docs = Array.from({ length: PAST_TWO_PAGES }, (_, i) => ({ _id: `gcrev-page-${String(i).padStart(6, '0')}`, name: `paged ${i}`, type: 'Paged' }));
    await entities.insertMany(docs);
    const held = await entities.countDocuments({});
    const read = await mods.cloud.readGraphCloud(B, [B], '', Date.now());
    assert.equal(read.ids.length, held, 'every record of the member is in the cloud');
    assert.equal(new Set(read.ids).size, held, 'no record is read twice');
    assert.deepEqual(read.ids, [...read.ids].sort(), 'the records are in id order');
    assert.equal(read.ids.filter((id) => id.startsWith('gcrev-page-')).length, PAST_TWO_PAGES);
  });
});
