/**
 * The schema fingerprint a record is stamped with, and the meta it was checked against, read TOGETHER (Q-734, Q-736, bundle-265).
 *
 * ## What it prevents
 *
 * A record stamped with `schemaFingerprint` claims it conforms, as stored, to the schema with that fingerprint. A writer that read the meta to
 * validate with and, later, asked for the fingerprint separately could stamp a record with a schema a concurrent meta write stored between the
 * two reads, which the record was never checked against. Here the pair is one synchronous read (`readMetaForWrite`): `meta` is what the write
 * validates with (the stored meta with its library `$ref`s resolved, the form `getSpaceMeta` answers) and `stamp` is the fingerprint and text
 * of the very stored object `meta` was made from. The stamping op is computed from that pair and the write's own check (`stampOp`), so a meta
 * of another provenance cannot be handed in, and it THROWS on a pair with no stamp (a hand-built one) instead of writing nothing.
 *
 * ## What a fingerprint is
 *
 * `sha256(utf8(T))`, `T = schemaFingerprintTextOf(inlineResolvableRefs(stored))` (`@ythril-network/schema/internal`): the schema alone, keys
 * sorted, empty kinds left out, every resolvable library `$ref` inlined. No meta and an empty meta are the empty schema, which has a fixed
 * fingerprint (stored stamps outlive a build). A server's VARIATION of a space is its effective meta (own definitions laid under each network's
 * layer); a variation that adds nothing to a layer has the layer's text, so it has the layer's fingerprint by content, with no rule.
 *
 * ## The memo
 *
 * Making `T` costs milliseconds on a large meta and every write asks. It is memoised on the STORED object (a meta write stores a new one, so a
 * changed schema is a miss) and checked against the library: the memo keeps the library definition each `$ref` resolved to, and a definition
 * that is no longer the same object (every library save stores new entry objects) is a miss. A space that holds no `$ref` never reads the library.
 *
 * ## What else lives here
 *
 * The bounded set of fingerprints known to have a snapshot row (`knownHeld`), so the per-write backstop costs no I/O after the first write of a
 * fingerprint. A content-addressed row's text never changes; the row goes only when the snapshot sweep removes it, and the sweep forgets it here
 * first (`forgetHeld`, which moves the space's `heldGeneration` so a write in flight cannot note it held again). And `variationOf`, what the snapshot writer
 * keeps for a space (`schema-snapshot-store.ts`): the variation's stamp, each layer's, and the links between them.
 *
 * Imports `getConfig` and the two ref resolvers in one direction: `schema-validation.ts` imports nothing from here, so `getSpaceMeta` is untouched
 * and no import cycle forms.
 */
import { schemaFingerprintTextOf, SCHEMA_FINGERPRINT_FIELD, isSchemaFingerprint, withRdfFixedDefinitions, type LabelReadings } from '@ythril-network/schema/internal';
import { labelReadingsFor } from './schema-closure-memo.js';
import type { KnowledgeType, SpaceMeta } from '../config/types.js';
import {
  convertedKeyOf, convertedOp, convertedOpOfUpdated, foldConvertedOp, foldConvertedIfMoved, type StampedMeta, type ConvertedOp, type LandedEra,
} from '../brain/converted-values.js';
import { eraPlannedUnder, type EraOf } from './quantities-in-usual-unit.js';
import { useHeldSnapshots } from './unitless-unit.js';
import { owedUnitSet } from '../brain/unit-stamp-on-touch.js';
import { getConfig } from '../config/loader.js';
import { inlineResolvableRefs, resolveMetaRefs, libraryRefsOf, refsUnchanged, type HeldLibraryRefs } from './schema-validation.js';
import { servedMetaFor } from '../sync/replicated-meta.js';
import { layersFor } from './network-layers.js';
import { findSpace } from './space-lookup.js';
import { LruMap } from '../util/lru-map.js';
import { KeyGenerations } from '../util/key-generations.js';
import { log, peerText } from '../util/log.js';
import { startInBackground } from '../util/background-work.js';
import { sha256Hex } from '../util/sha256-hex.js';

