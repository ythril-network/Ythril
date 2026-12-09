/**
 * A SPARQL query reads only the spaces its caller reads, on every door, and a graph the dataset names outside them holds nothing (bundle-271,
 * Q-757, review m4; design r2 R1.1).
 *
 * ## The rules
 *
 * 1. **A space the caller cannot read** is refused on `GET`, `POST` `application/sparql-query`, `POST` urlencoded and MCP alike, and the
 *    refusal is the one an unknown space gets: the answer does not say which spaces exist, and no row of it is in the body.
 * 2. **A dataset outside the members.** `named-graph-uri`, `default-graph-uri`, `FROM` and `FROM NAMED` naming a space the caller does not
 *    read answer no row of it (an empty result, not a refusal), on the REST doors and MCP; the same names for a space it reads answer
 *    that space's rows, so the empty answers are not an empty space.
 *
 * ## Seen red
 *
 * Mutations: the act reading every configured space (`members` of `createQuadSource` widened to the config's spaces): rule 2's rows of the
 * outside space; the route without `requireSpaceAuth`: rule 1's 200.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/a-sparql-query-reads-only-the-spaces-its-caller-reads-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openSparqlDoors, baseOf, rdfMeta, rowTexts } from './_sparql-doors.mjs';
import { holdToRecords, buildIndex } from './_source-address-fixture.mjs';
import { collectionsOf } from './_triple-index-read.mjs';

const skip = await mongoSkipReason();
const S = 'spq-door-own';
const OUTSIDE = 'spq-door-outside';
const RDFS_LABEL = 'http://www.w3.org/2000/01/rdf-schema#label';
const STAMP = '2026-03-04T05:06:07.000Z';
/** The label text of the outside space's one entity: found in any answer, it was read from where the caller may not read. */
const SECRET = 'OutsideSecret';
const ENTITY_LABELS = `?s <http://www.w3.org/1999/02/22-rdf-syntax-ns#type> <https://w3id.org/ythril/ns#Entity> ; <${RDFS_LABEL}> ?n`;
const LABELS = `SELECT ?n WHERE { ${ENTITY_LABELS} }`;
const GRAPHS = `SELECT ?g ?n WHERE { GRAPH ?g { ${ENTITY_LABELS} } }`;

/*
 * Q-1099 (bundle-277, A5, A22, A30): the entailing source over a view. FED_A declares `owns` with the inverse name `ownedBy`; FED_B has a
 * plain label `ownedBy`; FED_HIDDEN is a member its caller no longer reads, holding a secret under the same labels.
 */
const FED_A = 'spq-fed-a';
const FED_B = 'spq-fed-b';
const FED_HIDDEN = 'spq-fed-hidden';
const FED_VIEW = 'spqfed';
const FED_SECRET = 'FedHiddenSecret';
const FED_SPACES = [
  { id: FED_A, meta: rdfMeta(FED_A, { typeSchemas: { entity: { Person: {} }, edge: { owns: { inverseOf: 'ownedBy' } } } }) },
  { id: FED_B, meta: rdfMeta(FED_B, { typeSchemas: { entity: { Person: {} }, edge: { ownedBy: {} } } }) },
  { id: FED_HIDDEN, meta: rdfMeta(FED_HIDDEN, { typeSchemas: { entity: { Person: {} }, edge: { owns: { inverseOf: 'ownedBy' } } } }) },
];

let d, tok;
const fmt = (a) => `${a.status} ${(a.text ?? '').slice(0, 300)}`;
const labelsOf = (body) => (body?.results?.bindings ?? []).map(b => b.n?.value);

