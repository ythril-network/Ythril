/**
 * Space settings — update (label/meta/dupe rules) and display ordering.
 *
 * The heavy machinery now lives beside this file (A17.7): `vector-index.ts` (Atlas $vectorSearch),
 * `lifecycle.ts` (init/create/remove/wipe/recovery), `rename.ts`, and `_shared.ts`.
 */
import { getConfig, saveConfig } from '../config/loader.js';
import { log, peerText } from '../util/log.js';
import { holdInBackground } from '../util/background-work.js';
import type { Config, SpaceConfig, SpaceMeta, DupeActionRule, DocExtractionMode, ImageLevel, AudioLevel, VideoLevel, TextLevel, RecordTtlWindows, UnknownWriteFieldAnswer } from '../config/types.js';
import type { TokenRights } from '../config/rights-shape.js';
import { isInstanceAdmin } from '../auth/instance-admin.js';
import { actEntryView, spaceActsOfSpace, type ActEntryView } from './space-act-runner.js';
import { normalizeUnknownWriteFields } from '../config/types.js';
import { reconcileSpaceSearchIndexes } from './search-index-presence.js';
import type { ParsedSpaceMeta } from './body-schemas.js';
import { META_VERSION_CAP } from './_shared.js';
import { keepVariationSnapshots } from './schema-snapshot-store.js';
import { sweepAfterMetaWrite } from '../brain/suppression-sweep.js';
import { announceSpaceMetaStored } from './meta-stored-listeners.js';
import { announceSpaceMetaChanged } from './meta-change-listeners.js';
import { assertSchemaWritable } from './schema-write-gate.js';

/**
 * A space's MCP-facing directive, under the one name that still has a store behind it.
 *
 * `description` and `meta.purpose` were two fields for the same thing — `description` was commented
 * "shown to MCP clients as space-level instructions", `purpose` is "injected into MCP instructions at
 * handshake" — and they were served by different tools, so `list_spaces` and `space_meta` disagreed
 * about the same space. Worse, the UI only ever gained an editor for `purpose`, so the field MCP clients
 * actually read was the one no admin could change.
 *
 * `purpose` won because it is the one an operator can edit. `description` was a DERIVED alias for clients
 * that still read it, and it was REMOVED in 3.0 — both doors now refuse a body carrying it
 * (`refuseRemovedDescription`), naming `meta.purpose` so a caller is not left looking the replacement up.
 *
 * A legacy STORED `description` is still lifted into `meta.purpose` at boot by
 * `migrateSpaceDescriptionToPurpose`, and that migration is permanent rather than a release tail: it
 * persists on success and warns *"will retry next boot"* when it cannot, so a config it has never managed to
 * rewrite still carries the old key — and with the input alias refused, an operator cannot re-send the
 * directive under the old name either. See `a-durable-config-migration-stays-wired.test.js`.
 */
export function spacePurpose(space: { meta?: SpaceMeta }): string | undefined {
  const purpose = space.meta?.purpose?.trim();
  return purpose ? purpose : undefined;
}

/**
 * What THIS instance does with a top-level field a brain write to `space` does not take: `'refuse'` for the one stored value
 * `'refuse'`, `'warn'` for everything else (absent, a hand-edited word this build cannot read, a number, `true`).
 *
 * **The one reader.** The judge (`contract/write-accepts.ts`), the audit snapshot of a settings change, the metric label and every
 * projection call this and compare nothing themselves, so a space whose config was edited by hand is judged alike by all of them
 * instead of by whichever tests truthiness. It never throws: an unreadable value is `warn` (and said once at load).
 * What a stored value IS lives in `normalizeUnknownWriteFields` (`config/types.ts`), shared with the writer and the loader.
 */
export function unknownWriteFieldsMode(space: { unknownWriteFields?: unknown } | undefined | null): UnknownWriteFieldAnswer {
  return normalizeUnknownWriteFields(space?.unknownWriteFields) ?? 'warn';
}

