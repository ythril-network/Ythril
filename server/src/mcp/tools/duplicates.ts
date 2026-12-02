/**
 * The duplicate review queue over MCP: `list_duplicates`, `merge_duplicate`, `dismiss_duplicate` and `reopen_duplicate` (Q-1041).
 *
 * ## Both surfaces, the same answers
 *
 * `GET /api/duplicates`, `POST /api/duplicates/:id/merge`, `.../dismiss` and `.../reopen` exist beside these (`api/duplicates.ts`). Both doors run
 * the same four acts (`review/duplicate-acts.ts`), which own every parameter, refusal and right; a tool here only hands an act its arguments and
 * the calling token, and says the act's answer. The bounds the tools declare are written from the acts' own zod schemas, so the doors state one set.
 *
 * ## What a tool does not decide
 *
 * - **The rights.** No `TOOL_RIGHTS` row prices these tools: the act walks the spaces the token may act on, at the rung each walk names (the merge
 *   asks `dataQuality: write` AND `knowledge: write` where the pair lives), so a row could only restate it.
 * - **A refusal.** An act answers a status and a body; one at or above 400 is thrown as the MCP refusal with that status and the act's sentence (and
 *   its structure, the merge plan of a `409`), so a caller reads the same words REST sends.
 * - **A store failure.** The acts throw it (the merge rethrows what is not a merge refusal); it is never caught here, and `callTool` answers it as
 *   it answers every tool's.
 *
 * The duplicates scan (`POST /api/duplicates/scan`) has no tool: it waits on decision D-95 (a scan can automerge entities without knowledge write).
 */
import { z } from 'zod';
import type { ToolHandler, ToolContext, ToolResult } from './types.js';
import {
  listDuplicatesAct, mergeDuplicateAct, dismissDuplicateAct, reopenDuplicateAct, ListDuplicatesParams, DuplicateIdParams,
} from '../../review/duplicate-acts.js';
import { type ReviewCaller, type ReviewAnswer, HTTP } from '../../review/review-answer.js';
import { toolRefusalOfAct, TOOL_REFUSAL_STATUSES, type ToolRefusal } from '../../util/errors.js';

/** The calling token as an act is given it: its rights, and the id and label a write carries to its webhooks (the caller's, never an argument's). */
const callerOf = (ctx: ToolContext): ReviewCaller => ({ rights: ctx.rights, tokenId: ctx.actor?.tokenId, tokenLabel: ctx.actor?.tokenLabel });

const isRefusalStatus = (status: number): status is ToolRefusal['status'] => (TOOL_REFUSAL_STATUSES as readonly number[]).includes(status);

/**
 * An act's answer as a tool result: the body in `content` and in `structuredContent`, or the refusal REST answers with the same status and sentence.
 * An answer this door cannot say (a status outside the refusal statuses, a success with no body) is thrown as a plain error, never narrowed to a
 * refusal it was not.
 */
function resultOf(a: ReviewAnswer): ToolResult {
  const body = a.body;
  const isBody = typeof body === 'object' && body !== null && !Array.isArray(body);
  if (a.status >= HTTP.BAD_REQUEST) {
    if (!isRefusalStatus(a.status) || !isBody || typeof (body as Record<string, unknown>)['error'] !== 'string') {
      throw new Error(`a duplicate act answered ${a.status}, which this tool cannot say as a refusal: ${JSON.stringify(body)}`);
    }
    throw toolRefusalOfAct(a.status, (body as { error: string }).error, body as Record<string, unknown>);
  }
  if (!isBody) throw new Error(`a duplicate act answered ${a.status} with no body this tool can say`);
  return { content: [{ type: 'text' as const, text: JSON.stringify(body) }], structuredContent: { ...(body as Record<string, unknown>) } };
}

/** A parameter's JSON Schema, written by zod's converter from the schema the act parses with, so the tool and the route state one set of bounds. */
function parameterOf(schema: z.ZodType, name: string, description: string): Record<string, unknown> {
  const { properties } = z.toJSONSchema(schema, { io: 'input' }) as { properties?: Record<string, Record<string, unknown>> };
  const shape = properties?.[name];
  if (!shape) throw new Error(`the act's schema declares no '${name}' to build the tool's parameter from`);
  return { ...shape, description };
}

const ID_PARAMETER = parameterOf(DuplicateIdParams, 'id',
  'The candidate pair\'s id: the `id` of a `list_duplicates` row.');

const idOnly = (): Record<string, unknown> => ({
  type: 'object',
  properties: { id: ID_PARAMETER },
  required: ['id'],
  additionalProperties: false,
});

