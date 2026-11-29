/**
 * An RDF import keeps each subject's source address on the record it becomes, and the export states it back as `owl:sameAs` (Q-967, design
 * §5 T1).
 *
 * ## The defect
 *
 * An import minted every foreign subject a new id and kept the file's address nowhere: a SPARQL query, a Linked Data link or a second import
 * by the file's address found nothing, and every BSBM query binding a product address answered 0 rows.
 *
 * ## What this spec holds
 *
 * - Each record imported from a foreign subject holds `sourceAddresses: [<subject>]`, an entity, its feature and its offer alike.
 * - The export states `<record> owl:sameAs <subject>` for each, in every graph format.
 * - A blank subject has no address and holds nothing; a subject under the space's own base holds nothing.
 *
 * Run: node --test testing/standalone/an-rdf-import-keeps-each-subjects-source-address-db.test.js (server build and the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openRdfImportDoors } from './_rdf-import-doors.mjs';
import { parseRdf } from './_rdf-export-doors.mjs';
import { exportText } from './_rdf-source-fixture.mjs';
import { shopMeta, shopTurtle, entityNamed, recordAddress, OWL_SAME_AS, P1, P2, F1, O1 } from './_source-address-fixture.mjs';

const skip = await mongoSkipReason();
const S = 'srcaddrkeep';

describe('an RDF import keeps each subject\'s source address (real routes, real MongoDB)', { skip, timeout: 180_000 }, () => {
  let d, writer;
  before(async () => {
    d = await openRdfImportDoors({ suite: 'src_addr_keep', spaces: [{ id: S, meta: shopMeta(S) }] });
    writer = await d.mint('src-addr-keep-writer', { [S]: d.row({ knowledge: 'write', schema: 'read' }) });
    const r = await d.importRest(writer.key, S, shopTurtle(S, { blank: true, own: true }), { params: { blankNodes: 'mint' } });
    assert.equal(r.status, 200, r.text.slice(0, 500));
    assert.equal(r.body.status, 'completed', r.text.slice(0, 500));
  });
  after(async () => { await d?.close(); });

  it('each record imported from a foreign subject holds that subject\'s address, and only it', async () => {
    for (const [name, address] of [['Alpha', P1], ['Beta', P2], ['Shiny', F1], ['Offer one', O1]]) {
      const doc = await entityNamed(d, S, name);
      assert.ok(doc, `${name} was imported`);
      assert.deepEqual(doc.sourceAddresses, [address], `${name} keeps the address its subject had in the file`);
    }
  });

  it('a blank subject and a subject under the space\'s own base hold no source address', async () => {
    const blank = await entityNamed(d, S, 'Blank feature');
    assert.ok(blank, 'the blank feature was minted');
    assert.equal(blank.sourceAddresses, undefined, 'a blank node has no address to keep');
    const own = await entityNamed(d, S, 'Own');
    assert.ok(own, 'the product under the space\'s base was imported');
    assert.equal(own.sourceAddresses, undefined, 'an address under this instance\'s own base is never kept');
  });

  for (const format of ['nquads', 'turtle', 'jsonld']) {
    it(`${format}: the export states <record> owl:sameAs <subject> for each kept address`, async () => {
      const quads = await parseRdf(format, await exportText(d, writer.key, S, format));
      const sameAs = quads.filter(q => q.predicate.value === OWL_SAME_AS).map(q => `${q.subject.value} ${q.object.value}`).sort();
      const expected = [];
      for (const [name, address] of [['Alpha', P1], ['Beta', P2], ['Shiny', F1], ['Offer one', O1]]) {
        expected.push(`${recordAddress(S, 'entity', (await entityNamed(d, S, name))._id)} ${address}`);
      }
      assert.deepEqual(sameAs, expected.sort());
    });
  }
});
