/**
 * The Tokens page says which spaces a token reaches from its rights, as the server decides it.
 *
 * ## The rule
 *
 * `spacesReached` (`client/src/app/core/token-capability.ts`) answers what `editorScopeFor` (`server/src/auth/editor-scope.ts`) answers,
 * for every matrix: `undefined` for every space, else the same spaces. The page draws "all spaces" from the first and names from the
 * second, so a client that reads one matrix differently shows an administrator a reach the token does not have.
 *
 * The client's own source is run here, transpiled and not copied, over every combination of the parts that reach is made of: a floor, a
 * row and the space-admin grant, each area at each rung. The areas come from the server's list, so a new one is covered.
 *
 * Run: node --test testing/standalone/the-client-reads-a-tokens-reach-as-the-server-does.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

let spacesReached; let editorScopeFor; let SPACE_AREAS;
before(async () => {
  const source = readFileSync(new URL('../../client/src/app/core/token-capability.ts', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
  ({ spacesReached } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`));
  ({ editorScopeFor } = await import('../../server/dist/auth/editor-scope.js'));
  ({ SPACE_AREAS } = await import('../../server/dist/config/rights-shape.js'));
});

/** A row or a floor: none in every area, and each area alone at each rung above it. */
const rowsOf = (areas) => {
  const none = Object.fromEntries(areas.map(a => [a, 'none']));
  return [none, ...areas.flatMap(a => ['read', 'write', 'admin'].map(rung => ({ ...none, [a]: rung })))];
};

describe('the client reads a token\'s reach as the server does', () => {
  it('answers the same spaces for every matrix', () => {
    const answer = (reach) => (reach === undefined ? 'every space' : [...reach].sort().join(' ') || 'no space');
    const rows = rowsOf(SPACE_AREAS);
    const seen = new Set();
    const differ = [];
    for (const floor of [null, ...rows]) {
      for (const qa of [undefined, ...rows]) {
        for (const spaceAdmin of [undefined, { floor: false, spaces: [] }, { floor: false, spaces: ['qa', 'work'] }, { floor: true, spaces: [] }]) {
          for (const instanceAdmin of [false, true]) {
            const rights = { instanceAdmin, createSpaces: false, floor, perSpace: qa ? { qa } : {}, ...(spaceAdmin ? { spaceAdmin } : {}) };
            const server = answer(editorScopeFor({ rights }));
            const client = answer(spacesReached(rights));
            seen.add(server);
            if (client !== server) differ.push(`${JSON.stringify(rights)}: the server says ${server}, the client ${client}`);
          }
        }
      }
    }
    assert.deepEqual([...seen].sort(), ['every space', 'no space', 'qa', 'qa work'], 'the matrices do not cover every answer');
    assert.deepEqual(differ.slice(0, 5), [], `${differ.length} matrices are read differently`);
  });

  it('a token without rights reaches no space on either side', () => {
    assert.deepEqual([...editorScopeFor({})], []);
    assert.deepEqual(spacesReached(undefined), []);
    assert.deepEqual(spacesReached(null), []);
  });
});
