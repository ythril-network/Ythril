/**
 * A network round that carries an edge label contradicting itself is voted in and applied WITHOUT the contradicting field, which is named
 * (`Q-765`, `Q-775`; found by the C3 fix round review, P1).
 *
 * ## The rule
 *
 * The CHANGELOG says a declaration that contradicts itself is dropped and named when it arrives from a peer. A passed `meta_change` round is
 * a peer's schema too: `parseMetaRound` reads it as the pull does (`readPeerMeta`: the contradicting FIELD goes, the rest of the label and of
 * the round stays), so a member neither refuses the round whole (it would cast no yes) nor stores the contradiction.
 *
 * ## The cases (a round proposing `edge.knows = { inverseOf: 'known', symmetric: true }`, a label that is its own inverse and has one)
 *
 * - THE YES: a member's own yes is cast (no 409) and the round passes on it.
 * - THE DECIDED ROUND, by a relayed cast: the network's layer holds `knows` without `symmetric`, and the layer says what was left out.
 * - THE PROPOSER: its own definitions hold `knows` without `symmetric` after the conclusion.
 * - The log names `edge:knows.symmetric` on each of them.
 * - The control: a round with no contradiction is stored whole.
 *
 * ## Seen red
 *
 * At b2cd1a08d the decided rows store `symmetric: true` beside `inverseOf`, and nothing names it.
 *
 * Run: node --test testing/standalone/a-network-round-drops-a-label-that-contradicts-itself-and-names-it-db.test.js
 * (requires a prior server build and the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { bootInstance, tempInstanceDir, removeInstanceDir } from './_vote-round-instance.mjs';
import { NET_ID, ROUND_ID, SELF, P1, scenario, decide } from './_vote-round-sites.mjs';
import { logLinesDuring } from './_log-lines.mjs';

const dir = tempInstanceDir('ythril-round-contradiction-');
const skip = await mongoSkipReason();
const NAMED = 'edge:knows.symmetric';
const CONTRADICTING = { typeSchemas: { edge: { knows: { inverseOf: 'known', symmetric: true } } } };
const CLEAN = { typeSchemas: { edge: { knows: { inverseOf: 'known' } } } };

describe('a network round that carries a label contradicting itself', { skip }, () => {
  before(async () => { await openTestMongo('round_contradiction'); });
  after(async () => { await closeTestMongo(); removeInstanceDir(dir); });

  const roundOf = (site, meta, { proposedHere = false } = {}) => {
    const scen = scenario('meta_change', 'closed', site, 'http://127.0.0.1:9');
    scen.round.pendingMeta = meta;
    scen.round.metaChangedFields = ['typeSchemas'];
    scen.round.baseMetaVersion = 0;
    scen.wire = { ...scen.round, votes: [...scen.round.votes, scen.decidingCast], concluded: false };
    if (proposedHere) scen.round.proposedHere = true;
    return scen;
  };
  const boot = (scen) => bootInstance(dir, {
    instanceId: SELF,
    spaces: [{ id: 'general', label: 'General', builtIn: true, folders: [] }, { id: 'notes', label: 'Notes', folders: [], meta: { validationMode: 'strict' } }],
    networks: [scen.net], peerTokens: { [P1]: 'token-p1' },
  });
  const net = (loader) => loader.getConfig().networks.find(n => n.id === NET_ID);
  const knowsOf = (meta) => meta?.typeSchemas?.edge?.knows;

  for (const site of ['cast', 'relay']) {
    it(`${site}: the round passes and the network's layer holds the label without the field that contradicts, named`, async () => {
      const scen = roundOf(site, CONTRADICTING);
      const loader = await boot(scen);
      const { lines } = await logLinesDuring(() => decide(site, loader, scen, { seen: [] }));
      const layer = net(loader).schemaLayers?.notes;
      assert.deepEqual(knowsOf(layer), { inverseOf: 'known' }, `the layer holds ${JSON.stringify(knowsOf(layer))}`);
      assert.deepEqual(net(loader).schemaLayerUnread?.notes, [NAMED], 'the layer does not say what it left out');
      assert.ok(lines.some(l => l.includes(NAMED)), `no log line names ${NAMED}: ${lines.join(' | ').slice(0, 400)}`);
      const held = net(loader).pendingRounds.find(r => r.roundId === ROUND_ID);
      assert.equal(held?.refusedHere, undefined, `the member refused the round: ${held?.refusedHere}`);
    });
  }

  // Fix round 3, H1: the layer's list of unread names is replaced whole by every store of the layer. A passed round stored it with the round's
  // contradictions only, so the names an earlier pull had recorded (a key this release does not know) were erased by a round that never touched them,
  // and so were the round's own unknown keys.
  it('a round that passes on a layer keeps the names an earlier pull left unread', async () => {
    const scen = roundOf('relay', CLEAN);
    scen.net.schemaLayers = { notes: { typeSchemas: { edge: { knows: { inverseOf: 'known' } } } } };
    scen.net.schemaLayerUnread = { notes: ['zzPulledFutureKey'] };
    const loader = await boot(scen);
    await decide('relay', loader, scen, { seen: [] });
    assert.deepEqual(net(loader).schemaLayerUnread?.notes, ['zzPulledFutureKey'], 'the round erased what the pull left unread');
  });

  it('a round that passes on a layer names an earlier unread key and its own contradiction together', async () => {
    const scen = roundOf('relay', CONTRADICTING);
    scen.net.schemaLayers = { notes: { typeSchemas: { edge: { other: { inverseOf: 'else' } } } } };
    scen.net.schemaLayerUnread = { notes: ['zzPulledFutureKey'] };
    const loader = await boot(scen);
    await decide('relay', loader, scen, { seen: [] });
    assert.deepEqual([...(net(loader).schemaLayerUnread?.notes ?? [])].sort(), [NAMED, 'zzPulledFutureKey'].sort());
  });

  it('a round that passes on a layer names a key of its own this release does not know', async () => {
    const scen = roundOf('relay', { typeSchemas: { edge: { knows: { inverseOf: 'known', zzRoundFutureField: 1 } } } });
    const loader = await boot(scen);
    await decide('relay', loader, scen, { seen: [] });
    const unread = net(loader).schemaLayerUnread?.notes ?? [];
    assert.ok(unread.some(n => n.includes('zzRoundFutureField')), `the layer does not name the key the round carried: ${JSON.stringify(unread)}`);
  });

  it('the proposer: its own definitions hold the label without the field that contradicts, named', async () => {
    const scen = roundOf('relay', CONTRADICTING, { proposedHere: true });
    const loader = await boot(scen);
    const { lines } = await logLinesDuring(() => decide('relay', loader, scen, { seen: [] }));
    const own = loader.getConfig().spaces.find(s => s.id === 'notes');
    assert.deepEqual(knowsOf(own.ownMeta ?? own.meta), { inverseOf: 'known' }, `own meta holds ${JSON.stringify(knowsOf(own.ownMeta ?? own.meta))}`);
    assert.deepEqual(knowsOf(own.meta), { inverseOf: 'known' }, 'the meta the space runs on holds the contradiction');
    assert.ok(lines.some(l => l.includes(NAMED)), `no log line names ${NAMED}: ${lines.join(' | ').slice(0, 400)}`);
  });

  it('the control: a round with no contradiction is stored whole and names nothing', async () => {
    const scen = roundOf('relay', CLEAN);
    const loader = await boot(scen);
    const { lines } = await logLinesDuring(() => decide('relay', loader, scen, { seen: [] }));
    assert.deepEqual(knowsOf(net(loader).schemaLayers?.notes), { inverseOf: 'known' });
    assert.equal(net(loader).schemaLayerUnread?.notes, undefined);
    assert.ok(!lines.some(l => l.includes(NAMED)));
  });
});
