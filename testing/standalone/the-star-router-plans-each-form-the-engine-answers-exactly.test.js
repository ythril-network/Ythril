/**
 * The star router turns a parsed SPARQL query into a plan for each form the engine answers exactly, and says which filters its columns may
 * prune by and how ORDER BY is handled (Q-961, slice S3; contract rows 1, 2, 4 and 5: `server/src/rdf/star/plan.ts`, `starPlanOf`).
 *
 * ## The rule
 *
 * - **The accepted forms** (design "Star plan accepted (stage 1)"): SELECT or ASK; project, DISTINCT, slice and ORDER BY over filters and a
 *   BGP; same-subject OPTIONAL groups; a UNION of such stars over one subject variable. Each triple pattern is a star pattern (subject the star
 *   variable, constant predicate, constant or variable object), an anchored pattern (constant subject, constant predicate, variable object)
 *   or a leaf hop (subject a star pattern's object variable, constant predicate, a fresh variable for object). Since S10 a hop's object may
 *   be a constant (it reads the (p, o) posting bitmap), an anchored pattern's object may be a constant (a gate on its branch), and an
 *   anchored variable may be projected, a hop subject or the star variable (the LUBM Q7, Q8, Q12 and Q13 shapes).
 * - **A filter is pushed** (its pattern's value column or bitmaps may prune candidate subjects by it) only when it is a top-level conjunct, a
 *   comparison `< <= > >= =` of one variable with a numeric or temporal literal, and the variable is bound by exactly one required star
 *   pattern. Every other filter is kept for row-by-row evaluation, with the reason. No filter is ever dropped.
 * - **ORDER BY with LIMIT** is marked for a rank column when it has one key, that key is a variable, and the variable is one star or hop
 *   pattern's object in every branch (the same predicate in each); every other ORDER BY is marked for full evaluation.
 *
 * Each row of the tables below is a query and what its plan must say, written by hand in words; the plan is read through `summary` in
 * `_star-router.mjs`. The router is also called on a deep-frozen algebra: it must not write into what the door hands it.
 *
 * ## Seen red
 *
 * On cf6eb620a (no router): every case fails at the import of `server/dist/rdf/star/plan.js` (ERR_MODULE_NOT_FOUND). The S10 rows, on
 * 544b1990c: each fails at `refused: {"refused":"hop-constant-object"}` or `refused: {"refused":"anchored-object"}`.
 *
 * Run: npm run build:server, then node --test testing/standalone/the-star-router-plans-each-form-the-engine-answers-exactly.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { algebraOf, deepFreeze, ONE_MEMBER, planOf, PROLOGUE, starPlanOf, summary } from './_star-router.mjs';

/** The keys of `want` taken from `got`, so a row names only what it states. */
const pick = (got, want) => Object.fromEntries(Object.keys(want).map((k) => [k, got[k]]));

/** A row's expectation against the plan: top-level fields, and the branches' fields, each only where the row states them. */
function check(plan, want) {
  assert.ok('plan' in plan, `refused: ${JSON.stringify(plan)}`);
  const got = summary(plan.plan);
  const { branches, ...top } = want;
  assert.deepEqual(pick(got, top), top);
  if (branches) {
    assert.equal(got.branches.length, branches.length, 'the number of UNION branches');
    branches.forEach((b, i) => assert.deepEqual(pick(got.branches[i], b), b, `branch ${i}`));
  }
}

