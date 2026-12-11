/**
 * A record save does the work owed after its write (link rows, the embedding job) and answers only after it is queued, and the triple index
 * follows the write (bundle-378, Q-976 S3, contract rows 2, 3 and 4; restated for the change-stream follower, Q-961 S15).
 *
 * ## The rule
 *
 * At BSBM 1 000 a fact save took about 130 ms: `version` 15, `write` 12, `index` 84 (the triple index's follower, run after the write's
 * landing hold settles) and `after` 11 (the embedding job), one after the other. The follower and the work after the write both need only
 * the landed write, not each other, so the commit (`commitPlans`, every record door's and kind's one write path) started the work after
 * the write while the follower ran, and waited for both before it returned.
 *
 * ## The guarantee the cut must keep
 *
 * A save answers only after its write is confirmed and its work after the write is queued: when the door answers, the record is stored and its
 * embedding job was sent before the answer. On REST and on MCP. The index has the write once its follower has run after the answer: the follower
 * brings the index up to the commit (`followUntilReady`), whose applied time is then past the cluster time read before the save with the index ready,
 * and its record row holds the fact. Seen red on 85a219cc4 and after its rebase, on both doors, while the index held the fact: the applied position this
 * read before stands still when the stream's own wake applies a save before the spec's run does (`follow.ts`, the drift verify's mark).
 *
 * ## What changed with the change-stream follower (Q-961 S15)
 *
 * The index follows the store's change stream and a write's acknowledgement does not wait for its apply (the owner's decision), so the save no longer
 * runs the follower itself. The old guarantee "the index has the write when the door answers" and the old cost order "the embedding job before the
 * follower's end, the follower's end before the answer" stated the follower inside the save and are gone: they read `appliedPos` of the state at the
 * answer, which the follower moves later (seen at 91b9b324f: `the index has the write when the door answers (appliedPos 1796915862251999, record pos
 * 1796915862964000)`). The cost half has nothing to order any more: no follower is in the save's path to wait for. What they guarded is left: the work
 * after the write is queued before the answer, and the write reaches the index. A save that queued its job after it answered fails the first (`the
 * embedding job ... was queued after the door answered`), a follower that does not apply the saved fact fails the second (`the index holds the saved
 * fact`, or `followUntilReady` throws).
 *
 * ## Seen red
 *
 * On 17dce733e the embedding job is written after the follower released its lease.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/a-save-queues-its-work-while-the-index-follows-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openSparqlDoors, rdfMeta } from './_sparql-doors.mjs';
import { followUntilReady, landAll, entityDoc } from './_triple-index-read.mjs';
import { rebuildModule } from './_triple-index-rebuild.mjs';
import { mcpCallResult } from './_server-timing.mjs';
import { indexedStatements } from './_triple-index.mjs';

const skip = await mongoSkipReason();
const S = 'q976-save-beside';
const JSON_TYPE = { 'Content-Type': 'application/json' };

let d, writer;

/** The position of the first command of `commands` that `pred` accepts. */
const firstAt = (commands, pred) => commands.findIndex(pred);
/** The embedding job's write (an upsert on the space's job collection). */
const onEmbedJobs = c => /^(update|insert) /.test(c) && c.split(' ')[1] === `${S}_embed_jobs`;
/** The read this file sends the moment the door has answered: every command before it was sent before the answer. */
const MARKER = `${S}_answered`;
const onMarker = c => c === `find ${MARKER}`;

/** Mark the answer in the command log, then read what the store holds for the record: its position. */
async function heldAfterAnswer(collection, id) {
  await d.col(MARKER).findOne({});
  const rec = await d.col(`${S}_${collection}`).findOne({ _id: id });
  return { rec };
}

/** The record is stored when the door answers (read inside the save's window, so it adds no follower command to it). */
function assertStored({ rec }, what) {
  assert.ok(rec, `${what}: the record is stored when the door answers`);
}

/** The store's cluster time now: read before a save, every commit of the save is after it. */
async function clusterTime() {
  return (await import('../../server/dist/rdf/triple-index/commit-stream.js')).clusterTimeNow();
}

