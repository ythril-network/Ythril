/**
 * How full each space with a limit of its own is, and what the storage limits refused, read at each scrape (Q-982).
 *
 * ## What it prevents
 *
 * - **A scrape that waits for a measurement.** Both are read from what the question for room keeps (`quota/space-room.ts`). A figure of more than an hour
 *   is measured again behind the scrape, for the next one: a space nobody writes to would show for ever what it held at the last write.
 * - **A share of a limit that is gone.** A space without a limit has no series, and one whose limit was taken away loses it: 0 would read as "empty".
 *
 * `space` is a label whose values an administrator sets, one for each space with a limit. Every value of `limit` is declared at 0.
 */
import { Counter, Gauge, type Registry } from 'prom-client';
import { storageRefusals, usedShares } from '../quota/space-room.js';

/** Declares both on `register`; called once, by the registry (a second call on the same registry would register the names twice). */
export function declareStorageRoomMetrics(register: Registry): void {
  new Gauge({
    name: 'ythril_space_storage_used_ratio',
    help: 'The share of its own storage limit that a space uses, 1 when it is full; only for spaces with a limit',
    labelNames: ['space'] as const,
    registers: [register],
    collect() {
      this.reset();
      for (const [space, share] of usedShares()) this.set({ space }, share);
    },
  });
  new Counter({
    name: 'ythril_storage_refused_total',
    help: 'Writes that were refused because a storage limit had no room for them, by the limit: a space\'s own, or one of the instance\'s (total, files, brain)',
    labelNames: ['limit'] as const,
    registers: [register],
    collect() {
      this.reset();
      for (const [limit, count] of Object.entries(storageRefusals())) this.inc({ limit }, count);
    },
  });
}
