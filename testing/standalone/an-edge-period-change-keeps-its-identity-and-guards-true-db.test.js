/**
 * What a change of an edge's period leaves of its identity and its write guards, on every writer that can change it (Q-879 review R2 and R6,
 * bundle-325 fix round).
 *
 * ## What it prevents
 *
 * The start of the period is part of the edge's identity (`edgeIdFor`), and its end decides whether the edge carries the cardinality guards (an
 * open-ended edge does, a closed period is held by the write-time count). Two writers can change either one without going through the planner's
 * insert: the fork keep (`resolve_fork keep: 'fork'`, which writes the kept body over the parent) and a converge. This file holds each to the rule:
 *
 * - **A keep never changes the start.** An edge fork names the same ends and label as its subject; with the start part of the identity it names the
 *   same start too, so a keep that would store another start under the id the old one derives (or collide with an edge already at the other start) is
 *   refused, `delete it instead`, as a fork naming other ends is. Nothing is written.
 * - **A keep that opens or closes the period restamps the cardinality guards**: closing drops `_functionalGuard`, opening stamps it, in the same write
 *   as the body, so the parent does not keep a guard it no longer earns nor lack the one it now does.
 * - **A converge restamps as a patch does**: a write that closes an open-ended period drops the guard, one that removes the end stamps it.
 * - **The converge refusal**: a write that lands on a stored edge cannot take its start away (`deleteFields: ['validFrom']`), a 400 naming the
 *   identity; a write that merely omits the start is another edge (it inserts a second, startless one), as 04f says.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/an-edge-period-change-keeps-its-identity-and-guards-true-db.test.js   (after the schema and server builds)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openPushDoor, build } from './_push-door.mjs';
import { FORK_KINDS, initForkFixtures, seedFork } from './_fork-kinds.mjs';

const skip = await mongoSkipReason();

const S = 'r2-strict';
const MIA = 'dddddddd-0000-4000-8000-00000000a1a1';
const ACME = 'dddddddd-0000-4000-8000-0000000ac3e0';
const BETA = 'dddddddd-0000-4000-8000-0000000be7a0';
const Y = (year) => `${year}-01-01T00:00:00.000Z`;

let door, edgeIdFor, edges, planModule, planAndCommit, resolveFork, functionalSubjectKey;

before(async () => {
  if (skip) return;
  door = await openPushDoor({
    suite: 'r2periodguards',
    spaces: [{ id: S, label: S, folders: [], completeLinkage: true,
      meta: { suppressEmbeddings: true, validationMode: 'strict', typeSchemas: { entity: { Person: {}, Company: {} }, edge: { works_at: { functional: true }, knows: {} } } } }],
  });
  await initForkFixtures();
  ({ edgeIdFor } = await import('../../server/dist/brain/edge-id.js'));
  edges = await import('../../server/dist/brain/edges.js');
  planModule = await import('../../server/dist/brain/write-plan/plan-edge.js');
  ({ planAndCommit } = await import('../../server/dist/brain/write-plan/plan-and-commit.js'));
  ({ resolveFork } = await import('../../server/dist/brain/forks.js'));
  ({ functionalSubjectKey } = await import('../../server/dist/brain/functional-subject.js'));
});
after(async () => { await door?.close(); });

async function seed() {
  await door.wipe(S);
  await door.setCounter(S, 10);
  await door.coll(S, 'entities').insertMany([
    build.entity(S, MIA, 3, { name: 'Mia', type: 'Person' }), build.entity(S, ACME, 3, { name: 'Acme', type: 'Company' }),
    build.entity(S, BETA, 3, { name: 'Beta', type: 'Company' }),
  ]);
}
const GUARD = () => functionalSubjectKey(MIA, 'works_at');
const stored = (id) => door.coll(S, 'edges').findOne({ _id: id });
const write = (to, period, label = 'works_at') => edges.upsertEdge(S, MIA, to, label, undefined, undefined, undefined, undefined, undefined, undefined, undefined, period);

describe('keeping an edge fork never changes the start, and restamps the guards when it opens or closes the period (R2)', { skip }, () => {
  const IDENT = { from: MIA, to: ACME, label: 'works_at', fromKind: 'entity', toKind: 'entity' };
  const keep = async (parent, fork, which) => resolveFork(S, { kind: 'edge', forkId: fork._id, keep: which, ifMatchSeq: fork.seq, ifMatchParentSeq: parent.seq });

  it('keep fork of a fork whose start differs from its subject\'s is refused, and the parent is left as it was', async () => {
    await seed();
    const parent = FORK_KINDS.edge.row(S, 'p-start', 5, { ...IDENT, validFrom: Y(2020), _functionalGuard: GUARD() });
    await door.coll(S, 'edges').insertOne(parent);
    const fork = await seedFork(door, S, 'edge', parent._id, 5, { ...IDENT, validFrom: Y(2019) });
    await assert.rejects(keep(parent, fork, 'fork'), (e) => e?.name === 'ForkRefusal' && e.status === 409 && /delete it instead/.test(e.message),
      'keep fork stored the fork\'s start under the id the subject\'s start derives');
    const after_ = await stored(parent._id);
    assert.equal(after_.validFrom, Y(2020), 'the parent\'s start was changed in place');
    assert.equal(after_.seq, 5, 'the refused keep wrote the parent');
  });

  it('keep parent of the same fork is still allowed (the subject stays as it is)', async () => {
    await seed();
    const parent = FORK_KINDS.edge.row(S, 'p-start-2', 5, { ...IDENT, validFrom: Y(2020), _functionalGuard: GUARD() });
    await door.coll(S, 'edges').insertOne(parent);
    const fork = await seedFork(door, S, 'edge', parent._id, 5, { ...IDENT, validFrom: Y(2019) });
    await keep(parent, fork, 'parent');
    assert.equal((await stored(parent._id)).validFrom, Y(2020));
  });

  it('a keep that closes an open-ended period drops the guard the parent held', async () => {
    await seed();
    const parent = FORK_KINDS.edge.row(S, 'p-close', 5, { ...IDENT, validFrom: Y(2020), _functionalGuard: GUARD() });
    await door.coll(S, 'edges').insertOne(parent);
    const fork = await seedFork(door, S, 'edge', parent._id, 5, { ...IDENT, validFrom: Y(2020), validUntil: Y(2022) });
    await keep(parent, fork, 'fork');
    const row = await stored(parent._id);
    assert.equal(row.validUntil, Y(2022), 'the keep did not close the period');
    assert.equal(row._functionalGuard, undefined, 'the closed period kept the cardinality guard of the open-ended edge it was');
  });

  it('a keep that opens a closed period stamps the guard the parent now earns', async () => {
    await seed();
    const parent = FORK_KINDS.edge.row(S, 'p-open', 5, { ...IDENT, validFrom: Y(2020), validUntil: Y(2022) });
    await door.coll(S, 'edges').insertOne(parent);
    const fork = await seedFork(door, S, 'edge', parent._id, 5, { ...IDENT, validFrom: Y(2020) });
    await keep(parent, fork, 'fork');
    const row = await stored(parent._id);
    assert.equal(row.validUntil, undefined, 'the keep did not open the period');
    assert.equal(row._functionalGuard, GUARD(), 'the opened period carries no cardinality guard: a second open-ended edge at the subject is not held by the index');
  });
});

describe('a converge and a patch restamp the guards when the end of the period opens or closes, and the start is held (R6)', { skip }, () => {
  it('a PATCH that removes the end of a closed period stamps the guard (the edge stays under its id)', async () => {
    await seed();
    const closed = await write(ACME, { validFrom: '2020', validUntil: '2022' });
    assert.equal((await stored(closed._id))._functionalGuard, undefined, 'premise: a closed period carries no guard');
    const reopened = await edges.updateEdgeById(S, closed._id, {}, ['validUntil']);
    assert.equal(reopened?._id, closed._id, 'a change of the end moved the edge');
    assert.equal((await stored(closed._id))._functionalGuard, GUARD(), 'the reopened edge carries no guard');
  });

  it('a converge that removes the end of a closed period stamps the guard', async () => {
    await seed();
    const closed = await write(ACME, { validFrom: '2020', validUntil: '2022' });
    const input = { from: MIA, to: ACME, label: 'works_at', validFrom: Y(2020), deleteFields: ['validUntil'] };
    const { planned, outcome } = await planAndCommit(S, planModule.edgeWant(S, input), (view) => planModule.planEdge(S, input, view), 2);
    assert.ok(outcome.ok, JSON.stringify(outcome));
    assert.equal(planned.plan.op, 'converge', 'the write did not land on the stored period');
    const row = await stored(closed._id);
    assert.equal(row.validUntil, undefined, 'the end was not removed');
    assert.equal(row._functionalGuard, GUARD(), 'the converge opened the period and left it unguarded');
  });

  it('a converge that closes an open-ended period drops the guard', async () => {
    await seed();
    const open = await write(ACME, { validFrom: '2020' });
    assert.equal((await stored(open._id))._functionalGuard, GUARD(), 'premise: an open-ended edge carries the guard');
    const closed = await write(ACME, { validFrom: '2020', validUntil: '2022' });
    assert.equal(closed._id, open._id, 'the write did not land on the stored edge');
    assert.equal((await stored(open._id))._functionalGuard, undefined, 'the closed period kept the guard');
    // And a second job at the same subject is then accepted: the closed period holds no slot.
    const next = await write(BETA, { validFrom: '2024' });
    assert.equal(next.to, BETA);
  });

  it('a write that lands on a stored edge cannot take its start away: 400 naming the identity, nothing written', async () => {
    await seed();
    const first = await write(ACME, { validFrom: '2020' });
    const before_ = await stored(first._id);
    const input = { from: MIA, to: ACME, label: 'works_at', validFrom: Y(2020), deleteFields: ['validFrom'] };
    await assert.rejects(planAndCommit(S, planModule.edgeWant(S, input), (view) => planModule.planEdge(S, input, view), 2),
      (e) => e?.name === 'RequestRefusal' && /cannot be removed by writing the edge again/.test(e.message) && /identity/.test(e.message),
      'the converge took the start away');
    assert.deepEqual(await stored(first._id), before_, 'the refused write changed the edge');
  });

  it('a write that omits the start is another edge: a second, startless edge is stored beside the first', async () => {
    await seed();
    const first = await write(ACME, { validFrom: '2020', validUntil: '2022' }, 'knows');
    const bare = await write(ACME, {}, 'knows');
    assert.notEqual(bare._id, first._id, 'the write without a start converged onto the stored period');
    assert.equal(bare._id, edgeIdFor(MIA, ACME, 'knows'),'the startless edge is not under the id with no start');
    assert.equal((await stored(first._id)).validFrom, Y(2020), 'the stored period lost its start');
    assert.equal((await stored(bare._id)).validFrom, undefined);
  });
});
