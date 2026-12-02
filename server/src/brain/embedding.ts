import { boundedModelJson, boundedErrorText } from '../util/bounded-read.js';
import { getEmbeddingConfig, getModelSlots } from '../config/loader.js';
import { ssrfSafeFetch } from '../util/ssrf.js';
import { allowPrivateForSlot } from '../config/model-egress-policy.js';
import { embeddingsUrlFor } from '../files/converters/vlm-endpoint.js';
import { log, peerText } from '../util/log.js';
import { withJitter } from '../util/backoff.js';
import { embeddingDurationSeconds, embeddingQueueDepth, embeddingRetryTotal } from '../metrics/registry.js';
import { slotTimeoutMs } from '../config/model-slots.js';
import { runLocalInference, warmLocalInference } from './local-inference.js';
import { embedInputCeiling, noteInputCut } from './embed-ceiling.js';
import { boundedPrefix, utf8Bytes } from '../util/bounded-text.js';
import { EmbedUnreachableError, EmbeddingHttpError, BUSY_EMBED_STATUSES } from './embed-errors.js';
import { isConnectionFailure, isTimeoutFailure } from '../util/socket-failure.js';
import { warnOnce, SAY_ONCE_WINDOW_MS } from '../util/warn-once.js';
import { configurationMark, resolvePrefixScheme, type PrefixScheme, type EmbeddingTarget } from './embedding-configuration.js';

// The prefix scheme's type and its resolution live in the configuration leaf (`embedding-configuration.ts`), which the mark is built from;
// re-exported here, where every reader of the embedder has always found them.
export { resolvePrefixScheme, type PrefixScheme };

export interface EmbeddingResult {
  vector: number[];
  model: string;
  dimensions: number;
  /**
   * The mark of the configuration THIS call ran under (`configurationMark`): the model that made the vector, its measured width and the
   * effective prefix scheme of the configuration the call read once. Stored beside the vector as `embeddingConfiguration`
   * (`storedVectorFields`), and what a failed rebuild compares with the configuration in force.
   */
  configuration: string;
}

/**
 * The mark of one call's configuration, from what the call itself read and measured — never the configuration read again after it, which may
 * have changed while the call was queued or in flight, and would then vouch for a vector of the configuration before. Both return sites of
 * {@link embed} build it here, so neither can build it another way.
 */
function configurationOfCall(cfg: { baseUrl?: string; prefixScheme?: PrefixScheme }, model: string, vector: readonly number[]): string {
  return configurationMark({ model, dimensions: vector.length, prefixScheme: resolvePrefixScheme(cfg) });
}

/**
 * The configuration in force now: the configured model and width, and the effective prefix scheme. Read on every call. Here rather than in
 * the configuration leaf (`embedding-configuration.ts`), which must not import the configuration loader: see its docblock.
 */
export function configurationInForce(): EmbeddingTarget {
  const cfg = getEmbeddingConfig();
  return { model: cfg.model, dimensions: cfg.dimensions, prefixScheme: resolvePrefixScheme(cfg) };
}

/**
 * Whether a stored mark (`embeddingConfiguration`) names the configuration in force NOW — read when asked, never captured earlier, so a
 * rebuild's last try decides by what is in force when its job ends (Q-941). Anything that is not a string answers false, never a throw.
 */
export function isMarkOfConfigurationInForce(stored: unknown): boolean {
  return typeof stored === 'string' && stored === configurationMark(configurationInForce());
}

export type EmbeddingTask = 'document' | 'query';

/**
 * Task prefixes, per model family.
 *
 * An asymmetric retrieval model is trained with the query and the stored passage marked differently.
 * Embedding both sides bare does not fail — it just retrieves worse, which is why this went unnoticed on
 * the HTTP path for as long as it did.
 *
 * `qwen` is deliberately one-sided: Qwen3-Embedding takes an instruction on the QUERY only and embeds
 * passages bare. Applying the nomic shape to it would be worse than applying nothing.
 */
const TASK_PREFIX: Record<Exclude<PrefixScheme, 'auto'>, Record<EmbeddingTask, string>> = {
  none:  { document: '', query: '' },
  nomic: { document: 'search_document: ', query: 'search_query: ' },
  qwen:  { document: '', query: 'Instruct: Given a search query, retrieve relevant passages that answer the query\nQuery: ' },
};

/**
 * The exact string that gets embedded.
 *
 * **This is the single input-preparation site, on purpose.** It used to live inside the local branch of
 * `embed()`, so configuring an HTTP endpoint silently dropped the prefix and degraded every search. One
 * function, called once before the branch, is what makes that impossible to reintroduce.
 */
