/**
 * Take a network's schema for a space from a member and keep it as that network's layer (`F-39.1`, `Q-966`).
 *
 * One call per space per cycle, from the sync engine's receive half. Who may supply it is decided here, inside, so a
 * second caller cannot forget it (`mayTakeLayerFrom`):
 *
 * - a pub/sub or tree network: only the member that IS this instance's upstream (`upstreamOf`) — a subscriber takes its
 *   publisher's schema, a tree node its parent's, every cycle, and nobody takes anything from below;
 * - a club, closed or democratic network: only from the member that admitted this instance (`admitterOf`), and only while the space's schema is
 *   not SEEDED here (`networks/schema-standing.ts`), never on the instance that created the network or on a space this instance proposed. A voted
 *   network's schema changes by passed rounds, each written into the layer by `sync/governance.ts`; what was missing is the start: a member that
 *   joined on a build whose join carried no schema, or whose join could not fetch it, held the space with no types and no validation mode, and one
 *   that then received a round held only that round's changed fields (`Q-966`). The join fetches it (`sync/join-layers.ts`); this is the heal
 *   for one that did not, and it replaces a partial layer with the network's whole schema.
 *
 * The door is `GET /api/sync/meta` on every path, and only to a caller that may read the space's schema. A directional network reads its `meta`
 * (the upstream's own definitions plus that network's layer, never another network's, F-39.2); a voted one reads the network's part of the
 * answer (`network`: the creator's own definitions and layer, a non-creator's layer and nothing of its own), so what a member stores as the
 * network's layer does not depend on who it asked.
 *
 * The write goes straight to `storeNetworkLayer`, NOT through `planSpaceMetaUpdate`: that planner turns a change to a
 * networked space into a vote, and this change is the network's decision arriving, not a local proposal to it —
 * the same reason a passed `meta_change` round applies through `updateSpace` in `sync/governance.ts`.
 *
 * Never throws. A schema that cannot be fetched or merged is logged and the data sync goes on: the owner's rule for
 * schema is that it never stops data.
 */
import { isDeepStrictEqual } from 'node:util';
import type { NetworkConfig, NetworkMember } from '../config/types.js';
import { getConfig } from '../config/loader.js';
import { readPeerMeta, withoutBrokenLibraryRefs } from '../spaces/body-schemas.js';
import { typeClosure, rdfIsOn, ownFixedLabelsOf, relationDeclarationsOf } from '@ythril-network/schema/internal';
import { getSpaceMeta } from '../spaces/schema-validation.js';
import { storeNetworkLayer } from '../spaces/effective-meta.js';
import { reservedEdgeNames } from '../spaces/reserved-edge-names.js';
import { log, peerList, peerText } from '../util/log.js';
import { boundedJson } from '../util/bounded-read.js';
import { isDirectionalNetwork, isUpstreamPeer } from '../networks/network-spaces.js';
import { admitterOf, createdHere, layerSeeded, markLayerSeeded } from '../networks/schema-standing.js';
import { peerSafeFetch } from './peer-fetch.js';
import { transferRefusal, turnSignal, type ExchangeTurn } from './held-answer.js';
import { layerRefusals, minutesOf } from './layer-refusals.js';

/**
 * May this instance take network `net`'s schema for local space `spaceId` from `memberId` now? Its upstream on a pub/sub or tree network; on a
 * voted network the member that admitted it, while the space's schema is not seeded here (read live, so a layer stored earlier in the same
 * cycle ends the asking).
 */
export function mayTakeLayerFrom(net: NetworkConfig, memberId: string | undefined, spaceId: string): boolean {
  if (isDirectionalNetwork(net)) return isUpstreamPeer(net, memberId);
  const cfg = getConfig();
  const live = cfg.networks.find(n => n.id === net.id);
  if (!memberId || !live || layerSeeded(live, spaceId)) return false;
  // The instance that CREATED the network never takes one: its own definitions are where the network's schema began, and a layer
  // pulled back from a member would sit in front of them (a layer outranks own definitions) and change the variation it serves.
  if (createdHere(live)) return false;
  return memberId === admitterOf(live);
}

