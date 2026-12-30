/**
 * The network acts — read, create, update, add a space, leave — once, for both doors (`F-36`).
 *
 * ## Why this exists
 *
 * These were REST route handlers and nothing else, so governing a network was REST-only: `mcp/parity.ts` declared
 * every network act as a gap, and the project rule says such a row is a regression, not a plan. Writing MCP tools
 * that re-implemented the handlers would have made the other defect this repo produces most — one rule, two
 * implementations, the weaker one winning silently. So the decisions live here, each act returns a status and a
 * body, and each door only translates: REST to `res.status().json()`, MCP to a tool result.
 *
 * ## What each act guarantees, whichever door called it
 *
 * - A network the caller may not see is a `404`, never a `403` — a refusal would confirm it exists.
 * - The rights are the ones in `auth/network-rights.ts`, never re-derived here.
 * - The body a caller receives is built by `networkView`, so no door can hand out a token hash, a peer's TLS
 *   override or an invite-key hash. That strip used to be written three times in `crud.ts`.
 */
import { v4 as uuidv4 } from 'uuid';
import { z } from 'zod';
import {
  networkAddSpaceRefusal, networkCreateRefusal, networkInviteRefusal, networkJoinRefusal, networkLeaveRefusal, networkSettingsRefusal, visibleNetworks,
} from '../auth/network-rights.js';
import { randomBytes } from 'node:crypto';
import bcrypt from 'bcrypt';
import { BCRYPT_ROUNDS } from '../api/networks/_shared.js';
import { recordOrigin } from '../auth/network-membership.js';
import { revokePeerCredentialsIfOrphaned } from '../auth/tokens.js';
import { getConfig, saveConfig } from '../config/loader.js';
import type { Config, NetworkConfig, SpaceMeta } from '../config/types.js';
import { replicatedMetaOf } from '../sync/replicated-meta.js';
import { queueGeneratedNote } from '../sync/change-notes.js';
import { holdInBackground } from '../util/background-work.js';
import { syncScheduleRefusal } from '../sync/schedule.js';
import { scheduleSyncForNetwork } from '../sync/scheduler.js';
import { MIN_PEER_VERSION, peerFloorRefusal } from '../sync/peer-floor.js';
import { log, peerText, refusalOfParse, NAME_QUOTED } from '../util/log.js';
import { announceOwnDeparture } from './roster.js';
import { networkRole } from './network-role.js';
import { introductionView } from './member-introductions.js';
import { addSpacesToNetwork } from './network-spaces.js';
import { localToRemote, remoteToLocal, spaceNameInUseRefusal, reverseSpaceMap, recordSpaceAlias } from '../sync/space-map.js';
import { roundIsOpen, MAX_VOTING_DEADLINE_HOURS } from './round-state.js';
import { roundAnswer, roundForOperator } from './vote-acts.js';
import { proposeRound } from './propose-round.js';
import { sendNotice } from './notify-members.js';
import { ownYesCarries } from './round-forecast.js';
import { isInstanceAdmin } from '../auth/instance-admin.js';
import { actEntryView, spaceActsOfNetwork } from '../spaces/space-act-runner.js';
import type { NetworkRefusalCode } from './refusal-codes.js';
import type { SpaceWriteClosedCode } from '../config/types-space-acts.js';
import { MAX_SPACE_IDS } from '../util/request-bounds.js';
import { memberView } from './member-view.js';
import { SAY_ONCE_WINDOW_MS, warnOnce } from '../util/warn-once.js';
import { rereadOwedOf } from '../sync/full-reread.js';
import { spaceRecordCount } from '../spaces/record-count.js';
import { askerOwnerKey, RESERVED_SPACE_ID_STATUS, unknownSpaceAnswer } from '../spaces/unknown-space.js';
import type { SPACE_STILL_BEING_REMOVED } from '../spaces/search-index-drops-in-flight.js';

type Caller = Parameters<typeof visibleNetworks>[0] & { id?: string };

/**
 * The one existence answer (`unknownSpaceAnswer`) for the first of `ids` this instance does not serve, in an act's shape, or `null`: a
 * body names its spaces, so a retired proxy id answers 410 `space_retired` here as on every path route, and an unknown id the words every
 * door uses. `caller` is `null` for an act no token asks (a fork).
 */