/** A schema version: its fingerprint and the canonical text the fingerprint is the hash of. */
export interface Stamp {
  readonly fp: string;
  readonly text: string;
}

/** What a write validates with, and the stamp of the stored meta that came from: one read, never two. */
export interface MetaForWrite {
  readonly meta: SpaceMeta | undefined;
  readonly stamp: Stamp;
}

/** What a write's schema check answered, as far as the stamp needs it: a record conforms when the check found nothing. */
export interface SchemaCheckOutcome {
  readonly all: readonly unknown[];
}

/** The field a record carries its stamp in: spelled once, in `@ythril-network/schema` (`schema-fingerprint.ts`), and re-exported here for the writers. */
export { SCHEMA_FINGERPRINT_FIELD, isSchemaFingerprint };

/**
 * The fingerprint a stored document carries, or `undefined` when it carries none or its stamp is not fingerprint-shaped (no version). The one
 * reading of a stored record's stamp: the export's carried set and the stamp judge ask it, so neither reads a malformed stamp as a version.
 */
export function carriedStampOf(doc: unknown): string | undefined {
  const fp = typeof doc === 'object' && doc !== null ? (doc as Readonly<Record<string, unknown>>)[SCHEMA_FINGERPRINT_FIELD] : undefined;
  return isSchemaFingerprint(fp) ? fp : undefined;
}

/** How a log line names a schema fingerprint: its first 12 hex characters, the one length every line uses, so a grep for one finds them all. */
export const fpPrefix = (fp: string): string => fp.slice(0, 12);

/** The op that removes the stamp: what every write spreads that changes schema-relevant content without a conforming validation. */
export const UNSTAMP: { readonly $unset: { readonly [SCHEMA_FINGERPRINT_FIELD]: '' } } = Object.freeze({ $unset: Object.freeze({ [SCHEMA_FINGERPRINT_FIELD]: '' as const }) });

/** `$set` of the stamp when the written record conforms, else {@link UNSTAMP}. */
export type StampOp = { readonly $set: { readonly [SCHEMA_FINGERPRINT_FIELD]: string } } | typeof UNSTAMP;

interface Memo {
  /** Each stored `$ref` type and the library definition it resolved to when the stamp was made. */
  readonly refs: HeldLibraryRefs;
  readonly stamp: Stamp;
}

const memo = new WeakMap<object, Memo>();

const stampOfText = (text: string): Stamp => Object.freeze({ fp: sha256Hex(text), text });

/**
 * The empty schema: no meta at all, and one with no type and no rule. Its text is held on every instance with no row anywhere; every reader
 * of that text (the version reads, the sync door) reads it here, never spells `schemaFingerprintTextOf(undefined)` again.
 */
const EMPTY: Stamp = stampOfText(schemaFingerprintTextOf(undefined));
export { EMPTY as EMPTY_SCHEMA_STAMP };

/**
 * The stamp of a STORED meta object (an effective meta, a stored layer, an own meta): memoised on the object and checked against the library
 * per `$ref` (`refsUnchanged`, the one check the effective meta's memo makes too).
 */
function stampOf(stored: SpaceMeta | undefined): Stamp {
  if (!stored) return EMPTY;
  const held = memo.get(stored);
  if (held && refsUnchanged(held.refs)) return held.stamp;
  const refs = libraryRefsOf(stored);
  // Q-769: the text is the schema the space's records are judged by, so a space with RDF on has the fixed definitions in it (merged after the
  // send form, which never carries them): its fingerprint moves exactly when the switch does, and a space never switched keeps today's.
  const stamp = stampOfText(schemaFingerprintTextOf(withRdfFixedDefinitions(inlineResolvableRefs(stored))));
  memo.set(stored, { refs, stamp });
  return stamp;
}

/** The canonical schema text of `meta`: what its snapshot row stores whole (`schema-snapshot-store.ts`), and what its fingerprint is the hash of. */
export function schemaTextOf(meta: SpaceMeta | undefined): string {
  return stampOf(meta).text;
}

