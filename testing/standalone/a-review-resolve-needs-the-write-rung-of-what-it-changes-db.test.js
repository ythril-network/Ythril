/**
 * A review-queue resolve changes knowledge or files only where the token may write that area, in the space the record lives in (Q-364).
 *
 * ## The defect
 *
 * The review queues are priced at `dataQuality`: a token reads them at `read` and resolves them at `write`. Two resolves change another
 * area. `POST /api/contradictions/:id/resolve` draws a `supersedes` edge and marks the loser (`superseded`), and any choice that takes over
 * a stale claim deletes that claim's edge and lifts its mark: knowledge writes. `POST /api/conflicts/:id/resolve` and `bulk-resolve` delete,
 * move and place files and re-apply a file's metadata: files writes. Neither asked the area it changes, so a token holding `dataQuality:
 * write` and only `read` on knowledge or files in a space retired a record or deleted a file there. The duplicate merge asked it since
 * Q-304; this holds its two siblings to the same rule, and the lists to the matching read rule (M5): a list shows another area's content
 * (a contradiction's summaries, a metadata conflict's current row) only to a token that may read that area.
 *
 * ## What is asserted
 *
 * A truth table over the record's space S. Every refused row holds every right in another space T, so only the per-space rule can refuse.
 * A refused resolve answers `404` with the door's not-found sentence, changes no byte, record, edge or mark, and leaves the item open; the
 * PIN rows (both rights held) resolve, so "refused" cannot be "everything refused". An id stored in two spaces resolves in the first space
 * where both rungs hold. A bulk id the token may not change is that id's `404` entry in `failed`; the others resolve. A named space the
 * token cannot reach is `403` on all three lists.
 *
 * Run: node --test testing/standalone/a-review-resolve-needs-the-write-rung-of-what-it-changes-db.test.js
 * (requires the harness Mongo and a prior `npm run build:server`)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { openFileActDoors } from './_file-act-doors.mjs';
import { callRouteAfterAuth } from './_route-after-auth.mjs';
import { build } from './_push-door.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();
/** S holds the record; T is the other space every refused token may write everything in. */
const S = 'rvq-s';
const T = 'rvq-t';
const T0 = '2026-09-01T00:00:00.000Z';
const LABEL = 'supersedes';
const PARTS = ['files', 'file_tombstones', 'conflicts', 'facts', 'edges', 'contradiction_candidates', 'dupe_candidates'];

let acts, contradictions, conflictsRouter, duplicatesRouter;

const token = (perSpace) => ({ id: 'tok-q364', name: 'q364 reviewer', rights: acts.conflicts.rightsFor(perSpace) });
/** Everything in T, so `denyReadOnly` passes and only the rule in S can refuse. */
const ALL_IN_T = { dataQuality: 'write', knowledge: 'write', files: 'write' };
const KNOWLEDGE_READ = () => token({ [S]: { dataQuality: 'write', knowledge: 'read', files: 'write' }, [T]: ALL_IN_T });
const KNOWLEDGE_WRITE = () => token({ [S]: { dataQuality: 'write', knowledge: 'write' } });
const FILES_READ = () => token({ [S]: { dataQuality: 'write', files: 'read', knowledge: 'write' }, [T]: ALL_IN_T });
const FILES_WRITE = () => token({ [S]: { dataQuality: 'write', files: 'write' }, [T]: ALL_IN_T });

// ── Contradictions ───────────────────────────────────────────────────────────────────────────────────────────

/** Two facts in `sp` and an open contradiction candidate about them; returns the ids. */
async function seedPair(sp, name = 'pair', extra = {}) {
  const ids = { a: `${name}-a`, b: `${name}-b` };
  await acts.door.coll(sp, 'facts').insertMany([build.fact(sp, ids.a, 10), build.fact(sp, ids.b, 11)]);
  const candidateId = `${ids.a}:${ids.b}`;
  await acts.door.coll(sp, 'contradiction_candidates').insertOne({
    _id: candidateId, spaceId: sp, type: 'fact', aId: ids.a, aSummary: 'A says 8080', aSeq: 10, bId: ids.b,
    bSummary: 'B says 9090', bSeq: 11, basis: 'nli', confidence: 0.9, status: 'open', detectedAt: T0, updatedAt: T0, ...extra,
  });
  return { ids, candidateId };
}

