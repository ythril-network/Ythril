/**
 * A member's not-carried decline is read beside what the member announced in the same turn: an id it announces that this network neither carries
 * nor proposes turns the decline into a failure, and an announcement that did not arrive is never read as an empty one (Q-1123: F2, F4, I6).
 *
 * ## Why
 *
 * A member that joined before Q-133 carries the network's space under its own unaliased name, so its door answers `not-carried` for data it holds
 * (`self-record.ts`, `space-alias.ts`). Read as a skip, that member would never sync the space again and nobody would be told. Its announcement
 * gives it away: it announces an id this network does not carry. So:
 *
 * - **F2.** A not-carried decline is `failed`, the history saying `announced unknown space <id>`, when the member's same-turn announcement holds
 *   an id this network does not carry and that no open round of this network proposes (a member a vote ahead does not turn every decline failed).
 * - **I6.** An announced id whose removal this network applied (a passed `space_deletion` applied here) is not unknown: a removal still reaching
 *   the member does not turn its declines into failures.
 * - **F4.** An announcement that did not arrive (the member answered `unknown_member`, a non-2xx, a self-record naming another instanceId, a body
 *   that does not parse) is never read as an empty one, nor as the member's: the decline stays `not-carried`.
 *
 * ## Red at d03b04db8
 *
 * Every row: the coded `423 space_declined` is read as a left space, so the member is `success` whatever it announced (no `not-carried` word, no
 * `announced unknown space`). The control rows (an announcement of only carried ids) are red the same way, on the outcome word.
 *
 * Run: a Mongo the harness accepts, then node --test testing/standalone/a-not-carried-decline-beside-an-announced-unknown-space-is-a-failure-and-an-absent-announcement-is-never-empty-db.test.js
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { PEER } from './_pull-door.mjs';
import { CREW, FREE, SEEDED, HOUR, declineOf, openMemberLackingASpace } from './_a-member-lacking-a-space.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();

/** The name the member carries the network's CREW under: not an id this network carries (the pre-Q-133 unaliased name). */
const OWN_NAME = 'q1123crew-own-name';

let rig, door;
const iso = (ms) => new Date(ms).toISOString();

/** An open round of this network proposing `spaceId`. */
const openAddition = (spaceId) => ({
  roundId: 'q1123-add', type: 'space_addition', spaceId, subjectInstanceId: PEER, subjectLabel: 'x', subjectUrl: '',
  openedAt: iso(Date.now() - HOUR), deadline: iso(Date.now() + 23 * HOUR), votes: [],
});
/** A passed removal of `spaceId` this network applied here. */
const appliedRemoval = (spaceId) => ({
  roundId: 'q1123-del', type: 'space_deletion', spaceId, networkSpaceId: spaceId, subjectInstanceId: PEER, subjectLabel: 'x', subjectUrl: '',
  openedAt: iso(Date.now() - 2 * HOUR), deadline: iso(Date.now() - HOUR), votes: [], concluded: true, passed: true, appliedHere: true,
});

describe('a not-carried decline beside an announced unknown space is a failure, and an absent announcement is never empty', { skip }, () => {
  before(async () => {
    rig = await openMemberLackingASpace('q1123announce');
    door = rig.door;
  });
  after(async () => { await door?.close(); });
  beforeEach(async () => {
    await rig.seed();
    door.state.tombstonePushRefusals[CREW] = declineOf('not-carried');
  });

  /** One scheduled cycle; the member's verdict and the history's errors. */
  async function run() {
    const { out, row, historyErrors } = await door.cycle();
    rig.refusalReached();
    return { verdict: rig.verdictOf(out, row), historyErrors };
  }

  it('control: an announcement of only the carried space leaves the decline not-carried', async () => {
    door.state.membersAnswer = { spaces: [FREE] };
    const { verdict } = await run();
    assert.ok(door.state.memberPosts.length > 0, 'control: the member was never asked for its announcement');
    assert.deepEqual(verdict, { outcome: 'not-carried', status: 'partial', failures: 0 });
  });

  it('F2: an announced id this network does not carry and no open round proposes makes the decline failed, naming the id', async () => {
    door.state.membersAnswer = { spaces: [FREE, OWN_NAME] };
    const { verdict, historyErrors } = await run();
    assert.deepEqual(verdict, { outcome: 'failed', status: 'failed', failures: SEEDED + 1 },
      'a member that carries the space under a name of its own declined it as not carried, and the decline was read as a skip: the space never syncs and nobody is told');
    assert.ok(historyErrors.some(e => /announced unknown space/i.test(e) && e.includes(OWN_NAME)),
      `the history does not say which announced space is unknown: ${JSON.stringify(historyErrors)}`);
  });

  it('F2 refined: an announced id an open round of this network proposes is not unknown', async () => {
    door.state.membersAnswer = { spaces: [FREE, OWN_NAME] };
    rig.persist((n) => { n.pendingRounds = [openAddition(OWN_NAME)]; });
    const { verdict } = await run();
    assert.deepEqual(verdict, { outcome: 'not-carried', status: 'partial', failures: 0 },
      'a member a vote ahead (it announces a space an open round proposes) had its decline turned into a failure');
  });

  it('I6: an announced id whose removal this network applied is not unknown', async () => {
    door.state.membersAnswer = { spaces: [FREE, OWN_NAME] };
    rig.persist((n) => { n.pendingRounds = [appliedRemoval(OWN_NAME)]; });
    const { verdict } = await run();
    assert.deepEqual(verdict, { outcome: 'not-carried', status: 'partial', failures: 0 },
      'a removal this network applied, still reaching the member, turned its declines into failures');
  });

  describe('F4: an announcement that did not arrive is never read as empty, nor as the member\'s', () => {
    const ABSENT = {
      'the member answers unknown_member': { body: { status: 'unknown_member' } },
      'the member answers a non-2xx': { status: 500 },
      'the self-record names another instanceId (its spaces hold an unknown id)': { instanceId: 'q1123-someone-else', spaces: [FREE, OWN_NAME] },
      'the body does not parse': { raw: '{"status":"ok","self":{"instanceId"' },
    };
    for (const [name, answer] of Object.entries(ABSENT)) {
      it(`${name}: the decline stays not-carried`, async () => {
        door.state.membersAnswer = answer;
        const { verdict } = await run();
        assert.ok(door.state.memberPosts.length > 0, 'control: the member was never asked for its announcement');
        assert.deepEqual(verdict, { outcome: 'not-carried', status: 'partial', failures: 0 },
          `an announcement that did not arrive (${name}) decided the decline`);
      });
    }
  });
});
