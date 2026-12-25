/**
 * Which spaces a token reaches, read from its rights: the client's `spacesReached` against the rule the server applies
 * (`editorScopeFor` in `server/src/auth/editor-scope.ts`; the two are held to one answer over the same matrices by
 * `testing/standalone/the-client-reads-a-tokens-reach-as-the-server-does.test.js`).
 *
 * `undefined` is every space, spaces that do not exist yet included. A list is exactly those spaces, and an empty one is none: the two
 * are never the same answer, because the Tokens page shows one as "all spaces".
 */
import { describe, it, expect } from 'vitest';
import { spacesReached } from './token-capability';
import type { TokenRights } from '../pages/settings/rights-glyph.component';

type Row = TokenRights['perSpace'][string];
const row = (over: Partial<Record<string, string>>): Row =>
  ({ knowledge: 'none', files: 'none', schema: 'none', dataQuality: 'none', networks: 'none', ...over } as Row);
const rights = (over: Partial<TokenRights> = {}): TokenRights =>
  ({ instanceAdmin: false, createSpaces: false, floor: null, perSpace: {}, spaceAdmin: { floor: false, spaces: [] }, ...over });

describe('spacesReached', () => {
  it('a floor above none in any area reaches every space, and so does the space-admin floor', () => {
    for (const area of ['knowledge', 'files', 'schema', 'dataQuality', 'networks']) {
      expect(spacesReached(rights({ floor: row({ [area]: 'read' }) })), area).toBeUndefined();
    }
    expect(spacesReached(rights({ spaceAdmin: { floor: true, spaces: [] } }))).toBeUndefined();
  });

  it('a floor of none in every area is no floor', () => {
    expect(spacesReached(rights({ floor: row({}), perSpace: { qa: row({ files: 'read' }) } }))).toEqual(['qa']);
  });

  it('without a floor it is the rows above none and the administered spaces, each once', () => {
    const r = rights({
      perSpace: { qa: row({ knowledge: 'write' }), work: row({ networks: 'read' }), named: row({}) },
      spaceAdmin: { floor: false, spaces: ['qa', 'home'] },
    });
    expect([...spacesReached(r)!].sort()).toEqual(['home', 'qa', 'work']);
  });

  it('rights that grant nothing, and no rights at all, reach no space', () => {
    expect(spacesReached(rights())).toEqual([]);
    expect(spacesReached(undefined)).toEqual([]);
    expect(spacesReached(null)).toEqual([]);
  });

  it('a matrix from before space admin existed is read by its rows', () => {
    const { spaceAdmin: _none, ...older } = rights({ perSpace: { qa: row({ schema: 'read' }) } });
    expect(spacesReached(older)).toEqual(['qa']);
  });
});