function unknownSpaceRefusal(caller: Caller | null, ids: readonly string[]): NetworkActResult | null {
  const owner = caller && caller.id ? askerOwnerKey(caller) : null;
  for (const id of ids) {
    const a = unknownSpaceAnswer(owner, id);
    if (a) return { status: a.status, error: a.body.error, ...(a.body.code === 'space_retired' ? { code: 'space_retired' as const } : {}) };
  }
  return null;
}

/** What an act answers: the HTTP status IS the contract, so both doors carry it. */
export type NetworkActResult =
  | { status: 200 | 201 | 202; body: Record<string, unknown> }
  | { status: 204; body?: undefined }
  /**
   * `code`, when present, is the machine name of the refusal a client translates by (`NETWORK_REFUSAL_CODES`). It
   * is additive: the sentence in `error` is unchanged, and both doors carry it — REST in the body, MCP in its
   * structured content. `deadline` rides with `round_expired` alone: when the round's voting closed, as the round carries it.
   */
  | { status: 400 | 403 | 404 | 409 | 410 | 500 | 502; error: string; code?: NetworkRefusalCode | SpaceWriteClosedCode | 'space_retired'; deadline?: string }
  /** A space rename into an id whose deleted space's search-index drop is still running (`space_still_being_removed`): retryable; REST sends `Retry-After`, MCP `retryable` beside the code. */
  | { status: 503; error: string; code: typeof SPACE_STILL_BEING_REMOVED; retryable: true; retryAfterSeconds: number }
  /**
   * What ANOTHER instance answered, relayed as it came: a join's apply or finalize refused by the inviter. REST
   * sends `upstream` verbatim, as it always has; MCP reads `error` — the inviter's own sentence when it gave one.
   */
  | { status: number; error: string; upstream: unknown };

export const CreateNetworkBody = z.object({
  id: z.string().uuid().optional(),  // optional pre-specified ID for cross-instance registration
  label: z.string().min(1).max(200),
  type: z.enum(['closed', 'democratic', 'club', 'braintree', 'pubsub']),
  spaces: z.array(z.string().min(1)).min(1).max(MAX_SPACE_IDS),
  votingDeadlineHours: z.number().int().min(1).max(MAX_VOTING_DEADLINE_HOURS).default(24),
  syncSchedule: z.string().optional(),
  merkle: z.boolean().optional(),
  requireSignedVotes: z.boolean().optional(),  // strict mode: reject unsigned governance votes
  myParentInstanceId: z.string().optional(),  // braintree: this instance's parent in the tree (omit → root)
});

export const UpdateNetworkBody = z.object({
  syncSchedule: z.string().optional(),
  label: z.string().min(1).max(200).optional(),
  requireSignedVotes: z.boolean().optional(),
});

/** A network as any caller may see it: no credential of any kind, and each member's version verdict. */
export function networkView(net: NetworkConfig): Record<string, unknown> {
  // `pendingRounds` and `roundOutcomes` are read where they belong (`GET /votes`, `GET /vote-outcomes`): a join round carries the
  // hash of an invite key still in use and its candidate's credential record, and a body that says it hands out no credential
  // cannot also hand out the rounds.
  const { inviteKeyHash: _ikh, introductions, pendingRounds: _rounds, roundOutcomes: _outcomes, ...rest } = net;
  // What this instance is in the network, and who that role acts on (F-38.1), by instance id into `members`.
  const role = networkRole(net);
  const myRole = {
    role: role.role,
    members: role.members.map(m => m.instanceId),
    ...(role.publisher ? { publisher: role.publisher.instanceId } : {}),
    ...(role.pathToRoot ? { pathToRoot: role.pathToRoot.map(m => m.instanceId) } : {}),
    ...(role.subtree ? { subtree: role.subtree.map(m => m.instanceId) } : {}),
  };
  return {
    ...rest,
    myRole,
    // Built by ADDITION (`networks/member-view.ts`): the marks this instance keeps about a peer (the positions it has read and sent, the frozen 5.6 ones, the
    // re-read cursors and state) are its own bookkeeping, not network state, and a key nobody listed is not shown.
    members: net.members.map(m => ({
      ...memberView(m, 'admin'),
      belowFloor: peerFloorRefusal(m.version, m.versionCheckedAt),
      minPeerVersion: MIN_PEER_VERSION,
    })),
    // Q-135: club members a peer introduced and this instance has not paired with yet, each with why if it failed.
    ...(introductions?.length ? { introductions: introductions.map(introductionView) } : {}),
  };
}

