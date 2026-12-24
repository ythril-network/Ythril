/**
 * The gauges of what a network's members do not exchange: pairs of a member and a space that are held, and pairs the member declined (Q-1123).
 *
 * Both are read from the live config at scrape time, through the module that decides which spaces a turn exchanges, so a gauge and a cycle cannot
 * disagree. A declined pair is never counted as held: a hold ends by itself, a decline does not, and one alert for both would start and never end.
 *
 * A function that takes the registry, as `sync-tombstone-metrics.ts`: the registry imports this module, so this module cannot import it back. The
 * two readings come from the registry too, which keeps this module out of the import cycle the sync modules and the registry are in.
 */
import { Gauge, type Registry } from 'prom-client';

/** (member, space) pairs by network id. */
type PairsByNetwork = () => Map<string, number>;

/** Declares the two gauges on `register`. Called once, by the registry. */
export function declareSpaceExchangeMetrics(register: Registry, { held, declined }: { held: PairsByNetwork; declined: PairsByNetwork }): void {
  new Gauge({
    name: 'ythril_space_exchange_held',
    help: 'Member and space pairs whose exchange is held because a space act stands, by network',
    labelNames: ['network'] as const,
    registers: [register],
    collect() {
      this.reset();
      for (const [network, pairs] of held()) this.set({ network }, pairs);
    },
  });
  new Gauge({
    name: 'ythril_space_exchange_declined',
    help: 'Member and space pairs not exchanged because the member does not carry the space or has not accepted it yet, by network',
    labelNames: ['network'] as const,
    registers: [register],
    collect() {
      this.reset();
      for (const [network, pairs] of declined()) this.set({ network }, pairs);
    },
  });
}
