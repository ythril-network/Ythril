/**
 * The document of a schema conversion run, and what it becomes when the run restarts toward a schema that moved (`schema-convert-run.ts` runs it).
 *
 * It is apart from the run because it is pure and the run is not: a rename that lays two run documents together (`lay-working-lists.ts`) needs this rule
 * and nothing of the run's sync, store and timers. Taken from the run's module, it made every module between the rename and the sync one import cycle.
 */
import {
  conversionStepIssues, sameStepSource, recordedRenameSteps,
  type ConversionStep, type RenameMeta, type ConversionMeta, type ConversionIssueCode,
} from '@ythril-network/schema/internal';
import { isDeepStrictEqual } from 'node:util';
import type { KnowledgeType } from '../config/types.js';

/** A quantity mark as the run stores it for a split's source type (`splitUnits`). */
export interface QuantityMark { readonly kind: 'quantity'; readonly unit: string }

/** One type a run converts; `*` is every record of the kind. */
export interface SchemaConvertType { kind: KnowledgeType; type: string }
/** What started a run: a schema save, a passed vote, or the Convert act. */
export interface SchemaConvertSource { kind: 'write' | 'round' | 'act'; roundId?: string; at: string }
/** A step the run does not apply, and why (`null` step: all of them, e.g. a round whose steps the proposer did not sign). */
export interface SchemaConvertRefusedStep { step: ConversionStep | null; reason: string }
export interface SchemaConvertCounts { stamped: number; rewritten: number; unconverted: number; moved: number; edgesRestamped: number }

/** The run document. Local: never synced, never hashed, dropped by a restore and never loaded from a backup. */
export interface SchemaConvertRunDoc {
  _id: 'run';
  toFp: string;
  types: (SchemaConvertType & { done: boolean })[];
  steps: ConversionStep[];
  /** Q-1011: the steps of `steps` the act took from the schema's `renamedFrom` lists (`recordedRenameSteps`); absent when none. */
  stepsFromVersion?: ConversionStep[];
  splitDeclared: Record<string, string[]>;
  /** D5 (Q-1002): keyed like `splitDeclared`, the marks of the split's source type's quantities when the run was created, which its conditions read in. */
  splitUnits?: Record<string, Record<string, QuantityMark>>;
  /** D7: per `kind:type` a rename moves records of, the marks the type had when the run was created, so a rename moves the companions. */
  companionsBefore?: Record<string, Record<string, 'quantity' | 'languages'>>;
  /** Q-1002 Q6: per kind with a unit stamp, the position cap when the stamp joined the run: a row with no era of its own takes the step's unit only at or below it. */
  stampFloors?: Partial<Record<KnowledgeType, number>>;
  stepsRefused: SchemaConvertRefusedStep[];
  sources: SchemaConvertSource[];
  owed: boolean;
  /** The first sync (design 5.3 step 0): absent until it ended; `{ 0, 0 }` for a run that asks none. */
  syncedFirst?: { asked: number; answered: number };
  startedAt: string;
  finishedAt?: string;
  cursor: { kind: KnowledgeType; type: string; afterId: string } | null;
  counts: SchemaConvertCounts;
  /** How many records of the page in flight the counts already hold (counted as they landed, `onLanded`); the page's write clears it. */
  pageDone?: number;
  /** Items the run did not write because it had written `UNCONVERTED_ITEMS_PER_RUN_MAX`. */
  unconvertedNotListed?: number;
  /** The record whose rewrite failed the last failed pass for a reason no class names, and on how many passes in a row (`RecordConversionFailed`). */
  recordFailure?: { kind: KnowledgeType; id: string; passes: number };
  state: 'running' | 'complete' | 'failed';
  failures: number;
  /** Before this (epoch ms) the tick does not retry a failed pass. */
  retryAt?: number;
  sweepLeaseAt: number;
  /** Moves with every rewrite of the run in place: a sweeper of an older generation stops. */
  generation: number;
  error?: string;
}

