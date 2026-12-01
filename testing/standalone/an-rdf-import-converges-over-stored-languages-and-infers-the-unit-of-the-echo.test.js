/**
 * The RDF import converges a file's language and unit statements over what a record stores, and an inferred quantity is in the unit the file's
 * echo is in (Q-1001, bundle-391, review of afe7834ce, findings 1, 2 and 5; sweep a, test gap 3).
 *
 * ## The defects this prevents
 *
 * - **A converge refused in every mode.** A stored `label@ar` and a file stating `"y"@ar--rtl` (or the reverse) is one language; the import
 *   spread the stored keys under the stated ones, so the bag held the language twice and the write door refused it `language_repeated`.
 *   The stated properties are laid over the stored ones by the door's merge rule (`mergeProperties`): a stored key of a stated language is
 *   replaced, never sent beside it.
 * - **A Ythril export refused by its own import.** With schema inference the usual unit was the first UCUM code read (`g`), while the echo
 *   beside each `cdt:ucum` value is in the file's usual unit (`kg`): every record whose number was not in `g` failed `quantity-echo-disagrees`,
 *   so an export did not import into a fresh space. The inferred unit is the one the echo is in; with no echo, the first code read.
 * - **A value taken and never stored.** An unmarked `weight` stated as `"600 g"^^cdt:ucum` and `"about 600"` kept the UCUM value and dropped
 *   the text with no reason named; a value the import takes and does not store is answered `several-values`.
 *
 * ## What it holds
 *
 * Each case drives the trigger through the translator (or the inference, then the translator over the meta the inference built).
 *
 * Run: node --test testing/standalone/an-rdf-import-converges-over-stored-languages-and-infers-the-unit-of-the-echo.test.js (after the server build)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fn, reverse, groupsOf, contextFor, assertAccounted, lit, tagged, q } from './_quads-to-ops-doors.mjs';
import { namesAt } from './_rdf-import-spool-doors.mjs';

const termIri = await import('../../server/dist/rdf/term-iri.js');
const translator = await import('../../server/dist/rdf/quads-to-ops.js');
const parse = await import('../../server/dist/rdf/parse.js');
const infer = await import('../../server/dist/rdf/schema-from-data.js');
const merge = await import('../../server/dist/brain/merge-fields.js');
const { companionsOf } = await import('../../schema/dist/index.js');

const XSD = 'http://www.w3.org/2001/XMLSchema#';
const CDT_UCUM = 'https://w3id.org/cdt/ucum';
const BASE = 'https://ythril.example.org/ld/s91f/';
const TYPE_DEF = {
  propertySchemas: {
    label: { type: 'string', carries: { kind: 'languages' } },
    weight: { type: 'number', carries: { kind: 'quantity', unit: 'kg' } },
    note: { type: 'number' },
  },
};
const metaWith = (def) => ({
  rdf: { enabled: true, base: BASE, vocab: `${BASE}vocab/`, baseEpoch: 0 },
  validationMode: 'strict',
  typeSchemas: { entity: { Product: def } },
});
const MARKED = metaWith(TYPE_DEF);
const UNMARKED = metaWith({ propertySchemas: { label: { type: 'string' }, weight: { type: 'number' }, memo: { type: 'string' } } });
const SUBJECT = termIri.recordIri(MARKED, 'entity', 'p1');
const prop = (name, meta = MARKED) => termIri.resolveTermIri(meta, 'entity', 'Product', name);
const ucum = (v) => lit(v, CDT_UCUM);
const names = await namesAt('https://data.example.org/ld/infer91f/');
const dec = (v) => lit(v, `${XSD}decimal`);

/** The one operation and the reasons of the quads of `p1` with `extra` statements, against `meta`, onto a stored record holding `storedProps`. */
function translate(extra, { meta = MARKED, mode = 'strict', storedProps } = {}) {
  const head = [q(SUBJECT, 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type', termIri.resolveTermIri(meta, 'entity', 'Product'))];
  const quads = [...head, ...extra.map(([p, o]) => q(SUBJECT, p, o))];
  const names = reverse.addressNames(meta);
  const stored = new Map([[translator.recordKey('entity', 'p1'), { doc: { _id: 'p1', name: 'Chair', type: 'Product', ...(storedProps ? { properties: storedProps } : {}) }, links: {} }]]);
  const ctx = contextFor({ meta, names, quads, mode, stored });
  const groups = groupsOf(quads, names);
  assert.equal(groups.length, 1);
  const out = fn('quadsToOps')(groups[0], ctx);
  assertAccounted(groups[0], out, 'p1');
  return { op: out.ops[0], reasons: out.reasons.map(r => `${r.code}|${r.outcome}${r.kept ? '|kept' : ''}`).sort() };
}

/** What the write door leaves of an operation's bag: no issue the naming rule reports, and the bag the type reads. */
const ruleIssues = (properties) => companionsOf(properties, TYPE_DEF).issues.map(i => i.code);

describe('a converge lays the stated properties over the stored ones by the door\'s merge rule', () => {
  for (const [stored, stated, kept] of [
    ['label@ar', 'ar--rtl', 'label@ar--rtl'],
    ['label@ar--rtl', 'ar', 'label@ar'],
    ['label@DE', 'de', 'label@de'],
  ]) {
    it(`stored ${stored}, file states "y"@${stated}: one key of the language, the stated value`, () => {
      const { op, reasons: r } = translate([[prop('label'), tagged('y', stated)]], { storedProps: { [stored]: 'x', note: 1 } });
      assert.deepEqual(r, []);
      assert.deepEqual(ruleIssues(op.fields.properties), [], JSON.stringify(op.fields.properties));
      assert.deepEqual(op.fields.properties, { [kept]: 'y', note: 1 });
      // What the write door stores from the bag it is handed: still one key of the language.
      assert.deepEqual(ruleIssues(merge.mergeProperties({ [stored]: 'x', note: 1 }, op.fields.properties, TYPE_DEF)), []);
    });
  }
  it('a converge onto a stored label@de and weight@unit keeps the languages the file does not state', () => {
    const { op, reasons: r } = translate([[prop('label'), tagged('Sessel', 'en')], [prop('weight'), dec('0.7')]],
      { storedProps: { 'label@de': 'Stuhl', weight: 600, 'weight@unit': 'g' } });
    assert.deepEqual(r, []);
    assert.deepEqual(op.fields.properties, { 'label@de': 'Stuhl', 'label@en': 'Sessel', weight: 0.7, 'weight@unit': 'kg' });
  });
  it('a converge stating a UCUM value onto a stored unit replaces the stored value and unit', () => {
    const { op, reasons: r } = translate([[prop('weight'), ucum('2 kg')], [prop('weight'), dec('2')]], { storedProps: { weight: 600, 'weight@unit': 'g' } });
    assert.deepEqual(r, []);
    assert.deepEqual(op.fields.properties, { weight: 2, 'weight@unit': 'kg' });
  });
});

describe('a value the import takes is stored or named', () => {
  for (const mode of ['warn', 'off']) {
    it(`${mode}: an unmarked weight stated as "600 g"^^cdt:ucum and "about 600" names the text`, () => {
      const { op, reasons: r } = translate([[prop('memo', UNMARKED), ucum('600 g')], [prop('memo', UNMARKED), lit('about 600')]], { meta: UNMARKED, mode });
      assert.ok(r.some(x => x.startsWith('several-values|')), `the second value is dropped with no reason: ${r.join()} / ${JSON.stringify(op.fields.properties)}`);
    });
  }
});

describe('an inferred quantity is in the unit the file\'s echo is in', () => {
  const EX = 'http://data.example/';
  /** The inference of `file` (Turtle), and every record's operation translated under the meta the inference built. */
  async function inferAndImport(file) {
    const quads = [];
    for await (const qd of parse.parseRdf((async function* () { yield file; })(), 'turtle')) quads.push(qd);
    const bySubject = new Map();
    for (const qd of quads) {
      const key = qd.subject.value;
      if (!bySubject.has(key)) bySubject.set(key, { key, subject: qd.subject, quads: [] });
      bySubject.get(key).quads.push(qd);
    }
    const groups = [...bySubject.values()];
    const source = { groups: async function* () { yield* groups; }, skip: new Set(), namesOf: () => names, blankNodes: 'refuse' };
    const classes = await infer.gatherClasses(source, { predicates: 1000, classes: 1000 });
    const out = await infer.inferFromData(source, classes, { typeSchemas: {}, names },
      { minSupport: 2, minConfidence: 0, functional: false, maxPredicates: 1000, maxPairs: 100000 });
    const type = out.built.find(b => b.kind === 'entity' && b.name === 'Product');
    assert.ok(type, JSON.stringify(out.inferred));
    return { type, quads, groups: groups.map(g => g.quads) };
  }

  const file = [
    `<${EX}a> a <${EX}Product> ; <${EX}label> "Chair" ; <${EX}w> "600 g"^^<${CDT_UCUM}>, "0.6"^^<${XSD}decimal> .`,
    `<${EX}b> a <${EX}Product> ; <${EX}label> "Table" ; <${EX}w> "2 kg"^^<${CDT_UCUM}>, "2"^^<${XSD}decimal> .`,
  ].join('\n');

  it('g and kg records with their echoes in kg are marked kg, and every record imports', async () => {
    const { type, quads, groups } = await inferAndImport(file);
    const w = Object.values(type.def.propertySchemas).find(p => p.carries?.kind === 'quantity');
    assert.ok(w, JSON.stringify(type.def));
    assert.equal(w.carries.unit, 'kg', 'the echo is in kg, so the usual unit is kg');
    // The records, read under the meta the inference built: no record is refused.
    const meta = metaWith(type.def);
    const importNames = reverse.addressNames(meta);
    const imported = groupsOf(quads, importNames);
    const minted = new Map(imported.map((g, i) => [fn('groupSubjectOf')(g[0].subject, importNames), { id: `m${i}`, kind: 'entity' }]));
    const ctx = contextFor({ meta, names: importNames, quads, mode: 'strict', minted });
    const refused = [];
    for (const group of imported) {
      const out = fn('quadsToOps')(group, ctx);
      for (const r of out.reasons) refused.push(`${group[0].subject.value}: ${r.code}`);
    }
    assert.deepEqual(refused, []);
    assert.equal(groups.length, 2);
  });

  it('a file whose numbers carry no echo is marked in the first unit read', async () => {
    const { type } = await inferAndImport([
      `<${EX}a> a <${EX}Product> ; <${EX}label> "Chair" ; <${EX}w> "600 g"^^<${CDT_UCUM}> .`,
      `<${EX}b> a <${EX}Product> ; <${EX}label> "Table" ; <${EX}w> "2 kg"^^<${CDT_UCUM}> .`,
    ].join('\n'));
    const w = Object.values(type.def.propertySchemas).find(p => p.carries?.kind === 'quantity');
    assert.equal(w?.carries.unit, 'g');
  });

  it('a lexical of no UCUM value marks nothing ("abc kg" has a number in no unit)', async () => {
    const { type } = await inferAndImport([
      `<${EX}a> a <${EX}Product> ; <${EX}label> "Chair" ; <${EX}w> "abc kg"^^<${CDT_UCUM}> .`,
      `<${EX}b> a <${EX}Product> ; <${EX}label> "Table" ; <${EX}w> "xyz kg"^^<${CDT_UCUM}> .`,
    ].join('\n'));
    assert.equal(Object.values(type.def?.propertySchemas ?? {}).find(p => p.carries?.kind === 'quantity'), undefined);
  });
});
