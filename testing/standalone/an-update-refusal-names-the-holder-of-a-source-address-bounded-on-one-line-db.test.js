/**
 * A SPARQL Update refused for a source address a record holds names that record bounded and on one line (bundle-277 final review, K2; G1-1 of the
 * final fix round).
 *
 * ## The rule
 *
 * A record's `_id` arrives from a peer as any string of at least one character. The Update planner (`secondHoldersOf`) names the holders of the
 * address in the refusal's `records`; each id goes through `peerText`, as the import report's ids do, so a megabyte id makes a short line and an id
 * with a line break cannot start a line of its own. The pure test of the import report (`a-reason-names-the-records-it-holds-bounded-and-on-one-line`)
 * cannot see this path.
 *
 * ## Seen red
 *
 * Expected before the fix: the holder is named by its 100000-character id, whole.
 *
 * Run: node --test testing/standalone/an-update-refusal-names-the-holder-of-a-source-address-bounded-and-on-one-line-db.test.js (server build and the
 * test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openRdfImportDoors } from './_rdf-import-doors.mjs';
import { shopMeta, update, holdToRecords, recordAddress, P1 } from './_source-address-fixture.mjs';

const skip = await mongoSkipReason();
const S = 'updholderbound';
const OWL_SAME_AS = 'http://www.w3.org/2002/07/owl#sameAs';
const ADDER = '5b0a3c1e-0000-4000-8000-0000000000a2';
const { LOG_VALUE_MAX } = await import('../../server/dist/util/log.js');

/** Every `records` array of strings anywhere in an answer. */
function recordsOf(node, out = []) {
  if (Array.isArray(node)) node.forEach(n => recordsOf(n, out));
  else if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if (k === 'records' && Array.isArray(v) && v.every(x => typeof x === 'string')) out.push(...v); else recordsOf(v, out);
    }
  }
  return out;
}

describe('an Update refused for a held source address names the holder bounded and on one line (real routes, real MongoDB)', { skip, timeout: 120_000 }, () => {
  let d, writer;
  before(async () => {
    d = await openRdfImportDoors({ suite: 'upd_holder_bound', spaces: [{ id: S, meta: shopMeta(S, { validationMode: 'strict' }) }] });
    writer = await d.mint('upd-holder-bound-writer', { [S]: d.row({ knowledge: 'write', schema: 'read' }) });
  });
  after(async () => { await d?.close(); });

  for (const [what, holder] of [['a 100000-character id', 'h'.repeat(100_000)], ['an id with a line break', 'h\r\nFORGED line']]) {
    it(`${what}: the refusal names the holder short and on one line`, async () => {
      const entities = d.col(d.spaceCollection(S, 'entities'));
      await entities.deleteMany({});
      await d.seed(S, 'entity', [
        { _id: holder, name: 'Holder', type: 'product', sourceAddresses: [P1], seq: 1 },
        { _id: ADDER, name: 'Adder', type: 'product', seq: 2 },
      ]);
      await holdToRecords(d, S);
      const r = await update(d, writer.key, S, `INSERT DATA { <${recordAddress(S, 'entity', ADDER)}> <${OWL_SAME_AS}> <${P1}> }`);
      assert.notEqual(r.status, 200, r.text.slice(0, 400));
      assert.match(r.text, /source-address-held-by-another/);
      const named = recordsOf(r.body);
      assert.equal(named.length, 1, `the refusal names ${named.length} records: ${r.text.slice(0, 600)}`);
      assert.ok(named[0].length < 2 * LOG_VALUE_MAX, `the holder was named ${named[0].length} characters long`);
      assert.ok(!/[\r\n]/.test(named[0]), `the holder was named with a line break in it: ${JSON.stringify(named[0])}`);
      assert.deepEqual((await entities.findOne({ _id: ADDER })).sourceAddresses ?? [], [], 'the refused Update wrote the address');
    });
  }
});
