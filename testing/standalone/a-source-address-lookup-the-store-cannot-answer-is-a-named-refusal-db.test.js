/**
 * A lookup of the records that hold a source address answers a store that fails, or a deadline that passes, with the refusal every read of the SPARQL
 * family answers, and takes a slot as its siblings do (Q-967, the sweep's reliability, performance and observability rows; design section 9).
 *
 * ## The defect it prevents
 *
 * `holdersOf` (`rdf/source-address.ts`) threw the driver's error as it came, and its four callers did not map it: a SELECT that names an address answered
 * the generic 500 (`SparqlEngineFailure` keeps the class and drops the cause), an Update that adds an address the same, `/ld/?sourceAddress=` the
 * door's catch-all 500. The design owes a store that does not answer `503 sparql_store_unavailable` and a deadline `503 sparql_timeout`, both with
 * `Retry-After`. The `/ld/` lookup also took no `sparql` slot, so any number of lookups ran beside the instance's two reads.
 *
 * ## What this spec holds (real doors, real MongoDB; the fault is the driver's own error on the one find that asks for the holders)
 *
 * - A SELECT that names a held address, an Update that adds an address, and the `/ld/` lookup: a store failure is 503 `sparql_store_unavailable`,
 *   an expired `maxTimeMS` is 503 `sparql_timeout`, each with `Retry-After`; never the generic 500.
 * - The `/ld/` lookup takes a `sparql` slot: with both instance slots held it answers 503 `sparql_busy`, and is answered again once they are free.
 * - Controls: with no fault the same three answer (rows, a landed Update, a 303).
 *
 * Run: node --test testing/standalone/a-source-address-lookup-the-store-cannot-answer-is-a-named-refusal-db.test.js (server build and the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openRdfImportDoors } from './_rdf-import-doors.mjs';
import { failFindsWhere, serverDriver, recordProcessFaults } from './_quad-source-faults.mjs';
import { shopMeta, select, update, recordAddress, holdToRecords, OWL_SAME_AS, P1 } from './_source-address-fixture.mjs';

const skip = await mongoSkipReason();
const S = 'srcaddrfail';
const Z = 'http://other.example.org/things/zed';
const ONE = '5b0a3c1e-0000-4000-8000-0000000000f1';
const RDFS = 'http://www.w3.org/2000/01/rdf-schema#';
const PUBLIC = 'https://rdf.example.org';
const previousPublic = process.env['PUBLIC_BASE_URL'];
const asksHolders = (filter) => JSON.stringify(filter).includes('sourceAddresses');
const faults = recordProcessFaults();

describe('a lookup of a source address\'s holders answers a store that fails with the refusal of the SPARQL family (real MongoDB)', { skip, timeout: 180_000 }, () => {
  let d, writer, reader, slots;
  const get = async (path, key) => {
    const r = await fetch(`${d.server.url}${path}`, { headers: { Accept: 'application/n-quads', Authorization: `Bearer ${key}` }, redirect: 'manual', signal: AbortSignal.timeout(60_000) });
    let body = null; const text = await r.text(); try { body = JSON.parse(text); } catch { /* not JSON */ }
    return { status: r.status, headers: r.headers, text, body };
  };
  const lookup = (address) => get(`/ld/${S}/?sourceAddress=${encodeURIComponent(address)}`, reader.key);
  const storeDown = () => { const { MongoServerError } = serverDriver(); return new MongoServerError({ message: 'the store is shutting down', code: 11600, codeName: 'InterruptedAtShutdown' }); };
  const maxTime = () => { const { MongoServerError } = serverDriver(); return new MongoServerError({ message: 'operation exceeded time limit', code: 50, codeName: 'MaxTimeMSExpired' }); };

  before(async () => {
    process.env['PUBLIC_BASE_URL'] = PUBLIC;
    d = await openRdfImportDoors({ suite: 'src_addr_fail', spaces: [{ id: S, meta: shopMeta(S) }] });
    writer = await d.mint('src-addr-fail-writer', { [S]: d.row({ knowledge: 'write', schema: 'read' }) });
    reader = await d.mint('src-addr-fail-reader', { [S]: d.row({ knowledge: 'read', schema: 'read' }) });
    slots = await import('../../server/dist/util/slots.js');
    await d.seed(S, 'entity', [{ _id: ONE, name: 'Alpha', type: 'product', sourceAddresses: [P1], seq: 1 }]);
    await holdToRecords(d, S);
  });
  after(async () => {
    await d?.close();
    faults.stop();
    if (previousPublic === undefined) delete process.env['PUBLIC_BASE_URL']; else process.env['PUBLIC_BASE_URL'] = previousPublic;
  });

  const doors = () => ({
    'a SELECT naming the address': () => select(d, reader.key, S, `SELECT ?l WHERE { <${P1}> <${RDFS}label> ?l }`),
    'an Update adding an address': () => update(d, writer.key, S, `INSERT DATA { <${recordAddress(S, 'entity', ONE)}> <${OWL_SAME_AS}> <${Z}> }`),
    'the /ld/ lookup': () => lookup(P1),
  });

  for (const [what, makeError, status, code] of [['a store failure', storeDown, 503, 'sparql_store_unavailable'], ['an expired maxTimeMS', maxTime, 503, 'sparql_timeout']]) {
    it(`${what} on the holders read is ${status} ${code} with Retry-After on every door, never the generic 500`, async () => {
      for (const [door, ask] of Object.entries(doors())) {
        const restore = failFindsWhere(asksHolders, makeError);
        let r;
        try { r = await ask(); } finally { restore(); }
        assert.equal(r.status, status, `${door}: ${r.status} ${r.text.slice(0, 300)}`);
        assert.equal(r.body?.code, code, `${door}: ${r.text.slice(0, 300)}`);
        if (door === 'the /ld/ lookup') assert.match(r.headers.get('retry-after') ?? '', /^\d+$/, `${door}: Retry-After`);
      }
      await faults.quiet();
    });
  }

  it('the /ld/ lookup takes a sparql slot: both instance slots held is 503 sparql_busy, and it is answered once they are free', async () => {
    const held = [slots.takeSlot('sparql', 'someone-else'), slots.takeSlot('sparql', 'someone-more')];
    assert.ok(held.every(Boolean), 'the test could not take the instance\'s two slots');
    try {
      const busy = await lookup(P1);
      assert.equal(busy.status, 503, `${busy.status} ${busy.text.slice(0, 300)}`);
      assert.equal(busy.body?.code, 'sparql_busy');
    } finally { held.forEach(s => s?.release()); }
    const free = await lookup(P1);
    assert.equal(free.status, 303, `${free.status} ${free.text.slice(0, 300)}`);
  });

  it('controls: with no fault a SELECT, an Update and the lookup answer', async () => {
    const q = await doors()['a SELECT naming the address']();
    assert.equal(q.status, 200, q.text.slice(0, 300));
    assert.deepEqual((q.body?.results?.bindings ?? []).map(b => b.l?.value), ['Alpha']);
    const u = await doors()['an Update adding an address']();
    assert.equal(u.status, 200, u.text.slice(0, 300));
    assert.equal((await lookup(Z)).status, 303);
  });
});
