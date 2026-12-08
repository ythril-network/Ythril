/**
 * The proposer's own edit of a passed `meta_change` round is settled against the labels its own definitions hold (`Q-765`, `Q-775`; bundle-276
 * final review, SU1): the door the pure rule (`a-round-keeps-the-label-its-member-declared-after-the-base`) is reached through.
 *
 * ## What holds
 *
 * - The proposer declared `knows.inverseOf: 'known'` in its own definitions after the round's base was taken; the round adds the label `known`.
 *   `planPassedMetaChange` plans its own edit with the declaration kept and the round's label left out and named.
 * - The same round planned on another member (no `proposedHere`) stores a layer of what the round carries: the member's own definitions are not
 *   in it, so nothing is judged against them (a layer is the same on every member).
 *
 * Run: node --test testing/standalone/a-proposers-own-edit-of-a-passed-round-keeps-its-own-label-db.test.js   (after the schema and server builds,
 * with the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { tempInstanceDir } from './_vote-round-instance.mjs';
import { bootSchemaInstance } from './_schema-doors.mjs';
import { SELF, P1 } from './_vote-round-sites.mjs';

const dir = tempInstanceDir('ythril-own-label-round-');
const skip = await mongoSkipReason();
const OWN_EDGES = Object.freeze({ knows: { inverseOf: 'known' } });
const member = (instanceId) => ({ instanceId, label: 'member', url: 'https://member.example', tokenHash: 'h', direction: 'both' });
const club = { id: 'net-own', label: 'net-own', type: 'club', origin: 'created', syncSchedule: '', spaces: ['labelled'], votingDeadlineHours: 24,
  createdAt: '2026-01-01T00:00:00.000Z', members: [member(P1)], pendingRounds: [], roundOutcomes: [] };

/** A `meta_change` round that adds the label `known`, taken over a base that holds nothing of `knows`. */
function roundOf(here) {
  const now = Date.now();
  const who = here ? SELF : P1;
  return {
    roundId: `round-${here ? 'here' : 'there'}`, type: 'meta_change', subjectInstanceId: who, subjectLabel: 'proposer', subjectUrl: '',
    openedAt: new Date(now - 3_600_000).toISOString(), deadline: new Date(now + 82_800_000).toISOString(),
    votes: [{ instanceId: who, vote: 'yes', castAt: new Date(now - 3_000_000).toISOString() }],
    spaceId: 'labelled', networkSpaceId: 'labelled',
    pendingMeta: { typeSchemas: { edge: { known: {} } } }, metaChangedFields: ['typeSchemas'], baseMetaVersion: 0, metaBase: {},
    ...(here ? { proposedHere: true } : {}),
  };
}

describe('the proposer\'s own edit keeps the label its own definitions hold', { skip }, () => {
  let inst, gov;
  before(async () => {
    await openTestMongo('own_label_round');
    inst = await bootSchemaInstance(dir, {
      spaces: [{ id: 'labelled', label: 'labelled', folders: [], meta: { typeSchemas: { edge: structuredClone(OWN_EDGES) } } }],
      networks: [club],
    });
    gov = await import('../../server/dist/sync/governance.js');
  });
  after(async () => {
    inst?.close();
    await closeTestMongo();
  });

  const netOf = () => inst.loader.getConfig().networks.find(n => n.id === 'net-own');

  it('the proposer plans its own edit with its declaration kept and the round\'s label left out, named', () => {
    const plan = gov.planPassedMetaChange(netOf(), roundOf(true));
    assert.equal(plan?.ok, true, JSON.stringify(plan));
    assert.deepEqual(plan.own.typeSchemas.edge.knows, { inverseOf: 'known' }, `the proposer's own declaration was dropped: ${JSON.stringify(plan.own.typeSchemas.edge)}`);
    assert.equal(plan.own.typeSchemas.edge.known, undefined, 'the round\'s label was stored beside the declaration that names it');
    assert.ok(plan.contradictory.includes('edge:known'), JSON.stringify(plan.contradictory));
  });

  it('control: another member plans a layer that holds only what the round carries, so the member\'s own definitions are never judged against it', () => {
    const plan = gov.planPassedMetaChange(netOf(), roundOf(false));
    assert.equal(plan?.ok, true, JSON.stringify(plan));
    assert.ok(plan.layer.typeSchemas.edge.known !== undefined);
    assert.deepEqual(plan.contradictory, [], JSON.stringify(plan.contradictory));
  });
});
