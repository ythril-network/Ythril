/**
 * Network governance on MCP, slice 1 (`F-36`): read, create, update and leave a network — and add a space to one
 * (`F-38.3`).
 *
 * Each tool is a door onto `networks/network-acts.ts` and nothing more — the same act the REST route calls, so the
 * rights, the refusals, their wording and the body a caller receives cannot differ between the two. None carries
 * `admin`: who may act is decided by the rights matrix inside the act (the Networks column, or F-37's space
 * administration), exactly as on REST.
 */
import type { ToolHandler, ToolContext, ToolResult, ToolSchemas } from './types.js';
import { uuidSchema } from './shared.js';
import {
  readNetworkAct, createNetworkAct, updateNetworkAct, leaveNetworkAct, addNetworkSpaceAct, resolvePendingSpaceAct, type NetworkActResult,
} from '../../networks/network-acts.js';
import { MAX_VOTING_DEADLINE_HOURS } from '../../networks/round-state.js';
import { castVoteAct, listOpenVotesAct, syncHistoryAct, voteOutcomesAct, VOTE_OUTCOMES_DEFAULT_LIMIT, VOTE_OUTCOMES_MAX_LIMIT } from '../../networks/vote-acts.js';
import { changeNotesAct } from '../../sync/change-notes.js';
import { forkNetworkAct, inviteKeyAct } from '../../networks/network-acts.js';
import { MAX_SPACE_IDS } from '../../util/request-bounds.js';
import { rereadNetworkAct, REREAD_COST } from '../../networks/reread-act.js';
import { mfaStepUpRefusalFor } from '../../auth/mfa-asked.js';
import { ToolRefusal } from '../../util/errors.js';
import { toolErrorResult } from '../tool-error-text.js';

/** The caller an act sees: this connection's matrix, and the token id memberships are recorded against. */
export const callerOf = (ctx: ToolContext) => ({ ...(ctx.rights ? { rights: ctx.rights } : {}), ...(ctx.actor?.tokenId ? { id: ctx.actor.tokenId } : {}) });

/** An act's answer as a tool result: the status travels in the text, as on every other tool that mirrors a route. */
export function toResult(r: NetworkActResult, done: string): ToolResult {
  if ('error' in r) {
    // The refusal code rides in structuredContent, as it rides in the REST body (Q-133); the text is unchanged.
    const code = 'code' in r && r.code ? r.code : undefined;
    const deadline = 'deadline' in r && r.deadline ? r.deadline : undefined;
    const retryable = 'retryable' in r && r.retryable ? true : undefined;
    return {
      ...toolErrorResult(r.error, r.status),
      ...(code ? { structuredContent: { error: r.error, code, ...(deadline ? { deadline } : {}), ...(retryable ? { retryable } : {}) } } : {}),
    };
  }
  if (r.status === 204) return { content: [{ type: 'text' as const, text: done }], structuredContent: { ok: true } };
  return { content: [{ type: 'text' as const, text: JSON.stringify(r.body) }], structuredContent: r.body };
}

export const networkIdSchema = uuidSchema('The network\'s id — `networkId` on a `network_peers` row, `id` everywhere else, as in `/api/networks/:id`.');

export const network_getTool: ToolHandler = {
  name: 'network_get',
  description: 'Read one network: its type, the spaces it carries, its members with their sync state and version '
    + 'verdict, and its settings. Same answer as `GET /api/networks/:id`.\n\n'
    + 'A NETWORK YOU MAY NOT SEE IS "not found", never "forbidden" — a refusal would confirm it exists. You see a '
    + 'network with `networks: read` on EVERY space it carries, or by administering every one of them.\n\n'
    + 'ON A CLUB, `introductions` lists members a peer introduced that this instance is still connecting to, each '
    + 'with `lastError` when an attempt failed: every club member connects to every other, not only to whoever '
    + 'admitted it, so records keep flowing when the organiser is offline. Absent when nothing is pending.\n\n'
    + 'NO CREDENTIALS ARE EVER RETURNED: member token hashes, TLS overrides and the invite-key hash are stripped.',
  inputSchema: (_s: ToolSchemas) => ({
    type: 'object', properties: { id: networkIdSchema }, required: ['id'], additionalProperties: false,
  }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    return toResult(await readNetworkAct(callerOf(ctx), String(ctx.args['id'])), '');
  },
};