const notFound = { status: 404 as const, error: 'Network not found' };

/**
 * A network as the read doors answer it — `GET /api/networks[/:id]` and MCP `network_get` call this one function, so the doors stay one
 * (design v5 §2.6, W17, X14). `networkView`, plus `ownYesCarries` (would this instance's own yes alone pass a deletion or wipe it proposes
 * here — the client says "acts now" or "opens a vote" from it), plus, for an INSTANCE ADMINISTRATOR only, `owedSpaceActs`: the deletions
 * and wipes this instance still has to carry out for the network, with their retry clock. Every pointer a refusal or a `queued` answer
 * gives leads here. A token that may only read the network sees no such field at all — an instance's debts are not the network's state.
 *
 * The same administrator also reads `rereadOwed` (the operator's full re-reads this instance still has to run, one `{ instanceId, space, state }` per member and space, `state`
 * `owed` or `catching`; always present, empty when none) and `spaceRecordCounts` (the records each of the network's spaces holds, an estimate from the collections'
 * metadata): what the member row and the re-read dialog's duration estimate are drawn from (`sync/full-reread.ts`, `spaces/record-count.ts`; decisions 39, 42, 64).
 */
export async function networkAnswer(net: NetworkConfig, caller: Caller, cfg: Config = getConfig()): Promise<Record<string, unknown>> {
  const view = networkView(net);
  view['ownYesCarries'] = ownYesCarries(net, cfg);
  if (!isInstanceAdmin(caller)) return view;
  view['owedSpaceActs'] = spaceActsOfNetwork(cfg, net.id)
    .map(e => ({
      entryId: e.id, localSpaceId: e.localId,
      ...(net.spaces.includes(e.localId) ? { networkSpaceId: localToRemote(net, e.localId) } : {}),
      rounds: e.rounds.filter(r => r.networkId === net.id).map(r => ({ roundId: r.roundId })),
      ...actEntryView(e),
    }));
  view['rereadOwed'] = rereadOwedOf(net);
  view['spaceRecordCounts'] = await recordCountsOf(net.spaces);
  return view;
}

const countFailedOnce = warnOnce<string>({ max: 1_000, every: SAY_ONCE_WINDOW_MS });

/**
 * The estimated record count of each space, for the admin view. A space whose count could not be read is LEFT OUT, not answered as 0: the view is read for much more than
 * this and must not fail with the store, and a client that finds no count for a space says so rather than estimating from nothing. Said once per window.
 */
async function recordCountsOf(spaces: readonly string[]): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  await Promise.all(spaces.map(async (id) => {
    try { counts[id] = await spaceRecordCount(id); }
    catch (err) { countFailedOnce(id, () => log.warn(`Network view: the record count of space '${peerText(id)}' could not be read (${peerText(err)}); it is left out of spaceRecordCounts.`)); }
  }));
  return counts;
}

/** One network the caller may see. */
export async function readNetworkAct(caller: Caller, id: string): Promise<NetworkActResult> {
  const net = visibleNetworks(caller, getConfig().networks).find(n => n.id === id);
  return net ? { status: 200, body: await networkAnswer(net, caller) } : notFound;
}

/** Create a network carrying `spaces`; the membership is recorded as the caller's. */
export function createNetworkAct(caller: Caller, input: unknown): NetworkActResult {
  const parsed = CreateNetworkBody.safeParse(input);
  if (!parsed.success) return { status: 400, error: refusalOfParse(parsed.error).error };
  const { id: presetId, label, type, spaces, votingDeadlineHours, syncSchedule, merkle, requireSignedVotes, myParentInstanceId } = parsed.data;
  const cfg = getConfig();

  // A schedule the scheduler cannot run is refused rather than stored, where it would sit on manual sync forever.
  const scheduleRefusal = syncScheduleRefusal(syncSchedule);
  if (scheduleRefusal) return { status: 400, error: scheduleRefusal };
  const unknownSpace = unknownSpaceRefusal(caller, spaces);
  if (unknownSpace) return unknownSpace;
  const refusal = networkCreateRefusal(caller, spaces);
  if (refusal) return { status: 403, error: refusal };
  if (presetId && cfg.networks.some(n => n.id === presetId)) return { status: 409, error: 'Network with this ID already exists' };

  const network: NetworkConfig = {
    id: presetId ?? uuidv4(),
    label,
    type,
    spaces,
    votingDeadlineHours,
    syncSchedule,
    merkle,
    ...(requireSignedVotes ? { requireSignedVotes: true } : {}),
    myParentInstanceId: type === 'braintree' ? myParentInstanceId : undefined,
    members: [],
    pendingRounds: [],
    createdAt: new Date().toISOString(),
    origin: 'created',
    // Who established each membership, so the leave rule can tell a token's own from another's. Recorded for an
    // instance admin too: the record is about the membership, not about whether its maker needed permission.
    ...(caller.id ? { spaceOrigins: spaces.reduce<Record<string, string>>((o, s) => recordOrigin(o, s, caller.id!), {}) } : {}),
    // And who established the network here (S-9): the authority for what a later announcement may add, exactly as
    // for a network this instance joined.
    ...(caller.id ? { joinedBy: caller.id } : {}),
  };
  cfg.networks.push(network);
  saveConfig(cfg);
  // Inside the request, as the update and the join do it: an arm that lands after the answer can land after the process stopped its schedulers.
  scheduleSyncForNetwork(network.id, network.syncSchedule);
  log.info(`Created network '${peerText(label)}' (${type}) id=${peerText(network.id)}`);
  return { status: 201, body: networkView(network) };
}

