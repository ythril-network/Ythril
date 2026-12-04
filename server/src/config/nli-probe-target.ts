/**
 * The contradiction judge (NLI) as a probe sees it: which endpoint, which model, which key, and whether it is egress.
 *
 * Written once because three callers ask it — the test-connection route, the board's model stages and About's
 * Components row — and it was resolved by hand at the first two. What a copy drops is the external rule: an endpoint
 * that is not the bundled sidecar (loopback or a bare service name) is egress and must go through the SSRF guard, and
 * a copy that assumed `external: false` would reach a remote judge with a plain fetch.
 */
import { getMediaEmbeddingConfig, getNliApiKey } from './loader.js';
import { isLocalModelEndpoint } from './model-egress-policy.js';

export interface NliProbeTarget {
  baseUrl?: string;
  model?: string;
  apiKey?: string;
  /** True for every endpoint that is not the bundled sidecar. False while nothing is configured. */
  external: boolean;
}

export function nliProbeTarget(): NliProbeTarget {
  const nli = getMediaEmbeddingConfig().nli;
  const baseUrl = nli?.baseUrl;
  const apiKey = getNliApiKey();
  return {
    ...(baseUrl ? { baseUrl } : {}),
    ...(nli?.model ? { model: nli.model } : {}),
    ...(apiKey ? { apiKey } : {}),
    external: !!baseUrl && !isLocalModelEndpoint(baseUrl),
  };
}
