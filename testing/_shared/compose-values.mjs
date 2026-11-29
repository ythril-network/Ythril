/**
 * What a compose value means once its `${VAR:-default}` is resolved: the reading every gate over the shipped compose files shares.
 *
 * ## What this prevents
 *
 * A gate that reads a written value as its meaning. `cpus: ${OLLAMA_CPUS:-0}` is a written key, and a truthy read takes it for a ceiling,
 * but Docker reads 0 as no ceiling at all (Q-927: the container-hardening check passed such a service as limited). Every reader resolves the
 * default here and asks what the value means, so two gates never answer the same line two ways.
 *
 * It imports nothing, so a check that loads js-yaml from a folder of its own (`--modules`) can use it as well as the compose reader.
 */

/** `${VAR:-default}` resolved to its default wherever it stands in the value — a port or option written with a variable means what its default says. */
export const resolveDefaults = (value) => String(value).replace(/\$\{[A-Za-z0-9_]+:-([^}]*)\}/g, '$1');

/** Is the whole value one `${VAR:-default}` — a ceiling a bigger runner can raise without editing the file? */
export const isOverridable = (value) => /^\$\{[A-Z0-9_]+:-[^}]+\}$/.test(String(value).trim());

/** A service key's value with its default resolved, as a trimmed string; null when the service does not declare it. */
export function resolvedValue(service, key) {
  const raw = service?.[key];
  return raw === undefined || raw === null ? null : resolveDefaults(String(raw).trim());
}

/**
 * Does the service run under a CPU ceiling by default? Only a positive number is one: an absent key and `0` (Docker's "no ceiling", which
 * `compose config` drops) are not, and neither is a value that is not a number.
 */
export function hasCpuCeiling(service) {
  const text = resolvedValue(service, 'cpus');
  if (text === null || text === '') return false;
  const value = Number(text);
  return Number.isFinite(value) && value > 0;
}
