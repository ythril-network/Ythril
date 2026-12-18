/**
 * The star-query generator of the RDF benchmark is seeded and reproducible, and every query it writes parses and is a star the router
 * accepts, with each feature it claims present in the router's plan (Q-961, LUBM arm, contract row 3: `benchmarks/rdf/star-queries.mjs`).
 *
 * ## The rule
 *
 * - **Seeded**: one seed and one vocabulary give the same queries, text for text; another seed gives other queries.
 * - **Stars only**: every query parses with the engine's own parser (`checkSparqlAlgebra`, the one the query door runs) and the star router
 *   (`starPlanOf`, one member) answers it with a plan, never a refusal. A query the router refuses would measure Comunica twice, not the engine.
 * - **The features are real**: each feature a query claims is read back from the router's plan, not from the generator's own text: the number of
 *   required patterns (1 to 6 on the star), a constant and a variable object, a pushed numeric or temporal range, an OPTIONAL group, ORDER BY with
 *   a LIMIT, an anchored pattern, a leaf hop, DISTINCT. Over a corpus each feature the vocabulary allows occurs at least once, and so does every
 *   pattern count from 1 to 6.
 *
 * The vocabularies are two small hand-written graphs: one shaped like LUBM (classes, IRI links, plain names, no numbers) and one like BSBM
 * (numbers and dates, products with features, reviews pointing at products and people). `vocabularyOf` reads them as the benchmark reads a
 * dataset file.
 *
 * ## Seen red
 *
 * On effb5986b (no generator): every case fails at the import of `benchmarks/rdf/star-queries.mjs` (ERR_MODULE_NOT_FOUND).
 *
 * Run: npm run build:server, then node --test testing/standalone/the-star-query-generator-is-seeded-and-asks-only-stars.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { starQueries, vocabularyOf, FEATURES } from '../../benchmarks/rdf/star-queries.mjs';
import { algebraOf, ONE_MEMBER, starPlanOf } from './_star-router.mjs';

const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
const XSD = 'http://www.w3.org/2001/XMLSchema#';
const iri = (value) => ({ termType: 'NamedNode', value });
const lit = (value, datatype = `${XSD}string`) => ({ termType: 'Literal', value, language: '', datatype: { termType: 'NamedNode', value: datatype } });
const t = (s, p, o) => ({ subject: iri(s), predicate: iri(p), object: o });

/** A LUBM-shaped graph: universities, departments, students taking courses, professors teaching them; IRI links and plain strings only. */
function lubmLike() {
  const U = 'http://u.example/onto#';
  const out = [];
  for (let u = 0; u < 3; u++) out.push(t(`http://u${u}.example/`, RDF_TYPE, iri(`${U}University`)), t(`http://u${u}.example/`, `${U}name`, lit(`University${u}`)));
  for (let d = 0; d < 4; d++) {
    const dept = `http://d${d}.u0.example/`;
    out.push(t(dept, RDF_TYPE, iri(`${U}Department`)), t(dept, `${U}name`, lit(`Department${d}`)), t(dept, `${U}subOrganizationOf`, iri('http://u0.example/')));
    for (let c = 0; c < 5; c++) {
      out.push(t(`${dept}Course${c}`, RDF_TYPE, iri(`${U}Course`)), t(`${dept}Course${c}`, `${U}name`, lit(`Course${c}`)));
    }
    for (let p = 0; p < 3; p++) {
      const prof = `${dept}Professor${p}`;
      out.push(t(prof, RDF_TYPE, iri(`${U}FullProfessor`)), t(prof, `${U}name`, lit(`Professor${p}`)), t(prof, `${U}worksFor`, iri(dept)),
        t(prof, `${U}emailAddress`, lit(`Professor${p}@d${d}.example`)), t(prof, `${U}teacherOf`, iri(`${dept}Course${p}`)),
        t(prof, `${U}doctoralDegreeFrom`, iri(`http://u${p % 3}.example/`)));
    }
    for (let s = 0; s < 12; s++) {
      const st = `${dept}Student${s}`;
      out.push(t(st, RDF_TYPE, iri(`${U}UndergraduateStudent`)), t(st, `${U}name`, lit(`Student${s}`)), t(st, `${U}memberOf`, iri(dept)),
        t(st, `${U}telephone`, lit(`xxx-${d}-${s}`)), t(st, `${U}takesCourse`, iri(`${dept}Course${s % 5}`)),
        t(st, `${U}takesCourse`, iri(`${dept}Course${(s + 2) % 5}`)), t(st, `${U}advisor`, iri(`${dept}Professor${s % 3}`)));
    }
  }
  return out;
}

