/**
 * Network governance — vote-round conclusion and member-removal notification.
 *
 * These were exported from the api/sync.ts ROUTE module and imported by five others
 * (api/invite.ts, api/networks/{join,members,votes}.ts, sync/engine.ts) — route modules importing
 * domain logic from another route module. They are domain logic, so they live here now (A17.6).
 *
 * Round state is config (`network.pendingRounds`), persisted via saveConfig — not in-memory — which
 * is why both the HTTP surfaces and the sync engine can safely drive conclusion.
 */
import { getConfig } from '../config/loader.js';
import { revokePeerCredentialsIfOrphaned } from '../auth/tokens.js';
import { log, peerList, peerText } from '../util/log.js';
import { commitOwnMetaEdit, storeNetworkLayer } from '../spaces/effective-meta.js';
import { carriedLocalId } from './space-map.js';
import { braintreePath } from '../util/braintree.js';
import { sendNotice } from '../networks/notify-members.js';
import { actsLocallyOn } from '../networks/network-role.js';
import { pubsubDecider, roundKindNeverOpenedOn } from '../networks/round-decider.js';
import { parseMetaRound, type MetaRoundParse, type MetaRoundProposal } from './meta-round-merge.js';
import type { NetworkConfig, VoteRound } from '../config/types.js';
import type { ParsedSpaceMeta } from '../spaces/body-schemas.js';
import { metaChangeNote, queueGeneratedNote } from './change-notes.js';
import { isSpaceActRound, roundPastDeadline } from '../networks/round-state.js';
import { roundElectorate, votersOf } from '../networks/round-electorate.js';
import { recordRoundOutcome } from '../networks/round-outcomes.js';

export { roundElectorate };

/**
 * Recompute the braintree ancestor voter set for a round from this instance's
 * own view of the tree, so conclusion never depends on a peer-supplied
 * `requiredVoters` *set*. Returns null for round types that are not
 * ancestor-gated (space_deletion / meta_change) or when no anchor is available —
 * the caller then falls back to requiring every member to vote yes.
 *
 * The round's `requiredVoters[0]` is the anchor node the proposer computed the
 * chain from (the inviting node for a join, the subject's parent for a remove).
 * We trust only that single anchor and recompute the FULL chain from it against
 * our local topology. This exactly reproduces the proposer's set for legitimate
 * rounds, but a peer cannot SHRINK the required set: anchoring on `[attacker]`
 * still recomputes the real ancestor chain from the attacker up to the root, so
 * every genuine ancestor must still vote yes. `complete` says whether this instance knows the chain to its end; `roundVerdict` lets a chain it
 * does not know decide nothing alone.
 */
export function localBraintreeRequiredVoters(
  net: import('../config/types.js').NetworkConfig,
  round: import('../config/types.js').VoteRound,
): { path: string[]; complete: boolean } | null {
  if (round.type !== 'join' && round.type !== 'remove') return null;
  const anchor = round.requiredVoters?.[0];
  if (!anchor) return null;
  return braintreePath(net, getConfig().instanceId, anchor);
}

/**
 * Decide whether `round` is over at `now`, and conclude it if so. Returns whether it just PASSED.
 *
 * `now` is the ONE reading of the clock the caller took for this request: the deadline is judged against it, and it is the
 * `concludedAt` the round and its outcome entry carry, so a request cannot refuse a cast for being late and then conclude the
 * round as if it were not. A round is open AT its deadline instant (`round-state.ts`).
 *
 * How it ended is recorded as the LOCAL `outcome` (`passed`, `vetoed`, `expired`) and written to the network's outcome log in
 * the same step. A veto beats expiry: a cast's `castAt` is unsigned and a relayer can set it, so it decides no label.
 */