const FORMS = [
  ['a star of variable and constant objects', 'SELECT ?s ?l WHERE { ?s :a ?l . ?s :b :c . ?s :n 5 }', {
    form: 'select', variables: ['s', 'l'], star: 's', distinct: false, offset: 0, limit: null, order: null, filters: [],
    branches: [{
      patterns: ['star ?s :a ?l', 'star ?s :b :c', 'star ?s :n "5"^^xsd:integer'], uses: ['forward', 'posting', 'posting'], optionals: [], filters: [],
    }],
  }],
  ['an ASK', 'ASK { ?s :a ?l . ?s :b :c }', {
    form: 'ask', variables: [], star: 's', distinct: false, offset: 0, limit: null, order: null,
    branches: [{ patterns: ['star ?s :a ?l', 'star ?s :b :c'], filters: [] }],
  }],
  ['rdf:type written as a', 'SELECT ?s WHERE { ?s a :T . ?s :a ?l }', {
    branches: [{ patterns: ['star ?s rdf:type :T', 'star ?s :a ?l'], uses: ['posting', 'forward'] }],
  }],
  ['a language-tagged and a plain constant object', 'SELECT ?s WHERE { ?s :a "x"@en . ?s :b "y" }', {
    branches: [{ patterns: ['star ?s :a "x"@en', 'star ?s :b "y"^^xsd:string'] }],
  }],
  // The parser lists the variables of `SELECT *` in the order it meets them in its own walk (the object before the subject here).
  ['SELECT * names every variable of the query', 'SELECT * WHERE { ?s :a ?l }', { variables: ['l', 's'] }],
  ['DISTINCT with OFFSET and LIMIT', 'SELECT DISTINCT ?s WHERE { ?s :a ?l } OFFSET 5 LIMIT 10', { distinct: true, offset: 5, limit: 10 }],
  ['an OFFSET alone has no limit', 'SELECT ?s WHERE { ?s :a ?l } OFFSET 3', { distinct: false, offset: 3, limit: null }],
  ['REDUCED is not DISTINCT: duplicates stay', 'SELECT REDUCED ?s WHERE { ?s :a ?l }', { distinct: false }],
  ['OPTIONAL groups on the star variable, in order', 'SELECT ?s ?o1 WHERE { ?s :a ?l . OPTIONAL { ?s :o ?o1 } OPTIONAL { ?s :p ?o2 . ?s :q :k } }', {
    branches: [{ patterns: ['star ?s :a ?l'], optionals: [['star ?s :o ?o1'], ['star ?s :p ?o2', 'star ?s :q :k']], filters: [] }],
  }],
  ['a UNION of three stars over one subject variable', 'SELECT ?s WHERE { { ?s :a ?l } UNION { ?s :b ?l . ?s :c :k } UNION { ?s :d ?l } }', {
    star: 's', filters: [],
    branches: [{ patterns: ['star ?s :a ?l'] }, { patterns: ['star ?s :b ?l', 'star ?s :c :k'] }, { patterns: ['star ?s :d ?l'] }],
  }],
  ['an OPTIONAL inside a UNION branch', 'SELECT ?s WHERE { { ?s :a ?l OPTIONAL { ?s :o ?x } } UNION { ?s :b ?l } }', {
    branches: [{ patterns: ['star ?s :a ?l'], optionals: [['star ?s :o ?x']] }, { patterns: ['star ?s :b ?l'], optionals: [] }],
  }],
  ['anchored patterns, joined to the star by a shared object (the BSBM Q5 shape)',
    'SELECT ?s ?sl WHERE { ?s :l ?sl . :P :f ?feat . ?s :f ?feat . :P :n ?on . ?s :n ?sn . FILTER(:P != ?s) FILTER(?sn < (?on + 120) && ?sn > (?on - 120)) }', {
      branches: [{
        patterns: ['star ?s :l ?sl', 'anchored :P :f ?feat', 'star ?s :f ?feat', 'anchored :P :n ?on', 'star ?s :n ?sn'],
        uses: ['forward', 'forward', 'forward', 'forward', 'forward'],
        filters: ['keep not-a-range-operator', 'keep not-a-constant', 'keep not-a-constant'],
      }],
    }],
  ['a leaf hop from a star object to a fresh variable (the BSBM Q8 shape)', 'SELECT ?who ?name WHERE { ?s :r :P . ?s :by ?who . ?who :name ?name }', {
    star: 's', branches: [{ patterns: ['star ?s :r :P', 'star ?s :by ?who', 'hop ?who :name ?name'], uses: ['posting', 'forward', 'forward'] }],
  }],
  ['a leaf hop used only in a filter', 'SELECT ?s WHERE { ?s :by ?who . ?who :age ?age . FILTER(?age > 18) }', {
    branches: [{ patterns: ['star ?s :by ?who', 'hop ?who :age ?age'], filters: ['keep variable-not-star'] }],
  }],
  ['a sequence path is a leaf hop through a fresh variable', 'SELECT ?s ?l WHERE { ?s :a/:b ?l }', {
    branches: [{ patterns: ['star ?s :a ?var0', 'hop ?var0 :b ?l'] }],
  }],
  ['a property list is a leaf hop too', 'SELECT ?s ?l WHERE { ?s :a [ :b ?l ] }', {
    branches: [{ patterns: ['hop ?g_0 :b ?l', 'star ?s :a ?g_0'] }],
  }],
  ['two leaf hops from one star object', 'SELECT ?s ?n ?m WHERE { ?s :by ?who . ?who :name ?n . ?who :mail ?m }', {
    branches: [{ patterns: ['star ?s :by ?who', 'hop ?who :name ?n', 'hop ?who :mail ?m'] }],
  }],
  // S10: the forms the refusal spec held until then, each with the query it had there.
  ['a hop with a constant object reads its posting bitmap', 'SELECT ?s WHERE { ?s :a ?o . ?o :b :k }', {
    star: 's', branches: [{ patterns: ['star ?s :a ?o', 'hop ?o :b :k'], uses: ['forward', 'posting'] }],
  }],
  ['a hop with a literal object', 'SELECT ?s WHERE { ?s :a ?o . ?o :b 5 }', {
    branches: [{ patterns: ['star ?s :a ?o', 'hop ?o :b "5"^^xsd:integer'], uses: ['forward', 'posting'] }],
  }],
  ['an anchored pattern with a constant object is a gate that reads its forward list', 'SELECT ?s WHERE { ?s :a ?l . :P :b :k }', {
    branches: [{ patterns: ['star ?s :a ?l', 'anchored :P :b :k'], uses: ['forward', 'forward'] }],
  }],
  ['an anchored variable that is projected', 'SELECT ?s ?v WHERE { ?s :a ?l . :P :b ?v . ?s :c ?v }', {
    variables: ['s', 'v'], branches: [{ patterns: ['star ?s :a ?l', 'anchored :P :b ?v', 'star ?s :c ?v'] }],
  }],
  ['an anchored variable that is a hop subject', 'SELECT ?s ?n WHERE { ?s :a ?v . :P :b ?v . ?v :name ?n }', {
    branches: [{ patterns: ['star ?s :a ?v', 'anchored :P :b ?v', 'hop ?v :name ?n'] }],
  }],
  ['an anchored variable that is the star variable, projected (the LUBM Q13 shape)', 'SELECT ?X WHERE { ?X a :Person . :U0 :hasAlumnus ?X }', {
    star: 'X', variables: ['X'], branches: [{ patterns: ['star ?X rdf:type :Person', 'anchored :U0 :hasAlumnus ?X'], uses: ['posting', 'forward'] }],
  }],
  ['the LUBM Q7 shape: a hop with a constant object from an anchored, projected variable',
    'SELECT ?X ?Y WHERE { ?X a :Student . ?Y a :Course . ?X :takesCourse ?Y . :AP0 :teacherOf ?Y }', {
      star: 'X', variables: ['X', 'Y'], branches: [{
        patterns: ['star ?X rdf:type :Student', 'hop ?Y rdf:type :Course', 'star ?X :takesCourse ?Y', 'anchored :AP0 :teacherOf ?Y'],
        uses: ['posting', 'posting', 'forward', 'forward'],
      }],
    }],
  ['the LUBM Q8 shape: two hops with constant objects from one star object',
    'SELECT ?X ?Y ?Z WHERE { ?X a :Student . ?Y a :Department . ?X :memberOf ?Y . ?Y :subOrganizationOf :U0 . ?X :emailAddress ?Z }', {
      star: 'X', branches: [{
        patterns: ['star ?X rdf:type :Student', 'hop ?Y rdf:type :Department', 'star ?X :memberOf ?Y', 'hop ?Y :subOrganizationOf :U0', 'star ?X :emailAddress ?Z'],
        uses: ['posting', 'posting', 'forward', 'posting', 'forward'],
      }],
    }],
  ['the LUBM Q12 shape', 'SELECT ?X ?Y WHERE { ?X a :Chair . ?Y a :Department . ?X :worksFor ?Y . ?Y :subOrganizationOf :U0 }', {
    star: 'X', branches: [{ patterns: ['star ?X rdf:type :Chair', 'hop ?Y rdf:type :Department', 'star ?X :worksFor ?Y', 'hop ?Y :subOrganizationOf :U0'] }],
  }],
  ['a gate in one UNION branch', 'ASK { { ?s :a ?l . :P :b :k } UNION { ?s :c ?l } }', {
    form: 'ask', branches: [{ patterns: ['star ?s :a ?l', 'anchored :P :b :k'] }, { patterns: ['star ?s :c ?l'] }],
  }],
];

