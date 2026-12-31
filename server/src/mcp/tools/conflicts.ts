/**
 * The conflict queue over MCP (Q-86): `list_conflicts`, `get_conflict`, `resolve_conflict`, `bulk_resolve_conflicts`, `list_link_violations`,
 * `delete_link_violation` and `clear_link_violations`, the tool halves of `/api/conflicts` (`api/conflicts.ts`).
 *
 * ## Each tool only translates an act
 *
 * Every rule lives in `review/conflict-acts.ts`: the parameters and their caps, the rungs asked (the queue's `dataQuality` rung, and for a
 * resolution `files: write` in the conflict's space, asked in the lookup), the refusal of a record the token may not change (a `404`, as for
 * one it cannot see) and the sentence of each. A tool builds the caller from the call's context, hands the act the arguments, and puts
 * its answer on the wire: a `2xx` is a result (the body in `structuredContent`, a short text beside it) and anything else is thrown as the
 * refusal with the act's status and sentence, so `POST /api/<tool>` and MCP answer as the route does. No tool carries a `TOOL_RIGHTS` row: these
 * acts walk every space the token reaches and price each call themselves, and a row would ask the dispatcher a question that has no one space.
 *
 * ## What a tool must not forget
 *
 * - `space` is the act's `spaceId` (`list_conflicts` is the one act that takes a space, and the dispatcher's reach check reads `space`);
 * - the caller carries the token's id and label from the context, never the rights alone, and the answer is put on the wire, by the one
 *   translation every review tool shares (`review-tool.ts`);
 * - a conflict act sets no header, and a tool's answer has no header to carry one in, so an act's `headers` are dropped here with nothing lost;
 * - a failure the store or the file system throws propagates: the dispatcher answers it as it answers every tool's, and nothing here catches
 *   it into a text.
 *
 * The bounds a tool declares are WRITTEN BY zod's converter from the schema the act parses with, so the tool and the route state one set.
 */
import { z } from 'zod';
import {
  listConflictsAct, getConflictAct, resolveConflictAct, bulkResolveConflictsAct, listLinkViolationsAct, deleteLinkViolationAct,
  clearLinkViolationsAct, ListConflictsParams, ResolveConflictParams, BulkResolveConflictsParams, ListLinkViolationsParams,
  GetConflictParams, DeleteLinkViolationParams, VALID_ACTIONS, MAX_LINK_VIOLATION_SKIP, type ListConflictsInput,
} from '../../review/conflict-acts.js';
import { HTTP, type ReviewAnswer } from '../../review/review-answer.js';
import { peerText, NAME_QUOTED } from '../../util/log.js';
import { MAX_CONFLICT_IDS, MAX_CONFLICT_COPIES_PER_CALL } from '../../util/request-bounds.js';
import { callerOfToolCall, reviewResultOf, parameterOf, spaceParameterOf, budgetedRows } from './review-tool.js';
import type { ToolContext, ToolHandler, ToolResult, ToolSchemas } from './types.js';

/** How many rows or failures the text of an answer names; `structuredContent` carries the rows the answer budget holds (`budgetedRows`). */
const TEXT_ROWS = 20;

/** A value from the queue (an id, a path, a peer's label, an error sentence) as it may stand in a line of text. */
const said = (value: unknown): string => peerText(value, { max: NAME_QUOTED });

/** The one-line summary of a conflict row in a list. */
function conflictLine(c: Record<string, unknown>): string {
  return `- ${said(c['id'])} (${said(c['kind'])}) ${said(c['originalPath'])} from ${said(c['peerInstanceLabel'])} in '${said(c['spaceId'])}'`;
}

const ACTION_TEXT = VALID_ACTIONS.map(a => `'${a}'`).join(', ');

const RESOLVE_PARAMETERS = {
  action: `What to do with the two files: one of ${ACTION_TEXT}. 'keep-local' keeps the file in the space and deletes the incoming copy; 'keep-incoming' replaces the file with the copy; 'keep-both' keeps both (with \`rename\`, the copy is placed under that name); 'save-to-space' moves the copy to \`targetSpaceId\`. A metadata conflict takes 'keep-local' (re-applies the lost metadata) or 'keep-incoming' (keeps what stands).`,
  rename: 'With \'keep-both\': the path to place the incoming copy under.',
  targetSpaceId: 'With \'save-to-space\': the space the copy is saved to. It must be a space you may write files in.',
};

const RESOLVE_RIGHTS = 'Every resolution needs `dataQuality: write` AND `files: write` in the conflict\'s space: a conflict in a space where you lack either is answered 404 "Conflict not found", as for one you cannot see, and nothing changes. A save also needs `files: write` in the target space (403).';

