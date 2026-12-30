/**
 * A time limit that ends while file deletions are applied ends the files of that space, and not the cycle.
 *
 * ## The rule (`turnThrowIsOurs` in `sync/space-exchange.ts`)
 *
 *  1. A page of a member's file deletions is applied inside the time limit of a write, and removing the files counts in it. On a slow disk the limit can
 *     end although the database answers, so the spaces behind this one are exchanged in the same cycle.
 *  2. The deletions do not count as taken: no file of the space goes in that cycle, and the history names the space and this instance, also when it
 *     happens in every space. The next cycle asks for them again.
 *  3. A database that cannot be reached ends the cycle: no space behind this one is begun.
 *
 * Run: a Mongo the harness accepts, then node --test testing/standalone/a-slow-page-of-file-deletions-ends-its-space-not-the-cycle-db.test.js
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { MongoNetworkError } from 'mongodb';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { build } from './_push-door.mjs';
import { openPullDoor, PEER, PEER_AUTHOR } from './_pull-door.mjs';
import { failWrites, STORE_WRITE_METHODS } from './_write-faults.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();

const FIRST = 'slowdisk', BEHIND = 'nextspace';
const GONE = 'deleted-there.txt', NEW = 'new-there.txt';
const DELETED_AT = '2026-09-01T00:00:00.000Z';

describe('a slow page of file deletions ends its space, not the cycle', { skip }, () => {
  let door, StoreTimeout;
  before(async () => {
    door = await openPullDoor({ suite: 'slowpage', spaces: [FIRST, BEHIND], files: true, type: 'closed', direction: 'both' });
    ({ StoreTimeout } = await import('../../server/dist/db/write-timeout.js'));
  });
  after(async () => { await door?.close(); });
  /** In each space the member has a new file, and deleted one that is still here. */
  beforeEach(async () => {
    await door.reset();
    for (const space of [FIRST, BEHIND]) {
      door.seedPeerFile(space, NEW, 'made there');
      door.writeLocalFile(space, GONE, 'deleted there');
      await door.coll(space, 'files').insertOne(build.filemeta(space, GONE, 3, { author: PEER_AUTHOR, sizeBytes: 13 }));
      await door.seedPeerFileTombstones(space, [{ _id: `ft-${space}`, spaceId: door.peerSide(space), path: GONE, deletedAt: DELETED_AT, positionAt: DELETED_AT, issuer: PEER, rowSeq: 3 }]);
    }
  });

  /** A cycle in which removing a file of one of `spaces` ends with `error`. */
  async function cycleWith(error, spaces) {
    const methods = [...STORE_WRITE_METHODS, 'deleteOne', 'deleteMany'];
    const faults = failWrites(Object.getPrototypeOf(door.mongo.col('x')), methods);
    try {
      for (const m of methods) for (const space of spaces) faults.fail(m, `${space}_files`, error, { times: 100 });
      const cycle = await door.cycle();
      assert.ok(methods.some(m => faults.fired(m, `${spaces[0]}_files`) > 0), 'fixture: no write of the removal was reached');
      return cycle;
    } finally { faults.restore(); }
  }
  const arrived = () => [FIRST, BEHIND].filter(space => door.localFileExists(space, NEW));
  const listed = () => door.state.manifestRequests.length;

  /** The cycle counts as this instance's failure, and names exactly `spaces`. */
  function assertNamed({ out, history, historyErrors }, spaces) {
    const said = JSON.stringify(historyErrors);
    assert.deepEqual([door.memberOf(out)?.outcome, history], ['local-fault', 'failed'], `the cycle does not count this instance's failure: ${said}`);
    assert.deepEqual([FIRST, BEHIND].filter(space => historyErrors.some(e => e.includes(`'${space}'`))), spaces, `the history names other spaces: ${said}`);
  }
  async function assertTheNextCycleBringsAll() {
    await door.cycle();
    assert.deepEqual([arrived(), [FIRST, BEHIND].filter(space => door.localFileExists(space, GONE))], [[FIRST, BEHIND], []]);
  }

  it('the limit ends in one space: the space behind it is exchanged in the same cycle, and the first one counts as not done', async () => {
    const cycle = await cycleWith(new StoreTimeout('the write'), [FIRST]);
    assert.deepEqual(arrived(), [BEHIND], 'one slow page of deletions kept the spaces behind it from being exchanged, or files went past it');
    assertNamed(cycle, [FIRST]);
    await assertTheNextCycleBringsAll();
  });

  it('it ends in every space: none counts as done, each is named, and the next cycle brings all', async () => {
    const cycle = await cycleWith(new StoreTimeout('the write'), [FIRST, BEHIND]);
    assert.deepEqual([arrived(), listed()], [[], 0], 'files went past deletions that were not applied');
    assertNamed(cycle, [FIRST, BEHIND]);
    await assertTheNextCycleBringsAll();
  });

  it('the database cannot be reached: the cycle ends there, and the next one brings all', async () => {
    const cycle = await cycleWith(new MongoNetworkError('scripted: connection reset'), [FIRST]);
    assert.deepEqual([arrived(), door.state.fileTombstoneRequests.length], [[], 1], 'a space was begun although the database does not answer');
    assertNamed(cycle, [FIRST]);
    await assertTheNextCycleBringsAll();
  });
});
