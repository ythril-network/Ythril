/**
 * A SPARQL Update meets a source address as a query does (Q-967, design §5 T6, Q7): the second import door resolves a held address to its
 * record before the change set is made, and `owl:sameAs` is a statement of the record form an Update can add and remove.
 *
 * ## The defect it prevents
 *
 * Without the resolution, `DELETE WHERE { <X> ?p ?o }` hands the change set statements whose subject is foreign: not stored, then stale, then
 * a re-run that never ends.
 *
 * ## What this spec holds
 *
 * - `DELETE WHERE { <X> <label> ?o }` removes the label of the record holding X, answered once (not stale).
 * - `INSERT DATA { <R> owl:sameAs <Y> }` adds Y to the record's addresses; `DELETE DATA` removes it again (an empty list stays a list).
 * - `INSERT DATA { <X> rdfs:label "n" }` for an address nobody holds is still `subject-not-an-address-here`.
 *
 * Run: node --test testing/standalone/sparql-update-meets-a-source-address-db.test.js (server build and the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openRdfImportDoors } from './_rdf-import-doors.mjs';
import { shopMeta, update, recordAddress, holdToRecords, P1, P2 } from './_source-address-fixture.mjs';

const skip = await mongoSkipReason();
const S = 'srcaddrupd';
const RDFS_LABEL = 'http://www.w3.org/2000/01/rdf-schema#label';
const DESC = 'http://schema.org/description';
const OWL_SAME_AS = 'http://www.w3.org/2002/07/owl#sameAs';
const Y = 'http://other.example.org/things/alpha';
const UNHELD = 'http://bsbm.example.org/instances/Nobody';
const A = '5b0a3c1e-0000-4000-8000-0000000000a1';
const B = '5b0a3c1e-0000-4000-8000-0000000000b2';

describe('a SPARQL Update meets a source address (real routes, real MongoDB)', { skip, timeout: 120_000 }, () => {
  let d, writer;
  const stored = (id) => d.col(d.spaceCollection(S, 'entities')).findOne({ _id: id });
  before(async () => {
    d = await openRdfImportDoors({ suite: 'src_addr_upd', spaces: [{ id: S, meta: shopMeta(S) }] });
    writer = await d.mint('src-addr-upd-writer', { [S]: d.row({ knowledge: 'write', schema: 'read' }) });
    await d.seed(S, 'entity', [
      { _id: A, name: 'Alpha', type: 'product', description: 'old words', sourceAddresses: [P1], seq: 1 },
      { _id: B, name: 'Beta', type: 'product', sourceAddresses: [P2], seq: 2 },
    ]);
    await holdToRecords(d, S);
  });
  after(async () => { await d?.close(); });

  it('DELETE WHERE by a source address removes the record\'s statement, once', async () => {
    const r = await update(d, writer.key, S, `DELETE WHERE { <${P1}> <${DESC}> ?o }`);
    assert.equal(r.status, 200, r.text.slice(0, 400));
    assert.equal((await stored(A)).description, undefined, 'the description of the record holding P1 is gone');
  });

  it('INSERT DATA owl:sameAs adds an address, DELETE DATA removes it', async () => {
    const at = recordAddress(S, 'entity', A);
    const add = await update(d, writer.key, S, `INSERT DATA { <${at}> <${OWL_SAME_AS}> <${Y}> }`);
    assert.equal(add.status, 200, add.text.slice(0, 400));
    assert.deepEqual([...(await stored(A)).sourceAddresses].sort(), [P1, Y].sort());
    const drop = await update(d, writer.key, S, `DELETE DATA { <${at}> <${OWL_SAME_AS}> <${Y}> . <${at}> <${OWL_SAME_AS}> <${P1}> }`);
    assert.equal(drop.status, 200, drop.text.slice(0, 400));
    assert.deepEqual((await stored(A)).sourceAddresses, [], 'every address removed leaves an empty list, so the removal replicates');
  });

  it('INSERT DATA naming an address nobody holds is still refused as subject-not-an-address-here', async () => {
    const r = await update(d, writer.key, S, `INSERT DATA { <${UNHELD}> <${RDFS_LABEL}> "n" }`);
    assert.notEqual(r.status, 200, r.text.slice(0, 400));
    assert.match(r.text, /subject-not-an-address-here/);
  });
});