/**
 * What a surface that REPORTS a space's settings says of `unknownWriteFields`: `'refuse'` when the space refuses, `undefined` when it
 * warns, so the key is absent from the JSON answer, as the neighbouring settings are (an absent key means the default, and a form reads it
 * as `warn`). `GET /api/spaces`, `list_spaces` and the meta answer all go through this, so a setting a client can write is read back by
 * every door alike and none of them spells the absent-means-warn rule itself; it asks the one reader, `unknownWriteFieldsMode`.
 */
export function unknownWriteFieldsToReport(space: { unknownWriteFields?: unknown } | undefined | null): 'refuse' | undefined {
  return unknownWriteFieldsMode(space) === 'refuse' ? 'refuse' : undefined;
}

/** What a space's own entry says of a deletion, wipe or rename of it that this instance still has to finish. */
export type ActPending = ActEntryView;

/**
 * The `actPending` of a space's entry — for an INSTANCE ADMINISTRATOR only, `undefined` otherwise (bundle-106, design v5 §2.6, W17,
 * X14, X18). `GET /api/spaces` and `list_spaces` both build their entry with it, the way they both read `unknownWriteFieldsToReport`,
 * so neither door spells the rule. It is where an act with no round shows — unnetworked, a subscriber's own, one left after the network
 * was left — beside the network answer's `owedSpaceActs`; every failure sentence and `queued` answer points at one of the two. An
 * instance's debts are not a space reader's business, so a token that only reads the space sees no such field.
 */
export function spaceActPendingField(cfg: Config, spaceId: string, token: { admin?: boolean; rights?: TokenRights | null } | undefined | null): ActPending | undefined {
  if (!token || !isInstanceAdmin(token)) return undefined;
  const entry = spaceActsOfSpace(cfg, spaceId)[0];
  return entry ? actEntryView(entry) : undefined;
}

/** Update mutable fields (label, meta, quotas, ladders) of an existing space in config.
 *  When `meta` is provided the version counter is auto-incremented and the
 *  previous version is pushed to `previousVersions` (capped at META_VERSION_CAP).
 *  `meta` is a `ParsedSpaceMeta` (`Q-216`): this is the store, and what it is handed was parsed by the one body or is made of what
 *  it already holds. Returns the updated SpaceConfig, or null if the space was not found. */
