/**
 * A space's meta once networks send it schema: its OWN definitions, each network's LAYER, and the EFFECTIVE meta
 * everything reads (`F-39.2`).
 *
 * ## Why this exists
 *
 * F-39.1 merged an arriving meta straight into `space.meta`. With one network that is enough; with two it loses the
 * one thing the owner's rule needs — which definition came from where — so the instance could neither apply a
 * precedence nor send each network only its own (owner decision 2026-09-25, option A). So:
 *
 * - `net.schemaLayers[spaceId]` — each network's governed meta, as last received from it;
 * - `space.ownMeta` — this instance's own definitions, kept apart from the first time a layer arrives. Absent means
 *   `meta` is all its own, which is every space until then, so no migration;
 * - `space.meta` — the EFFECTIVE meta, own ⊕ layers in precedence, which every existing reader goes on reading.
 *
 * ## The one rule a caller must not skip
 *
 * Once `ownMeta` exists, an edit that writes `space.meta` directly is lost at the next recompute, which rebuilds
 * `meta` from `ownMeta` and the layers. So an edit goes through `commitOwnMetaEdit`, which edits `ownMeta` and
 * recomputes. A passed `meta_change` is such an edit.
 */
import { isDeepStrictEqual } from 'node:util';
import type { Config, SpaceConfig, SpaceMeta } from '../config/types.js';
import { getConfig, saveConfig } from '../config/loader.js';
import { rdfIsOn } from '@ythril-network/schema';
import { relationDeclarationsOf } from '@ythril-network/schema/internal';
import { effectiveMeta, replicatedMetaOf, ownSwitchOf, type HeldSwitchState, type MetaLayer } from '../sync/replicated-meta.js';
import { askFixedEdges } from './rdf-layer-switch.js';
import { PER_TYPE_META_FIELD } from './meta-fields.js';
import { derivedFromStored, type ParsedSpaceMeta, type ParsedTypeSchema } from './body-schemas.js';
import { updateSpace } from './spaces.js';
import { applyingWhatTheNetworkDecided, assertSchemaWritable } from './schema-write-gate.js';
import { layersFor } from './network-layers.js';
import { keepMarksOfLayer } from './keep-marks-of-layer.js';
import { keepLayerSnapshot } from './schema-snapshot-store.js';
import { heldRebaseEpochs, layerRdfConflict, recordRdfOffers } from './rdf-settle.js';

export { layersFor };

/**
 * Rebuild `space.meta` from `ownMeta` and the layers; writes only when it changed. @returns whether it did.
 *
 * `persist` says the CALLER changed stored state (a layer, the own definitions) that must be saved even when the
 * effective meta comes out the same. Without it an unchanged recompute writes nothing — this runs for every space
 * on every sync cycle, and a full config rewrite per call is the write loop this repo has been bitten by before.
 *
 * `counted` is the answer of a probe of the stored fixed edges made FOR this recompute (`countWhenSwitchOffIsAsked`), the one thing a network's ask
 * to switch RDF off waits on. Without it the space keeps the switch it runs while a layer asks another, and starts that probe: nothing is kept from an
 * earlier answer, so a restart, an own edit or a reorder cannot flip the switch, and a stored edge cannot be missed.
 */
export function recomputeEffectiveMeta(spaceId: string, persist = false, counted?: { fixedEdgesHeld: boolean }): boolean {
  const cfg = getConfig();
  const space = cfg.spaces.find(s => s.id === spaceId);
  if (!space) return false;
  const layers = layersFor(cfg, spaceId);
  if (!layers.length && !space.ownMeta) return false;
  // The first layer is when the space's own definitions are set apart: until then `meta` is all its own.
  // Without the server's own counters: the version and history belong to `meta`, which `updateSpace` keeps.
  const setApart = !space.ownMeta;
  if (setApart) space.ownMeta = replicatedMetaOf(space.meta) as SpaceMeta;
  // A layer's ask for the RDF switch is held to this instance's own state: what the space runs now, and the stored fixed edges a probe made for this
  // recompute found (`rdf-layer-switch.ts`).
  const switchState: HeldSwitchState = { current: rdfIsOn(space.meta), fixedEdgesHeld: counted?.fixedEdgesHeld };
  const next = effectiveMeta(space.ownMeta!, layers, switchState);
  if (counted === undefined) countWhenSwitchOffIsAsked(spaceId, layers, next);
  // Q-748: a base adopted from a network (nothing was stored here) becomes this instance's own, so it outlives the layer: a member that
  // leaves keeps the base it took. One the own definitions already hold is never replaced (the settle kept it).
  if (next.rdf?.base && !space.ownMeta!.rdf?.base) { space.ownMeta = { ...space.ownMeta!, rdf: next.rdf }; persist = true; }
  if (recordRdfConflicts(cfg, spaceId, next, switchState)) persist = true;
  if (isDeepStrictEqual(replicatedMetaOf(next), replicatedMetaOf(space.meta))) {
    if (setApart || persist) saveConfig(cfg);
    return false;
  }
  // A layer may have turned suppression on (bundle-30 `R5`): `updateSpace` sweeps what the new meta suppresses — every
  // way a network changes the meta ends here, and swept nothing, so the space reported its records suppressed and
  // went on ranking them by meaning.
  //
  // The effective meta is DERIVED: the own definitions laid under each layer, every one of which was parsed when it was stored
  // (`derivedFromStored`, the named trusted source). Nothing arrives here from outside.
  updateSpace(spaceId, { meta: derivedFromStored(next) });
  return true;
}

