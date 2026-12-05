/**
 * The load migration of the RDF switch offers bundle-275 recorded (Q-1069): an offer carrying `enabled` in `NetworkConfig.rdfBaseConflicts`.
 *
 * ## What it prevents
 *
 * Bundle-275 (never released, but run from main) kept a network's ask for the RDF switch, when this instance's state refused it, as an offer
 * at the base the space holds. Q-1069 applies a layer's switch at once and reads no switch offer, so such an offer would read as a BASE
 * conflict at the held base, and every RDF door would answer `409 rdf_base_conflict` for a conflict nobody can see or settle. Each offer
 * carrying `enabled` is dropped, the conflict with it when no offer is left, and a real base offer beside it is kept.
 *
 * Durable and boot-time: `config.json` is local state, so the sweep runs once and the caller saves it.
 */
import type { Config } from './types.js';

/** Drop every offer carrying `enabled` from `config`'s recorded base conflicts. @returns whether it changed the config (the caller persists). */
export function migrateRetiredRdfSwitchOffers(config: Config): boolean {
  let changed = false;
  for (const net of config.networks ?? []) {
    const conflicts = net.rdfBaseConflicts;
    if (!conflicts) continue;
    for (const [spaceId, conflict] of Object.entries(conflicts)) {
      const offered = (conflict?.offered ?? []).filter(o => !('enabled' in (o as object)));
      if (conflict && offered.length === conflict.offered.length) continue;
      changed = true;
      if (offered.length > 0) conflicts[spaceId] = { ...conflict!, offered };
      else delete conflicts[spaceId];
    }
    if (Object.keys(conflicts).length === 0) delete net.rdfBaseConflicts;
  }
  return changed;
}
