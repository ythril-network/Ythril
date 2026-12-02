/**
 * In which unit is a value a record stores without a unit? (Q-1002, design D1, design-rev Q3, Q4, Q6.) A unit-less quantity means the usual unit of
 * the schema its record was last held to; the record's stamp (`schemaFingerprint`) names that schema, and the snapshot of that fingerprint holds
 * its text, `carries` included.
 *
 * ## What it prevents
 *
 * A changed usual unit read into every unit-less value it did not mean: a record edited between the change and the run (its stamp then moves to
 * the new fingerprint and the run never reaches it), the converted-value sweep restamping `300` as 300 g for the run's whole duration, a run that
 * stamps a record with a later step's unit. Every reader of a record's era asks this one module: the run (`convertedRecord`'s `unitOf`), the
 * writers (`brain/unit-stamp-on-touch.ts`), the sweep and the arrival writer.
 *
 * ## The rule
 *
 * - The current fingerprint: no era (the value is in the usual unit now).
 * - A fingerprint whose snapshot this member RAN (an `own` variation, a network `layer`, or a version the config holds now): the unit that snapshot
 *   marks the property with, when it differs from the usual unit now; nothing when the snapshot marks it with the same unit. A snapshot with places
 *   this release did not read over the type (`unreadCovers`), or one that does not mark the property at all (a plain number later marked), gives no era
 *   of its own.
 * - Anything else (no stamp, a snapshot gone, a version only `fetched` from a peer, a snapshot with no era of its own): the unit of the run's `stampUnit` step for that property, when
 *   the row landed at or below the run's floor for its kind (`stampFloors`), else none (R1). The run is the unfinished one, or the last finished one
 *   when none runs: a fork row the run never stamps keeps the unit it was held in (final review, N6). A row that ARRIVES lands now, above every floor
 *   (N3).
 * - The names are the row's own. A row stored under a type or property the schema has since renamed (`renamedFrom`, Q-1009) still carries the old
 *   names and the snapshot of its stamp the old marks: the usual unit now is read under the name the schema declares today (final review, N2, N5).
 *
 * Snapshots are read through `heldVersions` (one batched read per page of the distinct fingerprints), never the collection directly, and their
 * marks are memoised per space and fingerprint (a fingerprint's text never changes), as the quantity marks of each type alone.
 */
import { LruMap, type ConversionStep } from '@ythril-network/schema/internal';
import type { KnowledgeType, SpaceMeta } from '../config/types.js';
import { TYPE_FIELD } from '../brain/ttl.js';
import { quantityMarks, type EraOf } from './quantities-in-usual-unit.js';
import { SCHEMA_FINGERPRINT_FIELD } from '@ythril-network/schema/internal';
import { col, asFilter } from '../db/mongo.js';
import { readStoredById } from '../db/read-by-id.js';
import { CHOSEN_VERSION_ROWS } from '../brain/chosen-versions.js';
import { COLLECTION_SUFFIX } from '../config/types-knowledge.js';
import { spaceCollection } from '../db/space-collection.js';

/** A record's era and the era of a record whose units are all written: declared in the leaf every converted-value reader imports. */
export { type EraOf, ERA_OF_PAIR } from './quantities-in-usual-unit.js';

/** What a resolver reads besides the pair: the run whose steps and floors are the fallback for a row with no era of its own. */
export interface EraRun {
  readonly steps: readonly ConversionStep[];
  readonly stampFloors?: Partial<Record<KnowledgeType, number>>;
  /** The run's state, when the run was read from the store: a refusal waits for `running`, the fallback reads a finished run too. */
  readonly state?: string;
}

/** The pair a resolver reads the usual units and the current fingerprint from. */
export interface EraPair { readonly meta: SpaceMeta | undefined; readonly stamp: { readonly fp: string } }

/**
 * What the era reads of the snapshots this member holds: the held versions of some fingerprints, a version text as this release reads it, and
 * whether its unread places stand over a type (`schema-version-text.ts`, handed in by `schema-stamp.ts` at its load). A port, never an import: the writers
 * that ask the era sit in the server's largest import cycle, and naming the snapshot reader here would pull this module into it.
 */
