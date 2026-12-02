/**
 * A contradiction dismiss or reopen undoes a resolve's claim — deletes its edge, lifts its mark — only for a token that may write knowledge
 * in the pair's space (Q-364, M1).
 *
 * ## The defect
 *
 * A resolve records on its claim what it writes (`resolving.wrote`: the `supersedes` edge it drew, the record it marked). A dismiss or a
 * reopen releases the claim and undoes exactly that (`releaseClaim`): a knowledge delete and a knowledge write. Both doors are priced at
 * `dataQuality: write` and asked nothing more, so a token holding knowledge `read` in the space deleted an edge and lifted a mark there.
 *
 * ## The rule, and where it is asked
 *
 * The knowledge rung is asked in the UPDATE's own filter, never in a read before it: a token without knowledge write matches only a
 * candidate whose claim recorded no write (`'resolving.wrote': {$exists: false}`). No match is `404` and nothing changes, so the claim's
 * record of what it wrote is never lost to a release that could not undo it. A candidate with nothing to undo is dismissed and reopened at
 * `dataQuality: write` as before; with knowledge write the release undoes the claim and says so (`oppositeChoiceUndone`).
 *
 * Run: node --test testing/standalone/a-contradiction-release-undoes-a-claim-only-with-knowledge-write-db.test.js
 * (requires the harness Mongo and a prior `npm run build:server`)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openPushDoor, build } from './_push-door.mjs';
import { callRouteAfterAuth } from './_route-after-auth.mjs';

const skip = await mongoSkipReason();
/** S holds the pair; T is the other space every refused token may write everything in. */
const S = 'rel-s';
const T = 'rel-t';
const T0 = '2026-09-01T00:00:00.000Z';
const LABEL = 'supersedes';
const IDS = { a: 'rel-a', b: 'rel-b' };
const CANDIDATE = `${IDS.a}:${IDS.b}`;
const EDGE = 'rel-claim-edge';

let door, router, SPACE_AREAS;

function token(perSpace) {
  const row = (named) => Object.fromEntries(SPACE_AREAS.map(a => [a, named[a] ?? 'none']));
  return { id: 'tok-q364-release', name: 'q364 releaser', rights: { instanceAdmin: false, createSpaces: false, floor: null,
    perSpace: Object.fromEntries(Object.entries(perSpace).map(([sp, named]) => [sp, row(named)])) } };
}
const ALL_IN_T = { dataQuality: 'write', knowledge: 'write' };
const KNOWLEDGE_READ = () => token({ [S]: { dataQuality: 'write', knowledge: 'read' }, [T]: ALL_IN_T });
const KNOWLEDGE_WRITE = () => token({ [S]: { dataQuality: 'write', knowledge: 'write' } });

/** The pair, an open candidate (or `status`), and — with `wrote` — a claim that drew its edge a -> b and marked b. */
async function seed({ status = 'open', wrote }) {
  await door.coll(S, 'facts').insertMany([build.fact(S, IDS.a, 10), build.fact(S, IDS.b, 11)]);
  const claim = { resolution: 'superseded', winner: 'a', at: new Date().toISOString() };
  if (wrote) {
    await door.coll(S, 'edges').insertOne(build.edge(S, EDGE, 40, { from: IDS.a, to: IDS.b, label: LABEL }));
    await door.coll(S, 'facts').updateOne({ _id: IDS.b }, { $set: { superseded: true } });
    claim.wrote = { edgeId: EDGE, markedId: IDS.b };
  }
  await door.coll(S, 'contradiction_candidates').insertOne({
    _id: CANDIDATE, spaceId: S, type: 'fact', aId: IDS.a, aSummary: 'A', aSeq: 10, bId: IDS.b, bSummary: 'B', bSeq: 11,
    basis: 'nli', confidence: 0.9, status, resolving: claim, detectedAt: T0, updatedAt: T0,
  });
}

/** What a release can change: the edge, the mark, the candidate's status and its claim's record of what it wrote. */
async function state() {
  const cand = await door.coll(S, 'contradiction_candidates').findOne({ _id: CANDIDATE });
  return {
    edge: !!(await door.coll(S, 'edges').findOne({ _id: EDGE })),
    marked: (await door.coll(S, 'facts').findOne({ _id: IDS.b }))?.superseded === true,
    status: cand?.status, wrote: cand?.resolving?.wrote ?? null,
  };
}

const call = (verb, authToken) => callRouteAfterAuth(router, 'post', `/:id/${verb}`, { params: { id: CANDIDATE }, authToken });
const codes = (body) => (Array.isArray(body?.notes) ? body.notes.map(n => n?.code) : []);

describe('a contradiction release undoes a claim only with knowledge write (Q-364)', { skip }, () => {
  before(async () => {
    door = await openPushDoor({ suite: 'q364release', spaces: [S, T].map(id => ({ id, label: id, folders: [], meta: { suppressEmbeddings: true } })) });
    ({ SPACE_AREAS } = await import('../../server/dist/config/rights-shape.js'));
    router = (await import('../../server/dist/api/contradictions.js')).contradictionsRouter;
  });
  after(async () => { await door?.close(); });
  beforeEach(async () => {
    for (const part of ['facts', 'edges', 'contradiction_candidates']) await door.coll(S, part).deleteMany({});
  });

  const VERBS = [
    { verb: 'dismiss', status: 'open', error: 'Contradiction candidate not found', after: 'dismissed' },
    { verb: 'reopen', status: 'dismissed', error: 'Dismissed contradiction candidate not found', after: 'open' },
  ];
  for (const v of VERBS) {
    it(`${v.verb} of a claim that wrote an edge and a mark, with knowledge read: 404, and the edge, the mark and the claim stand`, async () => {
      await seed({ status: v.status, wrote: true });
      const before = await state();
      const res = await call(v.verb, KNOWLEDGE_READ());
      assert.deepEqual({ status: res.code, error: res.body?.error, state: await state() }, { status: 404, error: v.error, state: before },
        `a ${v.verb} undid a claim's edge and mark in '${S}' for a token holding knowledge read there: ${res.code} ${JSON.stringify(res.body)}`);
    });

    it(`${v.verb} of a claim that wrote nothing, with knowledge read: 200, as before`, async () => {
      await seed({ status: v.status });
      const res = await call(v.verb, KNOWLEDGE_READ());
      assert.equal(res.code, 200, JSON.stringify(res.body));
      assert.equal((await state()).status, v.after);
    });

    it(`${v.verb} with knowledge write: 200, the claim undone, and the answer says so`, async () => {
      await seed({ status: v.status, wrote: true });
      const res = await call(v.verb, KNOWLEDGE_WRITE());
      assert.equal(res.code, 200, JSON.stringify(res.body));
      assert.ok(codes(res.body).includes('oppositeChoiceUndone'), `the undo is not reported: ${JSON.stringify(res.body)}`);
      assert.deepEqual(await state(), { edge: false, marked: false, status: v.after, wrote: null });
    });
  }
});
