/**
 * Every door a schema is written or checked by takes a marked property (`carries`, Q-991), and a save may not yet change what a stored
 * value of a marked property means.
 *
 * ## What holds here
 *
 * - **Each door accepts a marked schema and stores it as sent**: the space PATCH, MCP `schema_update`, a schema-library definition, and the
 *   dry-run checks (`POST .../validate-schema` and MCP `schema_validate`). They all parse through `PropertySchemaZ`, so a door that kept its
 *   own copy of the body would refuse the field here.
 * - **A changed usual unit, and a mark removed or changed (also by removing its property or its type), are refused** on every inline door, and nothing
 *   is stored: unit-less values stored under `kg` would silently be read in `g`, and companion keys would turn into undeclared keys. This
 *   is the refusal the conversion step (E1, `stampUnit`) TURNS ROUND: when E1 lands, the unit change converts the stored values instead, and
 *   these cases change from "refused" to "converted". Keeping the same mark, or marking a property for the first time, is accepted.
 * - **A library entry's edit refuses the same changes in the same words** (its `PUT` and `PATCH`), and `export-space` leaves out a type
 *   whose entry it would change so, naming why: an entry is the type of every space that references it.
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

  describe('a save may not yet change what a stored value of a marked property means (E1 turns this round)', () => {
    const changes = [
      ['the usual unit changed', { ...MARKED.propertySchemas, weight: { ...WEIGHT, carries: { kind: 'quantity', unit: 'g' } } },
        /the usual unit of Product\.weight cannot change yet: it is kg/],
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
    it('a library entry\'s PATCH that changes the usual unit is refused and the entry is unchanged', async () => {
      const answer = await inst.library.patch('product-marked', { schema: { propertySchemas: { weight: { ...WEIGHT, carries: { kind: 'quantity', unit: 'g' } } } } });
      assert.equal(answer.refused, true, 'the library PATCH accepted a changed usual unit');
      assert.equal(answer.status, 400);
      assert.match(answer.text, /the usual unit of Product\.weight cannot change yet: it is kg/);
      assert.equal(answer.body?.code, 'carries_fixed_until_conversion');
      assert.deepEqual(inst.heldEntry('product-marked').schema, MARKED);
    });
    it('export-space leaves out a type whose entry it would give another usual unit, naming why', async () => {
      const answer = await inst.library.exportSpace({ spaceId: 'marked', groupName: 'shop', namePrefix: 'shop' });
      assert.equal(answer.refused, false, answer.text.slice(0, 400));
      assert.match(JSON.stringify(answer.body?.skipped ?? []), /the usual unit of Product\.weight cannot change yet: it is g/);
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