/**
 * Change a network's label, schedule or signed-vote mode. `before`/`after` are the three fields it can change, for
 * the audit trail; the record also holds credentials, so nothing wider is ever handed to it.
 */
export function updateNetworkAct(caller: Caller, id: string, input: unknown): NetworkActResult & {
  audit?: { before: Record<string, unknown>; after: Record<string, unknown> };
} {
  const parsed = UpdateNetworkBody.safeParse(input);
  if (!parsed.success) return { status: 400, error: refusalOfParse(parsed.error).error };
  // Before the lookup: a schedule the scheduler cannot run is a bad request whichever network it names.
  const scheduleRefusal = syncScheduleRefusal(parsed.data.syncSchedule);
  if (scheduleRefusal) return { status: 400, error: scheduleRefusal };

  const cfg = getConfig();
  const net = visibleNetworks(caller, cfg.networks).find(n => n.id === id);
  if (!net) return notFound;
  const settingsRefusal = networkSettingsRefusal(caller, net);
  if (settingsRefusal) return { status: 403, error: settingsRefusal };

  const before = { label: net.label, syncSchedule: net.syncSchedule, requireSignedVotes: net.requireSignedVotes };
  if (parsed.data.syncSchedule !== undefined) {
    // `''` is stored, not dropped: manual chosen is a setting, and `undefined` means never stated, which the boot
    // rule gives the join default (`defaultUnstatedJoinedSchedules`).
    net.syncSchedule = parsed.data.syncSchedule.trim();
    // Inside the request, not behind a detached import: an arm that lands after the request answered can land after the
    // process stopped its schedulers, and a task armed then holds it open (`Q-474`, `join-remote-act.ts` arms the same way).
    scheduleSyncForNetwork(net.id, net.syncSchedule);
  }
  if (parsed.data.label) net.label = parsed.data.label;
  if (parsed.data.requireSignedVotes !== undefined) net.requireSignedVotes = parsed.data.requireSignedVotes;
  saveConfig(cfg);
  log.info(`Updated network ${peerText(net.id)}`);
  return {
    status: 200,
    body: networkView(net),
    audit: { before, after: { label: net.label, syncSchedule: net.syncSchedule, requireSignedVotes: net.requireSignedVotes } },
  };
}

export const AddNetworkSpaceBody = z.object({ spaceId: z.string().min(1) });

/**
 * Who adds a space to each network type (`F-38.3`, `F-38.4`). pub/sub and braintree have one governing position and
 * an upstream to announce through, so that position adds directly. The other three share every space both ways, so
 * the addition is a `space_addition` round the network's own rule decides: on a club the organiser's yes carries it,
 * on a closed network every member's, on a democratic one a majority with no veto.
 */
const ADD_SPACE_POSITION: Record<NetworkConfig['type'], { direct: boolean; position: string | null }> = {
  pubsub: { direct: true, position: 'publisher' },
  braintree: { direct: true, position: 'root' },
  club: { direct: false, position: 'organiser' },
  closed: { direct: false, position: null },
  democratic: { direct: false, position: null },
};

/**
 * Add one of this instance's spaces to a network (`F-38.3`, `F-38.4`). Answers `200` with the network when the space
 * is carried now, or `202` with the open round when the network still has to agree. The members' tokens are widened
 * here when it is carried; the other members add it from the announcement or from the passed round
 * (`networks/network-spaces.ts`). `audit` carries the space list before and after.
 */