export const network_createTool: ToolHandler = {
  name: 'network_create',
  description: 'Create a network carrying one or more of your spaces. Same parameters, defaults and refusals as '
    + '`POST /api/networks`; the membership is recorded as yours, which is what later lets you leave it.\n\n'
    + 'WHO MAY: `networks: write` on EVERY space it carries, or administering every one of them; a space you are short '
    + 'on is named in the refusal. An instance admin always may.\n\n'
    + 'THE NETWORK STARTS EMPTY. Nobody joins until you generate an invite and another instance applies it.',
  mutating: true,
  inputSchema: (_s: ToolSchemas) => ({
    type: 'object',
    properties: {
      label: { type: 'string', minLength: 1, maxLength: 200, description: 'A display name, 1-200 characters. Peers see it too: it travels with the invite.' },
      type: { type: 'string', enum: ['closed', 'democratic', 'club', 'braintree', 'pubsub'],
        description: 'How joins and changes are governed: closed (unanimous), democratic (majority, any veto blocks), '
          + 'club (the proposer decides), braintree (every ancestor up to the root), pubsub (publisher pushes, anyone subscribes; only the publisher\'s cast decides a round).' },
      spaces: { type: 'array', items: { type: 'string', minLength: 1 }, minItems: 1, maxItems: MAX_SPACE_IDS, description: 'Local space ids it carries — each must exist, and you need the right on EVERY one, or the whole create is refused naming the short ones.' },
      votingDeadlineHours: { type: 'integer', minimum: 1, maximum: MAX_VOTING_DEADLINE_HOURS, default: 24, description: `Hours a vote round stays open (1-${MAX_VOTING_DEADLINE_HOURS}, default 24); a round nobody concludes by then fails.` },
      syncSchedule: { type: 'string', description: 'A cron expression, e.g. "*/15 * * * *". Omit for manual sync only. One the scheduler cannot run is refused.' },
      merkle: { type: 'boolean', description: 'Compare a Merkle root with each peer every cycle and warn on divergence.' },
      requireSignedVotes: { type: 'boolean', description: 'Refuse any unsigned governance vote. Turn it on only once every member has synced once, or their votes are refused.' },
      myParentInstanceId: { type: 'string', description: 'braintree only: this instance\'s parent in the tree; omit to be the root.' },
      id: uuidSchema('A pre-chosen UUID for the network, for registering the same network on several instances; one already in use is refused (409).'),
    },
    required: ['label', 'type', 'spaces'],
    additionalProperties: false,
  }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    return toResult(createNetworkAct(callerOf(ctx), ctx.args), '');
  },
};

export const network_updateTool: ToolHandler = {
  name: 'network_update',
  description: 'Change a network\'s label, sync schedule or signed-vote mode. Same parameters and refusals as '
    + '`PATCH /api/networks/:id`. Only the fields you send change.\n\n'
    + 'WHO MAY: `networks: admin` on EVERY space the network carries — its settings are shared by all of them.',
  mutating: true,
  inputSchema: (_s: ToolSchemas) => ({
    type: 'object',
    properties: {
      id: networkIdSchema,
      label: { type: 'string', minLength: 1, maxLength: 200, description: 'A new display name, 1-200 characters; omit it to keep the current one.' },
      syncSchedule: { type: 'string', description: 'A cron expression; an empty string turns scheduled sync off. One the scheduler cannot run is refused.' },
      requireSignedVotes: { type: 'boolean', description: 'Refuse any unsigned governance vote. Turn it on only once every member has synced once, or their votes are refused.' },
    },
    required: ['id'],
    additionalProperties: false,
  }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    const { id, ...body } = ctx.args;
    const r = updateNetworkAct(callerOf(ctx), String(id), body);
    if (r.audit) ctx.recordChanges?.(r.audit.before, r.audit.after);  // Q-50: the entry PATCH writes
    return toResult(r, '');
  },
};

