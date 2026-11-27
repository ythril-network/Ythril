/**
 * The star evaluator answers each BSBM star query exactly as Comunica does over the same space (Q-961, slice S4, contract rows 1 to 5;
 * `server/src/rdf/star/evaluate.ts`). This is the floor: a fast wrong answer is worse than a slow right one.
 *
 * ## The rule
 *
 * For each BSBM Explore query the router sends to the engine (Q1, Q3, Q4 a UNION of two stars, Q5 anchored on a product, Q8 with a leaf hop
 * and four OPTIONAL groups), written in the space's own addresses, and for at least fifty parameter draws each from a seeded generator over
 * the space's data, the evaluator's rows over the space's star snapshot are rows Comunica gives over the SPARQL door: equal as bags, and for
 * an ordered query in the same order, ties compared tie-aware (`_star-evaluator.mjs`, `sameAnswer`). Q8 is drawn twice: as BSBM writes it
 * (its `langMatches` filter keeps the texts tagged `en`) and without that filter, so its hop and OPTIONAL groups meet many rows.
 *
 * ## Seen red
 *
 * On e45dd64f6 (no evaluator), the space seeded and indexed: every case fails at the import of `server/dist/rdf/star/evaluate.js`
 * (ERR_MODULE_NOT_FOUND).
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/the-star-evaluator-answers-each-bsbm-star-query-as-comunica-does-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openStarSpace, snapshotOf, comunica, evaluated, sameAnswer, unsliced, seeded } from './_star-evaluator.mjs';

const skip = await mongoSkipReason();
const S = 'q961-eval-bsbm';
const DRAWS = 50;
let sp, snap, facts;

const pickOf = (rnd) => (xs) => xs[Math.floor(rnd() * xs.length)];

/** The five star queries in the space's addresses, each a function of its parameters; `key` is the ORDER BY column, `offset` and `limit` the slice. */
function templates(iri) {
  const q1 = (p) => `SELECT DISTINCT ?product ?label WHERE {
  ?product <${iri.label}> ?label .
  ?product <${iri.productType}> <${p.type}> .
  ?product <${iri.feature}> <${p.f1}> .
  ?product <${iri.feature}> <${p.f2}> .
  ?product <${iri.num1}> ?value1 .
  FILTER (?value1 > ${p.x})
} ORDER BY ?label LIMIT 10`;
  const q3 = (p) => `SELECT ?product ?label WHERE {
  ?product <${iri.label}> ?label .
  ?product <${iri.productType}> <${p.type}> .
  ?product <${iri.feature}> <${p.f1}> .
  ?product <${iri.num1}> ?p1 .
  FILTER ( ?p1 > ${p.x} )
  ?product <${iri.num3}> ?p3 .
  FILTER (?p3 < ${p.y} )
  OPTIONAL { ?product <${iri.feature}> <${p.f2}> . ?product <${iri.label}> ?testVar }
  FILTER (!bound(?testVar))
} ORDER BY ?label LIMIT 10`;
  const q4 = (p) => `SELECT DISTINCT ?product ?label ?propertyTextual WHERE {
  { ?product <${iri.label}> ?label . ?product <${iri.productType}> <${p.type}> . ?product <${iri.feature}> <${p.f1}> . ?product <${iri.feature}> <${p.f2}> .
    ?product <${iri.textual1}> ?propertyTextual . ?product <${iri.num1}> ?p1 . FILTER ( ?p1 > ${p.x} ) }
  UNION
  { ?product <${iri.label}> ?label . ?product <${iri.productType}> <${p.type}> . ?product <${iri.feature}> <${p.f1}> . ?product <${iri.feature}> <${p.f3}> .
    ?product <${iri.textual1}> ?propertyTextual . ?product <${iri.num2}> ?p2 . FILTER ( ?p2 > ${p.y} ) }
} ORDER BY ?label OFFSET 5 LIMIT 10`;
  const q5 = (p) => `SELECT DISTINCT ?product ?productLabel WHERE {
  ?product <${iri.label}> ?productLabel .
  FILTER (<${p.product}> != ?product)
  <${p.product}> <${iri.feature}> ?prodFeature .
  ?product <${iri.feature}> ?prodFeature .
  <${p.product}> <${iri.num1}> ?origProperty1 .
  ?product <${iri.num1}> ?simProperty1 .
  FILTER (?simProperty1 < (?origProperty1 + 120) && ?simProperty1 > (?origProperty1 - 120))
  <${p.product}> <${iri.num2}> ?origProperty2 .
  ?product <${iri.num2}> ?simProperty2 .
  FILTER (?simProperty2 < (?origProperty2 + 170) && ?simProperty2 > (?origProperty2 - 170))
} ORDER BY ?productLabel LIMIT 5`;
  const q8 = (lang) => (p) => `SELECT ?title ?text ?reviewDate ?reviewer ?reviewerName ?rating1 ?rating2 ?rating3 ?rating4 WHERE {
  ?review <${iri.reviewFor}> <${p.product}> .
  ?review <${iri.title}> ?title .
  ?review <${iri.text}> ?text .
  ${lang ? 'FILTER langMatches( lang(?text), "EN" )' : ''}
  ?review <${iri.reviewDay}> ?reviewDate .
  ?review <${iri.reviewer}> ?reviewer .
  ?reviewer <${iri.label}> ?reviewerName .
  OPTIONAL { ?review <${iri.rating1}> ?rating1 . }
  OPTIONAL { ?review <${iri.rating2}> ?rating2 . }
  OPTIONAL { ?review <${iri.rating3}> ?rating3 . }
  OPTIONAL { ?review <${iri.rating4}> ?rating4 . }
} ORDER BY DESC(?reviewDate) LIMIT 20`;
  return {
    Q1: { text: q1, key: 1, offset: 0, limit: 10 },
    Q3: { text: q3, key: 1, offset: 0, limit: 10 },
    Q4: { text: q4, key: 1, offset: 5, limit: 10 },
    Q5: { text: q5, key: 1, offset: 0, limit: 5 },
    Q8: { text: q8(true), key: 2, offset: 0, limit: 20 },
    'Q8 without langMatches': { text: q8(false), key: 2, offset: 0, limit: 20 },
  };
}

