/**
 * The fields a stored vector is written with: the vector, the model that made it, and the configuration that made it — always together.
 *
 * ## What it prevents
 *
 * A rebuild that fails keeps a stored vector only when its mark (`embeddingConfiguration`) names the configuration in force
 * (`isMarkOfConfigurationInForce`, `brain/embedding-configuration.ts`). Five writers spelled `{ embedding, embeddingModel }` by hand (the embed
 * job's success write, the merge, the inline write, the derived-text writer and the chunk producer), and a writer that stores a vector without
 * its mark stores one the next failing reindex unsets although it is right (Q-941). This is the one place that spells the vector field with a
 * value; `a-stored-vector-carries-its-configuration` holds every other source to that.
 *
 * It throws on a result without a configuration rather than store a vector no rebuild can vouch for: a stub of `embed()` that leaves it out
 * fails loudly here, not silently on the next reindex.
 */
/**
 * What it reads of an embed call's result (`EmbeddingResult`, `brain/embedding.ts`), spelled here rather than imported: the embedder sits in the
 * server's largest import cycle, which `check-i-architecture-dependency-direction` holds to a ceiling, and this leaf must stay out of it.
 */
export interface EmbedOutcome {
  vector: number[];
  model: string;
  configuration?: string | undefined;
}

/** A stored vector's fields, written together. */
export interface StoredVectorFields {
  embedding: number[];
  embeddingModel: string;
  embeddingConfiguration: string;
}

/** The fields one embed call's result is stored under. */
export function storedVectorFields(result: EmbedOutcome): StoredVectorFields {
  if (typeof result.configuration !== 'string' || result.configuration.length === 0) {
    throw new Error('storedVectorFields: the embed result names no configuration, so the vector could not be told current by a rebuild');
  }
  return { embedding: result.vector, embeddingModel: result.model, embeddingConfiguration: result.configuration };
}