export function prepareInput(
  text: string,
  task: EmbeddingTask,
  cfg: { baseUrl?: string; prefixScheme?: PrefixScheme },
): string {
  return TASK_PREFIX[resolvePrefixScheme(cfg)][task] + text;
}

/**
 * The most bytes the task prefix can add to a text under this config: the larger of the two tasks' prefixes.
 *
 * The chunkers and `embedTextFor` split to the ceiling MINUS this, so what `prepareInput` then sends is at most the ceiling and
 * `embed()`'s last guard never has to cut a chunk. It is here, beside the table it reads, because that table is private.
 */
export function largestTaskPrefixBytes(cfg: { baseUrl?: string; prefixScheme?: PrefixScheme }): number {
  return Math.max(...(['document', 'query'] as const).map(task => utf8Bytes(prepareInput('', task, cfg))));
}

/**
 * Above this many characters, a LOCAL embed is worth one `warn` — it is past the point where a single vector
 * can be about anything specific, and it means something upstream produced an unchunked body. (The local model truncates
 * to its context window; an HTTP embedder refuses an input over its own, so the HTTP branch of `embed()` has a cut of its own,
 * at `embedding.maxInputBytes`.)
 *
 * ~8,000 chars is roughly 2,000 tokens: comfortably inside the model's window (so this is not the truncation
 * threshold, which the tokeniser owns) and comfortably past the point where averaging destroys the signal.
 */
const MAX_LOCAL_EMBED_CHARS = 8_000;

// ── HTTP endpoint fallback ─────────────────────────────────────────────────
/** `input` is already task-prefixed by `prepareInput` — do not prefix again here. */
// `EmbeddingHttpError` is defined in `embed-errors.ts` (the verdict reads it, and that module imports nothing) and re-exported here: one class
// identity for `instanceof` across both import paths. The in-call retry's statuses are `BUSY_EMBED_STATUSES`, beside the queue's wider set.
export { EmbeddingHttpError };

/**
 * Three attempts, and the delays are deliberately SMALL.
 *
 * This sits inside `recall`, which has a deadline the operator set and the caller may have lowered. A textbook
 * 1s/2s/4s backoff would turn one busy moment into a recall that misses its budget and degrades — trading a
 * clear failure for a slow partial answer, which is worse.
 *
 * The refusals that prompted this came back in under 3 milliseconds: the upstream was refusing instantly, not
 * queueing. Against that, a short pause is all it takes for a concurrent burst to clear, and the total added
 * latency in the worst case is under half a second.
 */
const EMBED_RETRY_DELAYS_MS = [120, 360] as const;

function retryAfterMs(response: Response): number | null {
  const raw = response.headers.get('retry-after');
  if (!raw) return null;
  const seconds = Number(raw.trim());
  // Only a plain number of seconds. The HTTP-date form is legal and we do not honour it: parsing a date
  // against our clock to decide a sub-second sleep is more ways to be wrong than it is worth.
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : null;
}

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

/**
 * Ask the endpoint, retrying only a transient refusal.
 *
 * ## Why this exists
 *
 * An operator moved their embedder to a shared GPU endpoint. While a reindex saturated it, EVERY recall
 * failed — the 429 went straight to the caller with no retry, no jitter and no backoff, and the user's query
 * was simply gone. Their words: *"a single retry with a little jitter would absorb this entirely."*
 *
 * The file pipeline had all of this already: persisted jobs, backoff, a terminal `failed` state and a
 * `retry_embed_file` recovery path. Recall had none of it, on the same dependency.
 *
 * A `Retry-After` longer than our own budget is a refusal to wait, not an instruction to: we give up and let
 * the caller see the 429, rather than sleeping past a deadline somebody set.
 */
export async function embedViaHttpWithRetry(
  attempt: (n: number) => Promise<EmbeddingResult>,
): Promise<EmbeddingResult> {
  let lastErr: unknown;
  for (let i = 0; i <= EMBED_RETRY_DELAYS_MS.length; i++) {
    try {
      return await attempt(i);
    } catch (err) {
      lastErr = err;
      const retryable = err instanceof EmbeddingHttpError && BUSY_EMBED_STATUSES.has(err.status);
      const delayLeft = i < EMBED_RETRY_DELAYS_MS.length;
      if (!retryable || !delayLeft) break;

      const base = EMBED_RETRY_DELAYS_MS[i]!;
      const asked = (err as EmbeddingHttpError).retryAfterMs;
      if (asked !== null && asked > base * 4) {
        // The server named a wait we are not willing to take inside a request. Surface the refusal.
        log.warn(`Embedding endpoint asked for ${asked}ms via Retry-After; longer than this request will wait.`);
        break;
      }
      const delay = withJitter(asked !== null && asked > 0 ? Math.min(asked, base * 4) : base);
      embeddingRetryTotal.labels({ status: String((err as EmbeddingHttpError).status) }).inc();
      log.warn(`Embedding endpoint refused (HTTP ${(err as EmbeddingHttpError).status}); `
        + `retrying in ${delay}ms (attempt ${i + 2} of ${EMBED_RETRY_DELAYS_MS.length + 1}).`);
      await sleep(delay);
    }
  }
  throw lastErr;
}