export interface HeldSnapshotReader {
  held(spaceId: string, fps: readonly string[]): Promise<ReadonlyMap<string, { readonly text: string; readonly kept?: { readonly origin: string } }>>;
  metaOf(text: string): { readonly meta: { readonly typeSchemas: Record<string, Record<string, unknown>> }; readonly reach: SnapshotReach } | null;
  unreadCovers(reach: SnapshotReach, kind: string, type: unknown): boolean;
}

/** Where a version's unread places stand (`schema-version-text.ts` `UnreadReach`), as the port hands it back to itself. */
interface SnapshotReach { readonly all: boolean; readonly kinds: ReadonlyMap<string, ReadonlySet<string> | 'all'> }

const UNWIRED = (): never => { throw new Error('unitless-unit: the reader of held snapshots was never wired (useHeldSnapshots, called by schema-stamp.ts at its load)'); };
let snapshots: HeldSnapshotReader = { held: UNWIRED, metaOf: UNWIRED, unreadCovers: UNWIRED };

/** Hand the era its reader of held snapshots: called once, by `schema-stamp.ts` at its top level. */
export function useHeldSnapshots(reader: HeldSnapshotReader): void {
  snapshots = reader;
}

/** What is kept of one snapshot: the quantity marks of each type that has any (key `kind NUL type`), and where its unread places stand. Never the parsed meta. */
interface SnapshotMarks { readonly byType: ReadonlyMap<string, ReadonlyMap<string, string>>; readonly reach: SnapshotReach }
const typeKey = (kind: string, type: string): string => `${kind}\u0000${type}`;
const NO_MARKS: ReadonlyMap<string, string> = new Map();

/** The marks of `type` of `kind` in `snapshot`; `unread` when places this release did not read stand over that type. */
function marksOfType(snapshot: SnapshotMarks, kind: string, type: string): ReadonlyMap<string, string> | 'unread' {
  if (snapshots.unreadCovers(snapshot.reach, kind, type)) return 'unread';
  return snapshot.byType.get(typeKey(kind, type)) ?? NO_MARKS;
}

const MEMO_PER_SPACE = 64;
const memo = new Map<string, LruMap<string, SnapshotMarks | null>>();

/** Forget what a deleted space's snapshots were read as: its entry would outlive it (lens sweep B, S-B4). */
export function forgetEraMemo(spaceId: string): void {
  memo.delete(spaceId);
}

function marksOfText(text: string): SnapshotMarks | null {
  const read = snapshots.metaOf(text);
  if (!read) return null;
  const byType = new Map<string, ReadonlyMap<string, string>>();
  const kinds = (read.meta.typeSchemas ?? {}) as Record<string, Record<string, { propertySchemas?: Record<string, unknown> }> | undefined>;
  for (const [kind, ofKind] of Object.entries(kinds)) {
    for (const [type, def] of Object.entries(ofKind ?? {})) {
      const marks = quantityMarks(def?.propertySchemas as never);
      if (marks.size > 0) byType.set(typeKey(kind, type), marks);
    }
  }
  return { byType, reach: read.reach };
}

/** The marks of each of `fps` this member ran, memoised; `null` for one it holds no text of, or only fetched. */
async function ranMarks(spaceId: string, fps: readonly string[]): Promise<Map<string, SnapshotMarks | null>> {
  let known = memo.get(spaceId);
  if (!known) memo.set(spaceId, known = new LruMap<string, SnapshotMarks | null>(MEMO_PER_SPACE));
  const out = new Map<string, SnapshotMarks | null>();
  const missing = fps.filter(fp => { const hit = known.get(fp); if (hit !== undefined && hit !== null) { out.set(fp, hit); return false; } return true; });
  if (missing.length === 0) return out;
  const held = await snapshots.held(spaceId, missing);
  for (const fp of missing) {
    const v = held.get(fp);
    // Q6: only a variation this member ran gives an era; a version fetched from a peer is that peer's, and is the fallback's to answer.
    const ran = v !== undefined && (v.kept === undefined || v.kept.origin === 'own' || v.kept.origin === 'layer');
    const marks = ran ? marksOfText(v.text) : null;
    // Memoised only when positive: a snapshot not held now may be written by the next meta write.
    if (marks) known.set(fp, marks);
    out.set(fp, marks);
  }
  return out;
}

