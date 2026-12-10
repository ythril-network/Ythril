/**
 * Outside the validated write door, no server file calls `collectionForRefKind(` (comments stripped): a kind is looked up through
 * `collectionForStoredKind`, which answers `null` for a kind no collection holds (Q-656, bundle-211).
 *
 * ## What it prevents
 *
 * `collectionForRefKind('zzz')` is `undefined`, and `spaceCollection(space, undefined)` throws, so one pulled edge of an unknown kind
 * failed every caller that took its kind from a stored record. The behaviour is tested against a real database in
 * an-edge-endpoint-of-an-unknown-kind-fails-no-caller-db.test.js.
 *
 * ## Why this gate has its own file
 *
 * It reads only the tracked tree. It used to sit inside that database file, and the local preflight runs no database file, so a new
 * caller (the graph cloud read, bundle-443) passed preflight and failed only in CI's Full run. As a pure file, preflight runs it.
 *
 * Run: node --test testing/standalone/a-stored-kind-is-looked-up-through-the-guarded-function.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { trackedSources, SERVER_CODE_ROOTS } from './_sources.mjs';
import { stripComments } from './_strip-comments.mjs';

/** The one door whose kind is validated before it is stored, so the typed lookup is right for it. */
const VALIDATED = new Set(['server/src/brain/entity-refs.ts', 'server/src/brain/write-connections.ts']);
const CALLS_TYPED_LOOKUP = /\bcollectionForRefKind\s*\(/;

describe('a kind read from a stored record is looked up through one guarded function', () => {
  it('the detector flags the typed lookup and leaves the guarded one alone', () => {
    assert.ok(CALLS_TYPED_LOOKUP.test(stripComments('const p = collectionForRefKind(kind);')));
    assert.ok(!CALLS_TYPED_LOOKUP.test(stripComments('const p = collectionForStoredKind(kind);')));
    assert.ok(!CALLS_TYPED_LOOKUP.test(stripComments('// collectionForRefKind(kind)\nconst p = 1;')));
  });

  it('no file outside the validated write door calls collectionForRefKind', () => {
    const callers = trackedSources(SERVER_CODE_ROOTS, { floor: 200 })
      .filter(f => !VALIDATED.has(f) && CALLS_TYPED_LOOKUP.test(stripComments(readFileSync(f, 'utf8'))));
    assert.deepEqual(callers, [], 'a caller names a collection from a stored kind with the lookup that throws on an unknown one');
  });
});