export function concludeRoundIfReady(
  net: import('../config/types.js').NetworkConfig,
  round: import('../config/types.js').VoteRound,
  now: number = Date.now(),
): boolean {
  const verdict = roundVerdict(net, round, now);
  if (verdict === 'vetoed' || verdict === 'expired') {
    round.concluded = true;
    round.passed = false;
    round.outcome = verdict;
    round.concludedAt = new Date(now).toISOString();
    recordRoundOutcome(net, round, now);
    // A failed JOIN leaves the candidate's provisioned credentials (peer PAT
    // issued at invite/apply time, outbound token in secrets) with no membership
    // to justify them — revoke unless something else still references the
    // instance. Deferred a tick so the caller's saveConfig runs first.
    if (round.type === 'join' && round.subjectInstanceId) {
      const rejectedId = round.subjectInstanceId;
      setImmediate(() => {
        revokePeerCredentialsIfOrphaned(rejectedId)
          .catch(err => log.error(`peer credential revocation for rejected joiner ${peerText(rejectedId)}: ${peerText(err)}`));
      });
    }
    return false;
  }
  if (verdict === 'passed') {
    round.concluded = true;
    round.passed = true;
    round.outcome = 'passed';
    round.concludedAt = new Date(now).toISOString();
    // Before the passed round acts: a removal takes its subject off the roster, and the count belongs to the electorate that decided.
    recordRoundOutcome(net, round, now);
    // On join round pass: the candidate will call join again and get a 200 with member list
    // On remove round pass: remove the member
    if (round.type === 'remove') {
      const idx = net.members.findIndex(m => m.instanceId === round.subjectInstanceId);
      if (idx >= 0) net.members.splice(idx, 1);
      // Revoke the ejected peer's credentials once it holds no membership anywhere.
      // Deferred a tick so the caller's saveConfig (and the member_removed notify,
      // which still needs our outbound token) run first.
      const ejectedId = round.subjectInstanceId;
      if (ejectedId) {
        setImmediate(() => {
          revokePeerCredentialsIfOrphaned(ejectedId)
            .catch(err => log.error(`peer credential revocation for ${peerText(ejectedId)}: ${peerText(err)}`));
        });
      }
    }
    // On meta_change round pass: apply the fields this round proposed to the space's CURRENT meta.
    //
    // Not `{ meta: round.pendingMeta }`. That snapshot was computed when the round opened, and rounds stay
    // open for `votingDeadlineHours` — so writing it wholesale reverts every field another round changed
    // in the meantime, with no error and a correctly-recorded carried vote to hide it.
    // The round names the space by the NETWORK's id; this instance may carry it under another (F-39.4) — and acts
    // only on a space this network carries here (S-7). What is written, and that it is parsed first, is `passedMetaChange`'s.
    if (round.type === 'meta_change') passedMetaChange.apply(net, round);
    return true;
  }
  return false;
}

/**
 * How `round` stands at `now` by this network's rule, PURE — it writes nothing, not even to the round (bundle-106, W22): `vetoed`,
 * `expired`, `passed`, or `null` while it is still undecided. {@link concludeRoundIfReady} concludes on it; the "acts now or opens a
 * vote" forecast (`networks/round-forecast.ts`) reads it on a scratch round, so the forecast is the real pass rule and applies nothing.
 * A veto beats expiry.
 */
