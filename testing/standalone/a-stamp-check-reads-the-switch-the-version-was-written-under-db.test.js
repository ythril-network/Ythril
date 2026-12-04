/**
 * The stamp check judges a record by the RDF switch its version was written under, read from the version's own text (Q-1069, design Q5 A).
 *
 * ## What it prevents
 *
 * Switching RDF off keeps the type relations as plain data (Q-1069), so a version written while RDF was off can declare `subTypeOf` and still
 * have judged its records without the fold. The stamp check used to fold every version that declares a relation ("a save refuses a relation
 * while it is off"), which after Q-1069 reports records that were valid under the schema they were written with. A version's text is the
 * stamp text, made with the fixed definitions merged in while RDF is on (`schemaTextOf`), so the text itself says the switch: both fixed
 * definitions present is "written with RDF on".
 *
 * ## What holds
 *
 * - The premise, probed on the real store: the snapshot row of a version is the stamp text, and it holds the fixed definitions exactly when
 *   the space had RDF on.
 * - `against: 'stamp'` folds a record stamped while RDF was on (its `Cat` held to `Animal`'s required `legs`) and does not fold one stamped
 *   while RDF was off, whatever the switch is now.
 *
 * Run: node --test testing/standalone/a-stamp-check-reads-the-switch-the-version-was-written-under-db.test.js   (after the schema and server
 * builds, with the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openViewDoors } from './_view-doors.mjs';
import { openPushDoor } from './_push-door.mjs';
import { recordOf, saveVersion } from './_schema-version-fixtures.mjs';

const skip = await mongoSkipReason();
const SUITE = 'q1069stamp';
const V = 'q1069stamp';
const META = { suppressEmbeddings: true, validationMode: 'strict' };
const ZOO = { entity: { Animal: { propertySchemas: { legs: { type: 'number', required: true } } }, Cat: { subTypeOf: ['Animal'] } } };
const ON = { ...META, rdf: { enabled: true }, typeSchemas: ZOO };
const OFF = { ...META, rdf: { enabled: false }, typeSchemas: ZOO };

let d, vOn, vOff;
let serial = 0;
const freshKey = async () => (await d.mint(`q1069-admin-${++serial}`, {}, { admin: true })).key;

/** The ids of the records an answer lists with at least one violation. */
function violatingIds(body) {
  const out = new Set();
  const walk = (v) => {
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (v && typeof v === 'object') {
      if (typeof v._id === 'string' && Array.isArray(v.violations) && v.violations.length > 0) out.add(v._id);
      Object.values(v).forEach(walk);
    }
  };
  walk(body);
  return [...out].sort();
}

describe('the stamp check reads the switch a version was written under (real MongoDB)', { skip }, () => {
  before(async () => {
    d = await openViewDoors({ suite: SUITE, openDoor: () => openPushDoor({ suite: SUITE, spaces: [{ id: V, label: V, folders: [], meta: META }] }) });
    vOn = await saveVersion(V, ON);
    vOff = await saveVersion(V, OFF);
    // The space runs RDF on now: a record written while it was off must still not be folded.
    await saveVersion(V, ON);
    await d.door.coll(V, 'entities').insertMany([
      recordOf('entities', V, 1, { type: 'Cat', fp: vOn.fp }),
      recordOf('entities', V, 2, { type: 'Cat', fp: vOff.fp }),
    ]);
  });
  after(async () => { await d?.close(); });

  it('the premise: a version\'s stored text is the stamp text, holding the fixed definitions exactly when RDF was on', async () => {
    const { versionMetaOf } = await import('../../server/dist/spaces/schema-version-text.js');
    const { isFixedDefinition } = await import('../../schema/dist/internal.js');
    const rows = d.door.mongo.col(`${V}_schema_snapshots`);
    const on = await rows.findOne({ _id: vOn.fp });
    const off = await rows.findOne({ _id: vOff.fp });
    assert.equal(on?.text, vOn.text, 'the stored text of the RDF-on version is not its stamp text');
    assert.equal(off?.text, vOff.text, 'the stored text of the RDF-off version is not its stamp text');
    const edgesOf = (text) => versionMetaOf(text)?.meta?.typeSchemas?.edge ?? {};
    for (const label of ['sameAs', 'differentFrom']) {
      assert.ok(isFixedDefinition('edge', label, edgesOf(on.text)[label]), `the RDF-on version's text lacks the fixed ${label}`);
      assert.equal(edgesOf(off.text)[label], undefined, `the RDF-off version's text holds ${label}`);
    }
  });

  it('against the stamp: the record written while RDF was on is folded, the one written while it was off is not', async () => {
    const r = await d.rest(await freshKey(), 'POST', `/api/spaces/${V}/validate-schema`, { against: 'stamp' });
    assert.equal(r.status, 200, r.text.slice(0, 300));
    assert.deepEqual(violatingIds(r.body), ['en-000001'],
      'a record written while RDF was off was judged with a fold its version never ran, or one written while on was judged without it');
  });
});
