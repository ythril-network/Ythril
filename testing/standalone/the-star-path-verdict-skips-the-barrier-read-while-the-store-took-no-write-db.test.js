/**
 * The star path asks the store for its index verdict's barrier read only when the store may have taken a write since the verdict it holds,
 * and every write, this process's or one it cannot see, is in the next answer (Q-961, slice S7; `server/src/rdf/star/verdict-mirror.ts`).
 *
 * ## The rules
 *
 * 1. **No barrier read while nothing was written.** With the snapshot current, a repeated star query sends no command to the space's
 *    `rdf_state` (the verdict's one aggregate): the verdict held from the last query is still the index's. Asked five times in a row, at
 *    least four send none (a write the database makes on its own, between two asks, costs one barrier read and is no fault).
 * 2. **A state row changed behind the process's back is seen.** A second client of the same database (`openFixtureMongo`: a writer this
 *    process's write observer never hears) marks the state row `stale`, then raises its write counter: the next query is answered by the
 *    existing engine each time, with the rows the records hold.
 * 3. **A record written behind the process's back is in the next answer.** The second client inserts an entity above `appliedPos`: the
 *    next query's answer holds it.
 *
 * ## Seen red
 *
 * On e9cc78fe3 (no verdict held): rule 1 fails, every ask sends the barrier aggregate to `q961-mirror_rdf_state`. Rules 2 and 3 hold there:
 * they are the guarantee the held verdict must keep. Mutation (seen red): a held verdict reused without asking whether the store took a
 * write fails rules 2 and 3 (the star path answers from the snapshot, without the change).
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/the-star-path-verdict-skips-the-barrier-read-while-the-store-took-no-write-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason, openFixtureMongo } from './_mongo-harness.mjs';
import { openStarSpace, RDFS_LABEL } from './_star-evaluator.mjs';
import { entityDoc } from './_triple-index-read.mjs';
import { setStarPath, answeredByStar, untilSnapshotCurrent, answered, rowsOf } from './_star-path.mjs';

const skip = await mongoSkipReason();
const SUITE = 'q961-mirror';
const S = 'q961-mirror';
const ASKS = 5;
let sp, other;

const labelled = (name) => `SELECT ?s WHERE { ?s <${RDFS_LABEL}> "${name}" }`;
const ask = () => sp.d.sparqlPost(sp.readKey, S, labelled('nobody at all'));
const stateRow = () => other.col(`${S}_rdf_state`);

/** The commands to the space's state collection one ask sent, and the answer. */
async function barrierReadsOf(text) {
  let r;
  const commands = await sp.d.door.commandsDuring(async () => { r = await answered(sp.d, sp.readKey, S, text); });
  return { r, reads: commands.filter(c => c.endsWith(`${S}_rdf_state`)) };
}

describe('the star path verdict skips the barrier read while the store took no write', { skip }, () => {
  before(async () => {
    sp = await openStarSpace(SUITE, S, { monitorCommands: true });
    other = await openFixtureMongo(SUITE);
    setStarPath(sp.d, 'on');
  });
  after(async () => { await other?.close(); await sp?.d.close(); });

  it('a repeated star query sends no barrier read while nothing was written', async () => {
    await untilSnapshotCurrent(sp.d, S, ask);
    await answered(sp.d, sp.readKey, S, labelled('nobody at all'));
    const seen = [];
    for (let i = 0; i < ASKS; i++) {
      const { r, reads } = await barrierReadsOf(labelled('nobody at all'));
      assert.ok(answeredByStar(r), `the star path answers ask ${i}: ${r.headers['server-timing']}`);
      seen.push(reads.length);
    }
    assert.ok(seen.filter(n => n === 0).length >= ASKS - 1, `asks that sent a barrier read to ${S}_rdf_state, per ask: ${seen.join(', ')}`);
  });

  it('a state row changed behind the process\'s back is seen by the next query', async () => {
    const held = await untilSnapshotCurrent(sp.d, S, ask);
    await answered(sp.d, sp.readKey, S, labelled('nobody at all'));
    const name = 'Seen behind the back';
    const was = await stateRow().findOne({ _id: 'state' });
    const seed = sp.at('person-1');
    const seedName = rowsOf(await answered(sp.d, sp.readKey, S, `SELECT ?l WHERE { <${seed}> <${RDFS_LABEL}> ?l }`))[0]?.[0];
    assert.ok(seedName, 'the seed person has a label');
    try {
      await stateRow().updateOne({ _id: 'state' }, { $set: { status: 'stale' } });
      const stale = await answered(sp.d, sp.readKey, S, `SELECT ?l WHERE { <${seed}> <${RDFS_LABEL}> ?l }`);
      assert.equal(answeredByStar(stale), false, `a state row marked stale by another client is not answered from the snapshot: ${stale.headers['server-timing']}`);
      assert.deepEqual(rowsOf(stale), [[seedName]], 'the records answer');
    } finally { await stateRow().replaceOne({ _id: 'state' }, was); }

    await untilSnapshotCurrent(sp.d, S, ask);
    await answered(sp.d, sp.readKey, S, labelled('nobody at all'));
    await stateRow().updateOne({ _id: 'state' }, { $inc: { writes: 1 } });
    const behind = await answered(sp.d, sp.readKey, S, labelled(name));
    assert.equal(answeredByStar(behind), false, `a write counter raised by another client leaves the snapshot behind: ${behind.headers['server-timing']}`);
    assert.ok(held.seq < (await stateRow().findOne({ _id: 'state' })).writes, 'the counter moved past the snapshot');
  });

  it('a record written behind the process\'s back is in the next answer', async () => {
    await untilSnapshotCurrent(sp.d, S, ask);
    await answered(sp.d, sp.readKey, S, labelled('nobody at all'));
    const name = 'Landed behind the back';
    const { appliedPos } = await stateRow().findOne({ _id: 'state' });
    await other.col(`${S}_entities`).insertOne(entityDoc(S, 'q961-behind-1', name, 'thing', {}, { pos: appliedPos + 1 }));
    const r = await answered(sp.d, sp.readKey, S, labelled(name));
    assert.equal(rowsOf(r).length, 1, `the record another client wrote is in the answer: ${r.headers['server-timing']}`);
  });
});
