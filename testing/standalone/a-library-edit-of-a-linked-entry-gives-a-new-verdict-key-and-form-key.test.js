/**
 * A library edit of an entry a space links gives the space a new schema verdict key and a new triple index form key (Q-961, slice S13i fix,
 * finding 3; `server/src/rdf/rdf-space-state.ts` `resolvedForRdf`, `refsUnchanged`).
 *
 * ## The rule
 *
 * The space's resolved meta (its library `$ref`s inlined) is memoised on the stored meta object, and the verdict key
 * (`rdf-schema-verdict.ts`) and the form key (`triple-index/store.ts` `formKeyOf`) are memoised on the resolved object. The stored meta is
 * not touched by a library edit, so the memo is held to the library per `$ref` (`refsUnchanged`): after an edit of an entry the space
 * links, the space is resolved again, and
 *
 *  1. the resolved meta holds the edited definition, the verdict key is hashed again (one more key) and the form key is another;
 *  2. an edit that gives two terms one address answers `rdf_term_clash`, never the verdict held for the old entry;
 *  3. no edit, no new key: the memo still serves a space whose library did not change.
 *
 * ## Seen red
 *
 * No mutation of the base is red here, the guard is what is held: with `&& refsUnchanged(held.refs)` dropped from `resolvedForRdf`, rule 1
 * fails at `the resolved meta holds the edited definition` (the old resolved meta is handed back, so no new key either) and rule 2 at
 * `the verdict held for the old entry was answered`. On 8cdad855b every case passes: no S13i spec held the guard (review finding 3).
 *
 * Run: node --test testing/standalone/a-library-edit-of-a-linked-entry-gives-a-new-verdict-key-and-form-key.test.js (a prior `npm run build:server`).
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { tempInstanceDir, removeInstanceDir } from './_vote-round-instance.mjs';
import { PERSON_DEFINITION, personEntry, openStampSpace } from './_schema-fingerprint.mjs';
import { loadDistModule, needModule } from './_load-dist-module.mjs';

const dir = tempInstanceDir('ythril-s13i-library-edit-');
const ID = 's13i-linked';
const BASE = 'https://s13i.example.org/linked/';
const SHARED = 'https://s13i.example.org/vocab/Shared';
const fingerprintOf = () => 'fp';
/** A space with RDF on that links the library entry `person` and holds one type of its own. */
const meta = () => ({ rdf: { enabled: true, base: BASE }, typeSchemas: { entity: { person: { $ref: 'library:person' }, project: { description: 'A project', iri: SHARED } } } });

let space, state, verdict, store;
const keys = () => verdict.rdfSchemaVerdictStats().keys;
const ask = () => state.rdfSpaceState(space.loader.getConfig(), ID, undefined, fingerprintOf);

describe('a library edit of a linked entry gives a new verdict key and a new form key', () => {
  before(async () => {
    space = await openStampSpace(dir, { spaceId: ID });
    state = needModule(await loadDistModule('../../server/dist/rdf/rdf-space-state.js', import.meta.url), ['rdfSpaceState'], 'the RDF space state');
    verdict = needModule(await loadDistModule('../../server/dist/rdf/rdf-schema-verdict.js', import.meta.url), ['rdfSchemaVerdictStats'], 'the schema verdict cache');
    store = needModule(await loadDistModule('../../server/dist/rdf/triple-index/store.js', import.meta.url), ['formKeyOf'], 'the form key');
    space.loader.saveSchemaLibrary([personEntry()]);
    space.put(meta());
  });
  after(() => removeInstanceDir(dir));

  it('an edit that changes the definition: a new verdict key, a new form key, the edited definition in the resolved meta', () => {
    const first = ask();
    assert.equal(first.ok, true, JSON.stringify(first).slice(0, 300));
    const formKey = store.formKeyOf(first.meta);
    const again = keys();
    assert.equal(ask().meta, first.meta, 'no edit: the one resolved meta object');
    assert.equal(keys(), again, 'no edit: no new key');
    space.loader.saveSchemaLibrary([personEntry({ ...PERSON_DEFINITION, description: 'A human being, edited' })]);
    const edited = ask();
    assert.equal(edited.ok, true, JSON.stringify(edited).slice(0, 300));
    assert.equal(edited.meta.typeSchemas.entity.person.description, 'A human being, edited', 'the resolved meta holds the edited definition');
    assert.equal(keys() - again, 1, 'a library edit gave the space a new verdict key');
    assert.notEqual(store.formKeyOf(edited.meta), formKey, 'a library edit gave the space a new form key');
  });

  it('an edit that gives two terms one address answers rdf_term_clash, not the verdict held for the old entry', () => {
    assert.equal(ask().ok, true, 'the entry as the first case left it');
    space.loader.saveSchemaLibrary([personEntry({ ...PERSON_DEFINITION, iri: SHARED })]);
    const clash = ask();
    assert.equal(clash.ok, false, 'the verdict held for the old entry was answered');
    assert.equal(clash.code, 'rdf_term_clash');
  });
});