/** The stored meta of `spaceId`, read once. */
const storedMetaOf = (spaceId: string): SpaceMeta | undefined => findSpace(spaceId)?.meta;

/**
 * The meta a write of `spaceId` validates with and the stamp it may write, from ONE synchronous read of the stored meta. `meta` is
 * `undefined` for a space with no schema, and the stamp is then the empty schema's.
 */
export function readMetaForWrite(spaceId: string, planned?: object): MetaForWrite {
  /*
   * `planned`: a pair `planMetaFor` made for this space, handed in by a trusted planner caller (`brain/write-plan/trust.ts`). The write judges
   * and stamps with it in place of the stored meta, through this one read, so every question of the write and its stamp come from one pair.
   * A pair of another provenance or another space is refused, never used.
   */
  if (planned !== undefined) {
    const made = plans.get(planned);
    if (made?.spaceId !== spaceId) {
      throw new Error(`readMetaForWrite: the plan schema handed in was made for ${made === undefined ? 'no known space' : `space '${made.spaceId}'`}, `
        + `not for space '${spaceId}'; a plan schema comes from planMetaFor(spaceId, typeSchemas)`);
    }
    return made.write;
  }
  const stored = storedMetaOf(spaceId);
  const write: MetaForWrite = { meta: stored ? resolveMetaRefs(stored) : undefined, stamp: stampOf(stored) };
  spaceOfWrite.set(write, spaceId);
  return write;
}

/**
 * How the schema of `spaceId` reads its edge labels (an inverse name, a symmetric label) now, for a caller that only RESOLVES spellings and judges
 * nothing against the schema. An UNSTAMP writer (`brain/relink-references.ts`) removes the stamp and validates nothing, so it must not hold the pair
 * {@link readMetaForWrite} hands a writer (`every-record-writer-stamps-unstamps-or-keeps-the-schema-fingerprint` reads a held pair as a writer that
 * validates and forgets to stamp); the one question it has of the schema is how a label is spelled, and this answers it. The readings are
 * memoised per schema version (`labelReadingsFor`); neither half of the pair read here is kept.
 */
export function labelReadingsOfSpace(spaceId: string): LabelReadings {
  return labelReadingsFor(readMetaForWrite(spaceId));
}

/** The pairs {@link planMetaFor} made, each with the space it was proposed for: a pair of no known provenance is refused by its users. */
const plans = new WeakMap<object, { readonly spaceId: string; readonly write: MetaForWrite }>();

/**
 * The pair a write judges and stamps with when an import PROPOSES type schemas that are not stored yet (bundle-270, slice S4): the space's
 * stored meta with its `typeSchemas` replaced by `typeSchemas`, and the stamp of exactly that object, in one step, so a record judged by the
 * proposed schema is stamped with the proposed schema's fingerprint and never with the stored one's.
 *
 * Only the type schemas are proposed: validation mode, strict linkage and every other space-level field stay the stored space's (amendment
 * A7: the schema-from-RDF door writes type schemas only), so a planner that asks the stored space whether it is strict asks the same question
 * this pair answers.
 *
 * The per-write snapshot backstop (`stampOp`) is armed only when the proposed schema IS the stored one (equal fingerprints): a dry plan judged
 * by a schema that is not stored keeps no snapshot of it, and a commit after the schema was stored keeps one as any write does.
 */
export function planMetaFor(spaceId: string, typeSchemas: SpaceMeta['typeSchemas']): MetaForWrite {
  const stored = storedMetaOf(spaceId);
  const proposed: SpaceMeta = { ...(stored ?? {}), typeSchemas: typeSchemas ?? {} } as SpaceMeta;
  const write: MetaForWrite = { meta: resolveMetaRefs(proposed), stamp: stampOf(proposed) };
  plans.set(write, { spaceId, write });
  if (write.stamp.fp === stampOf(stored).fp) spaceOfWrite.set(write, spaceId);
  return write;
}

/**
 * The fingerprint of a configured space's variation now, from the stored meta it holds: what GET meta and `space_meta` answer as
 * `schemaFingerprint`, the same one `readMetaForWrite` stamps with.
 */
