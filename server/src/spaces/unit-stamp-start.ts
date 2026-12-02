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
import type { SpaceMeta } from '../config/types.js';
import { recordedRenameSteps, unitStampsOf, type ConversionMeta, type RenameMeta } from '@ythril-network/schema/internal';
import { onSpaceMetaChanged } from './meta-change-listeners.js';
import { inlineResolvableRefs } from './schema-validation.js';
import { startSchemaConvertInTurn } from '../sync/governance.js';
import { log, peerText } from '../util/log.js';

/** A meta as a step reads it: library `$ref`s inlined. */
const resolved = (meta: SpaceMeta | undefined): ConversionMeta | undefined => (meta === undefined ? undefined : inlineResolvableRefs(meta) as ConversionMeta);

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
  void startSchemaConvertInTurn({ spaceId, types, steps, source: { kind: 'write' }, ...(was ? { before: was } : {}) });
  return steps.length;
}

let registered = false;

/** Register the follower once (from `api/spaces.ts`, the module the server always loads, beside the conversion run's own wiring). */
export function followMetaChangesWithUnitStamps(): void {
  if (registered) return;
  registered = true;
  onSpaceMetaChanged((spaceId, before, after) => {
    try { startUnitStampsOfChange(spaceId, before, after); } catch (err) {
      log.warn(`unit stamps after a meta change of '${peerText(spaceId)}' were not started: ${peerText(err)}`);
    }
  });
}