export function roundVerdict(
  net: import('../config/types.js').NetworkConfig,
  round: import('../config/types.js').VoteRound,
  now: number = Date.now(),
): 'vetoed' | 'expired' | 'passed' | null {
  // Who votes is `votersOf`'s (the subject is left out only where it is the member voted ON — a join or a removal; on every
  // other round it is the PROPOSER, a voter like any member, whose yes is cast for it when the round opens, S-7; owner,
  // 2026-09-25: "of course a proposer votes yes ... require the yes but set it automatically". Dropping it there let a peer
  // name any member as proposer and so drop that member's vote from the quorum).
  const { voters, localInstanceId, localIsVotedOn } = votersOf(net, round);
  // Q-968: a round of a kind this network type never opens (a join or removal on a club or pub/sub, which admit and remove directly) is a
  // peer's forgery: it never passes here, whatever casts it carries, and ends at its deadline.
  if (roundKindNeverOpenedOn(net, round.type)) return roundPastDeadline(round, now) ? 'expired' : null;
  // Q-968: on pub/sub the publisher's cast alone decides, its veto included; every other cast counts nothing.
  if (net.type === 'pubsub') return pubsubVerdict(net, round, localInstanceId, now);
  const vetoCount = round.votes.filter(v => v.vote === 'veto').length;
  if (vetoCount > 0) return 'vetoed';
  if (roundPastDeadline(round, now)) return 'expired';

  // For unanimous-requirement types (closed, braintree): every remote voter must have voted yes
  // individually. A self/proposer yes vote counts as evidence of intent but does NOT short-circuit
  // the requirement for all listed members to vote.
  //
  // SECURITY: when there are no remote voters (the only member left is the round's
  // subject), conclude ONLY if THIS instance itself voted yes — i.e. a local
  // operator proposed the action. A self-initiated remove / space_deletion casts
  // our own yes when the round opens, so legitimate solo actions still pass. An
  // empty voter set was previously treated as vacuously "all voted yes", so a round
  // ADOPTED via gossip (which never carries our vote) concluded on an empty
  // quorum — letting a malicious peer in a small network force a
  // remove / space_deletion / meta_change through with no legitimate vote. Forged
  // casts are dropped by acceptVoteCast, so an adopted forged round holds no local
  // yes and correctly never concludes here.
  const localVotedYes = round.votes.some(
    c => c.instanceId === localInstanceId && c.vote === 'yes',
  );
  const allRemoteVotedYes =
    voters.length === 0
      ? localVotedYes
      : voters.every(v => round.votes.some(c => c.instanceId === v.instanceId && c.vote === 'yes'));
  // Unanimous means EVERY member, and `net.members` lists every member but this one (`Q-76`). Counting only the
  // remote yeses let a member that adopted a round by gossip pass it on the others' word alone — on two members, the
  // proposer decided for the other, whose own data the round then deleted or wiped. The proposer's yes is cast when
  // the round opens, so its own path is unchanged. The subject of a join or removal is not asked about itself, so
  // when this instance IS that subject its own yes is not required here either.
  const everyMemberVotedYes = allRemoteVotedYes && (localVotedYes || localIsVotedOn);

  const yesCount = round.votes.filter(v => v.vote === 'yes').length;

  // `pubsub` returned above, through `pubsubVerdict`.
  let passed = false;
  switch (net.type) {
    case 'closed':
      passed = everyMemberVotedYes;
      break;
    case 'braintree': {
      // SECURITY: recompute the ancestor voter set from the LOCAL topology rather
      // than trusting `round.requiredVoters`. Once a round is adopted via gossip,
      // that field is attacker-controllable — a malicious peer could shrink it to
      // `[attacker]` and, with its own (authentic) yes vote, force a join/remove/
      // space_deletion to conclude on the victim. The local recomputation yields
      // the same set for legitimate rounds and cannot be shrunk by a peer.
      // The path decides alone only when somebody is left on it besides the member voted on, and either this instance opened the round or
      // it knows every link. Otherwise (a space_deletion / meta_change has no path at all) EVERY current member has to have voted yes,
      // this one included, and whoever is on the known part too: never fewer.
      const ancestors = localBraintreeRequiredVoters(net, round);
      const asked = (ancestors?.path ?? []).filter(id => id !== round.subjectInstanceId);
      const openedHere = round.proposedHere === true;
      const pathDecides = asked.length > 0 && (openedHere || ancestors?.complete === true);
      // A removal another instance opened changes this instance's roster only with its own yes.
      const changesRoster = !openedHere && round.type === 'remove' && net.members.some(m => m.instanceId === round.subjectInstanceId);
      passed = asked.every(id => round.votes.some(c => c.instanceId === id && c.vote === 'yes'))
        && (pathDecides || everyMemberVotedYes) && (!changesRoster || localVotedYes);
      break;
    }
    case 'democratic': {
      // A majority of EVERY member, this one included unless the round is about it (`Q-77`). The count compared the
      // yeses against half the OTHER members, so on an even-sized network exactly half passed — on two members the
      // proposer's own automatic yes decided for both. Only a member's yes counts.
      const { eligible, yes: memberYes } = roundElectorate(net, round);
      passed = memberYes > eligible / 2;
      break;
    }
    case 'club':
      // For Club: the proposer decides — any member's yes with no veto passes a round, as documented (docs/network-types.md). A club never
      // opens a join or removal round (it admits and removes directly), so a served one was refused above.
      passed = yesCount >= 1 && vetoCount === 0;
      break;
  }
  return passed ? 'passed' : null;
}

