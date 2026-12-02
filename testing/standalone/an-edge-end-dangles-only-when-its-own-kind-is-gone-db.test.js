/**
 * An edge end is damage only when no record of the end's OWN kind holds its id (Q-186).
 *
 * ## What it prevents
 *
 * The Data model panel said "1 edges point at an entity that no longer exists." for a space whose only edge
 * ran from a fact to a file, both present. The model counted an edge as dangling whenever an end was not an
 * entity it had read, so every edge to or from a fact, a chrono entry or a file was reported as damage, and a
 * reader who believed it would go looking for a repair that nothing needed.
 *
 * The rule asserted here: an end resolves against the collection of the kind the edge states for it (absent
 * means entity); a deleted file (its row flagged) does not resolve; each unresolved edge is counted once, under
 * the kind of its first unresolved end, and the per-kind counts add up to the total.
 *
 * Drives a real MongoDB through the server's own data layer, through `space-shape`, the one place the model
 * is built.
 *
 * Run: node --test testing/standalone/an-edge-end-dangles-only-when-its-own-kind-is-gone-db.test.js
 * (requires `npm run test:up` and a prior `npm run build` in server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';

const skip = await mongoSkipReason();

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-dangling-kind-'));
const CONFIG_PATH = path.join(tmpDir, 'config.json');
process.env['CONFIG_PATH'] = CONFIG_PATH;

const SPACE = 'general';
const AT = '2026-01-01T00:00:00.000Z';
const ENT = 'bbbbbbbb-0000-4000-8000-000000000001';
const FACT = 'bbbbbbbb-0000-4000-8000-000000000002';
const CHR = 'bbbbbbbb-0000-4000-8000-000000000003';
const FILE = 'notes/present.md';
const DELETED_FILE = 'notes/deleted.md';
const GONE_ENT = 'bbbbbbbb-0000-4000-8000-0000000000e0';
const GONE_FACT = 'bbbbbbbb-0000-4000-8000-0000000000f0';
const GONE_CHR = 'bbbbbbbb-0000-4000-8000-0000000000c0';

let mongo, shapeMod;
const coll = (n) => mongo.col(`${SPACE}_${n}`);

const edge = (id, from, to, kinds = {}) => ({
  _id: id, spaceId: SPACE, from, to, label: 'mentions', tags: [], seq: 10, forkOf: null,
  createdAt: AT, updatedAt: AT, ...kinds,
});

describe('an edge end dangles only when no record of its own kind holds it', { skip }, () => {
  let model;

  before(async () => {
    mongo = await openTestMongo('danglingkind');
    fs.writeFileSync(CONFIG_PATH, JSON.stringify({
      instanceId: 'dangling-kind-test', instanceLabel: 'test', tokens: [], networks: [],
      spaces: [{ id: SPACE, label: 'General', builtIn: true, folders: [] }],
    }, null, 2), { mode: 0o600 });
    const loader = await import('../../server/dist/config/loader.js');
    loader.loadConfig();
    shapeMod = await import('../../server/dist/brain/space-shape.js');

    for (const c of ['entities', 'edges', 'facts', 'chrono', 'files', 'links']) await coll(c).deleteMany({});
    await coll('entities').insertOne({ _id: ENT, spaceId: SPACE, name: 'Vault', type: 'service', tags: [], seq: 1, createdAt: AT, updatedAt: AT });
    await coll('facts').insertOne({ _id: FACT, spaceId: SPACE, fact: 'Vault rotates nightly', tags: [], seq: 2, createdAt: AT, updatedAt: AT });
    await coll('chrono').insertOne({ _id: CHR, spaceId: SPACE, title: 'Rotation', type: 'event', startsAt: AT, status: 'completed', tags: [], seq: 3, createdAt: AT, updatedAt: AT });
    await coll('files').insertOne({ _id: FILE, spaceId: SPACE, path: FILE, tags: [], sizeBytes: 10, seq: 4, createdAt: AT, updatedAt: AT });
    await coll('files').insertOne({ _id: DELETED_FILE, spaceId: SPACE, path: DELETED_FILE, tags: [], sizeBytes: 10, seq: 5, createdAt: AT, updatedAt: AT, deletedAt: AT });

    await coll('edges').insertMany([
      // Present ends of every non-entity kind: none of these is damage.
      edge('e-fact-file', FACT, FILE, { fromKind: 'fact', toKind: 'file' }),
      edge('e-ent-chrono', ENT, CHR, { toKind: 'chrono' }),
      edge('e-chrono-ent', CHR, ENT, { fromKind: 'chrono' }),
      // Gone ends, one per kind, each counted under its own kind.
      edge('e-ent-gonefact', ENT, GONE_FACT, { toKind: 'fact' }),
      edge('e-ent-gonechrono', ENT, GONE_CHR, { toKind: 'chrono' }),
      edge('e-ent-deletedfile', ENT, DELETED_FILE, { toKind: 'file' }),
      edge('e-ent-goneent', ENT, GONE_ENT),
      // Both ends gone: one edge, counted once, under its FROM end's kind.
      edge('e-gonefact-goneent', GONE_FACT, GONE_ENT, { fromKind: 'fact' }),
    ]);

    model = await shapeMod.actualSchemaOf(SPACE);
  });

  after(async () => {
    await closeTestMongo();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best effort */ }
  });

  it('counts only the edges whose stated-kind end is missing', () => {
    assert.equal(model.danglingEdges, 5,
      `expected the five edges with a missing end, got ${model.danglingEdges}: an edge to a present fact, chrono entry or file is not damage`);
  });

  it('names the kind each dangling edge points at', () => {
    assert.deepEqual(model.danglingByKind, { fact: 2, chrono: 1, file: 1, entity: 1 });
  });

  it('the per-kind counts add up to the total', () => {
    const sum = Object.values(model.danglingByKind ?? {}).reduce((a, b) => a + b, 0);
    assert.equal(sum, model.danglingEdges);
  });
});
