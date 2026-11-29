/**
 * A merge whose survivor would hold more source addresses than a record may keep is refused, never trimmed (Q-967, the review's finding 5).
 *
 * ## The defect it prevents
 *
 * `executeMerge` joined the survivor's and the absorbed record's addresses, sorted them and sliced to the cap of 8, so a survivor of 5 and an
 * absorbed record of 5 others lost two addresses without a word, and a query, a link and a re-import by them found nothing. The union over the cap now
 * refuses the merge (`source-addresses-over-bound`, 422), naming the count and the bound, before anything is written.
 *
 * ## What this spec holds
 *
 * - 5 + 5 distinct addresses: the merge answers 422 `source-addresses-over-bound` naming 10 and 8; both records are as they were.
 * - Control: 4 + 5 with one in common (8 distinct) merges and the survivor holds all 8.
 *
 * Run: node --test testing/standalone/a-merge-over-the-source-address-cap-is-refused-db.test.js (server build and the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openRdfImportDoors } from './_rdf-import-doors.mjs';
import { shopMeta } from './_source-address-fixture.mjs';

const skip = await mongoSkipReason();
const S = 'srcaddrmergecap';
const addresses = (from, n) => Array.from({ length: n }, (_, i) => `http://ext.example/things/${String.fromCharCode(97 + from + i)}`);

describe('a merge over the source address cap is refused (real routes, real MongoDB)', { skip, timeout: 120_000 }, () => {
  let d, writer;
  const stored = (id) => d.col(d.spaceCollection(S, 'entities')).findOne({ _id: id });
  const pair = async (survivorAddresses, absorbedAddresses) => {
    const make = async (name, sourceAddresses) => {
      const r = await d.rest(writer.key, 'POST', `/api/brain/spaces/${S}/entities`, { name, type: 'product' });
      assert.ok(r.status < 300, r.text.slice(0, 200));
      const id = r.body._id ?? r.body.id ?? r.body.entity?._id;
      await d.col(d.spaceCollection(S, 'entities')).updateOne({ _id: id }, { $set: { sourceAddresses } });
      return id;
    };
    return { survivor: await make(`Survivor ${survivorAddresses.length}`, survivorAddresses), absorbed: await make(`Absorbed ${absorbedAddresses.length}`, absorbedAddresses) };
  };
  const merge = (p) => d.rest(writer.key, 'POST', `/api/brain/spaces/${S}/entities/${p.survivor}/merge/${p.absorbed}`, {});
  before(async () => {
    d = await openRdfImportDoors({ suite: 'src_addr_mergecap', spaces: [{ id: S, meta: shopMeta(S) }] });
    writer = await d.mint('src-addr-mergecap-writer', { [S]: d.row({ knowledge: 'write', schema: 'read' }) });
  });
  after(async () => { await d?.close(); });

  it('5 and 5 distinct addresses: refused 422 source-addresses-over-bound naming the count, both records untouched', async () => {
    const mine = addresses(0, 5); const theirs = addresses(5, 5);
    const p = await pair(mine, theirs);
    const m = await merge(p);
    assert.equal(m.status, 422, `${m.status} ${m.text.slice(0, 300)}`);
    assert.equal(m.body?.code, 'source-addresses-over-bound', m.text.slice(0, 300));
    assert.match(m.text, /10/, 'the refusal does not name the count');
    assert.match(m.text, /\b8\b/, 'the refusal does not name the bound');
    assert.deepEqual([...(await stored(p.survivor)).sourceAddresses].sort(), mine, 'the survivor lost addresses');
    assert.ok(await stored(p.absorbed), 'the absorbed record was deleted');
    assert.deepEqual([...(await stored(p.absorbed)).sourceAddresses].sort(), theirs);
  });

  it('control: 4 and 5 with one in common merge, and the survivor holds all 8', async () => {
    const mine = addresses(10, 4); const theirs = [mine[0], ...addresses(14, 4)];
    const p = await pair(mine, theirs);
    const m = await merge(p);
    assert.ok(m.status < 300, `${m.status} ${m.text.slice(0, 300)}`);
    assert.deepEqual([...(await stored(p.survivor)).sourceAddresses].sort(), [...new Set([...mine, ...theirs])].sort());
  });
});
