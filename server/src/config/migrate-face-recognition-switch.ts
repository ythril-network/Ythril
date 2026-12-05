/**
 * The part of the config this reads (`Config['mediaEmbedding']`), named structurally: a module `loader.ts` imports that imported `types.ts`
 * would join the config's import cycle (check-i-architecture-dependency-direction counts it).
 */
interface MediaPart { mediaEmbedding?: { faceRecognition?: object; levels?: { images?: string } } }

/**
 * Face recognition lost its own on/off switch — the image ladder's `recognition` rung is the gate now,
 * and `faceRecognition.enabled` survives only as the infra (env) pin.
 *
 * The danger this migration exists to prevent: `enabled` used to default to **false**, so on almost every
 * instance faces were OFF while the image ceiling sat at its old default of `auto` — which the ladder
 * reads as "recognition allowed". Simply dropping the switch would therefore have started face detection
 * and stored face EMBEDDINGS — biometric data — on upgrade, with nobody having asked for it.
 *
 * So: wherever faces were effectively off (`enabled: false` in the stored config) and the image ceiling
 * would now permit them, lower that ceiling to `caption`. `caption` is the faithful translation of the old
 * state — images were still described and embedded, only faces were skipped — whereas `off` would also
 * silently stop captioning. Then drop the dead field so the new default (true = infra pin only) applies.
 *
 * Durable, like `migrateMediaEmbeddingMasterSwitch`: the media-config PATCH handler merges the RAW on-disk
 * block, so an in-memory-only fix would be undone — and would flip faces ON — the next time an admin saved.
 * Idempotent: a no-op once `enabled` is gone. Moved out of `loader.ts` (Q-141, its size ceiling), which re-exports it.
 *
 * @returns true if it changed the config (caller persists).
 */
export function migrateFaceRecognitionSwitch(config: MediaPart): boolean {
  const media = config.mediaEmbedding;
  const face = media?.faceRecognition as { enabled?: boolean } | undefined;
  if (!media || !face || !('enabled' in face)) return false;
  const wasDisabled = face.enabled === false;
  delete face.enabled;
  if (wasDisabled) {
    const levels = { ...(media.levels ?? {}) };
    // Only lower a ceiling that would newly permit faces; anything at/below `caption` already agrees.
    if (levels.images === undefined || levels.images === 'auto' || levels.images === 'recognition') {
      levels.images = 'caption';
    }
    media.levels = levels;
  }
  return true;
}
