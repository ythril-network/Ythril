/**
 * How a model gets onto the bundled ollama or whisper container, for an error or a status that says a model is missing.
 *
 * Since bundle-396 those two containers run offline: they read their models from a volume that a one-shot compose service
 * (`ollama-models`, `whisper-models`) fills before they start, from the list in .env. A model an admin picks later in
 * Settings is therefore not on disk until it is in that list and the service ran again. Without this hint the operator
 * reads Ollama's own "try pulling it first", which is impossible inside a read-only, offline container, or whisper's bare
 * `500 Internal Server Error`, which names nothing (both measured 2026-12-02).
 *
 * Prevents: an error that sends the operator to a step they cannot take, or to no step at all. It answers only for the
 * compose service names: an endpoint anywhere else is a server the operator runs, which may well pull on its own.
 */

/** The compose services that run the bundled sidecars, with the knob and the service that fetch their models. */
const BUNDLED: Readonly<Record<string, { knob: string; job: string }>> = {
  ollama: { knob: 'OLLAMA_PULL_MODELS', job: 'ollama-models' },
  whisper: { knob: 'WHISPER_PULL_MODELS', job: 'whisper-models' },
};

/** The sentence that says how `model` gets onto the bundled sidecar at `baseUrl`, or null when the endpoint is not a bundled one. */
export function bundledPullHint(baseUrl: string, model: string): string | null {
  let host: string;
  try { host = new URL(baseUrl).hostname; } catch { return null; }
  const bundled = BUNDLED[host];
  if (!bundled) return null;
  return `the bundled ${host} container runs offline and serves only the models fetched for it: if "${model}" is not among them, add it to ${bundled.knob} in .env and run \`docker compose up ${bundled.job}\``;
}

/** The statuses a missing model gets: Ollama answers 404, an offline faster-whisper-server a 5xx. */
const missingModelStatus = (status: number): boolean => status === 404 || status >= 500;

/** `text` with the bundled pull hint appended when `status` is one a missing model gets from a bundled sidecar. */
export function withBundledPullHint(text: string, baseUrl: string, model: string, status: number): string {
  const hint = missingModelStatus(status) ? bundledPullHint(baseUrl, model) : null;
  return hint ? `${text} (${hint})` : text;
}

/**
 * A provider's HTTP error, `<label> HTTP <status>: <body>`, with the bundled pull hint appended when the answer is one a
 * missing model gets from a bundled sidecar. One spelling for every provider, so none can drop the hint.
 */
export function modelErrorText(label: string, baseUrl: string, model: string, status: number, body: string): string {
  return withBundledPullHint(`${label} HTTP ${status}: ${body}`, baseUrl, model, status);
}
