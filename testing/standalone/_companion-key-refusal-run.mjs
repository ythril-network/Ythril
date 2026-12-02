/**
 * The cases of one shard of "a companion key is refused alike on every door", and the fixture they share (Q-1037, bundle-392). A shard file
 * is one call and the declarations the runner must see in the file itself:
 *
 *     const shard = await refusalShard('rest', { suite: '<unique harness slug>' });
 *     before(shard.before); after(shard.after);
 *     for (const g of shard.groups) describe(g.title, { skip: shard.skip }, () => { for (const c of g.cases) it(c.title, c.run); });
 *
 * The cases come back as data, never declared here: node records a test against the file that calls `it`, so a helper that declared them
 * would put the shard's cases under the helper (`a-test-is-declared-where-it-runs.test.js`).
 *
 * ## What it prevents
 *
 * The whole test took 219 s because every case first rebuilt the fixture: `beforeEach` called `fresh()` for three modes, about 75 database
 * round trips, before 462 cases of which only a few write anything. The fixture is built once per mode in `before`. A case that WRITES must
 * not leave its state for the next one, so the 24 update-door "valid companions are stored" cases (they edit the seeded record) call
 * `fresh(mode)` first; a refused write stores nothing (each case asserts that), and a create door's record is found by its marker.
 *
 * Every marker and record id is keyed by the case's own name (`slugOf(bad.name)`), never by the row's code: two bad writes share
 * `unit_unknown`, and one id for two cases would let the second push read the first one's record as its own.
 *
 * The cases and their titles come from `refusalCases` (`_companion-key-refusal-cases.mjs`); the gate
 * `a-companion-key-refusal-shards-run-every-door-once.test.js` holds the shard files to every door, once.
 */
import assert from 'node:assert/strict';
import * as schema from '../../schema/dist/index.js';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { build } from './_push-door.mjs';
import { MODES, spaceOf, BUILDERS, MARKED, MARKED_TYPE, openCompanionKeyDoors } from './_companion-key-doors.mjs';
import { BAD, BUILDER_NAMES, slugOf, refusalCases } from './_companion-key-refusal-cases.mjs';

/** The sentence each bad write's row must carry, by the bad write's name: the schema package's own wording. */
const REASON = Object.freeze({
  'a bad tag': () => schema.readLanguageTag('english').sentence,
  'a companion of the wrong kind': () => schema.companionOf('weight@g', MARKED_TYPE).sentence,
  'a unit that does not convert': () => schema.ucumComparable('m', 'kg').sentence,
  // The converter's own sentence for a code no table reads, its suggestion included (bundle-389 review: no door sent `unit_unknown`).
  'a unit no table reads': () => schema.readUcum('kilo').sentence,
  'a unit that is not text': () => '5 is not a UCUM unit: a unit is written as text, such as g, kg or m.',
});
const GOOD = { label: 'Chair', 'label@de': 'Stuhl', weight: 300, 'weight@unit': 'g' };

/**
 * One shard's fixture hooks and cases. `suite` is the harness database slug, unique per file (`a-db-harness-name-is-unique`).
 * @returns `{ skip, before, after, groups: [{ title, cases: [{ title, run }] }] }`; `skip` is the harness's reason or false.
 */