export function schemaFingerprintOf(space: { readonly meta?: SpaceMeta } | undefined): string {
  return stampOf(space?.meta).fp;
}

// ── The op a write spreads ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Which space a pair was read for, so the backstop below knows where to keep its snapshot without a third field on the pair. */
const spaceOfWrite = new WeakMap<MetaForWrite, string>();

/**
 * The per-write backstop's call into the snapshot writer, which imports this module: a static import back would be a runtime cycle, so the writer is
 * imported when a stamp first needs it (once; the module is cached after). Never a hook the writer installs as a side effect of being imported: such a
 * hook was called with `?.`, so a process that had not loaded the writer stamped records whose snapshot nobody kept, and said nothing. A writer that
 * cannot be loaded is a broken build, said at error. The import and the keep it starts are background work of kind `kg-snapshot` under the space
 * (`util/background-work.ts`), so a wait for the space's snapshot keeps covers the import too.
 */
function keepStampedSnapshotLater(spaceId: string, stamp: Stamp): void {
  // `.then(store => …)`, not `const store = await import(…)`: the call graph the door-parity probes walk reads an awaited import as the writer's
  // namespace, and would then count the meta parse the snapshot keep reaches as the request body schema of every route that stamps a write.
  startInBackground('kg-snapshot', spaceId, () => import('./schema-snapshot-store.js').then(store => store.keepStampedSnapshot(spaceId, stamp),
    (err: unknown) => log.error(`Schema snapshot writer could not be loaded, so the snapshot of fingerprint ${peerText(fpPrefix(stamp.fp))} of space '${peerText(spaceId)}' `
      + `was not kept: ${peerText(err)}`)));
}

/**
 * The op a validating write spreads into its update: `$set` of the pair's fingerprint when the check found nothing (the written record
 * conforms as stored), {@link UNSTAMP} otherwise. An insert that does not conform simply carries no field.
 *
 * The per-write backstop rides here: a stamp whose fingerprint has no known snapshot row schedules one, detached, from the very text it
 * stamped with, so the snapshot a record names is kept even when the schema has moved on since.
 *
 * @throws when `write` carries no stamp: a pair that did not come from {@link readMetaForWrite} would write nothing and say nothing.
 */
export function stampOp(write: MetaForWrite, check: SchemaCheckOutcome): StampOp {
  if (!write?.stamp?.fp) {
    throw new Error('stampOp: the meta it was handed carries no stamp. A write stamps only from the pair readMetaForWrite(spaceId) answered, '
      + 'so the fingerprint is the one of the schema the record was checked against.');
  }
  if (check.all.length > 0) return UNSTAMP;
  const spaceId = spaceOfWrite.get(write);
  if (spaceId !== undefined && !knownHeld(spaceId, write.stamp.fp)) keepStampedSnapshotLater(spaceId, write.stamp);
  return { $set: { [SCHEMA_FINGERPRINT_FIELD]: write.stamp.fp } } as StampOp;
}

/**
 * {@link stampOp} for a write that lands on a version it re-read (`writeAtReadVersion`): the stamp only when the stored version the write
 * lands on is the one the check validated (`at.readSeq === validatedSeq`). A row that moved in between is written without a conforming
 * validation of what it lands on, so the stamp is removed (DI-4).
 */
export function stampOpIfUnmoved(at: { readonly readSeq: number | null }, validatedSeq: number | null, write: MetaForWrite, check: SchemaCheckOutcome): StampOp {
  if (at.readSeq !== validatedSeq) {
    if (!write?.stamp?.fp) return stampOp(write, check);   // the same refusal of a hand-built pair
    return UNSTAMP;
  }
  return stampOp(write, check);
}

/**
 * Fold `op` into the `$set` and `$unset` a write builds, taking the field out of the other one, so the stamp is never set and unset by one
 * write (Mongo refuses that) and a retried attempt replaces what an earlier attempt folded in.
 */
