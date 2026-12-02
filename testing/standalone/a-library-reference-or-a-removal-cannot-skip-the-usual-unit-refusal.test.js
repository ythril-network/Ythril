/**
 * The refusal of a changed usual unit (`carries`, Q-991) reads the schema a space RUNS before and after the save: its `$ref`s resolved from
 * the library and each network's layer laid over its own definitions, not the own definitions as stored.
 *
 * ## What it prevents (bundle-388 review, finding 4)
 *
 * The refusal read the base as the stored own meta, `$ref` unresolved, and skipped a side with no `propertySchemas`, so each of these was
 * accepted and silently read unit-less stored values in another unit:
 *
 * - a type that is a `$ref` to an entry marked kg, saved inline in g;
 * - an inline kg type saved as a `$ref` to an entry marked g;
 * - the marked property removed from its type, then marked again in g (two saves);
 * - the marked type deleted (`DELETE .../typeSchemas/:kt/:type`), then put again in g.
 *
 * A mark cannot leave a type by being removed with its property or its type either: the removal is refused in the same words as removing
 * the mark, until the conversion step (E1) exists.
 *
 * Run: node --test testing/standalone/a-library-reference-or-a-removal-cannot-skip-the-usual-unit-refusal.test.js   (requires a prior build of schema/ and server/)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { tempInstanceDir, callRoute } from './_vote-round-instance.mjs';
import { bootSchemaInstance, INLINE_DOORS } from './_schema-doors.mjs';

const dir = tempInstanceDir('ythril-carries-resolved-');
const kg = { type: 'number', carries: { kind: 'quantity', unit: 'kg' } };
const g = { type: 'number', carries: { kind: 'quantity', unit: 'g' } };
const AT = '2026-11-01T00:00:00.000Z';
const entry = (name, weight) => ({ name, knowledgeType: 'entity', typeName: 'Product', schema: { propertySchemas: { weight } }, createdAt: AT, updatedAt: AT });
const metaWith = (product) => ({ typeSchemas: { entity: { Product: product } } });
const CODE = 'carries_fixed_until_conversion';

describe('the usual-unit refusal reads the schema a space runs', () => {
  let inst, spacesRouter;
  before(async () => {
    inst = await bootSchemaInstance(dir, {
      spaces: [
        { id: 'general', label: 'General', builtIn: true, folders: [] },
        { id: 'by-ref', label: 'By ref', folders: [], meta: metaWith({ $ref: 'library:kg-product' }) },
        { id: 'inline', label: 'Inline', folders: [], meta: metaWith({ propertySchemas: { weight: kg } }) },
      ],
      library: [entry('kg-product', kg), entry('g-product', g)],
    });
    ({ spacesRouter } = await import('../../server/dist/api/spaces.js'));
  });
  beforeEach(() => inst.reset());
  after(() => inst?.close());

  const refusedWith = (answer, what) => {
    assert.equal(answer.refused, true, what);
    assert.equal(answer.status, 400, answer.text);
    assert.match(answer.text, /cannot (change|be removed or changed) yet/);
    if (answer.body) assert.equal(answer.body.code, CODE);
  };

  /** Q-1002: a unit change is no longer refused; it converts from the unit the space RAN, which a `$ref` holds. */
  const stampedFromKg = (answer, door) => {
    assert.equal(answer.refused, false, `${door} refused a unit change: ${answer.text.slice(0, 300)}`);
    if (door.startsWith('mcp-')) assert.match(answer.text, /their weight is written as kg before the usual unit becomes g/);
    else assert.deepEqual(answer.body?.convert?.unitStamps?.map(u => [u.from, u.to]), [['kg', 'g']], answer.text.slice(0, 300));
  };

  for (const door of INLINE_DOORS) {
    it(`${door}: a type that is a $ref to a kg entry, saved inline in g, converts from kg (the unit read through the reference)`, async () => {
      stampedFromKg(await inst.doors[door]('by-ref', metaWith({ propertySchemas: { weight: structuredClone(g) } })), door);
    });
    it(`${door}: an inline kg type saved as a $ref to a g entry converts from kg (the unit read through the reference)`, async () => {
      stampedFromKg(await inst.doors[door]('inline', metaWith({ $ref: 'library:g-product' })), door);
    });
    it(`${door}: the marked property removed from its type is refused`, async () => {
      const before = inst.heldTypes('inline');
      refusedWith(await inst.doors[door]('inline', metaWith({ propertySchemas: { sku: { type: 'string' } } })), `${door} accepted the removal of a marked property`);
      assert.deepEqual(inst.heldTypes('inline'), before);
    });
  }

  it('the marked type deleted, then put again in g: the delete is refused, so the g cannot be a first mark', async () => {
    const before = inst.heldTypes('inline');
    const answer = await callRoute(spacesRouter, 'delete', '/:id/meta/typeSchemas/:knowledgeType/:typeName',
      { params: { id: 'inline', knowledgeType: 'entity', typeName: 'Product' }, authToken: { rights: { instanceAdmin: true, perSpace: {} } } });
    refusedWith({ refused: answer.code >= 400, status: answer.code, text: JSON.stringify(answer.body), body: answer.body }, 'the DELETE of a marked type was accepted');
    assert.deepEqual(inst.heldTypes('inline'), before);
  });

  it('a marked property that stays, a type that carries no mark, and a first mark are still accepted', async () => {
    const same = await inst.doors['space-patch']('inline', metaWith({ propertySchemas: { weight: structuredClone(kg), sku: { type: 'string' } } }));
    assert.equal(same.refused, false, same.text.slice(0, 300));
    const other = await inst.doors['space-patch']('inline', { typeSchemas: { entity: { Note: { propertySchemas: { body: { type: 'string' } } } } } });
    assert.equal(other.refused, false, other.text.slice(0, 300));
    const first = await inst.doors['space-patch']('by-ref', metaWith({ $ref: 'library:kg-product' }));
    assert.equal(first.refused, false, first.text.slice(0, 300));
  });
});
