/**
 * Every door that turns a stored record into RDF writes a value stored without a unit in the unit it was written in (Q-1002, amendment A4).
 *
 * ## What it prevents
 *
 * A unit-less quantity means the usual unit of the schema its record was written under (`spaces/unitless-unit.ts`). The record form
 * (`rdf/record-triples.ts`) read it in the usual unit NOW: after `weight` changed from kg to g, an unstamped `2` written under kg was exported
 * as 2 g, three orders of magnitude off, until the conversion run reached it, and never if the run listed the record unconverted. The mapper stays
 * pure and is handed the record's era; each of its six callers asks one era resolver per page, so the export, the quad source, the change set of
 * a SPARQL Update and the triple index (its rebuild, its follower and its drift verify) all state the same form.
 *
 * ## What it holds
 *
 * One kg-era record `{ weight: 2 }` (stamped with the kg schema's fingerprint, no `weight@unit`) read under usual g. The oracle is the form of
 * the same record with its unit written (`weight@unit: kg`): the decimal `2000` and the `cdt:ucum` literal `2 kg`. One case per caller:
 *
 * - the export (`export-act.ts`): the page's N-Quads;
 * - the quad source (`quad-source.ts`), read from the records;
 * - the change set of an Update (`subject-changes.ts`): inserting the `2000` statement is a no-op, the record holds it;
 * - the index rebuild (`triple-index/rebuild.ts`) and the follower (`triple-index/follow.ts`): the record rows hold the oracle;
 * - the drift verify (`triple-index/verify.ts`): a record row holding the oracle is no drift.
 *
 * Seen red on acfdcc7d6, first red line: the export writes `"2"^^xsd:decimal` for weight (the decimal in the usual unit, read raw).
 *
 * Run: node --test testing/standalone/an-rdf-export-writes-a-unitless-value-in-its-era-unit-db.test.js (test Mongo, after `npm run build:server`)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Parser, DataFactory } from 'n3';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openConvertDoor } from './_schema-convert.mjs';
import { rdfMeta, baseOf } from './_rdf-export-doors.mjs';
import { termKey, indexedStatements } from './_triple-index.mjs';
import { waitForValue } from '../_shared/wait-for.mjs';

const skip = await mongoSkipReason();
const SPACE = 'rdfera';
const qty = (unit) => ({ type: 'number', carries: { kind: 'quantity', unit } });
const metaIn = (unit) => rdfMeta(SPACE, { typeSchemas: { entity: { Product: { propertySchemas: { weight: qty(unit) } } } } });

describe('a unit-less value is written in its era unit on every RDF door (real MongoDB)', { skip }, () => {
  let door, meta, weightIri, subjectIri, oracle, mapper, seeded;
  /** The weight objects of a list of model quads (or RDF/JS quads) about the record, as `value|datatype`, sorted. */
  const weightObjects = (quads) => quads
    .filter(q => q.subject.value === subjectIri && q.predicate.value === weightIri)
    .map(q => `${q.object.value}|${q.object.datatype?.value ?? q.object.datatype ?? ''}`).sort();

  before(async () => {
    door = await openConvertDoor({ name: 'b392rdfera', spaces: [SPACE], metaOf: () => metaIn('kg') });
    const fpKg = door.fp(SPACE);
    await waitForValue(() => door.mongo.col(door.spaceCollection(SPACE, 'schemaSnapshots')).findOne({ _id: fpKg }), 10_000, 50, undefined, { what: 'the kg snapshot' });
    [seeded] = await door.seed(SPACE, 'entities', [{ _id: 'two', name: 'Two', type: 'Product', properties: { weight: 2 }, schemaFingerprint: fpKg }]);
    door.setMeta(SPACE, metaIn('g'));
    const { getConfig } = await import('../../server/dist/config/loader.js');
    const { inlineResolvableRefs } = await import('../../server/dist/spaces/schema-validation.js');
    const termIri = await import('../../server/dist/rdf/term-iri.js');
    mapper = await import('../../server/dist/rdf/record-triples.js');
    meta = inlineResolvableRefs(getConfig().spaces.find(s => s.id === SPACE).meta);
    weightIri = termIri.resolveTermIri(meta, 'entity', 'Product', 'weight');
    subjectIri = termIri.recordIri(meta, 'entity', 'two');
    // The oracle: the same record with its unit written, which the form reads by its companion (bundle-391), era or none.
    const stated = mapper.recordTriples(meta, 'entity', { ...seeded, properties: { weight: 2, 'weight@unit': 'kg' } }, { edgeDetails: 'rdf12' });
    oracle = weightObjects(stated.quads);
    assert.ok(oracle.some(o => Number(o.split('|')[0]) === 2000), `the oracle holds no decimal 2000: ${oracle.join(', ')}`);
    assert.ok(oracle.some(o => o === '2 kg|https://w3id.org/cdt/ucum'), `the oracle holds no "2 kg" UCUM literal: ${oracle.join(', ')}`);
  });
  after(async () => { await door?.close(); });

  it('the export (export-act) writes 2000 g and "2 kg"', async () => {
    const { rdfExportAct } = await import('../../server/dist/rdf/export-act.js');
    const { schemaFingerprintOf } = await import('../../server/dist/spaces/schema-stamp.js');
    const page = await rdfExportAct({
      spaceId: SPACE, params: { format: 'nquads' }, caller: { admin: true, rights: { instanceAdmin: true } }, callerKey: 'b392-era', transport: 'rest', fingerprintOf: (s) => schemaFingerprintOf(s),
    });
    assert.equal(page.kind, 'page', JSON.stringify(page));
    page.slot.release();
    const quads = new Parser({ format: 'N-Quads' }).parse(page.chunks.join(''));
    assert.deepEqual(weightObjects(quads), oracle, 'the export read the kg-era 2 in the usual unit now');
  });

  it('the quad source (quad-source), read from the records, answers 2000 g and "2 kg"', async () => {
    const { createQuadSource } = await import('../../server/dist/rdf/quad-source.js');
    const source = createQuadSource({ members: [SPACE], caller: { admin: true, rights: { instanceAdmin: true } } }, { deadline: Date.now() + 30_000, index: false });
    const stream = source.match(DataFactory.namedNode(subjectIri), DataFactory.namedNode(weightIri), undefined, undefined);
    const quads = await new Promise((resolve, reject) => { const out = []; stream.on('data', q => out.push(q)); stream.on('error', reject); stream.on('end', () => resolve(out)); });
    assert.deepEqual(weightObjects(quads), oracle);
  });

  it('the change set of an Update (subject-changes): inserting the 2000 statement changes nothing, the record holds it', async () => {
    const { planChangeSet } = await import('../../server/dist/rdf/sparql-update-plan.js');
    const { toRdfJs } = await import('../../server/dist/rdf/rdf-js-terms.js');
    const stated = mapper.recordTriples(meta, 'entity', { ...seeded, properties: { weight: 2, 'weight@unit': 'kg' } }, { edgeDetails: 'rdf12' });
    const decimal = stated.quads.find(q => q.predicate.value === weightIri && Number(q.object.value) === 2000);
    const planned = await planChangeSet(SPACE, meta, 'warn', { removed: [], inserted: [toRdfJs(decimal, baseOf(SPACE))], reads: [] });
    assert.equal(planned.kind, 'planned', `the insert of 2000 g was refused: ${JSON.stringify(planned.reasons ?? planned)}`);
    assert.deepEqual({ noops: planned.statements.noops, taken: planned.statements.taken, plans: planned.plans.length }, { noops: 1, taken: 0, plans: 0 },
      'the record\'s form did not hold 2000 g, so the insert read as a change');
  });

  describe('the triple index', () => {
    const indexedWeight = async (id) => {
      const rows = await indexedStatements({ col: (n) => door.mongo.col(n) }, SPACE, 'entity', id);
      assert.ok(rows !== null, `the index holds no row for ${id}`);
      const subject = `I${termIri(id)}`;
      return rows.map(r => JSON.parse(r)).filter(([s, p]) => s === subject && p === `I${weightIri}`).map(([, , o]) => o).sort();
    };
    let termIri;
    let oracleKeys;
    before(async () => {
      const t = await import('../../server/dist/rdf/term-iri.js');
      termIri = (id) => t.recordIri(meta, 'entity', id);
      const stated = mapper.recordTriples(meta, 'entity', { ...seeded, properties: { weight: 2, 'weight@unit': 'kg' } }, { edgeDetails: 'rdf12' });
      oracleKeys = stated.quads.filter(q => q.predicate.value === weightIri).map(q => termKey(q.object)).sort();
    });

    it('the rebuild (rebuild) states 2000 g and "2 kg"', async () => {
      const { rebuildTripleIndex } = await import('../../server/dist/rdf/triple-index/rebuild.js');
      const built = await rebuildTripleIndex(SPACE);
      assert.equal(built.outcome, 'built', JSON.stringify(built));
      assert.deepEqual(await indexedWeight('two'), oracleKeys);
    });

    it('the follower (follow) states a kg-era record written after the build as 2000 g and "2 kg"', async () => {
      // Above the position the rebuild applied up to, with the settled cap handed in above it: the process's position clock is not re-read.
      const { readTripleIndexState } = await import('../../server/dist/rdf/triple-index/store.js');
      const state = await readTripleIndexState(SPACE);
      const at = state.appliedPos + 1_000;
      await door.seed(SPACE, 'entities', [{ _id: 'three', name: 'Three', type: 'Product', properties: { weight: 2 }, schemaFingerprint: seeded.schemaFingerprint, pos: at, posAtSeq: at, seq: at }]);
      await door.setCounter(SPACE, at + 1_000);
      const { followTripleIndex } = await import('../../server/dist/rdf/triple-index/follow.js');
      await followTripleIndex(SPACE, async () => at + 1_000);
      const after = await readTripleIndexState(SPACE);
      assert.ok(after.appliedPos >= at, `the follower did not run past the row: ${JSON.stringify({ state, after })}`);
      assert.deepEqual(await indexedWeight('three'), oracleKeys);
    });

    it('the drift verify (verify) finds no drift in a record row that holds 2000 g and "2 kg"', async () => {
      const store = await import('../../server/dist/rdf/triple-index/store.js');
      const { statementsOf } = await import('../../server/dist/rdf/triple-index/follow.js');
      const { verifyTripleIndex } = await import('../../server/dist/rdf/triple-index/verify.js');
      // The row of `two` as the era-correct form states it (written alike by a fixed rebuild; planted here so the verify is judged on its own).
      const state = await store.readTripleIndexState(SPACE);
      assert.ok(await store.takeTripleIndexLease(SPACE, 'b392-plant', 30_000), 'the follower holds the lease');
      try {
        const statements = statementsOf(meta, 'entity', { ...seeded, properties: { weight: 2, 'weight@unit': 'kg' } }, {});
        const outcome = await store.applyTripleIndexBatch(SPACE, {
          formKey: state.formKey, owner: 'b392-plant', changes: [{ kind: 'entity', id: 'two', pos: seeded.pos, statements }], appliedPos: state.appliedPos,
        });
        assert.equal(outcome, 'applied');
      } finally { await store.releaseTripleIndexLease(SPACE, 'b392-plant'); }
      const verified = await verifyTripleIndex(SPACE);
      assert.ok(verified.checked.includes('entity:two'), `the verify did not sample the record: ${JSON.stringify(verified)}`);
      assert.deepEqual(verified.mismatched, [], 'the verify read the kg-era 2 in the usual unit now and called the era-correct row drift');
    });
  });
});