/** The codes that judge a step against the schema BEFORE: a restarted run's steps were checked against it once and are not again. */
const BEFORE_CODES: ReadonlySet<ConversionIssueCode> = new Set<ConversionIssueCode>([
  'property_not_declared_before', 'enum_not_declared_before', 'enum_key_not_in_before', 'type_not_declared_before', 'condition_refused', 'conditions_over_budget',
  'stamp_unit_not_before',
]);

/** Two steps act on one source (the schema package's one rule, `sameStepSource`): a later one replaces an earlier. */
const sameSource = sameStepSource;

/** Is `s` one of `list`, by value? Recorded steps are compared as written: a step of the run is a plain object, never a reference kept. */
const holdsStep = (list: readonly ConversionStep[], s: ConversionStep): boolean => list.some(x => isDeepStrictEqual(x, s));

/**
 * Q-1011: does a step recorded from the schema (`recordedRenameSteps`) still hold under `after`? Its source no longer declared and its target
 * declared. Recorded steps are not held to `conversionStepIssues`: two earlier names of one property are two renames into it, which a caller's
 * steps may not hold, and the converter answers `both_set` for a record holding both.
 */
function recordedStepHolds(s: ConversionStep, after: ConversionMeta | undefined): boolean {
  const kinds = (after?.typeSchemas ?? {}) as Record<string, Record<string, { propertySchemas?: Record<string, unknown> } | undefined> | undefined>;
  const types = kinds[s.kind] ?? {};
  if (s.op === 'renameType') return !Object.hasOwn(types, s.from) && Object.hasOwn(types, s.to);
  if (s.op === 'renameProperty') {
    const props = (Object.hasOwn(types, s.type) ? types[s.type]?.propertySchemas : undefined) ?? {};
    return !Object.hasOwn(props, s.from) && Object.hasOwn(props, s.to);
  }
  return false;
}

/** One key per type: a kind holds no colon, so the first one parts them. */
const typeKey = (t: SchemaConvertType): string => `${t.kind}:${t.type}`;

/**
 * The run document `run` becomes when it restarts toward `toFp` (pure): the cursor reset; its unfinished types and the new start's, none done;
 * its old steps checked again against `after` (the schema now; the before is not checked again), each that no longer holds or that a new step
 * on the same source replaces moved to `stepsRefused` with its reason, and the new start's steps added; `sources` gaining the new start's,
 * `owed` true when any source is a round, `syncedFirst` carried as it is (a restart asks for no second sync), the counts kept.
 */
