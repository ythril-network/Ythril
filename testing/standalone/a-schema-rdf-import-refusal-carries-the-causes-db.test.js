/**
 * A schema-from-RDF import refused for a label declaration or a type relation carries the causes in its reason row (Q-775 review F2).
 *
 * ## What it prevents
 *
 * The settings write answers a refused label declaration as `label_declaration_refused` with `causes.labels`, and a refused relation as
 * `type_relation_refused` with `causes.relations`, so a client words the refusal in the reader's language. The import chained that write and
 * kept only the code and the sentence in its one reason row (`reasons[0] = { code, message }`), so the editor would show the server's English for
 * a file whose label meets a stored inverse name, or whose relation closes a cycle with a stored one.
 *
 * ## What holds
 *
 * - A file declaring the edge `ownedBy` into a space whose stored `owns` has `inverseOf: 'ownedBy'` is 422 `schema_rdf_refused`; `reasons[0]` is
 *   `{ code: 'label_declaration_refused', message, causes }` with the label causes the write names, on REST and on MCP, dry run and build alike.
 * - A file stating `Animal subTypeOf Cat` into a space that stores `Cat subTypeOf Animal` answers `reasons[0]` with
 *   `code: 'type_relation_refused'` and the relation causes.
 * - Nothing is stored by either.
 *
 * Run: node --test testing/standalone/a-schema-rdf-import-refusal-carries-the-causes-db.test.js   (server build and the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openSchemaRdfImportDoors, spaceWith, baseOf } from './_schema-rdf-import-doors.mjs';

const skip = await mongoSkipReason();
const LABEL_SRC = 'srdfcausels';
const LABEL = { rest: 'srdfcauselr', mcp: 'srdfcauselm' };
const RELATION_SRC = 'srdfcauserls';
const RELATION = { rest: 'srdfcauserr', mcp: 'srdfcauserm' };

describe('a schema-from-RDF refusal names its causes (real routes, real MongoDB)', { skip, timeout: 300_000 }, () => {
  let d, admin, labelFile, relationFile;
  before(async () => {
    d = await openSchemaRdfImportDoors({
      suite: 'schema_rdf_causes',
      spaces: [
        spaceWith(LABEL_SRC, { edge: { ownedBy: {} } }),
        spaceWith(RELATION_SRC, { entity: { Animal: { subTypeOf: ['Cat'] }, Cat: {} } }),
        ...Object.values(LABEL).map(id => spaceWith(id, { edge: { owns: { inverseOf: 'ownedBy' } } })),
        ...Object.values(RELATION).map(id => spaceWith(id, { entity: { Animal: {}, Cat: { subTypeOf: ['Animal'] } } })),
      ],
    });
    admin = await d.mint('schema-rdf-causes-admin', {}, { admin: true });
    labelFile = await d.exportTurtle(admin.key, LABEL_SRC);
    relationFile = await d.exportTurtle(admin.key, RELATION_SRC);
  });
  after(async () => { await d?.close(); });

  /** The reason row a refused import answers on each door, dry run and build, and the proof that nothing was stored. */
  async function reasonsOf(spaces, text, source, mode) {
    const before = Object.fromEntries(Object.values(spaces).map(id => [id, structuredClone(d.heldMeta(id))]));
    const rows = [];
    for (const dryRun of [true, false]) {
      const { rest, mcp } = await d.both(admin.key, [spaces.rest, spaces.mcp], text, { mode, sourceBase: baseOf(source), dryRun });
      assert.equal(rest.status, 422, `dryRun ${dryRun}, REST: ${rest.text.slice(0, 400)}`);
      assert.equal(rest.code, 'schema_rdf_refused', `dryRun ${dryRun}, REST: ${rest.text.slice(0, 400)}`);
      assert.equal(mcp.isError, true, `dryRun ${dryRun}, MCP: ${mcp.text.slice(0, 400)}`);
      assert.equal(mcp.code, 'schema_rdf_refused', `dryRun ${dryRun}, MCP: ${mcp.text.slice(0, 400)}`);
      rows.push({ what: `REST, dryRun ${dryRun}`, reasons: rest.body?.reasons }, { what: `MCP, dryRun ${dryRun}`, reasons: mcp.body?.reasons });
    }
    for (const id of Object.values(spaces)) assert.deepEqual(d.heldMeta(id), before[id], `${id} was written`);
    return rows;
  }

  it('a label declaration the file meets: the reason row carries the label causes, on both doors, dry run and build', async () => {
    for (const { what, reasons } of await reasonsOf(LABEL, labelFile, LABEL_SRC, 'expand')) {
      assert.equal(reasons?.length, 1, `${what}: ${JSON.stringify(reasons)}`);
      assert.equal(reasons[0].code, 'label_declaration_refused', `${what}: ${JSON.stringify(reasons)}`);
      assert.equal(typeof reasons[0].message, 'string', what);
      assert.deepEqual(reasons[0].causes?.labels, [{ label: 'owns', field: 'inverseOf', reason: 'names-a-label', other: 'ownedBy' }], `${what}: ${JSON.stringify(reasons)}`);
    }
  });

  it('a type relation the file closes into a cycle: the reason row carries the relation causes, on both doors, dry run and build', async () => {
    for (const { what, reasons } of await reasonsOf(RELATION, relationFile, RELATION_SRC, 'update')) {
      assert.equal(reasons?.length, 1, `${what}: ${JSON.stringify(reasons)}`);
      assert.equal(reasons[0].code, 'type_relation_refused', `${what}: ${JSON.stringify(reasons)}`);
      assert.equal(typeof reasons[0].message, 'string', what);
      const causes = (reasons[0].causes?.relations ?? []).map(c => `${c.kind}:${c.type}.${c.field}:${c.reason}:${c.other}`).sort();
      assert.deepEqual(causes, ['entity:Animal.subTypeOf:cycle:Cat', 'entity:Cat.subTypeOf:cycle:Animal'], `${what}: ${JSON.stringify(reasons)}`);
    }
  });
});
