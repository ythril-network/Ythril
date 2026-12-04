/**
 * The one rule for a space's RDF setting: the base is set once and moves only deliberately (Q-748, design r4 §4.1; owner, 2026-11-18).
 *
 * ## What it prevents
 *
 * The base is the one part of the RDF work that cannot change after release without breaking every address already given out. `meta.rdf` is
 * written by five paths (a door's PATCH and `schema_update`, a passed settings round, a network's layer, the effective-meta recompute, a
 * passed `space_rebase` round), and each merges a meta key by replacing it whole. Any one of them left to its merge would move the base by
 * accident: a settings round carrying another member's base, an older peer's wholesale round that knows no `rdf` and so erases it, a
 * precedence swap putting another network's layer on top. So every one of them asks {@link settleRdf}, and the decision lives here once.
 *
 * ## The rule, per source
 *
 * - `local` (a door): an omitted field is filled from what is stored, and a sent `baseEpoch` is overwritten by the stored one. The first
 *   enable takes `<public url>/ld/<space>/` (no public URL: 400 `rdf_base_needed`, there is no fallback). A different base or vocab is 409
 *   `rdf_base_frozen` naming both, unless `rebase: true`: then, on a space in no network, the base moves and the epoch goes up by one; on a
 *   networked space nothing moves here and a `space_rebase` round is proposed (`proposeRebase`), applied at its deadline. The vocab moves
 *   only with the base.
 *   A door then asks {@link sharedRdfBaseRefusal} of the setting it would leave: a base another space of this instance holds with RDF on is
 *   409 `rdf_base_shared` (slice F), by the comparison the exports use ({@link otherHoldersOfRdfBase}). `settleRdf` itself stays pure.
 * - `settings-round`, `layer`: what arrives never moves a stored base, at any epoch. No `rdf` keeps the stored one. Nothing stored adopts
 *   what arrives (the first enable of a shared space). A different base at a higher epoch for which a passed rebase round is still to land
 *   here is early, and quiet; any other different base at the same or a higher epoch is a named conflict; a lower epoch is a stale copy.
 * - `rebase-round`: a passed round at its deadline sets base, vocab and epoch, once.
 *
 * Pure: the public URL, whether the space is networked and the epochs of the held rounds are handed in.
 */
import { z } from 'zod';
import { BaseIriZ, NamespaceIriZ, RDF_BASE_EPOCH_MAX, RDF_ADOPTED_EPOCH_MAX, type RdfBaseConflict, type RdfSetting } from '@ythril-network/schema';
import type { NetworkConfig, SpaceConfig, VoteRound } from '../config/types.js';
import { defaultBaseFor, defaultVocabFor } from '../rdf/term-iri.js';
import { localToRemote, remoteToLocal } from '../sync/space-map.js';
import { rebaseRoundHeld, rebaseRoundUnapplied } from '../networks/round-state.js';
import { log, NAME_QUOTED, peerText } from '../util/log.js';
import type { TokenRights } from '../config/rights-shape.js';
import { mayReadArea } from '../auth/reachable-spaces.js';
import { SAY_ONCE_WINDOW_MS, warnOnce } from '../util/warn-once.js';

/** Who is writing the setting. */
export type RdfSource = 'local' | 'settings-round' | 'layer' | 'rebase-round';

/** What a writer sends: the setting, and on a door the write-only `rebase` flag. A rebase round sends `{ base, vocab, epoch }`. */
export type RdfIncoming = (Partial<RdfSetting> & { rebase?: true }) | { base: string; vocab: string; epoch: number };

/** What a writer needs that the setting itself does not say. */
export interface RdfSettleContext {
  /** The space's id, for the default base. */
  spaceId?: string;
  /** The operator's public URL; absent when only the loopback fallback exists. */
  publicBaseUrl?: string;
  /** The space is carried by at least one network: a rebase is a round, never a write. */
  networked?: boolean;
  /** The epochs of passed `space_rebase` rounds held here and not yet applied: a layer that already carries one is early, not a conflict. */
  heldRebaseEpochs?: ReadonlySet<number>;
  /** The network a layer or round came from, named in a conflict. */
  networkId?: string;
  /**
   * The names peers offer at the same or a higher epoch (the recorded conflicts of the space, as `rdfBaseConflictOf` reads them): a networked
   * rebase to one of them accepts it, with its vocab.
   */
  offeredBases?: readonly { base: string; vocab?: string; epoch: number }[];
  /**
   * What this instance's own state says of the switch, asked only when an arriving `enabled` differs from the stored one (a network's layer).
   * Absent: the arriving switch is applied, as a pure caller that knows no state expects.
   */
  ownSwitch?: () => ArrivingSwitchState;
}

