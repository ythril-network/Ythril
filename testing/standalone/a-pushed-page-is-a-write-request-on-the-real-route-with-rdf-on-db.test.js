/**
 * A page a peer pushes lands inside a write request on the real route, in a space with RDF on, under strict mode (Q-961 S15 fix round 10, Full run 48936802343).
 *
 * ## The rule (ticket Q-961)
 *
 * A write committed and not yet acknowledged is seen by an index answer whole or not at all, per write request. A push is answered by the REST route, so the
 * route's request (`writeRequestMiddleware`, mounted before `/api/sync`) is the request of every document and every page it stores.
 *
 * ## The gap it closes
 *
 * The push-door harness (`_push-door.mjs`) calls a route's handler past the application's middleware, so its refusals in the Full run ("a stamped write of 1 row(s)
 * ... made outside a write request") said nothing about the route. This spec drives the real application over a loopback socket with a real token, as a peer's
 * request reaches it, and holds that each push route stores what it was sent with a marker of the space written for it. A route taken out of the request, or a page
 * accept that left it (detached work), is refused by strict mode and answers 500, and no marker is written.
 *
 * ## The cases
 *
 * 1. **a single document** to each of the four single routes (`facts`, `entities`, `edges`, `chrono`): 200, the record stored, a marker written.
 * 2. **a batch page** of every family at once (`batch-upsert`): 200, every record stored, a marker written.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/a-pushed-page-is-a-write-request-on-the-real-route-with-rdf-on-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { build, derivedLinkBuilder } from './_push-door.mjs';
import { openRdfExportDoors, rdfMeta } from './_rdf-export-doors.mjs';

const skip = await mongoSkipReason();
const S = 'q961-r10-push';
const STRICT = 'YTHRIL_WRITE_REQUEST_STRICT';
let d, admin, link;

/** Run `fn`, and answer what it answered with the markers the space's `rdf_state` was written for meanwhile (a pipeline update that sets `ts`). */
async function markersDuring(fn) {
  const { Collection } = await import('mongodb');
  const updateOne = Collection.prototype.updateOne;
  let opened = 0;
  Collection.prototype.updateOne = function counting(filter, update, ...rest) {
    if (this.collectionName === `${S}_rdf_state` && Array.isArray(update) && JSON.stringify(update).includes('"ts"')) opened++;
    return updateOne.call(this, filter, update, ...rest);
  };
  try { return { result: await fn(), opened }; } finally { Collection.prototype.updateOne = updateOne; }
}

const stored = (collection, id) => d.col(d.spaceCollection(S, collection)).findOne({ _id: id });
const push = (route, body) => d.rest(admin.key, 'POST', `/api/sync${route}?spaceId=${encodeURIComponent(S)}`, body);

describe('a page a peer pushes is a write request on the real route, with RDF on', { skip }, () => {
  before(async () => {
    assert.equal(process.env[STRICT], '1', 'the -db runner sets strict write-request mode: without it a write outside a request is allowed and this spec proves nothing');
    d = await openRdfExportDoors({ suite: 'q961r10push', spaces: [{ id: S, meta: rdfMeta(S) }] });
    admin = await d.mint('q961-r10-push-relay', {}, { admin: true });
    link = await derivedLinkBuilder();
  });
  after(async () => { await d?.close(); });

  const SINGLE = {
    facts: ['/facts', (id) => build.fact(S, id, 5), 'facts'],
    entities: ['/entities', (id) => build.entity(S, id, 5), 'entities'],
    edges: ['/edges', (id) => build.edge(S, id, 5), 'edges'],
    chrono: ['/chrono', (id) => build.chrono(S, id, 5), 'chrono'],
  };
  for (const [family, [route, doc, collection]] of Object.entries(SINGLE)) {
    it(`(1) a ${family} document pushed to its single route lands, under a marker`, async () => {
      const id = `r10-single-${family}`;
      const { result, opened } = await markersDuring(() => push(route, doc(id)));
      assert.equal(result.status, 200, result.text.slice(0, 400));
      assert.ok(await stored(collection, id), `the ${family} document did not land: ${result.text.slice(0, 300)}`);
      assert.ok(opened >= 1, `the ${family} push wrote no marker: it ran outside a write request`);
    });
  }

  it('(2) a batch page of every family lands whole, under a marker', async () => {
    const lnk = link(S, 'r10-batch', 5);
    const page = {
      facts: [build.fact(S, 'r10-batch-fact', 5)],
      entities: [build.entity(S, 'r10-batch-entity', 5)],
      edges: [build.edge(S, 'r10-batch-edge', 5)],
      chrono: [build.chrono(S, 'r10-batch-chrono', 5)],
      links: [lnk],
    };
    const { result, opened } = await markersDuring(() => push('/batch-upsert', page));
    assert.equal(result.status, 200, result.text.slice(0, 400));
    for (const [collection, id] of [['facts', 'r10-batch-fact'], ['entities', 'r10-batch-entity'], ['edges', 'r10-batch-edge'], ['chrono', 'r10-batch-chrono'], ['links', lnk._id]]) {
      assert.ok(await stored(collection, id), `the batch's ${collection} record ${id} did not land: ${result.text.slice(0, 300)}`);
    }
    assert.ok(opened >= 1, 'the batch page wrote no marker: it ran outside a write request');
  });
});
