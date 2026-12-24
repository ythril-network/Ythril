/**
 * Several writes of one record at once, in random orders: what was accepted is what is stored (bundle-497, Q-1207 and Q-1208).
 *
 * ## The rule
 *
 * No write is lost and none is refused without need. Each run starts three writes of one record that do not contradict each other: each adds a
 * property of its own, removes one of its own, or both, and adds a tag where the kind joins tags; for links, each adds or removes a link of its
 * own. So the end is the same in every order, and it is known before the run.
 *
 *  - Safety: the record holds what every write said and nothing else.
 *  - Liveness: all three are accepted. A write can miss once for each other write that lands, so three writes never use up the tries.
 *    A rule that refuses everything fails here.
 *
 * The hand-placed orders are in `two-edits-of-one-record-both-keep-what-they-stored-db` and `one-link-write-touches-that-link-only-db`; this file
 * finds an order that nobody thought of.
 *
 * ## How an order is made
 *
 * Each database call of a write on the collection waits for zero to four other round trips before it is sent, and again after its answer, as
 * the seed says. No clock is used. The database adds an order of its own, so a seed gives the same delays and mostly, not always, the same
 * order: a failure therefore prints the calls as they came.
 *
 * ## Seen red
 *
 * On v6.5.10 (2b2362b1d): all 6 cases.
 *
 * Run: node --test testing/standalone/writes-of-one-record-in-any-order-all-stay-db.test.js  (a server build and the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { build, openPushDoor } from './_push-door.mjs';

const skip = await mongoSkipReason();
const S = 'b497-orders';
const SEEDS = 25;
const WRITERS = 3;
/** The driver calls of a write that are delayed; `find` is delayed at its `toArray`. */
const CALLS = ['findOne', 'updateOne', 'findOneAndUpdate', 'replaceOne', 'findOneAndReplace', 'insertOne', 'deleteOne', 'deleteMany', 'bulkWrite'];

/** Each kind: its collection, its row, the product's own edit, and whether its tags are joined (a fact's and an entry's are replaced, by contract). */
const KINDS = {
  entity: { part: 'entities', row: build.entity, module: 'brain/entities.js', update: 'updateEntityById', joinsTags: true },
  fact: { part: 'facts', row: build.fact, module: 'brain/fact.js', update: 'updateFact', joinsTags: false },
  chrono: { part: 'chrono', row: build.chrono, module: 'brain/chrono.js', update: 'updateChrono', joinsTags: false },
  edge: { part: 'edges', row: build.edge, module: 'brain/edges.js', update: 'updateEdgeById', joinsTags: true },
  file: { part: 'files', row: build.filemeta, module: 'files/file-meta.js', update: 'updateFileMeta', joinsTags: false },
};

function prng(seed) {
  let x = Math.imul(seed, 2654435761) >>> 0;
  return () => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return x / 2 ** 32; };
}

let door, links;
/** The write a call belongs to: `{ n, random, trace, collName }`. A call outside every write is sent at once. */
const writer = new AsyncLocalStorage();
let restore = () => {};

function delayCalls(proto) {
  const { find, findOne } = proto;
  const originals = Object.fromEntries(CALLS.map(m => [m, proto[m]]));
  const probe = door.coll(S, 'probe');
  const wait = async (random) => { for (let k = Math.floor(random() * 5); k > 0; k--) await findOne.call(probe, {}); };
  const delayed = async (method, send) => {
    const { n, random, trace } = writer.getStore();
    await wait(random);
    trace.push(`${n}:${method}`);
    try { return await send(); } finally { trace.push(`${n}:${method} answered`); await wait(random); }
  };
  const isOurs = (c) => writer.getStore()?.collName === c.collectionName;
  for (const m of CALLS) {
    proto[m] = function (...args) {
      return isOurs(this) ? delayed(m, () => originals[m].apply(this, args)) : originals[m].apply(this, args);
    };
  }
  proto.find = function (...args) {
    const cursor = find.apply(this, args);
    if (!isOurs(this)) return cursor;
    const { toArray } = cursor;
    cursor.toArray = () => delayed('find', () => toArray.call(cursor));
    return cursor;
  };
  return () => { Object.assign(proto, originals, { find }); };
}

