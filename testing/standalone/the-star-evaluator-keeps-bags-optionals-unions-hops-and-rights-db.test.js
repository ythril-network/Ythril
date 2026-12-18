/**
 * The star evaluator keeps SPARQL's semantics where a shortcut would lose them (Q-961, slice S4, contract rows 2 and 4;
 * `server/src/rdf/star/evaluate.ts`).
 *
 * ## The rules
 *
 * 1. **Bags.** A row Comunica gives twice (a product once per feature, projected without the feature), the evaluator gives twice.
 * 2. **OPTIONAL groups are left joins**: a row without the optional statement stays, unbound; a group of two patterns binds only when both
 *    hold; two groups each bind on their own.
 * 3. **UNION** concatenates its branches, a row in both branches twice.
 * 4. **Kept filters**: `!bound` over an OPTIONAL group, `langMatches` over language-tagged texts, `!=` against a constant.
 * 5. **Leaf hops**: a hop whose predicate has one object per subject reads the single-valued column (subject to object), a hop whose
 *    predicate has two objects for some subject reads the forward list; both give Comunica's rows. The answer counts which it read.
 * 6. **Rights (the forgettable guard).** A statement only file records state is absent from the answer of a reader without the files right
 *    and present with it, as Comunica answers each reader through the SPARQL door.
 * 7. **A hop with a constant object** (S10) keeps a row once per stored form of the constant its object holds: two objects of one subject
 *    that reach it give two rows, a string stated plain and as `xsd:string` two, a language tag matches whatever its case, a number only
 *    its own term (`5` is neither `"05"` nor `5.0`); it reads a file statement only with the files right.
 * 8. **A gate** (an anchored pattern with a constant object) multiplies its branch's rows by its matches; none empties that branch only.
 * 9. **Unknown terms** (a constant, a predicate, an anchored subject the dictionary does not hold) answer empty, never an error; a planned
 *    pattern the branch compiler does not consume throws `StarUnsupported('plan-pattern')`, so the query goes to the existing engine.
 *
 * Each case compares with Comunica over the same space (`_star-evaluator.mjs`).
 *
 * ## Seen red
 *
 * On e45dd64f6 (no evaluator), the space seeded and indexed: every case fails at the import of `server/dist/rdf/star/evaluate.js`
 * (ERR_MODULE_NOT_FOUND). The S10 cases, on 544b1990c: each hop case fails at `the router
 * refused the query: hop-constant-object`, the gate at `the router refused the query: anchored-object`, the unknown terms at
 * `hop-constant-object`, and the unconsumed pattern at `Missing expected rejection.` (the branch compiler skipped it and answered).
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/the-star-evaluator-keeps-bags-optionals-unions-hops-and-rights-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { createRequire } from 'node:module';
import { openStarSpace, snapshotOf, comunica, evaluated, sameAnswer, plantStringTwins, planOf, evaluatorModule } from './_star-evaluator.mjs';

const requireServer = createRequire(new URL('../../server/package.json', import.meta.url));
const { Binary } = requireServer('mongodb');

const skip = await mongoSkipReason();
const S = 'q961-eval-sem';
const XSD = 'http://www.w3.org/2001/XMLSchema#';
let sp, snap, iri;

/** Write `statements` (`[subject key, predicate IRI, object key]`) straight into the index, as an import of foreign RDF holds them. */
async function plant(statements) {
  const terms = sp.d.col(`${S}_rdf_terms`);
  const quads = sp.d.col(`${S}_rdf_quads`);
  const store = await import('../../server/dist/rdf/triple-index/store.js');
  let top = (await terms.findOne({ _id: -1 })).top;
  const idOfKey = async (key) => {
    const have = await terms.findOne({ $or: [{ k: key }, { v: key }] });
    if (have) return have._id;
    await terms.insertOne({ _id: ++top, k: key });
    return top;
  };
  for (const [sk, p, ok] of statements) {
    const [s, pi, o] = [await idOfKey(sk), await idOfKey(`I${p}`), await idOfKey(ok)];
    await quads.insertOne({ _id: new Binary(store.packStatement(s, pi, o)), s, p: pi, o, nK: 1, nF: 0 });
  }
  await terms.updateOne({ _id: -1 }, { $set: { top } });
}

const lit = (value, datatype = '', language = '') => `L${JSON.stringify([value, datatype, language])}`;