export const network_add_spaceTool: ToolHandler = {
  name: 'network_add_space',
  description: 'Add one of your spaces to a network. Same parameters and refusals as '
    + '`POST /api/networks/:id/spaces`. The members\' tokens reach it at once, and the instances below learn it on '
    + 'their next sync — a subscriber creates the space if it has none, and merges into it if it has.\n\n'
    + 'WHO DECIDES: the publisher of a pub/sub network and the root of a braintree add it at once; so does a club\'s '
    + 'organiser, whose own yes carries the vote. On a closed or democratic network it opens a vote and answers '
    + '`status: "vote_pending"` with the round as the vote list shows it (`round`, and `rounds` as every opening door answers); '
    + 'the space is added when the vote passes. A member that already has a '
    + 'space of that name keeps it out of the network unless it voted yes.\n\n'
    + 'WHO MAY: sharing the space (`networks: write` on it, or administering it) AND `networks: admin` on, or '
    + 'administering, every space the network already carries.',
  mutating: true,
  inputSchema: (_s: ToolSchemas) => ({
    type: 'object',
    properties: {
      id: networkIdSchema,
      spaceId: { type: 'string', minLength: 1, description: 'The local id of the space to add. It must exist on this instance and not be carried already (409).' },
    },
    required: ['id', 'spaceId'],
    additionalProperties: false,
  }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    const { id, ...body } = ctx.args;
    const r = await addNetworkSpaceAct(callerOf(ctx), String(id), body);
    if (r.audit) ctx.recordChanges?.(r.audit.before, r.audit.after);  // Q-50: the entry the route writes
    return toResult(r, '');
  },
};

export const network_pending_spaceTool: ToolHandler = {
  name: 'network_pending_space',
  description: 'Accept or dismiss a space the network proposed (an upstream announced it, or a passed round carried '
    + 'it) that this instance did not adopt on its own. Same '
    + 'parameters and refusals as `POST /api/networks/:id/pending-spaces`. `network_get` lists the pending spaces, '
    + 'each with why it waits.\n\n'
    + 'WHY A SPACE WAITS: an upstream\'s announcement is a proposal. A space is added on its own only when the token '
    + 'that joined the network could have joined it; a local space that already has the id, a joiner that lacked the '
    + 'right or has expired, and a network with no recorded joiner all wait here.\n\n'
    + 'WHO MAY: accepting runs the join rule over YOUR token — an existing local space needs `networks: write` on it '
    + 'or administering it, a new one needs `createSpaces`. `mapTo` carries the network\'s space under a different '
    + 'local id. Dismissing needs `networks: admin` on every space the network carries, and is remembered '
    + '(`dismissedSpaces`): the network does not propose that space again, and it can still be accepted by its id.',
  mutating: true,
  inputSchema: (_s: ToolSchemas) => ({
    type: 'object',
    properties: {
      id: networkIdSchema,
      spaceId: { type: 'string', minLength: 1, description: 'The network\'s id for the pending space, as `network_get` lists it (404 when nothing is pending under it).' },
      action: { type: 'string', enum: ['accept', 'dismiss'], description: '`accept` adds it to the network here (creating the local space if it has none); `dismiss` records the answer, so the network does not propose it again.' },
      mapTo: { type: 'string', pattern: '^[a-z0-9-]{1,40}$', description: 'Accept only: the local space id to carry it under, when it should not use the network\'s id. An existing local space is joined to the network.' },
    },
    required: ['id', 'spaceId', 'action'],
    additionalProperties: false,
  }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    const { id, ...body } = ctx.args;
    const r = await resolvePendingSpaceAct(callerOf(ctx), String(id), body);
    if (r.audit) ctx.recordChanges?.(r.audit.before, r.audit.after);  // Q-50: the entry the route writes
    return toResult(r, '');
  },
};

export const network_leaveTool: ToolHandler = {
  name: 'network_leave',
  description: 'Leave a network: its peers are told, it is removed from this instance, and a peer that now shares no '
    + 'network with this instance loses its credentials. Same as `DELETE /api/networks/:id`. The local data is not '
    + 'touched.\n\n'
    + 'WHO MAY: a membership you established at `networks: write`; anyone\'s, or one with no recorded establisher, at '
    + '`networks: admin` — on every space the network carries.\n\n'
    + 'A reply listing `warnings` means the network was left and those peers could not be told.',
  mutating: true,
  inputSchema: (_s: ToolSchemas) => ({
    type: 'object', properties: { id: networkIdSchema }, required: ['id'], additionalProperties: false,
  }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    return toResult(await leaveNetworkAct(callerOf(ctx), String(ctx.args['id'])), 'Left the network.');
  },
};

