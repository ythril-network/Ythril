/**
 * The type statistics answer counts each field's fill exactly, names the newest and last changed record by identity, and says when a
 * bound bit (Q-1050, bundle-429).
 *
 * ## The rule
 *
 * `entityTypeStatsAnswer(spaceId, memberIds, typeName, rights, opts)` (`server/src/spaces/entity-type-stats.ts`) answers, per member and
 * never summed, the entities stored under exactly `typeName`:
 *
 *  - `count`: the chosen records (a fork row, `forkOf` set, is neither counted nor named);
 *  - `fields`: the declared keys of the type first, then the keys the records use, each `{ name, declared, filled }`, where `filled`
 *    counts the records whose value is not null, '' or []. `' '`, 0, false and {} are filled. A key is read literally, so `dims.width`
 *    is that key and not the `width` inside `dims`, and `$price` is a key and not a field path;
 *  - `newest` / `lastChanged`: the record with the latest `createdAt` / `updatedAt`, ties to the lower `_id`, each read from an index, so
 *    exact whatever the scan cap (no `partial` flag: it would never be true);
 *  - `truncated`: null, or what bit. The fill pass reads at most floor(fillWork / keys) records and then says `fill: { scanned, of }`,
 *    while count, newest and lastChanged stay exact. The scan cap bites only past `scanCap` records;
 *  - `scanned` never exceeds `count` and no `filled` exceeds `scanned` (the passes are not one snapshot); `fieldsSampled` is the number
 *    of records the key pass read, `min(keySample, count)`;
 *  - the answer takes the caller's `rights` and decides per member whether the schema is readable (`mayReadArea(rights, member,
 *    'schema')`; null rights read nothing): for a member whose schema the caller cannot read the fields come from the records alone, so
 *    no declared key nobody fills, no declared key beyond the key sample and no `declared` flag reaches the caller, and the held answer
 *    is kept per that decision;
 *  - a pass the store stops at its `maxTimeMS` is refused as `503 type_stats_busy` (`typeStatsRefusal`, the answer both doors send,
 *    with its `retryAfterSeconds`), in our words: the store's own text never reaches a caller, and the timeout is said once per window
 *    in the log;
 *  - the key pass and the fill pass share one deadline: the fill pass gets what is left of `maxTimeMS`, not a fresh one;
 *  - a hand-stored scalar `properties`, or a type or key named `__proto__` or `constructor`, is an answer and not a failure.
 *
 * The probe-sized limits are passed in (`fillWork`, `scanCap`, `keySample`, `fieldCap`), so each bound is crossed with a handful of
 * records. The answer is held in a stamp cache keyed by the member, type, bounds and schema decision: the calls below with different
 * bounds on one unchanged space hold that the bounds are part of what the cache tells apart.
 *
 * ## Seen red at 05fb57eb7
 *
 * Every case fails in the `before` hook: `server/dist/spaces/entity-type-stats.js` does not exist (ERR_MODULE_NOT_FOUND).
 *
 * ## Seen red at 16f295eff (fix round 2)
 *
 * The rights, `fieldsSampled`, `partial`, clamp, deadline, log, scalar `properties` and option cases; each first red line is in the
 * commit that fixed it. The `__proto__` and `constructor` case guards a claim the module already made.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), npm run build:server, then
 *      node --test testing/standalone/a-type-stats-answer-fill-and-newest-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openPushDoor, build } from './_push-door.mjs';
import { elapse } from '../_shared/sleep.mjs';

const skip = await mongoSkipReason();

const S1 = 'tstat-one';
const S2 = 'tstat-two';
const CAPS = 'tstat-caps';
/** A space only the busy case reads, so no earlier answer of it is held in the cache. */
const BUSY = 'tstat-busy';
/** A space whose declared key is filled only by a record past the key sample. */
const DECL = 'tstat-decl';
/** A space holding a hand-stored scalar `properties`. */
const SCALAR = 'tstat-scalar';
/** A space whose type and keys are named like members of Object.prototype. */
const PROTO = 'tstat-proto';
/** A space only the deadline and clamp cases read. */
const TIMING = 'tstat-timing';
const TYPE = 'Book';
const META = Object.freeze({ suppressEmbeddings: true });
const BOOK_SCHEMA = {
  typeSchemas: {
    entity: {
      [TYPE]: { propertySchemas: { title: { type: 'string' }, labels: {}, owner: { type: 'string' }, unusedKey: { type: 'string' } } },
    },
  },
};
const DECL_SCHEMA = { typeSchemas: { entity: { [TYPE]: { propertySchemas: { late: { type: 'string' }, never: { type: 'string' } } } } } };
const day = (d) => `2026-01-${String(d).padStart(2, '0')}T00:00:00.000Z`;

