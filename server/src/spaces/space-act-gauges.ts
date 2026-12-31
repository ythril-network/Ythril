/**
 * What the act entries on disk say, read and nothing else: the entries of one space, the kind of one, and the metrics (how many are owed, how old the oldest
 * is, how many wait for their space's transfers). It needs nothing of the runner's own state (`space-act-runner.ts` counts the bodies that run now), so a
 * module the runner's bodies reach can ask it without closing an import cycle.
 */
import { getConfig, isConfigLoaded } from '../config/loader.js';
import type { Config, SpaceActEntry, SpaceActKind } from '../config/types.js';
import { perSpaceActKind } from '../config/types-space-acts.js';

const MS_PER_SECOND = 1_000;

/** The entries standing for space `localId`, every kind, in registration order. */
export function spaceActsOfSpace(cfg: Pick<Config, 'pendingSpaceActs'>, localId: string): readonly SpaceActEntry[] {
  return (cfg.pendingSpaceActs ?? []).filter(e => e.localId === localId);
}

/** The kind of the act with entry `id`; undefined when no such act stands. */
export const spaceActKindOf = (cfg: Pick<Config, 'pendingSpaceActs'>, id: string): SpaceActKind | undefined =>
  cfg.pendingSpaceActs?.find(e => e.id === id)?.kind;

const entries = (): readonly SpaceActEntry[] => (isConfigLoaded() ? getConfig().pendingSpaceActs ?? [] : []);
const owedEntries = (): SpaceActEntry[] => entries().filter(e => e.state === 'owed');

/** Entries owed (failed, waiting for their retry), from the live config. */
export function owedSpaceActCount(): number {
  return owedEntries().length;
}

/** Age in seconds of the oldest owed entry's registration, 0 when none is owed. */
export function oldestOwedSpaceActSeconds(now: number = Date.now()): number {
  const owed = owedEntries().map(e => Date.parse(e.registeredAt)).filter(Number.isFinite);
  return owed.length === 0 ? 0 : Math.max(0, Math.round((now - Math.min(...owed)) / MS_PER_SECOND));
}

/** Entries waiting for their space's transfers to end, by kind. */
export function waitingSpaceActs(): Record<SpaceActKind, number> {
  const out = perSpaceActKind(0);
  for (const e of entries()) if (e.state === 'draining') out[e.kind]++;
  return out;
}
