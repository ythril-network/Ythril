/**
 * A schema write that sets a property field a member's release does not know names that member, field by field (`membersBehindNewKeys`,
 * Q-991).
 *
 * ## The gap it closes
 *
 * The writer's skew warning walked the top-level meta keys and each TYPE's fields only, so a field inside `propertySchemas.<p>` was never
 * listed: the property `iri` of Q-748 (6.6.0) already reached members on 6.5.x without a word to the writer, and `carries` would have too.
 * A 6.5.x member keeps the layer without the field (its tolerant reader strips it, held by
 * `a-member-before-the-property-mark-keeps-the-schema-without-it.test.js`), so what it loses is the field's meaning: the writer must be told.
 * `NEW_PROPERTY_FIELDS` is held to the previous release's own body by `the-since-table-names-every-key-new-since-the-previous-release`.
 *
 * Run: node --test testing/standalone/a-schema-write-names-members-behind-a-property-field.test.js   (requires a prior build of server/)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';

const member = (instanceId, version) => ({
  instanceId, label: `member ${instanceId}`, url: `https://${instanceId}.example.org`, version, versionCheckedAt: '2026-11-29T00:00:00.000Z',
});
const NETWORKS = [{ id: 'net-1', members: [member('old', '6.5.6'), member('new', '6.6.0')] }];

/** A meta whose type `Product` marks `weight` as a quantity and names `email`'s RDF address. */
const PROPOSAL = {
  typeSchemas: {
    entity: {
      Product: {
        propertySchemas: {
          weight: { type: 'number', carries: { kind: 'quantity', unit: 'kg' } },
          email: { type: 'string', iri: 'https://schema.org/email' },
          sku: { type: 'string' },
        },
      },
    },
  },
};

describe('a write that sets a property field names the members behind it', () => {
  let membersBehindNewKeys;
  before(async () => {
    ({ membersBehindNewKeys } = await import('../../server/dist/sync/meta-skew.js'));
  });

  it('a 6.5.6 member is named for propertySchemas.weight.carries and propertySchemas.email.iri; a 6.6.0 member is not', () => {
    const skew = membersBehindNewKeys(PROPOSAL, NETWORKS);
    const keys = skew.flatMap(s => s.keys).sort();
    assert.deepEqual(keys, [
      'typeSchemas.entity.Product.propertySchemas.email.iri',
      'typeSchemas.entity.Product.propertySchemas.weight.carries',
    ]);
    for (const s of skew) {
      assert.equal(s.since, '6.6.0');
      assert.deepEqual(s.members.map(m => m.label), ['member old']);
    }
  });

  it('an unmarked property with no new field names nobody', () => {
    assert.deepEqual(membersBehindNewKeys({ typeSchemas: { entity: { Product: { propertySchemas: { sku: { type: 'string' } } } } } }, NETWORKS), []);
  });

  it('a field cleared to undefined is not set, so nobody is named for it', () => {
    const cleared = { typeSchemas: { entity: { Product: { propertySchemas: { weight: { type: 'number', carries: undefined } } } } } };
    assert.deepEqual(membersBehindNewKeys(cleared, NETWORKS), []);
  });

  it('the names are bounded: a schema with many marked properties does not list every one', () => {
    const many = {};
    for (let i = 0; i < 200; i++) many[`p${i}`] = { carries: { kind: 'languages' } };
    const skew = membersBehindNewKeys({ typeSchemas: { entity: { Product: { propertySchemas: many } } } }, NETWORKS);
    assert.equal(skew.length, 1);
    assert.ok(skew[0].keys.length < 200, `${skew[0].keys.length} names listed for 200 marked properties`);
    assert.ok(JSON.stringify(skew[0].keys).length < 4_000, `the names take ${JSON.stringify(skew[0].keys).length} characters`);
  });
});