/** The rights of an instance administrator, and of a token reading knowledge (and, when `schema` is 'read', the schema) in one space. */
const ADMIN = Object.freeze({ instanceAdmin: true, createSpaces: false, floor: null, perSpace: {} });
const readerOf = (space, schema = 'none') => ({
  instanceAdmin: false, createSpaces: false, floor: null,
  perSpace: { [space]: { knowledge: 'read', files: 'none', schema, dataQuality: 'none', networks: 'none' } },
});

/** A Book entity of `space` with `properties` (`undefined`: the record has no `properties` key at all). */
function book(space, id, properties, created, updated, extra = {}) {
  const doc = build.entity(space, `${space}-${id}`, 0, { type: TYPE, createdAt: created, updatedAt: updated, ...extra });
  if (properties === undefined) delete doc.properties; else doc.properties = properties;
  return doc;
}

/**
 * S1's Book records, and what each key's fill must be:
 *  title 2 ('A', ' '; '' and null unfilled), labels 4 (['x'], {}, 0, false; [] unfilled), owner 1 (null twice unfilled),
 *  unusedKey 0 (declared, nobody fills it), extra 2 (0, false; undeclared), dims.width 1 (the literal key; b3's nested
 *  dims.width is not it), $price 1, dims 1.
 * b3 and b6 share the newest createdAt: the lower id (b3) is the newest. b4 is the last changed.
 */