/** What an arriving switch is held to here: the space's relation declarations, its own fixed-label definitions and whether fixed edges are stored. */
export interface ArrivingSwitchState {
  /** The relation declarations the schema the space runs holds, `kind:Type.field`. */
  declarations: readonly string[];
  /** The fixed labels the schema defines of its own. */
  ownFixed: readonly string[];
  /**
   * Whether `sameAs`/`differentFrom` edges are stored, as a probe made for THIS decision found. `undefined` when none was made, which refuses a
   * switch-off as held: nothing here is remembered from an earlier answer.
   */
  fixedEdgesHeld: boolean | undefined;
  /**
   * Whether the space runs with RDF on now, when the caller knows. A space that already runs the switch asked has nothing to count: it is the
   * state it is in, and a decision that read it as a change would undo an applied switch-off whenever nothing is counted (a restart, an own edit).
   */
  current?: boolean | undefined;
  /** Whether a refusal may name the stored-edge cause (the caller may read records): false says the switch is refused without the cause. */
  nameEdges?: boolean | undefined;
}

/**
 * Why this instance cannot take the switch a network's layer asks, or `undefined` when it can ("my instance is my data": a choice it cannot
 * apply is not applied; it becomes a conflict). Off is refused while the space declares type relations or stores fixed edges (not counted yet
 * is held: the count then runs and the switch is asked again), on while it has an own definition of a fixed label: the refusals the save
 * doors make of the same switch, from the same lists.
 */
export function arrivingSwitchRefusal(storedOn: boolean, asked: boolean, own: ArrivingSwitchState): string | undefined {
  if (asked === storedOn) return undefined;
  if (storedOn) {
    const causes: string[] = [];
    if (own.declarations.length > 0) causes.push(`it declares ${own.declarations.join(', ')}`);
    const edgesBlock = own.current !== false && own.fixedEdgesHeld !== false;
    if (edgesBlock && own.nameEdges !== false) causes.push(own.fixedEdgesHeld === true ? 'it stores sameAs or differentFrom edges' : 'its sameAs and differentFrom edges are not counted yet');
    if (causes.length === 0) return edgesBlock ? 'RDF is not switched off here' : undefined;
    return `RDF is not switched off here: ${causes.join(' and ')}`;
  }
  return own.ownFixed.length > 0 ? `RDF is not switched on here: it has its own ${own.ownFixed.join(' and ')} definition` : undefined;
}

/** A rebase a networked door proposes as a `space_rebase` round. */
export interface RebaseProposal { base: string; vocab: string; epoch: number }

export type RdfSettled =
  | {
    ok: true;
    /** The setting to store (`undefined`: none). */
    rdf: RdfSetting | undefined;
    /** The base moved now: what from, to and at which epoch (audited by the caller). */
    rebased?: { from: string; to: string; epoch: number };
    /** A networked door's rebase, to open as a round. */
    proposeRebase?: RebaseProposal;
    /** A base offered that no round explains. */
    conflict?: RdfBaseConflict;
    /** A networked door's rebase took over a base a peer offered at a higher epoch (`offeredBases`): it lands here alone, no round. */
    acceptedOffer?: true;
  }
  | { ok: false; status: RdfRefusalStatus; code: 'rdf_base_needed' | 'rdf_base_frozen' | 'rdf_base_unchanged'; error: string };

/** The statuses of the setting's refusals: a base that cannot be made is a request the caller fixes; a base that stands is a conflict. */
export const RDF_BASE_NEEDED_STATUS = 400 as const;
export const RDF_BASE_STANDS_STATUS = 409 as const;
export type RdfRefusalStatus = typeof RDF_BASE_NEEDED_STATUS | typeof RDF_BASE_STANDS_STATUS;

/** The setting as stored, with no write-only flag and no undefined keys. */
function clean(r: { enabled?: boolean; base?: string; vocab?: string; baseEpoch?: number }): RdfSetting {
  return {
    enabled: r.enabled === true,
    ...(r.base !== undefined ? { base: r.base } : {}),
    ...(r.vocab !== undefined ? { vocab: r.vocab } : {}),
    ...(r.baseEpoch !== undefined ? { baseEpoch: r.baseEpoch } : {}),
  };
}

/** The local space a `space_rebase` round of `net` is about (the round names it by the NETWORK's id), or `undefined` when not carried there. */
export function rebaseRoundSpaceOf(net: Pick<NetworkConfig, 'spaces' | 'spaceMap'>, round: Pick<VoteRound, 'spaceId'>): string | undefined {
  if (typeof round.spaceId !== 'string') return undefined;
  const local = remoteToLocal(net as NetworkConfig, round.spaceId);
  return net.spaces.includes(local) ? local : undefined;
}

/**
 * The RDF setting of the local space a round of `net` is about (the round names it by the NETWORK's id), or `undefined`: what decides whether
 * a group namespace names the terms the round carries to a peer (`roundForPeer`, review finding 5).
 */
