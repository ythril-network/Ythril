/**
 * Whatever can create a space's collection asks first whether a rename that is not over is taking that space away (Q-1152).
 *
 * ## What it prevents
 *
 * An index build on a collection that does not exist creates it, empty. While a rename of x to y runs, or stands after it failed part way, a missing
 * collection of x is one that moved: created anew, it blocks the way of the rename and of its move back for ever. The start was the known place; four
 * passes that repeat (the index pass, the edge identity job, the retention sweep, the positions job) did the same and nobody had listed them. So the
 * question is asked where a collection comes into being, never by each caller, and a new caller is covered without a line here.
 *
 * ## What is held
 *
 * - `createCollection(` stands in the files named below only, each with its reason;
 * - the functions that build an index of a space are called from the builders of `spaces/space-indexes.ts` only, so nobody goes round the question;
 * - `initSpace`, `buildSpaceIndex` and `swapEdgeIdentity` ask `renameTakesAway(` before their first call that can create one.
 *
 * What the passes then do is driven in `nothing-is-made-under-the-old-id-while-a-rename-stands-db.test.js`.
 *
 * Run: node --test testing/standalone/nothing-creates-a-collection-a-rename-is-taking-away.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readTrackedSources, SERVER_SOURCE_ROOT } from './_sources.mjs';
import { blankComments } from './_strip-comments.mjs';
import { bodyOf } from './_structural-window.mjs';

const BUILDERS = 'server/src/spaces/space-indexes.ts';
const LIFECYCLE = 'server/src/spaces/lifecycle.ts';
const LOOKUP = 'server/src/spaces/space-lookup.ts';

/** Who may create a collection, and why. */
const CREATORS = new Map([
  [LIFECYCLE, 'initSpace, which asks'],
  ['server/src/db/restore.ts', 'a restore, which is refused as a whole while a rename is not over'],
  ['server/src/audit/audit.ts', 'the audit log, one collection for the instance'],
  ['server/src/brain/read-spill-store.ts', 'the read spills, kept outside every space'],
]);

/** The functions that build an index of one space, by the file that declares each. */
const INDEX_BUILDS = {
  buildDeclaredIndexOn: BUILDERS,
  buildKeysetIndex: 'server/src/spaces/keyset-indexes.ts',
  ensureEdgeGuardIndex: 'server/src/spaces/edge-guard-index.ts',
  buildPartialEdgeIdentity: 'server/src/spaces/edge-identity-index.ts',
  ensurePartialEdgeIdentity: 'server/src/spaces/edge-identity-index.ts',
};
/** A caller of one of them outside the builders, and why it needs no question. */
const OTHER_CALLERS = new Map([
  ['server/src/rdf/triple-index/rebuild.ts', 'builds on a copy under a name of its own, which is swapped in later'],
]);

/** What can create a collection inside the three functions that ask. */
const CREATES = /\b(?:createCollection|buildDeclaredIndexOn|buildKeysetIndex|ensureEdgeGuardIndex|buildEdgeIdentityIndex|ensurePartialEdgeIdentity|buildSpaceIndexesAtInit)\s*\(/;
/** The question, or the helper that asks it of the live config; that the helper does ask is held below. */
const ASKS = /\b(?:renameTakesAway|spaceIsMovingAway)\s*\(/;

const SOURCES = readTrackedSources(SERVER_SOURCE_ROOT, { untracked: true }).map(({ file, text }) => ({ file, text: blankComments(text) }));
const textOf = (file) => {
  const found = SOURCES.find(s => s.file === file);
  assert.ok(found, `${file} is gone or moved: re-anchor this gate`);
  return found.text;
};
const filesCalling = (name) => SOURCES.filter(s => new RegExp(`(?<!function )\\b${name}\\s*\\(`).test(s.text)).map(s => s.file).sort();

/** Why `body` can create a collection without having asked, or null. */
function unasked(body) {
  const creates = body.search(CREATES);
  if (creates < 0) return 'it creates nothing any more: re-anchor this gate';
  const asks = body.search(ASKS);
  return asks >= 0 && asks < creates ? null : 'its first call that can create a collection comes before it asks renameTakesAway(';
}

describe('nothing creates a collection a rename is taking away', () => {
  it('a collection is created by the named files only, and each of them still does', () => {
    assert.deepEqual(filesCalling('createCollection'), [...CREATORS.keys()].sort(), 'a new place creates a collection: build it through initSpace, or name it here with its reason');
  });

  it('an index of a space is built through the builders only', () => {
    for (const [name, declaredIn] of Object.entries(INDEX_BUILDS)) {
      const callers = filesCalling(name);
      assert.ok(callers.includes(BUILDERS), `${name} is not called by ${BUILDERS}: re-anchor this gate`);
      const stray = callers.filter(f => f !== BUILDERS && f !== declaredIn && !OTHER_CALLERS.has(f));
      assert.deepEqual(stray, [], `${stray.join(', ')} call(s) ${name} without the builders, and so without the question`);
    }
  });

  for (const [name, file] of [['initSpace', LIFECYCLE], ['buildSpaceIndex', BUILDERS], ['swapEdgeIdentity', BUILDERS]]) {
    it(`${name} asks before it creates`, () => {
      assert.equal(unasked(bodyOf(textOf(file), name, `${file} ${name}`)), null);
    });
  }

  it('spaceIsMovingAway asks renameTakesAway of the live config', () => {
    assert.match(bodyOf(textOf(LOOKUP), 'spaceIsMovingAway', `${LOOKUP} spaceIsMovingAway`), /\brenameTakesAway\s*\(\s*getConfig\(\)/);
  });

  it('the check fails on a body that asks too late, and on one that never asks', () => {
    const create = 'await db.createCollection(name);';
    for (const ask of ['if (renameTakesAway(getConfig(), spaceId)) return;', 'if (spaceIsMovingAway(spaceId)) return;']) {
      assert.equal(unasked(`${ask}\n${create}`), null);
      assert.match(unasked(`${create}\n${ask}`), /comes before it asks/);
    }
    assert.match(unasked(create), /comes before it asks/);
  });
});