/** A stale `superseded` claim keeping `a` that drew its edge a -> b and marked b, as a resolve that stopped leaves it. */
async function staleClaim(sp, { ids, candidateId }) {
  const edgeId = `${candidateId}-abandoned`;
  await acts.door.coll(sp, 'edges').insertOne(build.edge(sp, edgeId, 40, { from: ids.a, to: ids.b, label: LABEL }));
  await acts.door.coll(sp, 'facts').updateOne({ _id: ids.b }, { $set: { superseded: true } });
  await acts.door.coll(sp, 'contradiction_candidates').updateOne({ _id: candidateId }, { $set: {
    resolving: { resolution: 'superseded', winner: 'a', at: '2026-01-01T00:00:00.000Z', wrote: { edgeId, markedId: ids.b } },
  } });
  return edgeId;
}

/** What a contradiction resolve can change in `sp`: the supersedes edges, the marks, the candidate's status and claim. */
async function knowledgeState(sp, { ids, candidateId }) {
  const edges = (await acts.door.coll(sp, 'edges').find({ label: LABEL }).project({ _id: 1, from: 1, to: 1 }).toArray()).map(e => `${e.from}->${e.to}`).sort();
  const marked = (await acts.door.coll(sp, 'facts').find({ _id: { $in: [ids.a, ids.b] }, superseded: true }).project({ _id: 1 }).toArray()).map(d => d._id).sort();
  const cand = await acts.door.coll(sp, 'contradiction_candidates').findOne({ _id: candidateId });
  return { edges, marked, status: cand?.status, claim: cand?.resolving?.resolution ?? null };
}

const resolveContradiction = (id, body, authToken) => callRouteAfterAuth(contradictions, 'post', '/:id/resolve', { params: { id }, body, authToken });

// ── Conflicts ────────────────────────────────────────────────────────────────────────────────────────────────

/** A metadata conflict in `sp` about `meta.txt`, whose row stands with tags `['now']` and lost tags `['old']`. */
async function seedMetadataConflict(sp, id) {
  await acts.seedIn(sp, 'meta.txt', { tags: ['now'], description: 'now' });
  await acts.door.coll(sp, 'conflicts').insertOne({ _id: id, spaceId: sp, kind: 'metadata', originalPath: 'meta.txt',
    losing: { tags: ['old'], description: 'old' }, seq: 3, peerInstanceId: 'a-peer', peerInstanceLabel: 'A peer', detectedAt: T0 });
  return id;
}

/** Everything a conflict resolution could change, in both spaces: the trees and their bytes, the file rows and the conflict records. */
async function fileState() {
  const tree = (sp) => (fs.existsSync(acts.rootOf(sp)) ? fs.readdirSync(acts.rootOf(sp), { recursive: true }).map(p => String(p).replace(/\\/g, '/')).sort() : []);
  const bytes = (sp) => Object.fromEntries(tree(sp).filter(p => fs.statSync(path.join(acts.rootOf(sp), p)).isFile())
    .map(p => [p, fs.readFileSync(path.join(acts.rootOf(sp), p), 'utf8')]));
  const rows = (sp, part) => acts.door.coll(sp, part).find({}).sort({ _id: 1 }).toArray();
  return { bytes: [bytes(S), bytes(T)], rows: [await rows(S, 'files'), await rows(T, 'files')], conflicts: [await rows(S, 'conflicts'), await rows(T, 'conflicts')] };
}

