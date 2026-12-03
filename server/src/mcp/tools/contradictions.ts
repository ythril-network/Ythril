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
 *  - The caller carries the token's rights, id and label into the act (`callerOfToolCall`, `review-tool.ts`, shared by every review tool): the label is `resolvedBy`, both reach the
 *    webhooks of what a resolve writes.
 *  - `scan_contradictions` spends a model over whole spaces: `heavy`, and a personal token on an instance that asks a second factor is refused in
 *    the one step-up sentence (`mfaStepUpRefusalFor`), before any work, as the route asks for the code.
 *  - MCP has no header for `Retry-After`: the wait the act answers is said in the refusal's text (`reviewResultOf`).
 *  - A store failure the act throws is thrown on, never caught into a text: the dispatcher answers it in its one place.
 */
import type { ToolContext, ToolHandler, ToolResult, ToolSchemas } from './types.js';
import {
  ListContradictionsParams, listContradictionsAct, scanContradictionsAct, resolveContradictionAct, dismissContradictionAct, reopenContradictionAct,
} from '../../review/contradiction-acts.js';
import { HTTP, MAX_REVIEW_ID_LENGTH, REVIEW_LIST_DEFAULT_LIMIT, REVIEW_LIST_MAX_LIMIT, REVIEW_LIST_MAX_SKIP } from '../../review/review-answer.js';
import { mfaStepUpRefusalFor } from '../../auth/mfa-asked.js';
import { ToolRefusal } from '../../util/errors.js';
import { callerOfToolCall, reviewResultOf, parameterOf, spaceParameterOf } from './review-tool.js';

const ID_PROPERTY = {
  type: 'string', minLength: 1, maxLength: MAX_REVIEW_ID_LENGTH,
  description: 'The candidate\'s id (`id` of a `list_contradictions` row).',
} as const;

const STATUSES = ['open', 'dismissed', 'resolved', 'all'] as const;
const RESOLUTIONS = ['edited', 'linked', 'superseded'] as const;

export const list_contradictionsTool: ToolHandler = {
  name: 'list_contradictions',
  description: 'List the contradiction review queue: pairs of records that disagree, found by the sweep. Each row is `{ id, spaceId, type, aId, bId, '
    + 'aSummary?, bSummary?, basis, confidence, fields?, truncated?, status, resolution?, resolvedBy?, supersededId?, notes?, resolving?, detectedAt, updatedAt }`: '
    + '`basis` is `structured-field` (deterministic: the records set the same single-valued property to different values, `fields` lists them) or `nli` '
    + '(a model\'s opinion, with its `confidence`). The two summaries and `fields` (the two records\' values) are the records\' content, shown only where the token may read knowledge in the pair\'s space. '
    + 'Lists every space the token may read the queue of (`dataQuality: read`), or the one `space` names; a space the token may not read the queue of is refused (403). '
    + `\`status\` narrows to ${STATUSES.map(s => `'${s}'`).join(', ')} (default 'open'), highest confidence first. The answer carries the page's \`total\`, \`skip\`, \`limit\` `
    + 'and `nliConfigured`: whether a model judges at all (an empty list says nothing about pairs a missing model never judged). When more remain the answer carries `nextSkip`; a list longer than the skip cap says `capped: true` at its last reachable page and has no `nextSkip` (narrow with `space` or `status` to see the rest). Same parameters and answers as `GET /api/contradictions`.',
  mutating: false,
  inputSchema: (s: ToolSchemas) => ({
    type: 'object',
    properties: {
      space: spaceParameterOf(s, 'Only this space\'s queue. Omit for every space you may read the queue of.'),
      // No JSON Schema enum: a status outside the set is read as `open` by the act, on both doors (as the route has always read it), and a tool
      // that refused it by schema would answer what the route does not.
      status: { type: 'string', description: `Which candidates: ${STATUSES.join(', ')} (default open).` },
      limit: parameterOf(ListContradictionsParams, 'limit', `Candidates to return, 1 to ${REVIEW_LIST_MAX_LIMIT} (default ${REVIEW_LIST_DEFAULT_LIMIT}).`),
      skip: parameterOf(ListContradictionsParams, 'skip', `Candidates to skip before the page, 0 to ${REVIEW_LIST_MAX_SKIP}: how you reach past the first page when \`total\` says there are more.`),
    },
    required: [],
    additionalProperties: false,
  }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    return reviewResultOf(await listContradictionsAct(callerOfToolCall(ctx), {
      space: ctx.args['space'] as string | undefined, status: ctx.args['status'], limit: ctx.args['limit'], skip: ctx.args['skip'],
    }));
  },
};

export const scan_contradictionsTool: ToolHandler = {
  name: 'scan_contradictions',
  description: 'Run the contradiction sweep now instead of waiting for its schedule, over the one `space` named or every space you may write the queue of '
    + '(`dataQuality: write`). It spends a model over whole spaces, so it is rate limited, and a personal token on an instance that asks for a second factor is refused '
    + '(403) before any work, because this door has no place for the code. The answer says what was covered: `scannedSpaces`, `scanned`, `found`, '
    + '`judgedPairs`, `modelCalls`, and why the list may be incomplete: `nliStalled` (the judge was unreachable), `indexHeld` (a type\'s index was not ready), '
    + '`budgetExhausted` (the pair budget ran out; the next run continues) and `failedSpaces` (spaces that failed; the rest were scanned). Same as `POST /api/contradictions/scan`.',
  mutating: true,
  heavy: true,
  inputSchema: (s: ToolSchemas) => ({
    type: 'object',
    properties: { space: spaceParameterOf(s, 'Only this space. Omit for every space you may write the queue of.') },
    required: [],
    additionalProperties: false,
  }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    // The second factor, answered honestly and first: the route asks a personal token for its code and this door has no channel for one.
    const stepUp = mfaStepUpRefusalFor(ctx.callerRecord, 'Scanning for contradictions', { route: 'POST /api/contradictions/scan' });
    if (stepUp) throw new ToolRefusal(HTTP.FORBIDDEN, stepUp);
    return reviewResultOf(await scanContradictionsAct(callerOfToolCall(ctx), { space: ctx.args['space'] as string | undefined }));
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
  // The act judges `winner` with the sentence its REST twin answers (it depends on `resolution`). `resolution` is required on both doors, so
  // the dispatcher checks it: a judged argument is left out of the copy the dispatcher validates, and a required one would then be missing
  // from every call (an-argument-the-act-judges-is-not-required).
  argumentsJudgedByTheAct: ['winner'],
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
    return reviewResultOf(await resolveContradictionAct(callerOfToolCall(ctx), {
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
    return reviewResultOf(await dismissContradictionAct(callerOfToolCall(ctx), { id: ctx.args['id'] as string }));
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
    return reviewResultOf(await reopenContradictionAct(callerOfToolCall(ctx), { id: ctx.args['id'] as string }));
  },
};