/** @returns whether the local meta changed. */
export async function pullNetworkSchema(
  net: NetworkConfig,
  member: NetworkMember,
  spaceId: string,
  remoteSpaceId: string,
  opts: () => RequestInit,
  turn?: ExchangeTurn,
): Promise<boolean> {
  if (!mayTakeLayerFrom(net, member.instanceId, spaceId)) return false;
  const voted = !isDirectionalNetwork(net);
  const from = voted ? `member ${member.label}` : `upstream ${member.label}`;
  return fetchNetworkLayer({ networkId: net.id, peerUrl: member.url, from, spaceId, remoteSpaceId, init: opts(), turn, memberId: voted ? member.instanceId : undefined });
}

/** What the door answers (`api/sync/meta.ts`): `network` and `networkSeeded` only for a voted network the instance carries the space of. */
interface MetaAnswer { meta?: unknown; network?: unknown; networkSeeded?: boolean }

/** The layer network `networkId` holds here for local space `spaceId`, as stored. */
const storedLayer = (networkId: string, spaceId: string): unknown => getConfig().networks.find(n => n.id === networkId)?.schemaLayers?.[spaceId];

/**
 * Fetch network `networkId`'s schema for `remoteSpaceId` from the member at `peerUrl` and keep it as that network's layer
 * for local space `spaceId` (`takeNetworkLayer`). The ONE fetch of a layer, for the cycle's pull above and for the join
 * (`Q-966`, `sync/join-layers.ts`), so both ask the same door the same way and read its answer the same way. Never throws: a refusal or a
 * failure is logged (a hold is not a failure) and answers `false`.
 *
 * `memberId` is given for the ADMITTER of a voted network, and only then: the network's part of the answer is read, a layer is marked seeded only
 * when the answer says `networkSeeded: true` (an older door's answer has no such key, may be stored, and leaves the space unseeded so the heal asks
 * again), and a refusal is held against the member for a backoff (`sync/layer-refusals.ts`), the wait doubling at each one; an answer that is
 * taken, changed or not, clears it. A member whose own schema is not seeded says so (`networkSeeded: false`) and its answer is not taken: what it
 * holds may be only a round's changed fields. The layer is read before the ask and stored only if it is the same when the answer arrives: a passed
 * round may have written into it meanwhile, and the older answer must not overwrite it (the next cycle asks again). `deadline` is a signal the
 * caller cut the fetch with (the join's): its abort is the caller's to report, not a failure of this member. `onRefusal` takes the reason of a
 * refusal in place of the log line, for a caller that says them together (the join's, once for all its spaces).
 */