export function foldStampOp(op: StampOp, $set: Record<string, unknown>, $unset: Record<string, unknown>): void {
  if ('$set' in op) {
    $set[SCHEMA_FINGERPRINT_FIELD] = op.$set[SCHEMA_FINGERPRINT_FIELD];
    delete $unset[SCHEMA_FINGERPRINT_FIELD];
  } else {
    $unset[SCHEMA_FINGERPRINT_FIELD] = '';
    delete $set[SCHEMA_FINGERPRINT_FIELD];
  }
}

/** What `op` sets, as a map a write spreads (empty for {@link UNSTAMP}). */
export const stampSetOf = (op: StampOp): Readonly<Record<string, string>> => ('$set' in op ? op.$set : {});

/** What `op` removes, as a map a write's `$unset` spreads (empty for a stamp); its keys are what a re-key takes as `alsoUnset`. */
export const stampUnsetOf = (op: StampOp): Readonly<Record<string, ''>> => ('$unset' in op ? op.$unset : {});

/**
 * The record a write ANSWERS with, carrying the stamp as the write's folded `$set`/`$unset` left it: the stored stamp when one was set, none
 * when it was removed. An answer built from the record as read would otherwise name a stamp the write just took away.
 */
export function carryStamp<T extends object>(answer: T, $set: Readonly<Record<string, unknown>>, $unset: Readonly<Record<string, unknown>>): T {
  const out = answer as Record<string, unknown>;
  if (SCHEMA_FINGERPRINT_FIELD in $set) out[SCHEMA_FINGERPRINT_FIELD] = $set[SCHEMA_FINGERPRINT_FIELD];
  else if (SCHEMA_FINGERPRINT_FIELD in $unset) delete out[SCHEMA_FINGERPRINT_FIELD];
  return answer;
}

// ── The meta in force when a write lands (the converted value, Q-992) ──────────────────────────────────────────────────────────────────────

/**
 * Whether the pair a write computed its converted value from is still the meta in force: asked per write, under the position the write holds,
 * through the function this returns (one live read per call here, shared by every pair asked of it).
 *
 * Answers the pair in force (to state the value from, through `convertedOp`) when its converted key is not the key of `from`, else `undefined`:
 * the same schema, or another with the same marks, table and companion declarations, has the same values, and costs one fingerprint comparison.
 * Judged by `convertedKeyOf`, the key the sweep stamps its marker by, so a write and the sweep agree on what a change is.
 *
 * ## What it prevents
 *
 * The sweep (`converted-sweep.ts`) restamps what is STORED when a key changes and waits only for writes that hold a position. A write that read
 * the old meta but has not yet taken a position (a bulk plan made before its commit) lands after the sweep ended and keeps the old value, and
 * nothing heals it. Asked under the position, a write that sees the new key restates itself; one that sees the old key holds a position the
 * sweep waits for. It lives here, with `readMetaForWrite`, because the writers import this module and the sweep's imports are not theirs.
 *
 * @throws what `convertedKeyOf` throws: a table that cannot load refuses the write, as it refuses every other that states a value.
 */
export function convertedInForce(spaceId: string): (from: StampedMeta) => StampedMeta | undefined {
  let live: MetaForWrite | undefined;
  let liveKey: string | undefined;
  // Per call, never kept: the key depends on the table this instance loaded, which a later call may find changed.
  const keyOf = new Map<string, string>();
  return (from) => {
    live ??= readMetaForWrite(spaceId);
    if (live.stamp.fp === from.stamp.fp) return undefined;
    liveKey ??= convertedKeyOf(live.meta);
    let key = keyOf.get(from.stamp.fp);
    if (key === undefined) { key = convertedKeyOf(from.meta); keyOf.set(from.stamp.fp, key); }
    return key === liveKey ? undefined : live;
  };
}

/**
 * The converted op (Q-992) of `record` by the meta in force now, for a write that keeps a stored row's body and checks nothing, so it holds no pair of
 * its own and no stamp (a Review that keeps an orphaned fork). It sets or unsets `_converted` and never the schema fingerprint.
 *
 * ## What it prevents
 *
 * Such a writer read `readMetaForWrite` itself to state the value, which made it look like a stamper to `every-record-writer-stamps-unstamps-or-keeps-the-schema-fingerprint`
 * (a KEEP writer reaches none of the stamp surface): the read is here, with the pair's other reader, and the writer says only what it writes.
 */
