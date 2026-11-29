/**
 * A member on the published release before the property mark (`carries`, Q-991) keeps a meta that carries it, without the mark, and names
 * what it left out, instead of refusing the network's schema layer; this build keeps the mark.
 *
 * ## Why the old reader is loaded, not described
 *
 * The receiver is `v6.5.7`'s own schema package (the newest published release, whose `schema/src` is identical to `v6.5.6`'s), run as it shipped (`loadReleaseClosure`): its tolerant reader (`readPeerMeta`, R6-7) strips
 * an unknown property field before its strict parse. That is the premise the design stands on (a previous-release member keeps syncing a
 * meta with the field), so it is measured here, as `the-meta-reader-tolerates-what-a-newer-build-sends.test.js` measures it for meta keys.
 * The writer's half (a warning naming the members that predate the field) is `the-since-table-names-every-key-new-since-the-previous-release`
 * and `membersBehindNewKeys`, held in `a-schema-write-names-members-behind-a-property-field.test.js`.
 *
 * Run: node --test testing/standalone/a-member-before-the-property-mark-keeps-the-schema-without-it.test.js
 * (requires a prior build of schema/ and the tag v6.5.7 in the checkout)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { loadReleaseClosure, releaseSkipReason } from './_previous-release.mjs';
import { readPeerMeta } from '../../schema/dist/internal.js';

const PUBLISHED = 'v6.5.7';
const SPACE_META = 'schema/src/space-meta.ts';

/** What a newer member sends: a type with a property in several languages and a quantity, beside an unmarked property. */
const SENT = Object.freeze({
  purpose: 'products',
  typeSchemas: {
    entity: {
      Product: {
        propertySchemas: {
          label: { type: 'string', required: true, carries: { kind: 'languages' } },
          weight: { type: 'number', minimum: 0, carries: { kind: 'quantity', unit: 'kg' } },
          sku: { type: 'string' },
        },
      },
    },
  },
});

describe(`the property mark against the published release (${PUBLISHED})`, { skip: releaseSkipReason(PUBLISHED) }, () => {
  let loaded, old;
  before(async () => {
    loaded = await loadReleaseClosure([SPACE_META], { tag: PUBLISHED });
    old = loaded.modules[SPACE_META];
  });
  after(() => loaded?.cleanup());

  it('the premise: the published body refuses the mark when it is parsed strictly (so the tolerant reader is what keeps the layer)', () => {
    assert.equal(old.parseSpaceMeta(structuredClone(SENT)).ok, false, `${PUBLISHED} accepts carries: the skew this file is about does not exist`);
  });

  it('its tolerant reader keeps the meta without the mark and names each mark it left out', () => {
    const read = old.readPeerMeta(structuredClone(SENT));
    assert.equal(read.ok, true, `${PUBLISHED} refused the whole layer for the mark: ${read.message}`);
    assert.deepEqual(read.meta.typeSchemas.entity.Product.propertySchemas, {
      label: { type: 'string', required: true },
      weight: { type: 'number', minimum: 0 },
      sku: { type: 'string' },
    });
    assert.equal(read.meta.purpose, 'products', 'a known field of the same meta was lost');
    assert.deepEqual([...read.unknown].sort(), [
      'typeSchemas.entity.Product.propertySchemas.label.carries',
      'typeSchemas.entity.Product.propertySchemas.weight.carries',
    ]);
  });

  it('this build reads the same meta whole, the mark kept and nothing named', () => {
    const read = readPeerMeta(structuredClone(SENT));
    assert.equal(read.ok, true, read.message);
    assert.deepEqual(read.meta.typeSchemas, SENT.typeSchemas);
    assert.deepEqual(read.unknown, []);
  });
});
