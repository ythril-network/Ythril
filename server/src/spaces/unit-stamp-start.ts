/**
 * The follower of a meta change that starts a unit-stamp run (Q-1002, design D2 C, design-rev Q1): when the effective schema of a space changes a
 * quantity's usual unit, a conversion run is started with the `stampUnit` steps the change owes, so the values stored without a unit keep the unit
 * they were written in.
 *
 * ## What it prevents
 *
 * A usual unit changed on a door the planner never sees (a solo PUT of named types, a pub/sub layer pull, a round whose steps this member refused,
 * leaving a network, a hand edit of the config file): with no run, every unit-less value would silently be read in the new unit. The planner adds
 * the same steps to the save's own run (so its answer counts the records and the round carries them); a start that meets the planner's merges into
 * one run, an identical step dropped silently (`restartedSchemaConvertRun`).
 *
 * ## What it reads and never does
 *
 * It compares the EFFECTIVE metas before and after (own definitions under each layer, library `$ref`s resolved), maps the renames the after
 * schema records back (`recordedRenameSteps`), and never refuses: a stamp refused would be a silent change of meaning. It never throws into the
 * writer that announced; a failed start is reported by the start itself (`startSchemaConvertInTurn` never rejects).
 */
import type { KnowledgeType, SpaceMeta } from '../config/types.js';
import { recordedRenameSteps, unitStampsOf, type ConversionMeta, type ConversionStep, type RenameMeta } from '@ythril-network/schema/internal';
import { onSpaceMetaChanged } from './meta-change-listeners.js';
import { resolvedForSteps } from './resolved-for-steps.js';
import { markUnitStampsOwed, clearOwedUnitStamps } from './owed-unit-stamps.js';
import { startSchemaConvertInTurn } from '../sync/governance.js';
import { log, peerText } from '../util/log.js';
import { holdInBackground } from '../util/background-work.js';
import { detachedFromWriteRequest } from '../util/write-request-scope.js';

/**
 * A failure as these warn lines say it: its code when it has one, then its text, both through the bounded renderer. The code names the failure a message
 * alone leaves to guess at (lens sweep A, S-A4).
 */
const failureText = (err: unknown): string => {
  const code = (err as { code?: unknown } | null)?.code;
  return `${typeof code === 'string' ? `${peerText(code)}: ` : ''}${peerText(err)}`;
};

/** A meta as a step reads it: library `$ref`s inlined (`resolved-for-steps.ts`); an absent meta stays absent. */
const resolved = (meta: SpaceMeta | undefined): ConversionMeta | undefined => (meta === undefined ? undefined : resolvedForSteps(meta));

/** What the follower does with one change: the stamps it owes, started as one run of the types they name. Answers the steps it started with. */
export function startUnitStampsOfChange(spaceId: string, before: SpaceMeta | undefined, after: SpaceMeta | undefined): number {
  const was = resolved(before);
  const now = resolved(after);
  const recorded = recordedRenameSteps(now as RenameMeta | undefined);
  const stamps = unitStampsOf(was, now, recorded);
  if (stamps.length === 0) return 0;
  // A1: the renames a stamp was mapped through go with it, so a stamped record that a later start would no longer read (it carries the target
  // fingerprint once rewritten) is renamed in the same rewrite. Only those of the stamped properties.
  const renames = recorded.filter(r => r.op === 'renameProperty'
    && stamps.some(s => s.op === 'stampUnit' && s.kind === r.kind && s.property === r.from && (s.type === r.type || recorded.some(t => t.op === 'renameType' && t.from === s.type && t.to === r.type))));
  const typeSteps = recorded.filter(t => t.op === 'renameType' && stamps.some(s => s.op === 'stampUnit' && s.kind === t.kind && s.type === t.from));
  const steps = [...stamps, ...typeSteps, ...renames];
  const types = [...new Map(stamps.flatMap(s => (s.op === 'stampUnit' ? [[`${s.kind}\u0000${s.type}`, { kind: s.kind, type: s.type }] as const] : []))).values()];
  // Begun here, in the writer's turn (the owed mark is asked for before the writer goes on), and held as the space's background work until the
  // run it starts is written, so a wait for the space's conversion work covers the start too (`util/background-work.ts`).
  holdInBackground('unit-stamp', spaceId, detachedFromWriteRequest(() => startMarkedOwed(spaceId, types, steps, was)));
  return steps.length;
}

/**
 * The start, with the stamps marked owed first and the mark cleared once the start was taken: a start that fails (or a process that stops before the run
 * document is written) leaves the mark, which the boot resume and the watcher's tick read (`startOwedUnitStamps`; lens sweep B, S-B5). Never rejects.
 */
async function startMarkedOwed(
  spaceId: string, types: readonly { kind: KnowledgeType; type: string }[], steps: readonly ConversionStep[], before: ConversionMeta | undefined,
): Promise<void> {
  try {
    await markUnitStampsOwed(spaceId, { steps, types, ...(before ? { before } : {}) });
  } catch (err) {
    // The mark could not be written (the store is not answering): the start still goes, and fails or lands as the store answers.
    log.warn(`the unit stamps of '${peerText(spaceId)}' could not be marked owed: ${failureText(err)}`);
  }
  const out = await startSchemaConvertInTurn({ spaceId, types, steps, source: { kind: 'write' }, ...(before ? { before } : {}) });
  if (!out.ok) return;
  await clearOwedUnitStamps(spaceId, steps).catch(err => log.warn(`the owed mark of the unit stamps of '${peerText(spaceId)}' was not cleared: ${failureText(err)}`));
}

let registered = false;

/** Register the follower once (from `api/spaces.ts`, the module the server always loads, beside the conversion run's own wiring). */
export function followMetaChangesWithUnitStamps(): void {
  if (registered) return;
  registered = true;
  onSpaceMetaChanged((spaceId, before, after) => {
    try { startUnitStampsOfChange(spaceId, before, after); } catch (err) {
      log.warn(`unit stamps after a meta change of '${peerText(spaceId)}' were not started: ${failureText(err)}`);
    }
  });
}