export async function addNetworkSpaceAct(caller: Caller, id: string, input: unknown): Promise<NetworkActResult & {
  audit?: { before: Record<string, unknown>; after: Record<string, unknown> };
}> {
  const parsed = AddNetworkSpaceBody.safeParse(input);
  if (!parsed.success) return { status: 400, error: refusalOfParse(parsed.error).error };
  const { spaceId } = parsed.data;
  const cfg = getConfig();
  const net = visibleNetworks(caller, cfg.networks).find(n => n.id === id);
  if (!net) return notFound;
  const refusal = networkAddSpaceRefusal(caller, net, spaceId);
  if (refusal) return { status: 403, error: refusal };

  const rule = ADD_SPACE_POSITION[net.type];
  if (rule.position && networkRole(net).role !== rule.position) {
    return { status: 409, error: `Only the ${rule.position} of a ${net.type} network adds a space to it, and this instance is not the ${rule.position}.` };
  }
  const unknownSpace = unknownSpaceRefusal(caller, [spaceId]);
  if (unknownSpace) return unknownSpace;
  if (net.spaces.includes(spaceId)) return { status: 409, error: `The network already carries '${spaceId}'.` };
  // Q-133: after a rename the network still calls the renamed space by its old name. A new space under that name
  // would be announced twice and every peer request for it sent to the renamed one — it would never reach anybody.
  const inUse = spaceNameInUseRefusal([net], spaceId);
  if (inUse) return { status: 409, error: inUse, code: 'space_name_in_use' };
  const networkSpaceId = localToRemote(net, spaceId);
  const proposedAt = Date.now();
  if (net.pendingRounds.some(r => r.type === 'space_addition' && roundIsOpen(r, proposedAt) && r.spaceId === networkSpaceId)) {
    return { status: 409, error: `A vote to add '${spaceId}' to this network is already open.` };
  }

  const before = { spaces: [...net.spaces] };
  // Q-60: the space's schema as the network will carry it. A voted network has no meta pull, so the round carries it
  // and each member keeps it as the network's layer when the round passes; a pub/sub or tree member pulls it from
  // this instance (`GET /api/sync/meta`) in the cycle that adopts the space. Without it a member created the space
  // empty — no types, no validation posture — until an unrelated schema change opened a round.
  const added = cfg.spaces.find(s => s.id === spaceId)!;
  const layerOnAdd = replicatedMetaOf(added.ownMeta ?? added.meta) as SpaceMeta;
  if (!rule.direct) {
    const proposed = proposeRound(net, cfg, {
      type: 'space_addition', spaceId: networkSpaceId,
      subjectInstanceId: cfg.instanceId, subjectLabel: cfg.instanceLabel, subjectUrl: '',
      ...(Object.keys(layerOnAdd).length ? { pendingMeta: layerOnAdd } : {}),
    });
    saveConfig(cfg);
    const { round } = proposed;
    if (proposed.decided !== 'passed') {
      log.info(`Network ${peerText(net.id)}: opened space_addition round ${peerText(round.roundId)} for '${peerText(spaceId)}'`);
      // `round` stays the key the client reads, now as the vote list shows it (no `pendingMeta`: the space's schema is not for the
      // answer); `rounds` is the shape every other opening door answers.
      return { status: 202, body: { status: 'vote_pending', round: roundForOperator(net, round), rounds: [roundAnswer(net, round, proposed.decided)] } };
    }
    // Passed at open — on a club, and on a network with no other member, the proposer's yes carries it (Q-49). It landed through
    // the one settle (`applySpaceAdditionRound` → `addSpacesToNetwork`, the one place a network gains a space); this door waits.
    const landed = (await proposed.settled).find(s => s.roundId === round.roundId);
    if (landed && !landed.ok) return { status: 500, error: landed.error ?? `Could not add '${spaceId}' to the network.` };
  } else {
    // pub/sub's publisher and a tree's root add directly (§1.5), through the same one place.
    const direct = await addSpacesToNetwork(net.id, [{ networkId: networkSpaceId, localId: spaceId }], `added by ${caller.id ?? 'an instance admin'}`, { tokenId: caller.id ?? null });
    if (direct.failed) return { status: 500, error: direct.failed };
  }
  const after = getConfig();
  const netAfter = after.networks.find(n => n.id === id) ?? net;
  if (caller.id) netAfter.spaceOrigins = recordOrigin(netAfter.spaceOrigins ?? {}, spaceId, caller.id);
  saveConfig(after);
  log.info(`Network ${peerText(net.id)}: added space '${peerText(spaceId)}'`);
  // F-42: a structural change drafts its own note for the members below (a no-op where nobody is below).
  holdInBackground('network-note', spaceId, queueGeneratedNote(net.id, `${cfg.instanceLabel} added the space '${spaceId}' to '${net.label}'. It is adopted with its schema${layerOnAdd.validationMode ? ` and its ${layerOnAdd.validationMode} validation` : ''} where the token that joined the network may create spaces; otherwise it waits under "Announced, waiting for you".`, [spaceId]));
  return { status: 200, body: networkView(netAfter), audit: { before, after: { spaces: [...netAfter.spaces] } } };
}