/**
 * The switch the highest-precedence layer that states one asks for, or `undefined` when none does: the one `effectiveMeta` ends on when every
 * layer's ask is applied.
 */
function askedSwitchOf(layers: readonly MetaLayer[]): boolean | undefined {
  for (const { meta } of layers) {
    const enabled = (meta as { rdf?: { enabled?: unknown } } | undefined)?.rdf?.enabled;
    if (typeof enabled === 'boolean') return enabled;
  }
  return undefined;
}

/**
 * When a layer asks RDF off of a space that runs it on and no relation declaration refuses it, start the probe of the stored fixed edges that
 * decides it (detached), and recompute with its answer: the switch applies only when none is stored. Asked only while the asked switch differs from
 * the one the space runs and the edges are the one thing left to learn; an unchanged layer, or one that asks what the space runs, asks nothing.
 */
function countWhenSwitchOffIsAsked(spaceId: string, layers: readonly MetaLayer[], effective: SpaceMeta): void {
  if (askedSwitchOf(layers) !== false || !rdfIsOn(effective)) return;
  if (relationDeclarationsOf(effective.typeSchemas).length > 0) return;
  askFixedEdges(spaceId, held => { applyingWhatTheNetworkDecided(() => recomputeEffectiveMeta(spaceId, false, { fixedEdgesHeld: held })); });
}

/**
 * Q-748: record, beside each network carrying `spaceId`, a base its layer offers that no held rebase round explains, and clear one that no
 * longer stands. @returns whether any network changed.
 */
function recordRdfConflicts(cfg: Config, spaceId: string, effective: SpaceMeta, switchState: HeldSwitchState): boolean {
  const held = effective.rdf;
  const epochs = heldRebaseEpochs(cfg, spaceId);
  let changed = false;
  for (const net of cfg.networks) {
    const layer = net.schemaLayers?.[spaceId];
    // A network that sends no layer (a voted one) records its conflicts from what its peers serve (`takeServedRdfBases`); not this walk's.
    if (layer === undefined) continue;
    // The switch a layer asks is held to the state the recompute held it to: the one reading, `ownSwitchOf`.
    const conflict = layerRdfConflict(held, layer, { networkId: net.id, heldRebaseEpochs: epochs, ownSwitch: ownSwitchOf(effective, switchState) });
    // The layer's offer names no member; the members' own offers (a voted network's served bases) are left as they stand (review finding 8).
    if (recordRdfOffers(net, spaceId, held, undefined, conflict?.offered ?? [])) changed = true;
  }
  return changed;
}

/**
 * Record what network `networkId` sends for `spaceId`, then recompute. @returns whether the effective meta changed.
 *
 * Takes a `ParsedSpaceMeta` only (`Q-216`): a layer that arrived without being parsed was stored here, and `effectiveMeta` then
 * dropped it when it no longer parsed — silently, so a member held a layer it did not run. `unread` names what this release left
 * out of the layer as the network sent it (R6-7), bounded; it is local state, kept so `space_schema_layers` can say a layer is
 * partly unread and why.
 */