/** The base query the filter rows share: patterns 0 to 5 are a, b, c and d (c and d bind ?two), h (binds ?o) and the hop `?o :leaf ?leaf`. */
const FILTER_BASE = (f) => `SELECT ?s WHERE { ?s :a ?v . ?s :b ?w . ?s :c ?two . ?s :d ?two . ?s :h ?o . ?o :leaf ?leaf . OPTIONAL { ?s :opt ?ov } FILTER(${f}) }`;

const FILTERS = [
  ['an integer lower bound', '?v > 5', ['push ?v > 5^^xsd:integer numeric @0']],
  ['the literal on the left is turned around', '5 < ?v', ['push ?v > 5^^xsd:integer numeric @0']],
  ['an upper bound with a decimal', '?v <= 5.5', ['push ?v <= 5.5^^xsd:decimal numeric @0']],
  ['a dateTime bound uses the temporal column', '?w >= "2008-06-20T00:00:00"^^xsd:dateTime', ['push ?w >= 2008-06-20T00:00:00^^xsd:dateTime temporal @1']],
  ['an equality is a range of one value', '?v = 7', ['push ?v = 7^^xsd:integer numeric @0']],
  ['a range written as one conjunction is two pushed filters', '?v > 5 && ?w < 9', ['push ?v > 5^^xsd:integer numeric @0', 'push ?w < 9^^xsd:integer numeric @1']],
  ['nested conjunctions are flattened', '?v > 5 && (?w < 9 && ?two > 1)', [
    'push ?v > 5^^xsd:integer numeric @0', 'push ?w < 9^^xsd:integer numeric @1', 'keep variable-not-single']],
  ['a conjunct that is no comparison is kept beside a pushed one', '?v > 5 && regex(?w, "a")', ['push ?v > 5^^xsd:integer numeric @0', 'keep not-a-comparison']],
  ['a disjunction is one kept filter, never half pushed', '?v > 5 || ?w < 3', ['keep not-a-comparison']],
  ['a negated bound() is kept', '!bound(?ov)', ['keep not-a-comparison']],
  ['langMatches is kept', 'langMatches(lang(?v), "EN")', ['keep not-a-comparison']],
  ['an inequality is no range', '?v != 5', ['keep not-a-range-operator']],
  ['a string bound has no column', '?v > "abc"', ['keep not-a-column-type']],
  ['an ill-formed number has no column', '?v > "x"^^xsd:integer', ['keep not-a-column-type']],
  ['two variables are no constant', '?v > ?w', ['keep not-a-constant']],
  ['an expression of other variables is no constant', '?v < (?w + 1)', ['keep not-a-constant']],
  ['a variable two patterns bind is kept', '?two > 5', ['keep variable-not-single']],
  ['a variable no pattern binds is kept', '?nothing > 5', ['keep variable-not-single']],
  ['the star variable itself is kept', '?s > 5', ['keep variable-not-single']],
  ['a variable only an OPTIONAL binds is kept', '?ov > 5', ['keep variable-optional']],
  ['a leaf-hop variable is kept', '?leaf > 5', ['keep variable-not-star']],
];

