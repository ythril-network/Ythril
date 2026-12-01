/**
 * An import answers a source address another record holds in words that fit its case, and in the way the validation mode asks (Q-967, the second
 * review's finding F3 and the drive's V-1).
 *
 * ## The defect it prevents
 *
 * One reason, `source-address-held-twice`, answered three cases in one sentence ("Two records of this space already hold ..."): a subject that states
 * an address ONE stored record holds, one that states an address TWO hold, and two subjects of one file that state one fresh address (where nothing is
 * stored yet). It also refused in every mode, against the rule of `rdf/import-reasons.ts`: a reason refuses in strict, and in warn and off it is
 * recorded and the import goes on. Each case has its own reason, each says what it is, each refuses in strict only, and in warn and off the subject
 * is kept WITHOUT the clashing address, so no second holder is made in any mode.
 *
 * ## What this spec holds (real doors, real MongoDB, in a strict, a warn and an off space)
 *
 * - One stored holder: `source-address-held-by-another`, its sentence starts "Another record", the holder is named; strict refuses the import (409) and
 *   writes nothing; warn and off complete, keep the new record without the address, and the stored record keeps it.
 * - Two stored holders: `source-address-held-twice`, "Two records", both named; the same by mode.
 * - Two subjects of one file, one fresh address: `source-address-claimed-twice`, "More than one subject"; strict refuses; warn and off keep the first
 *   subject's claim and the second subject without it, one holder.
 *
 * Run: node --test testing/standalone/an-import-answers-a-clashing-source-address-by-its-case-and-follows-the-mode-db.test.js (server build and the test MongoDB)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openRdfImportDoors, baseOf } from './_rdf-import-doors.mjs';
import { shopMeta, holdToRecords, OWL_SAME_AS, P1, P2 } from './_source-address-fixture.mjs';

const skip = await mongoSkipReason();
const MODES = ['strict', 'warn', 'off'];
const spaceOf = (mode) => `srcaddrcase${mode}`;
const RDFS_LABEL = 'http://www.w3.org/2000/01/rdf-schema#label';
const R1 = '5b0a3c1e-0000-4000-8000-0000000000c1';
const R2 = '5b0a3c1e-0000-4000-8000-0000000000c2';
const R3 = '5b0a3c1e-0000-4000-8000-0000000000c3';
const Q = 'http://ext.example.org/things/Q';
const A = 'http://ext.example.org/things/A';
const B = 'http://ext.example.org/things/B';
const Z = 'http://ext.example.org/things/Z';

describe('an import answers a clashing source address by its case, in a strict, a warn and an off space (real routes, real MongoDB)', { skip, timeout: 240_000 }, () => {
  let d, writer;
  const entities = (S) => d.col(d.spaceCollection(S, 'entities'));
  const product = (S) => `<${baseOf(S)}vocab/entity/product>`;
  const holdersOf = async (S, address) => (await entities(S).find({ sourceAddresses: address }).toArray()).map(e => e._id).sort();
  const reasonOf = (r, code) => ((r.body?.report ?? r.body)?.reasons ?? []).find(x => x.code === code);
  before(async () => {
    d = await openRdfImportDoors({ suite: 'src_addr_case', spaces: MODES.map(m => ({ id: spaceOf(m), meta: shopMeta(spaceOf(m), { validationMode: m }) })) });
    writer = await d.mint('src-addr-case-writer', Object.fromEntries(MODES.map(m => [spaceOf(m), d.row({ knowledge: 'write', schema: 'read' })])));
  });
  after(async () => { await d?.close(); });
  beforeEach(async () => {
    for (const mode of MODES) {
      const S = spaceOf(mode);
      await entities(S).deleteMany({});
      await d.seed(S, 'entity', [
        { _id: R1, name: 'Alpha', type: 'product', sourceAddresses: [P1], seq: 1 },
        { _id: R2, name: 'Beta one', type: 'product', sourceAddresses: [P2], seq: 2 },
        { _id: R3, name: 'Beta two', type: 'product', sourceAddresses: [P2], seq: 3 },
      ]);
      await holdToRecords(d, S);
    }
  });

  /** Import `file` into the `mode` space and hold the case: the reason, its sentence, and what the mode does with the import. */
  async function holdsCase(mode, { file, code, sentence, named, kept, address, holders }) {
    const S = spaceOf(mode);
    const r = await d.importRest(writer.key, S, file(S));
    const reason = reasonOf(r, code);
    assert.ok(reason, `${mode}: no ${code}: ${r.status} ${r.text.slice(0, 500)}`);
    assert.match(reason.message, sentence, `${mode}: the sentence`);
    assert.deepEqual([...reason.records].sort(), [...named].sort(), `${mode}: the records the reason names`);
    if (mode === 'strict') {
      assert.equal(r.status, 409, `${mode}: ${r.text.slice(0, 300)}`);
      assert.equal(reason.outcome, 'refused');
      assert.equal(await entities(S).countDocuments({ name: { $in: kept } }), 0, 'strict: a record was written');
      assert.deepEqual(await holdersOf(S, address), holders, 'strict: the holders changed');
      return;
    }
    assert.equal(r.body?.status, 'completed', `${mode}: ${r.text.slice(0, 400)}`);
    assert.equal(reason.outcome, 'recorded', `${mode}: the reason refused`);
    assert.equal(await entities(S).countDocuments({ name: { $in: kept } }), kept.length, `${mode}: the subject was not kept`);
    assert.deepEqual(await holdersOf(S, address), holders, `${mode}: the holders of the address changed`);
  }

  for (const mode of MODES) {
    it(`${mode}: one stored holder has its own reason and sentence, the holder named`, async () => {
      await holdsCase(mode, {
        file: (S) => `<${Q}> a ${product(S)} ; <${RDFS_LABEL}> "q" ; <${OWL_SAME_AS}> <${P1}> .\n`,
        code: 'source-address-held-by-another', sentence: /^Another record\b/, named: [R1], kept: ['q'], address: P1, holders: [R1],
      });
    });

    it(`${mode}: two stored holders have their own reason and sentence, both named`, async () => {
      await holdsCase(mode, {
        file: (S) => `<${Q}> a ${product(S)} ; <${RDFS_LABEL}> "q" ; <${OWL_SAME_AS}> <${P2}> .\n`,
        code: 'source-address-held-twice', sentence: /^Two records\b/, named: [R2, R3], kept: ['q'], address: P2, holders: [R2, R3],
      });
    });

    it(`${mode}: two subjects of one file claiming one fresh address have their own reason and sentence, and the first keeps it`, async () => {
      const S = spaceOf(mode);
      const r = await d.importRest(writer.key, S, `<${A}> a ${product(S)} ; <${RDFS_LABEL}> "a" ; <${OWL_SAME_AS}> <${Z}> .\n<${B}> a ${product(S)} ; <${RDFS_LABEL}> "b" ; <${OWL_SAME_AS}> <${Z}> .\n`);
      const reason = reasonOf(r, 'source-address-claimed-twice');
      assert.ok(reason, `${mode}: no source-address-claimed-twice: ${r.status} ${r.text.slice(0, 500)}`);
      assert.match(reason.message, /^More than one subject\b/);
      assert.equal(new Set(reason.records).size, 2, `${mode}: ${JSON.stringify(reason.records)}`);
      if (mode === 'strict') {
        assert.equal(r.status, 409);
        assert.equal(await entities(S).countDocuments({ name: { $in: ['a', 'b'] } }), 0, 'strict: a record was written');
        assert.deepEqual(await holdersOf(S, Z), []);
        return;
      }
      assert.equal(r.body?.status, 'completed', `${mode}: ${r.text.slice(0, 400)}`);
      assert.equal(await entities(S).countDocuments({ name: { $in: ['a', 'b'] } }), 2, `${mode}: both subjects are kept`);
      assert.equal((await holdersOf(S, Z)).length, 1, `${mode}: exactly one record holds the address`);
    });
  }
});