/**
 * How `round` stands on the pub/sub network `net` (Q-968): only the decider's cast counts — its veto vetoes, its yes passes — and every other
 * cast counts nothing. The decider is the publisher (`pubsubDecider`, from local topology); with none derivable nothing passes.
 *
 * - On the PUBLISHER a round passes only when it opened it (`proposedHere`, a local field): every other round there is a subscriber's, and one an
 *   older publisher adopted before the upgrade would otherwise pass on the publisher's own later cast. It expires instead.
 * - A SUBSCRIBER's own deletion or wipe is its local act (D-40): its own yes decides it here, no other member holds it (the publisher refuses to
 *   adopt it), and `ownYesCarries` answers "acts now" for it.
 */
function pubsubVerdict(net: NetworkConfig, round: VoteRound, localInstanceId: string, now: number): 'vetoed' | 'expired' | 'passed' | null {
  const ownLocalAct = isSpaceActRound(round.type) && round.proposedHere === true && actsLocallyOn(net);
  const decider = ownLocalAct ? localInstanceId : pubsubDecider(net, localInstanceId);
  const decisive = decider === null ? undefined : round.votes.find(v => v.instanceId === decider);
  if (decisive?.vote === 'veto') return 'vetoed';
  if (roundPastDeadline(round, now)) return 'expired';
  if (decisive?.vote !== 'yes') return null;
  if (decider === localInstanceId && round.proposedHere !== true) return null;
  return 'passed';
}

/**
 * What a passed `meta_change` round would write on this instance, parsed — or why this member cannot read it; `null` when the round
 * is not about a space this network carries here (`Q-216`, R6-6).
 *
 * One plan per store the round writes, each parsed AGAINST the base it merges into (`parseMetaRound`): the proposer's own definitions
 * and, where it holds one, this network's layer; every other member's is the layer alone. If ANY of them cannot be read the whole
 * round is unreadable here — refused whole, never in part, as `sync-protocol.md` already promises — so this is asked before a single
 * store is written, and by a member deciding whether to cast its yes on the round at all (`castVoteAct`).
 */
export function planPassedMetaChange(net: NetworkConfig, round: VoteRound): MetaRoundPlan | null {
  const localSpace = round.type === 'meta_change' ? carriedLocalId(net, round.spaceId) : null;
  if (!localSpace || !round.pendingMeta) return null;
  const space = getConfig().spaces.find(s => s.id === localSpace);
  const proposal = round as MetaRoundProposal;
  const layerBase = net.schemaLayers?.[localSpace];
  // Who proposed it is what THIS instance recorded when it opened the round — never `subjectInstanceId` (S-7).
  const ownEdit = round.proposedHere === true && round.proposesLayer !== true;
  // The proposer's own edit goes through its own definitions (F-39.2) so a layered space keeps it. A proposal TO a network (F-39.5)
  // is not one: it was that network's definition all along. Anyone else: the NETWORK decided it, so it lands in that network's layer
  // (F-39.4), and replaying an old round on a late joiner can only refresh the layer, never overwrite what this instance defined.
  const own = ownEdit ? parseMetaRound(space?.ownMeta ?? space?.meta, proposal) : undefined;
  // Q-60: and the network's layer, where this instance holds one. Every other member keeps the passed round in that layer, and a
  // layer outranks own definitions — so a proposer that wrote only its own kept the layer's OLD value in front of its own edit, and
  // was the one instance on which its change could not be seen.
  const layer = !ownEdit || layerBase ? parseMetaRound(layerBase ?? {}, proposal) : undefined;
  const failed = [own, layer].filter((r): r is Extract<MetaRoundParse, { ok: false }> => r !== undefined && !r.ok);
  if (failed.length > 0) return { ok: false, localSpace, reason: failed.map(f => f.reason).join('; ') };
  const ok = (r: MetaRoundParse | undefined) => (r?.ok ? r : undefined);
  return {
    ok: true, localSpace, ownEdit,
    ...(ok(own) ? { own: ok(own)!.meta } : {}),
    ...(ok(layer) ? { layer: ok(layer)!.meta } : {}),
    conflicts: (ok(own) ?? ok(layer))?.conflicts ?? [],
    unknownFields: [...(ok(own)?.unknownFields ?? []), ...(ok(layer)?.unknownFields ?? [])],
  };
}