export function roundSpaceRdf(net: Pick<NetworkConfig, 'spaces' | 'spaceMap'>, spaces: readonly SpaceConfig[], round: Pick<VoteRound, 'spaceId'>): RdfSetting | undefined {
  const local = rebaseRoundSpaceOf(net, round);
  return local === undefined ? undefined : spaces.find(s => s.id === local)?.meta?.rdf;
}

/**
 * The epochs of the passed rebase rounds held for `localSpaceId` and not yet applied here ({@link RdfSettleContext.heldRebaseEpochs}): a layer
 * that already carries one of them is early, not a conflict. Read from the networks handed in, nothing else.
 */
export function heldRebaseEpochs(cfg: { networks: readonly NetworkConfig[] }, localSpaceId: string): Set<number> {
  const out = new Set<number>();
  for (const net of cfg.networks) {
    for (const r of net.pendingRounds ?? []) {
      if (rebaseRoundUnapplied(r) && r.rebase && rebaseRoundSpaceOf(net, r) === localSpaceId) out.add(r.rebase.epoch);
    }
  }
  return out;
}

/**
 * Every `space_rebase` round for `localSpaceId` held here at `now` (open, or passed and still to land), over every network, whoever proposed it
 * (`rebaseRoundHeld`). A door refuses another rebase of the space while one is held (`rdf_rebase_pending`).
 */
export function heldRebaseRounds(cfg: { networks: readonly NetworkConfig[] }, localSpaceId: string, now: number): VoteRound[] {
  return cfg.networks.flatMap(net => (net.pendingRounds ?? []).filter(r => rebaseRoundHeld(r, now) && rebaseRoundSpaceOf(net, r) === localSpaceId));
}

/** The code of a base another space of this instance holds with RDF on too (409): refused at the save, and by the exports for a pair that exists. */
export const RDF_BASE_SHARED = 'rdf_base_shared';

/** The longest part of a base a sharing refusal repeats. */
const SHARED_BASE_SHOWN = 120;

/**
 * The OTHER spaces of this instance that hold `base` with RDF on, and which of them `rights` may be told of (instance administration, or
 * `schema: read` on that space: the no-trace rule, a refusal names nothing the caller could not read through the other doors). THE one
 * comparison both the save doors and the exports ask: a space with RDF off holds no address, so it does not count; a space is never its own
 * other. A caller with no rights is told of none.
 */
export function otherHoldersOfRdfBase(cfg: { spaces: readonly SpaceConfig[] }, spaceId: string, base: string, rights: TokenRights | null | undefined):
  { holders: SpaceConfig[]; named: string[] } {
  const holders = cfg.spaces.filter(s => s.id !== spaceId && s.meta?.rdf?.enabled === true && s.meta.rdf.base === base);
  return { holders, named: namedToCaller(holders, rights) };
}

/** Which of `holders` a caller with `rights` may be told of: instance administration, or `schema: read` on that space (the no-trace rule). */
function namedToCaller(holders: readonly SpaceConfig[], rights: TokenRights | null | undefined): string[] {
  return holders.filter(s => mayReadArea(rights, s.id, 'schema')).map(s => s.id);
}

/** The code of a base that starts the base of another space of this instance with RDF on, or is started by it (409): refused at the save. */
export const RDF_BASE_NESTED = 'rdf_base_nested';

/**
 * The OTHER spaces of this instance with RDF on whose base is nested with `base`: one starts the other (never equal: that is a shared base,
 * {@link otherHoldersOfRdfBase}). `/ld/` resolves an address to the space holding the longest base that starts it, so a base inside another's
 * takes every address of the space it sits in, and a base that starts another's is taken from it. Told as {@link otherHoldersOfRdfBase} tells.
 */
export function nestedHoldersOfRdfBase(cfg: { spaces: readonly SpaceConfig[] }, spaceId: string, base: string, rights: TokenRights | null | undefined):
  { holders: SpaceConfig[]; named: string[] } {
  const holders = cfg.spaces.filter(s => {
    const theirs = s.meta?.rdf?.base;
    return s.id !== spaceId && s.meta?.rdf?.enabled === true && typeof theirs === 'string' && theirs !== '' && theirs !== base
      && (theirs.startsWith(base) || base.startsWith(theirs));
  });
  return { holders, named: namedToCaller(holders, rights) };
}

/**
 * The refusal of a SAVE that would give a space an address another space holds (`409 rdf_base_shared`, bundle-269 slice F), or `undefined`.
 * `after` is the setting the write leaves (the settled one; a networked rebase, the base it proposes). Asked of what the write MOVES: a space
 * already on that base with RDF on (a pair a peer's round made, which the exports refuse) is not blocked from a write that leaves it as it is.
 * What arrives from a peer never asks this: it moves no stored base. A base nested with another space's (one starts the other) is refused
 * with its own code, `rdf_base_nested` ({@link nestedHoldersOfRdfBase}).
 */