export function restartedSchemaConvertRun(run: SchemaConvertRunDoc, opts: {
  toFp: string; after: ConversionMeta | undefined; at: string;
  start?: { types: readonly SchemaConvertType[]; steps?: readonly ConversionStep[]; stepsRefused?: readonly SchemaConvertRefusedStep[];
    source: { kind: SchemaConvertSource['kind']; roundId?: string }; splitDeclared?: Record<string, string[]>;
    companionsBefore?: Record<string, Record<string, 'quantity' | 'languages'>>; stampFloors?: Partial<Record<KnowledgeType, number>>;
    splitUnits?: Record<string, Record<string, QuantityMark>> };
}): SchemaConvertRunDoc {
  const { start } = opts;
  const types = new Map<string, SchemaConvertType>();
  for (const t of [...run.types.filter(t => !t.done), ...(start?.types ?? [])]) types.set(typeKey(t), { kind: t.kind, type: t.type });
  const stepsRefused: SchemaConvertRefusedStep[] = [...run.stepsRefused];
  // Q-1002: a unit stamp keeps the EARLIER step (its unit is the oldest era, the right one for a record that has no era of its own): an identical one
  // (the planner's start and the change follower's start of one stamp) is dropped silently, another on the same property is refused as kept.
  const newSteps = (start?.steps ?? []).filter(n => {
    // The same step again (the planner's start and the change follower's start of one save, both carrying a rename a stamp was mapped through):
    // the run already holds it, and replacing it by itself is nothing to report.
    if (holdsStep(run.steps, n)) return false;
    if (n.op !== 'stampUnit') return true;
    const earlier = run.steps.find(old => sameSource(old, n));
    if (earlier === undefined) return true;
    if (!isDeepStrictEqual(earlier, n)) stepsRefused.push({ step: n, reason: 'earlier_unit_kept' });
    return false;
  });
  const kept: ConversionStep[] = [];
  for (const old of run.steps) {
    if (newSteps.some(n => sameSource(old, n))) stepsRefused.push({ step: old, reason: 'replaced' });
    else kept.push(old);
  }
  // Q-1011: the steps recorded from the schema are held by their own rule (`recordedStepHolds`), the caller's by the step check.
  const fromVersion = run.stepsFromVersion ?? [];
  const stated = kept.filter(s => !holdsStep(fromVersion, s));
  const broken = new Map<number, ConversionIssueCode>();
  for (const issue of conversionStepIssues(stated, opts.after, opts.after)) {
    if (!BEFORE_CODES.has(issue.code) && !broken.has(issue.step)) broken.set(issue.step, issue.code);
  }
  const holdingStated = stated.filter((s, i) => {
    const code = broken.get(i);
    if (code !== undefined) stepsRefused.push({ step: s, reason: code });
    return code === undefined;
  });
  // Review of bundle-397, finding 5: a run that took recorded steps takes the ones the schema it restarts toward records, derived again, so a
  // rename made while it ran (B to C, C.renamedFrom ["B","A"]) still reaches the records of A; a recorded step that schema no longer bears out
  // is refused, and a run left with none keeps no list.
  const rederived = run.stepsFromVersion === undefined ? []
    : recordedRenameSteps(opts.after as RenameMeta | undefined, [...holdingStated, ...newSteps]);
  for (const s of kept) {
    if (holdsStep(fromVersion, s) && !(recordedStepHolds(s, opts.after) && holdsStep(rederived, s))) stepsRefused.push({ step: s, reason: 'no_longer_recorded' });
  }
  for (const s of rederived) if (s.op === 'renameType') types.set(typeKey({ kind: s.kind, type: s.from }), { kind: s.kind, type: s.from });
  const holding = kept.filter(s => holdingStated.includes(s));
  const sources = [...run.sources, ...(start ? [{ kind: start.source.kind, ...(start.source.roundId ? { roundId: start.source.roundId } : {}), at: opts.at }] : [])];
  const next: SchemaConvertRunDoc = {
    ...run,
    toFp: opts.toFp,
    types: [...types.values()].map(t => ({ ...t, done: false })),
    steps: [...holding, ...newSteps, ...rederived],
    ...(rederived.length > 0 ? { stepsFromVersion: rederived } : {}),
    stepsRefused: [...stepsRefused, ...(start?.stepsRefused ?? [])],
    splitDeclared: { ...run.splitDeclared, ...(start?.splitDeclared ?? {}) },
    // The run's own marks and floors win: they were read when its earlier steps (which a restart keeps) joined it.
    ...(run.companionsBefore || start?.companionsBefore ? { companionsBefore: { ...(start?.companionsBefore ?? {}), ...(run.companionsBefore ?? {}) } } : {}),
    ...(run.stampFloors || start?.stampFloors ? { stampFloors: { ...(start?.stampFloors ?? {}), ...(run.stampFloors ?? {}) } } : {}),
    ...(run.splitUnits || start?.splitUnits ? { splitUnits: { ...(run.splitUnits ?? {}), ...(start?.splitUnits ?? {}) } } : {}),
    sources,
    owed: sources.some(s => s.kind === 'round'),
    cursor: null,
    state: 'running',
    generation: (run.generation ?? 0) + 1,
  };
  delete next.finishedAt;
  delete next.pageDone;
  if (rederived.length === 0) delete next.stepsFromVersion;
  return next;
}
