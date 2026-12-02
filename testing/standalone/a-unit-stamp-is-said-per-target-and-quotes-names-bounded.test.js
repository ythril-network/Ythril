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
 * Seen red on 5b01b4517, first red lines: the notices of the split name `to: 'kg'`; the warning carries the 1000-character type whole.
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
  it('F7: a split into Light (kg) and Heavy (g) names the target whose unit changed, with its own bounds', () => {
    const steps = [
      { op: 'splitType', kind: 'entity', from: 'Item', cases: [{ when: 'weight < 10', to: 'Light' }], otherwise: 'Heavy' },
      { op: 'stampUnit', kind: 'entity', type: 'Item', property: 'weight', unit: 'kg' },
    ];
    const after = { typeSchemas: { entity: { Light: typeOf('kg', { maximum: 10 }), Heavy: typeOf('g', { maximum: 5000 }) } } };
    const notices = counting.unitStampNotices(steps, after);
    assert.deepEqual(notices.map(n => [n.type, n.from, n.to]), [['Item', 'kg', 'g']], `the notice reads only the first case: ${JSON.stringify(notices)}`);
    assert.deepEqual(notices[0].bounds, { maximum: 5000 }, 'the bounds are the first case\'s, not the target whose unit changed');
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
