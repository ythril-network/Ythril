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
 * 5. **The revision moves on a write to any record collection** of a member: facts, chrono, files and links as well as entities and edges, a
 *    delete included (bundle-443). A client holding a cloud that draws those records is never answered 304 over a change to one.
 * 6. **`kinds=all` holds the rows that are records, and only those**: a file chunk row and a deleted file are not files, a live row under a
 *    legacy key is, a fact with an entity's id is a record of its own and an edge ends at the kind it names, a link is a line.
 * 7. **Over a ceiling `kinds=all` cuts, and says what it cut**; without it the read is refused as it was. `all=1` raises the ceilings to
 *    `allRecords` and `allEdges` and bounds the names together (`allNameChars`); one such read runs at a time per caller and two per
 *    instance (a read past either is 503 with `Retry-After`), and a read whose client left stops. A cut says how many of each kind it shows.
 *    These need the ceilings lowered, which only a server in this process allows: the stack's server (`graph-cloud-kinds.test.js`) cannot.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), npm run build:server, then
 *      node --test testing/standalone/the-graph-cloud-revision-is-exact-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openViewDoors } from './_view-doors.mjs';
import { serverDriver } from './_quad-source-faults.mjs';
import { waitFor } from '../_shared/wait-for.mjs';
import { elapse } from '../_shared/sleep.mjs';

const skip = await mongoSkipReason();
const A = 'gcrev-a';
const B = 'gcrev-b';
/** Bundle-443: the space whose collections are written one by one, the one rows are written into by hand, and the two members of the cut. */
const REV = 'gcrev-rev';
const KINDS = 'gcrev-kinds';
const CUT_C = 'gcrev-cut-c';
const CUT_D = 'gcrev-cut-d';
const HOLDER = 'graphcloudtest';
/** How much of the read deadline the deadline case says is already spent, and so the most any read may then be given. */
const SPENT_MS = 6000;
const LEFT_MS = 4000;
/** The reads that carry a deadline when two members are read: a count and a find of each collection of each. */
const DEADLINED_READS = 8;
/** How long a stamp may take to be held, and how often that is looked at. */
const HOLD_OPENS_MS = 10_000;
const HOLD_POLL_MS = 5;
/** How long a read whose client left is given to show it goes on (bundle-443): its next reads follow its first page within milliseconds. */
const GONE_WINDOW_MS = 1500;
/** More rows of one member than one page of the read holds (`PAGE_ROWS`), so the read must take a second and a third page. */
const PAST_TWO_PAGES = 10_003;

let d, admin, mods;

