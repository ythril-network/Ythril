/**
 * A reason's `records` (the ids of the stored records it names) are bounded and escaped, as every value a peer chose is (bundle-277, G1-1 of the
 * final fix round; Q-967, Q-1098).
 *
 * ## The rule
 *
 * A record's `_id` arrives from a peer as any string of at least one character (`IncomingEntityDoc`, and its kin, bound no more). The import's
 * report names the ids a reason holds (`source-address-held-by-another`, `-held-twice`, `-claimed-twice`), and so does the Update's refusal;
 * each id goes through `peerText` where it enters the report, so a megabyte id makes a short line, not a megabyte of one, and an id with a
 * line break cannot start a line of its own. An id of the ordinary shape is unchanged.
 *
 * ## Seen red
 *
 * Expected before the fix: the 100000-character id is named whole (`records[0].length` 100000, past the bound).
 *
 * Run: npm run build:server, then
 *      node --test testing/standalone/a-reason-names-the-records-it-holds-bounded-and-on-one-line.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const { ReportBuilder } = await import('../../server/dist/rdf/import-report.js');
const { LOG_VALUE_MAX } = await import('../../server/dist/util/log.js');

const report = () => ({ reasons: [], reasonCount: 0, reasonsByCode: {} });
const reason = (records) => ({ code: 'source-address-held-by-another', outcome: 'refused', message: 'held', quads: [], records });

describe('a reason names the records it holds bounded and on one line', () => {
  it('a huge id and an id with a line break are made short and single-line; an ordinary id is unchanged', () => {
    const r = report();
    const builder = new ReportBuilder(r);
    builder.translation(reason(['b4e18d22-6a04-42e5-b683-6a87eb8086d6', 'x'.repeat(100_000), 'a\r\nFORGED line']));
    const [ordinary, huge, broken] = r.reasons[0].records;
    assert.equal(ordinary, 'b4e18d22-6a04-42e5-b683-6a87eb8086d6');
    assert.ok(huge.length < 2 * LOG_VALUE_MAX, `a 100000-character id was named ${huge.length} characters long`);
    assert.ok(!/[\r\n]/.test(broken), `an id with a line break was named with the break in it: ${JSON.stringify(broken)}`);
  });
});