/** How an embed call failed before it had an answer, for the one warning: the connection did not land, it timed out, or something else threw. */
const UNREACHABLE_KINDS = ['unreachable', 'timeout', 'other'] as const;
type UnreachableKind = (typeof UNREACHABLE_KINDS)[number];
const unreachableKey = (endpoint: string, kind: UnreachableKind): string => `${kind} ${endpoint}`;

/**
 * The warning for a failed embed call, said once per endpoint and kind per window. An outage queues a call per record, and a line per call
 * is a thousand lines that say what the first did; the count of what was handed back is `ythril_embed_jobs_handed_back_total`. A call that worked
 * forgets the endpoint's keys, so the next outage is news again, and a wrong address that never works warns again every window instead of once for ever.
 */
const unreachableWarnedOnce = warnOnce<string>({ every: SAY_ONCE_WINDOW_MS });

async function embedViaHttp(
  input: string,
  cfg: ReturnType<typeof getEmbeddingConfig>,
): Promise<EmbeddingResult> {
  // Normalised rather than concatenated: appending `/v1/embeddings` meant this slot required a base
  // WITHOUT `/v1` while vision required one WITH it, for the same server. The probe normalises, so the
  // Models card went green off `/v1/models` while every embed 404'd on `/v1/v1/embeddings` — and a failing
  // embedder does not announce itself, it shows up as recall that returns nothing.
  const url = embeddingsUrlFor(cfg.baseUrl!);
  // External endpoints go through the SSRF-guarded fetch (DNS-resolve + IP-pin + redirect re-validation);
  // a local/trusted endpoint (e.g. on-cluster Ollama, private address) uses a plain fetch, which the guard
  // would rightly reject. Mirrors the vision/STT provider split (SSRF follow-up part 2).
  // External → SSRF-guarded. `allowPrivateForSlot('embedding')` lets a self-hosted OpenAI-compatible
  // embedding server live on a cluster address without dropping the guard: DNS-pinning and redirect
  // re-validation still apply, only the private-address rejection lifts. Per-slot, so an operator whose
  // embedder is on-cluster but whose assist model is a public vendor does not have to relax both.
  const doFetch = cfg.provider === 'external'
    ? (((url: string, init?: RequestInit) =>
        ssrfSafeFetch(url, init ?? {}, { allowPrivate: allowPrivateForSlot('embedding') })) as unknown as typeof fetch)
    : fetch;
  let response: Response;
  try {
    response = await doFetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}),
      },
      body: JSON.stringify({ model: cfg.model, input }),
      signal: AbortSignal.timeout(slotTimeoutMs('embedding', getModelSlots())),
    });
  } catch (err) {
    // What this catch learned and the queue must not have to guess: whether the CONNECTION failed (refused, reset, no route, the name not
    // resolving, the connection's or the slot's own timeout) or something else threw (the address guard's refusal, a header value the runtime
    // refuses, a certificate failure, a bad redirect). Only the first is an outage that waiting cures; it is thrown as a class, the others as the
    // plain `Error` they always were, with the same sentence.
    const unreachable = isConnectionFailure(err);
    const kind: UnreachableKind = !unreachable ? 'other' : isTimeoutFailure(err) ? 'timeout' : 'unreachable';
    const endpoint = peerText(cfg.baseUrl);
    unreachableWarnedOnce(unreachableKey(endpoint, kind), () => {
      const msg = err instanceof Error ? err.message : String(err);
      log.warn(`Embedding endpoint unreachable (${endpoint}): ${peerText(msg)}`);
    });
    const sentence =
      `Could not reach embedding endpoint at ${endpoint}. ` +
      `Make sure an embedding server (e.g. Ollama) is running and configured.`;
    throw unreachable ? new EmbedUnreachableError(sentence) : new Error(sentence);
  }
  if (!response.ok) {
    const body = await boundedErrorText(response);
    throw new EmbeddingHttpError(response.status, body, retryAfterMs(response));
  }
  const json = await boundedModelJson<{ data?: { embedding?: number[] }[] }>(response, 'Embedding API');
  const vector = json.data?.[0]?.embedding;
  if (!vector || vector.length === 0) throw new Error('Embedding API returned empty vector');
  if (vector.length !== cfg.dimensions) {
    log.warn(`Embedding dimensions mismatch: expected ${cfg.dimensions}, got ${vector.length}.`);
  }
  // The endpoint answered with a vector: the next failure to reach it is news again.
  for (const kind of UNREACHABLE_KINDS) unreachableWarnedOnce.forget(unreachableKey(peerText(cfg.baseUrl), kind));
  return { vector, model: cfg.model, dimensions: vector.length, configuration: configurationOfCall(cfg, cfg.model, vector) };
}

