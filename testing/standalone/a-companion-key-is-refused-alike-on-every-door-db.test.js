/**
 * A companion key that breaks the naming rule is refused alike on every write door, in every validation mode (Q-993, plan D-92).
 *
 * ## The rule
 *
 * On every door that stores a typed record's properties (REST create and update, the MCP save and update tools, REST bulk and `save_bulk`,
 * for each of the four kinds), a write naming `label@english` (a bad tag), `weight@g` (a companion of the wrong kind) or `weight@unit: "m"`
 * (a unit that does not convert to kg) is refused in `strict`, `warn` and `off` alike, nothing is stored, and the refusal's row carries the
 * code and the schema package's own sentence, byte for byte. A valid companion (`label@de`, `weight@unit: "g"`) is stored in every mode,
 * a strict space included (it was an undeclared key there). The schema dry run lists the same rows; a peer's push of the same document
 * is stored, never refused, and its answer row carries the same sentence, in all three modes.
 *
 * Seen red on the base: the base judges a companion as an undeclared key (strict refuses the valid ones; off and warn store the bad ones).
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/a-companion-key-is-refused-alike-on-every-door-db.test.js   (needs a prior build of schema/ and server/)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import * as schema from '../../schema/dist/index.js';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { build } from './_push-door.mjs';
import { MODES, spaceOf, BUILDERS, MARKED, MARKED_TYPE, openCompanionKeyDoors } from './_companion-key-doors.mjs';

const skip = await mongoSkipReason();

/** Each bad write, with the code and the package's sentence its row must carry. */
const BAD = [
  { name: 'a bad tag', props: { 'label@english': 'Chair' }, field: 'properties.label@english', code: 'language_tag_invalid', reason: () => schema.readLanguageTag('english').sentence },
  { name: 'a companion of the wrong kind', props: { 'weight@g': 1 }, field: 'properties.weight@g', code: 'companion_kind_mismatch', reason: () => schema.companionOf('weight@g', MARKED_TYPE).sentence },
  { name: 'a unit that does not convert', props: { weight: 1, 'weight@unit': 'm' }, field: 'properties.weight@unit', code: 'unit_not_convertible', reason: () => schema.ucumComparable('m', 'kg').sentence },
  // The converter's own sentence for a code no table reads, its suggestion included (bundle-389 review: no door sent `unit_unknown`).
  { name: 'a unit no table reads', props: { weight: 1, 'weight@unit': 'kilo' }, field: 'properties.weight@unit', code: 'unit_unknown', reason: () => schema.readUcum('kilo').sentence },
  { name: 'a unit that is not text', props: { weight: 1, 'weight@unit': 5 }, field: 'properties.weight@unit', code: 'unit_unknown', reason: () => '5 is not a UCUM unit: a unit is written as text, such as g, kg or m.' },
];
const GOOD = { label: 'Chair', 'label@de': 'Stuhl', weight: 300, 'weight@unit': 'g' };

let d;
before(async () => { if (!skip) d = await openCompanionKeyDoors({ suite: 'cmpkeyrefused' }); });
after(async () => { await d?.close(); });
beforeEach(async () => { if (!skip) for (const mode of MODES) await d.fresh(mode); });

describe('every write door refuses a broken companion in every mode, with the package\'s sentence', { skip }, () => {
  for (const [name, door] of Object.entries(BUILDERS)) {
    for (const mode of MODES) {
      for (const bad of BAD) {
        it(`${name} ${mode}: ${bad.name}`, async () => {
          const marker = `${name}-${mode}-${bad.code}`;
          const a = await door.send(d, mode, bad.props, marker);
          assert.equal(a.refused, true, `${name} ${mode} stored ${JSON.stringify(bad.props)}: ${a.text.slice(0, 300)}`);
          const row = a.rows.find(r => r.field === bad.field);
          assert.ok(row, `${name} ${mode}: no row at ${bad.field}: ${JSON.stringify(a.rows).slice(0, 400)}`);
          assert.equal(row.code, bad.code);
          assert.equal(row.reason, bad.reason());
          assert.equal(await door.landed(d, mode, marker), null, `${name} ${mode} refused but wrote the record`);
        });
      }
      it(`${name} ${mode}: valid companions are stored`, async () => {
        const marker = `${name}-${mode}-good`;
        const a = await door.send(d, mode, GOOD, marker);
        assert.equal(a.refused, false, `${name} ${mode} refused valid companions: ${a.text.slice(0, 300)}`);
        assert.deepEqual(a.rows.filter(r => String(r.field).includes('@')), [], `${name} ${mode} flagged a valid companion`);
        const rec = await door.landed(d, mode, marker);
        assert.ok(rec, `${name} ${mode} did not write the record`);
        assert.equal(rec.properties['label@de'], 'Stuhl');
        assert.equal(rec.properties['weight@unit'], 'g');
      });
    }
  }
});

describe('the dry run lists the rows, and a push stores the document and answers the same sentence', { skip }, () => {
  for (const mode of MODES) {
    for (const bad of BAD) {
      it(`schema_validate ${mode}: ${bad.name}`, async () => {
        const a = await d.mcp('schema_validate', { space: spaceOf(mode), sample: { kind: 'entity', record: { name: 'n', type: MARKED.entity, properties: bad.props } } });
        assert.equal(a.isError, false, a.text);
        assert.ok(JSON.stringify(a.body).includes(JSON.stringify(bad.reason()).slice(1, -1)), `${mode}: the dry run does not list "${bad.reason()}": ${JSON.stringify(a.body).slice(0, 400)}`);
      });

      it(`push ${mode}: ${bad.name} is stored and recorded`, async () => {
        const space = spaceOf(mode);
        const id = `push-${mode}-${bad.code}`;
        const r = await d.door.push('/entities', build.entity(space, id, 5, { type: MARKED.entity, properties: bad.props }), { spaceId: space });
        assert.equal(r.code, 200, JSON.stringify(r.body));
        assert.ok(await d.door.coll(space, 'entities').findOne({ _id: id }), `${mode}: the push was not stored`);
        assert.ok(JSON.stringify(r.body).includes(JSON.stringify(bad.reason()).slice(1, -1)), `${mode}: the push answer does not carry "${bad.reason()}": ${JSON.stringify(r.body)}`);
      });
    }
  }
});