export function storeNetworkLayer(networkId: string, spaceId: string, meta: ParsedSpaceMeta, unread: readonly string[] = []): boolean {
  const net = getConfig().networks.find(n => n.id === networkId);
  if (!net) return false;
  // What was left out of the layer is kept beside it, and only written when it changes.
  if (!isDeepStrictEqual(net.schemaLayerUnread?.[spaceId] ?? [], unread)) {
    const kept = { ...(net.schemaLayerUnread ?? {}) };
    if (unread.length > 0) kept[spaceId] = [...unread]; else delete kept[spaceId];
    net.schemaLayerUnread = Object.keys(kept).length > 0 ? kept : undefined;
    saveConfig(getConfig());
  }
  // The same layer again — every cycle, for a network whose schema did not change — is nothing to do and nothing to write.
  // A property the layer states without its mark keeps the mark this space runs on: a member before the mark strips it from what it serves and proposes.
  const held = getConfig().spaces.find(s => s.id === spaceId);
  meta = keepMarksOfLayer(meta, net.schemaLayers?.[spaceId] as Partial<SpaceMeta> | undefined, held?.ownMeta ?? held?.meta);
  // An ask for RDF off this instance has not applied stands while it differs from what the space runs: asked again at every read of the layer,
  // before the early return below that the same layer takes (a probe it would otherwise never get), so it applies once the stored edges that
  // blocked it are gone. Nothing is asked of a layer that asks what the space runs.
  if (held) countWhenSwitchOffIsAsked(spaceId, layersFor(getConfig(), spaceId), held.meta ?? {});
  if (isDeepStrictEqual(net.schemaLayers?.[spaceId], meta)) return false;
  (net.schemaLayers ??= {})[spaceId] = meta;
  // What the network sent is applied while an RDF import stands (second review F3): not a door's write, and a layer stored but not recomputed is
  // found equal on the next pull and never applied.
  const changed = applyingWhatTheNetworkDecided(() => recomputeEffectiveMeta(spaceId, true));
  // The layer as received is a schema version of its own: kept privately under its fingerprint (`origin: 'layer'`), which is also the
  // fingerprint this space stamps with while it adds nothing to the layer (Q-735). Detached; the housekeeping cycle repairs a miss.
  keepLayerSnapshot(networkId, spaceId, meta);
  return changed;
}

/**
 * Apply an edit of this instance's own definitions. Before any layer exists this is a plain write of `meta`; after,
 * it edits `ownMeta` and recomputes, so the edit survives the next layer arriving.
 *
 * The edit answers a `ParsedSpaceMeta` (`Q-216`): what it returns is what is stored, so it is either parsed by the call that made it
 * or made of what this store already holds (`withType`, `withoutType`).
 */
export function commitOwnMetaEdit(spaceId: string, edit: (base: SpaceMeta) => ParsedSpaceMeta): SpaceConfig | null {
  const space = getConfig().spaces.find(s => s.id === spaceId);
  if (!space) return null;
  assertSchemaWritable(spaceId);
  return writeOwnMetaEdit(spaceId, edit);
}

/**
 * The same edit of the own definitions as `commitOwnMetaEdit` makes, for what the NETWORK decided (a passed `meta_change` round, the proposer's own
 * edit): applied while an RDF import stands on the space, since a round that is not applied is lost on this member (second review F3). A door never
 * calls this; its edit is `commitOwnMetaEdit`, which meets the import's gate.
 */
export function applyDecidedOwnMetaEdit(spaceId: string, edit: (base: SpaceMeta) => ParsedSpaceMeta): SpaceConfig | null {
  return applyingWhatTheNetworkDecided(() => writeOwnMetaEdit(spaceId, edit));
}

/**
 * Rebuild the effective meta of a space whose network membership changed (it left a network, which took its layer with it). What the network
 * decided is applied while an RDF import stands, as a passed round is (second review F3); the operator's own reorder of the layers is
 * `recomputeEffectiveMeta`, which meets the gate.
 */
export function recomputeAfterMembershipChange(spaceId: string): boolean {
  return applyingWhatTheNetworkDecided(() => recomputeEffectiveMeta(spaceId, true));
}

function writeOwnMetaEdit(spaceId: string, edit: (base: SpaceMeta) => ParsedSpaceMeta): SpaceConfig | null {
  const space = getConfig().spaces.find(s => s.id === spaceId);
  if (!space) return null;
  if (!space.ownMeta) return updateSpace(spaceId, { meta: edit(space.meta ?? {}) });
  space.ownMeta = replicatedMetaOf(edit(space.ownMeta)) as SpaceMeta;
  recomputeEffectiveMeta(spaceId, true);
  return getConfig().spaces.find(s => s.id === spaceId) ?? null;
}

/**
 * `meta` with type `name` of kind `kind` set to `def` — the single-type upsert, as an own-definitions edit. `def` is parsed
 * (`parseTypeSchema`) and the rest is `meta` as it is stored, so the result is a parsed meta.
 */
export function withType(meta: SpaceMeta, kind: string, name: string, def: ParsedTypeSchema): ParsedSpaceMeta {
  const types = meta[PER_TYPE_META_FIELD as 'typeSchemas'] as Record<string, Record<string, unknown>> | undefined;
  return derivedFromStored({ ...meta, [PER_TYPE_META_FIELD]: { ...types, [kind]: { ...(types?.[kind] ?? {}), [name]: def } } } as SpaceMeta);
}

/** `meta` without type `name` of kind `kind`. A type a network layer defines returns at the next recompute. */
export function withoutType(meta: SpaceMeta, kind: string, name: string): ParsedSpaceMeta {
  const types = meta[PER_TYPE_META_FIELD as 'typeSchemas'] as Record<string, Record<string, unknown>> | undefined;
  const { [name]: _gone, ...kept } = types?.[kind] ?? {};
  return derivedFromStored({ ...meta, [PER_TYPE_META_FIELD]: { ...types, [kind]: kept } } as SpaceMeta);
}
