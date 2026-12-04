/**
 * `GET /api/schema-library` names, beside its entries, the shipped entries the library holds (`shipped`, Q-950).
 *
 * ## What it prevents
 *
 * The library listed the 25 entries the product ships under stored names such as `conversation.event`, which read like translation keys
 * beside the entries a user made, and the client had no way to tell the two apart. The list answer now carries `shipped`: the sorted names
 * of the shipped entries this library holds, so the client can show those under a translated name and every other entry under its own.
 * It sits beside `entries` like `usageCounts` (the Q-112 reason: an entry is also what a client sends back on a write), so no entry gains a
 * field and no stored name changes.
 *
 * The shipped names are read from the shipped files in the tracked tree (`git ls-files`), never from the server module under test, so a
 * shipped file the server failed to read makes this fail.
 *
 * Run: node --test testing/standalone/the-library-list-names-the-shipped-entries-it-holds.test.js   (requires a prior build of schema/ and server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempInstanceDir, removeInstanceDir, bootInstance, callRoute } from './_vote-round-instance.mjs';
import { trackedSources, REPO_ROOT } from './_sources.mjs';

/** The product ships 25 today; fewer than 20 means the listing looked in the wrong place. */
const SHIPPED_FILES = trackedSources('server/src/extractor/conversation/schemas', { ext: ['.json'], floor: 20 });
const SHIPPED = SHIPPED_FILES.map(f => JSON.parse(readFileSync(join(REPO_ROOT, f), 'utf8')));

const dir = tempInstanceDir('ythril-library-shipped-');
const AT = '2026-12-01T00:00:00.000Z';
const USER_ENTRY = { name: 'mine.thing', knowledgeType: 'entity', typeName: 'thing', schemaGroup: 'mine', schema: { propertySchemas: {} }, createdAt: AT, updatedAt: AT };
const ADMIN = { rights: { instanceAdmin: true, perSpace: {} } };

describe('the library list names the shipped entries it holds', () => {
  let loader;
  let schemaLibraryRouter;
  before(async () => {
    loader = await bootInstance(dir, { instanceId: 'aaaaaaaa-0000-4000-8000-000000009500' });
    ({ schemaLibraryRouter } = await import('../../server/dist/api/schema-library.js'));
  });
  after(() => removeInstanceDir(dir));

  const list = async () => {
    const { code, body } = await callRoute(schemaLibraryRouter, 'get', '/', { authToken: ADMIN });
    assert.equal(code, 200, JSON.stringify(body).slice(0, 300));
    return body;
  };

  it('names every shipped entry the library holds, sorted, and no user entry', async () => {
    loader.saveSchemaLibrary([USER_ENTRY, ...SHIPPED]);
    const body = await list();
    assert.deepEqual(body.shipped, SHIPPED.map(e => e.name).sort());
    assert.ok(!body.shipped.includes(USER_ENTRY.name), 'a user entry is named as shipped');
  });

  it('leaves out a shipped entry the library does not hold, and keeps an edited one', async () => {
    const [kept, edited, ...gone] = SHIPPED;
    loader.saveSchemaLibrary([USER_ENTRY, kept, { ...edited, description: 'edited by the operator' }]);
    const body = await list();
    assert.deepEqual(body.shipped, [kept.name, edited.name].sort());
    assert.ok(gone.every(e => !body.shipped.includes(e.name)), 'a shipped entry the library does not hold is named');
  });

  it('leaves out a held entry that only carries a shipped name: its type name or its kind differs from the shipped file', async () => {
    const [retyped, rekinded, kept] = SHIPPED;
    loader.saveSchemaLibrary([
      { ...retyped, typeName: `${retyped.typeName}_mine` },
      { ...rekinded, knowledgeType: rekinded.knowledgeType === 'entity' ? 'edge' : 'entity' },
      kept,
    ]);
    const body = await list();
    assert.deepEqual(body.shipped, [kept.name], 'an entry the operator replaced is named as shipped');
  });

  it('changes no entry: each still carries its stored name and no `shipped` field of its own', async () => {
    loader.saveSchemaLibrary([USER_ENTRY, ...SHIPPED]);
    const body = await list();
    assert.deepEqual(body.entries.map(e => e.name).sort(), [USER_ENTRY.name, ...SHIPPED.map(e => e.name)].sort());
    assert.ok(body.entries.every(e => !('shipped' in e)), 'an entry carries a shipped field');
  });
});
