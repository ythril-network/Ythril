/**
 * An RDF import never gives two subjects of one file the same fresh source address (Q-967, the third fix round's finding 7).
 *
 * ## The defect it prevents
 *
 * The translation refused an `owl:sameAs` object another record holds, or another subject of the file is, or a minted record has. An address that
 * NOBODY holds yet, stated by two subjects of one file (`<A> owl:sameAs <Z> . <B> owl:sameAs <Z>`), passed every one of those looks: the import
 * answered 200 and two records held Z, after which every import naming Z was refused whole (`source-address-held-twice`). The run keeps a claim
 * per address kept (the first subject to state it), charged to the import meter, which a window does not reset: the claim split across two windows
 * is refused as the same file in one window is.
 *
 * ## What this spec holds
 *
 * - One window: the file above is refused 409 `source-address-held-twice` naming both subjects' records, and writes nothing.
 * - Two windows (`window: 1`): the same file, the same refusal.
 * - Controls: two subjects stating different fresh addresses are kept.
 *
 * Run: node --test testing/standalone/an-rdf-import-never-gives-two-subjects-one-fresh-source-address-db.test.js (server build and the test MongoDB)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openRdfImportDoors, baseOf } from './_rdf-import-doors.mjs';
import { shopMeta, holdToRecords, OWL_SAME_AS } from './_source-address-fixture.mjs';

const skip = await mongoSkipReason();
const S = 'srcaddrclaim';
const RDFS_LABEL = 'http://www.w3.org/2000/01/rdf-schema#label';
const A = 'http://ext.example.org/things/A';
const B = 'http://ext.example.org/things/B';
const Z = 'http://ext.example.org/things/Z';
const W = 'http://ext.example.org/things/W';

describe('an RDF import never gives two subjects one fresh source address (real routes, real MongoDB)', { skip, timeout: 120_000 }, () => {
  let d, writer, act;
  const entities = () => d.col(d.spaceCollection(S, 'entities'));
  const product = () => `<${baseOf(S)}vocab/entity/product>`;
  const holdersOf = async (address) => (await entities().find({ sourceAddresses: address }).toArray()).map(e => e._id).sort();
  before(async () => {
    d = await openRdfImportDoors({ suite: 'src_addr_claim', spaces: [{ id: S, meta: shopMeta(S, { validationMode: 'strict' }) }] });
    writer = await d.mint('src-addr-claim-writer', { [S]: d.row({ knowledge: 'write', schema: 'read' }) });
    act = await import('../../server/dist/spaces/rdf-import-act.js');
  });
  after(async () => { act.setRdfImportKnobsForTest?.(null); await d?.close(); });
  beforeEach(async () => {
    act.setRdfImportKnobsForTest(null);
    await entities().deleteMany({});
    await holdToRecords(d, S);
  });

  const reasonOf = (r) => ((r.body?.report ?? r.body)?.reasons ?? []).find(x => x.code === 'source-address-claimed-twice');
  const twoClaims = () => `<${A}> a ${product()} ; <${RDFS_LABEL}> "a" ; <${OWL_SAME_AS}> <${Z}> .\n<${B}> a ${product()} ; <${RDFS_LABEL}> "b" ; <${OWL_SAME_AS}> <${Z}> .\n`;

  /** Import the two-claim file and hold the refusal: both records named, nothing written, the address held by none. */
  const refusedWhole = async (where) => {
    const r = await d.importRest(writer.key, S, twoClaims());
    const reason = reasonOf(r);
    assert.ok(reason, `${where}: no source-address-claimed-twice: ${r.status} ${r.text.slice(0, 500)}`);
    assert.equal(r.status, 409);
    assert.equal(new Set(reason.records).size, 2, `${where}: the refusal names ${JSON.stringify(reason.records)}`);
    assert.equal(await entities().countDocuments({ name: { $in: ['a', 'b'] } }), 0, `${where}: a record was written`);
    assert.deepEqual(await holdersOf(Z), [], `${where}: the address is held`);
  };

  it('two subjects stating one fresh address in one window are refused, naming both records, and nothing is written', async () => {
    await refusedWhole('one window');
  });

  it('two subjects stating one fresh address split across two import windows are refused, naming both records, and nothing is written', async () => {
    act.setRdfImportKnobsForTest({ window: 1 });
    await refusedWhole('two windows');
  });

  it('control: two subjects stating different fresh addresses are kept', async () => {
    const file = `<${A}> a ${product()} ; <${RDFS_LABEL}> "a" ; <${OWL_SAME_AS}> <${Z}> .\n<${B}> a ${product()} ; <${RDFS_LABEL}> "b" ; <${OWL_SAME_AS}> <${W}> .\n`;
    act.setRdfImportKnobsForTest({ window: 1 });
    const r = await d.importRest(writer.key, S, file);
    assert.equal(r.body?.status, 'completed', r.text.slice(0, 500));
    assert.equal((await holdersOf(Z)).length, 1);
    assert.equal((await holdersOf(W)).length, 1);
  });
});
