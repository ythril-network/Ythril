/**
 * A SPARQL edge pattern reads every spelling of its label: the inverse name, both ends of a symmetric label, a legacy row stored under the
 * inverse name once; and the export and the quad source still state the stored form only (bundle-277, Q-1099; design 1B, F6; amendments
 * A5, A23; SPARQL 1.1 Entailment Regimes with OWL 2 RL prp-inv1/2 and prp-symp).
 *
 * ## The rule
 *
 * `owns` declares `inverseOf: 'ownedBy'` and `marriedTo` is symmetric. Over the SPARQL query door (REST and MCP alike), on the records path
 * and on the triple-index path:
 *
 * - `?x ownedBy ?y` answers every `owns` edge turned round, and a row stored under `ownedBy` itself (from before the declaration) once, not
 *   beside its `owns` twin; `?x owns ?y` answers that legacy row turned round, once.
 * - `?x marriedTo ?y` answers the stored edge from both ends.
 * - An unbound predicate filtered to the label (`?x ?p ?y FILTER(?p = ownedBy)`) answers as the bound pattern (SPARQL 1.1 requires it).
 * - The statements are read at the query door only (F6): the records export and the quad source `createQuadSource` (which the CONSTRUCT view
 *   export, the /ld/ pages and SPARQL Update read) state the stored spelling and nothing else.
 * - A SPARQL view's statements are the stored form (A17): its CONSTRUCT and the query asked of the view are not entailed, on the query door and
 *   on the view's export alike. This case is a pin on 05fb57eb7 (nothing entails yet): it fails the build that wraps a view's CONSTRUCT.
 * - An unbound predicate is read once and each row answered under every spelling it entails, so a space with any number of labels that have
 *   an inverse name answers `?s ?p ?o`, `<x> ?p ?o`, `?s ?p <x>`, `<x> ?p <y>` and DESCRIBE, the incoming edges of a bound subject included,
 *   and never refuses them for the number of labels (Q1; ENTAILED_PATTERNS_MAX bounds only the types a type pattern matches, test 12).
 *
 * ## Seen red
 *
 * Expected on 05fb57eb7: the source reads the stored spelling only, so `?x ownedBy ?y` answers the legacy row alone and `?x marriedTo ?y`
 * one direction.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/a-sparql-edge-pattern-reads-the-inverse-name-and-both-ends-of-a-symmetric-label-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openSparqlDoors, rdfMeta, baseOf, rowTexts } from './_sparql-doors.mjs';
import { parseRdf } from './_rdf-export-doors.mjs';
import { holdToRecords, buildIndex } from './_source-address-fixture.mjs';
import { drain } from './_quad-source-fixture.mjs';

const skip = await mongoSkipReason();
const S = 'q1099-edges';
const WIDE = 'q1099-edges-wide';
const STAMP = '2026-03-04T05:06:07.000Z';
const SCHEMAS = { entity: { person: {}, pet: {} }, edge: { owns: { inverseOf: 'ownedBy' }, marriedTo: { symmetric: true } } };
const entity = (id, name, type) => ({ _id: id, spaceId: S, name, type, properties: {}, seq: 1, createdAt: STAMP, updatedAt: STAMP });
const edgeDoc = (id, from, to, label) => ({ _id: id, spaceId: S, from, to, label, seq: 1, createdAt: STAMP, updatedAt: STAMP });
const label = (name) => `${baseOf(S)}vocab/edge/${name}`;
const rec = (id) => `uri:${baseOf(S)}entity/${id}`;
const row = (x, y) => `x=${rec(x)} y=${rec(y)}`;

const CASES = [
  ['?x ownedBy ?y: every owns edge turned round, the legacy ownedBy row once', `SELECT ?x ?y WHERE { ?x <${label('ownedBy')}> ?y }`, [row('fluffy', 'mia'), row('rex', 'tom')]],
  ['?x owns ?y: the legacy ownedBy row turned round, once beside its owns twin', `SELECT ?x ?y WHERE { ?x <${label('owns')}> ?y }`, [row('mia', 'fluffy'), row('tom', 'rex')]],
  ['?x marriedTo ?y: the symmetric edge from both ends', `SELECT ?x ?y WHERE { ?x <${label('marriedTo')}> ?y }`, [row('bob', 'mia'), row('mia', 'bob')]],
  ['?x ?p ?y FILTER(?p = ownedBy): as the bound pattern', `SELECT ?x ?y WHERE { ?x ?p ?y FILTER(?p = <${label('ownedBy')}>) }`, [row('fluffy', 'mia'), row('rex', 'tom')]],
  ['<fluffy> ownedBy ?y: a bound subject', `SELECT ?x ?y WHERE { BIND(<${baseOf(S)}entity/fluffy> AS ?x) ?x <${label('ownedBy')}> ?y }`, [row('fluffy', 'mia')]],
];

let d, admin;

describe('a SPARQL edge pattern reads every spelling of its label', { skip, timeout: 180_000 }, () => {
  before(async () => {
    const many = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`l${i}`, { inverseOf: `l${i}inv` }]));
    d = await openSparqlDoors({ suite: 'b277-q1099-edges', spaces: [{ id: S, meta: rdfMeta(S, { typeSchemas: SCHEMAS }) }, { id: WIDE, meta: rdfMeta(WIDE, { typeSchemas: { entity: { person: {} }, edge: many } }) }] });
    await (await import('../../server/dist/brain/links-conversion.js')).convertAndMarkSpaces([{ id: S }, { id: WIDE }]);
    admin = await d.mint('q1099-edges-admin', {}, { admin: true });
    await d.seed(S, 'entity', [entity('mia', 'Mia', 'person'), entity('tom', 'Tom', 'person'), entity('bob', 'Bob', 'person'), entity('fluffy', 'Fluffy', 'pet'), entity('rex', 'Rex', 'pet')]);
    await d.seed(S, 'edge', [
      edgeDoc('k-owns', 'mia', 'fluffy', 'owns'), edgeDoc('k-owns-2', 'tom', 'rex', 'owns'),
      edgeDoc('k-legacy', 'fluffy', 'mia', 'ownedBy'), edgeDoc('k-wed', 'mia', 'bob', 'marriedTo'),
    ]);
    await d.seed(WIDE, 'entity', [{ ...entity('ann', 'Ann', 'person'), spaceId: WIDE }, { ...entity('bo', 'Bo', 'person'), spaceId: WIDE }]);
    await d.seed(WIDE, 'edge', [{ ...edgeDoc('w-1', 'ann', 'bo', 'l0'), spaceId: WIDE }]);
  });
  after(async () => { await d?.close(); });

  for (const path of ['records', 'index']) {
    it(`${path} path: every case answers every spelling, on REST and MCP alike`, async () => {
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
  }

  it('the statements are the query door\'s only: the export and the quad source state the stored spelling, while the door reads the other', async () => {
    await holdToRecords(d, S);
    const door = await d.sparqlPost(admin.key, S, CASES[0][1]);
    assert.ok(rowTexts(door.body).includes(row('rex', 'tom')), `the query door does not read the inverse name: ${JSON.stringify(rowTexts(door.body))}`);

    const r = await fetch(`${d.server.url}/api/brain/spaces/${encodeURIComponent(S)}/export/rdf?format=nquads`, { headers: { Authorization: `Bearer ${admin.key}` }, signal: AbortSignal.timeout(60_000) });
    const text = await r.text();
    assert.equal(r.status, 200, text.slice(0, 300));
    const stated = (await parseRdf('nquads', text)).filter(q => q.predicate.value.startsWith(`${baseOf(S)}vocab/edge/`)).map(q => `${q.subject.value.split('/').at(-1)} ${q.predicate.value.split('/').at(-1)} ${q.object.value.split('/').at(-1)}`).sort();
    assert.deepEqual(stated, ['fluffy ownedBy mia', 'mia marriedTo bob', 'mia owns fluffy', 'tom owns rex'], 'the export states a spelling no record stores');

    const { createQuadSource } = await import('../../server/dist/rdf/quad-source.js');
    const source = createQuadSource({ members: [S], caller: { id: 'q1099', admin: true, rights: { instanceAdmin: true } } }, { deadline: Date.now() + 60_000 });
    const got = await drain(source.match(undefined, { termType: 'NamedNode', value: label('ownedBy') }, undefined, undefined));
    assert.deepEqual(got.map(q => q.subject.value.split('/').at(-1)).sort(), ['fluffy'], 'the quad source read a spelling no record stores');
  });

  // A17 (S-N6): a SPARQL view's statements are the CONSTRUCT's graph over the stored form, on both its doors: the CONSTRUCT is not entailed, and the
  // query asked of the view is not entailed over what the CONSTRUCT made. A view is not the query door of a space.
  for (const path of ['records', 'index']) {
    it(`${path} path: a SPARQL view's statements are the stored form: no inverse name, one end of a symmetric label, on the query and the export alike`, async () => {
      if (path === 'records') await holdToRecords(d, S); else await buildIndex(S);
      const viewer = await d.mint(`q1099-viewer-${path}`, { [S]: d.row({ knowledge: 'read' }) });
      const name = `q1099-all-${path}`;
      const made = await d.rest(viewer.key, 'POST', '/api/views', { name, members: [S], sparql: { query: 'CONSTRUCT { ?s ?p ?o } WHERE { ?s ?p ?o }' } });
      assert.ok(made.status < 300, `the view: ${made.status} ${JSON.stringify(made.body)}`);
      const wrong = [];
      for (const [what, query, expected] of [
        ['?x ownedBy ?y', `SELECT ?x ?y WHERE { ?x <${label('ownedBy')}> ?y }`, [row('fluffy', 'mia')]],
        ['?x owns ?y', `SELECT ?x ?y WHERE { ?x <${label('owns')}> ?y }`, [row('mia', 'fluffy'), row('tom', 'rex')]],
        ['?x marriedTo ?y', `SELECT ?x ?y WHERE { ?x <${label('marriedTo')}> ?y }`, [row('mia', 'bob')]],
      ]) {
        const r = await d.sparqlPost(viewer.key, `@${name}`, query);
        assert.equal(r.status, 200, `${what}: ${r.status} ${r.text.slice(0, 300)}`);
        if (JSON.stringify(rowTexts(r.body)) !== JSON.stringify(expected)) wrong.push(`${path} path: over the view ${what}: got ${JSON.stringify(rowTexts(r.body))}, the stored form is ${JSON.stringify(expected)}`);
      }
      const exported = await fetch(`${d.server.url}/api/brain/spaces/${encodeURIComponent(`@${name}`)}/export/rdf?format=nquads`, { headers: { Authorization: `Bearer ${viewer.key}` }, signal: AbortSignal.timeout(60_000) });
      const text = await exported.text();
      assert.equal(exported.status, 200, text.slice(0, 300));
      const stated = (await parseRdf('nquads', text)).filter(q => q.predicate.value.startsWith(`${baseOf(S)}vocab/edge/`)).map(q => `${q.subject.value.split('/').at(-1)} ${q.predicate.value.split('/').at(-1)} ${q.object.value.split('/').at(-1)}`).sort();
      if (JSON.stringify(stated) !== JSON.stringify(['fluffy ownedBy mia', 'mia marriedTo bob', 'mia owns fluffy', 'tom owns rex'])) wrong.push(`${path} path: the view's export states ${JSON.stringify(stated)}, not the stored spellings`);
      assert.deepEqual(wrong, [], wrong.join('\n'));
    });
  }

  // Q1 (R6): an unbound predicate is read once and each row answered under every spelling it entails, whatever the number of labels with an
  // inverse name. 300 such labels is far past what one pattern per label could be (ENTAILED_PATTERNS_MAX), and every RDF-on space carries the
  // symmetric sameAs and differentFrom, so these shapes go through the entailing source in every space.
  for (const path of ['records', 'index']) {
    it(`${path} path: a space with 300 labels that have an inverse name answers every unbound-predicate pattern, the incoming edges of a bound subject included`, async () => {
      if (path === 'records') await holdToRecords(d, WIDE); else await buildIndex(WIDE);
      const at = (id) => `${baseOf(WIDE)}entity/${id}`;
      const wide = (name) => `${baseOf(WIDE)}vocab/edge/${name}`;
      const triple = (s, p, o) => `o=uri:${at(o)} p=uri:${wide(p)} s=uri:${at(s)}`;
      const wrong = [];
      for (const [name, query, expected] of [
        ['?s ?p ?o', 'SELECT ?s ?p ?o WHERE { ?s ?p ?o }', [triple('ann', 'l0', 'bo'), triple('bo', 'l0inv', 'ann')]],
        ['<ann> ?p ?o', `SELECT ?s ?p ?o WHERE { BIND(<${at('ann')}> AS ?s) ?s ?p ?o }`, [triple('ann', 'l0', 'bo')]],
        ['<bo> ?p ?o: the inverse name of an edge that ends at bo', `SELECT ?s ?p ?o WHERE { BIND(<${at('bo')}> AS ?s) ?s ?p ?o }`, [triple('bo', 'l0inv', 'ann')]],
        ['?s ?p <ann>: the inverse name of an edge that starts at ann', `SELECT ?s ?p ?o WHERE { BIND(<${at('ann')}> AS ?o) ?s ?p ?o }`, [triple('bo', 'l0inv', 'ann')]],
        ['<ann> ?p <bo>', `SELECT ?s ?p ?o WHERE { BIND(<${at('ann')}> AS ?s) BIND(<${at('bo')}> AS ?o) ?s ?p ?o }`, [triple('ann', 'l0', 'bo')]],
        ['<bo> ?p <ann>: the inverse name', `SELECT ?s ?p ?o WHERE { BIND(<${at('bo')}> AS ?s) BIND(<${at('ann')}> AS ?o) ?s ?p ?o }`, [triple('bo', 'l0inv', 'ann')]],
      ]) {
        const r = await d.sparqlPost(admin.key, WIDE, query);
        if (r.status !== 200) { wrong.push(`${path} path: ${name} over 300 labels with an inverse name: ${r.status} ${r.text.slice(0, 200)}`); continue; }
        const got = rowTexts(r.body);
        for (const e of expected) if (!got.includes(e)) wrong.push(`${path} path: ${name}: ${e} is not among ${JSON.stringify(got)}`);
      }
      const described = await d.sparqlPost(admin.key, WIDE, `DESCRIBE <${at('bo')}>`, { headers: { Accept: 'application/n-triples' } });
      if (described.status !== 200) wrong.push(`${path} path: DESCRIBE over 300 labels with an inverse name: ${described.status} ${described.text.slice(0, 200)}`);
      else if (!described.text.includes(`<${at('bo')}> <${wide('l0inv')}> <${at('ann')}>`)) wrong.push(`${path} path: DESCRIBE <bo> does not state the inverse name of the edge that ends at bo: ${described.text.slice(0, 300)}`);
      assert.deepEqual(wrong, [], wrong.join('\n'));
      const bound = await d.sparqlPost(admin.key, WIDE, `SELECT ?s ?o WHERE { ?s <${wide('l0inv')}> ?o }`);
      assert.equal(bound.status, 200, `a bound label's spellings are within the cap: ${bound.text.slice(0, 300)}`);
    });
  }
});
