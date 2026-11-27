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
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openStarSpace, snapshotOf, comunica, evaluated, sameAnswer, plantStringTwins, STRING_TWINS } from './_star-evaluator.mjs';

const skip = await mongoSkipReason();
const S = 'q961-eval-twins';
let sp, snap, iri;

describe('the star evaluator joins a plain string and its xsd:string form as Comunica does', { skip }, () => {
  before(async () => {
    sp = await openStarSpace('q961-eval-twins', S);
    iri = sp.iri;
    await plantStringTwins(sp, STRING_TWINS);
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
