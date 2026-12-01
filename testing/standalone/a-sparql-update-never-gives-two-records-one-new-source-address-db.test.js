/**
 * One SPARQL Update never gives two records the same new source address (Q-967, the review's finding 3).
 *
 * ## The defect it prevents
 *
 * The Update's second-holder guard collected the addresses a change set adds in a map keyed by address, so a second addition of the same address
 * overwrote the first: `INSERT DATA { <R1> owl:sameAs <Z> . <R2> owl:sameAs <Z> }` found no stored holder of Z and wrote both. The additions are a
 * list per address now, and two in one change set are refused as a stored second holder is.
 *
 * Run: node --test testing/standalone/a-sparql-update-never-gives-two-records-one-new-source-address-db.test.js (server build and the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openRdfImportDoors } from './_rdf-import-doors.mjs';
import { shopMeta, update, recordAddress, holdToRecords, OWL_SAME_AS, P1, P2 } from './_source-address-fixture.mjs';

const skip = await mongoSkipReason();
const S = 'srcaddrtwoadds';
const Z = 'http://other.example.org/things/zed';
const A = '5b0a3c1e-0000-4000-8000-0000000000d1';
const B = '5b0a3c1e-0000-4000-8000-0000000000d2';

describe('one SPARQL Update never gives two records one new source address (real routes, real MongoDB)', { skip, timeout: 120_000 }, () => {
  let d, writer;
  const stored = (id) => d.col(d.spaceCollection(S, 'entities')).findOne({ _id: id });
  before(async () => {
    d = await openRdfImportDoors({ suite: 'src_addr_two_adds', spaces: [{ id: S, meta: shopMeta(S) }] });
    writer = await d.mint('src-addr-two-adds-writer', { [S]: d.row({ knowledge: 'write', schema: 'read' }) });
    await d.seed(S, 'entity', [
      { _id: A, name: 'Alpha', type: 'product', sourceAddresses: [P1], seq: 1 },
      { _id: B, name: 'Beta', type: 'product', sourceAddresses: [P2], seq: 2 },
    ]);
    await holdToRecords(d, S);
  });
  after(async () => { await d?.close(); });

  it('two additions of one address in one change set are refused, and neither record gets it', async () => {
    const [a, b] = [recordAddress(S, 'entity', A), recordAddress(S, 'entity', B)];
    const r = await update(d, writer.key, S, `INSERT DATA { <${a}> <${OWL_SAME_AS}> <${Z}> . <${b}> <${OWL_SAME_AS}> <${Z}> }`);
    assert.notEqual(r.status, 200, r.text.slice(0, 400));
    assert.match(r.text, /source-address-claimed-twice/);
    assert.deepEqual((await stored(A)).sourceAddresses, [P1], 'the first record took the address');
    assert.deepEqual((await stored(B)).sourceAddresses, [P2], 'the second record took the address');
  });

  it('control: one addition of the address to one record lands', async () => {
    const r = await update(d, writer.key, S, `INSERT DATA { <${recordAddress(S, 'entity', A)}> <${OWL_SAME_AS}> <${Z}> }`);
    assert.equal(r.status, 200, r.text.slice(0, 400));
    assert.deepEqual([...(await stored(A)).sourceAddresses].sort(), [P1, Z].sort());
  });
});
