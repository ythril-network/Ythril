/**
 * A SPARQL edge pattern reads the label hierarchy: a statement under a label is also a statement under each label above it (`subLabelOf`) and
 * under its equivalents (`equivalentLabel`), and the pattern of a label reads every label below it, once (Q-778, bundle-278; design f, amendments
 * A2, A3, A4, A5; RDF Schema 1.1 rdfs:subPropertyOf, OWL 2 RL prp-spo1, prp-eqp1 and prp-eqp2).
 *
 * ## The rule
 *
 * `owns` is a sub-label of `relatedTo` and `holds` of `owns`; `acquaintedWith` is equivalent to `knows`; `leads` is a sub-label of `manages`, which
 * reads `managedBy` backwards. Over the SPARQL query door (REST and MCP alike), on the records path and on the triple-index path:
 *
 * - A bound predicate answers its sub-labels' rows and its equivalents' rows (`?x relatedTo ?y` answers the `owns` and the `holds` edges), and a
 *   statement stored under both an equivalent and the label answers once.
 * - An inverse name is read as the stored label's reading turned round (A4): `?x managedBy ?y` answers the `manages` edge and the `leads` edge,
 *   each turned.
 * - The unbound predicate answers a stored row under its own label and under every label above it (`<mia> ?p ?o` states `owns` and `relatedTo`),
 *   and a filter to a label answers as the bound pattern. No row comes twice.
 *
 * ## What each case would catch
 *
 * - the bound predicate: a source that reads the label alone answers `ann relatedTo bob` and loses the `owns` and `holds` rows.
 * - the equivalent: `knows` and `acquaintedWith` answer the same set, and the row stored under both is not doubled.
 * - the inverse name: only the `manages` edge answers on a source that does not widen the stored label of a turned read.
 * - the unbound predicate: a row stored under a sub-label states nothing under its parents.
 *
 * ## Seen red
 *
 * Expected on 3794ee33b: no code reads `subLabelOf` or `equivalentLabel`, so every pattern answers the rows stored under its own label only.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/a-sparql-label-pattern-reads-its-sub-labels-and-equivalents-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openSparqlDoors, rdfMeta, baseOf, rowTexts } from './_sparql-doors.mjs';
import { holdToRecords, buildIndex } from './_source-address-fixture.mjs';

const skip = await mongoSkipReason();
const S = 'q778-sparql';
const STAMP = '2026-03-04T05:06:07.000Z';
const SCHEMAS = {
  entity: { person: {}, pet: {} },
  edge: {
    relatedTo: {},
    owns: { subLabelOf: ['relatedTo'] },
    holds: { subLabelOf: ['owns'] },
    knows: {},
    acquaintedWith: { equivalentLabel: ['knows'] },
    manages: { inverseOf: 'managedBy' },
    leads: { subLabelOf: ['manages'] },
  },
};
const entity = (id, type = 'person') => ({ _id: id, spaceId: S, name: id, type, properties: {}, seq: 1, createdAt: STAMP, updatedAt: STAMP });
const edgeDoc = (id, from, to, label) => ({ _id: id, spaceId: S, from, to, label, seq: 1, createdAt: STAMP, updatedAt: STAMP });
const label = (name) => `${baseOf(S)}vocab/edge/${name}`;
const at = (id) => `${baseOf(S)}entity/${id}`;
const rec = (id) => `uri:${at(id)}`;
const row = (x, y) => `x=${rec(x)} y=${rec(y)}`;
const triple = (s, p, o) => `o=${rec(o)} p=uri:${label(p)} s=${rec(s)}`;
const sorted = (rows) => [...rows].sort();

/** The stored edges: `ann relatedTo bob` plain, `mia owns fluffy`, `tom holds rex`, `mia knows bob` stored again as `mia acquaintedWith bob`, `ann acquaintedWith tom`, `pia manages ned`, `lea leads ned`. */
const EDGES = [
  edgeDoc('k-plain', 'ann', 'bob', 'relatedTo'), edgeDoc('k-owns', 'mia', 'fluffy', 'owns'), edgeDoc('k-holds', 'tom', 'rex', 'holds'),
  edgeDoc('k-knows', 'mia', 'bob', 'knows'), edgeDoc('k-acq-twin', 'mia', 'bob', 'acquaintedWith'), edgeDoc('k-acq', 'ann', 'tom', 'acquaintedWith'),
  edgeDoc('k-manages', 'pia', 'ned', 'manages'), edgeDoc('k-leads', 'lea', 'ned', 'leads'),
];

