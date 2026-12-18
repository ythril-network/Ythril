/**
 * The star router sorts each of the eleven BSBM Explore queries, bound with the harness's parameters, as the design says (Q-961, slice S3;
 * design "BSBM table": the fast path takes Q1, Q3, Q4, Q5 and Q8, and leaves Q2, Q7, Q9, Q10, Q11 and Q12 on Comunica).
 *
 * ## The rule
 *
 * - **Star** (a plan): Q1 (a star with a numeric range), Q3 (a star with two ranges, an OPTIONAL group and `!bound`), Q4 (a UNION of two
 *   stars, one range each, OFFSET 5), Q5 (a star anchored on a fixed product), Q8 (a star with one leaf hop and four OPTIONAL groups).
 * - **Not star** (a reason code): Q2 `two-star-variables` (the product is a constant, so its producer and its feature are two roots), Q7
 *   `no-star-variable` (no required pattern has a variable subject), Q9 `describe`, Q11 `variable-predicate`, Q12 `construct`.
 * - **Planned, answered by Comunica** (S10): Q10, its vendor tested against a constant country (refused `hop-constant-object` until S10), is
 *   a plan with a hop of a constant object; its ORDER BY key is an expression, which the evaluator refuses (`StarUnsupported`), so the
 *   query still runs on Comunica.
 *
 * The texts are the Explore queries of the pinned BSBM Tools archive (benchmarks/rdf/pin.json, sha256 40f5e59b...), kept here as written there
 * because a CI run has no archive; when `BSBM_TOOLS_DIR` names the extracted archive, the texts are compared with its files first, so a copy
 * that drifted is found. Parameters are bound with the harness's own `substitute` (benchmarks/rdf/params.mjs): a placeholder with no value,
 * or a value with no placeholder, throws there.
 *
 * ## Seen red
 *
 * On cf6eb620a (no router): every case fails at the import of `server/dist/rdf/star/plan.js` (ERR_MODULE_NOT_FOUND).
 *
 * Run: npm run build:server, then node --test testing/standalone/the-star-router-sorts-every-bsbm-explore-query-as-the-design-expects.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { placeholders, substitute } from '../../benchmarks/rdf/params.mjs';
import { algebraOf, ONE_MEMBER, starPlanOf, summary } from './_star-router.mjs';

const BSBM = 'http://www4.wiwiss.fu-berlin.de/bizer/bsbm/v01/';
const XSD = 'http://www.w3.org/2001/XMLSchema#';

/** The values the driver would draw: the harness binds each placeholder by name. */
const VALUES = {
  ProductType: `<${BSBM}instances/ProductType12>`,
  ProductFeature1: `<${BSBM}instances/ProductFeature101>`,
  ProductFeature2: `<${BSBM}instances/ProductFeature102>`,
  ProductFeature3: `<${BSBM}instances/ProductFeature103>`,
  ProductXYZ: `<${BSBM}instances/dataFromProducer6/Product272>`,
  ReviewXYZ: `<${BSBM}instances/dataFromRatingSite1/Review410>`,
  OfferXYZ: `<${BSBM}instances/dataFromVendor3/Offer1250>`,
  x: '288',
  y: '1720',
  currentDate: `"2008-06-20T00:00:00"^^<${XSD}dateTime>`,
};

