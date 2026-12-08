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
 * Durable and boot-time: `config.json` is local state, so the sweep runs once; the change applies in memory first and the save is
 * attempted after, so an unwritable config still boots with the sweep applied (and retries at the next boot).
 */
import type { RdfBaseConflict } from '@ythril-network/schema';
import { log, peerText } from '../util/log.js';

/**
 * The part of the config the sweep reads (`Config['networks']`), named structurally: a module `loader.ts` imports that imported `types.ts`
 * would join the config's import cycle (check-i-architecture-dependency-direction counts it).
 */
interface ConflictsPart { networks?: Array<{ rdfBaseConflicts?: Record<string, RdfBaseConflict | undefined> | undefined }> }

/** Drop every offer carrying `enabled` from `config`'s recorded base conflicts. @returns whether it changed the config. */
export function sweepRetiredRdfSwitchOffers(config: ConflictsPart): boolean {
  let changed = false;
  for (const net of config.networks ?? []) {
    const conflicts = net.rdfBaseConflicts;
    if (!conflicts) continue;
    // Whether THIS network lost an offer: an empty map of a network the sweep did not touch is not the sweep's to drop.
    let netChanged = false;
    for (const [spaceId, conflict] of Object.entries(conflicts)) {
      if (!conflict) continue;
      const offered = conflict.offered.filter(o => !('enabled' in o));
      if (offered.length === conflict.offered.length) continue;
      netChanged = true;
      if (offered.length > 0) conflicts[spaceId] = { ...conflict, offered };
      else delete conflicts[spaceId];
    }
    if (netChanged && Object.keys(conflicts).length === 0) delete net.rdfBaseConflicts;
    changed ||= netChanged;
  }
  return changed;
}

/** The boot step: sweep, then persist through `saveConfig`; a failed save is said and retried next boot, never fatal. */
export function migrateRetiredRdfSwitchOffers<C extends ConflictsPart>(config: C, saveConfig: (c: C) => void): void {
  if (!sweepRetiredRdfSwitchOffers(config)) return;
  try {
    saveConfig(config);
    log.info('Swept the RDF switch offers a pre-release build recorded: a network\'s RDF switch now applies at once');
  } catch (err) {
    log.warn(`Could not persist the RDF switch offer sweep (will retry next boot): ${peerText(err)}`);
  }
}