export async function fetchNetworkLayer(args: {
  networkId: string; peerUrl: string; from: string; spaceId: string; remoteSpaceId: string; init: RequestInit; turn?: ExchangeTurn;
  memberId?: string; deadline?: AbortSignal; onRefusal?: (what: string) => void;
}): Promise<boolean> {
  const { networkId, peerUrl, from, spaceId, remoteSpaceId, init, turn, memberId, deadline, onRefusal } = args;
  const voted = memberId !== undefined;
  if (voted && !layerRefusals.mayAsk(networkId, memberId, spaceId)) return false;
  const refused = (what: string): false => {
    // One warning per backoff step: a refusal is only recorded when the member was asked, which is once per step.
    const waitMs = voted ? layerRefusals.refused(networkId, memberId, spaceId) : undefined;
    if (onRefusal) onRefusal(what);
    else log.warn(`Schema from ${peerText(from)} for '${peerText(spaceId)}': ${peerText(what)}${waitMs === undefined ? '' : `; not asked again for ${minutesOf(waitMs)} min`}`);
    return false;
  };
  try {
    const before = voted ? storedLayer(networkId, spaceId) : undefined;
    const q = new URLSearchParams({ spaceId: remoteSpaceId, networkId });
    const resp = await peerSafeFetch(`${peerUrl}/api/sync/meta?${q}`, { ...init, signal: turnSignal(init.signal, turn) });
    if (!resp.ok) {
      // A new build never holds this door (schema propagation is not data); an older one may, and that is a hold, not a failure.
      const verdict = await transferRefusal(resp);
      turn?.refusedBy(verdict);
      if (verdict !== 'failed') return false;
      // A caller's error (the member's rights, a door it does not have) lasts; a busy or failing member is asked again at the next cycle.
      const lasting = resp.status >= 400 && resp.status < 500 && resp.status !== 408 && resp.status !== 429;
      return lasting ? refused(`HTTP ${resp.status}`) : (log.warn(`Schema from ${peerText(from)} for '${peerText(spaceId)}': HTTP ${resp.status}`), false);
    }
    const answer = await boundedJson<MetaAnswer>(resp, 'sync peer');
    // A member that has not healed itself says so, and what it serves as the network's schema is then not the network's whole one.
    if (voted && answer.networkSeeded === false) return false;
    // A round applied while this ask was in flight wrote into the layer: the answer predates it, and the next cycle asks again.
    if (voted && !isDeepStrictEqual(storedLayer(networkId, spaceId), before)) {
      log.info(`Schema for '${peerText(spaceId)}': the layer changed while ${peerText(from)} was asked; asking again at the next cycle`);
      return false;
    }
    const incoming = voted && answer.network !== undefined ? answer.network : answer.meta;
    const taken = takeNetworkLayer(networkId, spaceId, incoming, from, voted && answer.networkSeeded === true ? 'layer' : undefined);
    // Only a layer that was taken clears the member's backoff: one refused whole is a refusal, and the wait grows.
    if (taken.refused) refused(`refused whole, nothing merged: ${taken.why}`);
    else if (voted) layerRefusals.answered(networkId, memberId, spaceId);
    return taken.changed;
  } catch (err) {
    if (deadline?.aborted) return false;
    log.warn(`Schema from ${peerText(from)} for '${peerText(spaceId)}': ${peerText(err)}`);
    return false;
  }
}

/**
 * Keep `incoming` as network `networkId`'s layer for local space `spaceId`, as the network's decision arriving —
 * the ONE place a layer is accepted from outside, whichever mechanism carried it: the meta pull above, or a passed
 * `space_addition` round that carries the space's schema (`Q-60`, `applySpaceAdditionRound`). So both validate it as
 * the layer it becomes, and both leave out only a type whose library reference neither side can resolve.
 * Never throws; `from` names the source in the log. `seeded` says what this layer is to the space once it is stored: the network's
 * WHOLE schema for it (`'layer'`), which the heal then never takes again (`networks/schema-standing.ts`), or `undefined` for one that may be partial.
 * `refused` is a layer the reader would not take, with `why`, which no later ask of the same member changes: the caller says it (`acceptNetworkLayer`
 * logs it, the fetch above holds it against the member and says it once per backoff step).
 */