/**
 * Start the local inference process and load the model into it, without running an actual embed.
 * Returns once the model is loaded (immediately if it already is).
 * No-op when an external HTTP embedding endpoint is configured.
 */
export async function warmEmbeddingModel(): Promise<void> {
  const cfg = getEmbeddingConfig();
  if (cfg.baseUrl) return; // External endpoint — nothing local to warm
  await warmLocalInference({ modelId: cfg.model });
}

// ── Public API ─────────────────────────────────────────────────────────────
/**
 * Generate an embedding vector for the given text.
 *
 * Uses the bundled local ONNX model (nomic-embed-text-v1.5) by default —
 * works out-of-the-box with no external services required.
 *
 * Set `embedding.baseUrl` in config.json to route through an OpenAI-compatible
 * HTTP endpoint instead (e.g. Ollama, OpenAI, etc.).
 *
 * @param task  'document' (default) marks the text as a stored passage; 'query' marks it as a search
 *              query. How that mark is applied depends on `embedding.prefixScheme` — see `prepareInput`.
 *              The prefix is applied ONCE here, before the local/HTTP branch, so both paths embed the
 *              same string. It used to be applied inside the local branch only.
 */
export async function embed(
  text: string,
  task: EmbeddingTask = 'document',
): Promise<EmbeddingResult> {
  const cfg = getEmbeddingConfig();
  const input = prepareInput(text, task, cfg);

  embeddingQueueDepth.inc();
  try {
    if (cfg.baseUrl) {
      // The last guard. An HTTP embedder REFUSES an input over its context (HTTP 400/413) where the bundled model truncates, and
      // what reaches this line with no chunker in front of it (a fact, an entity's text, a search query, a long caption) has
      // nothing else bounding it. Cut ONCE per call, outside the retry closure below, so a 503 retry sends the same text and does not
      // count again. The chunkers and `embedTextFor` split to the ceiling less the task prefix, so a chunk never comes here cut.
      const sent = boundedPrefix(input, embedInputCeiling(cfg));
      if (sent.cut) noteInputCut('http', utf8Bytes(input), utf8Bytes(sent.text));
      // External HTTP endpoint configured — delegate entirely
      // Retried here rather than inside `embedViaHttp` so the whole request — including building it — is what
      // gets re-attempted, and so the local path below is untouched: a local model queues you rather than
      // refusing you because it is busy.
      const end = embeddingDurationSeconds.startTimer();
      try {
        return await embedViaHttpWithRetry(() => embedViaHttp(sent.text, cfg));
      } finally {
        end();
      }
    }

    // A vector over this much text averages away everything specific in it. The model truncates to its context
    // window (in the inference process, `brain/embed-process.ts`, which owns why that matters), so this is not the
    // truncation threshold: it is the point past which something upstream produced an unchunked body.
    if (input.length > MAX_LOCAL_EMBED_CHARS) {
      log.warn(`Embedding input is ${input.length} chars; the local model truncates to its context window. `
        + 'A vector over this much text averages away everything specific in it — chunk the source instead.');
    }

    // The model runs in another process (`brain/local-inference.ts`): this thread stays free while it works. The
    // string handed over is the PREPARED one, and it is stamped with the model the process says it used, never
    // `cfg.model` read above: config can change while a request is queued, and `embed-record.ts` treats the stamp
    // as its "unchanged" fingerprint. A query goes ahead of queued documents.
    const result = await runLocalInference({ input, lane: task === 'query' ? 'query' : 'document', modelId: cfg.model });
    // The process's own timing, so the histogram keeps meaning "one embedding": around the round trip it would
    // absorb the wait behind other requests (that wait is `ythril_embed_wait_seconds`).
    embeddingDurationSeconds.observe(result.inferenceMs / 1000);
    const vector = result.vector;

    if (vector.length !== cfg.dimensions) {
      log.warn(
        `Embedding dimensions mismatch: expected ${cfg.dimensions}, got ${vector.length}. ` +
        `Update embedding.dimensions in config.json.`,
      );
    }
    return { vector, model: result.modelId, dimensions: vector.length, configuration: configurationOfCall(cfg, result.modelId, vector) };
  } finally {
    embeddingQueueDepth.dec();
  }
}