const unitlessNumber = (props: Record<string, unknown>, p: string): boolean =>
  typeof props[p] === 'number' && Number.isFinite(props[p]) && !Object.hasOwn(props, `${p}@unit`);

type TypeDef = { renamedFrom?: unknown; propertySchemas?: Record<string, { renamedFrom?: unknown } | undefined> } | undefined;
const namesOf = (renamedFrom: unknown): string[] => (Array.isArray(renamedFrom) ? renamedFrom.filter((n): n is string => typeof n === 'string') : []);

/**
 * The usual units of the quantities of a record of type `type`, under the names the RECORD carries: the quantities of the type the schema declares
 * for it now (the one under that name, else the one that lists the name in its `renamedFrom`), each under its declared name and every earlier name
 * of it (a property's `renamedFrom`, unless the type declares that name itself). Empty for a type the schema does not declare.
 */
function usualUnitsOf(types: Record<string, TypeDef>, type: unknown): Usual {
  if (typeof type !== 'string') return new Map();
  const declared = Object.hasOwn(types, type) ? type : Object.keys(types).find(t => namesOf(types[t]?.renamedFrom).includes(type));
  if (declared === undefined) return new Map();
  const schemas = types[declared]?.propertySchemas ?? {};
  const out: Usual = new Map();
  for (const [p, unit] of quantityMarks(schemas as never)) {
    out.set(p, { unit, declared: p });
    for (const earlier of namesOf(schemas[p]?.renamedFrom)) if (!Object.hasOwn(schemas, earlier)) out.set(earlier, { unit, declared: p });
  }
  return out;
}

/** The quantities of a type under every name a record may carry them by: the unit, and the name the schema declares the property by. */
type Usual = Map<string, { readonly unit: string; readonly declared: string }>;

/** What a reader of one page holds to answer a row's era: the snapshots of the page's fingerprints, the run, and where each row landed. */
interface PageEra {
  readonly kind: KnowledgeType;
  readonly pair: EraPair;
  readonly snapshots: ReadonlyMap<string, SnapshotMarks | null>;
  readonly usualOf: (type: unknown) => Usual;
  readonly run: EraRun | undefined;
  /** Where each row of the page landed (`_id` to position), for the rows that came without `pos`; and `'now'` for the rows of an arrival. */
  readonly landedAt: ReadonlyMap<string, number>;
  readonly arriving: boolean;
}

/** Whether a row has no era of its own to give (no stamp, a snapshot not held or only fetched, unread places): the fallback's rows. */
function needsFallback(page: PageEra, r: Record<string, unknown>): boolean {
  const typeField = TYPE_FIELD[page.kind];
  const fp = r[SCHEMA_FINGERPRINT_FIELD];
  const usual = page.usualOf(r[typeField]);
  if (fp === page.pair.stamp.fp || usual.size === 0) return false;
  const snapshot = typeof fp === 'string' ? page.snapshots.get(fp) ?? null : null;
  if (snapshot === null) return true;
  const marks = marksOfType(snapshot, page.kind, String(r[typeField]));
  // A snapshot that does not mark a quantity the type marks now gives no era of its own for it: the run's step answers (review of E1, F2). A quantity
  // under an earlier name is marked by the snapshot under that name, which is the name it answers by.
  return marks === 'unread' || [...usual.keys()].some(p => !marks.has(p) && !hasEarlierName(usual, p, marks));
}

/** Whether `marks` holds the property `p` of `usual` under another of its names: a snapshot older than a rename. */
function hasEarlierName(usual: Usual, p: string, marks: ReadonlyMap<string, string>): boolean {
  const declared = usual.get(p)?.declared;
  return [...usual].some(([name, u]) => name !== p && u.declared === declared && marks.has(name));
}

/** Where `r` landed: its own `pos`, the position read for it (a writer's read withholds it), or `'now'` for a row that arrives. */
function landedPosition(page: PageEra, r: Record<string, unknown>): number | 'now' | undefined {
  if (page.arriving) return 'now';
  return typeof r['pos'] === 'number' ? r['pos'] : page.landedAt.get(String(r['_id']));
}

