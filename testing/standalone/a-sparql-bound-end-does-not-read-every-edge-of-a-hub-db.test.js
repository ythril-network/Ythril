/**
 * A bound end of an unbound-predicate pattern reads the edges of the spelled labels only, never every edge of the record (bundle-277, Q-1099;
 * F1 of the final adversarial review; amendment A5; the cost rule of D-75).
 *
 * ## The rule
 *
 * Every RDF-on space spells two labels in more than one way (the fixed `sameAs` and `differentFrom` are symmetric), so `<x> ?p ?o` also reads the
 * statements that state an edge from its other end: the edges that END at x, of the labels with other spellings. That read is narrowed to those
 * labels. A hub record with more edges than `sparql.maxRecordsRead` (the records path) or `sparql.maxIndexRowsRead` (the index path) answers
 * `<hub> ?p ?o`, `DESCRIBE <hub>` and, mirrored, `?s ?p <far>`, as main answered them (200), and the inverse-name rows are still there.
 *
 * ## Seen red
 *
 * Expected on d7d008652: the turned read of `<hub> ?p ?o` is `(?, ?, hub)` with no label, so it reads every incoming edge and link of the hub and the
 * query is refused 413 sparql_too_much_read, on both paths; `?s ?p <far>` reads every outgoing edge of `far` the same way.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/a-sparql-bound-end-does-not-read-every-edge-of-a-hub-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openSparqlDoors, rdfMeta, baseOf, rowTexts } from './_sparql-doors.mjs';
import { holdToRecords, buildIndex } from './_source-address-fixture.mjs';

const skip = await mongoSkipReason();
const S = 'q1099-hub';
const STAMP = '2026-03-04T05:06:07.000Z';
const SCHEMAS = { entity: { person: {}, pet: {} }, edge: { owns: { inverseOf: 'ownedBy' }, likes: {} } };
/** More edges than the limits set below, and each limit is one the config accepts. */
const EDGES = 1_200;
const LIMIT = 1_000;
const entity = (id, type = 'person') => ({ _id: id, spaceId: S, name: id, type, properties: {}, seq: 1, createdAt: STAMP, updatedAt: STAMP });
const edgeDoc = (id, from, to, label) => ({ _id: id, spaceId: S, from, to, label, seq: 1, createdAt: STAMP, updatedAt: STAMP });
const at = (id) => `${baseOf(S)}entity/${id}`;
const label = (name) => `${baseOf(S)}vocab/edge/${name}`;

let d, admin;
const setLimits = (sparql) => d.loader.mutateConfig(cfg => { cfg.sparql = sparql; });

describe('a bound end of an unbound predicate reads the spelled labels\' edges only', { skip, timeout: 240_000 }, () => {
  before(async () => {
    d = await openSparqlDoors({ suite: 'b277-q1099-hub', spaces: [{ id: S, meta: rdfMeta(S, { typeSchemas: SCHEMAS }) }] });
    await (await import('../../server/dist/brain/links-conversion.js')).convertAndMarkSpaces([{ id: S }]);
    admin = await d.mint('q1099-hub-admin', {}, { admin: true });
    await d.seed(S, 'entity', [entity('hub'), entity('far'), entity('pal'), entity('rex', 'pet'), entity('fido', 'pet')]);
    const fans = Array.from({ length: EDGES }, (_, i) => edgeDoc(`in-${i}`, `fan${i}`, 'hub', 'likes'));
    const follows = Array.from({ length: EDGES }, (_, i) => edgeDoc(`out-${i}`, 'far', `fol${i}`, 'likes'));
    await d.seed(S, 'edge', [...fans, ...follows, edgeDoc('k-in', 'pal', 'hub', 'owns'), edgeDoc('k-out', 'far', 'rex', 'owns'), edgeDoc('k-own', 'hub', 'fido', 'owns')]);
  });
  after(async () => { await d?.close(); });

  for (const path of ['records', 'index']) {
    it(`${path} path: a hub with more edges than the read cap answers <hub> ?p ?o, DESCRIBE <hub> and ?s ?p <far>, the inverse-name rows included`, async () => {
      if (path === 'records') await holdToRecords(d, S); else await buildIndex(S);
      await setLimits({ maxRecordsRead: LIMIT, maxIndexRowsRead: LIMIT });
      try {
        const wrong = [];
        const select = (variable, id) => `SELECT ?s ?p ?o WHERE { BIND(<${at(id)}> AS ?${variable}) ?s ?p ?o }`;
        const bySubject = await d.sparqlPost(admin.key, S, select('s', 'hub'));
        if (bySubject.status !== 200) wrong.push(`${path} path: <hub> ?p ?o over ${EDGES} incoming edges: ${bySubject.status} ${bySubject.text.slice(0, 200)}`);
        else {
          const got = rowTexts(bySubject.body);
          const inverse = `o=uri:${at('pal')} p=uri:${label('ownedBy')} s=uri:${at('hub')}`;
          if (!got.includes(inverse)) wrong.push(`${path} path: <hub> ?p ?o lacks the inverse name of the edge that ends at hub (${inverse}): ${JSON.stringify(got.slice(0, 5))}`);
        }
        const byObject = await d.sparqlPost(admin.key, S, select('o', 'far'));
        if (byObject.status !== 200) wrong.push(`${path} path: ?s ?p <far> over ${EDGES} outgoing edges: ${byObject.status} ${byObject.text.slice(0, 200)}`);
        else {
          const got = rowTexts(byObject.body);
          const inverse = `o=uri:${at('far')} p=uri:${label('ownedBy')} s=uri:${at('rex')}`;
          if (!got.includes(inverse)) wrong.push(`${path} path: ?s ?p <far> lacks the inverse name of the edge that starts at far (${inverse}): ${JSON.stringify(got.slice(0, 5))}`);
        }
        const described = await d.sparqlPost(admin.key, S, `DESCRIBE <${at('hub')}>`, { headers: { Accept: 'application/n-quads' } });
        if (described.status !== 200) wrong.push(`${path} path: DESCRIBE <hub> over ${EDGES} incoming edges: ${described.status} ${described.text.slice(0, 200)}`);
        else if (!described.text.includes(`<${at('hub')}> <${label('ownedBy')}> <${at('pal')}>`)) wrong.push(`${path} path: DESCRIBE <hub> lacks the inverse name of the edge that ends at hub: ${described.text.slice(0, 300)}`);
        assert.deepEqual(wrong, [], wrong.join('\n'));
      } finally { await setLimits(undefined); }
    });
  }
});
