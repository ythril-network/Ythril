/**
 * A chrono entry that stayed the entry when another copy of it was set aside is offered to the members again (Q-631).
 *
 * ## What it prevents
 *
 * Two members that keep two contents of one entry for good. Which of two copies at one version is the entry goes by their texts, alike on every
 * member, and a date from before 7.0 is another text once it is turned: the order can be the other way round. A member that was sent this entry
 * before that has read past it and kept its own copy. That copy arrives here now and loses, and nothing else would tell its sender.
 *
 * ## The rule
 *
 * - **A new position and nothing else.** Version, time of change and text stay, so a member that holds the entry already passes over it.
 * - **Before the copy is stored.** A page that failed in between is sent again, finds the copy not set aside yet, and asks again.
 * - **Only for a copy set aside now.** One that is here already moves nothing, so two members never go on answering each other.
 */
import { col, asFilter, asUpdate } from '../db/mongo.js';
import { writeInOneCommands } from '../db/one-command.js';
import { readStoredById } from '../db/read-by-id.js';
import { spaceCollection } from '../db/space-collection.js';
import { admitSpaceWrite } from '../spaces/space-write-gate.js';
import { arrivalRow, withLandingStamp } from './record-position-stream.js';

interface Row { _id: string; seq: number }

/** Give the stored entries `ids` a new position. One that a write has moved on meanwhile took its own. */
export async function offerAgain(spaceId: string, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  const collection = spaceCollection(spaceId, 'chrono');
  await admitSpaceWrite(spaceId, 'chrono', async () => {
    const rows = [...await readStoredById<Row>(collection, ids, { seq: 1 })].filter(([, row]) => typeof row.seq === 'number');
    await withLandingStamp(spaceId, rows.map(([, row]) => arrivalRow(row.seq)), patches => writeInOneCommands(rows.map(([_id, { seq }], i) => ({
      updateOne: { filter: asFilter<Row>({ _id, seq }), update: asUpdate<Row>({ $set: patches[i]! }) },
    })), (slice, { ordered }) => col<Row>(collection).bulkWrite(slice, { ordered }), { ordered: false }), 'sync.offer-again');
  });
}