/** The era of one property: a unit, `null` when the value is known to be in the usual unit now, `undefined` when nothing says. */
function unitOfProperty(page: PageEra, record: object, p: string): string | null | undefined {
  const r = record as Record<string, unknown>;
  const typeField = TYPE_FIELD[page.kind];
  // `now` is undefined for a property the run renames and the schema no longer lists under its old name: the era still answers, compared with nothing.
  const now = page.usualOf(r[typeField]).get(p)?.unit;
  const fp = r[SCHEMA_FINGERPRINT_FIELD];
  if (fp === page.pair.stamp.fp) return null;
  const snapshot = typeof fp === 'string' ? page.snapshots.get(fp) ?? null : null;
  const marks = snapshot === null ? 'unread' : marksOfType(snapshot, page.kind, String(r[typeField]));
  if (marks !== 'unread') {
    const era = marks.get(p);
    // A snapshot this member ran that does not mark the property is silent about its unit, not a witness that it is the usual one now: the run's
    // step unit answers, as for a row with no snapshot (a plain number marked kg and then g read 2 g, review of E1, F2).
    if (era === undefined) return fallbackUnit(page.run, page.kind, r[typeField], p, landedPosition(page, r));
    return era === now ? null : era;
  }
  return fallbackUnit(page.run, page.kind, r[typeField], p, landedPosition(page, r));
}

/** The positions the floor judges, for the rows of the page that came without one: read among the chosen versions, once for the page. */
async function landedPositions(spaceId: string, kind: KnowledgeType, rows: readonly Record<string, unknown>[], needing: (r: Record<string, unknown>) => boolean): Promise<Map<string, number>> {
  // The floor reads where a row LANDED: a writer's read withholds `pos` from its answers (an order-only field), so the fallback's rows that came
  // without it are read for it here, once for the page, and no caller can judge a row against the floor with its position missing. Read among the
  // chosen versions only: the floor is where the run stamps from, and the run stamps no fork row, so a fork row is judged as stored before the change.
  const landedAt = new Map<string, number>();
  const missing = rows.filter(r => needing(r) && typeof r['pos'] !== 'number' && typeof r['_id'] === 'string');
  if (missing.length === 0) return landedAt;
  const read = await readStoredById<{ _id: string; pos?: unknown }>(spaceCollection(spaceId, COLLECTION_SUFFIX[kind]), missing.map(r => r['_id'] as string),
    { _id: 1, pos: 1 }, { filter: CHOSEN_VERSION_ROWS });
  for (const [id, doc] of read) if (typeof doc.pos === 'number') landedAt.set(id, doc.pos);
  return landedAt;
}

/** What a reader says about the rows it asks the era of. */
export interface EraReading {
  /** The rows ARRIVE: they land now, above every floor, whatever position a copy they replace holds (final review, N3). */
  readonly arriving?: boolean;
}

/**
 * The era resolver for a page of `rows` of `kind` in `spaceId`, read under `pair` (the meta the caller judges with): one batched snapshot read for
 * the page's distinct fingerprints, then a synchronous lookup per row. `run` is the fallback for a row with no era of its own: the run's own document
 * (the run hands itself), or {@link UNFINISHED_RUN} for a reader outside the run (a writer, the sweep, an arrival), which reads the space's run once,
 * and only when a row of the page needs the fallback; or a loader of that run a reader of many pages holds (`rdf/record-era.ts`), asked
 * only when a row of the page needs the fallback, so a walk reads the run once.
 */
