/**
 * Every door a schema is written or checked by takes a marked property (`carries`, Q-991), and a save may not yet change what a stored
 * value of a marked property means.
 *
 * ## What holds here
 *
 * - **Each door accepts a marked schema and stores it as sent**: the space PATCH, MCP `schema_update`, a schema-library definition, and the
 *   dry-run checks (`POST .../validate-schema` and MCP `schema_validate`). They all parse through `PropertySchemaZ`, so a door that kept its
 *   own copy of the body would refuse the field here.
 * - **A changed usual unit converts** on every inline door (Q-1002 turned the refusal round): the door adds the step `stampUnit`, which writes
 *   the old unit onto the values stored without one, and the answer names it with the records it keeps (MCP in words). A unit that does not
 *   compare (kg to m) is refused, `usual_unit_not_comparable`; a caller without the price of the rewrite (knowledge admin) is refused 403.
 * - **A mark removed or changed (also by removing its property or its type) is refused** on every inline door, and nothing is stored: companion
 *   keys would turn into undeclared keys. Keeping the same mark, or marking a property for the first time, is accepted.
 * - **A library entry's edit refuses the same changes** (its `PUT` and `PATCH`), and `export-space` leaves out a type whose entry it would change
 *   so, naming why: an entry is the type of every space that references it. A unit change there names the door that converts it (D2).
 *
 * Run: node --test testing/standalone/every-schema-door-takes-a-property-mark.test.js   (requires a prior build of schema/ and server/)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { tempInstanceDir } from './_vote-round-instance.mjs';
import { bootSchemaInstance, INLINE_DOORS, VALIDATE_DOORS } from './_schema-doors.mjs';

const dir = tempInstanceDir('ythril-property-mark-');

const LABEL = Object.freeze({ type: 'string', carries: { kind: 'languages' } });
const WEIGHT = Object.freeze({ type: 'number', minimum: 0, carries: { kind: 'quantity', unit: 'kg' } });
const MARKED = Object.freeze({ propertySchemas: { label: LABEL, weight: WEIGHT, sku: { type: 'string' } } });
const metaWith = (product) => ({ typeSchemas: { entity: { Product: product } } });
const AT = '2026-11-01T00:00:00.000Z';
/** A library entry holding the marks: every space that references it stores values under them, as an inline type's do. */
const MARKED_ENTRY = Object.freeze({ name: 'product-marked', knowledgeType: 'entity', typeName: 'Product', schema: MARKED, createdAt: AT, updatedAt: AT });
/** The entry `export-space` from the space `marked` with the prefix `shop` would replace, holding the same type in another unit. */
const EXPORTED_ENTRY = Object.freeze({
  name: 'shop-entity-product', knowledgeType: 'entity', typeName: 'Product', createdAt: AT, updatedAt: AT,
  schema: { propertySchemas: { ...MARKED.propertySchemas, weight: { ...WEIGHT, carries: { kind: 'quantity', unit: 'g' } } } },
});