export function sharedRdfBaseRefusal(cfg: { spaces: readonly SpaceConfig[] }, spaceId: string, stored: RdfSetting | undefined,
  after: { enabled?: boolean; base?: string } | undefined, rights: TokenRights | null | undefined):
  { status: typeof RDF_BASE_STANDS_STATUS; code: typeof RDF_BASE_SHARED | typeof RDF_BASE_NESTED; error: string } | undefined {
  const base = after?.base;
  if (after?.enabled !== true || !base) return undefined;
  if (stored?.enabled === true && stored.base === base) return undefined;
  const { holders, named } = otherHoldersOfRdfBase(cfg, spaceId, base, rights);
  if (holders.length === 0) {
    const nested = nestedHoldersOfRdfBase(cfg, spaceId, base, rights);
    if (nested.holders.length === 0) return undefined;
    return {
      status: RDF_BASE_STANDS_STATUS, code: RDF_BASE_NESTED,
      error: `the RDF base ${peerText(base, { max: SHARED_BASE_SHOWN })} starts, or is started by, the base of another space of this instance with RDF on, so the addresses of one `
        + `would be read as the other's and it is not saved: send a base that neither starts nor is started by another space's${nested.named.length > 0 ? ` (nested with ${nested.named.map(id => `'${peerText(id, { max: NAME_QUOTED })}'`).join(', ')})` : ''}`,
    };
  }
  return {
    status: RDF_BASE_STANDS_STATUS, code: RDF_BASE_SHARED,
    error: `the RDF base ${peerText(base, { max: SHARED_BASE_SHOWN })} is held with RDF on by another space of this instance, so it would give one address two meanings `
      + `and is not saved: send another rdf.base${named.length > 0 ? ` (held by ${named.map(id => `'${peerText(id, { max: NAME_QUOTED })}'`).join(', ')})` : ''}`,
  };
}

/**
 * The conflict a network's layer makes with the base a space holds, or `undefined`: the settle of the layer's `rdf` (source `layer`) over
 * `held`, with the network named and the epochs of the rebase rounds held for the space. Pure.
 */
export function layerRdfConflict(held: RdfSetting | undefined, layer: unknown, ctx: Pick<RdfSettleContext, 'networkId' | 'heldRebaseEpochs' | 'ownSwitch'>): RdfBaseConflict | undefined {
  const offered = layer && typeof layer === 'object' ? (layer as { rdf?: unknown }).rdf : undefined;
  if (!offered || typeof offered !== 'object') return undefined;
  const settled = settleRdf(held, offered as RdfSetting, 'layer', ctx);
  return settled.ok ? settled.conflict : undefined;
}

/**
 * The base conflict that stands for `localSpaceId`, merged over every network holding one, or `undefined`. THE reading the RDF doors ask
 * (409 `rdf_base_conflict`, slice D) and the one an admin's accept is held to: only an offer a CURRENT member of its network still makes
 * counts (review finding 8: a member that left takes its offer with it), each distinct offer once, and only of a network that still carries
 * the space (it leaves with the space, `networks/take-space-out-of-network.ts`). Written by {@link recordRdfOffers}, cleared by a landed or
 * accepted base.
 */
export function rdfBaseConflictOf(cfg: { networks: readonly NetworkConfig[] }, localSpaceId: string): RdfBaseConflict | undefined {
  let held: RdfBaseConflict['held'] | undefined;
  const offered: RdfBaseConflict['offered'] = [];
  const seen = new Set<string>();
  for (const net of cfg.networks) {
    // A network that does not carry the space records nothing about it: an entry left under its id (a config an older build wrote, a hand
    // edit) is no conflict, whatever else it says.
    if (!net.spaces.includes(localSpaceId)) continue;
    const c = net.rdfBaseConflicts?.[localSpaceId];
    if (!c) continue;
    const members = new Set(net.members.map(m => m.instanceId));
    for (const o of c.offered) {
      const key = `${o.base}|${vocabOf(o) ?? ''}|${o.epoch}`;
      // A switch offer contests no base: it is read by `rdfSwitchConflictOf`, and the RDF doors are not blocked by it.
      if ((o.memberId !== undefined && !members.has(o.memberId)) || seen.has(key) || isSwitchOffer(o, c.held)) continue;
      seen.add(key);
      offered.push(o);
      held ??= c.held;
    }
  }
  return held && offered.length > 0 ? { held, offered } : undefined;
}

/**
 * The switches networks ask of `localSpaceId` that this instance's own state refuses, one per network and ask: the named
 * conflict of the switch, beside the base conflict and kept the same way ({@link recordRdfOffers}). RDF stays as it was here.
 */
