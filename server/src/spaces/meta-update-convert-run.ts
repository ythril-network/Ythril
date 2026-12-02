/**
 * What became of the conversion run a schema save asked for, as both doors answer it (`Q-745`, `Q-746`, design 2.2; Q-1002's unit stamps): the
 * run started for a save to a space in no network, the starts a networked save's passed rounds made, and the notice each is said as.
 *
 * ## Why its own module
 *
 * The planner and the writer of a save (`meta-update.ts`) decide WHETHER a run starts; this module only starts it from what the plan carried and
 * words the outcome. It was part of the writer until that file reached its size ceiling (the ceiling only goes down): the notices are one concern
 * along a seam, so they moved whole, never split mid-function.
 *
 * ## What it prevents
 *
 * - **Two wordings of one outcome.** REST and MCP spread the same {@link ConvertRunNotice}; a run not started says why, bounded.
 * - **A unit stamp counted after the run moved the records.** The count is taken before anything is written and only attached here
 *   ({@link withCountedStamps}), so the answer never counts records a run started by the save already rewrote.
 */
import { inlineResolvableRefs } from './schema-validation.js';
import type { ConvertRecords, ConversionMeta } from '@ythril-network/schema/internal';
import type { CountedUnitStamp } from './unit-stamp-count.js';
import type { SpaceConfig, SpaceMeta } from '../config/types.js';
import { peerText } from '../util/log.js';
import { startSchemaConvertInTurn, schemaConvertTypes, type SchemaConvertStarted, type SchemaConvertTypeRef } from '../sync/governance.js';

/** A meta as a conversion step reads it: resolved, library `$ref`s inlined as the fingerprint takes them. */
export const resolvedForSteps = (meta: Partial<SpaceMeta> | undefined): ConversionMeta => inlineResolvableRefs(meta ?? {}) as ConversionMeta;

/** What became of the run a save that carried `convertRecords` asked for, as both doors answer it (`convertNotice`). */
export interface ConvertRunNotice {
  state: 'started' | 'after_vote' | 'nothing' | 'not_started';
  /** The types the save converts (`typesToConvert`), whatever else an unfinished run it joined still had to do. */
  types: { kind: string; type: string }[];
  /** The fingerprint the started run converts toward. */
  toFp?: string;
  /** Why the run was not started (`not_started`). */
  error?: string;
  /** Q-1002: the unit stamps the save added, each with the records it keeps on this instance (counted before anything was written). */
  unitStamps?: CountedUnitStamp[];
}

/** The longest the words of a run not started are kept on the answer. */
const NOT_STARTED_TEXT_MAX = 300;

/** The outcome's {@link ConvertRunNotice}: present only when the save carried `convertRecords`. */
export interface ConvertStarted { convertRun?: ConvertRunNotice }

/** The part of a save's plan a run is started from: the space, the steps it checked, and the types the edit changed or left out. */
export interface ConvertPlanPart {
  spaceId: string;
  convertRecords?: ConvertRecords;
  changedTypes: string[];
  droppedTypes: string[];
  mergedMeta?: SpaceMeta | undefined;
}

/** `started` with `unitStamps` (the records each stamp keeps, counted before the write) on its notice; unchanged when either is absent. */
export function withCountedStamps(started: ConvertStarted, unitStamps: CountedUnitStamp[] | undefined): ConvertStarted {
  return unitStamps === undefined || started.convertRun === undefined ? started : { convertRun: { ...started.convertRun, unitStamps } };
}

/** The types a save's run reaches, as `typesToConvert` names them; a failure to ask (the run never wired) is said as a run not started. */
function saveConvertTypes(plan: ConvertPlanPart, inNetwork: boolean, rulesBefore: unknown, rulesAfter: unknown): SchemaConvertTypeRef[] | ConvertRunNotice {
  try {
    return schemaConvertTypes({
      changedTypes: plan.changedTypes, droppedTypes: plan.droppedTypes, inNetwork, rulesBefore, rulesAfter, steps: plan.convertRecords?.steps ?? [],
    });
  } catch (err) {
    return { state: 'not_started', types: [], error: peerText(err instanceof Error ? err.message : String(err), { max: NOT_STARTED_TEXT_MAX }) };
  }
}

/** A start's answer as the notice says it: started toward its fingerprint, nothing to convert, or not started and why. */
function noticeOfStart(started: SchemaConvertStarted, reached: readonly SchemaConvertTypeRef[]): ConvertRunNotice {
  const types = reached.map(t => ({ kind: t.kind, type: t.type }));
  if (!started.ok) return { state: 'not_started', types, error: started.error };
  if (started.run === null) return { state: 'nothing', types };
  return { state: 'started', types, toFp: started.run.toFp };
}

/**
 * The run of a save to a space in NO network (`Q-746`, design 2.2, 5.1): started once the schema is stored (`updated` is the space as the save
 * left it), source `write`, the checked steps, the types `typesToConvert` names with the dropped types counted (nothing keeps a type a solo
 * replace leaves out). A start that fails is said on the answer; the save stays.
 */
export async function convertRunOfSave(plan: ConvertPlanPart, before: SpaceMeta | undefined, updated: SpaceConfig): Promise<ConvertStarted> {
  if (plan.convertRecords === undefined) return {};
  const types = saveConvertTypes(plan, false, before?.rules, updated.meta?.rules);
  if (!Array.isArray(types)) return { convertRun: types };
  const started = await startSchemaConvertInTurn({
    spaceId: plan.spaceId, types, steps: [...(plan.convertRecords.steps ?? [])], source: { kind: 'write' }, before: resolvedForSteps(before),
  });
  return { convertRun: noticeOfStart(started, types) };
}

/**
 * The run of a NETWORKED save (`Q-746`, design 4.1): a round that passed here on this instance's own yes started it, source `round`, when its stores
 * were written (`passedMetaChange`), so the save reads what those starts answered (`roundConvertStartOf`) and starts no second run beside them. A
 * save whose rounds are all open answers `after_vote`: each member starts its run when the round passes there.
 */
export async function convertRunOfRounds(
  plan: ConvertPlanPart, before: SpaceMeta | undefined, starts: readonly Promise<SchemaConvertStarted>[], allPassed: boolean,
): Promise<ConvertStarted> {
  if (plan.convertRecords === undefined) return {};
  const types = saveConvertTypes(plan, true, before?.rules, plan.mergedMeta?.rules);
  if (!Array.isArray(types)) return { convertRun: types };
  if (starts.length === 0) {
    const named = types.map(t => ({ kind: t.kind, type: t.type }));
    return { convertRun: allPassed
      ? { state: 'not_started', types: named, error: 'the round passed here and started no run: this instance could not read the schema it proposes' }
      : { state: 'after_vote', types: named } };
  }
  const answers = await Promise.all(starts);
  const started = answers.find(a => a.ok && a.run !== null) ?? answers.find(a => !a.ok) ?? answers[0]!;
  return { convertRun: noticeOfStart(started, types) };
}