describe('the star router plans each accepted form', () => {
  for (const [name, text, want] of FORMS) {
    it(name, async () => check(await planOf(text), want));
  }

  it('the filter rows: a top-level conjunct on a variable one required star pattern binds is pushed, every other filter is kept with its reason', async () => {
    for (const [name, filter, want] of FILTERS) {
      const got = await planOf(FILTER_BASE(filter));
      assert.ok('plan' in got, `${name}: refused ${JSON.stringify(got)}`);
      assert.deepEqual(summary(got.plan).branches[0].filters, want, name);
    }
  });

  it('a pushed filter marks the value column its pattern uses, and only that pattern', async () => {
    const { plan } = await planOf('SELECT ?s WHERE { ?s :a ?v . ?s :b ?w . ?s :c ?x . FILTER(?v > 5) FILTER(?w >= "2008-06-20T00:00:00"^^xsd:dateTime) }');
    assert.deepEqual(summary(plan).branches[0].uses, ['forward+numeric-column', 'forward+temporal-column', 'forward']);
  });

  it('a filter over a UNION belongs to no branch and is kept; one inside a branch is judged against that branch', async () => {
    const whole = await planOf('SELECT ?s WHERE { { ?s :a ?v } UNION { ?s :b ?v } FILTER(?v > 5) }');
    assert.deepEqual(summary(whole.plan).filters, ['keep union-scope']);
    assert.deepEqual(summary(whole.plan).branches.map((b) => b.filters), [[], []]);
    const inside = await planOf('SELECT ?s WHERE { { ?s :a ?v FILTER(?v > 5) } UNION { ?s :b ?v . ?s :c ?v FILTER(?v < 3) } }');
    assert.deepEqual(summary(inside.plan).filters, []);
    assert.deepEqual(summary(inside.plan).branches.map((b) => b.filters), [['push ?v > 5^^xsd:integer numeric @0'], ['keep variable-not-single']]);
  });

  it('a single-branch plan holds a filter written over its OPTIONAL in its branch', async () => {
    const { plan } = await planOf('SELECT ?s WHERE { ?s :a ?v OPTIONAL { ?s :o ?x } FILTER(!bound(?x)) FILTER(?v > 1) }');
    assert.deepEqual(summary(plan).filters, []);
    assert.deepEqual(summary(plan).branches[0].filters, ['keep not-a-comparison', 'push ?v > 1^^xsd:integer numeric @0']);
  });
});

