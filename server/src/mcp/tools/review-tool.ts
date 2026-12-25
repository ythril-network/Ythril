/**
 * What every review-queue tool does around its act (Q-86, Q-1041, Q-1042): build the caller from the call's context, put the act's answer on
 * the tool's wire, and write a parameter's JSON Schema from the act's own zod schema. The conflict, duplicate and contradiction tools
 * (`conflicts.ts`, `duplicates.ts`, `contradictions.ts`) import it; each held its own copy of all three until bundle-20 slice 5.
 *
 * ## What it prevents
 *
 * Three copies of one translation drift, and the parts a copy forgets are the ones a caller cannot see go missing:
 *
 *  - **The token's identity.** An act is given the token's id and label beside its rights ({@link callerOfToolCall}): the label is a resolve's
 *    `resolvedBy` and both reach the webhooks of what a write changes. A caller built from the rights alone writes an anonymous trail.
 *  - **The refusal, whole.** A status of 400 or more is thrown as the MCP refusal with the act's status, its sentence and its code
 *    ({@link reviewResultOf}), so `POST /api/<tool>` and MCP answer as the REST route does. A status no refusal can carry is thrown as a fault,
 *    never narrowed to a refusal it was not; a body that is not an object is a fault too, never an empty success.
 *  - **The wait.** MCP has no header for `Retry-After`: the seconds the act answers are said in the refusal's text.
 *  - **The bounds.** A parameter is written by zod's converter from the schema the act parses with ({@link parameterOf}), so the tool and the
 *    route state one set; a name the schema does not declare throws at load rather than publishing an unbounded parameter. The `space` a
 *    queue's tool narrows to is written one way ({@link spaceParameterOf}).
 *  - **The size.** A tool result carries its body twice (`content` and `structuredContent`), so a list that can hold up to two thousand
 *    rows is held to the MCP answer budget ({@link budgetedRows}), whole rows only and the cut said. It is not a read spill: a spill is
 *    readable only with `knowledge: read` on every space it holds, which the holder of a data-quality queue need not have.
 *
 * A failure the store throws inside an act is not caught here: it propagates to the dispatcher, which answers it in its one place.
 */
import { z } from 'zod';
import { MAX_REVIEW_ID_LENGTH, type ReviewAnswer, type ReviewCaller } from '../../review/review-answer.js';
import { TOOL_REFUSAL_STATUSES, toolRefusalOfAct, type ToolRefusalStatus } from '../../util/errors.js';
import { applyBudget, carriagesFor, defaultBudgetChars, resolveBudget } from '../../brain/result-budget.js';
import type { ToolContext, ToolResult, ToolSchemas } from './types.js';

/** The lowest status an act answers a refusal with. */
const FIRST_REFUSAL_STATUS = 400;

/**
 * The caller an act is given: this call's rights matrix, the token's id and label as the dispatcher recorded them, and where the act says
 * which spaces it settled something in, each once, for the usage counters.
 */
export function callerOfToolCall(ctx: ToolContext): ReviewCaller {
  const acted = new Set<string>();
  return {
    rights: ctx.rights, tokenId: ctx.actor?.tokenId, tokenLabel: ctx.actor?.tokenLabel,
    onActed: (spaceId) => { acted.add(spaceId); ctx.recordUse?.([...acted].map(space => ({ space }))); },
  };
}

const isRefusalStatus = (status: number): status is ToolRefusalStatus => (TOOL_REFUSAL_STATUSES as readonly number[]).includes(status);

/**
 * An act's answer as a tool result, or its refusal thrown.
 *
 * @param text  says a success in words; the body is the structured content whole either way. Omitted, the text is the body as JSON.
 */
export function reviewResultOf(answer: ReviewAnswer, text?: (body: Record<string, unknown>) => string): ToolResult {
  const raw = answer.body ?? {};
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error(`a review act answered ${answer.status} with a body a tool cannot say: ${JSON.stringify(raw)}`);
  }
  const body = raw as Record<string, unknown>;
  if (answer.status >= FIRST_REFUSAL_STATUS) {
    const error = typeof body['error'] === 'string' ? body['error'] : `the request was refused (${answer.status})`;
    const wait = answer.headers?.['Retry-After'];
    const sentence = wait === undefined ? error : `${error} (retry after ${wait} seconds)`;
    if (!isRefusalStatus(answer.status)) throw new Error(`a review act answered ${answer.status}, which a tool cannot refuse with: ${sentence}`);
    throw toolRefusalOfAct(answer.status, sentence, body);
  }
  return { content: [{ type: 'text' as const, text: text ? text(body) : JSON.stringify(body) }], structuredContent: { ...body } };
}

/**
 * `space` as the queue's tools name it: the one the call narrows to, in the schema every tool names a space by (the spaces the token
 * reaches) and bounded as the acts bound a space id.
 */
export const spaceParameterOf = (s: ToolSchemas, description: string): Record<string, unknown> =>
  ({ ...s.optionalSpace, maxLength: MAX_REVIEW_ID_LENGTH, description });

/**
 * An act's answer with its list `key` held to the MCP answer budget: the rows that fit, whole and in order, and, when some did not, `onCut`'s
 * fields (the counts the full list had) beside them. An answer that is a refusal, or whose list fits, is returned as it was.
 */
export function budgetedRows(
  ctx: ToolContext, answer: ReviewAnswer, key: string, onCut: (kept: number, all: number) => Record<string, unknown>,
): ReviewAnswer {
  const body = answer.body as Record<string, unknown> | undefined;
  const rows = body?.[key];
  if (answer.status >= FIRST_REFUSAL_STATUS || !body || !Array.isArray(rows)) return answer;
  const budget = resolveBudget({}, defaultBudgetChars(ctx.transport), carriagesFor(ctx.transport));
  if (!budget.ok) throw new Error(budget.error);
  const outcome = applyBudget(rows, budget);
  if (!outcome.truncated) return answer;
  return { ...answer, body: { ...body, [key]: outcome.returned, ...onCut(outcome.returned.length, rows.length) } };
}

/**
 * The property `key` of an act's parameter schema as JSON Schema, with the words a tool gives it. `null`, which a caller may send for an
 * optional field, is not offered. Throws when the schema declares no such property.
 */
export function parameterOf(schema: z.ZodType, key: string, description: string): Record<string, unknown> {
  const { properties } = z.toJSONSchema(schema, { io: 'input' }) as { properties?: Record<string, Record<string, unknown>> };
  const shape = properties?.[key];
  if (!shape) throw new Error(`the act's schema declares no '${key}' to build the tool's parameter from`);
  const branches = shape['anyOf'] as Record<string, unknown>[] | undefined;
  const written = branches ? (branches.find(b => b['type'] !== 'null') ?? shape) : shape;
  return { ...written, description };
}
