/**
 * The load step that forgets a member's decline stored with no reason, and a reason stored with no decline (Q-1123, S-R2).
 *
 * ## What it prevents
 *
 * A release before the reasons existed stored every decline as a bare id, and a decline with no reason reads as "the member left the space": it is
 * not asked again and the cycle is a success. Such a decline can as well be a space the member never carried or has not accepted yet, on every
 * network type, and that space then never syncs while everything reads healthy. Forgetting it costs one request: the member is asked at the next
 * cycle and says why. A member that did leave the space declines once more with no reason and is left alone until the next start.
 *
 * Such a release also lifts a decline without knowing the reason beside it. The reason that stays behind says that the member's marks for the
 * space were never dropped, so it is lifted here, marks included.
 */
import { log, peerText } from '../util/log.js';
import { halfStoredDeclines, liftDecline } from '../sync/stored-decline.js';
import type { NetworkConfig } from './types.js';

/** The part of the config the step reads. */
interface DeclinesPart { networks?: NetworkConfig[] }

/** Forget the half-stored declines of `config`. @returns whether it changed the config. */
function forgetReasonlessDeclines(config: DeclinesPart): boolean {
  let changed = false;
  for (const net of config.networks ?? []) {
    for (const member of net.members ?? []) {
      for (const networkSpaceId of halfStoredDeclines(member)) changed = liftDecline(net, member, networkSpaceId) || changed;
    }
  }
  return changed;
}

/** The boot step: forget, then persist through `saveConfig`; a failed save is said and retried next boot, never fatal. */
export function forgetReasonlessDeclinesOnBoot<C extends DeclinesPart>(config: C, saveConfig: (c: C) => void): void {
  if (!forgetReasonlessDeclines(config)) return;
  try {
    saveConfig(config);
    log.info('Forgot the declined spaces stored without a reason: each member is asked again at its next sync and says why');
  } catch (err) {
    log.warn(`Could not persist the forgotten declines (will retry next boot): ${peerText(err)}`);
  }
}
