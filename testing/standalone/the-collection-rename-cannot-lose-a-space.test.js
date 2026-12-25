/**
 * Upgrading to 5.0 renames every `<space>_memories` collection, and cannot quietly lose one.
 *
 * ## Why this is the most dangerous change in the release
 *
 * The knowledge type `memory` became `fact`, and a collection is named after its type. An instance that
 * upgrades without the rename looks for `<space>_facts`, does not find it, creates an empty one, and
 * reports zero facts in a space holding thousands.
 *
 * **Nothing errors.** Reading a collection that does not exist returns an empty result, which is the same
 * shape as a space nobody has written to. So the failure mode is not an outage an operator can act on — it
 * is a silent, total, invisible data loss that looks like an empty space to every caller.
 *
 * ## What is asserted, and why each case is here
 *
 * The rename itself is exercised against a real MongoDB rather than mocked: `renameCollection` is the whole
 * mechanism, and a test that stubs it asserts that the code calls the function it obviously calls.
 *
 * The conflict case is the one worth the most: when BOTH names exist, merging them means deciding which
 * copy of a document wins, and a migration that guesses is how a repair becomes the incident. It must
 * refuse and say so.
 *
 * Run: node --test testing/standalone/the-collection-rename-cannot-lose-a-space.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';

const skip = await mongoSkipReason();

let renameMemoriesToFacts;
let getDb;

before(async () => {
  if (skip) return;
  await openTestMongo('rename-memories-to-facts');
  ({ renameMemoriesToFacts } = await import('../../server/dist/db/rename-memories-to-facts.js'));
  ({ getDb } = await import('../../server/dist/db/mongo.js'));
});

describe('the rename moves every space, and only the spaces', { skip }, () => {
  it('renames a populated collection and keeps every document', async () => {
    const db = getDb();
    await db.collection('rn1_memories').insertMany([{ _id: 'a', fact: 'one' }, { _id: 'b', fact: 'two' }]);

    const out = await renameMemoriesToFacts();
    assert.ok(out.renamed.includes('rn1_facts'), `expected rn1_facts in ${JSON.stringify(out)}`);

    const moved = await db.collection('rn1_facts').find({}).sort({ _id: 1 }).toArray();
    assert.deepEqual(moved.map(d => d._id), ['a', 'b'], 'the documents must arrive intact');
    const names = (await db.listCollections({}, { nameOnly: true }).toArray()).map(c => c.name);
    assert.ok(!names.includes('rn1_memories'), 'the old collection must be gone, not copied');
  });

  it('is idempotent — a second boot does nothing', async () => {
    const before2 = await renameMemoriesToFacts();
    assert.deepEqual(before2.renamed, [], 'a second run must rename nothing');
  });

  it('leaves collections that are not memories alone', async () => {
    const db = getDb();
    await db.collection('rn2_entities').insertOne({ _id: 'e' });
    await db.collection('rn2_chrono').insertOne({ _id: 'c' });
    await renameMemoriesToFacts();
    const names = (await db.listCollections({}, { nameOnly: true }).toArray()).map(c => c.name);
    assert.ok(names.includes('rn2_entities') && names.includes('rn2_chrono'),
      'only the _memories suffix moves — a rename that caught a neighbour would be worse than none');
  });
});

describe('a conflict is refused, never merged', { skip }, () => {
  it('reports both-exist rather than guessing which document wins', async () => {
    const db = getDb();
    await db.collection('rn3_memories').insertOne({ _id: 'old', fact: 'from the old collection' });
    await db.collection('rn3_facts').insertOne({ _id: 'new', fact: 'from the new one' });

    const out = await renameMemoriesToFacts();
    assert.ok(out.conflicts.includes('rn3_memories'),
      'a populated pair must be reported, because merging them is a decision this code cannot make');

    // And neither side was touched.
    assert.equal(await db.collection('rn3_memories').countDocuments(), 1);
    assert.equal(await db.collection('rn3_facts').countDocuments(), 1);
  });

  it('the line that names the pair sends the reader to the guide\'s steps, not into a merge that loses links', async () => {
    // Merged and started again, a fact's 4.x link list is cleared in a converted space. The step that keeps it is in the guide, so the line
    // names the page and the heading, and the heading stands there with that step.
    const db = getDb();
    await db.collection('rn5_memories').insertOne({ _id: 'old', fact: 'from the old collection' });
    await db.createCollection('rn5_facts');
    const { subscribeLogLines } = await import('../../server/dist/util/log.js');
    const lines = [];
    const unsubscribe = subscribeLogLines(l => lines.push(l));
    try { await renameMemoriesToFacts(); } finally { unsubscribe(); }
    const said = lines.filter(l => l.includes('rn5_memories'));
    assert.equal(said.length, 1, lines.join('\n'));
    assert.match(said[0], /rn5_facts/,'the line does not name both collections');
    assert.doesNotMatch(said[0], /Merge them and remove/, 'the line tells the reader to merge and says nothing of the links');
    const [, page, heading] = said[0].match(/(docs\/\S+\.md), "([^"]+)"/) ?? [];
    assert.ok(page, `the line names no page of the guide: ${said[0]}`);
    const section = readFileSync(new URL(`../../${page}`, import.meta.url), 'utf8').split(/^### /m).find(s => s.startsWith(heading));
    assert.ok(section, `${page} has no section "${heading}"`);
    // Each number is a place in the steps. The old collection goes last, so whoever stops before that can begin again.
    const order = [/^1\. .*ythril_counters/m, /positionsOwed: "carry"`, leave the server running/, /stop the server/, /\$merge/,
      /updateOne\(\{ _id: "<space>" \}, \[\s*\{ \$set: \{ positionsOwed: \{ \$cond: \[\{ \$eq: \["\$positionsOwed", "carry"\] \}, "carry", "repair"\] \} \} \},\s*\{ \$unset: "positionsReadyAt" \}\s*\], \{ upsert: true \}\)/,
      /remove its entry `"completeLinkage": true`/, /run `npm run links:convert`/, /\.drop\(\)/, /^5\. Start the server/m].map(step => section.search(step));
    assert.ok(order.every((at, i) => at > (i === 0 ? -1 : order[i - 1])),
      `a step is missing or out of order (let the first carry end, stop, copy, owe the positions, take the mark off or convert, drop, start): ${order.join(', ')}`);
    assert.match(section, /whenMatched: \[[^\]]*\$setUnion/, 'a fact that is in both collections does not take over the links of the older copy');
    assert.match(section, /before step 4 was done, begin again at step 1/, 'the section does not say what to do after a start in the middle of the steps');
  });

  it('but an EMPTY leftover is skipped quietly — there is nothing to lose', async () => {
    const db = getDb();
    await db.createCollection('rn4_memories');
    await db.collection('rn4_facts').insertOne({ _id: 'x' });

    const out = await renameMemoriesToFacts();
    assert.ok(out.skipped.includes('rn4_memories'), 'an empty source is not a conflict worth a warning');
    assert.ok(!out.conflicts.includes('rn4_memories'));
  });
});

after(async () => {
  if (skip) return;
  const db = getDb();
  for (const n of ['rn1_memories', 'rn1_facts', 'rn2_entities', 'rn2_chrono', 'rn3_memories', 'rn3_facts',
    'rn4_memories', 'rn4_facts', 'rn5_memories', 'rn5_facts', '_webhooks']) {
    await db.collection(n).drop().catch(() => {});
  }
  await closeTestMongo();
});

describe('a webhook subscribed to the old event name is rewritten, not left dead', { skip }, () => {
  /*
   * Subscriptions live in Mongo, not in the config file, which is why this rides with the collection
   * rename rather than with the config one. The failure is the same silent shape: a hook subscribed to
   * `memory.created` stays listed, stays enabled, and never delivers again, because nothing emits that
   * name any more. No error, no warning, no metric.
   */
  it('renames memory.* to fact.* on every subscription that carries one', async () => {
    const db = getDb();
    await db.collection('_webhooks').insertOne({
      _id: 'wh1', url: 'https://example.invalid/a', enabled: true,
      events: ['memory.created', 'entity.updated', 'memory.deleted'],
    });

    await renameMemoriesToFacts();

    const hook = await db.collection('_webhooks').findOne({ _id: 'wh1' });
    assert.deepEqual(hook.events, ['fact.created', 'entity.updated', 'fact.deleted'],
      'the renamed events must move and the untouched one must stay, in place');
  });

  it('does not end up with the new name twice when a hook carried both', async () => {
    const db = getDb();
    await db.collection('_webhooks').insertOne({
      _id: 'wh2', url: 'https://example.invalid/b', enabled: true,
      events: ['memory.updated', 'fact.updated'],
    });

    await renameMemoriesToFacts();

    const hook = await db.collection('_webhooks').findOne({ _id: 'wh2' });
    assert.deepEqual(hook.events, ['fact.updated'], 'a duplicate subscription is a double delivery');
  });

  it('leaves a subscription with no renamed event completely alone', async () => {
    const db = getDb();
    await db.collection('_webhooks').insertOne({
      _id: 'wh3', url: 'https://example.invalid/c', enabled: true, events: ['edge.created'],
    });
    await renameMemoriesToFacts();
    const hook = await db.collection('_webhooks').findOne({ _id: 'wh3' });
    assert.deepEqual(hook.events, ['edge.created']);
  });
});
