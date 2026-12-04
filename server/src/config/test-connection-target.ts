/**
 * Which endpoint `POST /api/admin/media-config/test-connection` probes for a target: base URL, model, key, wire, and
 * whether it is egress.
 *
 * Out of `api/media-config.ts`, which is at its size ceiling (`no-new-god-files`), and one question: *"what would this
 * target's inference call, and with which key"*. The probe itself, with its address guard, is `probeSlotEndpoint`.
 *
 * What it prevents on the decision target (`Q-62`): the key reaching a host nobody acknowledged. The probe only lists
 * models, so it may run before consent, but a key is something sent — "Nothing is sent until the host is acknowledged"
 * (docs/integration-guide/05b-media-embedding.md). Until `egressConsented` says yes the key is withheld, and the caller
 * reports that the key was not checked. The external flag is the endpoint's, as inference reaches it, never assumed.
 */
import type { ChatWire } from '../util/model-chat.js';
import { getMediaEmbeddingConfig, getEmbeddingConfig, getEmbeddingApiKey, getRerankApiKey } from './loader.js';
import { assistProbeTarget } from './assist-backend.js';
import { nliProbeTarget } from './nli-probe-target.js';
import { getDecisionModelConfig, getDecisionApiKey } from './decision-model.js';
import { egressConsented } from './egress-consent.js';
import { isLocalModelEndpoint } from './model-egress-policy.js';

export type TestConnectionTarget = 'vision' | 'stt' | 'assist' | 'embedding' | 'nli' | 'rerank' | 'decision';

export interface ResolvedTestTarget {
  baseUrl?: string;
  model?: string;
  apiKey?: string;
  external: boolean;
  wire?: ChatWire;
  /** True when the key was withheld because the host is not acknowledged: the probe's answer says nothing about it. */
  keyWithheld: boolean;
}

export function testConnectionTarget(target: TestConnectionTarget, opts: { fallback?: boolean } = {}): ResolvedTestTarget {
  if (target === 'decision') {
    const d = getDecisionModelConfig();
    const keyWithheld = !egressConsented(d);
    const apiKey = keyWithheld ? undefined : getDecisionApiKey();
    return { baseUrl: d.baseUrl, model: d.model, ...(apiKey ? { apiKey } : {}), external: !isLocalModelEndpoint(d.baseUrl), keyWithheld };
  }
  // The contradiction judge, resolved where the board and About resolve it. It lists models and sends no record text.
  if (target === 'nli') return { ...nliProbeTarget(), keyWithheld: false };
  if (target === 'embedding') {
    const e = getEmbeddingConfig();
    return { baseUrl: e.baseUrl, model: e.model, apiKey: getEmbeddingApiKey(), external: e.provider === 'external', keyWithheld: false };
  }
  // The primary, or its fallback (`F-33`) — each over the API it speaks, the Claude API included (`F-33.1`).
  if (target === 'assist') return { ...assistProbeTarget(!!opts.fallback), keyWithheld: false };
  const cfg = getMediaEmbeddingConfig();
  if (target === 'vision') {
    return { baseUrl: cfg.vision?.baseUrl, model: cfg.vision?.model, apiKey: cfg.vision?.apiKey, external: cfg.visionProvider === 'external', keyWithheld: false };
  }
  if (target === 'stt') {
    return { baseUrl: cfg.stt?.baseUrl, model: cfg.stt?.model, apiKey: cfg.stt?.apiKey, external: cfg.sttProvider === 'external', keyWithheld: false };
  }
  // The cross-encoder. Like the NLI probe this only lists models — no query, no passages.
  const baseUrl = cfg.rerank?.baseUrl;
  return { baseUrl, model: cfg.rerank?.model, apiKey: getRerankApiKey(), external: !!baseUrl && !isLocalModelEndpoint(baseUrl), keyWithheld: false };
}
