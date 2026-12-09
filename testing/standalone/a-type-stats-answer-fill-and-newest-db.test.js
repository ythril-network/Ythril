/**
 * The type statistics answer counts each field's fill exactly, names the newest and last changed record by identity, and says when a
 * bound bit (Q-1050, bundle-429).
 *
 * ## The rule
 *
 * `entityTypeStatsAnswer(spaceId, memberIds, typeName, opts)` (`server/src/spaces/entity-type-stats.ts`) answers, per member and never
 * summed, the entities stored under exactly `typeName`:
 *
 *  - `count`: the chosen records (a fork row, `forkOf` set, is neither counted nor named);
 *  - `fields`: the declared keys of the type first, then the keys the records use, each `{ name, declared, filled }`, where `filled`
 *    counts the records whose value is not null, '' or []. `' '`, 0, false and {} are filled. A key is read literally, so `dims.width`
 *    is that key and not the `width` inside `dims`, and `$price` is a key and not a field path;
 *  - `newest` / `lastChanged`: the record with the latest `createdAt` / `updatedAt`, ties to the lower `_id`;
 *  - `truncated`: null, or what bit. The fill pass reads at most floor(fillWork / keys) records and then says `fill: { scanned, of }`,
 *    while count, newest and lastChanged stay exact. The scan cap bites only past `scanCap` records (`.skip(cap).limit(1)`), and then
 *    the ends are `partial: true`;
 *  - a member whose schema the caller cannot read (`schemaReadable` false) lists no declared key nobody fills;
 *  - a pass the store stops at its `maxTimeMS` is refused as `503 type_stats_busy` (`typeStatsRefusal`, the answer both doors send), in
 *    our words: the store's own text never reaches a caller.
 *
 * The probe-sized limits are passed in (`fillWork`, `scanCap`), so each bound is crossed with a handful of records. The answer is held
 * in a stamp cache keyed by the member, type and field set: the calls below with different bounds on one unchanged space hold that the
 * bounds are part of what the cache tells apart.
 *
 * ## Seen red at 05fb57eb7
 *
 * Every case fails in the `before` hook: `server/dist/spaces/entity-type-stats.js` does not exist (ERR_MODULE_NOT_FOUND).
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), npm run build:server, then
 *      node --test testing/standalone/a-type-stats-answer-fill-and-newest-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openPushDoor, build } from './_push-door.mjs';

const skip = await mongoSkipReason();

const S1 = 'tstat-one';
const S2 = 'tstat-two';
const CAPS = 'tstat-caps';
/** A space only the busy case reads, so no earlier answer of it is held in the cache. */
const BUSY = 'tstat-busy';
const TYPE = 'Book';
const META = Object.freeze({ suppressEmbeddings: true });
const BOOK_SCHEMA = {
  typeSchemas: {
    entity: {
      [TYPE]: { propertySchemas: { title: { type: 'string' }, labels: {}, owner: { type: 'string' }, unusedKey: { type: 'string' } } },
    },
  },
};
const day = (d) => `2026-01-${String(d).padStart(2, '0')}T00:00:00.000Z`;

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

let door, entityTypeStatsAnswer, typeStatsRefusal;

const fieldMap = (member) => Object.fromEntries(member.fields.map(f => [f.name, { declared: f.declared, filled: f.filled }]));
const at = (end) => (end?.at == null ? null : new Date(end.at).toISOString());
const show = (v) => JSON.stringify(v).slice(0, 600);

async function only(spaceId, typeName = TYPE, opts) {
  const answer = await entityTypeStatsAnswer(spaceId, [spaceId], typeName, opts);
  assert.equal(answer.spaceId, spaceId, `the answer names another space: ${show(answer)}`);
  assert.equal(answer.members.length, 1, `one member asked, ${answer.members.length} answered: ${show(answer)}`);
  assert.equal(answer.members[0].spaceId, spaceId);
  return answer.members[0];
}

