/**
 * The star router refuses every form the engine cannot answer exactly, each by a reason code of its own, so the query stays on Comunica
 * untouched (Q-961, slice S3; contract row 3: `server/src/rdf/star/plan.ts`, `starPlanOf`).
 *
 * ## The rule
 *
 * A router that accepts a form it cannot answer exactly gives a wrong answer; one that refuses what it could answer only gives no speed. The
 * refused list is the design's: GRAPH, FROM or the protocol's dataset, a variable predicate, a property path, BIND, VALUES, a subquery, an
 * aggregate, MINUS, EXISTS, a hop that is chained (the LUBM Q2 and Q9 triangles among them), two star variables, DESCRIBE, CONSTRUCT, more
 * than one member, a CONSTRUCT view. A hop with a constant object, an anchored pattern with a constant object and an anchored variable that is
 * projected, a hop subject or the star variable are planned since S10 (the plans spec holds those rows); an anchored variable that is an
 * ORDER BY key, or that two anchored patterns share, is still refused. The forms the accepted list leaves out without naming them (an OPTIONAL with a filter in it or on another subject, no
 * star variable, a hop whose object another pattern also binds, an anchored pattern the star does not use, a join of groups) have a code too.
 *
 * Each row is one query (or one context) and the one code it must get. The codes the router exports (`STAR_REFUSALS`) and the codes the table
 * covers are compared both ways, so a code added without a row, or a row naming a code the router does not have, fails. One code is outside
 * the table: `plan-incomplete`, the router's own check that a plan holds every pattern, OPTIONAL and filter of its query, which no query can
 * reach; the property spec (`a-star-plan-keeps-every-pattern-optional-and-filter-of-its-query`) holds the rule it guards.
 *
 * ## Seen red
 *
 * On cf6eb620a (no router): every case fails at the import of `server/dist/rdf/star/plan.js` (ERR_MODULE_NOT_FOUND). The S10 rows, on
 * 544b1990c: the Q2 and Q9 triangles fail at `Expected values to be strictly deep-equal` (refused `hop-constant-object`, not `hop-chained`),
 * and the code check at `a code the router has no row for` (`hop-constant-object`); the chain ending in a constant, the hop object an
 * anchored pattern binds and the two anchored star patterns passed before.
 *
 * Run: npm run build:server, then node --test testing/standalone/the-star-router-refuses-each-form-it-cannot-answer-by-its-own-reason.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ONE_MEMBER, planOf, STAR_REFUSALS } from './_star-router.mjs';

/** A star that is accepted on its own: the rows add one thing to it. */
const OK = '?s :a ?l';

