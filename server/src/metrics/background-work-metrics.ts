/**
 * `ythril_background_work_in_flight{kind}`: the background work the server holds now, by kind, read at each scrape (Q-1096, bundle-446).
 *
 * ## What it answers
 *
 * *"How much of the work the server started and did not wait for is still running?"* `util/background-work.ts` holds every such job (an audit
 * row, a snapshot, a sweep, a drain) and knew its count; an operator could see it only in the shutdown's warning, at the end. A sweep that hangs,
 * or a queue of audit rows that grows, shows here while it happens.
 *
 * ## What it prevents
 *
 * - **An unbounded label set.** The kinds are a closed list (`BACKGROUND_KINDS`), so there is one series per kind and no key (a space id) is a
 *   label. Every kind is declared at 0, so an absent series never means "not counted".
 * - **A second count.** The gauge reads the module's own list at scrape and keeps none of its own, so it cannot drift from what a shutdown waits for.
 *
 * Declared by the registry, which this module cannot import (it would be a cycle: the registry loads the modules that start background work).
 */
import { Gauge, type Registry } from 'prom-client';
import { BACKGROUND_KINDS, backgroundWorkInFlight } from '../util/background-work.js';

/** Declares the gauge on `register`; called once, by the registry (a second call on the same registry would register the name twice). */
export function declareBackgroundWorkMetrics(register: Registry): void {
  new Gauge({
    name: 'ythril_background_work_in_flight',
    help: 'Background jobs the server started without waiting for them and that run now, by kind (an audit row, a snapshot, a sweep, a drain)',
    labelNames: ['kind'] as const,
    registers: [register],
    collect() {
      this.reset();
      for (const kind of BACKGROUND_KINDS) this.set({ kind }, 0);
      for (const job of backgroundWorkInFlight()) this.inc({ kind: job.kind });
    },
  });
}