export function updateSpace(
  spaceId: string,
  updates: { label?: string; maxGiB?: number | null; meta?: ParsedSpaceMeta; dupeRules?: DupeActionRule[]; dupeMergeSurvivor?: 'older' | 'newer'; dupeRulesOnInsert?: boolean; recordTtlDays?: number | RecordTtlWindows | null; documentExtraction?: DocExtractionMode | null; imageAnalysis?: ImageLevel | null; audioAnalysis?: AudioLevel | null; videoAnalysis?: VideoLevel | null; textAnalysis?: TextLevel | null; completeLinkage?: boolean; unknownWriteFields?: UnknownWriteFieldAnswer | '' | null },
): SpaceConfig | null {
  const cfg = getConfig();
  const space = cfg.spaces.find(s => s.id === spaceId);
  if (!space) return null;
  // A schema write waits for a standing RDF import of the space (amendment A3): refused before anything of this update is applied.
  if (updates.meta !== undefined) assertSchemaWritable(spaceId);
  if (typeof updates.label === 'string') space.label = updates.label;
  /*
   * `description` used to be folded in here, into `meta.purpose`, so a directive edit took the version bump
   * and the previousVersions snapshot every other meta change gets.
   *
   * It is GONE, and removed rather than left in place because it had become the weaker of two
   * implementations of one rule. `refuseRemovedDescription` 400s any body carrying the field, and it runs in
   * both planners — so no request reaches this arm, and all four internal callers pass `meta`. What was left
   * was a path that silently ACCEPTED what the refusal exists to reject, reachable only by an internal
   * caller going straight to `updateSpace` — which `meta-update.ts` warns is exactly what a tool must not
   * do. A directive written from a removed field, with nothing failing.
   */
  if (updates.maxGiB !== undefined) {
    // null or non-positive clears the cap (unlimited); positive number sets the cap
    space.maxGiB = updates.maxGiB !== null && updates.maxGiB > 0 ? updates.maxGiB : undefined;
  }
  // Duplicate-action rules are local (not governed) — apply immediately.
  if (updates.dupeRules !== undefined) {
    space.dupeRules = updates.dupeRules.length > 0 ? updates.dupeRules : undefined;
  }
  if (updates.dupeMergeSurvivor !== undefined) {
    space.dupeMergeSurvivor = updates.dupeMergeSurvivor;
  }
  if (updates.dupeRulesOnInsert !== undefined) {
    space.dupeRulesOnInsert = updates.dupeRulesOnInsert || undefined;
  }
  // F10 auto-TTL — local operational setting; `in` so an explicit clear (undefined) removes it.
  // The caller has already normalised the shape (`normaliseRecordTtl`): merged over what was stored, buckets
  // cleared, and an all-empty object collapsed to undefined. Re-deciding it here is how the two would drift.
  if ('recordTtlDays' in updates) {
    space.recordTtlDays = updates.recordTtlDays ?? undefined;
  }
  // F11-c per-space extraction-mode override — local operational setting; `in` so an explicit clear removes it.
  if ('documentExtraction' in updates) {
    space.documentExtraction = updates.documentExtraction ?? undefined;
  }
  // The other media ladders, same contract: local/operational, `in` so an explicit clear removes it.
  if ('imageAnalysis' in updates) space.imageAnalysis = updates.imageAnalysis ?? undefined;
  if ('audioAnalysis' in updates) space.audioAnalysis = updates.audioAnalysis ?? undefined;
  if ('videoAnalysis' in updates) space.videoAnalysis = updates.videoAnalysis ?? undefined;
  if ('textAnalysis' in updates) space.textAnalysis = updates.textAnalysis ?? undefined;
  /*
   * What this instance does with a top-level field a write does not take (Q-320) — local, never voted, never replicated, so it is
   * applied here whatever the vote branch does with the meta. `in` so an explicit clear removes the key, and **`'warn'`, `''` and
   * `null` all clear it**: only `'refuse'` is ever stored, so "absent" and "warn" are one state and the audit snapshot (which reads
   * both sides through `unknownWriteFieldsMode`) records no change for a PATCH that changed nothing. `delete`, not `= undefined`: an
   * absent key is what a reader and a round trip through config.json must see.
   */
  if ('unknownWriteFields' in updates) {
    const stored = normalizeUnknownWriteFields(updates.unknownWriteFields);
    if (stored) space.unknownWriteFields = stored; else delete space.unknownWriteFields;
  }
  /*
   * The conversion marker, and it is NOT settable through the space API any more.
   *
   * It was an ordinary reversible setting — turn it off and the 4.x array writes were accepted again,
   * which is what made a single-space conversion a genuine pilot. 5.0 removed the arrays, so turning it
   * off would mean "read my links from a shape that does not exist": `assertLinkRecords` would refuse
   * every link read on that space, and the operator who flipped it would see a working space stop
   * answering.
   *
   * **The assignment stays because the CONVERSION comes through here** — `links-conversion.ts` marks a
   * space by calling this function, which is why this is not simply deleted. What refuses an API caller
   * is the `'nobody'` row in `auth/space-field-rights.ts`, above the instance-admin shortcut, so the
   * refusal is declared in the table the totality gate reads rather than as a branch nothing can see.
   */
  if (updates.completeLinkage !== undefined) space.completeLinkage = updates.completeLinkage || undefined;

  const metaBefore = space.meta;
  if (updates.meta !== undefined) {
    const now = new Date().toISOString();
    const prev = space.meta;
    const prevVersion = prev?.version ?? 0;
    const newVersion = prevVersion + 1;

    // Preserve previous version history (capped)
    const history = prev?.previousVersions ?? [];
    if (prev) {
      const { previousVersions: _drop, ...snapshot } = prev;
      history.unshift({ version: prevVersion, meta: snapshot, updatedAt: prev.updatedAt ?? now });
      if (history.length > META_VERSION_CAP) history.length = META_VERSION_CAP;
    }

    space.meta = {
      ...updates.meta,
      version: newVersion,
      updatedAt: now,
      previousVersions: history.length > 0 ? history : undefined,
    };

    // P6: a change to the type schemas may add or remove filterable `properties.*` paths, so the
    // $vectorSearch indexes must be re-shaped to match. Rebuild off the request path
    // (`waitForReady:false`); `ensureVectorSearchIndex` diffs each index's definition and only
    // touches the ones whose filter-field set actually changed. Gated on the schema genuinely
    // changing so an unrelated meta edit (purpose, tag suggestions) does no index work.
    const schemaChanged = JSON.stringify(prev?.typeSchemas ?? null) !== JSON.stringify(updates.meta.typeSchemas ?? null);
    if (schemaChanged) {
      holdInBackground('search-presence', spaceId, reconcileSpaceSearchIndexes(spaceId, { waitForReady: false }).catch(err =>
        log.warn(`P6: vector filter-field rebuild after schema change on '${peerText(spaceId)}': ${peerText(err)}`)));
    }
  }

  saveConfig(cfg);
  // The schema this meta write stored is kept privately under its fingerprint, with every layer it was built from (Q-735; the per-type
  // files the 6.5 writer put under `schemas/` are retired). Detached: the write never waits for its snapshot.
  if (updates.meta !== undefined) keepVariationSnapshots(spaceId);
  /*
   * What the new meta suppresses holds no vector afterwards — asked for HERE, by the one writer of `space.meta`, so
   * no meta write can skip it (bundle-30 `I5`): a schema route's edit of a space no network carries wrote through
   * here and swept nothing, while the callers that did sweep swept one vote-applied change two or three times. Not
   * awaited, and coalesced per space (`sweepAfterMetaWrite`).
   */
  if (updates.meta !== undefined) sweepAfterMetaWrite(spaceId, space.meta);
  // A new usual unit or mark restamps the converted quantities (Q-992), here for the same reason: no meta write skips it. Announced, not called:
  // the sweep registers itself at the wiring (`bootstrap.ts`), so this writer imports none of what it reads and stays out of its import cycle.
  if (updates.meta !== undefined) announceSpaceMetaStored(spaceId);
  // Q-1002: the meta before and after, for a follower that compares them (a changed usual unit starts its stamp run); announced for the same reason.
  if (updates.meta !== undefined) announceSpaceMetaChanged(spaceId, metaBefore, space.meta);
  return space;
}

