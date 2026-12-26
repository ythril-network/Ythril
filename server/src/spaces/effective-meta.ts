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
import { effectiveMeta, replicatedMetaOf } from '../sync/replicated-meta.js';
import { PER_TYPE_META_FIELD } from './meta-fields.js';
import { HIERARCHY_SIZE_MAX, rdfIsOn, relationDeclarationsOf } from '@ythril-network/schema/internal';
import { log, peerList, peerText } from '../util/log.js';
import { derivedFromStored, type ParsedSpaceMeta, type ParsedTypeSchema } from './body-schemas.js';
import { updateSpace } from './spaces.js';
import { applyingWhatTheNetworkDecided, assertSchemaWritable } from './schema-write-gate.js';
import { layersFor } from './network-layers.js';
import { keepMarksOfLayer } from './keep-marks-of-layer.js';
import { keepLayerSnapshot } from './schema-snapshot-store.js';
import { heldRebaseEpochs, layerRdfConflict, recordRdfOffers } from './rdf-settle.js';
import { getSpaceMeta, kindsNotRead } from './schema-validation.js';

export { layersFor };

/**
 * The edge types the network layers of `spaceId` declare, laid by precedence, and none for a space with no layer: what a door that judges the
 * own definitions alone hands the schema refusal (`layerEdges`), so an own sub-label of a label only a layer declares is not `sub-label-missing`
 * (Q-778 A7).
 */
export function layerEdgeTypesOf(spaceId: string): Readonly<Record<string, unknown>> | undefined {
  const layers = layersFor(getConfig(), spaceId);
  return layers.length === 0 ? undefined : effectiveMeta(undefined, layers).typeSchemas?.edge;
}

/**
 * Whether `spaceId` runs RDF once its own definitions say `enabled` (SU2): a network's layer takes the switch at once and outranks the own
 * definitions, so what a door sends is the own value, and the space runs what the layers leave of it. A space that holds no layer runs what is sent.
 */
export function rdfRunsWhenOwnSwitchIs(space: Pick<SpaceConfig, 'id' | 'ownMeta'> | undefined, enabled: boolean): boolean {
  // A space with no own definitions set apart holds no layer (the config is asked only when one may exist: a planner of a write reads none otherwise).
  if (!space?.ownMeta) return enabled;
  const layers = layersFor(getConfig(), space.id);
  if (layers.length === 0) return enabled;
  return rdfIsOn(effectiveMeta({ ...space.ownMeta, rdf: { ...space.ownMeta.rdf, enabled } }, layers));
}

/**
 * Rebuild `space.meta` from `ownMeta` and the layers; writes only when it changed. @returns whether it did.
 *
 * `says`: whether a move of the RDF switch is said as the networks' doing. A door's own edit of the own definitions says none (it is no network's, and the
 * door answers its own `warnings` row); everything a network decided says it.
 *
 * `persist` says the CALLER changed stored state (a layer, the own definitions) that must be saved even when the
 * effective meta comes out the same. Without it an unchanged recompute writes nothing — this runs for every space
 * on every sync cycle, and a full config rewrite per call is the write loop this repo has been bitten by before.
 *
 * A layer's RDF switch applies here, in this synchronous recompute, in both directions (Q-1069): switching off keeps the declarations and the
 * `sameAs`/`differentFrom` edges as plain data, so nothing is left to hold it for.
 */
export function recomputeEffectiveMeta(spaceId: string, persist = false, says = true): boolean {
  const cfg = getConfig();
  const space = cfg.spaces.find(s => s.id === spaceId);
  if (!space) return false;
  const layers = layersFor(cfg, spaceId);
  if (!layers.length && !space.ownMeta) return false;
  // The first layer is when the space's own definitions are set apart: until then `meta` is all its own.
  // Without the server's own counters: the version and history belong to `meta`, which `updateSpace` keeps.
  const setApart = !space.ownMeta;
  if (setApart) space.ownMeta = replicatedMetaOf(space.meta) as SpaceMeta;
  const next = effectiveMeta(space.ownMeta!, layers);
  // Q-748: a base adopted from a network (nothing was stored here) becomes this instance's own, so it outlives the layer: a member that
  // leaves keeps the base it took. One the own definitions already hold is never replaced (the settle kept it).
  if (next.rdf?.base && !space.ownMeta!.rdf?.base) { space.ownMeta = { ...space.ownMeta!, rdf: next.rdf }; persist = true; }
  if (recordRdfConflicts(cfg, spaceId, next.rdf)) persist = true;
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
  // Q-1069 (review L4): the switch is compared here, where every way a network's schema reaches the space ends (a pull, a passed round, an
  // operator's reorder, a space leaving a network), so each says it once and none can forget to.
  const wasOn = rdfIsOn(space.meta);
  updateSpace(spaceId, { meta: derivedFromStored(next) });
  if (says) sayRdfSwitched(spaceId, next, wasOn);
  sayNotRead(spaceId);
  return true;
}