/** The ORDER BY rows: the base binds ?l (pattern a) and ?w once, ?two twice, and ?ov only in an OPTIONAL. */
const ORDER_BASE = (tail) => `SELECT ?s ?l WHERE { ?s :a ?l . ?s :b ?w . ?s :c ?two . ?s :d ?two . OPTIONAL { ?s :o ?ov } } ${tail}`;

const ORDERS = [
  ['one variable key and a limit is ranked', 'ORDER BY ?l LIMIT 10', { mode: 'rank', keys: ['?l'], rank: ':a' }],
  ['a descending key is ranked, descending', 'ORDER BY DESC(?l) LIMIT 10', { mode: 'rank', keys: ['desc ?l'], rank: ':a' }],
  ['an offset and a limit are ranked', 'ORDER BY ?l OFFSET 5 LIMIT 10', { mode: 'rank', keys: ['?l'], rank: ':a' }],
  ['no limit is full evaluation', 'ORDER BY ?l', { mode: 'full', keys: ['?l'] }],
  ['an offset with no limit is full evaluation', 'ORDER BY ?l OFFSET 5', { mode: 'full', keys: ['?l'] }],
  ['two keys are full evaluation', 'ORDER BY ?l ?w LIMIT 10', { mode: 'full', keys: ['?l', '?w'] }],
  ['a key two patterns bind is full evaluation', 'ORDER BY ?two LIMIT 10', { mode: 'full', keys: ['?two'] }],
  ['a key only an OPTIONAL binds is full evaluation', 'ORDER BY ?ov LIMIT 10', { mode: 'full', keys: ['?ov'] }],
  ['an expression key is full evaluation', 'ORDER BY STR(?l) LIMIT 10', { mode: 'full', keys: ['expression'] }],
  ['the star variable as key is full evaluation', 'ORDER BY ?s LIMIT 10', { mode: 'full', keys: ['?s'] }],
];

