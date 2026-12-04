/**
 * A warning that says a check was NOT made never refuses a write, in any mode (Q-774, D-75 row C2).
 *
 * ## The rule
 *
 * `identity_not_checked` says an identity edge (`sameAs`, `differentFrom`) was written past the walk's bound, so it was not checked against
 * the identity edges and types already held. The ticket's doneWhen: such a write "passes with a warning". But `applyValidation` blocks on
 * every row in strict (server/src/spaces/schema-validation.ts), so without a class of its own the warning would refuse every write past the
 * bound in a strict space. The code table marks it `neverRefuses` (the mirror of `refusedInEveryMode`), and `applyValidation` computes
 * `blocked` over the rows that may refuse:
 *
 * - strict: `identity_not_checked` alone passes, and is still a warning; beside a refusing row, the write is refused by that row;
 * - warn: passes, reported; off: passes, nothing said (as every mode-dependent row);
 * - the class is one row of the table: `identity_not_checked` and nothing else, and no code is in both classes.
 *
 * ## Seen red at 179a8fbff
 *
 * `schemaViolation('identity_not_checked', ...)` throws: the code is not in the table.
 *
 * Run: node --test testing/standalone/a-never-refusing-warning-passes-strict.test.js (requires a prior `npm run build` in schema/ and server/)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const { applyValidation } = await import('../../server/dist/spaces/schema-validation.js');
const { schemaViolation, SCHEMA_VIOLATION_CODES } = await import('../../server/dist/spaces/schema-violation-codes.js');
const { classifyUpdateViolations } = await import('../../server/dist/brain/write-validation.js');

const notChecked = () => schemaViolation('identity_not_checked', { label: 'sameAs', bound: 'documents', limit: 200 }, { field: 'identity', value: 'sameAs' });
const contradiction = () => schemaViolation('identity_contradiction', { label: 'differentFrom', other: 'e-1', via: 3 }, { field: 'identity', value: 'differentFrom' });
const meta = (validationMode) => ({ validationMode, typeSchemas: {} });

describe('a never-refusing warning passes every mode', () => {
  it('strict: identity_not_checked alone is not blocked, and is a warning', () => {
    const v = applyValidation(meta('strict'), [notChecked()]);
    assert.deepEqual({ blocked: v.blocked, codes: v.warnings.map(w => w.code) }, { blocked: false, codes: ['identity_not_checked'] });
  });

  it('strict: beside a refusing row, the write is refused (by that row), and both are warnings', () => {
    const v = applyValidation(meta('strict'), [notChecked(), contradiction()]);
    assert.deepEqual({ blocked: v.blocked, codes: v.warnings.map(w => w.code).sort() }, { blocked: true, codes: ['identity_contradiction', 'identity_not_checked'] });
  });

  it('strict: a never-refusing row is never named among the refusing causes, beside a refusing one (S3)', () => {
    const codes = (rows) => rows.map(r => r.code);
    const c = classifyUpdateViolations(meta('strict'), [], [notChecked(), contradiction()]);
    assert.equal(c.blocked, true);
    assert.deepEqual(codes(c.refusing), ['identity_contradiction'], 'refusing');
    assert.deepEqual(codes(c.refusingAll), ['identity_contradiction'], 'refusingAll');
    assert.doesNotMatch(c.message, /was not checked/, c.message);
    // Still reported: introduced and the warnings carry it.
    assert.deepEqual(codes(c.introduced).sort(), ['identity_contradiction', 'identity_not_checked']);
    assert.ok(codes(c.warnings).includes('identity_not_checked'));
    // The same row stored before and after is pre-existing, and a pre-existing never-refusing row refuses nothing either.
    const kept = classifyUpdateViolations(meta('strict'), [notChecked(), contradiction()], [notChecked(), contradiction()]);
    assert.deepEqual(codes(kept.refusingPreExisting), ['identity_contradiction'], 'refusingPreExisting');
  });

  it('warn: passes and is reported; off: passes and nothing is said', () => {
    const warn = applyValidation(meta('warn'), [notChecked()]);
    assert.deepEqual({ blocked: warn.blocked, codes: warn.warnings.map(w => w.code) }, { blocked: false, codes: ['identity_not_checked'] });
    const off = applyValidation(meta('off'), [notChecked()]);
    assert.deepEqual({ blocked: off.blocked, codes: off.warnings.map(w => w.code) }, { blocked: false, codes: [] });
  });

  it('the class is one row of the table, identity_not_checked, and no code is in both classes', () => {
    const rows = Object.entries(SCHEMA_VIOLATION_CODES);
    assert.deepEqual(rows.filter(([, r]) => r.neverRefuses === true).map(([c]) => c), ['identity_not_checked']);
    assert.deepEqual(rows.filter(([, r]) => r.neverRefuses === true && r.refusedInEveryMode === true).map(([c]) => c), []);
  });
});