describe('a SPARQL query reads only the spaces its caller reads', { skip }, () => {
  before(async () => {
    d = await openSparqlDoors({ suite: 'q757-door-rights', spaces: [{ id: S }, { id: OUTSIDE }, ...FED_SPACES], monitorCommands: true });
    await d.seed(S, 'entity', [{ _id: 'own-1', name: 'OwnName', type: 'Person', createdAt: STAMP, updatedAt: STAMP }]);
    await d.seed(OUTSIDE, 'entity', [{ _id: 'out-1', name: SECRET, type: 'Person', createdAt: STAMP, updatedAt: STAMP }]);
    tok = await d.mint('spq-door-own', { [S]: d.row({ knowledge: 'read' }) });
  });
  after(async () => { await d?.close(); });

  it('a space the caller cannot read is refused like an unknown space on GET, both POST forms and MCP, with no row of it', async () => {
    const unknown = await d.sparqlGet(tok.key, 'spq-door-no-such-space', LABELS);
    assert.ok(unknown.status >= 400, `an unknown space: ${fmt(unknown)}`);
    const doors = {
      GET: await d.sparqlGet(tok.key, OUTSIDE, LABELS),
      'POST sparql-query': await d.sparqlPost(tok.key, OUTSIDE, LABELS),
      'POST form': await d.sparqlPost(tok.key, OUTSIDE, LABELS, { as: 'form' }),
    };
    for (const [door, a] of Object.entries(doors)) {
      assert.equal(a.status, unknown.status, `${door}: status ${fmt(a)} against an unknown space's ${unknown.status}`);
      assert.ok(!a.text.includes(SECRET), `${door}: the refusal holds the outside space's data`);
      assert.equal(a.body?.results, undefined, `${door}: a refusal carries rows`);
    }
    const m = await d.sparqlMcp(tok.key, { space: OUTSIDE, query: LABELS });
    assert.ok(m.isError, `MCP: ${m.text.slice(0, 300)}`);
    assert.ok(!m.text.includes(SECRET), 'MCP: the refusal holds the outside space\'s data');
  });

  it('named-graph-uri, default-graph-uri, FROM and FROM NAMED naming a space the caller does not read answer no row of it, on every door', async () => {
    const outside = baseOf(OUTSIDE);
    const own = baseOf(S);
    const cases = [
      ['named-graph-uri', GRAPHS, { 'named-graph-uri': outside }, { 'named-graph-uri': own }],
      ['default-graph-uri', LABELS, { 'default-graph-uri': outside }, { 'default-graph-uri': own }],
      ['FROM', `SELECT ?n FROM <${outside}> WHERE { ${ENTITY_LABELS} }`, {}, {}, `SELECT ?n FROM <${own}> WHERE { ${ENTITY_LABELS} }`],
      ['FROM NAMED', `SELECT ?g ?n FROM NAMED <${outside}> WHERE { GRAPH ?g { ${ENTITY_LABELS} } }`, {}, {}, `SELECT ?g ?n FROM NAMED <${own}> WHERE { GRAPH ?g { ${ENTITY_LABELS} } }`],
    ];
    for (const [what, query, params, ownParams, ownQuery = query] of cases) {
      const ownGet = await d.sparqlGet(tok.key, S, ownQuery, ownParams);
      assert.equal(ownGet.status, 200, `${what}, own graph: ${fmt(ownGet)}`);
      assert.deepEqual(labelsOf(ownGet.body), ['OwnName'], `${what}: the caller's own graph answers its rows`);
      const answers = {
        GET: await d.sparqlGet(tok.key, S, query, params),
        'POST sparql-query': await d.sparqlPost(tok.key, S, query, { params }),
        'POST form': await d.sparqlPost(tok.key, S, query, { as: 'form', params }),
      };
      for (const [door, a] of Object.entries(answers)) {
        assert.equal(a.status, 200, `${what} on ${door}: ${fmt(a)}`);
        assert.deepEqual(labelsOf(a.body), [], `${what} on ${door}: rows of a space the caller does not read`);
        assert.ok(!a.text.includes(SECRET), `${what} on ${door}: the outside space's data is in the answer`);
      }
      const m = await d.sparqlMcp(tok.key, { space: S, query, ...params });
      assert.ok(!m.isError, `${what} on MCP: ${m.text.slice(0, 300)}`);
      assert.deepEqual(labelsOf(m.body), [], `${what} on MCP: rows of a space the caller does not read`);
      assert.ok(!m.text.includes(SECRET), `${what} on MCP: the outside space's data is in the answer`);
    }
  });

  describe('over a view, each member reads by its own schema and an unreadable member is never read (Q-1099)', () => {
    let fed;
    const person = (space, id, name) => ({ _id: id, name, type: 'Person', createdAt: STAMP, updatedAt: STAMP });
    const edge = (id, from, to, label) => ({ _id: id, from, to, label, createdAt: STAMP, updatedAt: STAMP });
    const OWNED_BY = `?x ?p ?y FILTER(STRENDS(STR(?p), "/vocab/edge/ownedBy"))`;
    const at = (space, id) => `uri:${baseOf(space)}entity/${id}`;
    before(async () => {
      await d.seed(FED_A, 'entity', [person(FED_A, 'mia', 'Mia'), person(FED_A, 'fluffy', 'Fluffy')]);
      await d.seed(FED_A, 'edge', [edge('a-owns', 'mia', 'fluffy', 'owns')]);
      await d.seed(FED_B, 'entity', [person(FED_B, 'tom', 'Tom'), person(FED_B, 'rex', 'Rex')]);
      await d.seed(FED_B, 'edge', [edge('b-owned', 'rex', 'tom', 'ownedBy')]);
      await d.seed(FED_HIDDEN, 'entity', [person(FED_HIDDEN, 'h1', FED_SECRET), person(FED_HIDDEN, 'h2', 'Hidden two')]);
      await d.seed(FED_HIDDEN, 'edge', [edge('h-owns', 'h1', 'h2', 'owns')]);
      fed = await d.mint('spq-fed', { [FED_A]: d.row({ knowledge: 'read' }), [FED_B]: d.row({ knowledge: 'read' }), [FED_HIDDEN]: d.row({ knowledge: 'read' }) });
      const made = await d.rest(fed.key, 'POST', '/api/views', { name: FED_VIEW, members: [FED_A, FED_B, FED_HIDDEN] });
      assert.ok(made.status < 300, `the view: ${made.status} ${JSON.stringify(made.body)}`);
      // The member planted unreadable: the caller's rights on it are taken away after its view is made.
      d.setRights(fed.id, (rights) => { delete rights.perSpace[FED_HIDDEN]; });
    });

    for (const path of ['records', 'index']) {
      it(`${path} path: each member answers the label by its own schema, a bound GRAPH reads one member, the unreadable member nothing`, async () => {
        for (const space of [FED_A, FED_B, FED_HIDDEN]) {
          if (path === 'records') await holdToRecords(d, space); else await buildIndex(space);
        }
        // A5 (amendment 22): a member the caller cannot read is never touched: no command of the query reads its records, its index or its terms,
        // whatever the answer says (an answer free of its secret says nothing of a find that was made and its rows dropped).
        const hiddenNames = await collectionsOf(d, FED_HIDDEN);
        const hiddenCollections = new Set([...hiddenNames.records, hiddenNames.quads, hiddenNames.terms]);
        const touchedHidden = (commands) => commands.filter(c => hiddenCollections.has(c.split(' ')[1]));
        let all;
        const allCommands = await d.door.commandsDuring(async () => { all = await d.sparqlPost(fed.key, `@${FED_VIEW}`, `SELECT ?x ?y WHERE { ${OWNED_BY} }`); });
        assert.deepEqual(touchedHidden(allCommands), [], `${path} path: the query read the unreadable member`);
        assert.equal(all.status, 200, fmt(all));
        assert.deepEqual(rowTexts(all.body), [`x=${at(FED_A, 'fluffy')} y=${at(FED_A, 'mia')}`, `x=${at(FED_B, 'rex')} y=${at(FED_B, 'tom')}`].sort(),
          'the view\'s inverse-name read misses FED_A\'s stored edge or reads FED_B\'s plain label turned round');
        assert.ok(!all.text.includes(FED_SECRET) && !all.text.includes(baseOf(FED_HIDDEN)), 'the unreadable member was read');
        const one = await d.sparqlPost(fed.key, `@${FED_VIEW}`, `SELECT ?x ?y WHERE { GRAPH <${baseOf(FED_B)}> { ${OWNED_BY} } }`);
        assert.equal(one.status, 200, fmt(one));
        assert.deepEqual(rowTexts(one.body), [`x=${at(FED_B, 'rex')} y=${at(FED_B, 'tom')}`], 'a bound GRAPH answered another member');
        let hidden;
        const hiddenCommands = await d.door.commandsDuring(async () => { hidden = await d.sparqlPost(fed.key, `@${FED_VIEW}`, `SELECT ?x ?y WHERE { GRAPH <${baseOf(FED_HIDDEN)}> { ${OWNED_BY} } }`); });
        assert.equal(hidden.status, 200, `a GRAPH naming the unreadable member is an empty answer, as one naming a space outside the view: ${fmt(hidden)}`);
        assert.deepEqual(rowTexts(hidden.body), [], 'a GRAPH naming the unreadable member answered its rows');
        assert.ok(!hidden.text.includes(FED_SECRET));
        assert.deepEqual(touchedHidden(hiddenCommands), [], `${path} path: a GRAPH naming the unreadable member read it`);
      });
    }
  });
});
