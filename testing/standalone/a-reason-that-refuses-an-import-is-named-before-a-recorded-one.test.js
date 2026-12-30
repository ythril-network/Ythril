/**
 * The report of an RDF import names a reason that refuses it, however many recorded reasons came first (Q-631).
 *
 * ## The rule
 *
 * A report names a bounded number of reasons and counts the rest. A reason that is only recorded (a date that is not clear) does not refuse the
 * import, also in a strict space, so a file can hold more of those than a report names. The reason that refuses the import then stands past the
 * bound: the answer says that the import is refused and does not name the statement to repair. So a refusing reason takes the place of a recorded one.
 *
 * Every reason is counted, named or not, and a refusal past the bound still refuses.
 *
 * Run: npm run build:server, then
 *      node --test testing/standalone/a-reason-that-refuses-an-import-is-named-before-a-recorded-one.test.js
 */
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const { ReportBuilder, RDF_IMPORT_REASONS_NAMED_MAX: MAX } = await import('../../server/dist/rdf/import-report.js');

const reason = (outcome, message) => ({ code: outcome === 'refused' ? 'several-values' : 'date-not-clear', outcome, message, quads: [] });
const recorded = (n) => Array.from({ length: n }, (_, i) => reason('recorded', `recorded ${i}`));
const refusing = (n) => Array.from({ length: n }, (_, i) => reason('refused', `refused ${i}`));

describe('a reason that refuses an import is named before a recorded one', () => {
  let report, builder;
  const tell = (reasons) => { for (const r of reasons) builder.translation(r); };
  const named = (outcome) => report.reasons.filter(r => r.outcome === outcome).map(r => r.message);
  beforeEach(() => {
    report = { reasons: [], reasonCount: 0, reasonsByCode: {} };
    builder = new ReportBuilder(report);
  });

  it('a refusal behind more recorded reasons than a report names is named, and every reason is counted', () => {
    tell([...recorded(MAX + 5), ...refusing(2), ...recorded(3)]);
    assert.deepEqual(named('refused'), ['refused 0', 'refused 1']);
    assert.equal(report.reasons.length, MAX);
    assert.deepEqual([report.reasonCount, report.reasonsByCode], [MAX + 10, { 'date-not-clear': MAX + 8, 'several-values': 2 }]);
    assert.equal(builder.refused, true);
  });

  it('a refusal past the bound takes the place of a recorded reason, never of a refusal, wherever that stands', () => {
    const [first, second] = refusing(2);
    tell([first, ...recorded(MAX), second]);
    assert.deepEqual(named('refused'), ['refused 0', 'refused 1']);
  });

  it('refusals past the bound displace no other refusal', () => {
    tell([...recorded(1), ...refusing(MAX + 5)]);
    assert.deepEqual(named('refused'), refusing(MAX).map(r => r.message));
    assert.equal(report.reasonCount, MAX + 6);
  });

  it('recorded reasons alone refuse nothing', () => {
    tell(recorded(MAX + 5));
    assert.deepEqual([report.reasons.length, builder.refused], [MAX, false]);
  });
});