export function takeNetworkLayer(networkId: string, spaceId: string, incoming: unknown, from: string, seeded?: 'layer'): { changed: boolean; refused: boolean; why?: string } {
  try {
    // Validated on its own, as the layer it becomes (F-39.2) — merged into nothing, so nothing local rides along. Read as a
    // TOLERANT reader (R6-7): what this release knows is kept and what it has never heard of is named, not a reason to refuse the
    // layer. A field that is known and WRONG still refuses it whole.
    const read = readPeerMeta(incoming, { reserved: reservedEdgeNames() });
    if (!read.ok) return { changed: false, refused: true, why: read.message };
    // Q-765: an edge-label declaration that contradicts is dropped (the field, not the type) before the parse, and named here.
    if (read.contradictory.length) {
      log.warn(`Schema from ${peerText(from)} for '${peerText(spaceId)}': left out ${peerList(read.contradictory, ', ')}, edge-label declarations or type relations that contradict each other or a label; the rest is merged`);
    }
    // Q-60: a type naming a library entry this instance lacks is left out, and only it. The sender inlines every
    // reference it can resolve, so what remains is one the sender could not resolve either; refusing the whole
    // schema for it cost the member every other type and the space's posture.
    const kept = withoutBrokenLibraryRefs(read.meta);
    if (kept.dropped.length) {
      log.warn(`Schema from ${peerText(from)} for '${peerText(spaceId)}': left out ${peerList(kept.dropped, ', ')}, which reference schema library entries neither side holds; the rest is merged`);
    }
    // Kept as this network's layer; the effective meta is rebuilt from own ⊕ layers in precedence.
    const wasOn = rdfIsOn(getSpaceMeta(spaceId));
    const changed = storeNetworkLayer(networkId, spaceId, kept.meta, [...read.unknown, ...read.contradictory]);
    if (changed) log.info(`Schema for '${peerText(spaceId)}' merged from ${peerText(from)} (network ${peerText(networkId)})`);
    // Q-1069: a layer's RDF switch applies at once, in both directions, and is said once: on the pull that moved it, never on a later one.
    if (changed && rdfIsOn(getSpaceMeta(spaceId)) !== wasOn) sayLayerSwitchedRdf(spaceId, from, networkId, !wasOn);
    // Q-770: a relation the layer holds whose target is missing (or whose space has RDF off) is kept, not dropped: it heals when the target
    // arrives. Until then the space's closure ignores it, and it is named here, read from what the space now runs.
    const effective = changed ? getSpaceMeta(spaceId) : undefined;
    const ignored = effective ? typeClosure(effective.typeSchemas, rdfIsOn(effective)).ignored : [];
    if (ignored.length) {
      log.warn(`Schema for '${peerText(spaceId)}' from ${peerText(from)}: kept but ignored ${peerList(ignored, ', ')}, type relations whose target the space lacks or that need RDF on; they apply once it holds them`);
    }
    // Slice 1 review S1: a layer's own `sameAs` or `differentFrom` beside the fixed one of a space with RDF on is kept as the space's own (the merge
    // never overwrites an own definition, design), so the label reads as the layer says it here: named, never silent.
    const ownFixed = changed ? ownFixedLabelsOf(read.meta.typeSchemas) : [];
    if (ownFixed.length > 0 && rdfIsOn(getSpaceMeta(spaceId))) {
      log.warn(`Schema for '${peerText(spaceId)}' from ${peerText(from)}: defines ${peerList(ownFixed, ', ')} of its own, a label RDF fixes while it is on here; the definition is kept as the space's own, so the label reads as the layer says it`);
    }
    // After the layer is stored: a crash between the two leaves the space unseeded, and the heal takes the same layer again.
    if (seeded !== undefined) markLayerSeeded(networkId, spaceId, seeded);
    return { changed, refused: false };
  } catch (err) {
    log.warn(`Schema from ${peerText(from)} for '${peerText(spaceId)}': ${peerText(err)}`);
    return { changed: false, refused: false };
  }
}

/**
 * The one line a layer's RDF switch is said with (Q-1069): what RDF stops or starts reading. Off keeps the declarations and the fixed edges as plain
 * data; on reads them again, and what was written while off was not checked, so the line names the dry run. The edges are not counted here (the
 * pull path does not ask the store); the line says they are kept.
 */
function sayLayerSwitchedRdf(spaceId: string, from: string, networkId: string, on: boolean): void {
  const relations = relationDeclarationsOf(getSpaceMeta(spaceId)?.typeSchemas).length;
  const counted = `${relations} type relation${relations === 1 ? '' : 's'}`;
  const head = `Schema for '${peerText(spaceId)}' from ${peerText(from)}: network ${peerText(networkId)} switched RDF ${on ? 'on' : 'off'} here`;
  log.warn(on
    ? `${head}; RDF reads ${counted} and any sameAs/differentFrom edges again, and what was written while it was off was not checked against its rules: `
      + `POST /api/spaces/${peerText(spaceId)}/validate-schema (schema_validate, against "current") lists any that break them`
    : `${head}; RDF stops reading ${counted} and any sameAs/differentFrom edges, which are kept as plain data (nothing is deleted)`);
}

/** {@link takeNetworkLayer}, answering only whether the local meta changed: for the stores that carry the whole schema (a passed `space_addition`, an accepted pending space). */
export function acceptNetworkLayer(networkId: string, spaceId: string, incoming: unknown, from: string, seeded?: 'layer'): boolean {
  const taken = takeNetworkLayer(networkId, spaceId, incoming, from, seeded);
  if (taken.refused) log.warn(`Schema from ${peerText(from)} for '${peerText(spaceId)}' refused whole, nothing merged: ${peerText(taken.why)}`);
  return taken.changed;
}
