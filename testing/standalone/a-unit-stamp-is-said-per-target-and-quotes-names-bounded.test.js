/**
 * What a changed usual unit tells its caller names every target a split stamp reaches, and quotes names and units through the bounded renderer
 * (Q-1002, bundle-392 review of E1, F7 and F8).
 *
 * ## What it prevents
 *
 * - **F7.** A split `Item` into `Light` (kg, the first case) and `Heavy` (g) stamps `weight` kg on every `Item`. The notice read only the first
 *   case: `from: kg, to: kg`, so the answer said nothing changes and `outOfBounds` ignored Heavy's bounds. The notices are one per target whose unit
 *   differs from the stamped one, each read from its own declaration (and the first case's when none differs, as before).
 * - **F8.** The warning sentence (`unit_stamp_leaves_bounds`) and the tool text of a save quoted the type, the property and both units raw: a peer
 *   layer may choose a 64-character UCUM unit with an annotation `{...}`, a caller any type name. Every other sentence about the same names
 *   (`unitStampPrice`, the carries refusal, the step issues) goes through `peerText(x, { max: NAME_QUOTED })`; these two sites now do, so a name of a
 *   thousand characters or one with a line break is cut and escaped the same way everywhere.
 *
 * - **N10 (final review).** The F7 fix counted every target over the WHOLE source type: a split whose two targets both change unit said the same
 *   records twice, and a target's bounds were checked against the records the split sends to the other target. A stamp is ONE notice per source (its
 *   records are counted once); the bounds of a notice are those of a type the stamp reaches alone (a plain type or a rename): a split's conditions are
 *   not a filter the store can apply, so its targets' bounds are not counted rather than counted over the wrong records.
 * - **S-B6 (lens sweep B).** A count that failed or timed out answered `records: 0, counted: 'at_least'`, said "At least 0 records" on the largest spaces.
 *   It answers `counted: 'unknown'` with no number, and the sentences say the records could not be counted.
 *
 * Seen red on 5b01b4517 (F7, F8) and b8de31675 (N10, S-B6), first red lines: the notices of the split name `to: 'kg'`; the warning carries the
 * 1000-character type whole; two notices for one split stamp; the failed count answers `at_least`.
 *
 * Run: node --test testing/standalone/a-unit-stamp-is-said-per-target-and-quotes-names-bounded.test.js (after `npm run build:server`)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const counting = await import('../../server/dist/spaces/unit-stamp-count.js');
const parts = await import('../../server/dist/mcp/tools/schema-update-parts.js');

const qty = (unit, extra = {}) => ({ type: 'number', carries: { kind: 'quantity', unit }, ...extra });
const typeOf = (unit, extra) => ({ propertySchemas: { weight: qty(unit, extra) } });
const LONG = 'x'.repeat(1000);

describe('a unit stamp is said per target, and its names are quoted bounded', () => {
  it('F7, N10: a split into Light (kg) and Heavy (g) names the target whose unit changed, and counts no bounds it cannot attribute', () => {
    const steps = [
      { op: 'splitType', kind: 'entity', from: 'Item', cases: [{ when: 'weight < 10', to: 'Light' }], otherwise: 'Heavy' },
      { op: 'stampUnit', kind: 'entity', type: 'Item', property: 'weight', unit: 'kg' },
    ];
    const after = { typeSchemas: { entity: { Light: typeOf('kg', { maximum: 10 }), Heavy: typeOf('g', { maximum: 5000 }) } } };
    const notices = counting.unitStampNotices(steps, after);
    assert.deepEqual(notices.map(n => [n.type, n.from, n.to]), [['Item', 'kg', 'g']], `the notice reads only the first case: ${JSON.stringify(notices)}`);
    assert.equal(notices[0].bounds, undefined, 'a split\'s bounds are counted over every record of the source type, the other target\'s included');
  });

  it('N10: a split whose two targets both change unit is one notice: its records are counted once', () => {
    const steps = [
      { op: 'splitType', kind: 'entity', from: 'Item', cases: [{ when: 'weight < 10', to: 'Light' }], otherwise: 'Heavy' },
      { op: 'stampUnit', kind: 'entity', type: 'Item', property: 'weight', unit: 'kg' },
    ];
    const after = { typeSchemas: { entity: { Light: typeOf('g', { maximum: 10 }), Heavy: typeOf('mg', { maximum: 5000 }) } } };
    assert.deepEqual(counting.unitStampNotices(steps, after).map(n => [n.type, n.from]), [['Item', 'kg']], 'the same records are said once per target');
  });

  it('N10: a rename of the type keeps its target\'s bounds, which the stamp reaches alone', () => {
    const steps = [
      { op: 'renameType', kind: 'entity', from: 'Item', to: 'Thing' },
      { op: 'stampUnit', kind: 'entity', type: 'Item', property: 'weight', unit: 'kg' },
    ];
    const after = { typeSchemas: { entity: { Thing: typeOf('g', { maximum: 5000 }) } } };
    assert.deepEqual(counting.unitStampNotices(steps, after).map(n => [n.from, n.to, n.bounds]), [['kg', 'g', { maximum: 5000 }]]);
  });

  it('S-B6: a count that cannot be taken answers unknown, with no number, never "at least 0"', async () => {
    const [row] = await counting.countUnitStamps('a\u0000b', [{ kind: 'entity', type: 'Product', property: 'weight', from: 'kg', to: 'g', bounds: { maximum: 1000 } }]);
    assert.equal(row.counted, 'unknown', `the failed count answered ${JSON.stringify(row)}`);
    assert.equal(Object.hasOwn(row, 'records'), false, 'a count nobody took carries a number');
    assert.equal(row.outOfBounds?.counted, 'unknown');
    assert.equal(Object.hasOwn(row.outOfBounds ?? {}, 'records'), false);
  });

  it('S-B6: the warning and the tool text say the records could not be counted', () => {
    const rows = counting.unitStampWarnings([{ kind: 'entity', type: 'Product', property: 'weight', from: 'kg', to: 'g', counted: 'unknown', outOfBounds: { counted: 'unknown' } }]);
    assert.equal(rows.length, 1, 'a count that could not be taken says nothing: the caller is told no record broke the bound');
    assert.match(String(rows[0].message), /could not count/i);
    const text = parts.metaUpdateNoticeText({ convert: { state: 'started', types: [], unitStamps: [{ type: 'Product', property: 'weight', from: 'kg', to: 'g', counted: 'unknown' }] } });
    assert.match(text, /could not count/i);
    assert.doesNotMatch(text, /at least/i);
  });

  it('F7: a split whose every target keeps the stamped unit still says one notice, from the first case', () => {
    const steps = [
      { op: 'splitType', kind: 'entity', from: 'Item', cases: [{ when: 'weight < 10', to: 'Light' }], otherwise: 'Heavy' },
      { op: 'stampUnit', kind: 'entity', type: 'Item', property: 'weight', unit: 'kg' },
    ];
    const after = { typeSchemas: { entity: { Light: typeOf('kg'), Heavy: typeOf('kg') } } };
    assert.deepEqual(counting.unitStampNotices(steps, after).map(n => [n.from, n.to]), [['kg', 'kg']]);
  });

  it('F8: the out-of-bounds warning quotes the type, the property and the units through the bounded renderer', () => {
    const rows = counting.unitStampWarnings([{ kind: 'entity', type: LONG, property: 'a\nb', from: 'kg', to: `g{${LONG}}`, records: 3, counted: 'all', outOfBounds: { records: 3, counted: 'all' } }]);
    assert.equal(rows.length, 1);
    const message = String(rows[0].message);
    assert.ok(!message.includes(LONG), `the 1000-character type is quoted whole: ${message.length} characters`);
    assert.ok(!message.includes('a\nb'), 'a line break in a property name is quoted raw');
    assert.ok(message.length < 700, `the sentence is ${message.length} characters long`);
  });

  it('F8: the tool text of a save quotes the stamp, the types of the run and the renames through the bounded renderer', () => {
    const text = parts.metaUpdateNoticeText({
      convert: { state: 'started', types: [{ kind: 'entity', type: LONG }], unitStamps: [{ type: LONG, property: 'a\nb', from: `kg{${LONG}}`, to: 'g', records: 3, counted: 'all' }] },
      renamed: [{ kind: 'entity', type: 'T', property: 'p', from: LONG, to: 'q\nr' }],
    });
    assert.ok(!text.includes(LONG), `a name of 1000 characters is quoted whole: ${text.length} characters`);
    assert.ok(!text.includes('a\nb') && !text.includes('q\nr'), 'a line break in a name is quoted raw');
  });
});