/** Reorder spaces in config to match the provided ordered list of IDs.
 *  IDs not present in the list are appended at the end (preserving relative order).
 *  Returns the reordered list of SpaceConfigs, or null if any provided ID is unknown. */
export function reorderSpaces(orderedIds: string[]): SpaceConfig[] | null {
  const cfg = getConfig();
  const idSet = new Set(orderedIds);
  // Validate all provided IDs exist
  for (const id of orderedIds) {
    if (!cfg.spaces.some(s => s.id === id)) return null;
  }
  // Build new order: provided IDs first (in given order), then any remaining spaces
  const reordered: SpaceConfig[] = [];
  for (const id of orderedIds) {
    reordered.push(cfg.spaces.find(s => s.id === id)!);
  }
  for (const space of cfg.spaces) {
    if (!idSet.has(space.id)) reordered.push(space);
  }
  cfg.spaces = reordered;
  saveConfig(cfg);
  return reordered;
}

/**
 * The `description` alias was removed in 3.0, and this is what stops that removal being SILENT.
 *
 * The top-level space bodies are not `.strict()` — they drop an unknown key — so without this a caller who
 * kept sending `description` would get a `200` and no directive written. MCP's `additionalProperties: false`
 * refuses it outright, so the same request would 400 on one door and quietly do nothing on the other: one
 * rule, two implementations, and the weaker one winning silently.
 *
 * It lives in the shared planners because both surfaces reach the store through them, and it names the
 * replacement rather than the removal — a caller reading `description is not a field` has to go and look up
 * what is.
 */
export function refuseRemovedDescription(body: unknown): { status: 400; body: { error: string } } | undefined {
  if (body && typeof body === 'object' && !Array.isArray(body) && 'description' in body) {
    return {
      status: 400,
      body: { error: '`description` was removed in 3.0 — send `meta.purpose` instead. It is the same directive, under the one name that was ever editable.' },
    };
  }
  return undefined;
}
