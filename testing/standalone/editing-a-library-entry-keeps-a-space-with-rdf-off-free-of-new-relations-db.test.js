/**
 * Editing a library entry never adds a type relation to a space that has RDF off (bundle-276 final review, SU3).
 *
 * ## What it prevents
 *
 * A space with RDF off keeps a relation only as plain data and refuses a NEW one on every door that saves its schema (Q-769/Q-770). A space
 * that links a library entry by `$ref` holds the entry's definition without storing it, so an edit of the entry that adds `subTypeOf` gave the
 * space a relation no door of its own would have taken, which RDF read as soon as it was switched on again. The edit is refused 422 naming the
 * `rdf-off` reason and the space, and the entry is left as it was.
 *
 * Run: node --test testing/standalone/editing-a-library-entry-keeps-a-space-with-rdf-off-free-of-new-relations-db.test.js
 *   (after the schema and server builds, with the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { tempInstanceDir } from './_vote-round-instance.mjs';
import { bootSchemaInstance } from './_schema-doors.mjs';

const dir = tempInstanceDir('ythril-library-rdf-off-');
const skip = await mongoSkipReason();
const entry = (name, typeName, schema = {}) => ({ name, knowledgeType: 'entity', typeName, schema, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' });
const links = { entity: { Animal: { $ref: 'library:animal' }, Cat: { $ref: 'library:cat' } } };

describe('editing a library entry and a space with RDF off', { skip }, () => {
  let inst;
  before(async () => {
    inst = await bootSchemaInstance(dir, {
      spaces: [
        { id: 'off', label: 'Off', folders: [], meta: { rdf: { enabled: false }, typeSchemas: links } },
        { id: 'on', label: 'On', folders: [], meta: { rdf: { enabled: true, base: 'https://x.example/ld/on/', vocab: 'https://x.example/ld/on/vocab/', baseEpoch: 0 }, typeSchemas: links } },
        { id: 'general', label: 'General', builtIn: true, folders: [] },
      ],
      library: [entry('animal', 'Animal'), entry('cat', 'Cat')],
    });
  });
  after(() => inst?.close());

  const putCat = (schema) => inst.library.put('cat', { knowledgeType: 'entity', typeName: 'Cat', schema });

  it('an edit that adds subTypeOf to an entry a space with RDF off links is refused, naming the reason and the space', async () => {
    const out = await putCat({ subTypeOf: ['Animal'] });
    assert.equal(out.status, 422, JSON.stringify(out.body).slice(0, 500));
    assert.match(JSON.stringify(out.body), /rdf-off/, JSON.stringify(out.body).slice(0, 500));
    assert.match(JSON.stringify(out.body), /off/, 'the refusal does not name the space');
    assert.deepEqual(inst.heldEntry('cat').schema, {}, 'the refused edit was stored');
  });

  it('an edit that leaves relations alone is stored', async () => {
    const out = await putCat({ propertySchemas: { weight: { type: 'number' } } });
    assert.equal(out.status, 200, JSON.stringify(out.body).slice(0, 500));
  });
});