export async function refusalShard(shard, { suite }) {
  assert.deepEqual(Object.keys(BUILDERS).sort(), [...BUILDER_NAMES].sort(), '`BUILDERS` and `BUILDER_NAMES` name different doors');
  assert.deepEqual(BAD.filter(b => !REASON[b.name]).map(b => b.name), [], 'a bad write has no sentence');
  const skip = await mongoSkipReason();
  const cases = refusalCases(shard);
  let d;

  const doorCases = cases.filter(k => k.kind === 'door').map(({ title, door: name, mode, bad }) => ({
    title,
    async run() {
      const door = BUILDERS[name];
      const marker = `${name}-${mode}-${slugOf(bad.name)}`;
      const a = await door.send(d, mode, bad.props, marker);
      assert.equal(a.refused, true, `${name} ${mode} stored ${JSON.stringify(bad.props)}: ${a.text.slice(0, 300)}`);
      const row = a.rows.find(r => r.field === bad.field);
      assert.ok(row, `${name} ${mode}: no row at ${bad.field}: ${JSON.stringify(a.rows).slice(0, 400)}`);
      assert.equal(row.code, bad.code);
      assert.equal(row.reason, REASON[bad.name]());
      assert.equal(await door.landed(d, mode, marker), null, `${name} ${mode} refused but wrote the record`);
    },
  }));
  const goodCases = cases.filter(k => k.kind === 'good').map(({ title, door: name, mode }) => ({
    title,
    async run() {
      const door = BUILDERS[name];
      // An update edits the one seeded record, so it starts from a record no earlier case wrote to.
      if (door.verb === 'update') await d.fresh(mode);
      const marker = `${name}-${mode}-good`;
      const a = await door.send(d, mode, GOOD, marker);
      assert.equal(a.refused, false, `${name} ${mode} refused valid companions: ${a.text.slice(0, 300)}`);
      assert.deepEqual(a.rows.filter(r => String(r.field).includes('@')), [], `${name} ${mode} flagged a valid companion`);
      const rec = await door.landed(d, mode, marker);
      assert.ok(rec, `${name} ${mode} did not write the record`);
      assert.equal(rec.properties['label@de'], 'Stuhl');
      assert.equal(rec.properties['weight@unit'], 'g');
    },
  }));
  const dryCases = cases.filter(k => k.kind === 'dry').map(({ title, mode, bad }) => ({
    title,
    async run() {
      const a = await d.mcp('schema_validate', { space: spaceOf(mode), sample: { kind: 'entity', record: { name: 'n', type: MARKED.entity, properties: bad.props } } });
      assert.equal(a.isError, false, a.text);
      assert.ok(JSON.stringify(a.body).includes(JSON.stringify(REASON[bad.name]()).slice(1, -1)), `${mode}: the dry run does not list "${REASON[bad.name]()}": ${JSON.stringify(a.body).slice(0, 400)}`);
    },
  }));
  const pushCases = cases.filter(k => k.kind === 'push').map(({ title, mode, bad }) => ({
    title,
    async run() {
      const space = spaceOf(mode);
      const id = `push-${mode}-${slugOf(bad.name)}`;
      const r = await d.door.push('/entities', build.entity(space, id, 5, { type: MARKED.entity, properties: bad.props }), { spaceId: space });
      assert.equal(r.code, 200, JSON.stringify(r.body));
      assert.ok(await d.door.coll(space, 'entities').findOne({ _id: id }), `${mode}: the push was not stored`);
      assert.ok(JSON.stringify(r.body).includes(JSON.stringify(REASON[bad.name]()).slice(1, -1)), `${mode}: the push answer does not carry "${REASON[bad.name]()}": ${JSON.stringify(r.body)}`);
    },
  }));

  // In `refusalCases`' order: each door's bad writes, then its valid companions, door after door.
  const byTitle = new Map([...doorCases, ...goodCases].map(c => [c.title, c]));
  const inOrder = cases.filter(k => k.kind === 'door' || k.kind === 'good').map(k => byTitle.get(k.title));
  const groups = [{ title: `every ${shard} write door refuses a broken companion in every mode, with the package's sentence`, cases: inOrder }];
  if (dryCases.length > 0) groups.push({ title: 'the dry run lists the rows, and a push stores the document and answers the same sentence', cases: [...dryCases, ...pushCases] });
  return {
    skip,
    before: async () => { if (!skip) { d = await openCompanionKeyDoors({ suite }); for (const mode of MODES) await d.fresh(mode); } },
    after: async () => { await d?.close(); },
    groups,
  };
}