export function rdfSwitchConflictOf(cfg: { networks: readonly NetworkConfig[] }, localSpaceId: string): { networkId: string; enabled: boolean }[] {
  const out: { networkId: string; enabled: boolean }[] = [];
  for (const net of cfg.networks) {
    const c = net.rdfBaseConflicts?.[localSpaceId];
    if (!net.spaces.includes(localSpaceId) || !c) continue;
    for (const o of c.offered) if (o.enabled !== undefined && isSwitchOffer(o, c.held)) out.push({ networkId: net.id, enabled: o.enabled });
  }
  return out;
}

/**
 * An epoch above `RDF_ADOPTED_EPOCH_MAX` (the schema package's one bound, review finding 8 and lens finding 1) is invalid and refused, whether
 * it comes as an offer, as the first enable of a shared space or in a `space_rebase` round: a peer can never push the space to the maximum,
 * where the next rebase could not be proposed. Said once per network and member per window.
 */
const offerRefused = warnOnce<string>({ max: 50, every: SAY_ONCE_WINDOW_MS });

/** One offer, as {@link recordRdfOffers} takes it. */
type RdfOffer = { base: string; vocab?: string; epoch: number; enabled?: boolean };

/**
 * THE writer of a space's recorded base conflicts beside `net` (review finding 8). Replaces what `memberId` offered before (`undefined`: the
 * network's layer, which names no member) with `offers`, then keeps only offers that still stand against `held`, that a current member makes
 * (an offer naming no member is the layer's) and whose epoch is within {@link RDF_ADOPTED_EPOCH_MAX}, in one stable order. Writes, and answers
 * true, only when what is stored changes: two members offering two bases do not cause a save per sync.
 */
export function recordRdfOffers(net: NetworkConfig, localSpaceId: string, held: RdfSetting | undefined, memberId: string | undefined, offers: readonly RdfOffer[]): boolean {
  const before = net.rdfBaseConflicts?.[localSpaceId];
  let next: RdfBaseConflict | undefined;
  if (held?.base) {
    const members = new Set(net.members.map(m => m.instanceId));
    const fresh = offers.filter((o) => {
      if (o.epoch <= RDF_ADOPTED_EPOCH_MAX) return true;
      offerRefused(`${net.id}:${memberId ?? 'layer'}`, () => log.warn(`network ${peerText(net.id)}: ${memberId === undefined ? 'its layer' : `member ${peerText(memberId)}`} `
        + `offers an RDF base at epoch ${o.epoch}, above the highest a network may offer (${RDF_ADOPTED_EPOCH_MAX}); refused as invalid`));
      return false;
    });
    const offered = [
      ...(before?.offered ?? []).filter(o => o.memberId !== memberId),
      ...fresh.map(o => ({ networkId: net.id, ...(memberId !== undefined ? { memberId } : {}), base: o.base, vocab: vocabOf(o)!, epoch: o.epoch,
        ...(o.enabled !== undefined ? { enabled: o.enabled } : {}) })),
    ].filter(o => (o.memberId === undefined || members.has(o.memberId)) && o.epoch <= RDF_ADOPTED_EPOCH_MAX && offerStands(o, held))
      .sort((a, b) => `${a.memberId ?? ''}|${a.base}|${a.vocab ?? ''}|${a.epoch}`.localeCompare(`${b.memberId ?? ''}|${b.base}|${b.vocab ?? ''}|${b.epoch}`));
    if (offered.length > 0) next = { held: { base: held.base, vocab: vocabOf(held)!, epoch: held.baseEpoch ?? 0 }, offered };
  }
  if (JSON.stringify(before) === JSON.stringify(next)) return false;
  const kept = { ...(net.rdfBaseConflicts ?? {}) };
  if (next) kept[localSpaceId] = next; else delete kept[localSpaceId];
  net.rdfBaseConflicts = Object.keys(kept).length > 0 ? kept : undefined;
  return true;
}

/**
 * Does an offered base still stand against what the space `held` holds: another base at the same or a higher epoch. A lower epoch is a stale
 * copy, and the same base agrees.
 */
function offerStands(o: { base: string; vocab?: string; epoch: number; enabled?: boolean }, held: RdfSetting): boolean {
  // A switch offer stands while it differs from the switch the space holds (it is the ask this instance did not take).
  const otherSwitch = o.enabled !== undefined && o.enabled !== (held.enabled === true);
  return o.epoch >= (held.baseEpoch ?? 0) && (o.base !== held.base || vocabOf(o) !== vocabOf(held) || otherSwitch);
}