/** [what, query, the rows it answers, each once]. */
const CASES = [
  ['?x relatedTo ?y: the plain edge, the owns edge and the holds edge (two steps down)', `SELECT ?x ?y WHERE { ?x <${label('relatedTo')}> ?y }`,
    sorted([row('ann', 'bob'), row('mia', 'fluffy'), row('tom', 'rex')])],
  ['?x owns ?y: the owns edge and the holds edge', `SELECT ?x ?y WHERE { ?x <${label('owns')}> ?y }`, sorted([row('mia', 'fluffy'), row('tom', 'rex')])],
  ['?x holds ?y: the holds edge alone (nothing is above it that a statement under it is lost to)', `SELECT ?x ?y WHERE { ?x <${label('holds')}> ?y }`, [row('tom', 'rex')]],
  ['?x knows ?y: the knows edge, the equivalent label\'s edge, and the row stored under both once', `SELECT ?x ?y WHERE { ?x <${label('knows')}> ?y }`,
    sorted([row('ann', 'tom'), row('mia', 'bob')])],
  ['?x acquaintedWith ?y: the same set from the other end of the equivalence', `SELECT ?x ?y WHERE { ?x <${label('acquaintedWith')}> ?y }`,
    sorted([row('ann', 'tom'), row('mia', 'bob')])],
  ['?x managedBy ?y: the manages edge and the leads edge, each turned round (A4)', `SELECT ?x ?y WHERE { ?x <${label('managedBy')}> ?y }`,
    sorted([row('ned', 'lea'), row('ned', 'pia')])],
  ['?x manages ?y: the manages edge and the leads edge', `SELECT ?x ?y WHERE { ?x <${label('manages')}> ?y }`, sorted([row('lea', 'ned'), row('pia', 'ned')])],
  ['?x ?p ?y FILTER(?p = relatedTo): as the bound pattern', `SELECT ?x ?y WHERE { ?x ?p ?y FILTER(?p = <${label('relatedTo')}>) }`,
    sorted([row('ann', 'bob'), row('mia', 'fluffy'), row('tom', 'rex')])],
  ['?x ?p ?y FILTER(?p = managedBy): as the bound pattern', `SELECT ?x ?y WHERE { ?x ?p ?y FILTER(?p = <${label('managedBy')}>) }`,
    sorted([row('ned', 'lea'), row('ned', 'pia')])],
  ['<mia> relatedTo ?y: a bound subject', `SELECT ?x ?y WHERE { BIND(<${at('mia')}> AS ?x) ?x <${label('relatedTo')}> ?y }`, [row('mia', 'fluffy')]],
];

