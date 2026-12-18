/**
 * The star evaluator joins a plain string and the same string typed `xsd:string` under one variable as Comunica does (Q-961, slice S4c,
 * finding E1; `server/src/rdf/star/evaluate.ts`).
 *
 * ## The rule
 *
 * In RDF 1.1 a plain literal "x" and "x"^^xsd:string are one term, stored under two ids. Wherever one variable meets both forms, the
 * evaluator's rows are the rows Comunica gives over the same space: in a star (two patterns of one subject), against an anchored pattern's
 * value, in an OPTIONAL group that reads an already bound variable, and in a FILTER that compares two variables (`=`, `sameTerm`). A subject
 * that states a string in both forms joins once per stored form, as Comunica's bag has it. The cases are drawn over strings stated in the
 * plain form on one side and the typed form on the other, in both directions, and in both forms at once (the forgettable part is the
 * OPTIONAL and FILTER cases beside the plain join).
 *
 * ## Seen red
 *
 * On 5ad0ecbcf, the space seeded and indexed: the first failing line of each case is kept in the S4c return.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/the-star-evaluator-joins-a-plain-string-and-its-xsd-string-form-as-comunica-does-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openStarSpace, snapshotOf, comunica, evaluated, sameAnswer } from './_star-evaluator.mjs';

const skip = await mongoSkipReason();
const S = 'q961-eval-twins';
const XSD_STRING = 'http://www.w3.org/2001/XMLSchema#string';
const { Binary } = createRequire(new URL('../../server/package.json', import.meta.url))('mongodb');
let sp, snap, iri;

/** The string `text` stated in the plain form on the textual side and the typed form on the label side, and the other way round. */
const STATEMENTS = [
  // [subject, predicate, text, form]
  ['prod-0', 'textual1', 's4c one', 'plain'], ['prod-1', 'label', 's4c one', 'typed'],
  ['prod-2', 'textual1', 's4c two', 'typed'], ['prod-3', 'label', 's4c two', 'plain'],
  ['prod-4', 'textual1', 's4c three', 'plain'], ['prod-4', 'textual1', 's4c three', 'typed'], ['prod-5', 'label', 's4c three', 'plain'],
  ['prod-6', 'label', 's4c three', 'plain'], ['prod-6', 'label', 's4c three', 'typed'],
  // One subject states the string in the plain form under one predicate and the typed form under the other.
  ['prod-7', 'textual1', 's4c four', 'plain'], ['prod-7', 'label', 's4c four', 'typed'],
  ['prod-8', 'textual1', 's4c five', 'typed'], ['prod-8', 'label', 's4c five', 'plain'],
];

describe('the star evaluator joins a plain string and its xsd:string form as Comunica does', { skip }, () => {
  before(async () => {
    sp = await openStarSpace('q961-eval-twins', S);
    iri = sp.iri;
    const terms = sp.d.col(`${S}_rdf_terms`);
    const quads = sp.d.col(`${S}_rdf_quads`);
    const store = await import('../../server/dist/rdf/triple-index/store.js');
    let top = (await terms.findOne({ _id: -1 })).top;
    const idOfKey = async (key) => {
      const have = await terms.findOne({ k: key });
      if (have) return have._id;
      await terms.insertOne({ _id: ++top, k: key });
      return top;
    };
    for (const [subject, predicate, text, form] of STATEMENTS) {
      const s = await idOfKey(`I${sp.at(subject)}`);
      const p = await idOfKey(`I${iri[predicate]}`);
      const o = await idOfKey(`L${JSON.stringify([text, form === 'typed' ? XSD_STRING : '', ''])}`);
      await quads.insertOne({ _id: new Binary(store.packStatement(s, p, o)), s, p, o, nK: 1, nF: 0 });
    }
    await terms.updateOne({ _id: -1 }, { $set: { top } });
    snap = await snapshotOf(S);
  });
  after(async () => { await sp?.d.close(); });

  /** The evaluator's and Comunica's answers to `text`, compared as bags; answers Comunica's, which must hold rows. */
  async function same(text, label) {
    const ours = await evaluated(snap, text);
    const theirs = await comunica(sp.d, sp.readKey, S, text);
    sameAnswer(ours, theirs, label);
    assert.ok(theirs.rows.length > 0, `${label}: Comunica gives rows (${theirs.rows.length}) for ${text}`);
    return theirs;
  }

  it('two patterns of one subject join the two forms, once per stored form', async () => {
    const theirs = await same(`SELECT ?product ?v WHERE { ?product <${iri.textual1}> ?v . ?product <${iri.label}> ?v }`, 'star join');
    const subjects = new Set(theirs.rows.map(r => r[0]));
    for (const id of ['prod-7', 'prod-8']) assert.ok([...subjects].some(s => s.endsWith(`/${id}`)), `${id} joins its two forms`);
  });

  it('a star pattern joins the value an anchored pattern binds, in either form, once per stored form', async () => {
    for (const anchor of ['prod-0', 'prod-2', 'prod-4']) {
      await same(`SELECT ?product WHERE { <${sp.at(anchor)}> <${iri.textual1}> ?v . ?product <${iri.label}> ?v }`, `anchored ${anchor}`);
    }
  });

  it('an OPTIONAL group that reads a bound variable keeps the rows Comunica keeps', async () => {
    await same(`SELECT ?product ?v ?w WHERE { ?product <${iri.textual1}> ?v . OPTIONAL { ?product <${iri.label}> ?v . ?product <${iri.num1}> ?w } }`,
      'optional group');
  });

  it('a FILTER that compares two variables holding the two forms answers as Comunica does', async () => {
    await same(`SELECT ?product ?v ?w WHERE { ?product <${iri.textual1}> ?v . ?product <${iri.label}> ?w . FILTER (?v = ?w) }`, 'filter =');
    await same(`SELECT ?product ?v ?w WHERE { ?product <${iri.textual1}> ?v . ?product <${iri.label}> ?w . FILTER (sameTerm(?v, ?w)) }`, 'filter sameTerm');
  });
});