/** Whether a recorded offer is the switch a layer asked and this instance did not take, at the base the space holds: it contests no base. */
const isSwitchOffer = (o: { base: string; vocab?: string; enabled?: boolean }, held: { base: string; vocab?: string }): boolean =>
  o.enabled !== undefined && o.base === held.base && vocabOf(o) === vocabOf(held);

/** The vocab of a setting or an offer: its own, or the default under its base (the vocab travels with the base, review finding 3). */
function vocabOf(r: { base?: string; vocab?: string }): string | undefined {
  return r.vocab ?? (r.base ? defaultVocabFor(r.base) : undefined);
}

/**
 * Record `conflict` (a passed settings round's, review finding 2) beside `net` for `localSpaceId` as `memberId`'s offer, through
 * {@link recordRdfOffers}: a computed conflict is recorded, never dropped. Returns whether the stored state changed.
 */
export function recordRdfConflict(net: NetworkConfig, localSpaceId: string, conflict: RdfBaseConflict, memberId?: string): boolean {
  const held: RdfSetting = { enabled: true, base: conflict.held.base, ...(conflict.held.vocab ? { vocab: conflict.held.vocab } : {}), baseEpoch: conflict.held.epoch };
  return recordRdfOffers(net, localSpaceId, held, memberId, conflict.offered);
}

/** The most spaces one served `rdfBases` map may name: far above any network's spaces, and a bound on what a peer can make this instance read. */
export const SERVED_RDF_BASES_MAX = 1_000;
/** The longest network space id a served `rdfBases` key may be. */
const SERVED_SPACE_KEY_MAX = 200;

/** One space's base as a member serves it beside its vote list: read by the setting's own validators, never taken as it came. */
const ServedRdfBaseZ = z.object({ base: BaseIriZ, vocab: NamespaceIriZ.optional(), baseEpoch: z.number().int().min(0).max(RDF_BASE_EPOCH_MAX) }).strip();

/** The network types whose members exchange `rdfBases`: the voted ones, which pull no schema layer (pub/sub and braintree have the layer). */
const VOTED_NETWORK_TYPES: ReadonlySet<string> = new Set(['closed', 'club', 'democratic']);

/**
 * What this member serves a peer of `net` beside its vote list (Q-748; owner, 2026-11-19, "tell it, do not move it"): each space `net` carries
 * here with RDF on, under the NETWORK's id for it, as `{ base, vocab, baseEpoch }`: the vocab travels with the base. Nothing for a space with
 * RDF off.
 */
export function servedRdfBasesOf(net: Pick<NetworkConfig, 'spaces' | 'spaceMap'>, spaces: readonly SpaceConfig[]): Record<string, { base: string; vocab: string; baseEpoch: number }> {
  const out: Record<string, { base: string; vocab: string; baseEpoch: number }> = {};
  for (const local of net.spaces) {
    const rdf = spaces.find(s => s.id === local)?.meta?.rdf;
    if (rdf?.enabled !== true || !rdf.base) continue;
    out[localToRemote(net as NetworkConfig, local)] = { base: rdf.base, vocab: vocabOf(rdf)!, baseEpoch: rdf.baseEpoch ?? 0 };
  }
  return out;
}

/**
 * Compare what a peer of the voted network `net` serves (`served`, its `rdfBases`, untrusted) with the bases this member holds, and record or
 * clear the conflicts beside `net` (`rdfBaseConflicts`). Mutates `net`; returns whether it changed anything. Never throws.
 *
 * - Another base or vocab at the SAME or a HIGHER epoch, for a space this member carries with RDF on, records `memberId`'s offer naming `net`
 *   (review findings 2, 3). Nothing lands: the admin accepts the offered names (or a rebase round lands) and the conflict clears.
 * - Offers are kept PER MEMBER (review finding 8): what `memberId` serves replaces what it offered before, so a member that serves the held
 *   names again (or a lower epoch) withdraws its offer, and one that leaves the network takes it with it; the conflict stands while any
 *   offer stands. An epoch above {@link RDF_ADOPTED_EPOCH_MAX} is refused as invalid. Nothing is written unless what is stored changes.
 * - A higher epoch for which a passed rebase round is still to land here is early, not a conflict.
 * - What is served is read by the setting's validators and bounded first; an entry no door would accept is left out, and a list that is not
 *   one (an older build serves none) is nothing.
 * - Pub/sub and braintree are left to their layers.
 */
