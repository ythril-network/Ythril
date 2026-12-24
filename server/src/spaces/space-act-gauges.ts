/**
 * What the metrics say of the space acts on disk: how many are owed, how old the oldest is, how many wait for their space's transfers. Read from the live
 * config at each scrape and from nothing else, so it needs nothing of the runner's own state (`space-act-runner.ts` counts the bodies that run now).
 */
import { getConfig, isConfigLoaded } from '../config/loader.js';
import type { SpaceActEntry, SpaceActKind } from '../config/types.js';
import { perSpaceActKind } from '../config/types-space-acts.js';

const entries = (): readonly SpaceActEntry[] => (isConfigLoaded() ? getConfig().pendingSpaceActs ?? [] : []);
const owedEntries = (): SpaceActEntry[] => entries().filter(e => e.state === 'owed');

/** Entries owed (failed, waiting for their retry), from the live config. */
export function owedSpaceActCount(): number {
  return owedEntries().length;
}

/** Age in seconds of the oldest owed entry's registration, 0 when none is owed. */
export function oldestOwedSpaceActSeconds(now: number = Date.now()): number {
  const owed = owedEntries().map(e => Date.parse(e.registeredAt)).filter(Number.isFinite);
  return owed.length === 0 ? 0 : Math.max(0, Math.round((now - Math.min(...owed)) / 1000));
}

/** Entries waiting for their space's transfers to end, by kind. */
export function waitingSpaceActs(): Record<SpaceActKind, number> {
  const out = perSpaceActKind(0);
  for (const e of entries()) if (e.state === 'draining') out[e.kind]++;
  return out;
}
