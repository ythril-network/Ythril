/**
 * Put a network on this instance's list: the one place that does, for a network that is created, forked or joined.
 *
 * An instance that was removed from a network by vote keeps its id in `ejectedFromNetworks` and refuses every sync call for it. That ends
 * here, when this instance's own operator puts the network on the list again or joins one that is on it already; nothing a member sends reaches
 * these functions.
 *
 * Both mutate `cfg`; the caller saves.
 */
import type { Config, NetworkConfig } from '../config/types.js';

/** The operator is in this network again: its sync calls are no longer refused. */
export function endRemovalFrom(cfg: Pick<Config, 'ejectedFromNetworks'>, networkId: string): void {
  if (cfg.ejectedFromNetworks) cfg.ejectedFromNetworks = cfg.ejectedFromNetworks.filter(id => id !== networkId);
}

export function addNetwork(cfg: Pick<Config, 'networks' | 'ejectedFromNetworks'>, network: NetworkConfig): void {
  cfg.networks.push(network);
  endRemovalFrom(cfg, network.id);
}
