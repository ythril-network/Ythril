/**
 * Which embedding configuration was a vector made under, and is it the one in force?
 *
 * ## What it prevents
 *
 * A rebuild that fails keeps a stored vector only while that vector is still right, and recall serves what is stored. Nothing recorded which
 * configuration made a vector, so the rebuild could not tell a right vector from one of a previous width or prefix scheme, took every vector
 * for one it could not vouch for, and a reindex under a wrong key unset a whole space on its jobs' last tries (Q-941). Every stored vector now
 * carries its mark (`embeddingConfiguration`, written by `storedVectorFields`, `brain/stored-vector-fields.ts`), and this leaf answers the one
 * question about it.
 *
 * ## The mark
 *
 * The JSON array `[model, width, prefixScheme]` as a string: what a configuration IS for a vector. A colon-joined string collides on an Ollama
 * tag (`nomic-embed-text:latest` holds a colon); an object compares order-sensitively in Mongo. The width is a number whatever type it came in.
 * The prefix scheme is the EFFECTIVE one (`resolvePrefixScheme`): under `auto` a change of endpoint changes the scheme, and naming `nomic` where
 * `auto` already meant it changes nothing. Similarity is not part of it: it shapes the search index, not a vector.
 *
 * ## The guard inside
 *
 * {@link isMarkOfConfigurationInForce} reads the configuration when it is asked, never one captured earlier: a rebuild's last try decides
 * against the configuration in force when its job ends. A mark that is absent or not a string is never current, and never a throw.
 *
 * The mark names what the configuration SAYS, not the model's weights: new weights under the same name are invisible to it, which only a
 * digest of the weights could tell and the HTTP path cannot give.
 */
import { getEmbeddingConfig } from '../config/loader.js';

export type PrefixScheme = 'auto' | 'none' | 'nomic' | 'qwen';

/** What a vector is made by: its model, its width and the effective prefix scheme. */
export interface EmbeddingTarget {
  model: string;
  dimensions: number;
  prefixScheme: string | null;
}

/**
 * Resolve `auto` to the scheme this instance used BEFORE the setting existed.
 *
 * The bundled local model is nomic, and the local path always prefixed. The HTTP path never did — that
 * was the bug, but it is also the behaviour every existing external corpus was embedded under, so `auto`
 * must keep reproducing it or upgrading would silently invalidate those vectors. An operator running
 * nomic behind Ollama has to opt in to `nomic` and re-index; the UI warns exactly as it does for a model
 * change.
 */
export function resolvePrefixScheme(cfg: { baseUrl?: string; prefixScheme?: PrefixScheme }): Exclude<PrefixScheme, 'auto'> {
  const scheme = cfg.prefixScheme ?? 'auto';
  if (scheme !== 'auto') return scheme;
  return cfg.baseUrl ? 'none' : 'nomic';
}

/** The configuration in force now: the configured model and width, and the effective prefix scheme. Read on every call. */
export function configurationInForce(): EmbeddingTarget {
  const cfg = getEmbeddingConfig();
  return { model: cfg.model, dimensions: cfg.dimensions, prefixScheme: resolvePrefixScheme(cfg) };
}

/** Whether two targets are one configuration. An absent `a` (a run written before targets existed) never is. */
export function sameConfiguration(a: EmbeddingTarget | undefined, b: EmbeddingTarget): boolean {
  return !!a && a.model === b.model && Number(a.dimensions) === Number(b.dimensions)
    && (a.prefixScheme ?? null) === (b.prefixScheme ?? null);
}

/** The mark a vector made under `target` carries. */
export function configurationMark(target: EmbeddingTarget): string {
  return JSON.stringify([target.model, Number(target.dimensions), target.prefixScheme ?? null]);
}

/** Whether a stored mark names the configuration in force NOW. Anything that is not a string answers false. */
export function isMarkOfConfigurationInForce(stored: unknown): boolean {
  return typeof stored === 'string' && stored === configurationMark(configurationInForce());
}
