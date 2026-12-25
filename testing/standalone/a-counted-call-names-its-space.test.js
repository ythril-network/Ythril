/**
 * Every call that counts as use of a space has a way to say WHICH space, on every door (Q-1214).
 *
 * ## The rule
 *
 * The usage figures of a space count a call by its operation (`classifyOperation`) in the spaces the call names. A tool that takes no `space`
 * and a route with no space in its address have nothing to count in, and nothing fails: the figure just stays 0. The searches did exactly that
 * from 5.0 on, when their space moved into the body, and Review's acts did it from the start. So a counted operation whose door names no space
 * stands in the list below, with who hands the space over instead. A new one is refused here until somebody has answered that.
 *
 * The list says who hands it over; that it really arrives is held by driving the doors: `every-search-counts-in-the-spaces-it-read-db` and
 * `a-review-act-counts-in-the-space-of-its-row-db`.
 *
 * Run: node --test testing/standalone/a-counted-call-names-its-space.test.js   (requires a prior `npm run build` in server/)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const { ROUTE_RULES } = await import('../../server/dist/audit/middleware.js');
const { MCP_TOOL_OPERATIONS, MCP_ACT_OPERATIONS } = await import('../../server/dist/mcp/audit-map.js');
const { ALL_TOOLS } = await import('../../server/dist/mcp/tools/index.js');
const { toolSchemasFor } = await import('../../server/dist/mcp/tool-schema.js');
const { classifyOperation } = await import('../../server/dist/metrics/space-activity.js');

const BY_THE_ACT = 'the act finds the row by its id and hands over the space whose queue held it (`ReviewCaller.onActed`)';
const BY_THE_TOOL = 'the route runs the tool, and the call is counted where the tool is';
/** Counted operations whose door names no space, and who hands it over. */
const HANDED_OVER = {
  'conflict.resolve': BY_THE_ACT,
  'conflict.bulk_resolve': BY_THE_ACT,
  'conflict.link_violation.delete': BY_THE_ACT,
  'duplicate.merge': BY_THE_ACT,
  'duplicate.dismiss': BY_THE_ACT,
  'duplicate.reopen': BY_THE_ACT,
  'contradiction.resolve': BY_THE_ACT,
  'contradiction.dismiss': BY_THE_ACT,
  'contradiction.reopen': BY_THE_ACT,
  'brain.recall': BY_THE_TOOL,
  'brain.similar': BY_THE_TOOL,
  'brain.filter': BY_THE_TOOL,
  'ld.read': 'the guard reads the space out of the record address and leaves it in `authorisedSpaces`',
  'conflict.seed': 'counted nowhere: an instance administrator plants a row to test Review, which is no use of a space',
};

const isCounted = (operation) => classifyOperation(operation) !== null;

/** The counted operations of the tools that take no `space`. */
function toolsWithoutASpace() {
  const schemas = toolSchemasFor(['general']);
  return ALL_TOOLS.filter(t => !('space' in (t.inputSchema(schemas).properties ?? {})))
    .flatMap(t => [MCP_ACT_OPERATIONS[t.name] ?? MCP_TOOL_OPERATIONS[t.name] ?? []].flat()).filter(isCounted);
}
/** The counted operations of the routes whose rule finds no space in the address. */
const routesWithoutASpace = () => ROUTE_RULES.filter(r => r.spaceGroup === undefined).map(r => r.operation).filter(isCounted);

describe('a counted call names its space', () => {
  it('reads both tables: most counted operations do name their space', () => {
    const naming = new Set(ROUTE_RULES.filter(r => r.spaceGroup !== undefined).map(r => r.operation).filter(isCounted));
    assert.ok(naming.size > 25, `only ${naming.size} counted operations have a space in their address: the table was not read`);
    assert.ok(ALL_TOOLS.length > 60, `only ${ALL_TOOLS.length} tools were read`);
  });

  it('or somebody is named who hands it over', () => {
    const without = [...new Set([...toolsWithoutASpace(), ...routesWithoutASpace()])].sort();
    assert.deepEqual(without, Object.keys(HANDED_OVER).sort(),
      'the counted operations with no space of their own (left) are not the ones of the list (right). One that is only left counts in no space:\n'
      + 'make its handler hand the space over and drive it in a test, or take the operation out of the counting. One that is only right has gone.');
  });
});
