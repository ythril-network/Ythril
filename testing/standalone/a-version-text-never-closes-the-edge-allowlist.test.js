/**
 * A version text of a space with RDF on holds the fixed definitions `sameAs` and `differentFrom` as plain definitions, and reads back as no
 * own edge type (Q-769, slice 1 review F1).
 *
 * ## What it prevents
 *
 * The fingerprint text of a space with RDF on carries the fixed definitions (`schemaTextOf`), so a stamp's version text names them. A reader
 * of that text (`versionMetaOf`: the stamp-mode dry run, the version diff, the filter's version reads) gets them back as objects of its own,
 * and the allowlist rule (`kindHasAllowlist`) knew a fixed definition by object identity only. Read back from a text, they counted as own
 * edge types: the dry run against stamps refused `knows` as `type_not_allowed` in a space that declared no edge type, and the diff reported
 * switching RDF on as the edge allowlist going off to on. A fixed definition is known by its content, wherever it came from.
 *
 * ## What holds
 *
 * - The text a stamp names, read back and resolved as the stamp-mode dry run resolves it, closes no edge allowlist and refuses no label.
 * - The diff of the text before RDF is switched on and the text after reports no allowlist change; an own allowlist is on in both.
 * - An own `sameAs` that is not the fixed definition is still an own type (the save doors refuse it while RDF is on).
 *
 * Run: node --test testing/standalone/a-version-text-never-closes-the-edge-allowlist.test.js   (after the schema and server builds)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { tempInstanceDir } from './_vote-round-instance.mjs';
import { bootSchemaInstance } from './_schema-doors.mjs';

const dir = tempInstanceDir('ythril-version-text-fixed-');
let inst, validation, stamp, versionText, diff, schema;
before(async () => {
  inst = await bootSchemaInstance(dir, { spaces: [{ id: 'general', label: 'General', builtIn: true, folders: [] }] });
  schema = await import('../../schema/dist/internal.js');
  validation = await import('../../server/dist/spaces/schema-validation.js');
  stamp = await import('../../server/dist/spaces/schema-stamp.js');
  versionText = await import('../../server/dist/spaces/schema-version-text.js');
  diff = await import('../../server/dist/spaces/schema-diff.js');
});
after(() => inst?.close());

const SHAPES = Object.freeze({
  'no edge type': { typeSchemas: { entity: { Person: {} } } },
  'an edge allowlist': { typeSchemas: { entity: { Person: {} }, edge: { knows: { description: 'who knows whom' } } } },
});
const metaOf = (shape, enabled) => ({ ...structuredClone(SHAPES[shape]), rdf: { enabled } });
/** What the stamp-mode dry run judges a record by: the version's text, read and resolved under the checked space's settings. */
const judgedBy = (meta, settings) => {
  const read = versionText.versionMetaOf(stamp.schemaTextOf(meta));
  assert.ok(read, 'the text of the version did not read');
  return validation.resolveMetaRefs({ ...settings, typeSchemas: read.meta.typeSchemas, rules: read.meta.rules });
};
const edge = (label) => ({ from: 'a', to: 'b', label });
const refusedAsNotAllowed = (meta, label) => validation.validateEdge(meta, edge(label)).some(v => v.code === 'type_not_allowed');

describe('the version text read back', () => {
  for (const shape of Object.keys(SHAPES)) {
    it(`${shape}, RDF on: the allowlist answer and each label's answer are the live schema's`, () => {
      const meta = metaOf(shape, true);
      const live = validation.resolveMetaRefs(meta);
      const read = judgedBy(meta, meta);
      assert.equal(validation.kindHasAllowlist(read.typeSchemas, 'edge'), validation.kindHasAllowlist(live.typeSchemas, 'edge'),
        'the text read back closes (or opens) the edge labels where the live schema does not');
      for (const label of ['knows', 'sameAs', 'differentFrom', 'worksWith']) {
        assert.equal(refusedAsNotAllowed(read, label), refusedAsNotAllowed(live, label),
          `${label}: the dry run against stamps answers type_not_allowed differently from the live check`);
      }
    });
  }

  it('no edge type, RDF on: knows is admitted by the text a stamp names', () => {
    const meta = metaOf('no edge type', true);
    assert.equal(refusedAsNotAllowed(judgedBy(meta, meta), 'knows'), false);
  });
});

describe('the version diff', () => {
  for (const shape of Object.keys(SHAPES)) {
    it(`${shape}: switching RDF on changes no allowlist`, () => {
      const off = stamp.schemaTextOf(metaOf(shape, false));
      const on = stamp.schemaTextOf(metaOf(shape, true));
      assert.notEqual(off, on, 'the switch did not move the text');
      assert.deepEqual(diff.schemaVersionDiff(off, on).allowlists, [], 'the diff reports an allowlist change for the switch');
      assert.deepEqual(diff.schemaVersionDiff(on, off).allowlists, []);
    });
  }
});

describe('what is an own type stays one', () => {
  it('an own sameAs that is not the fixed definition counts as an own edge type', () => {
    const own = { rdf: { enabled: true }, typeSchemas: { edge: { sameAs: { description: 'own' } } } };
    assert.equal(validation.kindHasAllowlist(validation.resolveMetaRefs(own).typeSchemas, 'edge'), true);
    assert.equal(schema.isFixedDefinition('edge', 'sameAs', { description: 'own' }), false);
  });

  it('a definition equal to the fixed one, wherever it came from, is the fixed definition', () => {
    for (const label of schema.RDF_FIXED_LABELS) {
      assert.equal(schema.isFixedDefinition('edge', label, structuredClone(schema.RDF_FIXED_DEFINITIONS[label])), true, label);
    }
    assert.equal(schema.isFixedDefinition('edge', 'sameAs', structuredClone(schema.RDF_FIXED_DEFINITIONS.differentFrom)), false);
    assert.equal(schema.isFixedDefinition('entity', 'sameAs', structuredClone(schema.RDF_FIXED_DEFINITIONS.sameAs)), false);
  });
});