export const list_duplicatesTool: ToolHandler = {
  name: 'list_duplicates',
  description: 'List the near-duplicate pairs the background scanner found, across every space you may read the duplicate queue of (`dataQuality: read`), or in the '
    + 'one space you name. Each row is `{ id, spaceId, type, aId, aSummary, bId, bSummary, score, status, resolution?, negationAsymmetry?, contradiction?, detectedAt, '
    + 'updatedAt }`: `type` says what the pair is (`entity` pairs can be merged), `score` how alike the two are, `negationAsymmetry` appears when exactly one side '
    + 'carries a negation the other lacks (a reason to read the pair, never a verdict), and `contradiction` says whether the contradiction queue has judged the same pair '
    + '(`checked: false` with a reason when nobody has: not the same as "checked, no disagreement"). `status` selects `open` (the default), `dismissed` or `all`. '
    + 'Highest score first. The page is `limit` rows (100 by default, 500 at most; more is refused) from `skip`, and the answer carries `total`, `truncated` and, '
    + 'when more remain, `nextSkip`. A named `space` you may not read the queue of is refused (403).',
  mutating: false,
  inputSchema: () => ({
    type: 'object',
    properties: {
      status: { type: 'string', description: 'Which pairs: `open` (the default), `dismissed` or `all`.' },
      space: parameterOf(ListDuplicatesParams, 'space', 'Only the pairs of this space. Omit it to list every space you may read the duplicate queue of.'),
      limit: { type: 'integer', minimum: 1, description: 'Rows to return (100 by default, 500 at most; more is refused, not served smaller).' },
      skip: { type: 'integer', minimum: 0, description: 'Rows to skip before the page, highest score first: how you reach past the first page when `total` says there are more.' },
    },
    additionalProperties: false,
  }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    return resultOf(await listDuplicatesAct(callerOf(ctx), {
      status: ctx.args['status'], space: ctx.args['space'] as string | undefined, limit: ctx.args['limit'], skip: ctx.args['skip'],
    }));
  },
};

export const merge_duplicateTool: ToolHandler = {
  name: 'merge_duplicate',
  description: 'Merge the two entities of a duplicate pair, losslessly: the absorbed entity\'s edges, links and properties move onto the survivor (the older entity, or the one '
    + 'the space\'s `dupeMergeSurvivor` policy names) and the absorbed entity is deleted; the pair becomes `resolved`. Only an `entity` pair can be merged. It needs `dataQuality: '
    + 'write` AND `knowledge: write` in the space the pair lives in (a merge deletes a knowledge record); a pair you may not merge is answered as not found (404), as '
    + 'one that does not exist. Refused: a pair that is not two entities (400), two entities whose property values disagree (409, with the merge `plan` to resolve '
    + 'by hand: nothing is merged), and a merge the schema or the size bound refuses (400, 422). The answer is `{ status: \'merged\', survivorId }`.',
  mutating: true,
  inputSchema: idOnly,
  async handle(ctx: ToolContext): Promise<ToolResult> {
    return resultOf(await mergeDuplicateAct(callerOf(ctx), { id: ctx.args['id'] as string }));
  },
};

export const dismiss_duplicateTool: ToolHandler = {
  name: 'dismiss_duplicate',
  description: 'Mark a duplicate pair reviewed: not a duplicate. The pair\'s content fingerprint is kept, so a later re-embed, re-sync or index rebuild does not bring it back, '
    + 'while a real edit to either record does. It needs `dataQuality: write` in the space the pair lives in; a pair you may not dismiss, or that does not exist, '
    + 'is answered as not found (404). The answer is `{ status: \'dismissed\' }`. `reopen_duplicate` undoes it.',
  mutating: true,
  inputSchema: idOnly,
  async handle(ctx: ToolContext): Promise<ToolResult> {
    return resultOf(await dismissDuplicateAct(callerOf(ctx), { id: ctx.args['id'] as string }));
  },
};

export const reopen_duplicateTool: ToolHandler = {
  name: 'reopen_duplicate',
  description: 'Put a dismissed duplicate pair back on the open list. Only a pair that is `dismissed` can be reopened: an open, merged or unknown pair, or one in a space where '
    + 'you do not hold `dataQuality: write`, is answered as not found (404). The answer is `{ status: \'open\' }`.',
  mutating: true,
  inputSchema: idOnly,
  async handle(ctx: ToolContext): Promise<ToolResult> {
    return resultOf(await reopenDuplicateAct(callerOf(ctx), { id: ctx.args['id'] as string }));
  },
};