export const list_conflictsTool: ToolHandler = {
  name: 'list_conflicts',
  description: 'List the unresolved sync conflicts of every space you may read the data-quality queue of (`dataQuality: read`), newest first, or of the one space you name. '
    + 'A conflict is a file two instances changed at once, kept as a copy beside the original (`kind: \'copy\'`, with `conflictPath`), or a change to a file\'s '
    + 'metadata that lost (`kind: \'metadata\'`, with `losing` and, where you may read the files, the `current` row). One row stands for every copy one peer sent of one file: '
    + '`conflictPath` is the newest, and `copies` counts them all (`get_conflict` names the older ones). Each row is `{ id, spaceId, kind, originalPath, '
    + 'peerInstanceId, peerInstanceLabel, detectedAt, networkId, networkLabel, ... }`; the network the copy came through is named only where you may see that network '
    + '(`networks: read` on every space it carries), else both are null. The answer is `{ conflicts, returned, truncated, total }`: `total` counts every row of the spaces read, '
    + '`truncated` says the page does not hold them all (narrow with `space`, or size the page with `limit`; 0 answers the total alone). Same answer as `GET /api/conflicts`. '
    + 'The page holds as many whole rows as fit the answer budget (`truncated` says when it holds fewer than `total`; narrow with `space`). The text names the first rows; `structuredContent` carries the page.',
  mutating: false,
  inputSchema: (s: ToolSchemas) => ({
    type: 'object',
    properties: {
      space: spaceParameterOf(s, 'Only the conflicts of this space (a space you cannot read the queue of is refused, 403). Omit for every space you may read.'),
      limit: parameterOf(ListConflictsParams, 'limit', `Conflicts to return, 0 to ${MAX_CONFLICT_IDS} (default ${MAX_CONFLICT_IDS}); 0 answers \`total\` alone.`),
    },
    required: [],
    additionalProperties: false,
  }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    const spaceId = typeof ctx.args['space'] === 'string' && ctx.args['space'] !== '' ? ctx.args['space'] : undefined;
    const params: ListConflictsInput = { ...(spaceId !== undefined ? { spaceId } : {}), ...(ctx.args['limit'] !== undefined ? { limit: ctx.args['limit'] } : {}) };
    // Held to the MCP answer budget: the rows that fit, whole, and `truncated` when some did not (`returned` is then the rows kept).
    const answer = budgetedRows(ctx, await listConflictsAct(callerOfToolCall(ctx), params), 'conflicts', (kept) => ({ returned: kept, truncated: true }));
    return reviewResultOf(answer, (body) => {
      const rows = body['conflicts'] as Record<string, unknown>[];
      const head = `Conflicts: ${body['total']} in all, ${body['returned']} returned${body['truncated'] === true ? ' (not all of them)' : ''}.`;
      const shown = rows.slice(0, TEXT_ROWS).map(conflictLine);
      const more = rows.length > TEXT_ROWS ? [`...and ${rows.length - TEXT_ROWS} more in structuredContent`] : [];
      return [head, ...shown, ...more].join('\n');
    });
  },
};

export const get_conflictTool: ToolHandler = {
  name: 'get_conflict',
  description: 'Read one sync conflict by its id (`id` of a `list_conflicts` row), where you may read the data-quality queue of its space. A conflict you may not read, and one that does not exist, are both 404. '
    + 'A copy conflict also names its `olderCopies` (`{ path, detectedAt }`, newest first) and, only where you may read the space\'s files (`files: read`), the two files\' facts: '
    + '`original` and `incoming`, each `{ exists, size, sha256, modifiedAt }`, and each older copy\'s `size` and `sha256`. Without that right neither key is answered. '
    + 'Same answer as `GET /api/conflicts/:id`.',
  mutating: false,
  inputSchema: (_s: ToolSchemas) => ({
    type: 'object',
    properties: { id: parameterOf(GetConflictParams, 'id', 'The conflict\'s id (`id` of a `list_conflicts` row).') },
    required: ['id'],
    additionalProperties: false,
  }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    return reviewResultOf(await getConflictAct(callerOfToolCall(ctx), { id: ctx.args['id'] as string }), (body) => conflictLine(body));
  },
};