describe('the star router marks how ORDER BY is handled', () => {
  for (const [name, tail, want] of ORDERS) {
    it(name, async () => assert.deepEqual(summary((await planOf(ORDER_BASE(tail))).plan).order, want));
  }

  it('no ORDER BY, no order', async () => assert.equal((await planOf(ORDER_BASE('LIMIT 10'))).plan.order, null));

  it('the ranked key marks its pattern for the rank column and no other', async () => {
    const { plan } = await planOf(ORDER_BASE('ORDER BY ?l LIMIT 10'));
    assert.deepEqual(summary(plan).branches[0].uses, ['forward+rank', 'forward', 'forward', 'forward']);
  });

  it('a leaf-hop variable is ranked, through the hop pattern', async () => {
    const { plan } = await planOf('SELECT ?name WHERE { ?s :by ?who . ?who :name ?name } ORDER BY ?name LIMIT 5');
    assert.deepEqual(summary(plan).order, { mode: 'rank', keys: ['?name'], rank: ':name' });
    assert.deepEqual(summary(plan).branches[0].uses, ['forward', 'forward+rank']);
  });

  it('across a UNION the key is ranked only when every branch binds it by the same predicate', async () => {
    const same = await planOf('SELECT ?s ?l WHERE { { ?s :a ?l } UNION { ?s :a ?l . ?s :b :k } } ORDER BY ?l LIMIT 3');
    assert.deepEqual(summary(same.plan).order, { mode: 'rank', keys: ['?l'], rank: ':a' });
    const other = await planOf('SELECT ?s ?l WHERE { { ?s :a ?l } UNION { ?s :b ?l } } ORDER BY ?l LIMIT 3');
    assert.deepEqual(summary(other.plan).order, { mode: 'full', keys: ['?l'] });
    const missing = await planOf('SELECT ?s ?l WHERE { { ?s :a ?l } UNION { ?s :b ?m } } ORDER BY ?l LIMIT 3');
    assert.deepEqual(summary(missing.plan).order, { mode: 'full', keys: ['?l'] });
  });
});

describe('the star router is pure', () => {
  it('it writes nothing into the algebra it is given and answers the same twice', async () => {
    const algebra = deepFreeze(await algebraOf(`${PROLOGUE}SELECT DISTINCT ?s ?l WHERE { ?s :a ?l . ?s :b ?w . OPTIONAL { ?s :o ?x } FILTER(?w > 5) FILTER(!bound(?x)) } ORDER BY ?l LIMIT 10`));
    const first = starPlanOf(algebra, ONE_MEMBER);
    const second = starPlanOf(algebra, ONE_MEMBER);
    assert.ok('plan' in first);
    assert.deepEqual(summary(first.plan), summary(second.plan));
  });
});