/** [code, name, query, context?, dataset?]. */
const REFUSED = [
  ['multiple-members', 'a query over two members', `SELECT ?s WHERE { ${OK} }`, { members: 2, constructView: false }],
  ['construct-view', 'a CONSTRUCT view\'s query', `SELECT ?s WHERE { ${OK} }`, { members: 1, constructView: true }],
  ['describe', 'a DESCRIBE', `DESCRIBE ?s WHERE { ${OK} }`],
  ['construct', 'a CONSTRUCT', `CONSTRUCT { ?s :x ?l } WHERE { ${OK} }`],
  ['dataset', 'a FROM', `SELECT ?s FROM <http://g> WHERE { ${OK} }`],
  ['dataset', 'a FROM NAMED', `SELECT ?s FROM NAMED <http://g> WHERE { ${OK} }`],
  ['dataset', 'the protocol\'s default-graph-uri', `SELECT ?s WHERE { ${OK} }`, undefined, { defaultGraphUri: ['http://g'] }],
  ['dataset', 'the protocol\'s named-graph-uri', `SELECT ?s WHERE { ${OK} }`, undefined, { namedGraphUri: ['http://g'] }],
  ['graph', 'GRAPH with a name', 'SELECT ?s WHERE { GRAPH <http://g> { ?s :a ?l } }'],
  ['graph', 'GRAPH with a variable', 'SELECT ?s WHERE { GRAPH ?g { ?s :a ?l } }'],
  ['graph', 'GRAPH beside a star', `SELECT ?s WHERE { ${OK} . GRAPH ?g { ?s :b ?m } }`],
  ['variable-predicate', 'a variable predicate', 'SELECT ?s WHERE { ?s ?p ?l }'],
  ['variable-predicate', 'a variable predicate beside a star', `SELECT ?s WHERE { ${OK} . ?s ?p :k }`],
  ['variable-predicate', 'a variable predicate in an OPTIONAL', `SELECT ?s WHERE { ${OK} OPTIONAL { ?s ?p ?m } }`],
  ['property-path', 'a one-or-more path', 'SELECT ?s WHERE { ?s :a+ ?l }'],
  ['property-path', 'a zero-or-more path', 'SELECT ?s WHERE { ?s :a* ?l }'],
  ['property-path', 'an alternative path', 'SELECT ?s WHERE { ?s (:a|:b) ?l }'],
  ['bind', 'a BIND', `SELECT ?s WHERE { ${OK} BIND(1 AS ?m) }`],
  ['bind', 'an expression in the SELECT', 'SELECT ?s (?l + 1 AS ?m) WHERE { ?s :a ?l }'],
  ['values', 'a VALUES', `SELECT ?s WHERE { ${OK} VALUES ?l { 1 2 } }`],
  ['subquery', 'a subquery', 'SELECT ?s WHERE { { SELECT ?s WHERE { ?s :a ?l } LIMIT 3 } }'],
  ['subquery', 'a subquery beside a star', `SELECT ?s WHERE { ${OK} . { SELECT ?s WHERE { ?s :b ?m } } }`],
  ['aggregate', 'a COUNT', 'SELECT (COUNT(?s) AS ?c) WHERE { ?s :a ?l }'],
  ['aggregate', 'a GROUP BY', 'SELECT ?l (COUNT(?s) AS ?c) WHERE { ?s :a ?l } GROUP BY ?l'],
  ['minus', 'a MINUS', `SELECT ?s WHERE { ${OK} MINUS { ?s :b ?x } }`],
  ['exists', 'a FILTER EXISTS', `SELECT ?s WHERE { ${OK} FILTER EXISTS { ?s :b ?x } }`],
  ['exists', 'a FILTER NOT EXISTS', `SELECT ?s WHERE { ${OK} FILTER NOT EXISTS { ?s :b ?x } }`],
  ['exists', 'an EXISTS under a conjunction', `SELECT ?s WHERE { ${OK} FILTER(?l > 1 && EXISTS { ?s :b ?x }) }`],
  ['hop-chained', 'a hop from a hop', 'SELECT ?q WHERE { ?s :a ?o . ?o :b ?p . ?p :c ?q }'],
  ['hop-chained', 'a hop from a leaf of a sequence path', 'SELECT ?q WHERE { ?s :a/:b/:c ?q }'],
  ['hop-chained', 'the LUBM Q2 triangle', 'SELECT ?X ?Y ?Z WHERE { ?X a :GraduateStudent . ?Y a :University . ?Z a :Department . ?X :memberOf ?Z . ?Z :subOrganizationOf ?Y . ?X :undergraduateDegreeFrom ?Y }'],
  ['hop-chained', 'the LUBM Q9 triangle', 'SELECT ?X ?Y ?Z WHERE { ?X a :Student . ?Y a :Faculty . ?Z a :Course . ?X :advisor ?Y . ?Y :teacherOf ?Z . ?X :takesCourse ?Z }'],
  ['hop-chained', 'a chain of hops that ends in a constant', 'SELECT ?s WHERE { ?s :a ?o . ?o :b ?p . ?p :c :k }'],
  ['hop-object-shared', 'a hop whose object a star pattern also binds', 'SELECT ?s WHERE { ?s :a ?o . ?o :b ?x . ?s :c ?x }'],
  ['hop-object-shared', 'a hop whose object another hop also binds', 'SELECT ?s WHERE { ?s :a ?o . ?o :b ?x . ?o :c ?x }'],
  ['two-star-variables', 'two subjects that share an object', 'SELECT ?s WHERE { ?s :a ?l . ?t :b ?l }'],
  ['two-star-variables', 'two subjects only anchored patterns reach (the BSBM Q2 shape)', 'SELECT ?x WHERE { :P :a ?p . ?p :b ?x . :P :c ?f . ?f :d ?y }'],
  ['two-star-variables', 'two UNION branches over different subject variables', 'SELECT ?s WHERE { { ?s :a ?l } UNION { ?t :a ?l } }'],
  ['no-star-variable', 'only a constant subject', 'SELECT ?l WHERE { :P :a ?l }'],
  ['no-star-variable', 'no variable subject in an ASK', 'ASK { :P :a :k }'],
  ['no-star-variable', 'a subject loop with no star', 'SELECT ?x WHERE { ?x :a ?y . ?y :b ?x }'],
  ['no-star-variable', 'a star only an OPTIONAL has', 'SELECT ?l WHERE { :P :a ?l OPTIONAL { ?s :b ?m } }'],
  ['optional-filter', 'an OPTIONAL with a filter in it', `SELECT ?s WHERE { ${OK} OPTIONAL { ?s :b ?x FILTER(?x > 1) } }`],
  ['optional-subject', 'an OPTIONAL on a star object', `SELECT ?s WHERE { ${OK} OPTIONAL { ?l :b ?x } }`],
  ['optional-subject', 'an OPTIONAL on a constant subject', `SELECT ?s WHERE { ${OK} OPTIONAL { :P :b ?x } }`],
  ['hop-object-shared', 'a hop whose object an anchored pattern binds', 'SELECT ?s WHERE { ?s :a ?o . ?o :b ?v . :P :c ?v }'],
  ['anchored-object', 'an anchored variable that is an ORDER BY key', 'SELECT ?s WHERE { ?s :a ?l . :P :b ?v . ?s :c ?v } ORDER BY ?v'],
  ['anchored-object', 'two anchored patterns that share a variable', 'SELECT ?s WHERE { ?s :a ?l . :P :b ?v . :Q :c ?v }'],
  ['anchored-object', 'two anchored patterns that bind the star variable', 'ASK { ?x a :P . :U :alum ?x . :V :alum ?x }'],
  ['anchored-object', 'an anchored star variable that is an ORDER BY key', 'SELECT ?x WHERE { ?x a :P . :U :alum ?x } ORDER BY ?x'],
  ['unsupported-form', 'a group joined to a UNION', `SELECT ?s WHERE { { ${OK} } UNION { ?s :b ?l } ?s :c ?m }`],
  ['unsupported-form', 'a triple whose object is its own subject', 'SELECT ?s WHERE { ?s :a ?s }'],
  ['unsupported-form', 'an empty group', 'SELECT * WHERE { }'],
  ['unsupported-form', 'a UNION inside an OPTIONAL', `SELECT ?s WHERE { ${OK} OPTIONAL { { ?s :b ?x } UNION { ?s :c ?x } } }`],
];