/** A BSBM-shaped graph: products with labels, features, numbers and a date; reviews of products by persons, with ratings and a date. */
function bsbmLike() {
  const B = 'http://b.example/voc/';
  const out = [];
  for (let f = 0; f < 8; f++) out.push(t(`http://b.example/F${f}`, RDF_TYPE, iri(`${B}ProductFeature`)), t(`http://b.example/F${f}`, `${B}label`, lit(`feature ${f}`)));
  for (let p = 0; p < 10; p++) out.push(t(`http://b.example/P${p}`, RDF_TYPE, iri(`${B}Person`)), t(`http://b.example/P${p}`, `${B}name`, lit(`person ${p}`)));
  for (let i = 0; i < 30; i++) {
    const pr = `http://b.example/Product${i}`;
    out.push(t(pr, RDF_TYPE, iri(`${B}ProductType${i % 3}`)), t(pr, `${B}label`, lit(`product ${i % 7}`)),
      t(pr, `${B}numeric1`, lit(String(1 + ((i * 37) % 500)), `${XSD}integer`)), t(pr, `${B}numeric2`, lit(String(1 + ((i * 91) % 500)), `${XSD}integer`)),
      t(pr, `${B}released`, lit(`2008-0${1 + (i % 9)}-1${i % 10}`, `${XSD}date`)));
    for (let f = 0; f < 2 + (i % 3); f++) out.push(t(pr, `${B}feature`, iri(`http://b.example/F${(i + f * 3) % 8}`)));
  }
  for (let r = 0; r < 40; r++) {
    const rv = `http://b.example/Review${r}`;
    out.push(t(rv, RDF_TYPE, iri(`${B}Review`)), t(rv, `${B}reviewFor`, iri(`http://b.example/Product${r % 30}`)),
      t(rv, `${B}reviewer`, iri(`http://b.example/P${r % 10}`)), t(rv, `${B}title`, lit(`title ${r}`)),
      t(rv, `${B}reviewDate`, lit(`2008-05-${10 + (r % 19)}T10:00:00`, `${XSD}dateTime`)));
    if (r % 3 !== 0) out.push(t(rv, `${B}rating1`, lit(String(1 + (r % 10)), `${XSD}integer`)));
  }
  return out;
}

/** The features a plan shows, read from the router's plan alone. */
function featuresOfPlan(plan) {
  const b = plan.branches[0];
  const star = b.patterns.filter(p => p.kind === 'star');
  return {
    patterns: star.length,
    constantObject: star.some(p => p.object.kind !== 'var'),
    variableObject: star.some(p => p.object.kind === 'var'),
    range: b.filters.some(f => f.pushed !== null),
    optional: b.optionals.length > 0,
    orderLimit: plan.order !== null && plan.limit !== null,
    anchored: b.patterns.some(p => p.kind === 'anchored'),
    hop: b.patterns.some(p => p.kind === 'hop'),
    distinct: plan.distinct,
  };
}

const CORPUS = 200;
const vocabularies = { lubm: vocabularyOf(lubmLike()), bsbm: vocabularyOf(bsbmLike()) };

describe('the star-query generator is seeded and asks only stars', () => {
  it('one seed gives the same queries, another seed other ones', () => {
    for (const [name, v] of Object.entries(vocabularies)) {
      const a = starQueries({ seed: 961, count: 50, vocabulary: v }).map(q => q.text);
      const b = starQueries({ seed: 961, count: 50, vocabulary: vocabularyOf(name === 'lubm' ? lubmLike() : bsbmLike()) }).map(q => q.text);
      const c = starQueries({ seed: 962, count: 50, vocabulary: v }).map(q => q.text);
      assert.equal(a.length, 50, `${name}: the count asked for`);
      assert.deepEqual(a, b, `${name}: the same seed over the same data gives the same texts`);
      assert.notDeepEqual(a, c, `${name}: another seed gives other texts`);
      assert.ok(new Set(a).size > 40, `${name}: the queries are not one query repeated`);
    }
  });

  it('every query parses and the router answers it with a plan, whose features are the ones the query claims', async () => {
    for (const [name, v] of Object.entries(vocabularies)) {
      const seen = Object.fromEntries(FEATURES.map(f => [f, 0]));
      const counts = new Set();
      for (const q of starQueries({ seed: 7, count: CORPUS, vocabulary: v })) {
        const decided = starPlanOf(await algebraOf(q.text), ONE_MEMBER);
        assert.ok('plan' in decided, `${name} ${q.id}: the router refused it (${decided.refused}):\n${q.text}`);
        const got = featuresOfPlan(decided.plan);
        assert.equal(got.patterns, q.features.patterns, `${name} ${q.id}: the star patterns the query claims:\n${q.text}`);
        for (const f of FEATURES) {
          assert.equal(got[f], q.features[f], `${name} ${q.id}: the feature ${f} as the router reads it:\n${q.text}`);
          if (got[f]) seen[f]++;
        }
        counts.add(got.patterns);
      }
      assert.deepEqual([...counts].sort(), [1, 2, 3, 4, 5, 6], `${name}: every pattern count from 1 to 6 occurs`);
      const allowed = FEATURES.filter(f => f !== 'range' || name === 'bsbm');
      for (const f of allowed) assert.ok(seen[f] > 0, `${name}: the feature ${f} occurs (${JSON.stringify(seen)})`);
    }
  });
});