const cloudUrl = (space, query = '') => `${d.server.url}/api/brain/spaces/${encodeURIComponent(space)}/graph-cloud${query ? `?${query}` : ''}`;
/** The cloud as the route answers it, with the headers `d.rest` does not return. `query` is the query string after the `?` (`kinds=all`, `kinds=all&all=1`); `key` another caller's token. */
async function cloud(space, headers = {}, query = '', key = admin.key) {
  const r = await fetch(cloudUrl(space, query), { headers: { Authorization: `Bearer ${key}`, ...headers }, signal: AbortSignal.timeout(60_000) });
  const text = await r.text();
  let body = null; try { body = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  return { status: r.status, body, text, etag: r.headers.get('etag'), cacheControl: r.headers.get('cache-control'), retryAfter: r.headers.get('retry-after') };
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
    d = await openViewDoors({ suite: 'q1070-graph-cloud-revision', spaces: [A, B, REV, KINDS, CUT_C, CUT_D] });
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

  describe('the revision moves on a write to any record collection (bundle-443)', () => {
    /** One row landing the way a write lands: it takes a position of the space under the hold, and carries it. */
    const land = (space, part, doc) => mods.stream.withLandingStamp(space, [mods.stream.localRow(1)], async ([patch]) => {
      await d.col(d.spaceCollection(space, part)).insertOne({ ...doc, seq: patch.seq, pos: patch.pos });
    }, HOLDER);
    const settledTag = async (query) => {
      const r = await cloud(REV, {}, query);
      assert.equal(r.status, 200, r.text.slice(0, 300));
      assert.ok(r.etag?.startsWith(`"${REV}:`), `no hold is open: the answer has its revision as its ETag (${r.etag})`);
      return r.etag;
    };

    for (const [part, doc] of [
      ['facts', { _id: 'rev-fact', fact: 'a fact of the revision case' }],
      ['chrono', { _id: 'rev-chrono', title: 'a chrono entry of the revision case', type: 'event', startsAt: new Date().toISOString() }],
      ['files', { _id: 'rev/file.md', path: 'rev/file.md' }],
      ['links', { _id: 'rev-link', spaceId: REV, from: 'rev-fact', fromKind: 'fact', to: 'rev-entity', toKind: 'entity', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }],
    ]) {
      it(`a row landing in ${part} changes the revision, so a client holding the cloud is not answered 304 over it`, async () => {
        const before = await settledTag('kinds=all');
        await land(REV, part, doc);
        const after = await cloud(REV, { 'If-None-Match': before }, 'kinds=all');
        assert.notEqual(after.status, 304, `a write to ${part} left the revision where it was: the client keeps a cloud that lacks it`);
        assert.equal(after.status, 200, after.text.slice(0, 300));
        assert.notEqual(after.etag, before, `the revision after a write to ${part}`);
      });
    }

    it('a delete in facts, which raises no position, changes the revision through the count', async () => {
      await land(REV, 'facts', { _id: 'rev-fact-gone', fact: 'a fact that goes' });
      const before = await settledTag('kinds=all');
      await d.col(d.spaceCollection(REV, 'facts')).deleteOne({ _id: 'rev-fact-gone' });
      const after = await cloud(REV, { 'If-None-Match': before }, 'kinds=all');
      assert.equal(after.status, 200, `a delete from facts left the revision where it was (${after.status})`);
      assert.notEqual(after.etag, before);
    });

    describe('the files part of the revision is the caller\'s to read (review of 2026-12-09, S2)', () => {
      let narrowKey, wideKey;
      before(async () => {
        narrowKey = (await d.mint('gcrev-rev-no-files', { [REV]: d.row({ knowledge: 'read' }) })).key;
        wideKey = (await d.mint('gcrev-rev-files', { [REV]: d.row({ knowledge: 'read', files: 'read' }) })).key;
      });
      const tagOf = async (key, query = 'kinds=all') => {
        const r = await cloud(REV, {}, query, key);
        assert.equal(r.status, 200, r.text.slice(0, 300));
        assert.ok(r.etag?.startsWith(`"${REV}:`), `no hold is open: the answer has its revision as its ETag (${r.etag})`);
        return r.etag;
      };

      it('a caller who may not read files gets a revision that no file write moves, and one who may gets another', async () => {
        const narrowBefore = await tagOf(narrowKey), wideBefore = await tagOf(wideKey);
        assert.notEqual(narrowBefore, wideBefore, 'two callers who get different answers share one revision: a cache keyed on it serves one the other\'s');
        await land(REV, 'files', { _id: 'rev/s2-file.md', path: 'rev/s2-file.md' });
        assert.equal(await tagOf(narrowKey), narrowBefore, 'a file write moved the revision of a caller who reads no file: its top and count reach him');
        assert.notEqual(await tagOf(wideKey), wideBefore, 'a file write left the revision of a caller who reads files where it was');
      });

      it('the plain cloud\'s revision is the same for both callers, and is the one it always was', async () => {
        const narrow = await tagOf(narrowKey, ''), wide = await tagOf(wideKey, '');
        assert.equal(narrow, wide);
        assert.match(narrow, new RegExp(`^"${REV}:\\d+\\.\\d+\\.\\d+\\.\\d+"$`), 'today\'s text: <member>:<entityTop>.<entityCount>.<edgeTop>.<edgeCount>');
      });
    });
  });

  describe('the rows that are records, and the ones that are not (bundle-443)', () => {
    const NOW = new Date().toISOString();
    const link = (_id, from, fromKind, to, toKind) => ({ _id, spaceId: KINDS, from, fromKind, to, toKind, createdAt: NOW, updatedAt: NOW });
    const kindsOf = (body) => {
      assert.deepEqual(body.kinds, ['entity', 'fact', 'chrono', 'file'], 'the kinds table');
      const out = [];
      for (let m = 0; m < body.members.length; m++) for (let k = 0; k < 4; k++) for (let i = 0; i < body.memberKindRecords[m * 4 + k]; i++) out.push(body.kinds[k]);
      return out;
    };
    /** The index of the record of `kind` with `id`: an id alone can name two records, one of each kind. */
    const indexOf = (body, kind, id) => { const k = kindsOf(body); return body.ids.findIndex((x, i) => x === id && k[i] === kind); };
    const linesOf = (body, pairs, labels) => Array.from({ length: (pairs ?? []).length / 2 }, (_, e) => `${pairs[2 * e]}>${pairs[2 * e + 1]}:${body.labels[labels[e]]}`);
    let tokenNoFiles, tokenFiles;

    before(async () => {
      const edge = (_id, from, to, label, extra = {}) => ({ _id, from, to, label, ...extra });
      await d.col(d.spaceCollection(KINDS, 'entities')).insertMany([
        { _id: 'k-ent', name: 'an entity', type: 'Thing' },
        { _id: 'k-twin', name: 'the entity of the shared id', type: 'Thing' },
      ]);
      await d.col(d.spaceCollection(KINDS, 'facts')).insertMany([
        { _id: 'k-fact', fact: 'a fact' },
        { _id: 'k-twin', fact: 'the fact of the shared id' },
      ]);
      await d.col(d.spaceCollection(KINDS, 'chrono')).insertOne({ _id: 'k-chrono', title: 'a chrono entry', type: 'event', startsAt: NOW });
      await d.col(d.spaceCollection(KINDS, 'files')).insertMany([
        { _id: 'docs/live.md', path: 'docs/live.md' },
        { _id: 'docs/live.md#chunk-0', path: 'docs/live.md', parentFileId: 'docs/live.md' },
        { _id: 'docs/gone.md', path: 'docs/gone.md', deletedAt: NOW },
        // Stored under a spelling bundle-71 no longer writes: still a live row, and the listing door reads it where it is.
        { _id: 'docs//legacy.md', path: 'docs//legacy.md' },
      ]);
      await d.col(d.spaceCollection(KINDS, 'edges')).insertMany([
        edge('k-e-fact', 'k-ent', 'k-fact', 'about', { toKind: 'fact' }),
        edge('k-e-twin-fact', 'k-twin', 'k-twin', 'twinned', { toKind: 'fact' }),
        edge('k-e-twin-entity', 'k-ent', 'k-twin', 'to-entity'),
        edge('k-e-nowhere', 'k-ent', 'k-nowhere', 'dangling'),
      ]);
      await d.col(d.spaceCollection(KINDS, 'links')).insertMany([
        link('k-l-fact-entity', 'k-fact', 'fact', 'k-ent', 'entity'),
        link('k-l-chrono-fact', 'k-chrono', 'chrono', 'k-fact', 'fact'),
        link('k-l-file-chrono', 'docs/live.md', 'file', 'k-chrono', 'chrono'),
      ]);
      tokenNoFiles = (await d.mint('gcrev-no-files', { [KINDS]: d.row({ knowledge: 'read' }) })).key;
      tokenFiles = (await d.mint('gcrev-files', { [KINDS]: d.row({ knowledge: 'read', files: 'read' }) })).key;
    });

    it('a file chunk row and a deleted file are not records; a live row under a legacy key is', async () => {
      const r = await cloud(KINDS, {}, 'kinds=all');
      assert.equal(r.status, 200, r.text.slice(0, 500));
      const kindOf = kindsOf(r.body);
      const files = r.body.ids.filter((_, i) => kindOf[i] === 'file').sort();
      assert.deepEqual(files, ['docs//legacy.md', 'docs/live.md'], 'the live files, the chunk row and the flagged file left out');
      assert.ok(!r.text.includes('docs/gone.md') && !r.text.includes('#chunk-0'), 'neither the deleted file nor the chunk reached the answer');
      assert.deepEqual(r.body.memberKindRecords.slice(0, 4), [2, 2, 1, 2]);
      assert.equal(r.body.names[indexOf(r.body, 'file', 'docs/live.md')], 'docs/live.md', 'a file is named by its path');
    });

    it('a token with knowledge read and no files read gets no file rows; one with files read gets them', async () => {
      const narrow = await cloud(KINDS, {}, 'kinds=all', tokenNoFiles);
      assert.equal(narrow.status, 200, narrow.text.slice(0, 500));
      assert.deepEqual(narrow.body.memberKindRecords, [2, 2, 1, 0]);
      assert.ok(!narrow.text.includes('docs/live.md'), 'a path reached a caller that may not read files');
      const wide = await cloud(KINDS, {}, 'kinds=all', tokenFiles);
      assert.equal(wide.status, 200, wide.text.slice(0, 500));
      assert.deepEqual(wide.body.memberKindRecords, [2, 2, 1, 2]);
    });

    it('a fact with the id of an entity stays a record of its own, and an edge ends at the record of the kind it names', async () => {
      const r = await cloud(KINDS, {}, 'kinds=all');
      assert.equal(r.status, 200, r.text.slice(0, 500));
      const entityTwin = indexOf(r.body, 'entity', 'k-twin'), factTwin = indexOf(r.body, 'fact', 'k-twin');
      const entity = indexOf(r.body, 'entity', 'k-ent'), fact = indexOf(r.body, 'fact', 'k-fact');
      assert.ok(entityTwin >= 0 && factTwin >= 0 && entityTwin !== factTwin, 'two records, one id');
      assert.equal(r.body.names[entityTwin], 'the entity of the shared id');
      assert.equal(r.body.names[factTwin], 'the fact of the shared id');
      assert.deepEqual(linesOf(r.body, r.body.edges, r.body.edgeLabel).sort(), [
        `${entity}>${fact}:about`, `${entity}>${entityTwin}:to-entity`, `${entityTwin}>${factTwin}:twinned`,
      ].sort(), 'an end with no kind is the entity, and toKind fact is the fact, though one id names both');
      assert.equal(r.body.edgesLeftOut, 1, 'only the edge to a record that is nowhere is left out: an edge to a fact is drawn now');
    });

    it('a link between a fact and an entity is a line with its class label, from the fact to the entity, for every class whose two ends are in the cloud', async () => {
      const r = await cloud(KINDS, {}, 'kinds=all');
      assert.equal(r.status, 200, r.text.slice(0, 500));
      const at = (kind, id) => indexOf(r.body, kind, id);
      assert.deepEqual(linesOf(r.body, r.body.links, r.body.linkLabel).sort(), [
        `${at('fact', 'k-fact')}>${at('entity', 'k-ent')}:fact.entityIds`,
        `${at('chrono', 'k-chrono')}>${at('fact', 'k-fact')}:chrono.memoryIds`,
        `${at('file', 'docs/live.md')}>${at('chrono', 'k-chrono')}:file.chronoIds`,
      ].sort());
    });
  });

  describe('the cut and all=1, with the ceilings lowered (bundle-443)', () => {
  const NOW = new Date().toISOString();
  const VIEW_NAME = 'gcrev-cut-view';
  const VIEW = `@${VIEW_NAME}`;
  /**
   * Two members, entities first in each. Entities C 3 + D 2, facts C 2 + D 3, chrono C 2 + D 1, files C 1: 14 records.
   * The edges and links of the lines: five edges, three links, eight lines, every end a record that exists.
   */
  const pick = (body, kind, id) => {
    const k = [];
    for (let m = 0; m < body.members.length; m++) for (let kk = 0; kk < 4; kk++) for (let i = 0; i < body.memberKindRecords[m * 4 + kk]; i++) k.push(body.kinds[kk]);
    return body.ids.findIndex((x, i) => x === id && k[i] === kind);
  };
  const idsOf = (body) => body.ids;
  const readView = async (query) => {
    const r = await fetch(cloudUrl(VIEW, query), { headers: { Authorization: `Bearer ${admin.key}` }, signal: AbortSignal.timeout(60_000) });
    const text = await r.text();
    let body = null; try { body = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
    return { status: r.status, body, text, retryAfter: r.headers.get('retry-after'), headers: r.headers };
  };
  const lines = (body, pairs, labels) => Array.from({ length: (pairs ?? []).length / 2 }, (_, e) => `${body.ids[pairs[2 * e]]}>${body.ids[pairs[2 * e + 1]]}:${body.labels[labels[e]]}`);

  before(async () => {
    const cols = (member, part) => d.col(d.spaceCollection(member, part));
    const link = (member, _id, from, fromKind, to, toKind) => ({ _id, spaceId: member, from, fromKind, to, toKind, createdAt: NOW, updatedAt: NOW });
    const edge = (_id, from, to, label, extra = {}) => ({ _id, from, to, label, ...extra });
    await cols(CUT_C, 'entities').insertMany([1, 2, 3].map((n) => ({ _id: `c-e${n}`, name: `cut c entity ${n}`, type: 'Thing' })));
    await cols(CUT_C, 'facts').insertMany([1, 2].map((n) => ({ _id: `c-f${n}`, fact: `cut c fact ${n}` })));
    await cols(CUT_C, 'chrono').insertMany([1, 2].map((n) => ({ _id: `c-c${n}`, title: `cut c chrono ${n}`, type: 'event', startsAt: NOW })));
    await cols(CUT_C, 'files').insertOne({ _id: 'cut/c-file.md', path: 'cut/c-file.md' });
    await cols(CUT_D, 'entities').insertMany([1, 2].map((n) => ({ _id: `d-e${n}`, name: `cut d entity ${n}`, type: 'Thing' })));
    await cols(CUT_D, 'facts').insertMany([1, 2, 3].map((n) => ({ _id: `d-f${n}`, fact: `cut d fact ${n}` })));
    await cols(CUT_D, 'chrono').insertOne({ _id: 'd-c1', title: 'cut d chrono 1', type: 'event', startsAt: NOW });
    await cols(CUT_C, 'edges').insertMany([
      edge('ce-1', 'c-e1', 'c-e2', 'contains'),
      edge('ce-2', 'c-e1', 'c-f1', 'about', { toKind: 'fact' }),
      edge('ce-3', 'c-e1', 'c-c1', 'about', { toKind: 'chrono' }),
    ]);
    await cols(CUT_D, 'edges').insertMany([
      edge('de-1', 'd-e1', 'd-e2', 'contains'),
      edge('de-2', 'd-e1', 'd-f2', 'about', { toKind: 'fact' }),
    ]);
    await cols(CUT_C, 'links').insertMany([
      link(CUT_C, 'cl-1', 'c-f1', 'fact', 'c-e3', 'entity'),
      link(CUT_C, 'cl-2', 'cut/c-file.md', 'file', 'c-e1', 'entity'),
    ]);
    await cols(CUT_D, 'links').insertOne(link(CUT_D, 'dl-1', 'd-f3', 'fact', 'd-e1', 'entity'));
    const view = await d.rest(admin.key, 'POST', '/api/views', { name: VIEW_NAME, members: [CUT_C, CUT_D] });
    assert.equal(view.status, 201, view.text.slice(0, 300));
  });
  after(async () => {
    mods?.cloud.setGraphCloudCeilingsForTest?.(undefined);
    await d?.rest(admin.key, 'DELETE', `/api/views/${encodeURIComponent(VIEW)}`).catch(() => {});
  });

  it('the view holds 14 records and 8 lines before any ceiling is lowered, and nothing is cut', async () => {
    const r = await readView('kinds=all');
    assert.equal(r.status, 200, r.text.slice(0, 500));
    assert.deepEqual(r.body.memberKindRecords, [3, 2, 2, 1, 2, 3, 1, 0]);
    assert.equal(r.body.ids.length, 14);
    assert.equal(r.body.edgeLabel.length + r.body.linkLabel.length, 8);
    assert.ok(!('cut' in r.body), 'nothing was cut');
  });

  it('over the record ceiling the answer is cut and not refused: entities before facts, each kind\'s quota over the members in order, cut.records exact', async () => {
    mods.cloud.setGraphCloudCeilingsForTest({ records: 8 });
    try {
      const r = await readView('kinds=all');
      assert.equal(r.status, 200, `a cut answer, not a refusal: ${r.status} ${r.text.slice(0, 300)}`);
      // 5 entities, then 3 of the 5 facts: the quota of 3 goes to the first member for its 2 and to the second for 1. Each member keeps its block.
      assert.deepEqual(r.body.memberKindRecords, [3, 2, 0, 0, 2, 1, 0, 0]);
      assert.deepEqual(r.body.memberRecords, [5, 3]);
      assert.deepEqual(idsOf(r.body), ['c-e1', 'c-e2', 'c-e3', 'c-f1', 'c-f2', 'd-e1', 'd-e2', 'd-f1']);
      assert.equal(r.body.cut.records.shown, 8);
      assert.equal(r.body.cut.records.total, 14, 'the total is every record of every kind and member the caller reads');
      // Peer review (KNOWL 2026-12-09): the notice and the kind pills say how many of each kind were loaded, in `kinds` order.
      assert.deepEqual(r.body.cut.records.byKind, [{ shown: 5, total: 5 }, { shown: 3, total: 5 }, { shown: 0, total: 3 }, { shown: 0, total: 1 }]);
    } finally { mods.cloud.setGraphCloudCeilingsForTest(undefined); }
  });

  it('a ceiling under the entities keeps entities alone, the first member\'s before the second\'s, and cuts the facts altogether', async () => {
    mods.cloud.setGraphCloudCeilingsForTest({ records: 4 });
    try {
      const r = await readView('kinds=all');
      assert.equal(r.status, 200, r.text.slice(0, 300));
      assert.deepEqual(r.body.memberKindRecords, [3, 0, 0, 0, 1, 0, 0, 0]);
      assert.deepEqual(idsOf(r.body), ['c-e1', 'c-e2', 'c-e3', 'd-e1']);
      assert.deepEqual(r.body.cut.records, {
        shown: 4, total: 14,
        byKind: [{ shown: 4, total: 5 }, { shown: 0, total: 5 }, { shown: 0, total: 3 }, { shown: 0, total: 1 }],
      });
    } finally { mods.cloud.setGraphCloudCeilingsForTest(undefined); }
  });

  it('a cut keeps the edges and links between shown records only and counts the rest in cut.edges', async () => {
    mods.cloud.setGraphCloudCeilingsForTest({ records: 8 });
    try {
      const r = await readView('kinds=all');
      assert.equal(r.status, 200, r.text.slice(0, 300));
      assert.deepEqual(lines(r.body, r.body.edges, r.body.edgeLabel).sort(), ['c-e1>c-e2:contains', 'c-e1>c-f1:about', 'd-e1>d-e2:contains']);
      assert.deepEqual(lines(r.body, r.body.links, r.body.linkLabel), ['c-f1>c-e3:fact.entityIds']);
      assert.deepEqual(r.body.cut.edges, { shown: 4, total: 8 }, 'eight lines, four between shown records: the other four are the cut\'s, not "left out"');
      assert.equal(r.body.edgesLeftOut, 0, 'edgesLeftOut is for an end the cloud never draws, and every end here is a record of a kind it reads');
    } finally { mods.cloud.setGraphCloudCeilingsForTest(undefined); }
  });

  it('over the edge ceiling the lines are cut, edges before links, and the answer is not refused; a plain read still is', async () => {
    mods.cloud.setGraphCloudCeilingsForTest({ edges: 2 });
    try {
      const r = await readView('kinds=all');
      assert.equal(r.status, 200, `edges are cut under kinds=all, never refused: ${r.status} ${r.text.slice(0, 300)}`);
      assert.deepEqual(lines(r.body, r.body.edges, r.body.edgeLabel), ['c-e1>c-e2:contains', 'c-e1>c-f1:about'], 'the first two edges of the first member, in id order');
      assert.deepEqual(r.body.links ?? [], []);
      assert.deepEqual(r.body.cut, {
        records: { shown: 14, total: 14, byKind: [{ shown: 5, total: 5 }, { shown: 5, total: 5 }, { shown: 3, total: 3 }, { shown: 1, total: 1 }] },
        edges: { shown: 2, total: 8 },
      });
    } finally { mods.cloud.setGraphCloudCeilingsForTest(undefined); }
  });

  // Review of 2026-12-09, M3: the lines the read did not reach are counted, and only the ones whose two ends are of a kind this caller reads.
  it('the lines a stopped read did not reach are counted without the ones whose end is a kind the caller may not read', async () => {
    mods.cloud.setGraphCloudCeilingsForTest({ edges: 2 });
    try {
      const narrow = (await d.mint('gcrev-m3-no-files', { [CUT_C]: d.row({ knowledge: 'read' }) })).key;
      const wide = await cloud(CUT_C, {}, 'kinds=all');
      assert.equal(wide.status, 200, wide.text.slice(0, 300));
      assert.deepEqual(wide.body.cut.edges, { shown: 2, total: 5 }, 'three edges and two links of the member, two of them shown');
      const r = await cloud(CUT_C, {}, 'kinds=all', narrow);
      assert.equal(r.status, 200, r.text.slice(0, 300));
      assert.deepEqual(r.body.cut.edges, { shown: 2, total: 4 }, 'the link from a file the caller may not read is no line of this cloud: it is not counted as one the cut left out');
    } finally { mods.cloud.setGraphCloudCeilingsForTest(undefined); }
  });

  // GUARD: passes on the base by design. A request that did not opt in is answered as it always was, so an open tab never reads a cut as whole.
  it('GUARD: without kinds=all a read over the record or the edge ceiling is refused, as it was', async () => {
    for (const lowered of [{ records: 4 }, { edges: 2 }]) {
      mods.cloud.setGraphCloudCeilingsForTest(lowered);
      try {
        const plain = await readView('');
        assert.equal(plain.status, 400, `${JSON.stringify(lowered)}: ${plain.text.slice(0, 200)}`);
        assert.ok(!plain.body?.ids, 'a refusal carries no records');
      } finally { mods.cloud.setGraphCloudCeilingsForTest(undefined); }
    }
  });

  it('all=1 raises the record and edge ceilings to allRecords and allEdges: with room for all of it nothing is cut', async () => {
    mods.cloud.setGraphCloudCeilingsForTest({ records: 4, edges: 2, allRecords: 20, allEdges: 20 });
    try {
      const cutRead = await readView('kinds=all');
      assert.ok(cutRead.body?.cut, 'the lowered ceilings cut the read without all=1');
      const r = await readView('kinds=all&all=1');
      assert.equal(r.status, 200, r.text.slice(0, 300));
      assert.equal(r.body.ids.length, 14);
      assert.equal(r.body.edgeLabel.length + r.body.linkLabel.length, 8);
      assert.ok(!('cut' in r.body), 'all=1 held every record and line');
    } finally { mods.cloud.setGraphCloudCeilingsForTest(undefined); }
  });

  it('all=1 is held to allRecords and allEdges: over them the answer is cut again, with their figures', async () => {
    mods.cloud.setGraphCloudCeilingsForTest({ records: 4, edges: 2, allRecords: 10, allEdges: 5 });
    try {
      const r = await readView('kinds=all&all=1');
      assert.equal(r.status, 200, r.text.slice(0, 300));
      assert.equal(r.body.ids.length, 10, 'the five entities and the five facts');
      assert.equal(pick(r.body, 'chrono', 'c-c1'), -1);
      assert.deepEqual(r.body.cut.records, {
        shown: 10, total: 14,
        byKind: [{ shown: 5, total: 5 }, { shown: 5, total: 5 }, { shown: 0, total: 3 }, { shown: 0, total: 1 }],
      });
      // Six of the eight lines lie between shown records; five are kept, the four edges first and then the first link.
      assert.deepEqual(r.body.cut.edges, { shown: 5, total: 8 });
      assert.equal(r.body.edgeLabel.length, 4);
      assert.deepEqual(lines(r.body, r.body.links, r.body.linkLabel), ['c-f1>c-e3:fact.entityIds']);
    } finally { mods.cloud.setGraphCloudCeilingsForTest(undefined); }
  });

  // Peer review (KNOWL 2026-12-09): under all=1 the names together are bounded too, and past the bound records are cut as past the record ceiling.
  it('all=1 is held to allNameChars: the records whose names pass it are cut in the cut\'s own order, entities first', async () => {
    // Entity names are 14 code points (5 of them: 70), fact names 12: 106 holds the entities and three facts, and not the fourth.
    mods.cloud.setGraphCloudCeilingsForTest({ allRecords: 20, allEdges: 20, allNameChars: 106 });
    try {
      const r = await readView('kinds=all&all=1');
      assert.equal(r.status, 200, r.text.slice(0, 300));
      assert.deepEqual(idsOf(r.body), ['c-e1', 'c-e2', 'c-e3', 'c-f1', 'c-f2', 'd-e1', 'd-e2', 'd-f1']);
      assert.deepEqual(r.body.memberKindRecords, [3, 2, 0, 0, 2, 1, 0, 0]);
      assert.deepEqual(r.body.cut.records, {
        shown: 8, total: 14,
        byKind: [{ shown: 5, total: 5 }, { shown: 3, total: 5 }, { shown: 0, total: 3 }, { shown: 0, total: 1 }],
      });
      assert.ok(r.body.names.reduce((n, s) => n + [...s].length, 0) <= 106, 'the names together stay within the bound');
    } finally { mods.cloud.setGraphCloudCeilingsForTest(undefined); }
  });

  describe('a read whose client has gone counts nothing more (review of 2026-12-09, guard)', () => {
    /** Every `countDocuments` the driver is asked for a collection of the cut view, with `onCount` told of each; `restore()` puts the driver back. */
    function watchCounts({ onFind } = {}) {
      const proto = Object.getPrototypeOf(d.col(d.spaceCollection(CUT_C, 'entities')));
      const real = { find: proto.find, countDocuments: proto.countDocuments };
      const counted = [];
      proto.countDocuments = function observed(...args) {
        if (/^gcrev-cut-[cd]_/.test(this.collectionName)) counted.push(this.collectionName);
        return real.countDocuments.apply(this, args);
      };
      proto.find = function observed(...args) {
        if (/^gcrev-cut-[cd]_/.test(this.collectionName)) onFind?.(this.collectionName);
        return real.find.apply(this, args);
      };
      return { counted, restore() { proto.find = real.find; proto.countDocuments = real.countDocuments; } };
    }

    it('the revision\'s counts are not asked once the signal has aborted', async () => {
      const gone = new AbortController();
      gone.abort();
      const watch = watchCounts();
      try {
        await assert.rejects(mods.cloud.graphCloudRevision([CUT_C, CUT_D], Date.now(), { kinds: true, signal: gone.signal }), { name: 'AbortError' });
      } finally { watch.restore(); }
      assert.deepEqual(watch.counted, [], 'a revision of a client that has gone counted every collection of every member');
    });

    it('the final count of a read that stopped early is not asked once the signal has aborted', async () => {
      mods.cloud.setGraphCloudCeilingsForTest({ edges: 2 });
      const gone = new AbortController();
      let abortedAt = -1;
      const watch = watchCounts({ onFind: (name) => { if (name.endsWith('_edges') && abortedAt < 0) { abortedAt = watch.counted.length; gone.abort(); } } });
      try {
        await assert.rejects(
          mods.cloud.readGraphCloudKinds(VIEW, [CUT_C, CUT_D], '', { caller: { instanceAdmin: true }, all: false, startedAt: Date.now(), signal: gone.signal }),
          { name: 'AbortError' },
        );
      } finally { watch.restore(); mods.cloud.setGraphCloudCeilingsForTest(undefined); }
      assert.ok(abortedAt >= 0, 'the edges were read: the case is the stop after the lines');
      assert.deepEqual(watch.counted.slice(abortedAt), [], 'a read whose client had gone counted the lines it did not reach');
    });
  });

  // Pre-ship lens sweep (fix round 5, T2): the forced read's deadline is its own, the plain one's is shorter.
  describe('the read\'s deadline', () => {
    /** The plain read's own deadline in ms (`READ_MS` of the read), which a forced read must be given more than. */
    const PLAIN_READ_MS = 10_000;
    /** The `maxTimeMS` of every count and find the read asks of the cut view's collections, in the order asked. */
    function watchDeadlines() {
      const proto = Object.getPrototypeOf(d.col(d.spaceCollection(CUT_C, 'entities')));
      const real = { find: proto.find, countDocuments: proto.countDocuments };
      const seen = [];
      const note = (name, options) => { if (/^gcrev-cut-[cd]_/.test(name)) seen.push(options?.maxTimeMS); };
      proto.countDocuments = function observed(filter, options, ...rest) { note(this.collectionName, options); return real.countDocuments.call(this, filter, options, ...rest); };
      proto.find = function observed(filter, options, ...rest) { note(this.collectionName, options); return real.find.call(this, filter, options, ...rest); };
      return { seen, restore() { proto.find = real.find; proto.countDocuments = real.countDocuments; } };
    }
    const readWith = async (all) => {
      const watch = watchDeadlines();
      try {
        await mods.cloud.readGraphCloudKinds(VIEW, [CUT_C, CUT_D], '', { caller: { instanceAdmin: true }, all, startedAt: Date.now() });
      } finally { watch.restore(); }
      return watch.seen;
    };

    it('a read without all=1 is given the plain deadline for every count and read, and one with it the longer one', async () => {
      const plain = await readWith(false);
      assert.ok(plain.length > 0 && plain.every((ms) => typeof ms === 'number'), `the reads carry a deadline: ${plain}`);
      assert.ok(Math.max(...plain) <= PLAIN_READ_MS, `a plain read's deadlines are at most ${PLAIN_READ_MS} ms: ${plain}`);
      const forced = await readWith(true);
      assert.ok(forced.length > 0 && forced.every((ms) => typeof ms === 'number'), `the reads carry a deadline: ${forced}`);
      assert.ok(Math.min(...forced) > PLAIN_READ_MS, `an all=1 read takes the longer deadline of ${mods.cloud.GRAPH_CLOUD_ALL_READ_MS} ms, not the plain one: ${forced}`);
      assert.ok(Math.max(...forced) <= mods.cloud.GRAPH_CLOUD_ALL_READ_MS);
    });

    // Drive 3 (fix round 6, V2): 260,100 records on a one-CPU database ran the plain read's 10 s out while it read rows, and the answer was
    // a 503 with no cloud. The design says a cloud over its limits is cut and says so, so a read the deadline stops answers what it read.
    describe('a read the deadline stops while it reads answers a cut, never a 503 (fix round 6, V2)', () => {
      /** The deadline lowered for the case: well past the counts, which take milliseconds, and well under the delay of the page that follows. */
      const LOWERED_MS = 1500;
      const SLOW_PAGE_MS = 2500;
      /** The store's own answer when a deadline passed: code 50, `MaxTimeMSExpired`. */
      const expired = () => new (serverDriver().MongoServerError)({ message: 'operation exceeded time limit', code: 50, codeName: 'MaxTimeMSExpired' });
      const proto = () => Object.getPrototypeOf(d.col(d.spaceCollection(CUT_C, 'entities')));
      /**
       * The first page of the first member's facts is delivered `delayMs` late (the store answered within its deadline and the answer took long to
       * arrive), or fails with the store's deadline when `fails` is set. The cursors of every other collection are the driver's own.
       */
      function slowFirstFacts({ delayMs = 0, fails = false } = {}) {
        const real = { find: proto().find };
        let hit = false;
        proto().find = function observed(...args) {
          const cursor = real.find.apply(this, args);
          // the read's pages sort by id; the revision's read of the top position does not
          if (this.collectionName !== `${CUT_C}_facts` || args[1]?.sort?._id !== 1 || hit) return cursor;
          hit = true;
          const toArray = cursor.toArray;
          cursor.toArray = async function late(...rest) {
            if (fails) throw expired();
            await elapse(delayMs, 'simulated latency: the first page of facts arrives after the read\'s deadline');
            return toArray.apply(this, rest);
          };
          return cursor;
        };
        return { restore() { proto().find = real.find; } };
      }
      /** Every count of a collection of the cut view whose name ends in `suffix` fails with the store's deadline. */
      function failingCounts(suffix) {
        const real = { countDocuments: proto().countDocuments };
        proto().countDocuments = function observed(...args) {
          if (/^gcrev-cut-[cd]_/.test(this.collectionName) && this.collectionName.endsWith(suffix)) return Promise.reject(expired());
          return real.countDocuments.apply(this, args);
        };
        return { restore() { proto().countDocuments = real.countDocuments; } };
      }
      /**
       * The first page of the edges of `member` is delivered `delayMs` late (fix round 9, H2: the deadline passes while the lines are read, not
       * the records). The default member is the first, whose three edges are shown: the page arrives late, its rows are the read's, and the
       * next page asked (the second member's) is the one the deadline stops.
       */
      function slowFirstEdges({ member = CUT_C, delayMs }) {
        const real = { find: proto().find };
        let hit = false;
        proto().find = function observed(...args) {
          const cursor = real.find.apply(this, args);
          if (this.collectionName !== `${member}_edges` || args[1]?.sort?._id !== 1 || hit) return cursor;
          hit = true;
          const toArray = cursor.toArray;
          cursor.toArray = async function late(...rest) {
            await elapse(delayMs, 'simulated latency: the first page of edges arrives after the read\'s deadline');
            return toArray.apply(this, rest);
          };
          return cursor;
        };
        return { restore() { proto().find = real.find; } };
      }
      /**
       * Every count of the cut view's edges and links fails with the store's deadline once the read has begun its lines (the revision's counts,
       * which come before the first page of edges, are the store's own): the count of the lines the read did not reach is the one that fails.
       */
      function failingLineCountsOnceLinesAreRead() {
        const real = { find: proto().find, countDocuments: proto().countDocuments };
        let armed = false;
        proto().find = function observed(...args) {
          if (/^gcrev-cut-[cd]_edges$/.test(this.collectionName) && args[1]?.sort?._id === 1) armed = true;
          return real.find.apply(this, args);
        };
        proto().countDocuments = function observed(...args) {
          if (armed && /^gcrev-cut-[cd]_(edges|links)$/.test(this.collectionName)) return Promise.reject(expired());
          return real.countDocuments.apply(this, args);
        };
        return { restore() { proto().find = real.find; proto().countDocuments = real.countDocuments; } };
      }
      const NO_KINDS_PAST_ENTITIES = [{ shown: 5, total: 5 }, { shown: 0, total: 5 }, { shown: 0, total: 3 }, { shown: 0, total: 1 }];
      const ENTITIES_AND_FIRST_FACTS = [{ shown: 5, total: 5 }, { shown: 2, total: 5 }, { shown: 0, total: 3 }, { shown: 0, total: 1 }];

      it('a plain read whose deadline passes during the rows answers 200 with a cut: the rows it read, the totals it counted', async () => {
        assert.equal(typeof mods.cloud.setGraphCloudDeadlinesForTest, 'function', 'brain/graph-cloud.ts has no setGraphCloudDeadlinesForTest seam');
        mods.cloud.setGraphCloudDeadlinesForTest({ readMs: LOWERED_MS });
        const slow = slowFirstFacts({ delayMs: SLOW_PAGE_MS });
        try {
          const r = await readView('kinds=all');
          assert.equal(r.status, 200, `a cut answer, not a refusal: ${r.status} ${r.text.slice(0, 300)}`);
          assert.deepEqual(r.body.ids, ['c-e1', 'c-e2', 'c-e3', 'c-f1', 'c-f2', 'd-e1', 'd-e2'], 'the rows read: every entity and the first member\'s facts');
          assert.deepEqual(r.body.memberKindRecords, [3, 2, 0, 0, 2, 0, 0, 0], 'the second member\'s facts were never reached');
          assert.deepEqual(r.body.cut.records, { shown: 7, total: 14, byKind: ENTITIES_AND_FIRST_FACTS });
          assert.deepEqual(r.body.cut.edges, { shown: 0, total: 8 }, 'no line was read past the deadline: all eight are counted as the cut\'s');
        } finally { slow.restore(); mods.cloud.setGraphCloudDeadlinesForTest(undefined); }
      });

      it('an all=1 read keeps the same rule under its own deadline', async () => {
        assert.equal(typeof mods.cloud.setGraphCloudDeadlinesForTest, 'function', 'brain/graph-cloud.ts has no setGraphCloudDeadlinesForTest seam');
        mods.cloud.setGraphCloudDeadlinesForTest({ allReadMs: LOWERED_MS });
        const slow = slowFirstFacts({ delayMs: SLOW_PAGE_MS });
        try {
          const r = await readView('kinds=all&all=1');
          assert.equal(r.status, 200, `a cut answer, not a refusal: ${r.status} ${r.text.slice(0, 300)}`);
          assert.deepEqual(r.body.cut.records, { shown: 7, total: 14, byKind: ENTITIES_AND_FIRST_FACTS });
          assert.deepEqual(r.body.cut.edges, { shown: 0, total: 8 });
        } finally { slow.restore(); mods.cloud.setGraphCloudDeadlinesForTest(undefined); }
      });

      it('a page the store itself stops with its deadline is a cut too: what the pages before it read is shown', async () => {
        const slow = slowFirstFacts({ fails: true });
        try {
          const r = await readView('kinds=all');
          assert.equal(r.status, 200, `a cut answer, not a 503: ${r.status} ${r.text.slice(0, 300)}`);
          assert.deepEqual(r.body.memberKindRecords, [3, 0, 0, 0, 2, 0, 0, 0], 'the entities of both members; the page of facts that expired is lost');
          assert.deepEqual(r.body.cut.records, { shown: 5, total: 14, byKind: NO_KINDS_PAST_ENTITIES });
          assert.deepEqual(r.body.cut.edges, { shown: 0, total: 8 });
        } finally { slow.restore(); }
      });

      it('when the count of the lines the read did not reach expires as well, the answer is still the cut: with the lines it did count', async () => {
        const slow = slowFirstFacts({ fails: true });
        const counts = failingCounts('_edges');
        try {
          // The read itself, not the route: the route's revision counts the edges too, and a revision that cannot be taken is refused.
          const answer = await mods.cloud.readGraphCloudKinds(VIEW, [CUT_C, CUT_D], '', { caller: { instanceAdmin: true }, all: false, startedAt: Date.now() });
          assert.deepEqual(answer.cut.records, { shown: 5, total: 14, byKind: NO_KINDS_PAST_ENTITIES });
          assert.deepEqual(answer.cut.edges, { shown: 0, total: 0 }, 'no line was counted, and none is claimed');
        } finally { counts.restore(); slow.restore(); }
      });

      const ALL_RECORDS = { shown: 14, total: 14, byKind: [{ shown: 5, total: 5 }, { shown: 5, total: 5 }, { shown: 3, total: 3 }, { shown: 1, total: 1 }] };

      // Fix round 9, N1: a read the line ceiling stopped, its final count stopped by the store, was a 503 and no cloud.
      it('a read the line ceiling stopped whose count of the lines left expires answers 200 with a cut, never a 503', async () => {
        mods.cloud.setGraphCloudCeilingsForTest({ edges: 2 });
        const counts = failingLineCountsOnceLinesAreRead();
        try {
          const r = await readView('kinds=all');
          assert.equal(r.status, 200, `a cut answer, not a refusal: ${r.status} ${r.text.slice(0, 300)}`);
          assert.deepEqual(r.body.cut.records, ALL_RECORDS, 'every record was read');
          assert.equal(r.body.cut.edges.shown, 2, 'the lines the ceiling allowed');
          // Re-sweep C, F1: the count the store stopped made this cut, so no cache keeps it as the space's revision.
          assert.equal(r.headers.get('cache-control'), 'no-store', 'a cut the load made is kept by no cache');
          // the framework's own weak tag of the body, if any, is no revision: the revision's is quoted and strong
          assert.ok(!/^"/.test(r.headers.get('etag') ?? ''), `a cut the load made carries no revision tag: ${r.headers.get('etag')}`);
        } finally { counts.restore(); mods.cloud.setGraphCloudCeilingsForTest(undefined); }
      });

      // Fix round 9, H2: the deadline passes while the lines are read: what the pages before read is shown, the rest is the cut's.
      it('a deadline that passes while the edges are read answers 200 with a cut: the lines it read, the lines it did not reach counted', async () => {
        mods.cloud.setGraphCloudDeadlinesForTest({ readMs: LOWERED_MS });
        const slow = slowFirstEdges({ delayMs: SLOW_PAGE_MS });
        try {
          const r = await readView('kinds=all');
          assert.equal(r.status, 200, `a cut answer, not a refusal: ${r.status} ${r.text.slice(0, 300)}`);
          assert.deepEqual(r.body.cut?.records, ALL_RECORDS, 'every record was read: the cut is the lines\'');
          assert.deepEqual(r.body.cut?.edges, { shown: 3, total: 8 }, 'the first member\'s three edges are shown; the other five lines are counted');
        } finally { slow.restore(); mods.cloud.setGraphCloudDeadlinesForTest(undefined); }
      });

      // Fix round 9, N2: a read its deadline stopped read as the whole space when its counts could not say how much it left.
      it('a read the deadline stopped answers a cut even when the count of the lines it did not reach expires, and the records are whole', async () => {
        mods.cloud.setGraphCloudDeadlinesForTest({ readMs: LOWERED_MS });
        const slow = slowFirstEdges({ delayMs: SLOW_PAGE_MS });
        const counts = failingLineCountsOnceLinesAreRead();
        try {
          const r = await readView('kinds=all');
          assert.equal(r.status, 200, `a cut answer, not a refusal: ${r.status} ${r.text.slice(0, 300)}`);
          assert.ok(r.body.cut, 'a read the deadline stopped says it is a cut');
          assert.deepEqual(r.body.cut.records, ALL_RECORDS);
          assert.equal(r.body.cut.edges.shown, 3);
        } finally { counts.restore(); slow.restore(); mods.cloud.setGraphCloudDeadlinesForTest(undefined); }
      });

      // Fix round 9, N3: a cut the load made was cached under the revision, and every reload kept it until a write.
      it('a read the deadline stopped is answered no-store and with no revision tag; a read it did not stop keeps its tag', async () => {
        mods.cloud.setGraphCloudDeadlinesForTest({ readMs: LOWERED_MS });
        const slow = slowFirstEdges({ delayMs: SLOW_PAGE_MS });
        try {
          const r = await readView('kinds=all');
          assert.equal(r.status, 200);
          assert.equal(r.headers.get('cache-control'), 'no-store', 'a load-dependent cut is kept by no cache');
          // the framework's own weak tag of the body, if any, is no revision: the revision's is quoted and strong
          assert.ok(!/^"/.test(r.headers.get('etag') ?? ''), `and has no revision tag to revalidate against: ${r.headers.get('etag')}`);
        } finally { slow.restore(); mods.cloud.setGraphCloudDeadlinesForTest(undefined); }
        const whole = await readView('kinds=all');
        assert.equal(whole.status, 200);
        assert.equal(whole.headers.get('cache-control'), 'private, no-cache', 'a read the deadline did not stop is answered as it was');
        assert.match(whole.headers.get('etag') ?? '', /^"/, 'with its revision tag');
      });

      // GUARD: passes on the base by design. A deadline that passes during the counts leaves no totals to say what a cut left out, so it is refused.
      it('GUARD: a deadline that passes during the counts, before any total is known, is still refused', async () => {
        const counts = failingCounts('_facts');
        try {
          await assert.rejects(
            mods.cloud.readGraphCloudKinds(VIEW, [CUT_C, CUT_D], '', { caller: { instanceAdmin: true }, all: false, startedAt: Date.now() }),
            (err) => err?.code === 50,
          );
        } finally { counts.restore(); }
      });
    });
  });

  describe('one all=1 read at a time', () => {
    /**
     * Holds the first read of `collectionName` by a cursor: its rows are not given until `release()`. The driver's own `find` and
     * `aggregate` still read the real collection; only the delivery waits, so a read can be in flight while a second is asked for.
     */
    function holdFirstRead(collectionName, { every = false, only = ['find', 'aggregate'] } = {}) {
      const proto = Object.getPrototypeOf(d.col(d.spaceCollection(CUT_C, 'entities')));
      const real = { find: proto.find, aggregate: proto.aggregate };
      const reads = [];
      let release; const gate = new Promise((resolve) => { release = resolve; });
      let held = false;
      let heldCount = 0;
      const waiting = (cursor) => {
        for (const method of ['toArray', 'next', 'hasNext', 'forEach']) {
          const original = cursor[method];
          cursor[method] = async function delayed(...args) { await gate; return original.apply(this, args); };
        }
        const iterate = cursor[Symbol.asyncIterator];
        cursor[Symbol.asyncIterator] = function delayedIteration() {
          const inner = iterate.call(this);
          return { next: async () => { await gate; return inner.next(); }, return: (v) => inner.return?.(v), [Symbol.asyncIterator]() { return this; } };
        };
        return cursor;
      };
      for (const name of ['find', 'aggregate']) {
        proto[name] = function observed(...args) {
          const cursor = real[name].apply(this, args);
          if (/^gcrev-cut-[cd]_/.test(this.collectionName)) reads.push(this.collectionName);
          if ((every || !held) && only.includes(name) && this.collectionName === collectionName) { held = true; heldCount++; return waiting(cursor); }
          return cursor;
        };
      }
      return {
        release, reads, isHeld: () => held, heldCount: () => heldCount,
        restore() { proto.find = real.find; proto.aggregate = real.aggregate; },
      };
    }

    it('a second all=1 from the same caller while the first reads answers 503 with Retry-After, a plain read goes on, and the next all=1 after the first is answered', async () => {
      mods.cloud.setGraphCloudCeilingsForTest({ allRecords: 20, allEdges: 20 });
      const hold = holdFirstRead(`${CUT_C}_entities`);
      let first;
      try {
        first = readView('kinds=all&all=1');
        await waitFor(() => hold.isHeld(), HOLD_OPENS_MS, HOLD_POLL_MS, undefined, { what: 'the first all=1 read to reach its entities' });
        const second = await readView('kinds=all&all=1');
        assert.equal(second.status, 503, `a second all=1 read while one is running: ${second.status} ${second.text.slice(0, 200)}`);
        assert.match(second.retryAfter ?? '', /^\d+$/, 'Retry-After says when to ask again, in seconds');
        const plain = await readView('kinds=all');
        assert.equal(plain.status, 200, 'a read that did not ask for all=1 is not held up by the one that did');
      } finally { hold.release(); hold.restore(); }
      const done = await first;
      assert.equal(done.status, 200, done.text.slice(0, 300));
      assert.equal(done.body.ids.length, 14, 'the held read finished whole');
      const after = await readView('kinds=all&all=1');
      assert.equal(after.status, 200, 'the read in flight has ended: the next all=1 is answered');
    });

    it('a read whose client has gone stops reading, and frees the place for the next all=1', async () => {
      mods.cloud.setGraphCloudCeilingsForTest({ allRecords: 20, allEdges: 20 });
      const hold = holdFirstRead(`${CUT_C}_entities`);
      const gone = new AbortController();
      try {
        const first = fetch(cloudUrl(VIEW, 'kinds=all&all=1'), { headers: { Authorization: `Bearer ${admin.key}` }, signal: gone.signal }).catch(() => null);
        await waitFor(() => hold.isHeld(), HOLD_OPENS_MS, HOLD_POLL_MS, undefined, { what: 'the first all=1 read to reach its entities' });
        gone.abort();
        await first;
        // Whatever the read did before the client left is behind this line (its counts, its first page asked for); what follows is the read going on.
        const readsBefore = hold.reads.length;
        hold.release();
        // The read is over once it stops: nothing of the second member and no edge is read after the client left.
        await elapse(GONE_WINDOW_MS, 'absence window: a read that goes on after its client left would read the second member and the edges by now');
        const after = hold.reads.slice(readsBefore).filter((c) => /_edges$|^gcrev-cut-d_/.test(c));
        assert.deepEqual(after, [], 'reads after the client disconnected');
        const next = await readView('kinds=all&all=1');
        assert.equal(next.status, 200, 'the place the gone client held is free');
      } finally { hold.release(); hold.restore(); }
    });

    // Pre-ship lens sweep (fix round 5, R1): the slot bounds the store work, so it is freed when the read has stopped and not when the client went.
    it('a client that has gone cannot take a second all=1 slot until its first read has stopped; the slot is free once it has', async () => {
      mods.cloud.setGraphCloudCeilingsForTest({ allRecords: 20, allEdges: 20 });
      const hold = holdFirstRead(`${CUT_C}_entities`);
      const gone = new AbortController();
      try {
        const first = fetch(cloudUrl(VIEW, 'kinds=all&all=1'), { headers: { Authorization: `Bearer ${admin.key}` }, signal: gone.signal }).catch(() => null);
        await waitFor(() => hold.isHeld(), HOLD_OPENS_MS, HOLD_POLL_MS, undefined, { what: 'the first all=1 read to reach its entities' });
        gone.abort();
        await first;
        // The read is still in the store's hands (its first read is held), which is what the slot bounds: the server has seen the close by now.
        await elapse(GONE_WINDOW_MS, 'absence window: the first read has not stopped, so no slot may be free for the same caller');
        const second = await readView('kinds=all&all=1');
        assert.equal(second.status, 503, `a second all=1 read while the first read, whose client left, still runs: ${second.status} ${second.text.slice(0, 200)}`);
        hold.release();
        // The read stops at its next abort check and frees its slot then.
        await waitFor(async () => (await readView('kinds=all&all=1')).status === 200, HOLD_OPENS_MS, HOLD_POLL_MS, undefined, { what: 'the stopped read to free its all=1 slot' });
      } finally { hold.release(); hold.restore(); mods.cloud.setGraphCloudCeilingsForTest(undefined); }
    });

    // Peer review (KNOWL 2026-12-09): one all=1 per caller, and at most two on the instance, whoever asks.
    it('two callers\' all=1 reads run at once; a third caller\'s answers 503 with Retry-After, and is answered once one has ended', async () => {
      mods.cloud.setGraphCloudCeilingsForTest({ allRecords: 20, allEdges: 20 });
      const keys = [];
      for (const name of ['gcrev-cap-1', 'gcrev-cap-2', 'gcrev-cap-3']) keys.push((await d.mint(name, { [CUT_C]: d.row({ knowledge: 'read' }) })).key);
      const readAs = (key) => cloud(CUT_C, {}, 'kinds=all&all=1', key);
      // Every read of the entities is held, `find` alone: a read of this cloud takes one `find` there before its records (the revision's top),
      // so the held count is the number of reads in flight. A count also goes through `aggregate`: holding it too counted the first read
      // twice, and the third was sent before the second had taken its slot (seen once, the second answered 503 and the third waited).
      const hold = holdFirstRead(`${CUT_C}_entities`, { every: true, only: ['find'] });
      // Settled, never rejected, so a failure below leaves no read of this case running unobserved past its end.
      let first = Promise.resolve(null), second = Promise.resolve(null), third = null;
      try {
        first = readAs(keys[0]).catch((err) => ({ status: 0, text: String(err) }));
        await waitFor(() => hold.heldCount() >= 1, HOLD_OPENS_MS, HOLD_POLL_MS, undefined, { what: 'the first caller\'s all=1 read to reach its entities' });
        second = readAs(keys[1]).catch((err) => ({ status: 0, text: String(err) }));
        await waitFor(() => hold.heldCount() >= 2, HOLD_OPENS_MS, HOLD_POLL_MS, undefined, { what: 'the second caller\'s all=1 read to reach its entities' });
        third = await readAs(keys[2]).catch((err) => ({ status: 0, text: String(err), retryAfter: null }));
      } finally { hold.release(); hold.restore(); }
      const [a, b] = await Promise.all([first, second]);
      assert.equal(third.status, 503, `a third all=1 on the instance while two run: ${third.status} ${third.text.slice(0, 200)}`);
      assert.match(third.retryAfter ?? '', /^\d+$/, 'Retry-After says when to ask again, in seconds');
      assert.equal(a.status, 200, `the first caller's read: ${a.text.slice(0, 200)}`);
      assert.equal(b.status, 200, `the second caller's read, run beside the first: ${b.text.slice(0, 200)}`);
      const after = await readAs(keys[2]);
      assert.equal(after.status, 200, 'the two reads have ended: the third caller is answered');
      mods.cloud.setGraphCloudCeilingsForTest(undefined);
    });
  });
  });
});
