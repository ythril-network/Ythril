/**
 * The `library:<entry>` references a schema-library group's apply puts in a space's own definitions are laid by one function (Q-765).
 *
 * ## The defect this prevents
 *
 * The group apply built "a `library:<entry>` reference at `<kind>.<type>`, over what the kind already holds" at three sites: the map its
 * refusals judge, the map the commit writes and the map the unit check prices. Three spellings of one rule can drift, and the first
 * place a drift shows is a refusal judged on a map the commit does not write. `withReferences` (`server/src/spaces/library-references.ts`)
 * is the one function; this file holds its behaviour and that no other server source builds the reference text.
 *
 * ## What holds
 *
 * - A reference lands at its kind and type over what the kind held, in a kind the map did not have, and the map handed in is not changed.
 * - Two entries of one kind both land; an entry of the same type replaces the type's definition.
 * - No server source but the function writes a `library:` reference with a template (`LIBRARY_REF_PREFIX` is the one spelling).
 *
 * Run: node --test testing/standalone/a-library-reference-is-laid-by-one-function.test.js (after the server build)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT, SERVER_CODE_ROOTS, trackedSources } from './_sources.mjs';

const { withReferences, referencesOf } = await import('../../server/dist/spaces/library-references.js');

const HOME = 'server/src/spaces/library-references.ts';
const ref = (name) => ({ $ref: `library:${name}` });

describe('withReferences', () => {
  it('lays a reference at its kind and type over what the kind held, and changes nothing it was handed', () => {
    const held = { entity: { person: { description: 'kept' } }, edge: { knows: {} } };
    const before = structuredClone(held);
    const out = withReferences(held, [{ knowledgeType: 'entity', typeName: 'robot', entryName: 'robots' }, { knowledgeType: 'fact', typeName: 'note', entryName: 'notes' }]);
    assert.deepEqual(out, { entity: { person: { description: 'kept' }, robot: ref('robots') }, edge: { knows: {} }, fact: { note: ref('notes') } });
    assert.deepEqual(held, before);
  });

  it('two entries of one kind both land, and an entry of an existing type replaces that type\'s definition', () => {
    const out = withReferences({ entity: { person: { description: 'old' } } }, [
      { knowledgeType: 'entity', typeName: 'person', entryName: 'people' }, { knowledgeType: 'entity', typeName: 'robot', entryName: 'robots' },
    ]);
    assert.deepEqual(out, { entity: { person: ref('people'), robot: ref('robots') } });
  });

  it('referencesOf is the references alone, over no types', () => {
    assert.deepEqual(referencesOf([{ knowledgeType: 'edge', typeName: 'owns', entryName: 'owning' }]), { edge: { owns: ref('owning') } });
    assert.deepEqual(withReferences(undefined, []), {});
  });
});

describe('the reference text', () => {
  it('is built by the function alone: no other server source writes a library reference with a template', () => {
    const writers = trackedSources(SERVER_CODE_ROOTS, { untracked: true })
      .filter(file => file !== HOME && /`library:\$\{/.test(readFileSync(join(REPO_ROOT, file), 'utf8')));
    assert.deepEqual(writers, [], 'build the reference with withReferences (LIBRARY_REF_PREFIX), never a template of its own');
  });
});
