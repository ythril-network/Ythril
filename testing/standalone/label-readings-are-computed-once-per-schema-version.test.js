/**
 * A space's label readings (what each edge label, and each declared inverse name, reads as: Q-765) are computed once per schema version
 * and read from the memo after that (`labelReadingsFor`, `server/src/spaces/schema-closure-memo.ts`).
 *
 * ## What it prevents
 *
 * The owners' cost rule for D-75: no extra document read for any flag, and the closure computed once per schema version and cached. Every
 * traversal hop and every edge write asks "what does this label read as"; a computation per ask is work per hop that grows with the
 * schema, and a memo keyed on the wrong thing answers with a schema the space no longer has. The key is the schema FINGERPRINT
 * (`write.stamp.fp`), which already hashes the inlined `$ref` definitions, so a library edit of a referenced edge entry is a new version.
 *
 * ## What holds
 *
 * - Two reads of an unchanged meta compute once (`_closureBuildCount`, the `_shapeBuildCount` pattern), and the readings answer the
 *   declared inverse (from a `$ref` entry), the symmetric label and the inverse name of the stored label.
 * - A library edit of the `$ref` edge entry recomputes, and the new reading is the edited entry's.
 * - A contradiction that reaches the effective meta (two layers that each pass alone) changes no reading: it is ignored and named.
 *
 * Run: node --test testing/standalone/label-readings-are-computed-once-per-schema-version.test.js   (after the schema and server builds)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { tempInstanceDir } from './_vote-round-instance.mjs';
import { bootSchemaInstance } from './_schema-doors.mjs';

const dir = tempInstanceDir('ythril-label-readings-');
const SPACE = 'pets';
const AT = '2026-01-01T00:00:00.000Z';
const OWNS_ENTRY = Object.freeze({
  name: 'owns-entry', knowledgeType: 'edge', typeName: 'owns', schema: { inverseOf: 'ownedBy' }, createdAt: AT, updatedAt: AT,
});
const META = Object.freeze({ typeSchemas: { edge: { owns: { $ref: 'library:owns-entry' }, knows: { symmetric: true }, partOf: { transitive: true } } } });

describe('label readings are computed once per schema version', () => {
  let inst, memo, stamp;
  before(async () => {
    inst = await bootSchemaInstance(dir, {
      spaces: [
        { id: SPACE, label: 'Pets', folders: [], meta: structuredClone(META) },
        { id: 'general', label: 'General', builtIn: true, folders: [] },
      ],
      library: [OWNS_ENTRY],
    });
    memo = await import('../../server/dist/spaces/schema-closure-memo.js');
    stamp = await import('../../server/dist/spaces/schema-stamp.js');
  });
  after(() => inst?.close());

  it('two reads of an unchanged schema compute once, and the readings answer the declarations', () => {
    const before = memo._closureBuildCount();
    const first = memo.labelReadingsFor(stamp.readMetaForWrite(SPACE));
    assert.equal(memo._closureBuildCount(), before + 1, 'the first read of a schema version computed nothing, or more than once');
    const second = memo.labelReadingsFor(stamp.readMetaForWrite(SPACE));
    assert.equal(memo._closureBuildCount(), before + 1, 'a read of the same schema version computed the readings again');
    assert.equal(second, first, 'the same schema version answered another readings object');
    assert.deepEqual(first.of('ownedBy'), { stored: 'owns', flipped: true, symmetric: false, transitive: false, inverseFunctional: false });
    assert.deepEqual(first.of('owns'), { stored: 'owns', flipped: false, symmetric: false, transitive: false, inverseFunctional: false });
    assert.deepEqual(first.of('knows'), { stored: 'knows', flipped: false, symmetric: true, transitive: false, inverseFunctional: false });
    assert.deepEqual(first.of('partOf'), { stored: 'partOf', flipped: false, symmetric: false, transitive: true, inverseFunctional: false });
    assert.equal(first.of('undeclared'), undefined);
    assert.equal(first.inverseNameOf('owns'), 'ownedBy');
    assert.deepEqual([...first.symmetricLabels()], ['knows']);
    assert.deepEqual([...first.ignored], []);
  });

  it('a library edit of the $ref edge entry is a new version: the readings are computed again, from the edited entry', async () => {
    memo.labelReadingsFor(stamp.readMetaForWrite(SPACE));
    const before = memo._closureBuildCount();
    const answer = await inst.library.put('owns-entry', { knowledgeType: 'edge', typeName: 'owns', schema: { inverseOf: 'heldBy' } });
    assert.equal(answer.refused, false, answer.text);
    const after = memo.labelReadingsFor(stamp.readMetaForWrite(SPACE));
    assert.equal(memo._closureBuildCount(), before + 1, 'the readings were not computed again after the referenced entry changed');
    assert.equal(after.of('ownedBy'), undefined, 'the old inverse name is still read');
    assert.deepEqual(after.of('heldBy'), { stored: 'owns', flipped: true, symmetric: false, transitive: false, inverseFunctional: false });
  });

  it('the schema summary agents read names an inverse label, and the edge-label allowlist admits it (U5)', async () => {
    const { buildSchemaSummary, validateEdge } = await import('../../server/dist/spaces/schema-validation.js');
    const { recordViewOf } = await import('../../server/dist/brain/record-view.js');
    const meta = { typeSchemas: { edge: { owns: { inverseOf: 'ownerOf' }, knows: { symmetric: true } } } };
    assert.match(buildSchemaSummary(meta), /owns \(inverse: ownerOf\)/);
    assert.match(buildSchemaSummary(meta), /knows \(symmetric\)/);
    const edge = (label) => recordViewOf('edge', { _id: 'e1', from: 'a', to: 'b', label });
    assert.deepEqual(validateEdge(meta, edge('ownerOf')).filter(v => v.code === 'type_not_allowed'), [], 'the inverse name was refused as a label');
    assert.equal(validateEdge(meta, edge('neither')).filter(v => v.code === 'type_not_allowed').length, 1, 'the allowlist admits a label nothing declares');
  });

  it('a contradiction in the effective meta changes no reading: it is ignored and named', () => {
    const space = inst.loader.getConfig().spaces.find(s => s.id === SPACE);
    // What two layers that each pass alone can merge into: two labels claiming one inverse name.
    space.meta = { typeSchemas: { edge: { owns: { inverseOf: 'heldBy' }, keeps: { inverseOf: 'heldBy' }, knows: { symmetric: true } } } };
    const readings = memo.labelReadingsFor(stamp.readMetaForWrite(SPACE));
    assert.equal(readings.of('heldBy'), undefined, 'a name two labels claim was read as one of them');
    assert.deepEqual(readings.of('owns'), { stored: 'owns', flipped: false, symmetric: false, transitive: false, inverseFunctional: false });
    assert.deepEqual([...readings.ignored].sort(), ['edge:keeps.inverseOf', 'edge:owns.inverseOf']);
    assert.equal(readings.of('knows').symmetric, true, 'a declaration beside the contradiction was ignored too');
  });
});