const S1_BOOKS = [
  book(S1, 'b1', { title: 'A', labels: ['x'], owner: null, extra: 0, 'dims.width': '10', $price: 3 }, day(1), day(10)),
  book(S1, 'b2', { title: '', labels: [], owner: null, extra: false }, day(2), day(2)),
  book(S1, 'b3', { title: null, labels: {}, owner: 'o', dims: { width: 5 } }, day(5), day(5)),
  book(S1, 'b4', { title: ' ', labels: 0 }, day(3), day(20)),
  book(S1, 'b5', { labels: false }, day(4), day(4)),
  book(S1, 'b6', undefined, day(5), day(5)),
];
const EXPECTED_FILL = {
  title: { declared: true, filled: 2 },
  labels: { declared: true, filled: 4 },
  owner: { declared: true, filled: 1 },
  unusedKey: { declared: true, filled: 0 },
  extra: { declared: false, filled: 2 },
  'dims.width': { declared: false, filled: 1 },
  $price: { declared: false, filled: 1 },
  dims: { declared: false, filled: 1 },
};
/** Rows that must never reach S1's Book answer: a fork row of b1 and a Paper, both newer than every Book, each with a key of its own. */
const S1_DECOYS = [
  book(S1, 'fork-of-b1', { title: 'fork', owner: 'fork', unusedKey: 'fork', forkOnly: 'x' }, '2026-02-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z', { forkOf: `${S1}-b1` }),
  build.entity(S1, `${S1}-paper`, 0, { type: 'Paper', properties: { title: 'p', paperOnly: 'x' }, createdAt: '2026-03-01T00:00:00.000Z', updatedAt: '2026-03-01T00:00:00.000Z' }),
];
const S2_BOOKS = [book(S2, 'z1', { title: 'z' }, day(7), day(7)), book(S2, 'z2', { title: 'zz' }, day(8), day(8))];
/** Five records for the scan cap: crossed at cap 4, met at 5, under at 6. */
const CAPS_BOOKS = [1, 2, 3, 4, 5].map(i => book(CAPS, `c${i}`, { title: `t${i}` }, day(i), day(i)));
/** Enough records that a pass over them outlasts a 1 ms `maxTimeMS`. */
const BUSY_BOOKS = Array.from({ length: 30_000 }, (_, i) => book(BUSY, `k${i}`, { title: `t${i}`, n: i }, day(1 + (i % 28)), day(1 + (i % 28))));
/** `late` is declared and filled only by the second record, which a key sample of one does not read; `never` is declared and nobody fills it. */
const DECL_BOOKS = [book(DECL, 'd1', { a: 1 }, day(1), day(1)), book(DECL, 'd2', { a: 2, late: 'x' }, day(2), day(2))];
const SCALAR_BOOKS = [book(SCALAR, 's1', 'a scalar', day(1), day(1)), book(SCALAR, 's2', { a: 1 }, day(2), day(2))];
/** Property keys named like the members of Object.prototype (`JSON.parse` makes `__proto__` an own key), on a type named like one. */
const PROTO_TYPE = 'constructor';
const PROTO_BOOKS = [
  build.entity(PROTO, `${PROTO}-p1`, 0, { type: PROTO_TYPE, createdAt: day(1), updatedAt: day(1), properties: JSON.parse('{"__proto__":"p","constructor":"c","toString":"t"}') }),
  build.entity(PROTO, `${PROTO}-p2`, 0, { type: PROTO_TYPE, createdAt: day(2), updatedAt: day(2), properties: JSON.parse('{"__proto__":"q"}') }),
];
const TIMING_BOOKS = [1, 2, 3].map(i => book(TIMING, `m${i}`, { title: `t${i}` }, day(i), day(i)));

let door, entityTypeStatsAnswer, typeStatsRefusal, subscribeLogLines, Collection;

const fieldMap = (member) => Object.fromEntries(member.fields.map(f => [f.name, { declared: f.declared, filled: f.filled }]));
const at = (end) => (end?.at == null ? null : new Date(end.at).toISOString());
const show = (v) => JSON.stringify(v).slice(0, 600);

async function only(spaceId, typeName = TYPE, opts, rights = ADMIN) {
  const answer = await entityTypeStatsAnswer(spaceId, [spaceId], typeName, rights, opts);
  assert.equal(answer.spaceId, spaceId, `the answer names another space: ${show(answer)}`);
  assert.equal(answer.members.length, 1, `one member asked, ${answer.members.length} answered: ${show(answer)}`);
  assert.equal(answer.members[0].spaceId, spaceId);
  return answer.members[0];
}

/**
 * Wrap every `aggregate` of `space`'s entities: `before(pipeline, options)` may delay it, `after(pipeline, rows)` may replace its rows.
 * Returns the calls seen and a restore.
 */
function spyAggregate(space, { before, after: afterRows } = {}) {
  const original = Collection.prototype.aggregate;
  const calls = [];
  Collection.prototype.aggregate = function spied(pipeline, options, ...rest) {
    const cursor = original.call(this, pipeline, options, ...rest);
    if (this.collectionName !== `${space}_entities`) return cursor;
    const call = { pipeline, maxTimeMS: options?.maxTimeMS };
    calls.push(call);
    const toArray = cursor.toArray.bind(cursor);
    cursor.toArray = async () => {
      if (before) await before(pipeline, options);
      const rows = await toArray();
      return afterRows ? afterRows(pipeline, rows) : rows;
    };
    return cursor;
  };
  return { calls, restore: () => { Collection.prototype.aggregate = original; } };
}
const isFillPass = (pipeline) => JSON.stringify(pipeline).includes('"seen"');

