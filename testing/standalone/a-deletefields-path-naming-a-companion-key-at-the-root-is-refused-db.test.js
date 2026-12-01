/**
 * A `deleteFields` path at the record root that names a companion key is refused, saying the `properties.` form (Q-994, bundle-389 drive D1).
 *
 * ## What it prevents
 *
 * `deleteFields: ["label@de"]` (a bare, record-root path) answered 200 and removed nothing: a root path names a field of the record, a
 * language or unit companion key lives under `properties`, and a path to a field the record does not have is a silent no-op. The
 * documented form is `properties.label@de`. The one reader (`validateDeleteFields`, which every update door, the planners and the file-meta
 * door ask) now refuses a root segment holding `@` with the sentence that names the form, so no door answers 200 for a removal that did not
 * happen.
 *
 * Run: node --test testing/standalone/a-deletefields-path-naming-a-companion-key-at-the-root-is-refused-db.test.js   (the doors need a harness database; a build of schema/ and server/)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { MODES, spaceOf, IDS, openCompanionKeyDoors } from './_companion-key-doors.mjs';
import { escapeRegExp } from '../../scripts/_shared/escape-regexp.mjs';
const skip = await mongoSkipReason();
let d, validateDeleteFields;
// Loaded after the door is open: the server's modules read the config path the harness sets.
before(async () => {
  if (skip) return;
  d = await openCompanionKeyDoors({ suite: 'delrootcmp' });
  ({ validateDeleteFields } = await import('../../server/dist/brain/delete-fields.js'));
});
after(async () => { await d?.close(); });

describe('validateDeleteFields refuses a root path that names a companion key', { skip }, () => {
  for (const path of ['label@de', 'weight@unit', 'label@zh-Hant']) {
    it(`${path} is refused and the sentence names properties.${path}`, () => {
      const v = validateDeleteFields([path]);
      assert.equal(v.ok, false);
      assert.match(v.error, new RegExp(`properties\\.${escapeRegExp(path)}`));
    });
  }
  for (const path of ['properties.label@de', 'properties.weight@unit', 'description', 'properties.note']) {
    it(`${path} is accepted`, () => {
      assert.deepEqual(validateDeleteFields([path]), { ok: true });
    });
  }
});

beforeEach(async () => { if (!skip) for (const mode of MODES) await d.fresh(mode, { note: 'n', 'label@de': 'Stuhl', 'label@fr': 'chaise' }); });

describe('every update door refuses a root path naming a companion key and removes nothing', { skip }, () => {
  const KINDS = { entity: 'entities', fact: 'facts', chrono: 'chrono', edge: 'edges' };
  for (const [kind, seg] of Object.entries(KINDS)) {
    for (const mode of MODES) {
      it(`REST update ${kind} ${mode}`, async () => {
        const a = await d.rest('PATCH', `/api/brain/spaces/${spaceOf(mode)}/${seg}/${IDS[kind]}`, { deleteFields: ['label@de'] });
        assert.ok(a.status >= 400 && a.status < 500, `${a.status} ${a.text.slice(0, 300)}`);
        assert.match(a.text, /properties\.label@de/);
        assert.equal((await d.stored(mode, kind)).properties['label@de'], 'Stuhl');
      });
      it(`MCP update_${kind} ${mode}`, async () => {
        const a = await d.mcp(`update_${kind}`, { space: spaceOf(mode), id: IDS[kind], deleteFields: ['label@de'] });
        assert.equal(a.isError, true, a.text.slice(0, 300));
        assert.match(a.text, /properties\.label@de/);
        assert.equal((await d.stored(mode, kind)).properties['label@de'], 'Stuhl');
      });
    }
  }
});

/**
 * The schema-library door asks the same reader, and its paths do not start with `properties.`: the key of a schema's properties is
 * `propertySchemas` (`libraryDeletePathProblem` refuses `properties.*`). The sentence names the door's own prefix, never one that door
 * refuses (bundle-389 review of the fix round, R2-5).
 */
describe('the schema-library door names its own prefix in the same refusal', { skip }, () => {
  const AT = '2026-11-01T00:00:00.000Z';
  it('a PATCH with deleteFields [label@de] is told propertySchemas.label@de, a path the door accepts', async () => {
    const { saveSchemaLibrary } = await import('../../server/dist/config/loader.js');
    saveSchemaLibrary([{ name: 'lib-chair', knowledgeType: 'entity', typeName: 'LibChair', createdAt: AT, updatedAt: AT,
      schema: { propertySchemas: { label: { type: 'string', carries: { kind: 'languages' } } } } }]);
    const r = await d.rest('PATCH', '/api/schema-library/lib-chair', { deleteFields: ['label@de'] });
    assert.equal(r.status, 400, r.text.slice(0, 300));
    assert.match(r.text, /propertySchemas\.label@de/, r.text.slice(0, 300));
    assert.doesNotMatch(r.text, /(?<![A-Za-z])properties\.label@de/, `names a prefix this door refuses: ${r.text.slice(0, 300)}`);
    const accepted = await d.rest('PATCH', '/api/schema-library/lib-chair', { deleteFields: ['propertySchemas.label@de'] });
    assert.notEqual(accepted.status, 400, `the advised path is refused: ${accepted.text.slice(0, 300)}`);
  });
  it('the record doors keep saying properties.', () => {
    assert.match(validateDeleteFields(['label@de']).error, /'properties\.label@de'/);
    assert.match(validateDeleteFields(['label@de'], { keysUnder: 'propertySchemas' }).error, /'propertySchemas\.label@de'/);
  });
});