const EXPLORE = {
  Q1: `PREFIX bsbm-inst: <http://www4.wiwiss.fu-berlin.de/bizer/bsbm/v01/instances/>
PREFIX bsbm: <http://www4.wiwiss.fu-berlin.de/bizer/bsbm/v01/vocabulary/>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
PREFIX rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>

SELECT DISTINCT ?product ?label
WHERE {
    ?product rdfs:label ?label .
    ?product a %ProductType% .
    ?product bsbm:productFeature %ProductFeature1% .
    ?product bsbm:productFeature %ProductFeature2% .
    ?product bsbm:productPropertyNumeric1 ?value1 .
	FILTER (?value1 > %x%)
	}
ORDER BY ?label
LIMIT 10`,
  Q2: `PREFIX bsbm-inst: <http://www4.wiwiss.fu-berlin.de/bizer/bsbm/v01/instances/>
PREFIX bsbm: <http://www4.wiwiss.fu-berlin.de/bizer/bsbm/v01/vocabulary/>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
PREFIX dc: <http://purl.org/dc/elements/1.1/>

SELECT ?label ?comment ?producer ?productFeature ?propertyTextual1 ?propertyTextual2 ?propertyTextual3
 ?propertyNumeric1 ?propertyNumeric2 ?propertyTextual4 ?propertyTextual5 ?propertyNumeric4
WHERE {
    %ProductXYZ% rdfs:label ?label .
    %ProductXYZ% rdfs:comment ?comment .
    %ProductXYZ% bsbm:producer ?p .
    ?p rdfs:label ?producer .
    %ProductXYZ% dc:publisher ?p .
    %ProductXYZ% bsbm:productFeature ?f .
    ?f rdfs:label ?productFeature .
    %ProductXYZ% bsbm:productPropertyTextual1 ?propertyTextual1 .
    %ProductXYZ% bsbm:productPropertyTextual2 ?propertyTextual2 .
    %ProductXYZ% bsbm:productPropertyTextual3 ?propertyTextual3 .
    %ProductXYZ% bsbm:productPropertyNumeric1 ?propertyNumeric1 .
    %ProductXYZ% bsbm:productPropertyNumeric2 ?propertyNumeric2 .
    OPTIONAL { %ProductXYZ% bsbm:productPropertyTextual4 ?propertyTextual4 }
    OPTIONAL { %ProductXYZ% bsbm:productPropertyTextual5 ?propertyTextual5 }
    OPTIONAL { %ProductXYZ% bsbm:productPropertyNumeric4 ?propertyNumeric4 }
}`,
  Q3: `PREFIX bsbm-inst: <http://www4.wiwiss.fu-berlin.de/bizer/bsbm/v01/instances/>
PREFIX bsbm: <http://www4.wiwiss.fu-berlin.de/bizer/bsbm/v01/vocabulary/>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
PREFIX rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>

SELECT ?product ?label
WHERE {
    ?product rdfs:label ?label .
    ?product a %ProductType% .
	?product bsbm:productFeature %ProductFeature1% .
	?product bsbm:productPropertyNumeric1 ?p1 .
	FILTER ( ?p1 > %x% )
	?product bsbm:productPropertyNumeric3 ?p3 .
	FILTER (?p3 < %y% )
    OPTIONAL {
        ?product bsbm:productFeature %ProductFeature2% .
        ?product rdfs:label ?testVar }
    FILTER (!bound(?testVar))
}
ORDER BY ?label
LIMIT 10
`,
  Q4: `PREFIX bsbm-inst: <http://www4.wiwiss.fu-berlin.de/bizer/bsbm/v01/instances/>
PREFIX bsbm: <http://www4.wiwiss.fu-berlin.de/bizer/bsbm/v01/vocabulary/>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
PREFIX rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>

SELECT DISTINCT ?product ?label ?propertyTextual
WHERE {
    {
       ?product rdfs:label ?label .
       ?product rdf:type %ProductType% .
       ?product bsbm:productFeature %ProductFeature1% .
	   ?product bsbm:productFeature %ProductFeature2% .
       ?product bsbm:productPropertyTextual1 ?propertyTextual .
	   ?product bsbm:productPropertyNumeric1 ?p1 .
	   FILTER ( ?p1 > %x% )
    } UNION {
       ?product rdfs:label ?label .
       ?product rdf:type %ProductType% .
       ?product bsbm:productFeature %ProductFeature1% .
	   ?product bsbm:productFeature %ProductFeature3% .
       ?product bsbm:productPropertyTextual1 ?propertyTextual .
	   ?product bsbm:productPropertyNumeric2 ?p2 .
	   FILTER ( ?p2> %y% )
    }
}
ORDER BY ?label
OFFSET 5
LIMIT 10`,
  Q5: `PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
PREFIX rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>
PREFIX bsbm: <http://www4.wiwiss.fu-berlin.de/bizer/bsbm/v01/vocabulary/>

SELECT DISTINCT ?product ?productLabel
WHERE {
	?product rdfs:label ?productLabel .
    FILTER (%ProductXYZ% != ?product)
	%ProductXYZ% bsbm:productFeature ?prodFeature .
	?product bsbm:productFeature ?prodFeature .
	%ProductXYZ% bsbm:productPropertyNumeric1 ?origProperty1 .
	?product bsbm:productPropertyNumeric1 ?simProperty1 .
	FILTER (?simProperty1 < (?origProperty1 + 120) && ?simProperty1 > (?origProperty1 - 120))
	%ProductXYZ% bsbm:productPropertyNumeric2 ?origProperty2 .
	?product bsbm:productPropertyNumeric2 ?simProperty2 .
	FILTER (?simProperty2 < (?origProperty2 + 170) && ?simProperty2 > (?origProperty2 - 170))
}
ORDER BY ?productLabel
LIMIT 5`,
  Q7: `PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
PREFIX rev: <http://purl.org/stuff/rev#>
PREFIX foaf: <http://xmlns.com/foaf/0.1/>
PREFIX bsbm: <http://www4.wiwiss.fu-berlin.de/bizer/bsbm/v01/vocabulary/>
PREFIX dc: <http://purl.org/dc/elements/1.1/>

SELECT ?productLabel ?offer ?price ?vendor ?vendorTitle ?review ?revTitle
       ?reviewer ?revName ?rating1 ?rating2
WHERE {
	%ProductXYZ% rdfs:label ?productLabel .
    OPTIONAL {
        ?offer bsbm:product %ProductXYZ% .
		?offer bsbm:price ?price .
		?offer bsbm:vendor ?vendor .
		?vendor rdfs:label ?vendorTitle .
        ?vendor bsbm:country <http://downlode.org/rdf/iso-3166/countries#DE> .
        ?offer dc:publisher ?vendor .
        ?offer bsbm:validTo ?date .
        FILTER (?date > %currentDate% )
    }
    OPTIONAL {
	?review bsbm:reviewFor %ProductXYZ% .
	?review rev:reviewer ?reviewer .
	?reviewer foaf:name ?revName .
	?review dc:title ?revTitle .
    OPTIONAL { ?review bsbm:rating1 ?rating1 . }
    OPTIONAL { ?review bsbm:rating2 ?rating2 . }
    }
}`,
  Q8: `PREFIX bsbm: <http://www4.wiwiss.fu-berlin.de/bizer/bsbm/v01/vocabulary/>
PREFIX dc: <http://purl.org/dc/elements/1.1/>
PREFIX rev: <http://purl.org/stuff/rev#>
PREFIX foaf: <http://xmlns.com/foaf/0.1/>

SELECT ?title ?text ?reviewDate ?reviewer ?reviewerName ?rating1 ?rating2 ?rating3 ?rating4
WHERE {
	?review bsbm:reviewFor %ProductXYZ% .
	?review dc:title ?title .
	?review rev:text ?text .
	FILTER langMatches( lang(?text), "EN" )
	?review bsbm:reviewDate ?reviewDate .
	?review rev:reviewer ?reviewer .
	?reviewer foaf:name ?reviewerName .
	OPTIONAL { ?review bsbm:rating1 ?rating1 . }
	OPTIONAL { ?review bsbm:rating2 ?rating2 . }
	OPTIONAL { ?review bsbm:rating3 ?rating3 . }
	OPTIONAL { ?review bsbm:rating4 ?rating4 . }
}
ORDER BY DESC(?reviewDate)
LIMIT 20`,
  Q9: `PREFIX rev: <http://purl.org/stuff/rev#>

DESCRIBE ?x
WHERE { %ReviewXYZ% rev:reviewer ?x }`,
  Q10: `PREFIX bsbm: <http://www4.wiwiss.fu-berlin.de/bizer/bsbm/v01/vocabulary/>
PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>
PREFIX dc: <http://purl.org/dc/elements/1.1/>

SELECT DISTINCT ?offer ?price
WHERE {
	?offer bsbm:product %ProductXYZ% .
	?offer bsbm:vendor ?vendor .
    ?offer dc:publisher ?vendor .
	?vendor bsbm:country <http://downlode.org/rdf/iso-3166/countries#US> .
	?offer bsbm:deliveryDays ?deliveryDays .
	FILTER (?deliveryDays <= 3)
	?offer bsbm:price ?price .
    ?offer bsbm:validTo ?date .
    FILTER (?date > %currentDate% )
}
ORDER BY xsd:double(str(?price))
LIMIT 10`,
  Q11: `SELECT ?property ?hasValue ?isValueOf
WHERE {
  { %OfferXYZ% ?property ?hasValue }
  UNION
  { ?isValueOf ?property %OfferXYZ% }
}
`,
  Q12: `PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
PREFIX rev: <http://purl.org/stuff/rev#>
PREFIX foaf: <http://xmlns.com/foaf/0.1/>
PREFIX bsbm: <http://www4.wiwiss.fu-berlin.de/bizer/bsbm/v01/vocabulary/>
PREFIX bsbm-export: <http://www4.wiwiss.fu-berlin.de/bizer/bsbm/v01/vocabulary/export/>
PREFIX dc: <http://purl.org/dc/elements/1.1/>

CONSTRUCT {  %OfferXYZ% bsbm-export:product ?productURI .
             %OfferXYZ% bsbm-export:productlabel ?productlabel .
             %OfferXYZ% bsbm-export:vendor ?vendorname .
             %OfferXYZ% bsbm-export:vendorhomepage ?vendorhomepage .
             %OfferXYZ% bsbm-export:offerURL ?offerURL .
             %OfferXYZ% bsbm-export:price ?price .
             %OfferXYZ% bsbm-export:deliveryDays ?deliveryDays .
             %OfferXYZ% bsbm-export:validuntil ?validTo }
WHERE { %OfferXYZ% bsbm:product ?productURI .
        ?productURI rdfs:label ?productlabel .
        %OfferXYZ% bsbm:vendor ?vendorURI .
        ?vendorURI rdfs:label ?vendorname .
        ?vendorURI foaf:homepage ?vendorhomepage .
        %OfferXYZ% bsbm:offerWebpage ?offerURL .
        %OfferXYZ% bsbm:price ?price .
        %OfferXYZ% bsbm:deliveryDays ?deliveryDays .
        %OfferXYZ% bsbm:validTo ?validTo }`,
};