export const resolve_conflictTool: ToolHandler = {
  name: 'resolve_conflict',
  description: 'Resolve one sync conflict with `action`, which deletes, moves or places the files it names (or re-applies the lost metadata) and closes the record. '
    + 'The action runs on the newest copy (a rename applies to it alone); each older copy is deleted (keep-local, keep-incoming), kept (keep-both) or saved under its own name (save-to-space). '
    + 'A copy that arrives while it runs stays open. An older copy that cannot be handled stays open too: the answer is then `{ status: \'partial\', olderFailed: [{ path, error }] }`, '
    + 'and the next resolution of the row only deletes what a failed deletion left. '
    + `${RESOLVE_RIGHTS} Refused: an action that is none of ${ACTION_TEXT} (400), a save without \`targetSpaceId\` (400), a metadata conflict asked for a copy's action (400, coded as not a file copy), a path outside the space (400), `
    + 'a file that another write changes at the same moment (409 `write_race_lost`: the copy and the conflict stay, choose again). '
    + 'Same as `POST /api/conflicts/:id/resolve`.',
  mutating: true,
  inputSchema: (_s: ToolSchemas) => ({
    type: 'object',
    properties: {
      id: parameterOf(ResolveConflictParams, 'id', 'The conflict\'s id (`id` of a `list_conflicts` row).'),
      action: { ...parameterOf(ResolveConflictParams, 'action', RESOLVE_PARAMETERS.action) },
      rename: parameterOf(ResolveConflictParams, 'rename', RESOLVE_PARAMETERS.rename),
      targetSpaceId: parameterOf(ResolveConflictParams, 'targetSpaceId', RESOLVE_PARAMETERS.targetSpaceId),
    },
    required: ['id', 'action'],
    additionalProperties: false,
  }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    const { id, action, rename, targetSpaceId } = ctx.args;
    return reviewResultOf(await resolveConflictAct(callerOfToolCall(ctx), { id, action, rename, targetSpaceId } as z.input<typeof ResolveConflictParams>),
      (body) => {
        if (body['status'] !== 'partial') return `Resolved conflict '${said(id)}' with ${said(action)}${body['resolved'] === 'nothing-to-place' ? ' (there was nothing to place)' : ''}.`;
        const left = body['olderFailed'] as { path: string; error: string }[];
        return [`Resolved conflict '${said(id)}' with ${said(action)} in part: ${left.length} older cop${left.length === 1 ? 'y stays' : 'ies stay'} open.`,
          ...left.slice(0, TEXT_ROWS).map(f => `- ${said(f.path)}: ${said(f.error)}`)].join('\n');
      });
  },
};

export const bulk_resolve_conflictsTool: ToolHandler = {
  name: 'bulk_resolve_conflicts',
  description: `Resolve up to ${MAX_CONFLICT_IDS} sync conflicts with one \`action\` (the same choices as \`resolve_conflict\`). ${RESOLVE_RIGHTS} `
    + 'Each id is resolved on its own: a conflict that cannot be resolved (unknown, not yours to change, a refused path) is its own entry in `failed`, '
    + '`{ id, error, code?, status?, path? }`, and the others are resolved. An older copy that cannot be handled is an entry with its `path`, and its id is not counted resolved. '
    + `The answer is \`{ resolved, failed }\`. A save's target is refused before any id, as one request (403), and so is a call whose conflicts hold more than ${MAX_CONFLICT_COPIES_PER_CALL} copies in all (400). `
    + `The text names the counts and the first ${TEXT_ROWS} failures; \`structuredContent\` carries as many entries as fit the answer budget (\`failedTotal\` counts every failure and \`failedTruncated\` says some are not listed). Same as \`POST /api/conflicts/bulk-resolve\`.`,
  mutating: true,
  inputSchema: (_s: ToolSchemas) => ({
    type: 'object',
    properties: {
      ids: parameterOf(BulkResolveConflictsParams, 'ids', `The conflicts' ids (\`id\` of \`list_conflicts\` rows), 1 to ${MAX_CONFLICT_IDS}.`),
      action: parameterOf(BulkResolveConflictsParams, 'action', RESOLVE_PARAMETERS.action),
      rename: parameterOf(BulkResolveConflictsParams, 'rename', RESOLVE_PARAMETERS.rename),
      targetSpaceId: parameterOf(BulkResolveConflictsParams, 'targetSpaceId', RESOLVE_PARAMETERS.targetSpaceId),
    },
    required: ['ids', 'action'],
    additionalProperties: false,
  }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    const { ids, action, rename, targetSpaceId } = ctx.args;
    // `failed` is held to the MCP answer budget (up to 2000 entries otherwise): `failedTotal` counts every failure, `failedTruncated` says some are not listed.
    const answer = budgetedRows(ctx, await bulkResolveConflictsAct(callerOfToolCall(ctx), { ids, action, rename, targetSpaceId } as z.input<typeof BulkResolveConflictsParams>),
      'failed', (_kept, all) => ({ failedTotal: all, failedTruncated: true }));
    return reviewResultOf(answer, (body) => {
      const failed = body['failed'] as { id: string; error: string; status?: number; code?: string }[];
      const failedCount = typeof body['failedTotal'] === 'number' ? body['failedTotal'] : failed.length;
      const resolved = body['resolved'] as number;
      const head = `Resolved ${resolved} of ${resolved + failedCount} conflicts; ${failedCount} failed.`;
      const lines = failed.slice(0, TEXT_ROWS).map(f => `- ${said(f.id)}: ${said(f.error)}${f.status !== undefined ? ` (${f.status})` : ''}`);
      const more = failedCount > TEXT_ROWS ? [`...and ${failedCount - TEXT_ROWS} more failures${failed.length < failedCount ? ' (not all listed in structuredContent: `failedTruncated`)' : ' in structuredContent'}`] : [];
      return [head, ...lines, ...more].join('\n');
    });
  },
};

