/**
 * A new space meta object or a new library namespaces object gives a new schema verdict key (Q-961, slice S13i, change 1, the memo's
 * guard; `server/src/rdf/rdf-schema-verdict.ts`).
 *
 * ## The rule
 *
 * The verdict key is memoised on the resolved meta object and checked against the namespaces object it was made with. Every write of a
 * space's meta stores a new object and every write of the namespaces assigns a new one (`api/schema-library-namespaces.ts`), so:
 *
 *  1. a new meta object is hashed again, and a meta that now gives two terms one address answers `rdf_term_clash`, never the held `ok`;
 *  2. a new namespaces object is hashed again, even with the same content, under the same meta object.
 *
 * ## Seen red
 *
 * On 7007b6bb2 both cases fail at their first read of `rdfSchemaVerdictStats().keys` (undefined: no key is counted). Mutations once the
 * memo exists: the memo keyed on the space id alone (case 1 answers `ok` for the clashing meta); the namespaces object not compared
 * (case 2 counts no new key).
 *
 * Run: node --test testing/standalone/a-new-meta-or-namespace-object-gives-a-new-verdict-key.test.js (a prior `npm run build:server`).
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { loadDistModule, needModule } from './_load-dist-module.mjs';

const BASE = 'https://s13i.example.org/new-key/';
const CLASHING = 'https://s13i.example.org/vocab/Same';
const fingerprintOf = () => 'fp';

let state, verdict;
const keys = () => {
  const k = verdict.rdfSchemaVerdictStats().keys;
  assert.equal(typeof k, 'number', 'the cache counts the verdict keys it hashes (rdfSchemaVerdictStats().keys)');
  return k;
};

describe('a new meta or namespaces object gives a new verdict key', () => {
  before(async () => {
    state = needModule(await loadDistModule('../../server/dist/rdf/rdf-space-state.js', import.meta.url), ['rdfSpaceState'], 'the RDF space state');
    verdict = needModule(await loadDistModule('../../server/dist/rdf/rdf-schema-verdict.js', import.meta.url), ['rdfSchemaVerdictStats'], 'the schema verdict cache');
  });

  it('a new meta object is hashed again, and a meta that now clashes answers rdf_term_clash', () => {
    const space = { id: 's13i-new-meta', meta: { rdf: { enabled: true, base: BASE }, typeSchemas: { entity: { Person: { iri: `${CLASHING}1` }, Org: { iri: `${CLASHING}2` } } } } };
    const cfg = { spaces: [space], networks: [] };
    assert.equal(state.rdfSpaceState(cfg, space.id, undefined, fingerprintOf).ok, true, 'two types at two addresses');
    const was = keys();
    space.meta = { ...space.meta };
    assert.equal(state.rdfSpaceState(cfg, space.id, undefined, fingerprintOf).ok, true, 'the same schema in a new object');
    assert.equal(keys() - was, 1, 'a new meta object of the same content is hashed again');
    space.meta = { ...space.meta, typeSchemas: { entity: { Person: { iri: CLASHING }, Org: { iri: CLASHING } } } };
    const clash = state.rdfSpaceState(cfg, space.id, undefined, fingerprintOf);
    assert.equal(clash.ok, false, 'a meta whose two types share one address was answered from the held verdict');
    assert.equal(clash.code, 'rdf_term_clash');
  });

  it('a new namespaces object is hashed again under the same meta object, whatever it holds', () => {
    const space = { id: 's13i-new-ns', meta: { rdf: { enabled: true, base: BASE }, typeSchemas: { entity: { Person: {} } } } };
    const ns = { g: { prefix: 'g', iri: 'https://s13i.example.org/g/' } };
    const cfg = { spaces: [space], networks: [], schemaLibraryNamespaces: ns };
    assert.equal(state.rdfSpaceState(cfg, space.id, undefined, fingerprintOf).ok, true);
    const was = keys();
    state.rdfSpaceState(cfg, space.id, undefined, fingerprintOf);
    assert.equal(keys() - was, 0, 'the same namespaces object: no new key');
    cfg.schemaLibraryNamespaces = { ...ns };
    state.rdfSpaceState(cfg, space.id, undefined, fingerprintOf);
    assert.equal(keys() - was, 1, 'a new namespaces object of the same content is hashed again');
    cfg.schemaLibraryNamespaces = undefined;
    state.rdfSpaceState(cfg, space.id, undefined, fingerprintOf);
    assert.equal(keys() - was, 2, 'no namespaces after some is hashed again');
    state.rdfSpaceState(cfg, space.id, undefined, fingerprintOf);
    assert.equal(keys() - was, 2, 'and no namespaces twice is hashed once');
  });
});