describe('a review resolve needs the write rung of what it changes, where the record lives (Q-364)', { skip }, () => {
  before(async () => {
    acts = await openFileActDoors({ suite: 'reviewrung', space: S, otherSpaces: [T] });
    ({ contradictionsRouter: contradictions } = await import('../../server/dist/api/contradictions.js'));
    ({ conflictsRouter } = await import('../../server/dist/api/conflicts.js'));
    ({ duplicatesRouter } = await import('../../server/dist/api/duplicates.js'));
  });
  after(async () => { await acts?.close(); });
  beforeEach(async () => {
    for (const sp of [S, T]) {
      for (const part of PARTS) await acts.door.coll(sp, part).deleteMany({});
      fs.rmSync(acts.rootOf(sp), { recursive: true, force: true });
      fs.mkdirSync(acts.rootOf(sp), { recursive: true });
    }
  });

  describe('a contradiction resolve needs knowledge write in the pair\'s space, whatever the resolution', () => {
    const REFUSED = [
      { label: 'superseded', body: { resolution: 'superseded', winner: 'a' }, stale: false },
      { label: 'edited', body: { resolution: 'edited' }, stale: false },
      { label: 'linked', body: { resolution: 'linked' }, stale: false },
      { label: 'edited, over a stale superseded claim whose edge and mark it would undo', body: { resolution: 'edited' }, stale: true },
      { label: 'linked, over a stale superseded claim whose edge and mark it would undo', body: { resolution: 'linked' }, stale: true },
    ];
    for (const row of REFUSED) {
      it(`refused 404 with knowledge read, and nothing changes: ${row.label}`, async () => {
        const seeded = await seedPair(S);
        if (row.stale) await staleClaim(S, seeded);
        const before = await knowledgeState(S, seeded);
        const res = await resolveContradiction(seeded.candidateId, row.body, KNOWLEDGE_READ());
        assert.deepEqual({ status: res.code, error: res.body?.error, state: await knowledgeState(S, seeded) },
          { status: 404, error: 'Contradiction candidate not found', state: before },
          `a resolve ran in '${S}' for a token holding knowledge read there: ${res.code} ${JSON.stringify(res.body)}`);
      });
    }

    it('PIN: superseded resolves with dataQuality and knowledge write, drawing the edge and marking the loser', async () => {
      const seeded = await seedPair(S);
      const res = await resolveContradiction(seeded.candidateId, { resolution: 'superseded', winner: 'a' }, KNOWLEDGE_WRITE());
      assert.equal(res.code, 200, JSON.stringify(res.body));
      assert.equal(res.body.resolvedBy, 'q364 reviewer', 'the resolve does not carry the token\'s label to resolvedBy');
      assert.deepEqual(await knowledgeState(S, seeded), { edges: [`${seeded.ids.a}->${seeded.ids.b}`], marked: [seeded.ids.b], status: 'resolved', claim: null });
    });

    it('PIN: edited over a stale claim with knowledge write undoes the claim\'s edge and mark', async () => {
      const seeded = await seedPair(S);
      await staleClaim(S, seeded);
      const res = await resolveContradiction(seeded.candidateId, { resolution: 'edited' }, KNOWLEDGE_WRITE());
      assert.equal(res.code, 200, JSON.stringify(res.body));
      assert.deepEqual(await knowledgeState(S, seeded), { edges: [], marked: [], status: 'resolved', claim: null });
    });

    it('an id stored in two spaces resolves in the first space where both rungs hold', async () => {
      const inS = await seedPair(S);
      const inT = await seedPair(T);
      assert.equal(inS.candidateId, inT.candidateId, 'the fixture must store one id in both spaces');
      const res = await resolveContradiction(inS.candidateId, { resolution: 'superseded', winner: 'a' }, KNOWLEDGE_READ());
      assert.equal(res.code, 200, JSON.stringify(res.body));
      assert.deepEqual({ S: (await knowledgeState(S, inS)).status, T: (await knowledgeState(T, inT)).status }, { S: 'open', T: 'resolved' },
        `the resolve ran in '${S}', where the token holds knowledge read, though '${T}' holds both rungs`);
    });
  });

  describe('a conflict resolve needs files write in the conflict\'s space, whatever the action', () => {
    const REFUSED = [
      { label: 'keep-local (deletes the copy)', action: 'keep-local' },
      { label: 'keep-incoming (moves the copy over the original)', action: 'keep-incoming' },
      { label: 'keep-both with a rename (places the copy)', action: 'keep-both', o: { rename: 'renamed.txt' } },
      { label: 'keep-both without a rename (writes no file)', action: 'keep-both' },
      { label: 'save-to-space, files write in the target only (moves the copy out of the source)', action: 'save-to-space', o: { targetSpaceId: T } },
      { label: 'metadata keep-local (re-applies the lost metadata)', action: 'keep-local', metadata: true },
      { label: 'metadata keep-incoming (writes no row)', action: 'keep-incoming', metadata: true },
    ];
    for (const row of REFUSED) {
      it(`refused 404 with files read, and no byte, row or record changes: ${row.label}`, async () => {
        const id = row.metadata ? await seedMetadataConflict(S, 'm-1') : await acts.conflicts.seed({ id: 'c-1' });
        const before = await fileState();
        const res = await acts.conflicts.resolve(id, row.action, { ...row.o, rights: FILES_READ().rights });
        assert.deepEqual({ status: res.code, error: res.body?.error, state: await fileState() },
          { status: 404, error: 'Conflict not found', state: before },
          `a resolution ran in '${S}' for a token holding files read there: ${res.code} ${JSON.stringify(res.body)}`);
      });
    }

    it('PIN: keep-local resolves with dataQuality and files write', async () => {
      const id = await acts.conflicts.seed({ id: 'c-pin' });
      const res = await acts.conflicts.resolve(id, 'keep-local', { rights: FILES_WRITE().rights });
      assert.equal(res.code, 200, JSON.stringify(res.body));
      assert.equal(await acts.conflicts.record(id), null, 'the conflict record is still open');
    });

    it('the save-to-space target refusal stays 403 for a token holding files write in the source', async () => {
      const id = await acts.conflicts.seed({ id: 'c-target' });
      const rights = acts.conflicts.rightsFor({ [S]: { dataQuality: 'write', files: 'write' }, [T]: { dataQuality: 'write', files: 'read' } });
      const res = await acts.conflicts.resolve(id, 'save-to-space', { targetSpaceId: T, rights });
      assert.equal(res.code, 403, JSON.stringify(res.body));
    });

    it('bulk: an id the token may not change is its 404 entry in failed, and the others resolve', async () => {
      await acts.conflicts.seed({ id: 'b-s' });
      await acts.conflicts.seed({ id: 'b-t', space: T });
      const res = await acts.conflicts.bulk(['b-s', 'b-t'], 'keep-local', { rights: FILES_READ().rights });
      assert.equal(res.code, 200, JSON.stringify(res.body));
      assert.deepEqual(res.body, { resolved: 1, failed: [{ id: 'b-s', error: 'Conflict not found', status: 404 }] });
      assert.ok(await acts.conflicts.record('b-s'), `the conflict in '${S}' was resolved for a token holding files read there`);
      assert.equal(await acts.conflicts.record('b-t', T), null, `the conflict in '${T}' was not resolved`);
    });
  });

  describe('a list shows another area\'s content only with that area\'s read (M5)', () => {
    const listContradictions = (rights) => callRouteAfterAuth(contradictions, 'get', '/', { query: { space: S }, authToken: token(rights) });
    it('a contradiction\'s summaries need knowledge read', async () => {
      await seedPair(S);
      const without = await listContradictions({ [S]: { dataQuality: 'read' } });
      const withRead = await listContradictions({ [S]: { dataQuality: 'read', knowledge: 'read' } });
      assert.equal(without.code, 200, JSON.stringify(without.body));
      const pick = (res) => res.body.contradictions.map(c => ({ aSummary: c.aSummary, bSummary: c.bSummary }));
      assert.deepEqual({ without: pick(without), withRead: pick(withRead) },
        { without: [{ aSummary: undefined, bSummary: undefined }], withRead: [{ aSummary: 'A says 8080', bSummary: 'B says 9090' }] });
    });

    it('a metadata conflict\'s current row needs files read, on the list and on the single read', async () => {
      await seedMetadataConflict(S, 'm-list');
      const list = (rights) => callRouteAfterAuth(conflictsRouter, 'get', '/', { query: {}, authToken: token(rights) });
      const one = (rights) => callRouteAfterAuth(conflictsRouter, 'get', '/:id', { params: { id: 'm-list' }, authToken: token(rights) });
      const without = { [S]: { dataQuality: 'read' } };
      const withRead = { [S]: { dataQuality: 'read', files: 'read' } };
      const current = (row) => row?.current?.tags;
      assert.deepEqual({
        list: [current((await list(without)).body.conflicts[0]), current((await list(withRead)).body.conflicts[0])],
        one: [current((await one(without)).body), current((await one(withRead)).body)],
      }, { list: [undefined, ['now']], one: [undefined, ['now']] });
    });
  });

  describe('a list shows no other area\'s content under another field either (M5, round 2)', () => {
    const READER_ONLY = { [S]: { dataQuality: 'read' } };
    const WITH_KNOWLEDGE = { [S]: { dataQuality: 'read', knowledge: 'read' } };
    const FIELDS = [{ key: 'port', aValue: '8080', bValue: '9090' }];

    it('a structured contradiction\'s `fields` (the two records\' values) need knowledge read', async () => {
      await seedPair(S, 'pair', { basis: 'structured-field', confidence: 1, fields: FIELDS });
      const list = (rights) => callRouteAfterAuth(contradictions, 'get', '/', { query: { space: S }, authToken: token(rights) });
      const fieldsOf = async (rights) => (await list(rights)).body.contradictions[0].fields;
      assert.deepEqual({ without: await fieldsOf(READER_ONLY), withRead: await fieldsOf(WITH_KNOWLEDGE) }, { without: undefined, withRead: FIELDS },
        'a token without knowledge read was shown the values the two records hold');
    });

    it('a duplicate\'s summaries and its negation cue (computed from them) need knowledge read', async () => {
      await acts.door.coll(S, 'dupe_candidates').insertOne({
        _id: 'entity:dup-a:dup-b', spaceId: S, type: 'entity', aId: 'dup-a', aSummary: 'ship the rough version today', aSeq: 1, bId: 'dup-b',
        bSummary: 'never ship a rough version', bSeq: 2, score: 0.97, status: 'open', detectedAt: T0, updatedAt: T0,
      });
      const list = (rights) => callRouteAfterAuth(duplicatesRouter, 'get', '/', { query: { space: S }, authToken: token(rights) });
      const pick = async (rights) => { const r = (await list(rights)).body.duplicates[0]; return { aSummary: r.aSummary, bSummary: r.bSummary, negationAsymmetry: r.negationAsymmetry }; };
      assert.deepEqual({ without: await pick(READER_ONLY), withRead: await pick(WITH_KNOWLEDGE) }, {
        without: { aSummary: undefined, bSummary: undefined, negationAsymmetry: undefined },
        withRead: { aSummary: 'ship the rough version today', bSummary: 'never ship a rough version', negationAsymmetry: true },
      }, 'a token without knowledge read was shown the two records\' text, or the cue read off it');
    });

    it('a metadata conflict\'s `losing` (description, tags, properties of the file) needs files read, on the list and on the single read', async () => {
      await seedMetadataConflict(S, 'm-losing');
      const list = (rights) => callRouteAfterAuth(conflictsRouter, 'get', '/', { query: {}, authToken: token(rights) });
      const one = (rights) => callRouteAfterAuth(conflictsRouter, 'get', '/:id', { params: { id: 'm-losing' }, authToken: token(rights) });
      const withFiles = { [S]: { dataQuality: 'read', files: 'read' } };
      assert.deepEqual({
        list: [(await list(READER_ONLY)).body.conflicts[0].losing, (await list(withFiles)).body.conflicts[0].losing?.tags],
        one: [(await one(READER_ONLY)).body.losing, (await one(withFiles)).body.losing?.tags],
      }, { list: [undefined, ['old']], one: [undefined, ['old']] }, 'a token without files read was shown the metadata the file lost');
    });
  });

  describe('a review list that would continue past its skip cap says so, and sends no skip the next call would refuse (round 2)', () => {
    const MAX_SKIP = 10_000;
    const READER_OF_S = () => token({ [S]: { dataQuality: 'read' } });
    const LISTS = [
      { name: 'GET /api/duplicates', rows: 'duplicates', part: 'dupe_candidates', router: () => duplicatesRouter,
        doc: (i) => ({ _id: `d${String(i).padStart(6, '0')}`, spaceId: S, type: 'fact', aId: `a${i}`, aSummary: 'x', aSeq: 1, bId: `b${i}`, bSummary: 'y', bSeq: 2, score: 0.9, status: 'open', detectedAt: T0, updatedAt: T0 }) },
      { name: 'GET /api/contradictions', rows: 'contradictions', part: 'contradiction_candidates', router: () => contradictions,
        doc: (i) => ({ _id: `c${String(i).padStart(6, '0')}`, spaceId: S, type: 'fact', aId: `a${i}`, aSummary: 'x', aSeq: 1, bId: `b${i}`, bSummary: 'y', bSeq: 2, basis: 'nli', confidence: 0.9, status: 'open', detectedAt: T0, updatedAt: T0 }) },
    ];
    for (const list of LISTS) {
      it(`${list.name}: the page that ends at the cap carries no nextSkip and says capped; a page before it still names its nextSkip`, { timeout: 120_000 }, async () => {
        const docs = Array.from({ length: MAX_SKIP + 150 }, (_, i) => list.doc(i));
        for (let at = 0; at < docs.length; at += 2_000) await acts.door.coll(S, list.part).insertMany(docs.slice(at, at + 2_000));
        const page = (skip) => callRouteAfterAuth(list.router(), 'get', '/', { query: { space: S, skip: String(skip), limit: '50' }, authToken: READER_OF_S() });
        const before = await page(MAX_SKIP - 1_000);
        const atCap = await page(MAX_SKIP);
        assert.deepEqual({ before: [before.code, before.body.nextSkip, before.body.capped], atCap: [atCap.code, atCap.body.nextSkip, atCap.body.capped, atCap.body.truncated, atCap.body[list.rows].length] },
          { before: [200, MAX_SKIP - 1_000 + 50, undefined], atCap: [200, undefined, true, true, 50] },
          `${list.name} at skip ${MAX_SKIP}: ${JSON.stringify({ nextSkip: atCap.body.nextSkip, capped: atCap.body.capped })}`);
      });
    }

    it('a skip over the cap is still a 400', async () => {
      const res = await callRouteAfterAuth(duplicatesRouter, 'get', '/', { query: { space: S, skip: String(MAX_SKIP + 1) }, authToken: READER_OF_S() });
      assert.equal(res.code, 400, JSON.stringify(res.body));
    });
  });

  describe('a dismiss reaches the space where the candidate can be dismissed, as a reopen does (round 2)', () => {
    const ROWS = [
      { label: `resolved in '${S}', open in '${T}'`, resolvedIn: S, openIn: T },
      { label: `open in '${S}', resolved in '${T}'`, resolvedIn: T, openIn: S },
    ];
    const everywhere = () => token({ [S]: { dataQuality: 'write', knowledge: 'write' }, [T]: { dataQuality: 'write', knowledge: 'write' } });
    for (const row of ROWS) {
      it(`one id stored in two spaces, ${row.label}: the open one is dismissed and the resolved one stays resolved`, async () => {
        const inS = await seedPair(S);
        const inT = await seedPair(T);
        const seeded = { [S]: inS, [T]: inT };
        await acts.door.coll(row.resolvedIn, 'contradiction_candidates').updateOne({ _id: seeded[row.resolvedIn].candidateId }, { $set: { status: 'resolved', resolution: 'edited' } });
        const res = await callRouteAfterAuth(contradictions, 'post', '/:id/dismiss', { params: { id: inS.candidateId }, authToken: everywhere() });
        const statusIn = async (sp) => (await acts.door.coll(sp, 'contradiction_candidates').findOne({ _id: seeded[sp].candidateId })).status;
        assert.deepEqual({ code: res.code, [row.openIn]: await statusIn(row.openIn), [row.resolvedIn]: await statusIn(row.resolvedIn) },
          { code: 200, [row.openIn]: 'dismissed', [row.resolvedIn]: 'resolved' }, JSON.stringify(res.body));
      });
    }
  });

  describe('a named space the token cannot reach is 403 on all three lists (M4)', () => {
    const reader = () => token({ [S]: { dataQuality: 'read' } });
    const LISTS = [
      { name: 'GET /api/contradictions', call: () => callRouteAfterAuth(contradictions, 'get', '/', { query: { space: T }, authToken: reader() }) },
      { name: 'GET /api/duplicates', call: () => callRouteAfterAuth(duplicatesRouter, 'get', '/', { query: { space: T }, authToken: reader() }) },
      { name: 'GET /api/conflicts', call: () => callRouteAfterAuth(conflictsRouter, 'get', '/', { query: { spaceId: T }, authToken: reader() }) },
    ];
    for (const l of LISTS) {
      it(`${l.name} naming '${T}'`, async () => {
        const res = await l.call();
        assert.equal(res.code, 403, `${l.name} answered ${res.code} for a space the token cannot reach: ${JSON.stringify(res.body)}`);
      });
    }
  });
});
