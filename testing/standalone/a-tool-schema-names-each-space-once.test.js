/**
 * A tool schema names each space once, whatever list of ids it is built from, so a space id configured twice never stops the tools (Q-1122,
 * design (e), challenge F8, vet S6/P1).
 *
 * ## What it prevents
 *
 * `toolSchemasFor` (`server/src/mcp/tool-schema.ts`) built the `space` enum as `[...accessibleSpaceIds]`, and `reachableSpaceIds`
 * (`server/src/auth/space-reach.ts`) passed the configured ids through as they were. One id configured twice put it in every tool's enum twice:
 * the schema is no longer valid, and every tool call failed. A duplicated reach also counted as two spaces, so a one-space token had to name
 * `space` though there was no other space it could mean. Now `reachableSpaceIds` yields each id once in config order, `toolSchemasFor` and
 * `validatorFor` (`server/src/mcp/validate-args.ts`) make the ids unique at their entry, and the validator cache is keyed, built and counted
 * from that one list: a validator built for `['a', 'a']` is the one-space validator, never a two-space one cached and served to `['a']`.
 *
 * ## Cases
 *
 *  1. `reachableSpaceIds` over a configuration that lists `a` twice yields `['a', 'b']`.
 *  2. `toolSchemasFor(['a', 'a'])` names `a` once in both `space` schemas.
 *  3. `validatorFor(['a', 'a'])` compiles and admits a call naming `a`; a call naming `zz` is refused with the enum printed once, `(a)`.
 *  4. A reach `['a', 'a']` built first leaves `space` optional (it is one space), and the reach `['a']` after it too (S6).
 *
 * Red at d03b04db8: 1 yields `['a', 'a', 'b']`; 2 names `a` twice; 3 compiles a schema with a repeated enum (refused or printed `(a, a)`);
 * 4 makes `space` required for `['a', 'a']`.
 *
 * Run: node --test testing/standalone/a-tool-schema-names-each-space-once.test.js   (requires a prior `npm run build` in server/)
 */
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const va = await import('../../server/dist/mcp/validate-args.js');
const { ALL_TOOLS } = await import('../../server/dist/mcp/tools/index.js');
const { materialisedSchema, toolSchemasFor } = await import('../../server/dist/mcp/tool-schema.js');
const { reachableSpaceIds } = await import('../../server/dist/auth/space-reach.js');
const { SPACE_AREAS } = await import('../../server/dist/config/rights-shape.js');

const ADMIN = { instanceAdmin: true, createSpaces: true, perSpace: {}, floor: Object.fromEntries(SPACE_AREAS.map(a => [a, 'admin'])) };
const reachXY = ['x', 'y'];

/** A tool whose schema requires `space` for a multi-space token: derived, not named (as `a-tool-schema-is-built-once-per-reach` derives it). */
const spaceTool = ALL_TOOLS.find(t => {
  const s = materialisedSchema(t, toolSchemasFor(reachXY), reachXY);
  return Array.isArray(s.required) && s.required.includes('space') && s.properties?.space?.enum;
});

/** Valid apart from `space`, which the caller varies. */
function argsFor(space) {
  const schema = materialisedSchema(spaceTool, toolSchemasFor(reachXY), reachXY);
  const args = {};
  for (const k of schema.required ?? []) {
    const p = schema.properties[k];
    args[k] = k === 'space' ? space
      : p.type === 'string' ? 'a'
      : p.type === 'integer' || p.type === 'number' ? 1
      : p.type === 'array' ? []
      : p.type === 'object' ? {}
      : true;
  }
  return args;
}

describe('a tool schema names each space once', () => {
  beforeEach(() => va._resetValidatorCache());

  it('fixture: a tool with a required space enum was derived', () => {
    assert.ok(spaceTool, 'no tool with a required space enum was derived');
  });

  it('1. reachableSpaceIds over a configuration that lists an id twice yields it once, in config order', () => {
    assert.deepEqual(reachableSpaceIds(ADMIN, ['a', 'a', 'b']), ['a', 'b']);
    assert.deepEqual(reachableSpaceIds(ADMIN, ['b', 'a', 'b']), ['b', 'a'], 'the order is not the configuration\'s first sighting');
  });

  it('2. toolSchemasFor over a repeated id names it once in both space schemas', () => {
    const s = toolSchemasFor(['a', 'a']);
    assert.deepEqual(s.requiredSpace.enum, ['a'], `the required space enum: ${JSON.stringify(s.requiredSpace.enum)}`);
    for (const branch of s.optionalSpace.oneOf) {
      const e = branch.enum ?? branch.items?.enum;
      assert.deepEqual(e, ['a'], `an optional space enum: ${JSON.stringify(e)}`);
    }
  });

  it('3. validatorFor over a repeated id compiles, admits the id and prints the enum once', () => {
    let v;
    assert.doesNotThrow(() => { v = va.validatorFor(['a', 'a']); }, 'a repeated id threw building the validator');
    let ok, refused;
    assert.doesNotThrow(() => { ok = v.validate(spaceTool, argsFor('a')); }, 'a repeated id threw compiling the schema');
    assert.equal(ok, null, `a call naming the one space was refused: ${ok}`);
    refused = v.validate(spaceTool, argsFor('zz'));
    assert.match(String(refused), /\(a\)/, `the refusal does not print the enum once: ${refused}`);
    assert.doesNotMatch(String(refused), /\(a, a\)/, 'the refusal prints the repeated id');
  });

  it('4. a reach with a repeated id built first leaves space optional, and the one-space reach after it too (S6)', () => {
    const missing = argsFor('a');
    delete missing.space;
    let first;
    assert.doesNotThrow(() => { first = va.validatorFor(['a', 'a']).validate(spaceTool, missing); });
    assert.equal(first, null, `a reach of one space named twice requires space: ${first}`);
    assert.equal(va.validatorFor(['a']).validate(spaceTool, missing), null, 'the one-space reach requires space after a repeated reach was built');
    assert.match(String(va.validatorFor(['a', 'b']).validate(spaceTool, missing)), /missing required property 'space'/, 'control: a two-space reach requires space');
  });
});