/** One draw of every placeholder, from the space's own products: a type and features of one product, so most draws find rows. */
function draw(rnd) {
  const pick = pickOf(rnd);
  const product = pick(facts.products.slice(0, 30));
  const own = facts.features.get(product);
  const anyFeature = () => pick([...facts.allFeatures]);
  return {
    product, type: rnd() < 0.85 ? facts.type.get(product) : pick(sp.iri.types),
    f1: pick(own), f2: rnd() < 0.7 ? pick(own) : anyFeature(), f3: rnd() < 0.7 ? pick(own) : anyFeature(),
    x: Math.floor(rnd() * 400), y: 100 + Math.floor(rnd() * 400),
  };
}

describe('the star evaluator answers each BSBM star query as Comunica does', { skip }, () => {
  before(async () => {
    sp = await openStarSpace('q961-eval-bsbm', S);
    snap = await snapshotOf(S);
    const all = await comunica(sp.d, sp.readKey, S, `SELECT ?p ?t ?f WHERE { ?p <${sp.iri.productType}> ?t . ?p <${sp.iri.feature}> ?f }`);
    facts = { type: new Map(), features: new Map(), allFeatures: new Set(), products: [] };
    for (const [p, t, f] of all.rows) {
      const [product, type, feature] = [p, t, f].map(x => x.slice(2));
      if (!sp.iri.types.includes(type)) continue;
      facts.type.set(product, type);
      facts.features.set(product, [...(facts.features.get(product) ?? []), feature]);
      facts.allFeatures.add(feature);
    }
    facts.products = sp.products.map(sp.at).filter(p => facts.features.has(p));
    assert.ok(facts.products.length >= 60, 'the space holds the products the draws read');
  });
  after(async () => { await sp?.d.close(); });

  for (const name of ['Q1', 'Q3', 'Q4', 'Q5', 'Q8', 'Q8 without langMatches']) {
    it(`${name}: ${DRAWS} draws answer as Comunica answers, ordered tie-aware`, async () => {
      const t = templates(sp.iri)[name];
      const rnd = seeded(name.length * 7919 + name.charCodeAt(1));
      let nonEmpty = 0;
      for (let i = 0; i < DRAWS; i++) {
        const text = t.text(draw(rnd));
        const ours = await evaluated(snap, text);
        const theirs = await comunica(sp.d, sp.readKey, S, text);
        const whole = await comunica(sp.d, sp.readKey, S, unsliced(text));
        sameAnswer(ours, theirs, `${name} draw ${i}`, { key: t.key, offset: t.offset, limit: t.limit }, whole);
        if (theirs.rows.length > 0) nonEmpty++;
      }
      assert.ok(nonEmpty >= DRAWS / 5, `${name}: at least a fifth of the draws have rows (${nonEmpty})`);
    });
  }
});
