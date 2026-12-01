/**
 * The source addresses an import resolves to stored records are charged to the import's memory meter (Q-967, the review's finding 6).
 *
 * ## The defect it prevents
 *
 * `rdf/import-sources.ts` kept every foreign subject a stored record already holds in a plain Map beside the index, and said it grew "with what was
 * imported before, never with the file": a re-import of a file of N subjects holds N entries, uncharged, outside the room the meter keeps one import
 * to. Each is charged now.
 *
 * ## How it is held
 *
 * The act reports what its meter used after the translation (`hooks.memory`). The same file is imported twice into one space: the first time its
 * subjects are new (minted ids, nothing held), the second time every one is held by the record the first import made. The index charges both alike
 * (a minted id, a stored one: 16 bytes of id each way), the digest sets the same statements, so a second figure above the first is the held entries.
 *
 * Run: node --test testing/standalone/the-held-source-addresses-are-charged-to-the-import-meter-db.test.js (server build and the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openRdfImportDoors, baseOf } from './_rdf-import-doors.mjs';
import { shopMeta } from './_source-address-fixture.mjs';

const skip = await mongoSkipReason();
const S = 'srcaddrmeter';
const N = 40;
const RDFS_LABEL = 'http://www.w3.org/2000/01/rdf-schema#label';

describe('the held source addresses are charged to the import meter (real routes, real MongoDB)', { skip, timeout: 120_000 }, () => {
  let d, writer, act;
  before(async () => {
    d = await openRdfImportDoors({ suite: 'src_addr_meter', spaces: [{ id: S, meta: shopMeta(S) }] });
    writer = await d.mint('src-addr-meter-writer', { [S]: d.row({ knowledge: 'write', schema: 'read' }) });
    act = await import('../../server/dist/spaces/rdf-import-act.js');
  });
  after(async () => { act.setRdfImportKnobsForTest?.(null); await d?.close(); });

  it('a re-import of N subjects the first import made is charged more than the first import was', async () => {
    const v = `${baseOf(S)}vocab/`;
    const file = Array.from({ length: N }, (_, i) => `<http://ext.example/things/s${i}> a <${v}entity/product> ; <${RDFS_LABEL}> "s${i}" .`).join('\n') + '\n';
    const used = [];
    act.setRdfImportKnobsForTest({ hooks: { memory: (figure) => { if ('used' in figure) used.push(figure.used); } } });
    const first = await d.importRest(writer.key, S, file);
    assert.equal(first.body?.status, 'completed', first.text.slice(0, 400));
    const second = await d.importRest(writer.key, S, file);
    assert.equal(second.body?.status, 'completed', second.text.slice(0, 400));
    assert.equal(second.body.kinds.entity.converged, N, 'the second import did not meet its records through their addresses');
    assert.equal(used.length, 2, `the act reported ${used.length} memory figures`);
    // Each held entry is charged the entry's own bytes and its address and id: the second import costs at least N entries more than the first, never "a little more".
    const { SOURCE_ENTRY_BYTES } = await import('../../server/dist/rdf/import-memory.js');
    assert.ok(used[1] - used[0] >= N * SOURCE_ENTRY_BYTES, `the held entries are not charged as ${N} entries of ${SOURCE_ENTRY_BYTES} bytes: first ${used[0]}, second ${used[1]}`);
  });
});
