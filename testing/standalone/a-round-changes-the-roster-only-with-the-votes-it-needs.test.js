/**
 * A join or a removal changes this instance's roster only with the votes it needs, and the notice of a removal goes to the address on record.
 *
 * ## The rules
 *
 * - **A round passes only with a vote.** On a tree the voters are the path from the round's start up to the root, less the member voted on. A path
 *   with nobody left on it, or with a link this instance does not know, does not decide alone: every member and this instance have to agree then.
 * - **A round this instance did not open changes its roster only with its own yes.**
 * - **A member is admitted from a round only where the round was opened**, by the instance that holds the newcomer's credential.
 * - **The notice of a removal goes to the address on record.** With no record of the member there is no notice.
 * - An honest round on a tree of two or three levels ends as it always did.
 *
 * The receiving side is the engine's own cycle against a peer that answers over HTTP (`_governance-cycle.mjs`); the honest rounds are read off the
 * pure pass rule (`roundVerdict`).
 *
 * Run: node --test testing/standalone/a-round-changes-the-roster-only-with-the-votes-it-needs.test.js  (requires a prior server build)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { tempInstanceDir, removeInstanceDir, bootInstance, allowEngineToDialPrivatePeers } from './_vote-round-instance.mjs';
import { SELF, P1, P2, JOINER } from './_vote-round-sites.mjs';
import { PARENT, member, network, serving, startGovernancePeer, cycleWith } from './_governance-cycle.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';

const dir = tempInstanceDir('ythril-real-votes-');
const UNKNOWN = 'aaaaaaaa-0000-4000-8000-0000000000d1';
const HOUR = 3_600_000;
const iso = (ms) => new Date(ms).toISOString();
const yes = (instanceId) => ({ instanceId, vote: 'yes', castAt: iso(Date.now() - 60_000) });
const round = (type, subjectInstanceId, over = {}) => ({
  roundId: 'round-1', type, subjectInstanceId, subjectLabel: 'Subject', subjectUrl: '', openedAt: iso(Date.now() - HOUR),
  deadline: iso(Date.now() + 20 * HOUR), votes: [], concluded: false,
  ...(type === 'join' ? { pendingMember: member(subjectInstanceId) } : {}), ...over,
});

after(() => removeInstanceDir(dir));

describe('what a round served by a member does to this instance\'s roster', { skip: privateAddressSkipReason() }, () => {
  let server, onRecord, named;
  before(async () => {
    allowEngineToDialPrivatePeers();
    [server, onRecord, named] = await Promise.all([startGovernancePeer(), startGovernancePeer(), startGovernancePeer()]);
  });
  after(async () => { await Promise.all([server, onRecord, named].map(p => p?.close())); });

  const cycle = (net, rounds) => cycleWith(dir, server, net, { rounds, others: { onRecord, named } });
  /** This instance is a node: PARENT above it, the serving peer below it. */
  const node = () => network('braintree', [member(PARENT, { direction: 'pull', url: onRecord.url }), serving(server, { parentInstanceId: SELF, direction: 'push' })],
    { myParentInstanceId: PARENT });
  /** This instance is the root of two children, the serving peer (its row as `first` says) and P2. */
  const root = (first = {}) => network('braintree', [
    serving(server, { parentInstanceId: SELF, direction: 'push', ...first }), member(P2, { parentInstanceId: SELF, direction: 'push', url: onRecord.url }),
  ], { origin: 'created' });

  describe('without a vote', () => {
    it('a removal whose only voter is the member voted on does not pass', async () => {
      const got = await cycle(node(), [round('remove', PARENT, { requiredVoters: [PARENT], subjectUrl: named.url })]);
      assert.equal(got.held, true, 'the round was not adopted, so this case proves nothing');
      assert.deepEqual(got.members, [P1, PARENT].sort());
      assert.equal(got.passed, false);
      assert.deepEqual(got.notices, { onRecord: 0, named: 0 });
    });

    for (const [name, over] of [
      ['names no parent for the newcomer', {}],
      ['names this instance as the parent', { parentInstanceId: SELF }],
      ['brings a credential of its own', { parentInstanceId: SELF, tokenHash: 'brought-along' }],
    ]) {
      it(`a join whose only voter is the newcomer does not pass (the round ${name})`, async () => {
        const served = round('join', JOINER, { requiredVoters: [JOINER], pendingMember: member(JOINER, { tokenHash: undefined, ...over }) });
        const got = await cycle(root(), [served]);
        assert.equal(got.held, true, 'the round was not adopted, so this case proves nothing');
        assert.deepEqual(got.members, [P1, P2].sort());
        assert.equal(got.passed, false);
      });
    }
  });

  describe('with only the votes of a path this instance does not know to its end', () => {
    for (const [name, first, start] of [
      ['whose path has an unknown link does not pass on the known part', { parentInstanceId: UNKNOWN }, P1],
      ['decided by a member with no parent on record does not pass without this instance\'s yes', { parentInstanceId: undefined }, P1],
      ['that starts at an unknown instance does not pass', {}, UNKNOWN],
    ]) {
      it(`a removal ${name}`, async () => {
        const got = await cycle(root(first), [round('remove', P2, { requiredVoters: [start], votes: [yes(P1)] })]);
        assert.equal(got.held, true, 'the round was not adopted, so this case proves nothing');
        assert.ok(got.members.includes(P2), 'the member was removed');
      });
    }
  });

  describe('a round this instance did not open admits nobody here', () => {
    for (const type of ['closed', 'democratic', 'braintree']) {
      it(`${type}: with every vote in, the newcomer is not put on the roster by the round`, async () => {
        const held = round('join', JOINER, { votes: [yes(SELF)], requiredVoters: [P1], pendingMember: member(JOINER, { tokenHash: 'brought-along', parentInstanceId: SELF }) });
        const got = await cycle(network(type, [serving(server, { parentInstanceId: SELF })], { pendingRounds: [held] }), [{ ...held, votes: [yes(P1)] }]);
        assert.equal(got.passed, true, 'the round did not pass, so this case proves nothing');
        assert.deepEqual(got.members, [P1]);
      });
    }
  });

  describe('the notice of a removal the members voted', () => {
    /** Everyone but the serving peer has voted; its yes arrives with the cycle. */
    async function removal(type, { listed }) {
      const members = [serving(server, type === 'braintree' ? { parentInstanceId: SELF } : {})];
      if (listed) members.push(member(P2, { url: onRecord.url, ...(type === 'braintree' ? { parentInstanceId: P1 } : {}) }));
      const held = round('remove', P2, { votes: [yes(SELF)], requiredVoters: [P1], subjectUrl: named.url });
      const got = await cycle(network(type, members, { pendingRounds: [held] }), [{ ...held, votes: [yes(P1)] }]);
      assert.equal(got.passed, true, 'the removal did not pass, so this case proves nothing');
      return got;
    }
    for (const type of ['closed', 'democratic', 'braintree']) {
      it(`${type}: goes to the address on record`, async () => {
        const got = await removal(type, { listed: true });
        assert.deepEqual(got.members, [P1]);
        assert.deepEqual(got.notices, { onRecord: 1, named: 0 });
      });
      it(`${type}: is not sent for a member that is not on record`, async () => {
        assert.deepEqual((await removal(type, { listed: false })).notices, { onRecord: 0, named: 0 });
      });
    }
  });

  describe('a network that admits and removes directly', () => {
    for (const type of ['club', 'pubsub']) for (const kind of ['join', 'remove']) {
      it(`${type}: takes no served ${kind}`, async () => {
        const net = network(type, [serving(server, { direction: type === 'pubsub' ? 'pull' : 'both' }), member(P2, { direction: type === 'pubsub' ? 'push' : 'both' })]);
        const got = await cycle(net, [round(kind, kind === 'join' ? JOINER : P2, { requiredVoters: [P1], votes: [yes(P1)] })]);
        assert.equal(got.held, false);
        assert.deepEqual(got.members, [P1, P2].sort());
      });
    }
  });
});