export const list_link_violationsTool: ToolHandler = {
  name: 'list_link_violations',
  description: 'List the link violations of every space you may read the data-quality queue of, newest first: documents a sync delivered that break strict linkage, each '
    + '`{ _id, spaceId, docId, docType, field, reason, peerInstanceId, detectedAt }`. The answer is `{ violations, returned, truncated }`; `truncated` says there are more '
    + 'than this page holds: read on with `skip` (past the `returned` rows you have). The page holds as many whole rows as fit the answer budget, so it can be shorter than a page of the web route. The text names the first rows; `structuredContent` carries the page.',
  mutating: false,
  inputSchema: (_s: ToolSchemas) => ({
    type: 'object',
    properties: { skip: { ...parameterOf(ListLinkViolationsParams, 'skip', `Rows to skip before the page, newest first (at most ${MAX_LINK_VIOLATION_SKIP}).`) } },
    required: [],
    additionalProperties: false,
  }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    const params: z.input<typeof ListLinkViolationsParams> = ctx.args['skip'] !== undefined ? { skip: ctx.args['skip'] as number } : {};
    // A page is as many whole rows as the MCP answer budget holds (up to 2000 otherwise); `returned` is the rows kept, and `skip` past them reads on.
    const answer = budgetedRows(ctx, await listLinkViolationsAct(callerOfToolCall(ctx), params), 'violations', (kept) => ({ returned: kept, truncated: true }));
    return reviewResultOf(answer, (body) => {
      const rows = body['violations'] as Record<string, unknown>[];
      const head = `Link violations: ${body['returned']} returned${body['truncated'] === true ? ' (more follow: skip past these)' : ''}.`;
      const shown = rows.slice(0, TEXT_ROWS).map(v => `- ${said(v['_id'])} in '${said(v['spaceId'])}': ${said(v['docType'])} ${said(v['docId'])}, ${said(v['field'])}: ${said(v['reason'])}`);
      const more = rows.length > TEXT_ROWS ? [`...and ${rows.length - TEXT_ROWS} more in structuredContent`] : [];
      return [head, ...shown, ...more].join('\n');
    });
  },
};

export const delete_link_violationTool: ToolHandler = {
  name: 'delete_link_violation',
  description: 'Dismiss one link violation by its `_id` (a `list_link_violations` row), in the first space where you hold `dataQuality: write`. It changes no record: a violation is the queue\'s own row. '
    + 'An id that does not exist, or lives only where you may read, is 404 "Link violation not found". Same as `DELETE /api/conflicts/link-violations/:id`.',
  mutating: true,
  inputSchema: (_s: ToolSchemas) => ({
    type: 'object',
    properties: { id: parameterOf(DeleteLinkViolationParams, 'id', 'The violation\'s `_id` (a `list_link_violations` row).') },
    required: ['id'],
    additionalProperties: false,
  }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    const answer = await deleteLinkViolationAct(callerOfToolCall(ctx), { id: ctx.args['id'] as string });
    // A `204` has no body: it says one row was dismissed, which is the structured answer beside the text.
    const dismissed: ReviewAnswer = answer.status < HTTP.BAD_REQUEST ? { status: answer.status, body: { dismissed: 1 } } : answer;
    return reviewResultOf(dismissed, () => `Dismissed link violation '${said(ctx.args['id'])}'.`);
  },
};

export const clear_link_violationsTool: ToolHandler = {
  name: 'clear_link_violations',
  description: 'Dismiss EVERY link violation of every space where you hold `dataQuality: write` (not a page: the whole queue of those spaces, as `list_link_violations` pages it). '
    + 'It changes no record. The answer is `{ dismissed }`, the number of rows removed. Same as `DELETE /api/conflicts/link-violations`.',
  mutating: true,
  inputSchema: (_s: ToolSchemas) => ({ type: 'object', properties: {}, required: [], additionalProperties: false }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    return reviewResultOf(await clearLinkViolationsAct(callerOfToolCall(ctx)), (body) => `Dismissed ${body['dismissed']} link violation(s).`);
  },
};