describe('the type statistics answer: exact fill, newest and last changed by identity, bounds said (Q-1050)', { skip }, () => {
  before(async () => {
    door = await openPushDoor({
      suite: 'q1050_type_stats',
      spaces: [
        { id: S1, label: S1, folders: [], meta: { ...META, ...BOOK_SCHEMA } },
        { id: S2, label: S2, folders: [], meta: META },
        { id: CAPS, label: CAPS, folders: [], meta: META },
        { id: BUSY, label: BUSY, folders: [], meta: META },
      ],
    });
    await door.coll(S1, 'entities').insertMany([...S1_BOOKS, ...S1_DECOYS]);
    await door.coll(S2, 'entities').insertMany(S2_BOOKS);
    await door.coll(CAPS, 'entities').insertMany(CAPS_BOOKS);
    await door.coll(BUSY, 'entities').insertMany(BUSY_BOOKS);
    ({ entityTypeStatsAnswer, typeStatsRefusal } = await import('../../server/dist/spaces/entity-type-stats.js'));
  });
  after(async () => { await door?.close(); });

  it('counts each field exactly: null, \'\' and [] unfilled; \' \', 0, false and {} filled; literal keys with . and $; no fork or other-type key', async () => {
    const m = await only(S1);
    assert.equal(m.type, TYPE);
    assert.equal(m.count, S1_BOOKS.length, `count ${m.count}: the fork row or the Paper was counted, or the record without properties was not`);
    assert.deepEqual(fieldMap(m), EXPECTED_FILL, `fields: ${show(m.fields)}`);
    assert.equal(m.scanned, S1_BOOKS.length, 'the fill pass read every record (nothing bit)');
    assert.equal(m.truncated, null, `nothing bit, so truncated is null: ${show(m.truncated)}`);
    assert.ok(Number.isInteger(m.fieldsSampled) && m.fieldsSampled >= S1_BOOKS.length, `fieldsSampled ${m.fieldsSampled}: the key sample does not cover the ${S1_BOOKS.length} records`);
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
    assert.equal(m.newest.partial, undefined, 'nothing bit, so the newest is not partial');
    assert.equal(m.lastChanged.partial, undefined, 'nothing bit, so the last changed is not partial');
  });

  it('answers two members apart, each its own count, fields and ends, never summed', async () => {
    const view = '@tstat-pair';
    const answer = await entityTypeStatsAnswer(view, [S1, S2], TYPE);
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
      { type: m.type, count: m.count, fields: m.fields, newest: m.newest, lastChanged: m.lastChanged, truncated: m.truncated },
      { type: 'NoSuchType', count: 0, fields: [], newest: null, lastChanged: null, truncated: null },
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
    assert.equal(m.newest.partial, undefined, 'the work cap leaves the ends exact');
  });

  it('the scan cap: cap-1 and cap answer exactly; cap+1 counts the cap, says truncated.scan and marks the ends partial', async () => {
    const under = await only(CAPS, TYPE, { scanCap: 6 });
    assert.equal(under.count, 5);
    assert.equal(under.truncated, null, `5 records under a cap of 6: ${show(under.truncated)}`);
    assert.deepEqual([under.newest?.id, under.lastChanged?.id], [`${CAPS}-c5`, `${CAPS}-c5`]);

    const met = await only(CAPS, TYPE, { scanCap: 5 });
    assert.equal(met.count, 5);
    assert.equal(met.truncated, null, `5 records at a cap of 5 is not past it: ${show(met.truncated)}`);
    assert.equal(met.newest?.partial, undefined);

    const over = await only(CAPS, TYPE, { scanCap: 4 });
    assert.equal(over.count, 4, `5 records past a cap of 4 count the cap: ${over.count}`);
    assert.equal(over.truncated?.scan, 'entities', `truncated: ${show(over.truncated)}`);
    assert.equal(over.truncated?.limit, 4);
    assert.equal(over.newest?.partial, true, `the newest of a truncated scan is partial: ${show(over.newest)}`);
    assert.equal(over.lastChanged?.partial, true, `the last changed of a truncated scan is partial: ${show(over.lastChanged)}`);
  });

  it('a member whose schema the caller cannot read lists only the filled keys', async () => {
    const asked = [];
    const m = await only(S1, TYPE, { schemaReadable: (mid) => { asked.push(mid); return false; } });
    assert.ok(asked.includes(S1), `schemaReadable was not asked about ${S1}: ${show(asked)}`);
    const expected = Object.fromEntries(Object.entries(EXPECTED_FILL).filter(([, v]) => v.filled > 0));
    assert.deepEqual(fieldMap(m), expected, `a declared key nobody fills was listed to a caller without schema read: ${show(m.fields)}`);
  });

  it('a pass over maxTimeMS is refused 503 type_stats_busy in our words, never the store\'s text', async () => {
    const err = await entityTypeStatsAnswer(BUSY, [BUSY], TYPE, { maxTimeMS: 1 }).then(
      (answer) => assert.fail(`30 000 records were read within 1 ms: ${show(answer)}`), (e) => e);
    const refusal = typeStatsRefusal(err);
    assert.ok(refusal, `the timeout is not answered as busy: ${err?.stack ?? err}`);
    assert.equal(refusal.status, 503);
    assert.equal(refusal.body.code, 'type_stats_busy');
    assert.equal(refusal.body.retryable, true);
    assert.doesNotMatch(JSON.stringify(refusal.body), /time limit|MaxTimeMS|operation exceeded/i, `the store's text reached the answer: ${show(refusal.body)}`);
    assert.equal(typeStatsRefusal(new Error('something else')), undefined, 'another failure is answered as busy');
  });
});