/** The unbound predicate, restricted to the edge vocabulary: [what, query, the edge triples it answers]. */
const UNBOUND = [
  ['<mia> ?p ?o: each stored row under its own label and under every label above it, the twin once', `SELECT ?s ?p ?o WHERE { BIND(<${at('mia')}> AS ?s) ?s ?p ?o }`,
    sorted([triple('mia', 'owns', 'fluffy'), triple('mia', 'relatedTo', 'fluffy'), triple('mia', 'knows', 'bob'), triple('mia', 'acquaintedWith', 'bob')])],
  ['<tom> ?p ?o: a row two steps down answers under each label above it', `SELECT ?s ?p ?o WHERE { BIND(<${at('tom')}> AS ?s) ?s ?p ?o }`,
    sorted([triple('tom', 'holds', 'rex'), triple('tom', 'owns', 'rex'), triple('tom', 'relatedTo', 'rex')])],
  ['<lea> ?p ?o: a sub-label of a label with an inverse name answers under the parent', `SELECT ?s ?p ?o WHERE { BIND(<${at('lea')}> AS ?s) ?s ?p ?o }`,
    sorted([triple('lea', 'leads', 'ned'), triple('lea', 'manages', 'ned')])],
  ['<ned> ?p ?o: the inverse name, for the parent and for the sub-label\'s row', `SELECT ?s ?p ?o WHERE { BIND(<${at('ned')}> AS ?s) ?s ?p ?o }`,
    sorted([triple('ned', 'managedBy', 'lea'), triple('ned', 'managedBy', 'pia')])],
  ['?s ?p <rex>: a bound object reads the rows below the labels it states', `SELECT ?s ?p ?o WHERE { BIND(<${at('rex')}> AS ?o) ?s ?p ?o }`,
    sorted([triple('tom', 'holds', 'rex'), triple('tom', 'owns', 'rex'), triple('tom', 'relatedTo', 'rex')])],
];

let d, admin;

describe('a SPARQL edge pattern reads the sub-labels and the equivalents of its label', { skip, timeout: 240_000 }, () => {
  before(async () => {
    d = await openSparqlDoors({ suite: 'b278-q778-sparql', spaces: [{ id: S, meta: rdfMeta(S, { typeSchemas: SCHEMAS }) }] });
    await (await import('../../server/dist/brain/links-conversion.js')).convertAndMarkSpaces([{ id: S }]);
    admin = await d.mint('q778-sparql-admin', {}, { admin: true });
    await d.seed(S, 'entity', ['ann', 'bob', 'mia', 'tom', 'pia', 'lea', 'ned'].map(id => entity(id)).concat([entity('fluffy', 'pet'), entity('rex', 'pet')]));
    await d.seed(S, 'edge', EDGES);
  });
  after(async () => { await d?.close(); });

  for (const path of ['records', 'index']) {
    it(`${path} path: a bound predicate, an inverse name and a filtered unbound predicate each answer the sub-label and equivalent rows once, on REST and MCP alike`, async () => {
      if (path === 'records') await holdToRecords(d, S); else await buildIndex(S);
      const wrong = [];
      for (const [name, query, expected] of CASES) {
        const r = await d.sparqlPost(admin.key, S, query);
        assert.equal(r.status, 200, `${name}: ${r.text.slice(0, 300)}`);
        const got = rowTexts(r.body);
        if (JSON.stringify(got) !== JSON.stringify(expected)) wrong.push(`${path} path: ${name}: got ${JSON.stringify(got)}, expected ${JSON.stringify(expected)}`);
        const m = await d.sparqlMcp(admin.key, { space: S, query });
        if (JSON.stringify(rowTexts(m.body)) !== JSON.stringify(got)) wrong.push(`${path} path: ${name}: MCP answered ${JSON.stringify(rowTexts(m.body))}, REST ${JSON.stringify(got)}`);
      }
      assert.deepEqual(wrong, [], wrong.join('\n'));
    });

    it(`${path} path: the unbound predicate answers a stored row under its own label and every label above it, no row twice`, async () => {
      if (path === 'records') await holdToRecords(d, S); else await buildIndex(S);
      const wrong = [];
      for (const [name, query, expected] of UNBOUND) {
        const r = await d.sparqlPost(admin.key, S, query);
        assert.equal(r.status, 200, `${name}: ${r.text.slice(0, 300)}`);
        const all = rowTexts(r.body);
        const got = all.filter(t => t.includes('/vocab/edge/'));
        if (new Set(all).size !== all.length) wrong.push(`${path} path: ${name}: a row comes twice in ${JSON.stringify(all)}`);
        if (JSON.stringify(got) !== JSON.stringify(expected)) wrong.push(`${path} path: ${name}: got ${JSON.stringify(got)}, expected ${JSON.stringify(expected)}`);
      }
      assert.deepEqual(wrong, [], wrong.join('\n'));
    });
  }
});
