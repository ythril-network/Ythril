/**
 * An unchanged space meta is hashed once for its RDF schema verdict, however many requests resolve it (Q-961, slice S13i, change 1;
 * `server/src/rdf/rdf-schema-verdict.ts`, `server/src/rdf/rdf-space-state.ts`).
 *
 * ## The rule
 *
 * `rdfSpaceState`, which every SPARQL query, Update, RDF export and Linked Data read asks per member, reads the schema verdict from the
 * cache. The cache's key is a hash of the resolved type schemas, the RDF names and the library namespaces: about 0.4 ms on a BSBM-shaped
 * meta, and before S13i it was computed on every call, hit or miss (S13h6 profile: 5.2 % of the loop at 4/5, 18.4 % at 16/5). Twenty
 * resolutions of one unchanged meta under one unchanged namespaces object hash it once.
 *
 * ## Seen red
 *
 * On 7007b6bb2: `rdfSchemaVerdictStats` counts no keys (`keys` is undefined): the key was hashed on every call and nothing counted it.
 *
 * Run: node --test testing/standalone/an-unchanged-space-meta-is-hashed-once.test.js (a prior `npm run build:server`).
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { loadDistModule, needModule } from './_load-dist-module.mjs';

const BASE = 'https://s13i.example.org/hashed-once/';
const SCHEMA = { entity: { Person: { propertySchemas: { age: { type: 'number' } } }, Org: { propertySchemas: { name: { type: 'string' } } } } };
const fingerprintOf = () => 'fp';

let state, verdict;

describe('an unchanged space meta is hashed once', () => {
  before(async () => {
    state = needModule(await loadDistModule('../../server/dist/rdf/rdf-space-state.js', import.meta.url), ['rdfSpaceState'], 'the RDF space state');
    verdict = needModule(await loadDistModule('../../server/dist/rdf/rdf-schema-verdict.js', import.meta.url), ['rdfSchemaVerdictStats'], 'the schema verdict cache');
  });

  it('twenty resolutions of one meta under one namespaces object hash its verdict key once', () => {
    const cfg = {
      spaces: [{ id: 's13i-once', meta: { rdf: { enabled: true, base: BASE }, typeSchemas: SCHEMA } }],
      networks: [], schemaLibraryNamespaces: { g: { prefix: 'g', iri: 'https://s13i.example.org/g/' } },
    };
    const was = verdict.rdfSchemaVerdictStats();
    assert.equal(typeof was.keys, 'number', 'the cache counts the verdict keys it hashes (rdfSchemaVerdictStats().keys)');
    const metas = new Set();
    for (let i = 0; i < 20; i++) {
      const s = state.rdfSpaceState(cfg, 's13i-once', undefined, fingerprintOf);
      assert.equal(s.ok, true, `resolution ${i}: ${JSON.stringify(s).slice(0, 300)}`);
      metas.add(s.meta);
    }
    const now = verdict.rdfSchemaVerdictStats();
    assert.equal(now.keys - was.keys, 1, 'the verdict key was hashed once for twenty resolutions of an unchanged meta');
    assert.equal(now.misses - was.misses, 1, 'the verdict was computed once');
    assert.equal(now.hits - was.hits, 19, 'and read from the cache nineteen times');
    assert.equal(metas.size, 1, 'every resolution handed back the one resolved meta object (what the form key memo is keyed on)');
  });
});