describe('an honest round on a tree ends as it always did', () => {
  const A = 'aaaaaaaa-0000-4000-8000-00000000000a';
  const B = 'aaaaaaaa-0000-4000-8000-00000000000b';
  const C = 'aaaaaaaa-0000-4000-8000-00000000000c';
  const X = 'aaaaaaaa-0000-4000-8000-00000000000e';
  const child = (id, parent) => member(id, { parentInstanceId: parent, direction: 'push' });
  /** What each instance of the tree root A, node B, node C, leaf X holds: its children by parent, its parent without one, as a join stores them. */
  const views = {
    root: [A, network('braintree', [child(B, A)])],
    middle: [B, network('braintree', [member(A, { direction: 'pull' }), child(C, B)], { myParentInstanceId: A })],
    low: [C, network('braintree', [member(B, { direction: 'pull' }), child(X, C)], { myParentInstanceId: B })],
    /** B was entered without a parent: it is a child of the instance that lists it. UNKNOWN is a second child, not on the path. */
    unstated: [A, network('braintree', [member(B, { direction: 'push' }), child(UNKNOWN, A), child(C, B)])],
  };
  const OPEN = null;
  /** [case, whose view, opened here, kind, subject, the path the opener names, casts so far, how it stands] */
  const ROWS = [
    ['the root adds a child', 'root', true, 'join', X, [A], [A], 'passed'],
    ['the root removes its child', 'root', true, 'remove', B, [A], [A], 'passed'],
    ['the middle adds a child, only its own yes', 'middle', true, 'join', X, [B, A], [B], OPEN],
    ['the middle adds a child, the root agrees', 'middle', true, 'join', X, [B, A], [B, A], 'passed'],
    ['the middle removes a child, only its own yes', 'middle', true, 'remove', C, [B, A], [B], OPEN],
    ['the middle removes a child, the root agrees', 'middle', true, 'remove', C, [B, A], [B, A], 'passed'],
    ['the root is served the middle\'s join, not yet voted', 'root', false, 'join', X, [B, A], [B], OPEN],
    ['the root is served the middle\'s join and agrees', 'root', false, 'join', X, [B, A], [B, A], 'passed'],
    ['the root is served the middle\'s removal, not yet voted', 'root', false, 'remove', C, [B, A], [B], OPEN],
    ['the root is served the middle\'s removal and agrees', 'root', false, 'remove', C, [B, A], [B, A], 'passed'],
    ['the parent of the leaf adds a child, only its own yes', 'low', true, 'join', UNKNOWN, [C, B], [C], OPEN],
    ['the parent of the leaf adds a child, its parent agrees', 'low', true, 'join', UNKNOWN, [C, B], [C, B], 'passed'],
    ['the parent of the leaf removes it, only its own yes', 'low', true, 'remove', X, [C, B], [C], OPEN],
    ['the parent of the leaf removes it, its parent agrees', 'low', true, 'remove', X, [C, B], [C, B], 'passed'],
    ['the middle is served that removal, the root has not voted', 'middle', false, 'remove', X, [C, B], [C, B], OPEN],
    ['the middle is served that removal, the whole path agrees', 'middle', false, 'remove', X, [C, B], [C, B, A], 'passed'],
    ['below a child entered without a parent, the root has not voted', 'unstated', false, 'remove', C, [B, A], [B], OPEN],
    ['below a child entered without a parent, the path agrees', 'unstated', false, 'remove', C, [B, A], [B, A], 'passed'],
    ['the root removes a member below such a child, only its own yes', 'unstated', true, 'remove', C, [B, A], [A], OPEN],
    ['such a child\'s own removal, opened elsewhere, without the root\'s yes', 'unstated', false, 'remove', B, [B, A], [UNKNOWN, C], OPEN],
    ['such a child\'s own removal, opened elsewhere, with the root\'s yes', 'unstated', false, 'remove', B, [B, A], [A], 'passed'],
  ];
  for (const [name, view, openedHere, kind, subject, requiredVoters, voted, expected] of ROWS) {
    it(name, async () => {
      const [self, net] = views[view];
      await bootInstance(dir, { instanceId: self, networks: [net] });
      const { roundVerdict } = await import('../../server/dist/sync/governance.js');
      assert.equal(roundVerdict(net, round(kind, subject, { requiredVoters, votes: voted.map(yes), ...(openedHere ? { proposedHere: true } : {}) })), expected);
    });
  }
});
