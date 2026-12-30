/**
 * Two texts of a schema file are one text only when every one of their characters is the same, however long they are.
 *
 * ## What it prevents
 *
 * The reader holds each text of a file once and looks a long one up by a digest. A digest is made from bytes, and UTF-8 has no bytes for half of a
 * surrogate pair: it writes every such half as the same replacement character. Two long texts that differ there alone would be one text to the reader,
 * and a type would be given the text of another, or a contradiction between the two would go unseen. JSON can state such a half, so a file can too.
 *
 * ## What it holds
 *
 * - Two texts that differ in one unit of UTF-16 are two texts: at their start, in their middle and at their end, just below the length from which a text
 *   is looked up by its digest and above it.
 * - A copy of a text is the same text.
 * - Two properties keep each its own default value, and two default values of one property that differ contradict each other.
 *
 * Run: node --test testing/standalone/two-long-texts-of-a-schema-file-are-one-only-when-they-are-the-same.test.js (server build)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { read, Q, N, LIT, ex } from './_schema-from-rdf-doors.mjs';

const texts = await import('../../server/dist/rdf/schema-from-rdf-texts.js').catch(() => ({}));

/** Lengths on both sides of the longest text that is looked up by itself (16,383). */
const LENGTHS = [40, 16_383, 16_384, 40_000];
/** Units that a digest can mix up: halves of a pair, the character UTF-8 writes for them, and ordinary letters. */
const UNITS = ['\ud800', '\ud801', '\udbff', '\udc00', '\udfff', '\ufffd', 'a', 'ä', 'я'];
const PLACES = { 'at the start': (unit, rest) => unit + rest, 'in the middle': (unit, rest) => rest.slice(0, rest.length / 2) + unit + rest.slice(rest.length / 2), 'at the end': (unit, rest) => rest + unit };
/** A copy of `value` that shares nothing with it, half pairs included. */
const copyOf = (value) => Buffer.from(value, 'utf16le').toString('utf16le');
const named = (unit) => `U+${unit.charCodeAt(0).toString(16)}`;

describe('two long texts of a schema file', () => {
  for (const [place, at] of Object.entries(PLACES)) {
    it(`are two when one unit ${place} differs, and one when none does`, () => {
      assert.equal(typeof texts.Texts, 'function', 'Texts is not exported by server/src/rdf/schema-from-rdf-texts.ts');
      const mixed = [];
      for (const length of LENGTHS) {
        const reading = new texts.Texts();
        const held = UNITS.map(unit => reading.of(at(unit, 'x'.repeat(length - 1))));
        UNITS.forEach((unit, n) => {
          assert.equal(reading.of(copyOf(at(unit, 'x'.repeat(length - 1)))), held[n], `a copy of a text of ${length} characters with ${named(unit)} is another text`);
          for (let m = n + 1; m < UNITS.length; m++) if (held[n] === held[m]) mixed.push(`${length} characters: ${named(unit)} and ${named(UNITS[m])}`);
        });
      }
      assert.deepEqual(mixed, [], 'texts that differ are one text to the reader');
    });
  }

  /** A property of the type Thing with each of `values` stated as its default value. */
  const property = (name, ...values) => [
    Q(N('shape'), 'sh:property', N(name)), Q(N(name), 'sh:path', ex(name)), Q(N(name), 'sh:datatype', 'xsd:string'),
    ...values.map(value => Q(N(name), 'sh:defaultValue', LIT(value))),
  ];
  const [one, other] = ['\ud800', '\ud801'].map(half => 'x'.repeat(20_000) + half);
  const readAll = (...properties) => read([Q(N('shape'), 'rdf:type', 'sh:NodeShape'), Q(N('shape'), 'sh:targetClass', ex('Thing')), ...properties.flat()]);

  it('stay with the property that states them', () => {
    const { typeSchemas, refusals } = readAll(property('a', one), property('b', other));
    assert.deepEqual(refusals, []);
    const { a, b } = typeSchemas.entity.Thing.propertySchemas;
    assert.ok(a.default === one && b.default === other, `the two default values end in ${named(a.default.at(-1))} and ${named(b.default.at(-1))}`);
  });

  it('contradict each other as two short ones do', () => {
    const twice = (first, second) => readAll(property('a', first, second)).refusals.map(r => [r.code, r.field, r.statements.length]);
    assert.deepEqual(twice('x\ud800', 'x\ud801'), [['contradiction', 'default', 2]], 'fixture: two short default values of one property do not contradict each other');
    assert.deepEqual(twice(one, other), [['contradiction', 'default', 2]]);
  });
});