/** The plan {@link planPassedMetaChange} answers. */
export type MetaRoundPlan =
  | { ok: true; localSpace: string; ownEdit: boolean; own?: ParsedSpaceMeta; layer?: ParsedSpaceMeta; conflicts: string[]; unknownFields: string[] }
  | { ok: false; localSpace: string; reason: string };

/**
 * What a passed `meta_change` round DOES here: parse every part it writes, and write all of it or none of it.
 *
 * A member object rather than a function of its own: it is reached from `concludeRoundIfReady` and from nowhere else, and the
 * conclusion it hangs off is called by the proposer's own path (`applySpaceMetaUpdate`) on the same tick, where the proposal is
 * already parsed — the application is a step of a conclusion, not a function a caller may pick up.
 */
export const passedMetaChange = {
  apply(net: NetworkConfig, round: VoteRound): void {
    const plan = planPassedMetaChange(net, round);
    if (plan === null) return;
    if (!plan.ok) {
      // Refused whole. The vote is carried, so the round stays passed — but this member keeps what it had in every store, says why on
      // the round (the view an operator reads) and in the log, and its yes was never cast on it (`castVoteAct`).
      round.refusedHere = peerText(plan.reason, { max: 1000 });
      log.warn(`meta_change round ${peerText(round.roundId)} passed but this member cannot read what it proposes for space '${peerText(plan.localSpace)}', so none of it is applied: ${peerText(plan.reason, { max: 1000 })}`);
      return;
    }
    const currentMeta = getConfig().spaces.find(s => s.id === plan.localSpace)?.meta;
    if (plan.own) commitOwnMetaEdit(plan.localSpace, () => plan.own!);
    if (plan.layer) storeNetworkLayer(net.id, plan.localSpace, plan.layer);
    // F-42 / Q-61: the proposer tells the members below what the network just changed — on every path a round
    // passes by, at once or later. A no-op on a network with nobody below this instance.
    if (round.proposedHere) {
      void queueGeneratedNote(net.id, metaChangeNote(getConfig().instanceLabel, net.label, plan.localSpace,
        { fields: round.metaChangedFields, changedTypes: round.changedTypes, keptTypes: round.keptTypes }), [plan.localSpace]);
    }
    if (plan.unknownFields.length > 0) {
      log.warn(`meta_change round ${peerText(round.roundId)} named field(s) this release does not know, applied without them: ${peerList(plan.unknownFields, ', ')}`);
    }
    if (plan.conflicts.length > 0) {
      // The vote wins — the network decided this value — but the operator whose edit it superseded has
      // to be able to find out, and the only place that can say so is here.
      log.warn(
        `meta_change round ${peerText(round.roundId)} overwrote field(s) changed since it was proposed ` +
        `(space ${peerText(round.spaceId)}, based on meta v${round.baseMetaVersion}, now v${currentMeta?.version ?? 0}): ` +
        `${peerList(plan.conflicts, ', ')} — the passed vote wins`,
      );
    }
  },
};

// ── Notify ejected member after a remove vote passes ──────────────────────
// Fire-and-forget: non-fatal if the peer is unreachable. Sent through the one notice sender (`networks/notify-members.ts`), which
// reads the token at send time.
export function sendMemberRemovedNotify(
  subjectUrl: string,
  subjectInstanceId: string,
  networkId: string,
): void {
  sendNotice(networkId, { instanceId: subjectInstanceId, url: subjectUrl }, 'member_removed', undefined, MEMBER_REMOVED_TIMEOUT_MS)
    .then(status => {
      if (status === null) log.warn(`member_removed: no outbound token for ${peerText(subjectInstanceId)} — cannot notify`);
      else if (status < 200 || status >= 300) log.warn(`member_removed notify to ${peerText(subjectInstanceId)}: HTTP ${status}`);
    })
    .catch(err => log.warn(`member_removed notify to ${peerText(subjectInstanceId)}: ${peerText(err)}`));
}

/** How long the ejected member is given to take the notice: it is told once and never again, so longer than a wake-up. */
const MEMBER_REMOVED_TIMEOUT_MS = 10_000;
