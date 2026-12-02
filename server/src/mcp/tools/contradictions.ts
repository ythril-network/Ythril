/**
 * The contradiction review queue over MCP (Q-1042): `list_contradictions`, `scan_contradictions`, `resolve_contradiction`,
 * `dismiss_contradiction` and `reopen_contradiction`, the tool halves of `GET /api/contradictions`, `POST .../scan`, `.../:id/resolve`,
 * `.../:id/dismiss` and `.../:id/reopen`.
 *
 * ## Both surfaces, one decision
 *
 * Every parameter, refusal and right is decided by the contradiction acts (`review/contradiction-acts.ts`), which the REST router translates
 * too; this module only puts an act's answer on the tool's wire. A non-2xx answer is the tool's refusal with the act's status and sentence (and
 * its code, `toolRefusalOfAct`); a 2xx body is the text and the structured content alike. So a token that may not change knowledge through the
 * route cannot through the tool (Q-364), and no tool states a rule of its own. None has a `TOOL_RIGHTS` row: the act prices the call (it walks
 * every space the token may reach, and a resolve asks two areas, which one row cannot say).
 *
 * ## The parts a translator forgets
 *
 *  - The caller carries the token's rights, id and label into the act ({@link contradictionCallerOf}): the label is `resolvedBy`, both reach the
 *    webhooks of what a resolve writes.
 *  - `scan_contradictions` spends a model over whole spaces: `heavy`, and a personal token on an instance that asks a second factor is refused in
 *    the one step-up sentence (`mfaStepUpRefusalFor`), before any work, as the route asks for the code.
 *  - MCP has no header for `Retry-After`: the wait the act answers is said in the refusal's text.
 *  - A store failure the act throws is thrown on, never caught into a text: the dispatcher answers it in its one place.
 */
import type { ToolContext, ToolHandler, ToolResult, ToolSchemas } from './types.js';
import {
  listContradictionsAct, scanContradictionsAct, resolveContradictionAct, dismissContradictionAct, reopenContradictionAct,
} from '../../review/contradiction-acts.js';
import { MAX_REVIEW_ID_LENGTH, type ReviewAnswer, type ReviewCaller } from '../../review/review-answer.js';
import { mfaStepUpRefusalFor } from '../../auth/mfa-asked.js';
import { TOOL_REFUSAL_STATUSES, ToolRefusal, toolRefusalOfAct } from '../../util/errors.js';

/** The page a list may ask for: the bounds `GET /api/contradictions` holds (`pageMemberList`'s `maxLimit`). */
const MAX_LIST_LIMIT = 500;
const DEFAULT_LIST_LIMIT = 100;

/** The caller an act is given: this call's rights matrix and the token's id and label, as the dispatcher recorded them. */
export function contradictionCallerOf(ctx: ToolContext): ReviewCaller {
  return { rights: ctx.rights, tokenId: ctx.actor?.tokenId, tokenLabel: ctx.actor?.tokenLabel };
}

/** The refusal an act's non-2xx answer is: its status and sentence, its code named in the text, and the wait it asks for said in words. */
function refusalOf(answer: ReviewAnswer): ToolRefusal | Error {
  const body = (answer.body ?? {}) as Record<string, unknown>;
  const error = typeof body['error'] === 'string' ? body['error'] : `the request was refused (${answer.status})`;
  const wait = answer.headers?.['Retry-After'];
  const sentence = wait === undefined ? error : `${error} (retry after ${wait} seconds)`;
  if (!(TOOL_REFUSAL_STATUSES as readonly number[]).includes(answer.status)) return new Error(`${sentence} (${answer.status})`);
  return toolRefusalOfAct(answer.status as ToolRefusal['status'], sentence, body);
}

/** An act's answer as the tool's result: a 2xx body as text and structured content, anything else thrown as the refusal. */
function resultOf(answer: ReviewAnswer): ToolResult {
  if (answer.status < 200 || answer.status >= 300) throw refusalOf(answer);
  const body = (answer.body ?? {}) as Record<string, unknown>;
  return { content: [{ type: 'text' as const, text: JSON.stringify(body) }], structuredContent: body };
}