describe('every schema door takes a property mark', () => {
  let inst;
  before(async () => {
    inst = await bootSchemaInstance(dir, {
      spaces: [
        { id: 'general', label: 'General', builtIn: true, folders: [] },
        { id: 'marked', label: 'Marked', folders: [], meta: structuredClone(metaWith(MARKED)) },
      ],
      library: [structuredClone(MARKED_ENTRY), structuredClone(EXPORTED_ENTRY)],
    });
  });
  beforeEach(() => inst.reset());
  after(() => inst?.close());

  describe('each door accepts a marked schema', () => {
    for (const door of ['space-patch', 'mcp-schema-update']) {
      it(`${door} stores the marks as sent`, async () => {
        const answer = await inst.doors[door]('general', structuredClone(metaWith(MARKED)));
        assert.equal(answer.refused, false, `${door} refused a marked schema: ${answer.text.slice(0, 400)}`);
        assert.deepEqual(inst.heldTypes('general').entity.Product.propertySchemas, MARKED.propertySchemas);
      });
    }
    it('a schema-library definition stores the marks as sent', async () => {
      const answer = await inst.library.post({ name: 'product-v1', knowledgeType: 'entity', typeName: 'Product', schema: structuredClone(MARKED) });
      assert.equal(answer.refused, false, `the library refused a marked schema: ${answer.text.slice(0, 400)}`);
      assert.deepEqual(inst.heldEntry('product-v1').schema.propertySchemas, MARKED.propertySchemas);
    });
    for (const door of VALIDATE_DOORS) {
      it(`${door} checks a marked schema without refusing it`, async () => {
        const answer = await inst.doors[door]('general', structuredClone(metaWith(MARKED)));
        assert.equal(answer.refused, false, `${door} refused a marked schema: ${answer.text.slice(0, 400)}`);
      });
    }
    for (const door of [...INLINE_DOORS, ...VALIDATE_DOORS]) {
      it(`${door} refuses a unit that is no UCUM code, with the converter's sentence`, async () => {
        const answer = await inst.doors[door]('general', metaWith({ propertySchemas: { weight: { type: 'number', carries: { kind: 'quantity', unit: 'kilo' } } } }));
        assert.equal(answer.refused, true, `${door} accepted the unit "kilo"`);
        assert.match(answer.text, /is not a UCUM unit\. Did you mean kg/);
        assert.deepEqual(inst.heldTypes('general'), {});
      });
    }
  });

  describe('a changed usual unit converts on every inline door (Q-1002 turned this round)', () => {
    const IN_G = { ...MARKED.propertySchemas, weight: { ...WEIGHT, carries: { kind: 'quantity', unit: 'g' } } };
    for (const door of INLINE_DOORS) {
      it(`${door}: kg to g is stored, and the answer names the step and the records it keeps`, async () => {
        const answer = await inst.doors[door]('marked', metaWith({ propertySchemas: structuredClone(IN_G) }));
        assert.equal(answer.refused, false, `${door} refused a changed usual unit: ${answer.text.slice(0, 400)}`);
        assert.deepEqual(inst.heldTypes('marked').entity.Product.propertySchemas.weight.carries, { kind: 'quantity', unit: 'g' });
        if (door.startsWith('mcp-')) {
          // Said with the count, or (this file runs with no database) as a count that could not be taken: never "at least 0".
          assert.match(answer.text, /(Product records keep|Could not count the Product records that keep) what they say: their weight is written as kg before the usual unit becomes g/);
        } else {
          const stamp = answer.body?.convert?.unitStamps?.[0];
          assert.ok(stamp, `${door} answered no convert.unitStamps: ${answer.text.slice(0, 400)}`);
          // `minimum: 0` is a bound: the answer also counts the records the stamp leaves out of it (Q5), counted as the records are.
          assert.deepEqual({ ...stamp, records: undefined, counted: undefined, outOfBounds: undefined },
            { kind: 'entity', type: 'Product', property: 'weight', from: 'kg', to: 'g', records: undefined, counted: undefined, outOfBounds: undefined });
          // Counted, or `unknown` with no number when the store could not count (this file runs with no database: S-B6, never "at least 0").
          assert.ok(['all', 'unknown'].includes(stamp.outOfBounds?.counted), `outOfBounds is ${JSON.stringify(stamp.outOfBounds)}`);
          assert.ok(['all', 'unknown'].includes(stamp.counted), `counted is ${stamp.counted}`);
          assert.equal(typeof stamp.records, stamp.counted === 'all' ? 'number' : 'undefined');
        }
      });
      it(`${door}: kg to m does not compare and is refused as usual_unit_not_comparable, nothing stored`, async () => {
        const before = inst.heldTypes('marked');
        const answer = await inst.doors[door]('marked', metaWith({ propertySchemas: { ...structuredClone(MARKED.propertySchemas), weight: { ...WEIGHT, carries: { kind: 'quantity', unit: 'm' } } } }));
        assert.equal(answer.refused, true, `${door} accepted kg to m`);
        assert.equal(answer.status, 400);
        assert.match(answer.text, /the usual unit of Product\.weight cannot become m/);
        if (!door.startsWith('mcp-')) assert.equal(answer.body?.code, 'usual_unit_not_comparable');
        assert.deepEqual(inst.heldTypes('marked'), before);
      });
    }
    const SCHEMA_ONLY = { instanceAdmin: false, createSpaces: false, floor: null,
      perSpace: { marked: { knowledge: 'write', files: 'none', schema: 'admin', dataQuality: 'none', networks: 'none' } } };
    for (const door of ['space-patch', 'mcp-schema-update']) {
      it(`${door}: a caller without the knowledge admin rung is refused the rewrite a unit change starts (A3), nothing stored`, async () => {
        const before = inst.heldTypes('marked');
        const answer = await inst.doors[door]('marked', metaWith({ propertySchemas: structuredClone(IN_G) }), SCHEMA_ONLY);
        assert.equal(answer.refused, true, `${door} let a schema admin rewrite every record`);
        assert.equal(answer.status, 403, answer.text.slice(0, 300));
        // A refusal for missing rights names the types the caller sent and no count of records it may not read (review of E1, F5).
        assert.match(answer.text, /changing the usual unit rewrites Product records: /);
        assert.doesNotMatch(answer.text, /rewrites (at least )?\d+ /);
        assert.deepEqual(inst.heldTypes('marked'), before);
      });
    }
  });

  describe('a save may not change what a stored value of a marked property means otherwise', () => {
    const changes = [
      ['the quantity mark removed', { ...MARKED.propertySchemas, weight: { type: 'number', minimum: 0 } },
        /the mark on Product\.weight cannot be removed or changed yet/],
      ['the languages mark removed', { ...MARKED.propertySchemas, label: { type: 'string' } },
        /the mark on Product\.label cannot be removed or changed yet/],
    ];
    for (const door of INLINE_DOORS) {
      for (const [what, propertySchemas, words] of changes) {
        it(`${door}: ${what} is refused and nothing is stored`, async () => {
          const before = inst.heldTypes('marked');
          const answer = await inst.doors[door]('marked', metaWith({ propertySchemas: structuredClone(propertySchemas) }));
          assert.equal(answer.refused, true, `${door} accepted a save with ${what}`);
          assert.equal(answer.status, 400);
          assert.match(answer.text, words);
          // A REST answer carries the code; an MCP tool says the sentence, as it says every refusal.
          if (!door.startsWith('mcp-')) assert.equal(answer.body?.code, 'carries_fixed_until_conversion');
          assert.deepEqual(inst.heldTypes('marked'), before, `${door} refused and still stored a change`);
        });
      }
    }
    // A library entry is the type of every space that references it: its edit changes what their stored values mean exactly as an inline
    // save does, so each door that replaces an entry's schema refuses the same changes in the same words.
    for (const [what, propertySchemas, words] of changes) {
      it(`a library entry's PUT: ${what} is refused and the entry is unchanged`, async () => {
        const answer = await inst.library.put('product-marked', { knowledgeType: 'entity', typeName: 'Product', schema: { propertySchemas: structuredClone(propertySchemas) } });
        assert.equal(answer.refused, true, `the library PUT accepted an edit with ${what}`);
        assert.equal(answer.status, 400);
        assert.match(answer.text, words);
        assert.equal(answer.body?.code, 'carries_fixed_until_conversion');
        assert.deepEqual(inst.heldEntry('product-marked').schema, MARKED);
      });
    }
    it('a library entry\'s PUT and PATCH that change the usual unit are refused, naming the door that converts (D2), and the entry is unchanged', async () => {
      const words = /the usual unit of Product\.weight cannot change in a library entry: \d+ spaces? uses? it, and (its|their) stored values are in kg\. Copy the type into the space and change it there, which writes kg onto the values stored without a unit/;
      const IN_G = { ...MARKED.propertySchemas, weight: { ...WEIGHT, carries: { kind: 'quantity', unit: 'g' } } };
      for (const answer of [
        await inst.library.put('product-marked', { knowledgeType: 'entity', typeName: 'Product', schema: { propertySchemas: structuredClone(IN_G) } }),
        await inst.library.patch('product-marked', { schema: { propertySchemas: { weight: { ...WEIGHT, carries: { kind: 'quantity', unit: 'g' } } } } }),
      ]) {
        assert.equal(answer.refused, true, 'a library door accepted a changed usual unit');
        assert.equal(answer.status, 400);
        assert.match(answer.text, words);
        assert.equal(answer.body?.code, 'carries_fixed_until_conversion');
        assert.deepEqual(inst.heldEntry('product-marked').schema, MARKED);
      }
    });
    it('export-space leaves out a type whose entry it would give another usual unit, naming why', async () => {
      const answer = await inst.library.exportSpace({ spaceId: 'marked', groupName: 'shop', namePrefix: 'shop' });
      assert.equal(answer.refused, false, answer.text.slice(0, 400));
      assert.match(JSON.stringify(answer.body?.skipped ?? []), /the usual unit of Product\.weight cannot change in a library entry: \d+ spaces? uses? it, and (its|their) stored values are in g/);
      assert.deepEqual(inst.heldEntry('shop-entity-product').schema, EXPORTED_ENTRY.schema);
    });
    it('a library entry\'s PUT with the same marks is accepted', async () => {
      const answer = await inst.library.put('product-marked', { knowledgeType: 'entity', typeName: 'Product', schema: structuredClone(MARKED) });
      assert.equal(answer.refused, false, answer.text.slice(0, 400));
    });
    it('the same marks sent again, and a property marked for the first time, are accepted', async () => {
      const answer = await inst.doors['space-patch']('marked', metaWith({ propertySchemas: { ...structuredClone(MARKED.propertySchemas), sku: { type: 'string', carries: { kind: 'languages' } } } }));
      assert.equal(answer.refused, false, answer.text.slice(0, 400));
      assert.deepEqual(inst.heldTypes('marked').entity.Product.propertySchemas.sku.carries, { kind: 'languages' });
    });
    it('a marked property removed on its own is refused: marked again in another unit it would read the stored values in it (the same words as removing the mark)', async () => {
      const answer = await inst.doors['space-patch']('marked', metaWith({ propertySchemas: { sku: { type: 'string' } } }));
      assert.equal(answer.refused, true, 'the removal of a marked property was accepted');
      assert.match(answer.text, /the mark on Product\.(label|weight) cannot be removed or changed yet/);
    });
  });
});