export async function convertedOpNow(
  spaceId: string, kind: KnowledgeType, record: object, eraFor: (pair: StampedMeta) => Promise<EraOf>,
): Promise<ConvertedOp> {
  const pair = readMetaForWrite(spaceId);
  // Q-1002: the kept body's unit-less values are in the unit of its own era, read under the pair the value is stated from.
  return convertedOp(pair, kind, record, await eraFor(pair));
}

/**
 * The `properties` a keep that checks nothing writes whole to leave the kept row's unit-less values with the units its stamp's era holds (as every
 * writer's `$set` does), or `null` when none is owed. A keep that stated only the converted value (`convertedOpNow`) left the values unit-less to a run that
 * never stamps a row it kept (lens sweep B, S-B9). Read here, with the pair's other reader, for the reason `convertedOpNow` is.
 */
export async function ownedUnitsNow(spaceId: string, kind: KnowledgeType, record: object): Promise<Record<string, unknown> | null> {
  return (await owedUnitSet(spaceId, readMetaForWrite(spaceId), kind, record, undefined, [])).properties;
}

/**
 * {@link foldConvertedIfMoved} for an update that also lands after the meta moved: the value of the row the attempt lands on (the row the check
 * validated, or the one `readLanded` reads when it moved), stated from the meta in force when the attempt writes, whatever fields the update names.
 * Every update path that lands through `writeAtReadVersion` calls this, inside the attempt, so its hold is the one the check is made under.
 * Answers whether the attempt may write.
 *
 * Q-1002: under a meta that moved, the unit-less values the update leaves are in the usual unit of the meta it was checked with (`write`): the
 * writer wrote every unit the record owed under it (`owedUnitSet`). A row that moved and whose properties the update does not set holds its
 * values in its own era (`landedEra`, read by the row's stamp under `write`), which wins over that.
 */
export async function foldConvertedAtLanding(
  spaceId: string, at: { readonly readSeq: number | null }, validated: object & { readonly seq?: number | null },
  write: StampedMeta, kind: KnowledgeType, readLanded: () => Promise<object | null>,
  $set: Record<string, unknown>, $unset: Record<string, unknown>, landedEra: LandedEra,
): Promise<boolean> {
  const inForce = convertedInForce(spaceId)(write);
  if (inForce === undefined) return foldConvertedIfMoved(at, validated, write, kind, readLanded, $set, $unset, landedEra);
  const moved = at.readSeq !== (validated.seq ?? null);
  const landed = moved ? await readLanded() : validated;
  if (landed === null) return false;
  const planned = eraPlannedUnder(write.meta, kind);
  const own = moved && !('properties' in $set) ? (await landedEra(landed))(landed) : {};
  foldConvertedOp(convertedOpOfUpdated(inForce, kind, landed, $set, $unset, (left) => ({ ...planned(left), ...own })), $set, $unset);
  return true;
}

// ── What the snapshot writer keeps for a space ──────────────────────────────────────────────────────────────────────────────────────────

/** What a snapshot of a variation was built from: its own definitions, each layer it received, and what it serves each network. */
export interface SnapshotLinks {
  own: string;
  layers: { networkId: string; fp: string }[];
  served: { networkId: string; fp: string }[];
}

/** A space's variation now: its stamp, the links of its snapshot, and each network layer's own stamp. */
export interface Variation {
  stamp: Stamp;
  links: SnapshotLinks;
  layers: { networkId: string; stamp: Stamp }[];
}

/** The variation of `spaceId` as the config holds it now, or `undefined` for a space that is not configured. */
export function variationOf(spaceId: string): Variation | undefined {
  const cfg = getConfig();
  const space = cfg.spaces.find(s => s.id === spaceId);
  if (!space) return undefined;
  const layers = layersFor(cfg, spaceId).map(l => ({ networkId: l.networkId, meta: l.meta as SpaceMeta }));
  const own = space.ownMeta ?? space.meta;
  return {
    stamp: stampOf(space.meta),
    links: {
      own: stampOf(own).fp,
      layers: layers.map(l => ({ networkId: l.networkId, fp: stampOf(l.meta).fp })),
      served: layers.map(l => ({ networkId: l.networkId, fp: stampOf(servedMetaFor(space, l)).fp })),
    },
    layers: layers.map(l => ({ networkId: l.networkId, stamp: stampOf(l.meta) })),
  };
}

