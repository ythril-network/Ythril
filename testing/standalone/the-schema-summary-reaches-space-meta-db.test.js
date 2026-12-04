/**
 * `space_meta` and `GET /api/spaces/:id/meta` answer the server-owned `schemaSummary`, built by `buildSchemaSummary` over the effective meta
 * (Q-775, design 4.3; U-2).
 *
 * ## What it prevents
 *
 * `buildSchemaSummary` printed each label's inverse name, symmetry and transitivity for agents, and reached no caller since fcba3ed7b: the
 * one compact text about a space's declarations was dead, and agents read the D-75 declarations nowhere but in the raw schema.
 *
 * ## What holds
 *
 * - Both doors answer the same `schemaSummary` (sandwiched: REST, MCP, REST), built over the EFFECTIVE meta: a subtype names its direct
 *   parent (`Kitten (subTypeOf Cat)`, not `Animal`), each label its inverse name and flags, and the fixed labels while RDF is on.
 * - A space that declares nothing answers no `schemaSummary` (its answer is what it was).
 * - It is server-owned, stripped from writes like `schemaFingerprint`: a GET-then-PATCH that carries it back is taken, and it is never stored.
 *
 * Run: node --test testing/standalone/the-schema-summary-reaches-space-meta-db.test.js   (server and schema builds, the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openPushDoor } from './_push-door.mjs';
import { openViewDoors } from './_view-doors.mjs';
import { rdfMeta } from './_rdf-export-doors.mjs';

const skip = await mongoSkipReason();
const SUITE = 'schemasummary';
const ZOO = 'summaryzoo';
const EMPTY = 'summaryempty';
const ZOO_TYPES = {
  entity: { Animal: {}, Cat: { subTypeOf: ['Animal'] }, Kitten: { subTypeOf: ['Cat'] }, Rock: {} },
  edge: { owns: { inverseOf: 'ownedBy', functional: true }, knows: { symmetric: true, transitive: true }, holds: { inverseFunctional: true } },
};
const fmt = (a) => `${a.status ?? ''} ${(a.text ?? '').slice(0, 400)}`;

describe('the schema summary reaches space_meta and the meta route', { skip, timeout: 300_000 }, () => {
  let d, admin;
  before(async () => {
    const spaces = [{ id: ZOO, meta: rdfMeta(ZOO, { typeSchemas: ZOO_TYPES }) }, { id: EMPTY, meta: { suppressEmbeddings: true } }];
    d = await openViewDoors({
      suite: SUITE, spaces: spaces.map(s => s.id),
      openDoor: () => openPushDoor({ suite: SUITE, spaces: spaces.map(s => ({ id: s.id, label: s.id, folders: [], meta: s.meta })) }),
    });
    admin = await d.mint('schemasummary-admin', {}, { admin: true });
  });
  after(async () => { await d?.close(); });

  it('both doors answer the same summary, over the effective meta', async () => {
    const r1 = await d.rest(admin.key, 'GET', `/api/spaces/${ZOO}/meta`);
    const m = await d.mcp(admin.key, 'space_meta', { space: ZOO });
    const r2 = await d.rest(admin.key, 'GET', `/api/spaces/${ZOO}/meta`);
    assert.equal(r1.status, 200, fmt(r1));
    assert.ok(!m.isError, fmt(m));
    const summary = r1.body?.schemaSummary;
    assert.equal(typeof summary, 'string', `GET /api/spaces/${ZOO}/meta has no schemaSummary: ${fmt(r1)}`);
    assert.equal(r2.body?.schemaSummary, summary, 'the REST answer moved between the two sides of the sandwich');
    const mcpBody = m.structured ?? JSON.parse(m.text);
    assert.equal(mcpBody.schemaSummary, summary, 'space_meta answers another schemaSummary than the REST door');

    assert.match(summary, /Kitten \(subTypeOf Cat\)/, summary);
    assert.doesNotMatch(summary, /Kitten \(subTypeOf [^)]*Animal/, 'the summary named an ancestor, not the direct parent');
    assert.match(summary, /Cat \(subTypeOf Animal\)/, summary);
    assert.match(summary, /owns \(inverse: ownedBy, functional\)/, summary);
    assert.match(summary, /knows \(symmetric, transitive\)/, summary);
    assert.match(summary, /holds \(inverse-functional\)/, summary);
    assert.match(summary, /sameAs \(fixed, symmetric, transitive\)/, `the fixed labels are not summarised while RDF is on: ${summary}`);
    assert.match(summary, /differentFrom \(fixed, symmetric\)/, summary);
  });

  it('a space that declares nothing answers no summary', async () => {
    const r = await d.rest(admin.key, 'GET', `/api/spaces/${EMPTY}/meta`);
    assert.equal(r.status, 200, fmt(r));
    assert.equal('schemaSummary' in r.body, false, `a space that declares nothing answered schemaSummary: ${JSON.stringify(r.body.schemaSummary)}`);
  });

  it('is server-owned: a PATCH carrying it back is taken, and it is never stored', async () => {
    const got = await d.rest(admin.key, 'GET', `/api/spaces/${ZOO}/meta`);
    assert.equal(typeof got.body?.schemaSummary, 'string', fmt(got));
    const patched = await d.rest(admin.key, 'PATCH', `/api/spaces/${ZOO}`, { meta: { schemaSummary: got.body.schemaSummary, purpose: 'summary' } });
    assert.equal(patched.status, 200, `PATCH with schemaSummary: ${fmt(patched)}`);
    const stored = d.loader.getConfig().spaces.find(s => s.id === ZOO).meta;
    assert.equal('schemaSummary' in stored, false, 'schemaSummary was stored in the meta');
    assert.equal(stored.purpose, 'summary', 'the PATCH was not applied');
  });
});