const ID_PROPERTY = {
  type: 'string', minLength: 1, maxLength: MAX_REVIEW_ID_LENGTH,
  description: 'The candidate\'s id (`id` of a `list_contradictions` row).',
} as const;

/** `space` as the queue's tools name it: the one the call narrows to, bounded as the acts bound it. */
const spaceProperty = (s: ToolSchemas, what: string) => ({ ...s.optionalSpace, maxLength: MAX_REVIEW_ID_LENGTH, description: what });

const STATUSES = ['open', 'dismissed', 'resolved', 'all'] as const;
const RESOLUTIONS = ['edited', 'linked', 'superseded'] as const;

export const list_contradictionsTool: ToolHandler = {
  name: 'list_contradictions',
  description: 'List the contradiction review queue: pairs of records that disagree, found by the sweep. Each row is `{ id, spaceId, type, aId, bId, '
    + 'aSummary?, bSummary?, basis, confidence, fields?, truncated?, status, resolution?, resolvedBy?, supersededId?, notes?, resolving?, detectedAt, updatedAt }`: '
    + '`basis` is `structured-field` (deterministic: the records set the same single-valued property to different values, `fields` lists them) or `nli` '
    + '(a model\'s opinion, with its `confidence`). The two summaries are the records\' text, shown only where the token may read knowledge in the pair\'s space. '
    + 'Lists every space the token may read the queue of (`dataQuality: read`), or the one `space` names; a space the token may not read the queue of is refused (403). '
    + `\`status\` narrows to ${STATUSES.map(s => `'${s}'`).join(', ')} (default 'open'), highest confidence first. The answer carries the page's \`total\`, \`skip\`, \`limit\` `
    + 'and `nliConfigured`: whether a model judges at all (an empty list says nothing about pairs a missing model never judged). Same parameters and answers as `GET /api/contradictions`.',
  mutating: false,
  inputSchema: (s: ToolSchemas) => ({
    type: 'object',
    properties: {
      space: spaceProperty(s, 'Only this space\'s queue. Omit for every space you may read the queue of.'),
      status: { type: 'string', enum: [...STATUSES], description: 'Which candidates: open (default), dismissed, resolved or all.' },
      limit: { type: 'integer', minimum: 1, maximum: MAX_LIST_LIMIT, description: `Candidates to return (default ${DEFAULT_LIST_LIMIT}, ${MAX_LIST_LIMIT} at most).` },
      skip: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER, description: 'Candidates to skip before the page: how you reach past the first page when `total` says there are more.' },
    },
    additionalProperties: false,
  }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    return resultOf(await listContradictionsAct(contradictionCallerOf(ctx), {
      space: ctx.args['space'] as string | undefined, status: ctx.args['status'], limit: ctx.args['limit'], skip: ctx.args['skip'],
    }));
  },
};

export const scan_contradictionsTool: ToolHandler = {
  name: 'scan_contradictions',
  description: 'Run the contradiction sweep now instead of waiting for its schedule, over the one `space` named or every space you may write the queue of '
    + '(`dataQuality: write`). It spends a model over whole spaces, so it is rate limited, and a personal token on an instance that asks for a second factor is refused '
    + '(403): this door has no place for the code, use the web UI or `POST /api/contradictions/scan`. The answer says what was covered: `scannedSpaces`, `scanned`, `found`, '
    + '`judgedPairs`, `modelCalls`, and why the list may be incomplete: `nliStalled` (the judge was unreachable), `indexHeld` (a type\'s index was not ready), '
    + '`budgetExhausted` (the pair budget ran out; the next run continues) and `failedSpaces` (spaces that failed; the rest were scanned). Same as `POST /api/contradictions/scan`.',
  mutating: true,
  heavy: true,
  inputSchema: (s: ToolSchemas) => ({
    type: 'object',
    properties: { space: spaceProperty(s, 'Only this space. Omit for every space you may write the queue of.') },
    additionalProperties: false,
  }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    // The second factor, answered honestly and first: the route asks a personal token for its code and this door has no channel for one.
    const stepUp = mfaStepUpRefusalFor(ctx.callerRecord, 'Scanning for contradictions', { route: 'POST /api/contradictions/scan' });
    if (stepUp) throw new ToolRefusal(403, stepUp);
    return resultOf(await scanContradictionsAct(contradictionCallerOf(ctx), { space: ctx.args['space'] as string | undefined }));
  },
};

