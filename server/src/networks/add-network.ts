/**
 * Put a network on this instance's list: the one place that does, for a network that is created, forked or joined.
 *
 * An instance that was removed from a network by vote keeps its id in `ejectedFromNetworks` and refuses every sync call for it. That ends
 * here, when this instance's own operator puts the network on the list again; nothing a member sends reaches this function.
 *
 * Mutates `cfg`; the caller saves.
 */
import type { Config, NetworkConfig } from '../config/types.js';

export function addNetwork(cfg: Pick<Config, 'networks' | 'ejectedFromNetworks'>, network: NetworkConfig): void {
  cfg.networks.push(network);
  if (cfg.ejectedFromNetworks) cfg.ejectedFromNetworks = cfg.ejectedFromNetworks.filter(id => id !== network.id);
}