/**
 * The follower brings the index up to the save: ready, its applied time past the cluster time read before the save, and the fact's record row in it.
 * The change-stream follower's progress is its applied time (`appliedTs`); `appliedPos` moves only for the drift verify, when a run for "now" applies
 * changes itself, and stands still when the stream's own wake applied them first (`follow.ts`), so it is not what this reads.
 */
async function assertIndexed({ rec }, before, what) {
  const { timeOf } = await import('../../server/dist/rdf/triple-index/cluster-time.js');
  const state = await followUntilReady(d, S);
  assert.equal(state?.status, 'ready', `${what}: the index is ready once the follower ran: ${JSON.stringify(state)}`);
  assert.ok(state.appliedTs && timeOf(state.appliedTs) > before,
    `${what}: the index has the write once the follower ran (applied time ${state.appliedTs ? timeOf(state.appliedTs) : 'none'}, cluster time before the save ${before})`);
  assert.ok((await indexedStatements(d, S, 'fact', rec._id))?.length > 0, `${what}: the index holds the saved fact`);
}

/** The order the save's commands were sent in: its embedding job before the answer. */
function assertOrder(commands, what) {
  const job = firstAt(commands, onEmbedJobs);
  const answered = firstAt(commands, onMarker);
  assert.ok(job >= 0 && answered >= 0, `${what}: the save wrote an embed job and the answer was marked: ${commands.join('; ')}`);
  assert.ok(job < answered, `${what}: the embedding job (command ${job}) was queued after the door answered (command ${answered})`);
}

describe('a save queues its work while the index follows', { skip }, () => {
  before(async () => {
    // Embeddings on (the RDF doors suppress them by default): a save then owes an embedding job, the work after the write this file times.
    d = await openSparqlDoors({ suite: 'q976-save-beside', spaces: [{ id: S, meta: rdfMeta(S, { suppressEmbeddings: false }) }], monitorCommands: true });
    await (await import('../../server/dist/brain/links-conversion.js')).convertAndMarkSpaces([{ id: S }]);
    writer = await d.mint('q976-save-beside-writer', { [S]: d.row({ knowledge: 'write', files: 'read' }) });
    await landAll(d, S, [['entities', entityDoc(S, 'seed0', 'Seed zero', 'thing')]]);
    assert.equal((await (await rebuildModule()).rebuildTripleIndex(S)).outcome, 'built');
    await followUntilReady(d, S);
  });
  after(async () => { await d?.close(); });

  it('a REST fact save sends its embedding job before it answers, and the index has the fact once the follower ran', async () => {
    let r;
    let held;
    const before = await clusterTime();
    const commands = await d.door.commandsDuring(async () => {
      r = await d.sparqlRest(writer.key, 'POST', `/api/brain/spaces/${S}/facts`, { body: JSON.stringify({ fact: 'beside the follower', tags: [] }), headers: JSON_TYPE });
      assert.equal(r.status, 201, r.text.slice(0, 300));
      held = await heldAfterAnswer('facts', r.body._id);
      assertStored(held, 'REST save_fact');
    });
    assertOrder(commands, 'REST save_fact');
    await assertIndexed(held, before, 'REST save_fact');
  });

  it('an MCP fact save sends its embedding job before it answers, and the index has the fact once the follower ran', async () => {
    let result;
    let held;
    const before = await clusterTime();
    const commands = await d.door.commandsDuring(async () => {
      result = await mcpCallResult(d.server.url, writer.key, 'save_fact', { space: S, fact: 'beside the follower over mcp', checkDuplicates: false });
      assert.ok(result && !result.isError && !result.error, `save_fact failed: ${JSON.stringify(result).slice(0, 300)}`);
      const id = result.structuredContent?._id ?? JSON.parse(result.content?.[0]?.text ?? '{}')._id;
      assert.ok(id, `the answer names the record: ${JSON.stringify(result).slice(0, 300)}`);
      held = await heldAfterAnswer('facts', id);
      assertStored(held, 'MCP save_fact');
    });
    assertOrder(commands, 'MCP save_fact');
    await assertIndexed(held, before, 'MCP save_fact');
  });
});
