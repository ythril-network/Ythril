/**
 * A type's schema can mark a property as text in several languages or as a quantity with a usual UCUM unit (`carries`, Q-991), and the
 * mark is held to what it means before anything reads it.
 *
 * ## What holds here
 *
 * - **The two shapes are accepted** (`{ kind: 'languages' }` on a string or untyped property, `{ kind: 'quantity', unit }` on a number), and
 *   everything around them is refused with a sentence that says why: languages on a number, a quantity on a string or untyped property, a
 *   quantity with no unit, a unit that is no UCUM code (Q-990's own sentence with its suggestion), an unknown kind, an extra key.
 * - **A declared `label@de` beside a marked `label` is refused, naming both**: its name would be read as a language of `label`, so the
 *   schema would say two things about one key. The rule is Q-989's `declaredCompanionClashes`; the cut at `@` is spelled only in the naming
 *   module (`no-key-is-cut-at-an-at-sign-outside-the-naming-module.test.js` holds that).
 * - **An unmarked schema reads exactly as before**: its parsed meta and its fingerprint text are those of the schema package at
 *   `fa4b43a6d`, the commit before the field, run as it was (`loadReleaseClosure`). A schema nobody marks must not change its fingerprint,
 *   or every stored record would read as written under another schema.
 *
 * Run: node --test testing/standalone/a-property-can-carry-languages-or-a-quantity.test.js
 * (requires a prior build of schema/ and, in the checkout, the commit before the field: `BEFORE_THE_FIELD` below)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { loadReleaseClosure, releaseSkipReason } from './_previous-release.mjs';
import * as schema from '../../schema/dist/index.js';
import { schemaFingerprintTextOf } from '../../schema/dist/internal.js';

const BEFORE_THE_FIELD = 'fa4b43a6d';
const SPACE_META = 'schema/src/space-meta.ts';
const FINGERPRINT = 'schema/src/schema-fingerprint.ts';

/** The words a property schema is refused with, or null when it is accepted. */
function refusalOf(property) {
  const parsed = schema.PropertySchemaZ.safeParse(property);
  return parsed.success ? null : schema.refusalOfParse(parsed.error).error;
}

/** A meta with one entity type `Product` holding `propertySchemas`. */
const productMeta = (propertySchemas) => ({ typeSchemas: { entity: { Product: { propertySchemas } } } });

describe('a property schema can carry languages or a quantity', () => {
  describe('the accepted shapes', () => {
    for (const [what, property] of [
      ['languages on a string', { type: 'string', carries: { kind: 'languages' } }],
      ['languages on an untyped property', { carries: { kind: 'languages' } }],
      ['a quantity in kg', { type: 'number', carries: { kind: 'quantity', unit: 'kg' } }],
      ['a quantity in a composed unit', { type: 'number', carries: { kind: 'quantity', unit: 'km/h' }, minimum: 0 }],
    ]) {
      it(`${what} is accepted and kept as sent`, () => {
        const parsed = schema.PropertySchemaZ.safeParse(property);
        assert.equal(parsed.success, true, `refused: ${parsed.success ? '' : schema.refusalOfParse(parsed.error).error}`);
        assert.deepEqual(parsed.data.carries, property.carries, 'the mark was accepted and not kept');
      });
    }
  });

  describe('the refused shapes, each with its reason', () => {
    for (const [what, property, words] of [
      ['languages on a number', { type: 'number', carries: { kind: 'languages' } }, /a property that carries languages must be of type string/],
      ['a quantity on a string', { type: 'string', carries: { kind: 'quantity', unit: 'kg' } }, /a quantity must be of type number/],
      ['a quantity on an untyped property', { carries: { kind: 'quantity', unit: 'kg' } }, /a quantity must be of type number/],
      ['a unit that is no UCUM code', { type: 'number', carries: { kind: 'quantity', unit: 'kilo' } }, /"kilo" is not a UCUM unit\. Did you mean kg/],
      ['a quantity with no unit', { type: 'number', carries: { kind: 'quantity' } }, /unit/],
      ['an unknown kind', { type: 'string', carries: { kind: 'currency' } }, /carries/],
      ['an extra key in the mark', { type: 'string', carries: { kind: 'languages', unit: 'kg' } }, /unit/],
    ]) {
      it(`${what} is refused`, () => {
        const words_ = refusalOf(property);
        assert.notEqual(words_, null, `${what} was accepted`);
        assert.match(words_, words);
      });
    }
  });

  describe('a declared companion name beside a marked property', () => {
    it('a declared "label@de" beside "label", which carries languages, is refused naming both', () => {
      const parsed = schema.parseSpaceMeta(productMeta({ label: { type: 'string', carries: { kind: 'languages' } }, 'label@de': { type: 'string' } }));
      assert.equal(parsed.ok, false, 'the schema declares label@de beside a label in several languages, and was accepted');
      assert.match(parsed.message, /property "label@de" cannot be declared beside "label", which carries languages: its name would be read as a language of label\./);
    });
    it('a declared "weight@unit" beside the quantity "weight" is refused naming both', () => {
      const parsed = schema.parseSpaceMeta(productMeta({ weight: { type: 'number', carries: { kind: 'quantity', unit: 'kg' } }, 'weight@unit': { type: 'string' } }));
      assert.equal(parsed.ok, false, 'the schema declares weight@unit beside a quantity, and was accepted');
      assert.match(parsed.message, /property "weight@unit" cannot be declared beside "weight", which is a quantity/);
    });
    it('the same names with no mark are ordinary properties, as before', () => {
      const parsed = schema.parseSpaceMeta(productMeta({ label: { type: 'string' }, 'label@de': { type: 'string' } }));
      assert.equal(parsed.ok, true, parsed.ok ? '' : parsed.message);
    });
  });

  describe(`an unmarked schema reads as it did at ${BEFORE_THE_FIELD}`, { skip: releaseSkipReason(BEFORE_THE_FIELD) }, () => {
    let loaded, old;
    before(async () => {
      loaded = await loadReleaseClosure([SPACE_META, FINGERPRINT], { tag: BEFORE_THE_FIELD });
      old = { ...loaded.modules[SPACE_META], ...loaded.modules[FINGERPRINT] };
    });
    after(() => loaded?.cleanup());

    it('the parsed meta and its fingerprint text are the same', () => {
      const meta = {
        typeSchemas: {
          entity: { Product: { description: 'a product', propertySchemas: { label: { type: 'string', required: true }, weight: { type: 'number', minimum: 0, mergeFn: 'max' } } } },
          fact: { Price: { propertySchemas: { amount: { type: 'number' } } } },
        },
      };
      const was = old.parseSpaceMeta(structuredClone(meta));
      const now = schema.parseSpaceMeta(structuredClone(meta));
      assert.equal(was.ok, true, `the old package refused the sample: ${was.message}`);
      assert.equal(now.ok, true, now.message);
      assert.deepEqual(now.meta, was.meta);
      assert.equal(schemaFingerprintTextOf(now.meta), old.schemaFingerprintTextOf(was.meta));
    });

    it('a marked schema has another fingerprint text than the same schema unmarked (the mark is part of the schema)', () => {
      const unmarked = schema.parseSpaceMeta(productMeta({ label: { type: 'string' } }));
      const marked = schema.parseSpaceMeta(productMeta({ label: { type: 'string', carries: { kind: 'languages' } } }));
      assert.equal(marked.ok, true, marked.ok ? '' : marked.message);
      assert.notEqual(schemaFingerprintTextOf(marked.meta), schemaFingerprintTextOf(unmarked.meta));
    });
  });
});