export function takeServedRdfBases(net: NetworkConfig, spaces: readonly SpaceConfig[], served: unknown, memberId?: string): boolean {
  if (!VOTED_NETWORK_TYPES.has(net.type)) return false;
  const entries = served && typeof served === 'object' && !Array.isArray(served) ? Object.entries(served as Record<string, unknown>) : [];
  if (entries.length > SERVED_RDF_BASES_MAX) return false;
  let changed = false;
  for (const local of net.spaces) {
    const held = spaces.find(s => s.id === local)?.meta?.rdf;
    const on = held?.enabled === true && held.base ? held : undefined;
    const key = localToRemote(net, local);
    const raw = on && key.length <= SERVED_SPACE_KEY_MAX ? entries.find(([k]) => k === key)?.[1] : undefined;
    const offers: RdfOffer[] = [];
    if (raw !== undefined) {
      // A value no door would accept is left out, unsaid: an older or a hostile peer's text is never quoted back.
      const offer = ServedRdfBaseZ.safeParse(raw);
      if (offer.success) {
        const early = offer.data.baseEpoch > (on?.baseEpoch ?? 0) && heldRebaseEpochs({ networks: [net] }, local).has(offer.data.baseEpoch);
        if (!early) offers.push({ base: offer.data.base, vocab: vocabOf(offer.data)!, epoch: offer.data.baseEpoch });
      }
    }
    if (recordRdfOffers(net, local, on, memberId, offers)) changed = true;
  }
  return changed;
}

/** Settle `incoming` against `stored` for `source`. Never throws. */
export function settleRdf(stored: RdfSetting | undefined, incoming: RdfIncoming | undefined, source: RdfSource, ctx: RdfSettleContext = {}): RdfSettled {
  if (incoming === undefined) return { ok: true, rdf: stored };
  if (source === 'rebase-round') return settleRound(stored, incoming as RebaseProposal);
  const sent = incoming as Partial<RdfSetting> & { rebase?: true };
  return source === 'local' ? settleLocal(stored, sent, ctx) : settleArriving(stored, sent, ctx);
}

function settleRound(stored: RdfSetting | undefined, round: RebaseProposal): RdfSettled {
  if ((stored?.baseEpoch ?? -1) >= round.epoch) return { ok: true, rdf: stored };
  const rdf = clean({ enabled: stored?.enabled ?? true, base: round.base, vocab: round.vocab, baseEpoch: round.epoch });
  return { ok: true, rdf, ...(stored?.base ? { rebased: { from: stored.base, to: round.base, epoch: round.epoch } } : {}) };
}

function settleLocal(stored: RdfSetting | undefined, sent: Partial<RdfSetting> & { rebase?: true }, ctx: RdfSettleContext): RdfSettled {
  const enabled = sent.enabled ?? stored?.enabled ?? false;
  if (!stored?.base) {
    // The first set: a sent base is taken; an enable without one takes the instance's public address, and there is no fallback.
    let base = sent.base;
    if (base === undefined && enabled) {
      if (!ctx.publicBaseUrl || ctx.spaceId === undefined) {
        return { ok: false, status: RDF_BASE_NEEDED_STATUS, code: 'rdf_base_needed', error: 'RDF needs a base address for this space, and this instance has no public URL: '
          + 'set the instance\'s publicUrl (or PUBLIC_BASE_URL), or send meta.rdf.base with the address the space\'s records should have (ending in "/")' };
      }
      base = defaultBaseFor(ctx.publicBaseUrl, ctx.spaceId);
    }
    if (base === undefined) return { ok: true, rdf: clean({ enabled }) };
    return { ok: true, rdf: clean({ enabled, base, vocab: sent.vocab ?? defaultVocabFor(base), baseEpoch: 0 }) };
  }
  const epoch = stored.baseEpoch ?? 0;
  const heldVocab = stored.vocab ?? defaultVocabFor(stored.base);
  const baseMoves = sent.base !== undefined && sent.base !== stored.base;
  const vocabMoves = sent.vocab !== undefined && sent.vocab !== heldVocab;
  // The names a peer of a voted network offers at the same or a higher epoch (a recorded conflict) are ACCEPTED here, at their epoch and with
  // THEIR vocab, with no round: the network already moved (or the two members enabled RDF apart), and this member's admin takes them over
  // (owner, 2026-11-19: "tell it, do not move it"). A vocab the admin sends must be the offered one; the offered vocab is never replaced by
  // the default under the base (review finding 3).
  const offer = sent.rebase === true && ctx.networked && sent.base !== undefined
    ? ctx.offeredBases?.find(o => o.base === sent.base && o.epoch >= epoch && (sent.vocab === undefined || sent.vocab === vocabOf(o))
      && (o.base !== stored.base || vocabOf(o) !== heldVocab))
    : undefined;
  if (offer) {
    return {
      ok: true, acceptedOffer: true,
      rdf: clean({ enabled, base: offer.base, vocab: vocabOf(offer), baseEpoch: offer.epoch }),
      rebased: { from: stored.base, to: offer.base, epoch: offer.epoch },
    };
  }
  if (!baseMoves && !vocabMoves) {
    if (sent.rebase === true) {
      return { ok: false, status: RDF_BASE_STANDS_STATUS, code: 'rdf_base_unchanged', error: `rdf.rebase asks for a new base, and ${sent.base ?? stored.base} is the base this space already has: send a different rdf.base` };
    }
    return { ok: true, rdf: clean({ ...stored, enabled }) };
  }
  if (sent.rebase !== true || !baseMoves) {
    const offered = baseMoves ? sent.base! : sent.vocab!;
    const held = baseMoves ? stored.base : heldVocab;
    return { ok: false, status: RDF_BASE_STANDS_STATUS, code: 'rdf_base_frozen', error: `this space's RDF ${baseMoves ? 'base' : 'vocab'} is ${held} and is not changed by an ordinary write (${offered} was sent): `
      + (baseMoves ? 'send rdf.rebase: true with the new base to change it deliberately; every address the space gave out changes with it' : 'the vocab moves only with the base: send a new rdf.base with rdf.rebase: true') };
  }
  const next: RebaseProposal = { base: sent.base!, vocab: sent.vocab ?? defaultVocabFor(sent.base!), epoch: epoch + 1 };
  if (ctx.networked) return { ok: true, rdf: clean({ ...stored, enabled }), proposeRebase: next };
  return {
    ok: true,
    rdf: clean({ enabled, base: next.base, vocab: next.vocab, baseEpoch: next.epoch }),
    rebased: { from: stored.base, to: next.base, epoch: next.epoch },
  };
}