export async function eraResolverFor(
  spaceId: string, pair: EraPair, kind: KnowledgeType, rows: readonly object[],
  runOrUnfinished?: EraRun | typeof UNFINISHED_RUN | (() => Promise<EraRun | undefined>), reading: EraReading = {},
): Promise<EraResolver> {
  const typeField = TYPE_FIELD[kind];
  const types = (pair.meta?.typeSchemas?.[kind] ?? {}) as Record<string, TypeDef>;
  const usualOf = (type: unknown): Usual => usualUnitsOf(types, type);
  const records = rows as Array<Record<string, unknown>>;
  const fps = new Set<string>();
  for (const r of records) {
    const fp = r[SCHEMA_FINGERPRINT_FIELD];
    if (typeof fp === 'string' && fp !== pair.stamp.fp && usualOf(r[typeField]).size > 0) fps.add(fp);
  }
  const held = fps.size === 0 ? new Map<string, SnapshotMarks | null>() : await ranMarks(spaceId, [...fps]);
  const arriving = reading.arriving === true;
  const draft: PageEra = { kind, pair, snapshots: held, usualOf, run: undefined, landedAt: new Map(), arriving };
  const lazy = runOrUnfinished === UNFINISHED_RUN ? () => unitStampRunOf(spaceId) : typeof runOrUnfinished === 'function' ? runOrUnfinished : undefined;
  const run = lazy !== undefined
    ? (records.some(r => needsFallback(draft, r)) ? await lazy() : undefined)
    : runOrUnfinished as EraRun | undefined;
  const landedAt = run?.stampFloors && !arriving ? await landedPositions(spaceId, kind, records, r => needsFallback(draft, r)) : new Map<string, number>();
  const page: PageEra = { ...draft, run, landedAt };
  const unitOf = (record: object, p: string): string | null | undefined => unitOfProperty(page, record, p);
  const eraOf = ((record: object) => {
    const r = record as Record<string, unknown>;
    const props = (r['properties'] && typeof r['properties'] === 'object' ? r['properties'] : {}) as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const [p, { unit: now }] of usualOf(r[typeField])) {
      if (!unitlessNumber(props, p)) continue;
      const era = unitOf(record, p);
      if (typeof era === 'string' && era !== now) out[p] = era;
    }
    return out;
  }) as EraResolver;
  eraOf.unitOf = unitOf;
  return eraOf;
}

// The resolver for a reader that holds a meta and no write pair is `era-under-meta.ts` (it names the stamp module, which this one must not).

/** {@link eraResolverFor}'s fallback for a reader outside the run: the space's run, read once when a row of the page needs it. */
export const UNFINISHED_RUN = 'unfinished' as const;

/**
 * The run of `spaceId` as a fallback of the era (its unit stamps and floors), or `undefined` when none holds a stamp. One read. The run that is
 * running, or the last one that ended when none runs: a row the run never stamps (a fork row) keeps the unit it was held in (final review, N6).
 */
export async function unitStampRunOf(spaceId: string): Promise<EraRun | undefined> {
  const run = await col<{ _id: string; state?: string; steps?: ConversionStep[]; stampFloors?: EraRun['stampFloors'] }>(spaceCollection(spaceId, 'schemaConvertRun'))
    .findOne(asFilter<{ _id: string }>({ _id: 'run' }), { projection: { steps: 1, stampFloors: 1, state: 1 } });
  const steps = (run?.steps ?? []).filter(s => s.op === 'stampUnit');
  return steps.length === 0 ? undefined : { steps, ...(run?.stampFloors ? { stampFloors: run.stampFloors } : {}), ...(run?.state ? { state: run.state } : {}) };
}

/** {@link EraOf} with the per-property answer the run hands the converter (`convertedRecord`'s `unitOf`). */
export type EraResolver = EraOf & { unitOf(record: object, property: string): string | null | undefined };

/**
 * The unit of the run's `stampUnit` for this property, when the row landed at or below the run's floor for its kind (R1); `null` for a row that
 * landed above it (written in the new unit) or arrives now, `undefined` when the run holds no stamp of it.
 */
function fallbackUnit(run: EraRun | undefined, kind: KnowledgeType, type: unknown, property: string, pos: number | 'now' | undefined): string | null | undefined {
  const step = run?.steps.find(s => s.op === 'stampUnit' && s.kind === kind && s.type === type && s.property === property);
  if (step?.op !== 'stampUnit') return undefined;
  if (pos === 'now') return null;
  const floor = run?.stampFloors?.[kind];
  if (floor !== undefined && typeof pos === 'number' && pos > floor) return null;
  return step.unit;
}
