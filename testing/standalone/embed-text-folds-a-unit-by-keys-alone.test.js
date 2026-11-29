/**
 * The embed text of a quantity reads `weight 300 g`, folded by the record's keys alone, and every record without a number beside its unit
 * companion embeds exactly the bytes it did before (Q-999).
 *
 * ## Why keys alone
 *
 * The embed decision compares the stored text with the text the record makes now (`embedOwed`). A fold that read the schema would make a
 * schema save change the text of every record and re-embed the space; a fold by keys keeps the text a function of the record, so only a
 * record that holds a numeric `<p>` beside a `<p>@unit` string changes, once.
 *
 * ## What this pins
 *
 *  - `{weight: 300, 'weight@unit': 'g'}` embeds as `weight 300 g`, whatever the key order, and the unit key is not written alone.
 *  - Seven records with no numeric value beside a unit companion embed the same bytes as the text before the fold (written here as it was:
 *    each key and value, space-joined): an `@` key that is not `@unit`, a value that reads `x@unit`, a lone `x@unit`, a string beside its
 *    unit, a language companion, an empty and an absent `properties`.
 *  - A language companion stays as stored (`label@de Stuhl`): the German word is in the text both channels read.
 *
 * Run: npm run build:server && node --test testing/standalone/embed-text-folds-a-unit-by-keys-alone.test.js
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';

let propsEmbedText;
before(async () => { ({ propsEmbedText } = await import('../../server/dist/brain/embed-text.js')); });

/** The text before the fold, as `propsEmbedText` wrote it: every key and value. */
const before_ = (p) => (p ? Object.entries(p).map(([k, v]) => `${k} ${String(v)}`).join(' ') : '');

describe('the embed text folds a unit into its quantity by keys alone (Q-999)', () => {
  it('a number beside its unit companion reads "weight 300 g", in any key order', () => {
    assert.equal(propsEmbedText({ label: 'Chair', weight: 300, 'weight@unit': 'g' }), 'label Chair weight 300 g');
    assert.equal(propsEmbedText({ 'weight@unit': 'g', label: 'Chair', weight: 300 }), 'label Chair weight 300 g');
  });

  it('every record without a number beside its unit companion embeds the bytes it did before', () => {
    const cases = [
      { 'a@b': 'x', a: 1 },
      { v: 'x@unit' },
      { 'x@unit': 'g' },
      { w: '300', 'w@unit': 'g' },
      { label: 'Chair', 'label@de': 'Stuhl' },
      {},
      undefined,
    ];
    for (const p of cases) assert.equal(propsEmbedText(p), before_(p), JSON.stringify(p));
  });

  it('a German companion is in the text', () => {
    assert.match(propsEmbedText({ label: 'Chair', 'label@de': 'Stuhl' }), /label@de Stuhl/);
  });
});