/** The query bound the way the harness binds it: only the placeholders the template has, each from VALUES by name. */
function bound(name) {
  const template = EXPLORE[name];
  const values = Object.fromEntries(placeholders(template).map((p) => [p, VALUES[p] ?? assert.fail(`${name}: no value for ${p}`)]));
  return substitute(template, values);
}

const kinds = (patterns) => patterns.map((p) => p.split(' ')[0]);
const plansOf = async (name) => {
  const got = starPlanOf(await algebraOf(bound(name)), ONE_MEMBER);
  assert.ok('plan' in got, `${name} was refused: ${JSON.stringify(got)}`);
  return got.plan;
};

describe('the star router sorts each BSBM Explore query as the design says', () => {
  const dir = process.env['BSBM_TOOLS_DIR'];
  const archived = dir !== undefined && existsSync(join(dir, 'queries', 'explore', 'query1.txt'));
  it('the texts kept here are the archive\'s own', { skip: archived ? false : 'expected-in-ci: BSBM archive not fetched — BSBM_TOOLS_DIR names no extracted archive' }, () => {
    for (const name of Object.keys(EXPLORE)) {
      const file = readFileSync(join(dir, 'queries', 'explore', `query${name.slice(1)}.txt`), 'utf8');
      // Line endings and the spaces at a line's end are the checkout's (a repository linter strips them), not the text's.
      const plain = (text) => text.replace(/\r\n/g, '\n').replace(/[ \t]+$/gm, '').trim();
      assert.equal(plain(EXPLORE[name]), plain(file), name);
    }
  });

  it('the eleven queries are the Explore set without Q6', () => {
    assert.deepEqual(Object.keys(EXPLORE), ['Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q7', 'Q8', 'Q9', 'Q10', 'Q11', 'Q12']);
  });

  it('Q1 is a star: five patterns, one pushed range, DISTINCT, ranked by label', async () => {
    const s = summary(await plansOf('Q1'));
    assert.equal(s.star, 'product');
    assert.deepEqual(kinds(s.branches[0].patterns), ['star', 'star', 'star', 'star', 'star']);
    assert.deepEqual(s.branches[0].filters, ['push ?value1 > 288^^xsd:integer numeric @4']);
    assert.deepEqual([s.distinct, s.limit, s.offset], [true, 10, 0]);
    assert.deepEqual(s.order, { mode: 'rank', keys: ['?label'], rank: '<http://www.w3.org/2000/01/rdf-schema#label>' });
  });

  it('Q3 is a star: two pushed ranges, the !bound kept, one OPTIONAL group of two patterns, ranked by label', async () => {
    const s = summary(await plansOf('Q3'));
    assert.deepEqual(s.branches[0].filters, ['push ?p1 > 288^^xsd:integer numeric @3', 'push ?p3 < 1720^^xsd:integer numeric @4', 'keep not-a-comparison']);
    assert.deepEqual(s.branches[0].optionals.map((g) => g.length), [2]);
    assert.equal(s.order.mode, 'rank');
  });

  it('Q4 is a UNION of two stars over ?product, one pushed range each, OFFSET 5 LIMIT 10, ranked by label', async () => {
    const s = summary(await plansOf('Q4'));
    assert.equal(s.star, 'product');
    assert.deepEqual(s.branches.map((b) => b.filters), [['push ?p1 > 288^^xsd:integer numeric @5'], ['push ?p2 > 1720^^xsd:integer numeric @5']]);
    assert.deepEqual([s.distinct, s.offset, s.limit], [true, 5, 10]);
    assert.equal(s.order.mode, 'rank');
  });

  it('Q5 is a star anchored on the fixed product: three anchored patterns, every filter kept', async () => {
    const s = summary(await plansOf('Q5'));
    assert.equal(s.star, 'product');
    assert.deepEqual(kinds(s.branches[0].patterns), ['star', 'anchored', 'star', 'anchored', 'star', 'anchored', 'star']);
    assert.deepEqual(s.branches[0].filters, ['keep not-a-range-operator', 'keep not-a-constant', 'keep not-a-constant', 'keep not-a-constant', 'keep not-a-constant']);
    assert.equal(s.order.mode, 'rank');
  });

  it('Q8 is a star with one leaf hop and four OPTIONAL groups, ranked by review date, descending', async () => {
    const s = summary(await plansOf('Q8'));
    assert.equal(s.star, 'review');
    assert.deepEqual(kinds(s.branches[0].patterns), ['star', 'star', 'star', 'star', 'star', 'hop']);
    assert.equal(s.branches[0].optionals.length, 4);
    assert.deepEqual(s.branches[0].filters, ['keep not-a-comparison']);
    assert.deepEqual([s.order.mode, s.order.keys, s.limit], ['rank', ['desc ?reviewDate'], 20]);
  });

  it('Q10 is planned since S10: the vendor tested against a constant country is a hop with a constant object; its ORDER BY is an expression', async () => {
    const s = summary(await plansOf('Q10'));
    assert.equal(s.star, 'offer');
    assert.deepEqual(kinds(s.branches[0].patterns), ['star', 'star', 'star', 'hop', 'star', 'star', 'star']);
    assert.equal(s.branches[0].patterns[3], 'hop ?vendor <http://www4.wiwiss.fu-berlin.de/bizer/bsbm/v01/vocabulary/country> <http://downlode.org/rdf/iso-3166/countries#US>');
    // The evaluator answers no expression key (`StarUnsupported('order-expression')`), so the query still runs on Comunica.
    assert.deepEqual(s.order, { mode: 'full', keys: ['expression'] });
  });

  const REFUSED = [
    ['Q2', 'two-star-variables'], ['Q7', 'no-star-variable'], ['Q9', 'describe'], ['Q11', 'variable-predicate'], ['Q12', 'construct'],
  ];
  for (const [name, code] of REFUSED) {
    it(`${name} stays on Comunica: ${code}`, async () => {
      assert.deepEqual(starPlanOf(await algebraOf(bound(name)), ONE_MEMBER), { refused: code });
    });
  }
});