// ── F-36 slice 2: votes and sync history. Instance-admin, like their routes: they act on the network as a whole. ──

export const network_votesTool: ToolHandler = {
  name: 'network_votes',
  description: 'List the vote rounds open on a network: joins, removals, space deletions and wipes, space '
    + 'additions and meta changes, each with its deadline and the casts so far. Same answer as '
    + '`GET /api/networks/:id/votes`. Requires instance-admin rights.\n\n'
    + 'A ROUND IS HOW A NETWORK APPROVES A CHANGE. Cast on one with `network_vote`. A round past its deadline is never '
    + 'listed as open, and a round nobody concluded by its deadline failed: how it ended is `network_vote_outcomes`. '
    + 'A schema change is listed with a `summary` saying what it would change, not the proposal itself.\n\n'
    + 'A SCHEMA CHANGE MAY ALSO REWRITE RECORDS. When its proposer chose conversion steps, its row carries them as `convertRecords`: '
    + 'a yes on that round is also a yes to rewriting the stored records of the named types on every member that applies the steps '
    + '(a member that cannot verify the proposer\'s signature over them takes the schema without them). Read the steps before you vote.',
  admin: true,
  inputSchema: (_s: ToolSchemas) => ({
    type: 'object', properties: { id: networkIdSchema }, required: ['id'], additionalProperties: false,
  }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    return toResult(listOpenVotesAct(String(ctx.args['id'])), '');
  },
};

export const network_voteTool: ToolHandler = {
  name: 'network_vote',
  description: 'Cast this instance\'s vote on an open round — `yes` or `veto` — signed with the instance key. Same '
    + 'parameters and answer as `POST /api/networks/:id/votes/:roundId`: `{ concluded, round }`. Requires '
    + 'instance-admin rights.\n\n'
    + 'A CAST CAN CONCLUDE THE ROUND, and a concluded round takes effect here at once: a passed join admits the '
    + 'member, a passed removal ejects one, a passed space deletion or wipe empties the space on this instance, a '
    + 'passed space addition adds it. A single veto stops a deletion or wipe. Voting again replaces your earlier cast. On '
    + 'a pub/sub network only the publisher\'s cast counts: a subscriber\'s yes or veto decides nothing.\n\n'
    + 'A CAST ON A ROUND PAST ITS DEADLINE IS REFUSED (409, code `round_expired`) naming the deadline, and nothing is '
    + 'recorded; a round already concluded, or one that does not exist, is a 404.',
  admin: true,
  mutating: true,
  inputSchema: (_s: ToolSchemas) => ({
    type: 'object',
    properties: {
      id: networkIdSchema,
      roundId: uuidSchema('The round to vote on — `roundId` from `network_votes`. A round already concluded is refused (404), and one past its deadline is refused (409) naming the deadline.'),
      vote: { type: 'string', enum: ['yes', 'veto'], description: 'Your vote: `yes` carries the change as the network type decides, `veto` stops it.' },
    },
    required: ['id', 'roundId', 'vote'],
    additionalProperties: false,
  }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    const { id, roundId, ...body } = ctx.args;
    return toResult(castVoteAct(String(id), String(roundId), body), '');
  },
};

export const network_vote_outcomesTool: ToolHandler = {
  name: 'network_vote_outcomes',
  description: 'Read how this instance\'s vote rounds on a network ended, newest first: each entry says which kind of '
    + 'round it was, what it was about, when it opened, was to close and did conclude, whether it passed, was vetoed or '
    + 'expired, and the yes count, veto count and eligible voters it ended with. Same answer as '
    + '`GET /api/networks/:id/vote-outcomes`: `{ outcomes, total }`. Requires instance-admin rights.\n\n'
    + 'THE LOG IS THIS INSTANCE\'S OWN READING, the newest 50 per network, and it decides nothing: an outcome you do not '
    + 'recognise means the change did not take effect. `total` is the whole log, so a page shorter than `limit` with a '
    + 'larger `total` is a page that was cut, not a log that ended. Rounds still open are `network_votes`.',
  admin: true,
  inputSchema: (_s: ToolSchemas) => ({
    type: 'object',
    properties: {
      id: networkIdSchema,
      limit: { type: 'integer', minimum: 1, maximum: VOTE_OUTCOMES_MAX_LIMIT, default: VOTE_OUTCOMES_DEFAULT_LIMIT, description: `How many outcomes to return, newest first: 1-${VOTE_OUTCOMES_MAX_LIMIT}, default ${VOTE_OUTCOMES_DEFAULT_LIMIT}.` },
    },
    required: ['id'],
    additionalProperties: false,
  }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    return toResult(voteOutcomesAct(String(ctx.args['id']), ctx.args['limit']), '');
  },
};

