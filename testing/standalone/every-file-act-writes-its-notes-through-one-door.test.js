/**
 * Every act that removes a path writes its deletion notes through one function, `withPendingTombstones` (`files/tombstones.ts`).
 *
 * What it prevents: that function writes the notes, runs the act and tells the settle pass that the act is at work until it has ended. An act that
 * writes its notes by hand would be settled in the middle of its work once it takes longer than ten minutes, and what it removes later would be
 * told to nobody.
 *
 * Tests may write notes by hand: they stand for an act that is over.
 *
 * Run: node --test testing/standalone/every-file-act-writes-its-notes-through-one-door.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readTrackedSources, SERVER_CODE_ROOTS } from './_sources.mjs';
import { stripComments } from './_strip-comments.mjs';

const HOME = 'server/src/files/tombstones.ts';
const BY_HAND = 'writePendingFileTombstones';
const DOOR = 'withPendingTombstones';
/** The files that CALL `name`, with how often; its declaration and its imports are no call. */
function callersOf(name, sources) {
  const call = new RegExp(`(?<!function )\\b${name}(?:<[^>()]*>)?\\(`, 'g');
  return Object.fromEntries(sources.map(({ file, text }) => [file, (stripComments(text).match(call) ?? []).length]).filter(([, n]) => n > 0));
}

describe('every file act writes its deletion notes through one door', () => {
  const sources = readTrackedSources(SERVER_CODE_ROOTS, { floor: 200 });

  it('nothing writes them by hand', () => {
    assert.deepEqual(callersOf(BY_HAND, sources), { [HOME]: 1 }, `write the notes with ${DOOR}, which keeps them until the act has ended`);
  });

  it('the file delete, the folder delete, the move and the finish of an owed move go through the door', () => {
    assert.deepEqual(callersOf(DOOR, sources), { 'server/src/files/delete-cascade.ts': 2, 'server/src/files/move-cascade.ts': 2 },
      'an act was added or taken away: a new one belongs in this list once it goes through the door');
  });

  it('the reading sees a call and passes over a declaration and an import', () => {
    const fixture = [{ file: 'x.ts', text: `import { ${DOOR} } from './y.js';\nexport async function ${DOOR}<T>(a) {}\nawait ${DOOR}(1);\nawait ${DOOR}<void>(2);\n// ${DOOR}(3)` }];
    assert.deepEqual(callersOf(DOOR, fixture), { 'x.ts': 2 });
  });
});