export const resolve_contradictionTool: ToolHandler = {
  name: 'resolve_contradiction',
  description: 'Record how a contradiction was settled. `resolution` is `edited` or `linked` (you settled it yourself, or related the two records), or `superseded` '
    + 'with `winner` `a` or `b`: the other record is marked superseded and a `supersedes` edge is drawn from the winner to it. Nothing is deleted or merged; two '
    + 'records that disagree are both real. A `winner` with any other resolution is refused (400), and `superseded` without one is too. A candidate resolved '
    + 'differently already is refused (409 `resolvedOtherwise`, naming the choice that stands); the same choice again converges. A resolve changes knowledge, so it '
    + 'needs `dataQuality: write` AND `knowledge: write` in the pair\'s space: otherwise the candidate is not found (404), as for an unknown id. A link the space\'s rules '
    + 'refuse does not undo the judgement: the answer says `linkRefused`. A store failure part-way is a 503 that says what was written. Same as `POST /api/contradictions/:id/resolve`.',
  mutating: true,
  // The act judges these with the sentences its REST twin answers; a wrong value is refused in them on both doors.
  argumentsJudgedByTheAct: ['resolution', 'winner'],
  inputSchema: () => ({
    type: 'object',
    properties: {
      id: ID_PROPERTY,
      resolution: { type: 'string', enum: [...RESOLUTIONS], description: 'How it was settled: edited, linked or superseded.' },
      winner: { type: 'string', enum: ['a', 'b'], description: 'The record that stays, for `superseded` only: `a` or `b` as the row names them (`aId`, `bId`).' },
    },
    required: ['id', 'resolution'],
    additionalProperties: false,
  }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    return resultOf(await resolveContradictionAct(contradictionCallerOf(ctx), {
      id: ctx.args['id'] as string, resolution: ctx.args['resolution'] as never, winner: ctx.args['winner'] as never,
    }));
  },
};

export const dismiss_contradictionTool: ToolHandler = {
  name: 'dismiss_contradiction',
  description: 'Dismiss a contradiction: reviewed, not a real disagreement. The pair stays dismissed until either record is edited. A resolved candidate cannot be '
    + 'dismissed (409 `alreadyResolved`). Dismissing a candidate an unfinished resolve had claimed undoes what that claim wrote (an edge, a mark) and says so, which '
    + 'needs `knowledge: write` in the pair\'s space as well as `dataQuality: write`: without it such a candidate is not found (404) and nothing changes. '
    + 'Same as `POST /api/contradictions/:id/dismiss`.',
  mutating: true,
  inputSchema: () => ({ type: 'object', properties: { id: ID_PROPERTY }, required: ['id'], additionalProperties: false }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    return resultOf(await dismissContradictionAct(contradictionCallerOf(ctx), { id: ctx.args['id'] as string }));
  },
};

export const reopen_contradictionTool: ToolHandler = {
  name: 'reopen_contradiction',
  description: 'Bring a dismissed contradiction back onto the review list. Only a dismissed candidate is reopened: any other is not found (404). Reopening a candidate '
    + 'an unfinished resolve had claimed undoes what that claim wrote and says so, which needs `knowledge: write` in the pair\'s space as well as `dataQuality: write` '
    + '(without it, 404 and nothing changes). Same as `POST /api/contradictions/:id/reopen`.',
  mutating: true,
  inputSchema: () => ({ type: 'object', properties: { id: ID_PROPERTY }, required: ['id'], additionalProperties: false }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    return resultOf(await reopenContradictionAct(contradictionCallerOf(ctx), { id: ctx.args['id'] as string }));
  },
};