/**
 * The switch an arriving setting leaves here: what it asks, unless this instance's own state refuses it (`ownSwitch`), when RDF stays as it was.
 * `refused` is the ask that was not taken, kept as the offer it makes ({@link RdfBaseConflict}, `enabled`) beside any base conflict.
 */
function arrivingSwitch(stored: RdfSetting | undefined, sent: Partial<RdfSetting>, ctx: RdfSettleContext): { enabled: boolean; refused?: boolean } {
  const held = stored?.enabled === true;
  const asked = sent.enabled ?? held;
  if (asked === held || ctx.ownSwitch === undefined) return { enabled: asked };
  return arrivingSwitchRefusal(held, asked, ctx.ownSwitch()) === undefined ? { enabled: asked } : { enabled: held, refused: asked };
}

function settleArriving(stored: RdfSetting | undefined, sent: Partial<RdfSetting>, ctx: RdfSettleContext): RdfSettled {
  const switched = arrivingSwitch(stored, sent, ctx);
  if (!stored?.base) {
    const enabled = switched.enabled;
    // The first enable adopts what arrives, and so is bounded as an offer is (lens finding 1): an epoch a peer could never have reached is
    // not adopted, base and vocab with it, and the space stays as it was until a valid setting arrives.
    if ((sent.baseEpoch ?? 0) > RDF_ADOPTED_EPOCH_MAX) {
      offerRefused(`${ctx.networkId ?? 'settings'}:first-enable`, () => log.warn(`${ctx.networkId === undefined ? 'a settings round' : `network ${peerText(ctx.networkId)}`} `
        + `sends a first RDF base at epoch ${sent.baseEpoch}, above the highest a member takes (${RDF_ADOPTED_EPOCH_MAX}); refused as invalid`));
      return { ok: true, rdf: clean({ enabled }) };
    }
    return { ok: true, rdf: clean({ ...sent, enabled }) };
  }
  const kept = clean({ ...stored, enabled: switched.enabled });
  const heldEpoch = stored.baseEpoch ?? 0;
  const held = { base: stored.base, vocab: vocabOf(stored)!, epoch: heldEpoch };
  // The ask this instance did not take, as an offer at the base it holds (it contests no base): the named conflict beside the network.
  const refusedOffer = switched.refused === undefined ? [] : [{
    ...(ctx.networkId ? { networkId: ctx.networkId } : {}), base: held.base, vocab: held.vocab, epoch: heldEpoch, enabled: switched.refused,
  }];
  const settled = (offered: RdfBaseConflict['offered']): RdfSettled => (offered.length === 0 ? { ok: true, rdf: kept } : { ok: true, rdf: kept, conflict: { held, offered } });
  // The vocab travels with the base (review finding 3): the same base with another vocab differs too.
  if (sent.base === undefined || (sent.base === stored.base && vocabOf(sent) === vocabOf(stored))) return settled(refusedOffer);
  const offeredEpoch = sent.baseEpoch ?? 0;
  if (offeredEpoch < heldEpoch) return settled(refusedOffer);
  if (offeredEpoch > heldEpoch && ctx.heldRebaseEpochs?.has(offeredEpoch)) return settled(refusedOffer);
  return settled([
    { ...(ctx.networkId ? { networkId: ctx.networkId } : {}), base: sent.base, vocab: vocabOf(sent)!, epoch: offeredEpoch },
    ...refusedOffer,
  ]);
}
