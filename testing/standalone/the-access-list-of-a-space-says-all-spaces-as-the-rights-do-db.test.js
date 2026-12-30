/**
 * The list of tokens that reach a space says "all spaces" of exactly the tokens whose rights reach all of them.
 *
 * ## The defect
 *
 * `GET /api/brain/spaces/:spaceId/token-access` read it off one part of the rights: is there a floor at all. A floor with no right in any
 * area reaches nothing, so a token for one space was shown as one for all; and the space administrator of every space holds no floor, so
 * that token was shown as one for a single space.
 *
 * ## The rule
 *
 * `allSpaces` is what `editorScopeFor` (`auth/editor-scope.ts`), the one rule of a token's reach, answers with "no list": asked here of one
 * token of each shape of rights.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/the-access-list-of-a-space-says-all-spaces-as-the-rights-do-db.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openB81cDoor } from './_b81c-door.mjs';

const skip = await mongoSkipReason();
const SPACE = 'accesslist';

let door;

describe('the access list of a space says "all spaces" as the rights do', { skip }, () => {
  before(async () => { door = await openB81cDoor({ name: 'accesslist', spaces: [SPACE], app: true }); });
  after(async () => { await door?.close(); });

  it('for a token of each shape of rights', async () => {
    const { SPACE_AREAS } = await import('../../server/dist/config/rights-shape.js');
    const { editorScopeFor } = await import('../../server/dist/auth/editor-scope.js');
    const loader = await import('../../server/dist/config/loader.js');
    const row = (rung) => Object.fromEntries(SPACE_AREAS.map(a => [a, rung]));
    const base = { instanceAdmin: false, createSpaces: false, floor: null, perSpace: {} };
    const SHAPES = {
      'one space': [{ ...base, perSpace: { [SPACE]: row('read') } }, false],
      'one space beside a floor without a right': [{ ...base, floor: row('none'), perSpace: { [SPACE]: row('read') } }, false],
      'a floor': [{ ...base, floor: row('read') }, true],
      'the administrator of this space': [{ ...base, spaceAdmin: { floor: false, spaces: [SPACE] } }, false],
      'the administrator of every space': [{ ...base, spaceAdmin: { floor: true, spaces: [] } }, true],
    };
    loader.mutateConfig(config => {
      for (const [name, [rights]] of Object.entries(SHAPES)) {
        config.tokens.push({ id: `id of ${name}`, name, hash: `no token has this hash: ${name}`, prefix: 'ythril_none', createdAt: '2026-01-01T00:00:00.000Z', lastUsed: null, expiresAt: null, rights });
      }
    });

    const answer = await door.rest('GET', `/api/brain/spaces/${SPACE}/token-access`);
    assert.equal(answer.status, 200, answer.text);
    const said = Object.fromEntries(answer.body.tokens.filter(t => Object.hasOwn(SHAPES, t.name)).map(t => [t.name, t.allSpaces]));
    assert.deepEqual(said, Object.fromEntries(Object.entries(SHAPES).map(([name, [, all]]) => [name, all])));
    for (const [name, [rights, all]] of Object.entries(SHAPES)) assert.equal(editorScopeFor({ rights }) === undefined, all, `the rule of a token's reach says otherwise of ${name}`);
  });
});