export const ResolvePendingSpaceBody = z.object({
  spaceId: z.string().min(1),
  action: z.enum(['accept', 'dismiss']),
  mapTo: z.string().regex(/^[a-z0-9-]{1,40}$/).optional(),
}).strict();

/** What a pending-space answer changes, ids only, for its audit row: carried, still waiting, and dismissed. */
const pendingSnapshot = (n: NetworkConfig) => ({
  spaces: [...n.spaces],
  pendingSpaces: (n.pendingSpaces ?? []).map(p => p.networkId),
  dismissedSpaces: [...(n.dismissedSpaces ?? [])],
});

/**
 * Accept or dismiss a space an upstream announced and this instance held as pending (S-9).
 *
 * An announcement is a proposal; this is the operator's answer. Accepting is judged by the rule a join runs,
 * over the ACCEPTING token (`networkJoinRefusal`): an existing local space needs `networks: write` on it or
 * administering it, a new one needs `createSpaces`. `mapTo` carries the network's space under a different local id —
 * the explicit mapping a same-id local space needs. Dismissing forgets the proposal and needs the network's settings
 * right, since it changes what the network carries here only by keeping a space out. `audit` carries before and after.
 */
export async function resolvePendingSpaceAct(caller: Caller, id: string, input: unknown): Promise<NetworkActResult & {
  audit?: { before: Record<string, unknown>; after: Record<string, unknown> };
}> {
  const parsed = ResolvePendingSpaceBody.safeParse(input);
  if (!parsed.success) return { status: 400, error: refusalOfParse(parsed.error).error };
  const { spaceId, action, mapTo } = parsed.data;
  const cfg = getConfig();
  const net = visibleNetworks(caller, cfg.networks).find(n => n.id === id);
  if (!net) return notFound;
  // A dismissed space can still be accepted by its id: dismissing stops the network re-proposing it, not the operator.
  const wasDismissed = net.dismissedSpaces?.includes(spaceId) ?? false;
  const entry = (net.pendingSpaces ?? []).find(p => p.networkId === spaceId)
    ?? (wasDismissed && action === 'accept' ? { networkId: spaceId, localId: remoteToLocal(net, spaceId), why: 'dismissed earlier', from: 'operator', at: new Date().toISOString() } : undefined);
  if (!entry) return { status: 404, error: `The network has no pending space '${peerText(spaceId, { max: NAME_QUOTED })}'.` };
  const before = pendingSnapshot(net);
  const dropPending = () => {
    net.pendingSpaces = (net.pendingSpaces ?? []).filter(p => p.networkId !== spaceId);
    if (wasDismissed) net.dismissedSpaces = net.dismissedSpaces!.filter(d => d !== spaceId);
  };

  if (action === 'dismiss') {
    const refusal = networkSettingsRefusal(caller, net);
    if (refusal) return { status: 403, error: refusal };
    dropPending();
    // Recorded, so the next announcement or passed round does not propose it again (a forgotten dismissal returned
    // on the next sync cycle, which made dismissing a snooze).
    net.dismissedSpaces = [...(net.dismissedSpaces ?? []), spaceId];
    saveConfig(cfg);
    log.info(`Network ${peerText(net.id)}: dismissed pending space '${peerText(spaceId)}'`);
    return { status: 200, body: networkView(net), audit: { before, after: pendingSnapshot(net) } };
  }

  const localId = mapTo ?? entry.localId;
  if (net.spaces.includes(localId)) {
    /*
     * The operator's repair (Q-133): the network's space IS one this instance already carries, under a name the
     * network does not use — a member that joined before 5.6.0 got a renamed space's current name with no alias, and
     * the network then proposed its old name as a new space. Accepting it ONTO the carried space records the alias
     * instead of creating a second space. Only an explicit `mapTo`, only onto a space with no network id of its own,
     * and with the same right the accept needs; anything else is still "already carried".
     */
    const repairable = mapTo !== undefined && reverseSpaceMap(net).get(localId) === undefined;
    if (!repairable) return { status: 409, error: `The network already carries '${localId}' here.` };
    const refusal = networkJoinRefusal(caller, { existing: [localId], toCreate: [] });
    if (refusal) return { status: 403, error: refusal };
    const why = recordSpaceAlias(net, spaceId, localId);
    if (why) return { status: 409, error: why };
    dropPending();
    saveConfig(cfg);
    log.info(`Network ${peerText(net.id)}: the network's '${peerText(spaceId)}' now reaches the carried space '${peerText(localId)}' (pending space accepted onto it)`);
    return { status: 200, body: networkView(net), audit: { before, after: pendingSnapshot(net) } };
  }
  const exists = cfg.spaces.some(s => s.id === localId);
  const refusal = networkJoinRefusal(caller, exists ? { existing: [localId], toCreate: [] } : { existing: [], toCreate: [localId] });
  if (refusal) return { status: 403, error: refusal };
  dropPending();
  saveConfig(cfg);
  const accepted = await addSpacesToNetwork(net.id, [{ networkId: spaceId, localId }], `pending space accepted by ${caller.id ?? 'an instance admin'}`, { tokenId: caller.id ?? null });
  const after = getConfig();
  const netAfter = after.networks.find(n => n.id === id);
  if (!netAfter || accepted.failed || !accepted.added.includes(localId)) {
    // Put the proposal back: an accept that did not add must not silently lose it.
    if (netAfter && !(netAfter.pendingSpaces ?? []).some(p => p.networkId === spaceId)) { (netAfter.pendingSpaces ??= []).push(entry); saveConfig(after); }
    const failed = (accepted.failed ?? `Could not add '${localId}' to the network`).replace(/\.?$/, '.');
    return { status: accepted.idRefused ? RESERVED_SPACE_ID_STATUS : 500, error: `${failed} The pending entry is kept.` };
  }
  if (caller.id) netAfter.spaceOrigins = recordOrigin(netAfter.spaceOrigins ?? {}, localId, caller.id);
  saveConfig(after);
  // Q-60: a space proposed by a passed round waited with the schema that round carried; it arrives with it. Not marked seeded: what it carried is
  // the schema as of the round, which may have changed while the space waited, so the heal takes the current one from the admitter (Q-966).
  if (entry.meta) {
    const { acceptNetworkLayer } = await import('../sync/space-meta-pull.js');
    acceptNetworkLayer(netAfter.id, localId, entry.meta, `accepted pending space '${spaceId}'`);
  }
  return { status: 200, body: networkView(netAfter), audit: { before, after: pendingSnapshot(netAfter) } };
}

