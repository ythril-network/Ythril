/**
 * `GET /ld/:spaceId/?sourceAddress=<iri>` answers a source address with the record that holds it (Q-967, design §5 T3, Q6, D8).
 *
 * ## The defect
 *
 * A Linked Data link by the file's address found nothing: the address is not served by this instance, and no record kept it.
 *
 * ## What this spec holds
 *
 * - One holder: `303 See Other` with `Location` the record's own address (Cool URIs for the Semantic Web §4.2; RFC 9110 §15.4.4).
 * - Two holders: `300 Multiple Choices` naming both records (`<Ri> owl:sameAs <X>`).
 * - No holder, and a caller with no rung on the space: the same 404 bytes.
 * - The record's own address answers its statements with `owl:sameAs <X>` among them.
 *
 * Run: node --test testing/standalone/ld-answers-a-source-address-with-its-record-db.test.js (server build and the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openRdfImportDoors } from './_rdf-import-doors.mjs';
import { parseRdf } from './_rdf-export-doors.mjs';
import { shopMeta, OWL_SAME_AS, P1, P2 } from './_source-address-fixture.mjs';

const skip = await mongoSkipReason();
const PUBLIC = 'https://rdf.example.org';
const S = 'srcaddrld';
const OTHER = 'srcaddrldo';
const UNHELD = 'http://bsbm.example.org/instances/Nobody';
const previousPublic = process.env['PUBLIC_BASE_URL'];

describe('/ld/ answers a source address with its record (real routes, real MongoDB)', { skip, timeout: 120_000 }, () => {
  let d, reader, stranger;
  const get = async (path, key, accept = 'application/n-quads') => {
    const r = await fetch(`${d.server.url}${path}`, { headers: { Accept: accept, ...(key ? { Authorization: `Bearer ${key}` } : {}) }, redirect: 'manual', signal: AbortSignal.timeout(60_000) });
    return { status: r.status, headers: r.headers, text: await r.text() };
  };
  const lookup = (address, key) => get(`/ld/${S}/?sourceAddress=${encodeURIComponent(address)}`, key);

  before(async () => {
    process.env['PUBLIC_BASE_URL'] = PUBLIC;
    d = await openRdfImportDoors({ suite: 'src_addr_ld', spaces: [{ id: S, meta: shopMeta(S) }, { id: OTHER, meta: shopMeta(OTHER) }] });
    reader = await d.mint('src-addr-ld-reader', { [S]: d.row({ knowledge: 'read', schema: 'read' }) });
    stranger = await d.mint('src-addr-ld-stranger', { [OTHER]: d.row({ knowledge: 'read', schema: 'read' }) });
    await d.seed(S, 'entity', [
      { _id: 'one', name: 'Alpha', type: 'product', sourceAddresses: [P1] },
      { _id: 'twoa', name: 'Beta A', type: 'product', sourceAddresses: [P2] },
      { _id: 'twob', name: 'Beta B', type: 'product', sourceAddresses: [P2] },
    ]);
  });
  after(async () => {
    await d?.close();
    if (previousPublic === undefined) delete process.env['PUBLIC_BASE_URL']; else process.env['PUBLIC_BASE_URL'] = previousPublic;
  });

  it('one holder: 303 to the record\'s own address', async () => {
    const r = await lookup(P1, reader.key);
    assert.equal(r.status, 303, `${r.status} ${r.text.slice(0, 300)}`);
    assert.equal(r.headers.get('location'), `${PUBLIC}/ld/${S}/entity/one`);
  });

  it('two holders: 300 naming both records', async () => {
    const r = await lookup(P2, reader.key);
    assert.equal(r.status, 300, `${r.status} ${r.text.slice(0, 300)}`);
    const quads = await parseRdf('nquads', r.text);
    assert.deepEqual(quads.filter(q => q.predicate.value === OWL_SAME_AS).map(q => `${q.subject.value} ${q.object.value}`).sort(),
      [`${PUBLIC}/ld/${S}/entity/twoa ${P2}`, `${PUBLIC}/ld/${S}/entity/twob ${P2}`]);
  });

  it('no holder, and no rung on the space: the same 404 bytes', async () => {
    const none = await lookup(UNHELD, reader.key);
    const norung = await lookup(P1, stranger.key);
    assert.equal(none.status, 404);
    assert.equal(norung.status, 404);
    assert.equal(norung.text, none.text, 'the two refusals cannot be told apart');
  });

  it('the record\'s own address answers owl:sameAs among its statements', async () => {
    const r = await get(`/ld/${S}/entity/one`, reader.key);
    assert.equal(r.status, 200, `${r.status} ${r.text.slice(0, 300)}`);
    const quads = await parseRdf('nquads', r.text);
    assert.ok(quads.some(q => q.subject.value === `${PUBLIC}/ld/${S}/entity/one` && q.predicate.value === OWL_SAME_AS && q.object.value === P1), r.text.slice(0, 600));
  });
});
