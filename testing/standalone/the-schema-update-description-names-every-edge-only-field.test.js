/**
 * The MCP `schema_update` description of `typeSchemas` names every edge-only field the schema package declares (bundle-276 final review, L2.1).
 *
 * ## What it prevents
 *
 * The description lists the fields of a type schema an agent may send, and its `edge-only` list was written by hand: `inverseFunctional`
 * (Q-773) was added to the package and not to the list, so an agent reading only the tool's description never learned the label exists. The
 * edge-only fields are read from the package's own table (`COLLECTION_SCOPED_FIELDS` in `schema/src/space-meta.ts`, the rows with
 * `only: 'edge'`), so a field added there and not named in the description fails here.
 *
 * Run: node --test testing/standalone/the-schema-update-description-names-every-edge-only-field.test.js   (after the schema and server builds)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { REPO_ROOT } from './_sources.mjs';
import { join } from 'node:path';

const EDGE_ONLY_FLOOR = 6;

/** The edge-only paths of the package's table, from its source: `{ path: 'x', only: 'edge', ... }`. */
function edgeOnlyFields() {
  const src = readFileSync(join(REPO_ROOT, 'schema/src/space-meta.ts'), 'utf8');
  return [...src.matchAll(/path:\s*'([A-Za-z.]+)',\s*only:\s*'edge'/g)].map(m => m[1]);
}

describe('the schema_update description names every edge-only field', () => {
  it('finds the edge-only fields it is about (floor)', () => {
    const fields = edgeOnlyFields();
    assert.ok(fields.length >= EDGE_ONLY_FLOOR, `only ${fields.length} edge-only fields found (${fields.join(', ')}): re-anchor the scan`);
    assert.ok(fields.includes('inverseFunctional'), 'the field this gate was written for is not in the package table');
  });

  it('each is written in the typeSchemas description', async () => {
    const { schema_updateTool } = await import('../../server/dist/mcp/tools/spaces.js');
    const description = schema_updateTool.inputSchema({ requiredSpace: {}, optionalSpace: {} }).properties.typeSchemas.description;
    assert.deepEqual(edgeOnlyFields().filter(f => !description.includes(`\`${f}\``) && !description.includes(f)), [],
      'name each in the edge-only list of the description, spaces.ts');
  });
});