/**
 * The one line a change of the schema is said with when its types or labels inherit more than the limit in all (Q-1256): it is stored as it was sent, and what
 * they say of one another is not read. A save is refused for it, so only a schema that networks send, or layers that are too large together, come here.
 */
function sayNotRead(spaceId: string): void {
  const meta = getSpaceMeta(spaceId), kinds = meta ? kindsNotRead(meta) : [];
  if (kinds.length === 0) return;
  const named = kinds.map(kind => (kind === 'edge' ? 'edge labels' : `${kind} types`));
  log.warn(`Schema for '${peerText(spaceId)}': the ${peerList(named, ' and the ')} inherit more from each other than the limit of ${peerText(HIERARCHY_SIZE_MAX.toLocaleString('en-US'))} in all. `
    + 'What they declare of one another is kept and not read, so each stands for itself alone, until a version of the schema under the limit arrives');
}

/**
 * The one line a switch of RDF made by what a network sent is said with (Q-1069): what RDF stops or starts reading, said when the effective meta
 * moved the switch (`wasOn` against `runs`) and never when it left it. Off keeps the declarations and the fixed edges as plain data; on reads
 * them again, and what was written while off was not checked, so the line names the dry run. The edges are not counted here (a recompute
 * does not ask the store); the line says they are kept.
 */
function sayRdfSwitched(spaceId: string, runs: SpaceMeta, wasOn: boolean): void {
  const on = rdfIsOn(runs);
  if (on === wasOn) return;
  const relations = relationDeclarationsOf(runs.typeSchemas).length;
  const counted = `${relations} type relation${relations === 1 ? '' : 's'}`;
  const head = `Schema for '${peerText(spaceId)}': what the networks send switched RDF ${on ? 'on' : 'off'} here`;
  log.warn(on
    ? `${head}; RDF reads ${counted} and any sameAs/differentFrom edges again, and what was written while it was off was not checked against its rules: `
      + `POST /api/spaces/${peerText(spaceId)}/validate-schema (schema_validate, against "current") lists any that break them`
    : `${head}; RDF stops reading ${counted} and any sameAs/differentFrom edges, which are kept as plain data (nothing is deleted)`);
}

/**
 * Q-748: record, beside each network carrying `spaceId`, a base its layer offers that no held rebase round explains, and clear one that no
 * longer stands. @returns whether any network changed.
 */
function recordRdfConflicts(cfg: Config, spaceId: string, held: SpaceMeta['rdf']): boolean {
  const epochs = heldRebaseEpochs(cfg, spaceId);
  let changed = false;
  for (const net of cfg.networks) {
    const layer = net.schemaLayers?.[spaceId];
    // A network that sends no layer (a voted one) records its conflicts from what its peers serve (`takeServedRdfBases`); not this walk's.
    if (layer === undefined) continue;
    const conflict = layerRdfConflict(held, layer, { networkId: net.id, heldRebaseEpochs: epochs });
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
  return writeOwnMetaEdit(spaceId, edit, false);
}

/**
 * The same edit of the own definitions as `commitOwnMetaEdit` makes, for what the NETWORK decided (a passed `meta_change` round, the proposer's own
 * edit): applied while an RDF import stands on the space, since a round that is not applied is lost on this member (second review F3). A door never
 * calls this; its edit is `commitOwnMetaEdit`, which meets the import's gate.
 */
export function applyDecidedOwnMetaEdit(spaceId: string, edit: (base: SpaceMeta) => ParsedSpaceMeta): SpaceConfig | null {
  return applyingWhatTheNetworkDecided(() => writeOwnMetaEdit(spaceId, edit, true));
}

/**
 * Rebuild the effective meta of a space whose network membership changed (it left a network, which took its layer with it). What the network
 * decided is applied while an RDF import stands, as a passed round is (second review F3); the operator's own reorder of the layers is
 * `recomputeEffectiveMeta`, which meets the gate.
 */
export function recomputeAfterMembershipChange(spaceId: string): boolean {
  return applyingWhatTheNetworkDecided(() => recomputeEffectiveMeta(spaceId, true));
}

/** `decided`: the edit is what a network decided (a passed round's own edit), so a move of the switch is said as the network's; a door's edit says none (SU2). */
function writeOwnMetaEdit(spaceId: string, edit: (base: SpaceMeta) => ParsedSpaceMeta, decided: boolean): SpaceConfig | null {
  const space = getConfig().spaces.find(s => s.id === spaceId);
  if (!space) return null;
  if (!space.ownMeta) {
    // No layer yet, so the edit is the effective meta itself: a passed round's own edit that moves the switch is said here, as the recompute below says it.
    const wasOn = rdfIsOn(space.meta);
    const edited = edit(space.meta ?? {});
    const written = updateSpace(spaceId, { meta: edited });
    if (decided) sayRdfSwitched(spaceId, edited, wasOn);
    return written;
  }
  space.ownMeta = replicatedMetaOf(edit(space.ownMeta)) as SpaceMeta;
  recomputeEffectiveMeta(spaceId, true, decided);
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
