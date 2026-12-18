/**
 * The listeners of one in-process signal: who hears it, and what a listener that throws costs.
 *
 * ## The question it answers
 *
 * "How does a leaf module let a layer above it hear that something happened, without importing that layer?" The writer sits low in the import graph and the reader
 * above it, so the writer announces through a registry the reader registers with (`rdf/triple-index/applied.ts`, `rdf/triple-index/index-replaced.ts`).
 *
 * ## What it decides, so no caller can drop it
 *
 * **A listener's throw never reaches the announcer.** The announcement follows a write that stands, so one broken listener must not fail it or stop the listeners
 * after it. What is done with the throw is the caller's to say, and it is required (`onFailure`): a registry that swallowed it silently would hide a broken reader.
 */

/** What a registry hands its owner: register, announce, and ask whether anything listens. */
export interface ListenerRegistry<E> {
  /** Call `fn` with every event announced from now on; answers the function that stops it. */
  on(fn: (event: E) => void): () => void;
  /** Announce `event` to every listener, in the order they registered. Never throws. */
  announce(event: E): void;
  /** Whether anything listens: a writer reads the data of its event only then. */
  heard(): boolean;
}

/** A registry whose listener failures go to `onFailure` (it may say nothing, and then says why in its own comment). */
export function createListenerRegistry<E>(onFailure: (err: unknown, event: E) => void): ListenerRegistry<E> {
  const listeners = new Set<(event: E) => void>();
  return {
    on(fn) {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    announce(event) {
      for (const fn of listeners) {
        try { fn(event); } catch (err) { onFailure(err, event); }
      }
    },
    heard: () => listeners.size > 0,
  };
}
