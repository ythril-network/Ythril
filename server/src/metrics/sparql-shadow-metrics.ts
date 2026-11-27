/**
 * The shadow difference counter (Q-961 S2): `ythril_sparql_shadow_differences_total`, one per query that `sparql.starPath` `shadow` answered
 * twice over one state of the index and whose two answers differed (`rdf/star/engine.ts`). Zero is the only healthy value: any count is a
 * query the in-memory path would have answered wrongly, logged with the space and the reason code, never the text.
 *
 * Its own module, as `sparql-update-metrics.ts`: `registry.ts` is held by the size ratchet.
 */
import { Counter } from 'prom-client';
import { register } from './registry.js';

export const sparqlShadowDifferences = new Counter({
  name: 'ythril_sparql_shadow_differences_total',
  help: 'SPARQL queries answered twice under sparql.starPath shadow whose two answers differed',
  registers: [register],
});