export const network_sync_historyTool: ToolHandler = {
  name: 'network_sync_history',
  description: 'Read a network\'s recent sync cycles, newest first: when each ran, whether it succeeded, how many '
    + 'records moved each way, and what stopped. Same answer as `GET /api/networks/:id/sync-history`. Requires '
    + 'instance-admin rights.\n\n'
    + 'A CYCLE THAT FAILED says which space and direction did not complete; a network that fails every cycle is not '
    + 'syncing at all. `declined` lists each space a member did not take, with the reason per member (`not-carried`: it has no '
    + 'such space; `waiting`: its operator has not accepted it yet), and `held` each space not exchanged for now.\n\n'
    + 'A cycle whose pulled records carried something the receiving space\'s schema does not accept (an undeclared property key, a '
    + 'value of the wrong type — only in a space whose validationMode is `warn` or `strict`) has `schemaViolations`: per space, how '
    + 'many documents were stored carrying it that the copy they replaced did not, and the field names most of them carried with '
    + 'how many each. Names and counts only; the records are stored as sent, never refused.',
  admin: true,
  inputSchema: (_s: ToolSchemas) => ({
    type: 'object',
    properties: {
      id: networkIdSchema,
      limit: { type: 'integer', minimum: 1, maximum: 100, default: 20, description: 'How many cycles to return, newest first: 1-100, default 20.' },
    },
    required: ['id'],
    additionalProperties: false,
  }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    return toResult(await syncHistoryAct(String(ctx.args['id']), ctx.args['limit']), '');
  },
};

export const network_rereadTool: ToolHandler = {
  name: 'network_reread',
  description: 'Instance admin: re-read a network from its members, in full. Same parameters and refusals as `POST /api/networks/:id/reread`. It marks each space asked '
    + '(default: every space the network carries) as owed a re-read from every member; the sync engine then forgets this network\'s receive and push marks for ONE space '
    + 'per member per cycle and reads and sends that space again from the start, skipping every copy held by version. It moves nothing itself.\n\n'
    + 'WHEN: a record was shadowed under 5.6 (below an author-guarded mark the reader never saw) and the first 6.0 carry kept it so: this is the one recovery. '
    + `THE COST (D-20): ${REREAD_COST}. Progress is \`rereadOwed\` on \`network_get\` (state \`owed\` or \`catching\`); a space that is catching counts its cycles `
    + '`partial`, never a member failure.\n\n'
    + 'NEEDS THE SECOND FACTOR where the instance asks one for the token: this door has no place for a code, so it then answers that it needs MFA step-up and to use the web '
    + 'UI (Settings > Networks), as `view_copy` does. REST asks for the code.',
  admin: true,
  mutating: true,
  inputSchema: (_s: ToolSchemas) => ({
    type: 'object',
    properties: {
      id: networkIdSchema,
      confirm: { type: 'boolean', const: true, description: 'Must be true: the re-read can bring back records peers deleted and have since forgotten.' },
      spaces: { type: 'array', items: { type: 'string', minLength: 1 }, minItems: 1, maxItems: MAX_SPACE_IDS, description: 'Local ids of the network\'s spaces to re-read; omit it for every space the network carries. A space the network does not carry is refused.' },
    },
    required: ['id', 'confirm'],
    additionalProperties: false,
  }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    // The second factor, answered honestly: MCP has no channel for a code, so a caller who would need one on REST is told to use the web UI. The same rule as REST's
    // (`mfaRequiredFor`), the personal-view copy's precedent (`mcp/tools/views.ts`), not a third divergence.
    const stepUp = mfaStepUpRefusalFor(ctx.callerRecord, 'Re-reading a network', { page: 'Settings > Networks' });
    if (stepUp) throw new ToolRefusal(403, stepUp);
    const { id, ...body } = ctx.args;
    return toResult(rereadNetworkAct(callerOf(ctx), String(id), body), '');
  },
};