/**
 * Leave a network: tell its peers, remove it here, and revoke the credentials of any peer that now shares no
 * network with this instance. `warnings` names each peer that could not be told.
 */
export async function leaveNetworkAct(caller: Caller, id: string): Promise<NetworkActResult> {
  const cfg = getConfig();
  const net = visibleNetworks(caller, cfg.networks).find(n => n.id === id);
  if (!net) return notFound;
  const leaveRefusal = networkLeaveRefusal(caller, net);
  if (leaveRefusal) return { status: 403, error: leaveRefusal };

  const warnings: string[] = [];
  await Promise.all(net.members.map(async (member) => {
    try {
      // Through the one notice sender (`notify-members.ts`): the token is read as it is sent, and a member without one is skipped.
      const status = await sendNotice(net.id, member, 'member_departed');
      if (status !== null && (status < 200 || status >= 300)) warnings.push(`${member.label}: HTTP ${status}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      log.warn(`member_departed to ${peerText(member.label)}: ${peerText(msg)}`);
      warnings.push(`${member.label}: ${msg}`);
    }
  }));

  // Re-read after the awaits above, so a concurrent config write is not clobbered.
  const fresh = getConfig();
  const i = fresh.networks.findIndex(n => n.id === id);
  if (i >= 0) {
    // Q-147: announced before the network goes, while its label is still here; this instance is the member that left.
    announceOwnDeparture(fresh.networks[i]!, { instanceId: fresh.instanceId, label: fresh.instanceLabel }, 'left', 'self');
    fresh.networks.splice(i, 1);
    saveConfig(fresh);
  }
  log.info(`Deleted network id=${peerText(net.id)}`);

  for (const member of net.members) {
    if (member.instanceId === cfg.instanceId) continue;
    await revokePeerCredentialsIfOrphaned(member.instanceId)
      .catch(err => log.error(`peer credential revocation for ${peerText(member.instanceId)}: ${peerText(err)}`));
  }
  return warnings.length ? { status: 200, body: { ok: true, warnings } } : { status: 204 };
}

// ── F-36 slice 3: an invite key, and a fork. ──────────────────────────────────────────────────────────────────

/**
 * Mint a fresh invite key for a network — reusable on pub/sub, single-use otherwise — and store only its hash.
 * Same rights as the handshake invite: instance admin, or administering every space the network carries (`F-37`).
 * A network the caller may not see is `404`.
 */
export async function inviteKeyAct(caller: Caller, id: string): Promise<NetworkActResult> {
  const cfg = getConfig();
  const net = visibleNetworks(caller, cfg.networks).find(n => n.id === id);
  if (!net) return notFound;
  const refusal = networkInviteRefusal(caller, net);
  if (refusal) return { status: 403, error: refusal };
  const key = `ythril_invite_${randomBytes(32).toString('base64url')}`;
  const inviteKeyHash = await bcrypt.hash(key, BCRYPT_ROUNDS);
  const fresh = getConfig();
  const freshNet = fresh.networks.find(n => n.id === id);
  if (!freshNet) return notFound;
  freshNet.inviteKeyHash = inviteKeyHash;
  saveConfig(fresh);
  log.info(`Generated new invite key for network ${peerText(freshNet.id)}${net.type === 'pubsub' ? ' (reusable)' : ' (shown once)'}`);
  return {
    status: 200,
    body: {
      inviteKey: key,
      networkId: net.id,
      ...(net.type === 'pubsub'
        ? { reusable: true, note: 'This key is reusable — safe to publish in docs, QR codes, or share openly. Regenerating a new key revokes this one.' }
        : { reusable: false, note: 'Store this key securely — it is single-use and will not be shown again' }),
    },
  };
}

export const ForkNetworkBody = z.object({
  label: z.string().min(1).max(200),
  type: z.enum(['closed', 'club']).default('closed'),
  votingDeadlineHours: z.number().int().min(1).max(MAX_VOTING_DEADLINE_HOURS).optional(),
  spaces: z.array(z.string().min(1)).max(MAX_SPACE_IDS).optional(),
});

/**
 * Found a new network from an existing one — or from one this instance was ejected from, naming the spaces — with
 * no members yet. Instance-admin at both doors.
 */
export function forkNetworkAct(sourceId: string, input: unknown): NetworkActResult {
  const parsed = ForkNetworkBody.safeParse(input);
  if (!parsed.success) return { status: 400, error: refusalOfParse(parsed.error).error };
  const cfg = getConfig();
  const sourceNet = cfg.networks.find(n => n.id === sourceId);
  const isEjected = cfg.ejectedFromNetworks?.includes(sourceId) ?? false;
  if (!sourceNet && !isEjected) return notFound;
  const spaces = parsed.data.spaces ?? sourceNet?.spaces;
  if (!spaces || spaces.length === 0) return { status: 400, error: 'spaces is required when the source network is no longer locally available' };
  const unknownSpace = unknownSpaceRefusal(null, spaces);
  if (unknownSpace) return unknownSpace;
  const forkedNet: NetworkConfig = {
    id: uuidv4(),
    label: parsed.data.label,
    type: parsed.data.type,
    spaces,
    votingDeadlineHours: parsed.data.votingDeadlineHours ?? sourceNet?.votingDeadlineHours ?? 24,
    members: [],
    pendingRounds: [],
    createdAt: new Date().toISOString(),
    origin: 'created',  // a fork is a new network this instance founded
  };
  cfg.networks.push(forkedNet);
  saveConfig(cfg);
  log.info(`Forked network ${peerText(sourceId)} → new network ${peerText(forkedNet.id)} ('${peerText(forkedNet.label)}')`);
  return { status: 201, body: networkView(forkedNet) };
}