describe('the star router refuses each form it cannot answer, by its own reason code', () => {
  for (const [code, name, text, context, dataset] of REFUSED) {
    it(`${code}: ${name}`, async () => {
      const got = await planOf(text, context ?? ONE_MEMBER, dataset ?? {});
      assert.deepEqual(got, { refused: code });
    });
  }

  it('every code the router names has a row here, and every row names a code the router has', () => {
    const rows = new Set(REFUSED.map(([code]) => code));
    const named = new Set(STAR_REFUSALS.filter((c) => c !== 'plan-incomplete'));
    assert.deepEqual([...rows].filter((c) => !named.has(c)), [], 'a row names a code the router does not have');
    assert.deepEqual([...named].filter((c) => !rows.has(c)), [], 'a code the router has no row for');
    assert.ok(STAR_REFUSALS.includes('plan-incomplete'));
    assert.equal(new Set(STAR_REFUSALS).size, STAR_REFUSALS.length, 'a code is listed once');
    assert.ok(named.size >= 20, 'a floor: the design lists seventeen forms and the accepted list leaves the others out');
  });

  it('a refusal carries no plan and a plan no refusal', async () => {
    const refused = await planOf('SELECT ?s WHERE { ?s ?p ?l }');
    const planned = await planOf(`SELECT ?s WHERE { ${OK} }`);
    assert.deepEqual(Object.keys(refused), ['refused']);
    assert.deepEqual(Object.keys(planned), ['plan']);
  });
});