export const network_change_notesTool: ToolHandler = {
  name: 'network_change_notes',
  description: 'Read a network\'s change notes, newest first (F-42). A change note is markdown that travels with a '
    + 'DOWNWARD sync — a pub/sub publisher to its subscribers, a braintree node to its children — written by whoever '
    + 'triggered that sync (`network_sync` with `note`), or drafted by the network itself for a structural change '
    + '(`generated: true`). Same answer as `GET /api/networks/:id/change-notes`. Requires instance-admin rights.\n\n'
    + '`direction` `in` (the default) lists what arrived here, each with `from` (the sending instance), `receivedAt` '
    + 'and the local `spaces` it concerns (empty = the whole network). `out` lists what was written here, and '
    + '`pendingFor` names the members it has not reached yet. Each arrival also fires the `change_note.received` '
    + 'webhook, per space.',
  admin: true,
  inputSchema: (_s: ToolSchemas) => ({
    type: 'object',
    properties: {
      id: networkIdSchema,
      direction: { type: 'string', enum: ['in', 'out'], default: 'in', description: '`in`: notes that arrived here (default). `out`: notes written here.' },
      limit: { type: 'integer', minimum: 1, maximum: 200, default: 50, description: 'How many notes, newest first: 1-200, default 50.' },
    },
    required: ['id'],
    additionalProperties: false,
  }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    return toResult(await changeNotesAct(String(ctx.args['id']), ctx.args['direction'], ctx.args['limit']), '');
  },
};

// ── F-36 slice 3: an invite key and a fork. ──────────────────────────────────────────────────────────────────

export const network_inviteTool: ToolHandler = {
  name: 'network_invite',
  description: 'Mint a fresh invite key for a network. Same answer as `POST /api/networks/:id/invite`: '
    + '`{ inviteKey, networkId, reusable, note }`. On a pub/sub network the key is reusable and safe to publish; on '
    + 'every other type it is single-use and shown only this once. Minting a new key revokes the previous one.\n\n'
    + 'WHO MAY: instance admin, or a token that administers EVERY space the network carries. A network you may not see '
    + 'is "not found".',
  mutating: true,
  inputSchema: (_s: ToolSchemas) => ({
    type: 'object', properties: { id: networkIdSchema }, required: ['id'], additionalProperties: false,
  }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    return toResult(await inviteKeyAct(callerOf(ctx), String(ctx.args['id'])), '');
  },
};

export const network_forkTool: ToolHandler = {
  name: 'network_fork',
  description: 'Found a new network from an existing one — or from one this instance was ejected from, naming the '
    + 'spaces — with no members yet. Same parameters and answer as `POST /api/networks/:id/fork`. Requires '
    + 'instance-admin rights.\n\n'
    + 'THE FORK STARTS EMPTY: invite members into it as into any new network.',
  admin: true,
  mutating: true,
  inputSchema: (_s: ToolSchemas) => ({
    type: 'object',
    properties: {
      id: networkIdSchema,
      label: { type: 'string', minLength: 1, maxLength: 200, description: 'A display name for the new network, 1-200 characters.' },
      type: { type: 'string', enum: ['closed', 'club'], default: 'closed', description: 'The new network\'s governance: closed (unanimous) or club (the proposer decides). Default closed.' },
      votingDeadlineHours: { type: 'integer', minimum: 1, maximum: MAX_VOTING_DEADLINE_HOURS, description: `Hours a vote stays open, 1-${MAX_VOTING_DEADLINE_HOURS}; omitted, the source network's value, or 24.` },
      spaces: { type: 'array', items: { type: 'string', minLength: 1 }, maxItems: MAX_SPACE_IDS, description: 'Local space ids it carries; omitted, the source network\'s. Required when the source is no longer here.' },
    },
    required: ['id', 'label'],
    additionalProperties: false,
  }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    const { id, ...body } = ctx.args;
    return toResult(forkNetworkAct(String(id), body), '');
  },
};
