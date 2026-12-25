/**
 * A stored decline of a space is lifted by an answer of the member that was read whole, and by nothing that only looks like one (Q-1123, I4).
 *
 * ## What it prevents
 *
 * A decline that is due again ends its turn lifted when a door of the space answered. Two turns looked like that and had no answer:
 *
 *  1. A gateway in front of a member that is down answers the file manifest `200` with a page of its own. The status alone was read as "it carries
 *     the space", also where nothing else was asked (a push direction with nothing to send).
 *  2. A shutdown stops the turn before the first page is answered. Nothing failed, and "no fault" was read as "answered".
 *
 * Either way the reason went and the marks with it, and the space read as synchronised. The control: the member's own manifest does lift it.
 *
 * The shutdown case is the last one: a process does not come back from a shutdown. That is also why these cases have a file of their own.
 *
 * Run: a Mongo the harness accepts, then node --test testing/standalone/a-stored-decline-is-lifted-only-by-an-answer-read-whole-db.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { CREW, FREE, HOUR, declinedRow, openMemberLackingASpace } from './_a-member-lacking-a-space.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();

describe('a stored decline is lifted only by an answer read whole', { skip }, () => {
  let rig, door;
  before(async () => {
    rig = await openMemberLackingASpace('q1123whole', { files: true });
    door = rig.door;
  });
  after(async () => { await door?.close(); });
  /** A decline of CREW that is due again, at a member whose gossip does not announce the space. */
  beforeEach(async () => {
    await rig.seed();
    rig.persist((_n, m) => {
      m.declinedSpaces = [CREW];
      m.declineReasons = { [CREW]: { reason: 'not-carried', since: new Date(Date.now() - 25 * HOUR).toISOString() } };
    });
    door.state.membersAnswer = { spaces: [FREE] };
  });

  /** A publisher with nothing to send for CREW: the manifest is the only door of the space its turn asks. */
  const onlyTheManifest = async () => {
    rig.persist((n, m) => { n.type = 'pubsub'; delete n.origin; m.direction = 'push'; });
    await door.coll(CREW, 'tombstones').deleteMany({});
  };
  const manifestAsked = () => door.state.manifestRequests.some(q => q.spaceId === CREW);
  const stored = () => [door.member().declinedSpaces ?? [], door.member().declineReasons?.[CREW]?.reason];

  it('1. a page of a gateway in the place of the manifest leaves the decline standing, and the cycle fails and names the space', async () => {
    await onlyTheManifest();
    door.state.manifest = (_req, res) => { res.status(200).type('html').send('<html>the service is starting</html>'); };
    const { row } = await door.cycle();
    assert.ok(manifestAsked(), 'control: the manifest was not asked for');
    assert.deepEqual(stored(), [[CREW], 'not-carried'], 'a page nobody could read was taken for the member carrying the space');
    // A file list nobody can read is a failure of the space's turn (Q-1125), so the row names the space as failed and not beside it as declined.
    assert.deepEqual([row.status, declinedRow(row, CREW)], ['failed', undefined], JSON.stringify(row));
    assert.ok((row.errors ?? []).some(e => e.includes(`'${CREW}'`)), `the history row hides the space: ${JSON.stringify(row)}`);
  });

  it('control: the member\'s own manifest lifts it', async () => {
    await onlyTheManifest();
    await door.cycle();
    assert.ok(manifestAsked(), 'control: the manifest was not asked for');
    assert.deepEqual(stored(), [[], undefined], 'the member answered for the space and its decline still stands');
  });

  it('2. a shutdown before the first page is answered leaves it standing', async () => {
    const { beginShutdown } = await import('../../server/dist/lifecycle.js');
    let asked = 0;
    door.state.family = (req, res, family) => {
      if (req.query.spaceId === CREW && asked++ === 0) { beginShutdown(); return; }   // never answered: the shutdown's abort ends the fetch
      return door.serveFamily(req, res, family);
    };
    await door.cycle().catch(() => {});   // what a stopped cycle answers is not this case's
    assert.ok(asked > 0, 'control: the space was not asked for');
    assert.deepEqual(stored(), [[CREW], 'not-carried'], 'a shutdown nobody answered lifted the decline, its reason and the marks');
  });
});