describe('the type statistics answer: exact fill, newest and last changed by identity, bounds said (Q-1050)', { skip }, () => {
  before(async () => {
    door = await openPushDoor({
      suite: 'q1050_type_stats',
      spaces: [
        { id: S1, label: S1, folders: [], meta: { ...META, ...BOOK_SCHEMA } },
        { id: S2, label: S2, folders: [], meta: META },
        { id: CAPS, label: CAPS, folders: [], meta: META },
        { id: BUSY, label: BUSY, folders: [], meta: META },
        { id: DECL, label: DECL, folders: [], meta: { ...META, ...DECL_SCHEMA } },
        { id: SCALAR, label: SCALAR, folders: [], meta: META },
        { id: PROTO, label: PROTO, folders: [], meta: META },
        { id: TIMING, label: TIMING, folders: [], meta: META },
      ],
    });
    await door.coll(S1, 'entities').insertMany([...S1_BOOKS, ...S1_DECOYS]);
    await door.coll(S2, 'entities').insertMany(S2_BOOKS);
    await door.coll(CAPS, 'entities').insertMany(CAPS_BOOKS);
    await door.coll(BUSY, 'entities').insertMany(BUSY_BOOKS);
    await door.coll(DECL, 'entities').insertMany(DECL_BOOKS);
    await door.coll(SCALAR, 'entities').insertMany(SCALAR_BOOKS);
    await door.coll(PROTO, 'entities').insertMany(PROTO_BOOKS);
    await door.coll(TIMING, 'entities').insertMany(TIMING_BOOKS);
    ({ entityTypeStatsAnswer, typeStatsRefusal } = await import('../../server/dist/spaces/entity-type-stats.js'));
    ({ subscribeLogLines } = await import('../../server/dist/util/log.js'));
    ({ Collection } = createRequire(new URL('../../server/dist/app.js', import.meta.url))('mongodb'));
  });
  after(async () => { await door?.close(); });

  it('counts each field exactly: null, \'\' and [] unfilled; \' \', 0, false and {} filled; literal keys with . and $; no fork or other-type key', async () => {
    const m = await only(S1);
    assert.equal(m.type, TYPE);
    assert.equal(m.count, S1_BOOKS.length, `count ${m.count}: the fork row or the Paper was counted, or the record without properties was not`);
    assert.deepEqual(fieldMap(m), EXPECTED_FILL, `fields: ${show(m.fields)}`);
    assert.equal(m.scanned, S1_BOOKS.length, 'the fill pass read every record (nothing bit)');
    assert.equal(m.truncated, null, `nothing bit, so truncated is null: ${show(m.truncated)}`);
    assert.equal(m.fieldsSampled, S1_BOOKS.length, `fieldsSampled ${m.fieldsSampled}: it is the records the key pass read, ${S1_BOOKS.length} here, not the sample's size`);
  });

  it('lists the declared keys before the keys the records use', async () => {
    const m = await only(S1);
    const firstUndeclared = m.fields.findIndex(f => !f.declared);
    const lastDeclared = m.fields.map(f => f.declared).lastIndexOf(true);
    assert.ok(firstUndeclared > lastDeclared, `a used key is listed among the declared ones: ${m.fields.map(f => f.name).join(', ')}`);
  });

  it('names the newest and the last changed record by id, ties to the lower id, never the fork row or another type', async () => {
    const m = await only(S1);
    assert.equal(m.newest?.id, `${S1}-b3`, `newest: ${show(m.newest)}`);
    assert.equal(m.newest.name, `Entity ${S1}-b3`);
    assert.equal(at(m.newest), day(5));
    assert.equal(m.lastChanged?.id, `${S1}-b4`, `lastChanged: ${show(m.lastChanged)}`);
    assert.equal(at(m.lastChanged), day(20));
    assert.equal('partial' in m.newest, false, 'an end carries no partial flag: it is exact');
    assert.equal('partial' in m.lastChanged, false, 'an end carries no partial flag: it is exact');
  });

  it('answers two members apart, each its own count, fields and ends, never summed', async () => {
    const view = '@tstat-pair';
    const answer = await entityTypeStatsAnswer(view, [S1, S2], TYPE, ADMIN);
    assert.equal(answer.spaceId, view);
    assert.deepEqual(answer.members.map(x => x.spaceId), [S1, S2], `members: ${show(answer.members)}`);
    const [one, two] = answer.members;
    assert.deepEqual([one.count, two.count], [S1_BOOKS.length, S2_BOOKS.length], 'the members were summed or swapped');
    assert.deepEqual(fieldMap(two), { title: { declared: false, filled: 2 } }, `S2 has no schema; its fields: ${show(two.fields)}`);
    assert.deepEqual(fieldMap(one), EXPECTED_FILL, 'S1 answered beside S2 is S1 answered alone');
    assert.deepEqual([one.newest?.id, two.newest?.id], [`${S1}-b3`, `${S2}-z2`], 'each member names its own newest');
  });

  it('an unknown type answers count 0, no fields and null ends', async () => {
    const m = await only(S1, 'NoSuchType');
    assert.deepEqual(
      { type: m.type, count: m.count, fields: m.fields, newest: m.newest, lastChanged: m.lastChanged, truncated: m.truncated, fieldsSampled: m.fieldsSampled },
      { type: 'NoSuchType', count: 0, fields: [], newest: null, lastChanged: null, truncated: null, fieldsSampled: 0 },
    );
  });

  it('the work cap: past floor(fillWork / keys) records the fill says { scanned, of }, while count and the ends stay exact', async () => {
    const keys = Object.keys(EXPECTED_FILL).length;
    const fillWork = keys * 4;
    const m = await only(S1, TYPE, { fillWork });
    assert.equal(m.fields.length, keys, `the field set changed under the work cap: ${show(m.fields)}`);
    assert.deepEqual(m.truncated?.fill, { scanned: 4, of: S1_BOOKS.length }, `truncated: ${show(m.truncated)}`);
    assert.equal(m.scanned, 4);
    for (const f of m.fields) assert.ok(f.filled <= 4, `${f.name} counts ${f.filled} filled out of 4 records read`);
    assert.equal(m.count, S1_BOOKS.length, 'the count is the whole type, not the records the fill pass read');
    assert.deepEqual([m.newest?.id, m.lastChanged?.id], [`${S1}-b3`, `${S1}-b4`], 'the ends come from the whole type');
  });

  it('the scan cap: cap-1 and cap answer exactly; cap+1 counts the cap and says truncated.scan, the ends staying exact and flag-free', async () => {
    const under = await only(CAPS, TYPE, { scanCap: 6 });
    assert.equal(under.count, 5);
    assert.equal(under.truncated, null, `5 records under a cap of 6: ${show(under.truncated)}`);
    assert.deepEqual([under.newest?.id, under.lastChanged?.id], [`${CAPS}-c5`, `${CAPS}-c5`]);

    const met = await only(CAPS, TYPE, { scanCap: 5 });
    assert.equal(met.count, 5);
    assert.equal(met.truncated, null, `5 records at a cap of 5 is not past it: ${show(met.truncated)}`);

    const over = await only(CAPS, TYPE, { scanCap: 4 });
    assert.equal(over.count, 4, `5 records past a cap of 4 count the cap: ${over.count}`);
    assert.equal(over.truncated?.scan, 'entities', `truncated: ${show(over.truncated)}`);
    assert.equal(over.truncated?.limit, 4);
    assert.deepEqual([over.newest?.id, over.lastChanged?.id], [`${CAPS}-c5`, `${CAPS}-c5`], 'the ends come from an index and ignore the cap');
    for (const [name, end] of [['newest', over.newest], ['lastChanged', over.lastChanged]]) {
      assert.equal('partial' in end, false, `the ${name} of a truncated scan carries a partial flag that no end can make true: ${show(end)}`);
    }
  });

  it('a caller who may not read a member\'s schema is told nothing the schema alone says, and the held answer keeps the two apart', async () => {
    const reads = readerOf(DECL, 'read');
    const blind = readerOf(DECL, 'none');
    const sample = { keySample: 1 };
    const fieldsOf = async (rights) => (await only(DECL, TYPE, sample, rights)).fields;

    const first = await fieldsOf(blind);
    assert.deepEqual(first.map(f => f.name), ['a'], `a declared key (late, never) reached a caller without schema read: ${show(first)}`);
    assert.ok(first.every(f => !('declared' in f)), `the declared flag reached a caller without schema read: ${show(first)}`);
    assert.deepEqual(first.map(f => f.filled), [2]);

    const seen = await fieldsOf(reads);
    assert.deepEqual(seen.map(f => [f.name, f.declared, f.filled]), [['late', true, 1], ['never', true, 0], ['a', false, 2]],
      `the caller who reads the schema sees its declared keys first: ${show(seen)}`);
    assert.deepEqual((await fieldsOf(ADMIN)).map(f => f.name), ['late', 'never', 'a'], 'an administrator reads every schema');

    const again = await fieldsOf(blind);
    assert.deepEqual(again, first, `the answer held for the caller who reads the schema was sent to the one who cannot: ${show(again)}`);

    for (const rights of [null, undefined]) {
      const none = (await entityTypeStatsAnswer(DECL, [DECL], TYPE, rights, sample)).members[0];
      assert.deepEqual(none.fields.map(f => f.name), ['a'], `rights ${rights} read the schema: ${show(none.fields)}`);
      assert.ok(none.fields.every(f => !('declared' in f)));
    }
    const m = await only(DECL, TYPE, sample, blind);
    assert.deepEqual([m.scanned, m.count], [2, 2], `scanned and count for the caller without schema read: ${show(m)}`);
  });

  it('keySample and fieldCap are options: a key beyond the sample is not listed, and fields past the cap say truncated.fields', async () => {
    const sampled = await only(S1, TYPE, { keySample: 1 });
    assert.equal(sampled.fieldsSampled, 1, `fieldsSampled counts the records read: ${show(sampled)}`);
    assert.ok(!sampled.fields.some(f => f.name === 'dims'), `dims is used by the third record only, past a sample of one: ${show(sampled.fields)}`);
    assert.ok(sampled.fields.some(f => f.name === 'extra'), 'extra is used by the first record');

    const capped = await only(S1, TYPE, { fieldCap: 3 });
    assert.deepEqual(capped.fields.map(f => f.name), ['title', 'labels', 'owner'], `the cap keeps the declared keys first: ${show(capped.fields)}`);
    assert.equal(capped.truncated?.fields, 3, `truncated: ${show(capped.truncated)}`);
    assert.equal(capped.count, S1_BOOKS.length);
  });

  it('a type or a key named __proto__ or constructor is read as itself, and nothing else', async () => {
    const own = await only(PROTO, PROTO_TYPE);
    assert.equal(own.count, 2, `the type named constructor: ${show(own)}`);
    assert.deepEqual(own.fields.map(f => [f.name, f.declared, f.filled]).sort(), [['__proto__', false, 2], ['constructor', false, 1], ['toString', false, 1]],
      `the keys named like Object.prototype members: ${show(own.fields)}`);
    for (const name of ['__proto__', 'toString', 'hasOwnProperty']) {
      const none = await only(S1, name);
      assert.deepEqual([none.count, none.fields], [0, []], `a type named ${name} is an unknown type: ${show(none)}`);
    }
  });

  it('a hand-stored scalar properties is an answer, not a failure: the record reads every key as unfilled', async () => {
    const m = await only(SCALAR);
    assert.equal(m.count, 2);
    assert.deepEqual(fieldMap(m), { a: { declared: false, filled: 1 } }, `fields: ${show(m.fields)}`);
    assert.equal(m.scanned, 2);
  });

  it('scanned never exceeds count and no filled exceeds scanned when a write lands between the passes', async () => {
    // The passes are not one snapshot: a record written after the count and before the fill is read by the fill only. Doctored here: the
    // fill pass reports seven records more than the count saw, and every key filled in all of them.
    const spy = spyAggregate(TIMING, {
      after: (pipeline, rows) => (isFillPass(pipeline) ? rows.map(r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, k === '_id' ? v : v + 7]))) : rows),
    });
    let m;
    try { m = await only(TIMING, TYPE, { fillWork: 1_000 }); } finally { spy.restore(); }
    assert.equal(m.count, TIMING_BOOKS.length);
    assert.equal(m.scanned, m.count, `scanned ${m.scanned} is past the count ${m.count}`);
    assert.equal(m.truncated, null, `nothing bit: ${show(m.truncated)}`);
    for (const f of m.fields) assert.ok(f.filled <= m.scanned, `${f.name} is filled in ${f.filled} of ${m.scanned} records read`);
  });

  it('the key pass and the fill pass share one deadline: the fill pass gets what the key pass left of maxTimeMS', async () => {
    const maxTimeMS = 3000;
    const spy = spyAggregate(TIMING, { before: (pipeline) => (isFillPass(pipeline) ? undefined : elapse(80, 'simulated latency: the key pass takes 80 ms of the deadline, which the fill pass must not be given again')) });
    try { await only(TIMING, TYPE, { maxTimeMS, fillWork: 999 }); } finally { spy.restore(); }
    const fill = spy.calls.find(c => isFillPass(c.pipeline));
    const keys = spy.calls.find(c => !isFillPass(c.pipeline));
    assert.ok(fill && keys, `the spy did not see both passes: ${spy.calls.length} calls`);
    assert.equal(keys.maxTimeMS, maxTimeMS, 'the key pass has the whole deadline');
    assert.ok(fill.maxTimeMS <= maxTimeMS - 70, `the fill pass was given ${fill.maxTimeMS} ms after the key pass used 80 of ${maxTimeMS}: the worst case is two deadlines, not one`);
    assert.ok(fill.maxTimeMS > 0);
  });

  it('a timed-out pass is said in the log, with the space, the type and the bound, once per window', async () => {
    const lines = [];
    const off = subscribeLogLines(l => lines.push(l));
    try {
      for (let i = 0; i < 2; i++) {
        await entityTypeStatsAnswer(BUSY, [BUSY], TYPE, ADMIN, { maxTimeMS: 1 }).then(
          (answer) => assert.fail(`30 000 records were read within 1 ms: ${show(answer)}`), () => undefined);
      }
    } finally { off(); }
    const said = lines.filter(l => l.includes('WARN') && l.includes(BUSY));
    assert.ok(said.length > 0, `a timed-out pass left no line in the log: ${show(lines.slice(-5))}`);
    assert.ok(said.every(l => l.includes(TYPE) && /maxTimeMS/.test(l)), `a line does not name the type and the bound: ${show(said)}`);
    assert.equal(new Set(said).size, said.length, `a repeated timeout was said again within the window: ${show(said)}`);
  });

  it('a pass over maxTimeMS is refused 503 type_stats_busy in our words, with a wait, never the store\'s text', async () => {
    const err = await entityTypeStatsAnswer(BUSY, [BUSY], TYPE, ADMIN, { maxTimeMS: 1 }).then(
      (answer) => assert.fail(`30 000 records were read within 1 ms: ${show(answer)}`), (e) => e);
    const refusal = typeStatsRefusal(err);
    assert.ok(refusal, `the timeout is not answered as busy: ${err?.stack ?? err}`);
    assert.equal(refusal.status, 503);
    assert.equal(refusal.body.code, 'type_stats_busy');
    assert.equal(refusal.body.retryable, true);
    assert.ok(Number.isInteger(refusal.retryAfterSeconds) && refusal.retryAfterSeconds > 0, `the refusal names no wait: ${show(refusal)}`);
    assert.doesNotMatch(JSON.stringify(refusal.body), /time limit|MaxTimeMS|operation exceeded/i, `the store's text reached the answer: ${show(refusal.body)}`);
    assert.equal(typeStatsRefusal(new Error('something else')), undefined, 'another failure is answered as busy');
  });
});