/** Start `calls` together in the order of `seed`; every one has to be accepted. Answers the sentence that a later assertion adds to its message. */
async function together(seed, collName, calls) {
  const trace = [];
  const outcomes = await Promise.allSettled(calls.map((call, n) => writer.run({ n, random: prng(seed * WRITERS + n + 1), trace, collName }, call)));
  const orderText = `seed ${seed}; the calls: ${trace.join(', ')}`;
  assert.ok(calls.every((_, n) => trace.some(t => t.startsWith(`${n}:`))), `fixture: a write made no delayed call, so no order was made; ${orderText}`);
  outcomes.forEach((o, n) => assert.ok(o.value, `write ${n} was refused: ${o.reason?.stack ?? `answered ${o.value}`}; ${orderText}`));
  return orderText;
}

describe('several writes of one record at once all stay, in any order', { skip }, () => {
  before(async () => {
    door = await openPushDoor({ suite: 'b497_orders', spaces: [{ id: S, label: 'Orders', folders: [], meta: {} }] });
    for (const kind of Object.values(KINDS)) kind.edit = (await import(`../../server/dist/${kind.module}`))[kind.update];
    links = await import('../../server/dist/brain/links.js');
    restore = delayCalls(Object.getPrototypeOf(door.mongo.col('probe')));
  });
  after(async () => { restore(); await door?.close(); });

  for (const [kind, { part, row, joinsTags }] of Object.entries(KINDS)) {
    it(`edits of one ${kind}, ${SEEDS} orders`, async () => {
      for (let seed = 1; seed <= SEEDS; seed++) {
        const random = prng(seed);
        const id = kind === 'file' ? `notes/${randomUUID()}.md` : randomUUID();
        const properties = { old: 'kept', ...Object.fromEntries(Array.from({ length: WRITERS }, (_, n) => [`gone${n}`, true])) };
        await door.coll(S, part).insertOne(row(S, id, 5, { properties, ...(joinsTags ? { tags: ['old'] } : {}), pos: 5, posAtSeq: 5 }));

        const expected = { properties: { ...properties }, tags: ['old'] };
        const calls = Array.from({ length: WRITERS }, (_, n) => {
          const what = Math.floor(random() * 3);
          const updates = {};
          if (what !== 0) { updates.properties = { [`mine${n}`]: n }; expected.properties[`mine${n}`] = n; }
          if (joinsTags) { updates.tags = [`tag${n}`]; expected.tags.push(`tag${n}`); }
          if (what !== 1) delete expected.properties[`gone${n}`];
          return () => KINDS[kind].edit(S, id, updates, what !== 1 ? [`properties.gone${n}`] : undefined);
        });
        const order = await together(seed, `${S}_${part}`, calls);

        const stored = await door.coll(S, part).findOne({ _id: id });
        assert.deepEqual(stored.properties, expected.properties, `the record does not hold what was accepted; ${order}`);
        if (joinsTags) assert.deepEqual([...stored.tags].sort(), expected.tags.sort(), `the tags are not the accepted ones; ${order}`);
      }
    });
  }

  it(`links of one fact, added and removed, ${SEEDS} orders`, async () => {
    for (let seed = 1; seed <= SEEDS; seed++) {
      const random = prng(seed);
      const from = randomUUID();
      await door.coll(S, 'facts').insertOne(build.fact(S, from, 1));
      const targets = Array.from({ length: WRITERS + 1 }, () => randomUUID());
      await door.coll(S, 'entities').insertMany(targets.map(id => build.entity(S, id, 1)));
      const [untouched, ...own] = targets;
      const removes = own.map(() => random() < 0.5);
      for (const to of [untouched, ...own.filter((_, n) => removes[n])]) await links.addLink(S, from, 'fact', to, 'entity');

      const idOf = (to) => links.linkIdFor(from, 'fact', to, 'entity');
      const order = await together(seed, `${S}_links`, own.map((to, n) => () => (
        removes[n] ? links.removeLink(S, idOf(to)) : links.addLink(S, from, 'fact', to, 'entity'))));

      const stored = (await door.coll(S, 'links').find({ from }).toArray()).map(r => r.to).sort();
      assert.deepEqual(stored, [untouched, ...own.filter((_, n) => !removes[n])].sort(), `the links are not the accepted ones; ${order}`);
      const marks = await door.coll(S, 'tombstones').find({ _id: { $in: targets.map(idOf) } }).toArray();
      assert.deepEqual(marks.map(m => m._id).sort(), own.filter((_, n) => removes[n]).map(idOf).sort(),
        `a deletion mark stands for something else than a removed link; ${order}`);
    }
  });
});