/** A dictionary key as a SPARQL term. */
function sparqlOf(key) {
  if (key[0] === 'I') return `<${key.slice(1)}>`;
  const [value, datatype, language] = JSON.parse(key.slice(1));
  return `${JSON.stringify(value)}${language ? `@${language}` : datatype ? `^^<${datatype}>` : ''}`;
}

/** The evaluator's and Comunica's answers to `text` for one reader, compared as bags; answers the evaluator's. */
async function same(text, label, files = false) {
  const ours = await evaluated(snap, text, { files });
  const theirs = await comunica(sp.d, files ? sp.filesKey : sp.readKey, S, text);
  if (typeof theirs.boolean === 'boolean') assert.equal(ours.boolean, theirs.boolean, `${label}: the ASK's answer`);
  sameAnswer(ours, theirs, label);
  return { ours, theirs };
}

describe('the star evaluator keeps bags, OPTIONAL groups, UNIONs, kept filters, hops and rights', { skip }, () => {
  before(async () => {
    sp = await openStarSpace('q961-eval-sem', S);
    iri = sp.iri;
    // S10: a string in both stored forms on prod-4; a language-tagged text and three numbers of one value's spellings on persons; a
    // knowledge statement whose object is a file, so a hop reaches a statement only file records state. Planted before the snapshot loads,
    // under predicates the space already states (the existing engine answered none of the statements of a predicate only planted rows
    // hold, on the first run of these cases).
    await plantStringTwins(sp, [['prod-4', 'textual1', 's4c three', 'plain'], ['prod-4', 'textual1', 's4c three', 'typed']]);
    await plant([
      [`I${sp.at('person-3')}`, iri.text, lit('quartz hop', '', 'en')],
      [`I${sp.at('person-4')}`, iri.num3, lit('05', `${XSD}integer`)],
      [`I${sp.at('person-5')}`, iri.num3, lit('5.0', `${XSD}decimal`)],
      [`I${sp.at('person-6')}`, iri.num3, lit('5', `${XSD}integer`)],
      [`I${sp.at('prod-60')}`, iri.knows, sp.keyOf(sp.fileRows[0].s)],
    ]);
    snap = await snapshotOf(S);
  });
  after(async () => { await sp?.d.close(); });

  it('a duplicate row Comunica keeps, the evaluator keeps', async () => {
    const { ours } = await same(`SELECT ?product WHERE { ?product <${iri.feature}> ?f . ?product <${iri.productType}> <${iri.types[0]}> }`, 'bag');
    assert.ok(ours.rows.length > new Set(ours.rows.map(r => r[0])).size, 'the answer holds a product more than once');
  });

  it('OPTIONAL groups are left joins, one pattern or two, each group on its own', async () => {
    const { ours } = await same(`SELECT ?review ?r1 ?r2 ?d WHERE { ?review <${iri.reviewDay}> ?d .
      OPTIONAL { ?review <${iri.rating1}> ?r1 } OPTIONAL { ?review <${iri.rating2}> ?r2 . ?review <${iri.rating3}> ?r3 } }`, 'optional');
    assert.ok(ours.rows.some(r => r[1] === '-') && ours.rows.some(r => r[1] !== '-'), 'some reviews have rating1 and some do not');
    assert.ok(ours.rows.some(r => r[2] === '-') && ours.rows.some(r => r[2] !== '-'), 'some reviews bind the two-pattern group and some do not');
  });

  it('!bound over an OPTIONAL group keeps only the rows the group did not bind', async () => {
    const { ours } = await same(`SELECT ?product ?n1 WHERE { ?product <${iri.num1}> ?n1 . OPTIONAL { ?product <${iri.num3}> ?n3 } FILTER (!bound(?n3)) }`, '!bound');
    assert.ok(ours.rows.length > 0, 'some products have no numeric3');
  });

  it('UNION concatenates its branches, a row in both twice', async () => {
    const { ours } = await same(`SELECT ?product WHERE { { ?product <${iri.productType}> <${iri.types[0]}> . ?product <${iri.num1}> ?a . FILTER (?a > 100) }
      UNION { ?product <${iri.productType}> <${iri.types[0]}> . ?product <${iri.num2}> ?b . FILTER (?b > 100) } }`, 'union');
    assert.ok(ours.rows.length > new Set(ours.rows.map(r => r[0])).size, 'a product in both branches is there twice');
  });

  it('langMatches keeps the texts of the asked language, and != a constant keeps every other subject', async () => {
    const { ours } = await same(`SELECT ?review ?text WHERE { ?review <${iri.text}> ?text . FILTER langMatches(lang(?text), "EN") }`, 'langMatches');
    assert.ok(ours.rows.length > 0 && ours.rows.every(r => r[1].endsWith('@en')), 'only the texts tagged en');
    await same(`SELECT ?product WHERE { ?product <${iri.num1}> ?n . FILTER (?product != <${sp.at('prod-3')}>) }`, '!=');
  });

  it('a leaf hop with one object per subject reads the single-valued column; with two, the forward list', async () => {
    const one = await same(`SELECT ?review ?name WHERE { ?review <${iri.reviewer}> ?who . ?who <${iri.label}> ?name }`, 'hop, one object');
    assert.ok(one.ours.stats.hopColumn > 0 && one.ours.stats.hopForward === 0, `the label hop read the column: ${JSON.stringify(one.ours.stats)}`);
    const two = await same(`SELECT ?review ?friend WHERE { ?review <${iri.reviewer}> ?who . ?who <${iri.knows}> ?friend }`, 'hop, two objects');
    assert.ok(two.ours.stats.hopForward > 0 && two.ours.stats.hopColumn === 0, `the knows hop read the forward list: ${JSON.stringify(two.ours.stats)}`);
    const people = new Map();
    for (const [review, friend] of two.ours.rows) people.set(review, [...(people.get(review) ?? []), friend]);
    assert.ok([...people.values()].some(f => f.length === 2), 'some reviewer knows two people');
  });

  it('a statement only files state is absent without the files right and present with it', async () => {
    assert.ok(sp.fileRows.length > 0, 'the space has statements only file records state');
    const p = sp.keyOf(sp.fileRows[0].p).slice(1);
    const text = `SELECT ?f ?v WHERE { ?f <${p}> ?v }`;
    const without = await same(text, 'rights: without files', false);
    const withFiles = await same(text, 'rights: with files', true);
    assert.equal(without.ours.rows.length, 0, 'nothing of it without the files right');
    const want = sp.fileRows.filter(r => r.p === sp.fileRows[0].p).map(r => sp.keyOf(r.o));
    assert.equal(withFiles.ours.rows.length, want.length, 'every statement of it with the files right');
  });

  // S10: a hop with a constant object, the gate, and the guards they need.
  const counts = (rows, col = 0) => rows.reduce((m, r) => m.set(r[col], (m.get(r[col]) ?? 0) + 1), new Map());

  it('a hop with a constant object keeps a row once per object of the subject that reaches it', async () => {
    // A record states its kind's class and one every record has: the feature's own class is the one a product does not state.
    const classes = async (id) => (await comunica(sp.d, sp.readKey, S, `SELECT ?c WHERE { <${sp.at(id)}> <${iri.type}> ?c }`)).rows.map(r => r[0].slice(2));
    const productClasses = await classes('prod-0');
    const cls = (await classes('feat-0')).filter(c => !productClasses.includes(c));
    assert.equal(cls.length, 1, 'a feature has one class of its own');
    const { ours } = await same(`SELECT ?product WHERE { ?product <${iri.feature}> ?f . ?f <${iri.type}> <${cls[0]}> }`, 'hop-constant bag');
    assert.ok([...counts(ours.rows).values()].some(n => n >= 2), 'a product reaches the feature class through two features: two rows');
  });

  it('a hop with a string constant meets both stored forms: two rows', async () => {
    const { ours } = await same(`SELECT ?review WHERE { ?review <${iri.reviewFor}> ?p . ?p <${iri.textual1}> "s4c three" }`, 'hop-constant twin');
    assert.ok(ours.rows.length > 0, 'some review is of prod-4');
    assert.ok([...counts(ours.rows).values()].every(n => n === 2), 'each review of prod-4 twice: the plain and the xsd:string form');
  });

  it('a hop with a language-tagged constant meets the stored tag whatever its case', async () => {
    const { ours } = await same(`SELECT ?review WHERE { ?review <${iri.reviewer}> ?who . ?who <${iri.text}> "quartz hop"@EN }`, 'hop-constant language');
    assert.ok(ours.rows.length > 0, 'person-3 reviewed something');
  });

  it('a hop with a number meets its term only: 5 is neither "05" nor 5.0', async () => {
    const { ours } = await same(`SELECT ?review ?who WHERE { ?review <${iri.reviewer}> ?who . ?who <${iri.num3}> 5 }`, 'hop-constant number');
    assert.ok(ours.rows.length > 0 && ours.rows.every(r => r[1].endsWith('/person-6')), 'only the reviews of person-6, who states 5');
  });

  it('an anchored pattern with a constant object gates its branch: rows times its matches, none without one, only in its UNION branch', async () => {
    const own = (await comunica(sp.d, sp.readKey, S, `SELECT ?f WHERE { <${sp.at('prod-0')}> <${iri.feature}> ?f }`)).rows.map(r => r[0].slice(2));
    const other = [...Array(18).keys()].map(n => sp.at(`feat-${n}`)).find(f => !own.includes(f));
    const [t0, t1] = iri.types;
    const gate = (f) => `<${sp.at('prod-0')}> <${iri.feature}> <${f}>`;
    const { ours } = await same(`SELECT ?p WHERE { { ?p <${iri.productType}> <${t0}> . ${gate(own[0])} } UNION { ?p <${iri.productType}> <${t1}> . ${gate(other)} } }`, 'gate in a UNION');
    assert.ok(ours.rows.length > 0, 'the open gate answers its branch');
    await same(`ASK { ?p <${iri.productType}> <${t0}> . ${gate(other)} }`, 'gate closed, ASK');
    assert.equal((await evaluated(snap, `ASK { ?p <${iri.productType}> <${t0}> . ${gate(other)} }`)).boolean, false);
    assert.equal((await evaluated(snap, `ASK { { ?p <${iri.productType}> <${t0}> . ${gate(other)} } UNION { ?p <${iri.productType}> <${t1}> } }`)).boolean, true);
    const twice = await same(`SELECT ?p WHERE { ?p <${iri.productType}> <${t0}> . <${sp.at('prod-4')}> <${iri.textual1}> "s4c three" }`, 'gate matched twice');
    assert.ok([...counts(twice.ours.rows).values()].every(n => n === 2), 'a gate its subject holds in two stored forms doubles each row');
  });

  it('a hop with a constant object reads a statement only file records state with the files right alone', async () => {
    const r = sp.fileRows[0];
    const text = `SELECT ?s WHERE { ?s <${iri.knows}> ?f . ?f <${sp.keyOf(r.p).slice(1)}> ${sparqlOf(sp.keyOf(r.o))} }`;
    const without = await same(text, 'hop-constant rights: without files', false);
    const withFiles = await same(text, 'hop-constant rights: with files', true);
    assert.equal(without.ours.rows.length, 0, 'nothing without the files right');
    assert.ok(withFiles.ours.rows.length > 0, 'prod-60 with the files right');
  });

  it('a constant, a predicate or an anchored subject the dictionary does not hold answers empty, never an error', async () => {
    const { ours } = await same(`SELECT ?review WHERE { ?review <${iri.reviewFor}> ?p . ?p <${iri.productType}> <http://e/q961/no-such-type> }`, 'unknown hop constant');
    assert.equal(ours.rows.length, 0);
    await same(`SELECT ?review WHERE { ?review <${iri.reviewFor}> ?p . ?p <http://e/q961/no-such-p> <${iri.types[0]}> }`, 'unknown hop predicate');
    await same(`SELECT ?p WHERE { ?p <${iri.productType}> <${iri.types[0]}> . <http://e/q961/nobody> <${iri.feature}> <${sp.at('feat-0')}> }`, 'unknown gate subject');
    await same(`SELECT ?p ?v WHERE { ?p <${iri.feature}> ?v . <http://e/q961/nobody> <${iri.feature}> ?v }`, 'unknown anchored subject');
  });

  it('a planned pattern the branch compiler does not consume sends the plan to the existing engine (StarUnsupported)', async () => {
    const { evaluateStar, StarUnsupported } = await evaluatorModule();
    const plan = await planOf(`SELECT ?review WHERE { ?review <${iri.reviewFor}> ?p . ?p <${iri.productType}> ?t }`);
    plan.branches[0].patterns[1].kind = 'chain';
    await assert.rejects(evaluateStar(plan, snap, { files: false, cap: 1_000_000, deadline: Date.now() + 60_000 }),
      (e) => e instanceof StarUnsupported && e.reason === 'plan-pattern');
  });
});
