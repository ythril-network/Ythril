/**
 * The tolerant reader keeps every type field this release knows and names each one it does not (R6-7), and the edge-label declarations
 * (`inverseOf`, `symmetric`, `transitive`, Q-765) are fields this release knows.
 *
 * ## What it prevents
 *
 * The reader is the mechanism an OLDER build runs on a meta a newer one wrote: it reads what it knows and names the rest, so a member that
 * predates a field keeps the space instead of refusing the layer whole (the old-dist probe of the design: a build with no `inverseOf` keeps
 * `description`, `endpoints` and `functional` and names the three). The same reader in THIS release must keep the three, or every peer layer
 * that declares an inverse would arrive with the declaration silently stripped, and a future key beside them must still be named.
 *
 * ## What holds
 *
 * - `readKnownTypeDefinition` keeps the three declarations and names a future key beside them, relative to the definition.
 * - `readPeerMeta` keeps them in a peer's edge type and names the future key under its full place.
 *
 * Run: node --test testing/standalone/an-unknown-type-key-is-named-by-the-tolerant-reader.test.js   (after the schema build)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';

let schema, spaceMeta;
before(async () => {
  schema = await import('../../schema/dist/internal.js');
  spaceMeta = await import('../../schema/dist/space-meta.js');
});

const DECLARED = Object.freeze({ inverseOf: 'ownedBy', symmetric: false, transitive: true, functional: false, description: 'who owns what' });

describe('the tolerant reader keeps the label declarations and names a key it has never heard of', () => {
  it('one type definition: the three declarations kept, a future key named', () => {
    const out = spaceMeta.readKnownTypeDefinition({ ...DECLARED, futureKey: { any: 1 } });
    assert.deepEqual(out.def, DECLARED);
    assert.deepEqual(out.unknown, ['futureKey']);
  });

  it('a peer\'s meta: the three declarations kept, a future key named under its place', () => {
    const out = schema.readPeerMeta({ typeSchemas: { edge: { owns: { ...DECLARED, futureKey: true } } } });
    assert.equal(out.ok, true, out.message);
    assert.deepEqual(out.meta.typeSchemas.edge.owns, DECLARED);
    assert.deepEqual(out.unknown, ['typeSchemas.edge.owns.futureKey']);
  });
});

/*
 * Q-770: the type relations are known fields of this release. An older one names them and keeps the type: the design's probe of the
 * 2026-11-11 dist (before Q-748) read a peer meta with `rdf` and the three relations as ok, named `rdf` and
 * `typeSchemas.entity.Cat.subTypeOf` / `.equivalentTo` / `.disjointWith`, and kept the rest of `Cat`. This release must keep them, or a peer's
 * hierarchy would arrive silently stripped.
 */
const RELATED = Object.freeze({ subTypeOf: ['Animal'], equivalentTo: ['Felis'], disjointWith: ['Dog'], description: 'a cat' });

describe('the tolerant reader keeps the type relations and names a key it has never heard of', () => {
  it('one type definition: the three relations kept, a future key named', () => {
    const out = spaceMeta.readKnownTypeDefinition({ ...RELATED, futureKey: 1 });
    assert.deepEqual(out.def, RELATED);
    assert.deepEqual(out.unknown, ['futureKey']);
  });

  it('a peer\'s meta: the three relations kept on an entity type, a future key named under its place', () => {
    const out = schema.readPeerMeta({ typeSchemas: { entity: { Animal: {}, Felis: {}, Dog: {}, Cat: { ...RELATED, futureKey: true } } } });
    assert.equal(out.ok, true, out.message);
    assert.deepEqual(out.meta.typeSchemas.entity.Cat, RELATED);
    assert.deepEqual(out.unknown, ['typeSchemas.entity.Cat.futureKey']);
  });
});
