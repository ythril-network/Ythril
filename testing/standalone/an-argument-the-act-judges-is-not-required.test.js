/**
 * A tool argument the act judges itself (`argumentsJudgedByTheAct`) is never in the tool's `required` list.
 *
 * ## The defect
 *
 * The dispatcher leaves a judged argument out of the copy it validates against the tool's input schema (`call-tool.ts`), so the act can
 * refuse a wrong value in its route's own sentence. A judged argument that is also `required` is therefore missing from every call the
 * validator sees: the tool is refused `400 missing required property` whatever the caller sends, and no call ever reaches the act.
 * `resolve_contradiction` (bundle-20) shipped that way in its slice: its handler test called the handler directly and passed, and the first
 * call through `callTool` (T6, `a-review-tool-is-refused-a-change-the-token-may-not-make-db`) was refused.
 *
 * ## The rule
 *
 * For every registered tool, `required` and `argumentsJudgedByTheAct` share no name; the act refuses a missing judged argument itself.
 *
 * Run: node --test testing/standalone/an-argument-the-act-judges-is-not-required.test.js (after the server build)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const { ALL_TOOLS } = await import('../../server/dist/mcp/tools/index.js');
const { toolSchemasFor, materialisedSchema } = await import('../../server/dist/mcp/tool-schema.js');

/** Every `tool:argument` that is both judged by the act and required by the tool's schema. */
function judgedAndRequired(tools) {
  const out = [];
  for (const tool of tools) {
    const judged = tool.argumentsJudgedByTheAct ?? [];
    if (judged.length === 0) continue;
    const schema = materialisedSchema(tool, toolSchemasFor(['probe']), ['probe']);
    for (const key of schema.required ?? []) if (judged.includes(key)) out.push(`${tool.name}:${key}`);
  }
  return out;
}

describe('an argument the act judges is not required by the tool', () => {
  it('reads the judged tools (the check itself works)', () => {
    assert.ok(ALL_TOOLS.filter(t => (t.argumentsJudgedByTheAct ?? []).length > 0).length >= 5, 'fewer than 5 tools declare judged arguments: the scan broke');
  });

  it('no registered tool requires an argument the dispatcher leaves out of its check', () => {
    assert.deepEqual(judgedAndRequired(ALL_TOOLS), [], 'a judged argument that is required is missing from every call the validator sees, so the tool can never be called');
  });

  it('a planted tool that requires a judged argument is found', () => {
    const planted = { name: 'zz_planted', inputSchema: () => ({ type: 'object', properties: { id: { type: 'string' }, verdict: { type: 'string' } }, required: ['id', 'verdict'] }), argumentsJudgedByTheAct: ['verdict'] };
    assert.deepEqual(judgedAndRequired([planted]), ['zz_planted:verdict']);
  });
});