/** The stamp of one stored network layer (what `storeNetworkLayer` just stored). */
export function layerStampOf(layer: SpaceMeta): Stamp {
  return stampOf(layer);
}

// ── The fingerprints known to have a snapshot row ───────────────────────────────────────────────────────────────────────────────────────

/** The most fingerprints remembered per space; the oldest noted is forgotten past it, and the next write of it asks the store again. */
const HELD_PER_SPACE = 256;
const held = new Map<string, LruMap<string, true>>();

/** The empty schema's fingerprint: what a space with no type and no rule stamps with. */
export const EMPTY_SCHEMA_FINGERPRINT = EMPTY.fp;

/**
 * Is a snapshot of `fp` known to be held for `spaceId`? `false` is "not known", never "absent". The empty schema is always held, by every
 * instance and with no row: its text is fixed, so a space that never had a schema keeps nothing and no member ever needs to fetch it.
 */
export function knownHeld(spaceId: string, fp: string): boolean {
  return fp === EMPTY.fp || held.get(spaceId)?.peek(fp) === true;
}

/** Record that `spaceId` holds a snapshot row of `fp` (it was written, or found): the most recently noted, the oldest forgotten past the bound. */
export function noteHeld(spaceId: string, fp: string): void {
  let known = held.get(spaceId);
  if (!known) held.set(spaceId, known = new LruMap<string, true>(HELD_PER_SPACE));
  known.set(fp, true);
}

/**
 * Forget what is known of `spaceId`'s rows (its collection was dropped or renamed away), or of one row of it (the sweep removed it). Each call moves
 * the space's {@link heldGeneration}, so a write that started before it cannot note the row held after it.
 */
export function forgetHeld(spaceId: string, fp?: string): void {
  generations.bump(spaceId);
  if (fp === undefined) held.delete(spaceId);
  else held.get(spaceId)?.delete(fp);
}

/** How many times {@link forgetHeld} ran for each space: one number per configured space ever seen, never reset. */
const generations = new KeyGenerations();

/**
 * The space's held generation: a writer reads it before its upsert and notes the row held after it only when it has not moved. Otherwise a keep in
 * flight while the sweep removed the row (and forgot it) would mark the removed row held, and the backstop and the gap scan would skip it for the life
 * of the process (bundle-266, design r3 S-5).
 */
export function heldGeneration(spaceId: string): number {
  return generations.of(spaceId);
}

// ── The era's reader of held snapshots (Q-1002) ─────────────────────────────────────────────────────────────────────────────────────────────

/*
 * The era of a unit-less value (`unitless-unit.ts`) reads the snapshots a page's rows name through `schema-version-text.ts`, handed in here, at the
 * load of the module every writer loads: the era may name neither (both sit in the server's largest import cycle with the writers), and the version
 * reader is imported when the era first reads (as the snapshot writer above is), never statically, so this module's load starts no runtime cycle.
 * Its text is read only after `held` answered, so the module is loaded by then; a read before that is a broken order, said by a throw.
 */
let versionReader: typeof import('./schema-version-text.js') | undefined;
const versionReaderLoaded = (): typeof import('./schema-version-text.js') => {
  if (versionReader === undefined) throw new Error('schema-stamp: a version text was read before any held version was (useHeldSnapshots reads held first)');
  return versionReader;
};
useHeldSnapshots({
  held: async (spaceId, fps) => (versionReader ??= await import('./schema-version-text.js')).heldVersions(spaceId, fps),
  metaOf: (text) => versionReaderLoaded().versionMetaOf(text),
  unreadCovers: (reach, kind, type) => versionReaderLoaded().unreadCovers(reach, kind, type),
});
