/**
 * Face recognition pipeline.
 *
 * Uses @vladmandic/human with the CPU backend (pure JavaScript, no GPU, no
 * native TensorFlow bindings, no WASM file path configuration).
 * Model: BlazeFace Back (detection) + FaceRes (descriptor). FaceRes itself outputs 1024 dimensions;
 * @vladmandic/human reduces them to the 128 the gallery stores — see face-descriptor.ts.
 *
 * Pipeline per image:
 *
 *  1. Read the picture's size from its header; for the bundled recogniser also its pixels, at most 3840 on the longer side (face-picture.ts)
 *  2. Create tf.Tensor3D via human.tf (bundled TF.js) from pixel data
 *  3. human.detect() → per-face {embedding (reduced to FACE_DESCRIPTOR_DIMS), boxRaw (normalised bbox)}
 *  4. For each detected face with a valid embedding:
 *     a. Gallery search: $vectorSearch (exact) on faceEmbedding index, post-
 *        match for faceEntityId, top-1
 *     b. If score >= confidenceThreshold → auto-label: set faceEntityId on
 *        the chunk, update parent FileMetaDoc.entityIds
 *     c. Upsert face-chunk record ({fileId}#face-chunk{i}) with parentFileId,
 *        faceEmbedding, faceBbox, optionally faceEntityId + faceScore
 *
 * Model files (NOT bundled — must be placed manually):
 *   DATA_ROOT/<modelPath>/blazeface-back.json + .bin  (~0.5 MB, detection)
 *   DATA_ROOT/<modelPath>/faceres.json + .bin          (~6.7 MB, 1024-wide, reduced to 128 by the library)
 *
 * All four are at https://vladmandic.github.io/human-models/models/ (the package's own page has no blazeface-back).
 */

import path from 'path';
import { authorRef } from '../../config/author.js';
import { MongoServerError } from 'mongodb';
import { col, asFilter } from '../../db/mongo.js';
import type { PlaintextFile } from '../plaintext-file.js';
import { getDataRoot, getFaceRecognitionConfig } from '../../config/loader.js';
import { faceRecognitionAllowed } from '../converters/media-level.js';
import { updateFileMeta } from '../file-meta.js';
import { linksStartingFrom } from '../../brain/link-adjacency.js';
import { log, peerText } from '../../util/log.js';
import { SAY_ONCE_WINDOW_MS, warnOnce } from '../../util/warn-once.js';
import { isUsableDescriptor } from './face-descriptor.js';
import { faceDescriptorDimsFor, liveIndexName } from '../../spaces/vector-index.js';
import type { FileMetaDoc, EntityDoc } from '../../config/types.js';
import type { Config as HumanConfig, Result } from '@vladmandic/human';
import { detectFacesExternal, externalFaceReady, inProcessFallbackAllowed } from './face-external.js';
import { facePixels, pictureSize, tooLargeForFaces, type PictureSize } from './face-picture.js';
import { spaceCollection } from '../../db/space-collection.js';
import { markFileProcessing, upsertDerivedFileRow } from '../derived-fields.js';
import { NOT_A_FLAGGED_ROW } from '../live-file-row.js';
import { withoutAskingForRoom } from '../../quota/space-room.js';
import { assertHoldsClaim, isAbandonment, stopIfLeaseLost, type JobClaim } from './lease.js';
import { IMAGE_STEPS, type MediaRunOpts } from './progress.js';
import { predicateRecall, type PredicateIdMemo } from '../../brain/predicate-recall.js';
import { isMaxTimeExpired } from '../../db/max-time.js';
import { isStoreUnreachable } from '../../db/store-condition.js';
import { isIndexNotQueryableYet } from '../../brain/index-not-queryable.js';
import { holdsRecordTheIndexShouldServe } from '../../brain/index-should-serve.js';
import { facesStoredUnmatchedTotal } from '../../metrics/registry.js';

// ── Singleton Human instance (lazy init) ──────────────────────────────────

type HumanInstance = {
  tf: any;
  load(): Promise<void>;
  detect(input: unknown): Promise<Result>;
};

let _human: HumanInstance | null = null;
// serialise concurrent initialisations — only one load() runs at a time
let _humanLoading: Promise<HumanInstance> | null = null;

/**
 * The "fallback is disabled, so this image was skipped" warning: said once per OUTAGE of the external provider.
 *
 * A provider that is down is down for every image in the backlog, so a per-image log would emit
 * thousands of identical lines and bury the one an operator needs to read. It is a `warnOnce` and not a
 * process-lifetime boolean because the condition can clear: {@link noteExternalFaceProviderAnswered} forgets it
 * when the provider answers, so a second outage hours later is said again rather than read as the first one's
 * silence. The key is a constant — one provider, one condition.
 */
const FALLBACK_DISABLED = 'fallback-disabled';
const fallbackDisabledSaid = warnOnce<string>({ max: 1 });

/** Say that an image was skipped because the provider did not answer and the fallback is off. Returns whether the line was written. */
export function sayFallbackDisabledOnce(): boolean {
  return fallbackDisabledSaid(FALLBACK_DISABLED, () => {
    log.warn(
      'Face recogniser: the external provider did not answer and the in-process fallback is disabled, '
      + 'so this image was skipped rather than embedded with the bundled model. The media job will retry. '
      + 'Set mediaEmbedding.faceRecognition.externalModel.allowInProcessFallback=true to accept vectors '
      + 'from a different embedder in the same gallery. Logged once until the provider answers again.',
    );
  });
}

/** The external provider answered: the outage, if there was one, is over, so the next one is reported. Also the test reset. */
export function noteExternalFaceProviderAnswered(): void {
  fallbackDisabledSaid.forget(FALLBACK_DISABLED);
}

async function getHuman(): Promise<HumanInstance> {
  if (_human) return _human;
  if (_humanLoading) return _humanLoading;

  _humanLoading = (async (): Promise<HumanInstance> => {
    const faceCfg = getFaceRecognitionConfig();
    const modelDir = path.resolve(getDataRoot(), faceCfg.modelPath);
    // file:// URI with trailing slash — required by human's TF.js model loader
    const modelBasePath = `file://${modelDir.replace(/\\/g, '/')}/`;

    // Dynamic import: resolves to human.node.js (exports["node"] condition)
    // — includes TF.js cpu + wasm + tensorflow backends in one bundle.
    const { default: Human } = await import('@vladmandic/human');

    const humanCfg: Partial<HumanConfig> = {
      debug: false,
      async: true,
      // CPU backend: pure JavaScript TF.js, zero native deps, no WASM file paths.
      // Sufficient for a background processing job.
      backend: 'cpu',
      modelBasePath,
      cacheModels: true,
      cacheSensitivity: 0, // always use the cached model — no live-input drift check
      warmup: 'none',
      face: {
        enabled: true,
        detector: {
          modelPath: 'blazeface-back.json',
          rotation: false,     // skip rotation for speed — photos are typically upright
          maxDetected: 20,
          minConfidence: 0.3,
          iouThreshold: 0.1,
          return: false,
        },
        mesh: { enabled: false },
        attention: { enabled: false },
        iris: { enabled: false },
        description: {
          enabled: true,
          // FaceRes emits a 1024-wide descriptor; the library reduces it to FACE_DESCRIPTOR_DIMS before we
          // ever see it. Age/gender are computed here too.
          modelPath: 'faceres.json',
          minConfidence: 0.0,
          skipFrames: 0,
        },
        emotion: { enabled: false },
        antispoof: { enabled: false },
        liveness: { enabled: false },
      },
      hand: { enabled: false },
      body: { enabled: false },
      gesture: { enabled: false },
      object: { enabled: false },
      segmentation: { enabled: false },
    };

    const instance = new (Human as any)(humanCfg) as HumanInstance;
    log.info('Face recogniser: loading models…');
    await instance.load();
    log.info('Face recogniser: models loaded');
    _human = instance;
    return instance;
  })();

  try {
    return await _humanLoading;
  } catch (err) {
    // Allow retry on next call if init failed
    _humanLoading = null;
    throw err;
  }
}

// ── Gallery search ─────────────────────────────────────────────────────────

/**
 * Does this face label still point at an entity that exists?
 *
 * Fail closed when it does not. `deleteEntity` unlabels faces as it deletes, but that cascade cannot
 * reach records orphaned by a delete that happened BEFORE it shipped — and without this check those
 * records keep seeding new auto-labels with a dead id, so the dangling reference grows instead of
 * decaying. Cheap: one `_id` lookup, and only for a match that already cleared the threshold.
 *
 * Exported as its own seam so it can be tested without standing up a `$vectorSearch` index — the
 * gallery query around it needs one, this rule does not, and a rule that can only be exercised
 * through slow infrastructure tends to end up untested.
 */
export async function labelStillResolves(spaceId: string, entityId: string): Promise<boolean> {
  const person = await col<EntityDoc>(spaceCollection(spaceId, 'entities'))
    .findOne(asFilter<EntityDoc>({ _id: entityId }), { projection: { _id: 1 } });
  if (person) return true;
  log.debug(`Face gallery match in ${spaceId} points at deleted entity ${entityId} — ignoring`);
  return false;
}

/**
 * The gallery could not give an answer — distinct from "no match", which is one.
 *
 * `embedImage` rethrows it so the media job is DEFERRED and run again (`job-queue.ts: deferJob`, no attempt spent). Returning
 * `null` instead writes the face chunk unlabelled, and nothing ever runs it again: a timeout or an index still updating would
 * become a permanently unlabelled face, indistinguishable from a stranger.
 */
export class GalleryIncompleteError extends Error {
  constructor(spaceId: string, why: string) {
    super(`face gallery search in '${spaceId}' could not complete (${why}) — retry`);
    this.name = 'GalleryIncompleteError';
  }
}

/**
 * What a gallery search answers (bundle-236, Q-698): a person (`match`), no one (`no_match`: the gallery ANSWERED), or nothing
 * (`could_not_answer`: the index refuses every search, or the job's deferrals ran out). Only `could_not_answer` lets a face keep a label
 * it already had, so a stranger and a gallery that was down are never the same answer.
 */
export type GalleryAnswer =
  | { kind: 'match'; entityId: string; score: number }
  | { kind: 'no_match' }
  | { kind: 'could_not_answer'; reason: 'index_unavailable' | 'deferral_spent' };

const NO_MATCH: GalleryAnswer = { kind: 'no_match' };

/** The whole budget one gallery search gets. A media job is background work: accuracy over speed. */
const GALLERY_BUDGET_MS = 30_000;

/** The labelled faces: the gallery's records, and the only ones whose absence makes an empty or refused search an answer. */
const LABELLED_FACE = { faceEntityId: { $exists: true, $ne: null } };

/**
 * Does the space hold a labelled face the face index should be serving (Q-327)? Any age: the gallery has no fresh-write scan, so a face
 * labelled seconds ago is one the search must still find. A failed read answers `true` (`holdsRecordTheIndexShouldServe`): the face is
 * deferred, never stored matched to no one on a read that did not run.
 */
function holdsLabelledFace(spaceId: string, startedAt: number): Promise<boolean> {
  return holdsRecordTheIndexShouldServe(spaceCollection(spaceId, 'files'), 'faceEmbedding',
    { filter: LABELLED_FACE, maxTimeMS: Math.max(100, GALLERY_BUDGET_MS - (Date.now() - startedAt)) });
}

/** "This space's face index refuses every search": said once per space per ten minutes, not once per face of a backlog. */
const faceIndexRefusalSaid = warnOnce<string>({ every: SAY_ONCE_WINDOW_MS });

/** "A face was stored matched to no one by the gallery because the job's deferrals were spent (a label it already had is kept)": the same window, the same reason. */
const deferralSpentSaid = warnOnce<string>({ every: SAY_ONCE_WINDOW_MS });

/**
 * Search the face gallery (labelled face-chunk records in the space) for the closest match to the given
 * descriptor, which is FACE_DESCRIPTOR_DIMS wide.
 *
 * ## Every labelled face competes, however many unlabelled faces are nearer (Q-102)
 *
 * It was `$vectorSearch exact:true limit: 1000` THEN `$match {faceEntityId: exists}` — the filtered-recall
 * window, one module over. In a photo archive every face is unlabelled until somebody labels it, so past a
 * thousand unlabelled faces nearer than the nearest labelled one, the match was outside the window and the face
 * was recorded as "no match", permanently. It now goes through `predicateRecall`, the same two stages a
 * filtered recall uses: the window first, completed from the labelled faces' ids when the window cannot prove
 * it held the best one.
 *
 * Returns a typed {@link GalleryAnswer}, so the writer can tell a stranger from a gallery that was down (a label the face already had is
 * kept only for the second): `match` when the best labelled face passes the threshold and its person still exists; `no_match` when
 * the gallery holds no labelled face that does (no labelled face, a score below the threshold, or a label whose person is gone);
 * `could_not_answer` `index_unavailable` when the face index refuses every search while a face is labelled. It THROWS
 * {@link GalleryIncompleteError} when the search could not be completed and is worth waiting for — see there. Exported as the test seam.
 *
 * ## A search that could not answer is asked whether there is a gallery (Q-327)
 *
 * A refused search and one that answered NOTHING (an absent or still-building index answers no documents, no error) read the
 * space's labelled faces once, at any age. None: there is no gallery, and `no_match` is the answer, whatever the index is doing (B7).
 * One: a deadline, an index not serving yet, an index that answered nothing, or a store condition (a dead mongot) is
 * {@link GalleryIncompleteError}, so the job is deferred and run again; an index that will not serve without action (a dimension
 * mismatch, FAILED) answers `could_not_answer`, so the caption and the job still complete, and `ythril_faces_stored_unmatched_total` counts
 * the face the gallery could not match, with a warning once per space per window.
 */
export async function gallerySearch(
  spaceId: string,
  descriptor: number[],
  threshold: number,
  /** The labelled-face id set, shared by every face of one image so a group photo reads it once. */
  memo?: PredicateIdMemo,
): Promise<GalleryAnswer> {
  const indexName = liveIndexName(`${spaceId}_files_faceEmbedding`);
  const startedAt = Date.now();
  let out;
  try {
    out = await predicateRecall({
      collName: spaceCollection(spaceId, 'files'),
      indexName,
      vectorPath: 'faceEmbedding',
      queryVector: descriptor,
      topK: 1,
      predicate: LABELLED_FACE,
      shape: [{ $project: { score: 1, faceEntityId: 1 } }],
      remaining: () => Math.max(100, GALLERY_BUDGET_MS - (Date.now() - startedAt)),
      memo,
    });
  } catch (err) {
    if (isMaxTimeExpired(err)) throw new GalleryIncompleteError(spaceId, 'the search ran out of time');
    // Every other refusal asks whether there IS a gallery: with no labelled face anywhere, there is nothing to be incomplete
    // about, and null is the answer (B7). With one, the kind of refusal decides.
    if (!await holdsLabelledFace(spaceId, startedAt)) return NO_MATCH;
    // Not serving YET (being built, absent) or a store condition (a dead mongot, a lost connection): the job is deferred and
    // run again once the index serves (05c "the face index is still being updated").
    if (isIndexNotQueryableYet(err) || isStoreUnreachable(err)) {
      throw new GalleryIncompleteError(spaceId, isIndexNotQueryableYet(err) ? 'the face index is not serving yet' : 'the search store did not answer');
    }
    // Only the store refusing is an index that will not serve; anything else (a fault of ours) is thrown as it was, not counted as one.
    if (!(err instanceof MongoServerError)) throw err;
    // An index that will not serve without action (a dimension mismatch, FAILED): waiting would hold every face photo of the space
    // for ever and lose its caption, so the face is stored matched to no one - counted, and said once per space per window.
    faceIndexRefusalSaid(spaceId, () => log.warn(`Face gallery: the face index of ${peerText(spaceId)} (${peerText(indexName)}) refuses `
      + `every search (${peerText(err)}); faces are stored matched to no one by the gallery (a label a face already had is kept) `
      + 'until it is rebuilt from Settings → Spaces → Danger Zone'));
    facesStoredUnmatchedTotal.labels({ reason: 'index_unavailable' }).inc();
    return { kind: 'could_not_answer', reason: 'index_unavailable' };
  }

  // NOTHING came back - an absent, dropped or still-building index answers no documents without an error (stage 1 reads that as
  // an exhausted window). That is "no match" only while there is no labelled face to match; with one the search is incomplete.
  if (out.docs.length === 0) {
    if (await holdsLabelledFace(spaceId, startedAt)) throw new GalleryIncompleteError(spaceId, out.degraded.join(', ') || 'the face index answered nothing');
    return NO_MATCH;
  }
  if (out.degraded.length > 0) throw new GalleryIncompleteError(spaceId, out.degraded.join(', '));

  const top = out.docs[0];
  if (!top) return NO_MATCH;
  const score = top['score'];
  if (typeof score !== 'number' || score < threshold) return NO_MATCH;
  const entityId = top['faceEntityId'];
  if (typeof entityId !== 'string' || !entityId) return NO_MATCH;
  if (!await labelStillResolves(spaceId, entityId)) return NO_MATCH;
  return { kind: 'match', entityId, score };
}

// ── A label a face already had, kept when the gallery could not answer ─────

/** A face's box as the detector and the stored row hold it: `[x, y, w, h]`, normalised to the image. */
type FaceBox = readonly [number, number, number, number];

/** The least overlap (intersection over union) at which a new face is the same face as a stored row. */
const SAME_FACE_IOU = 0.5;

/** A stored face row of the file, as the snapshot reads it. */
interface StoredFaceRow {
  _id: string;
  faceBbox?: unknown;
  faceEntityId?: string;
  faceScore?: number;
  sourceSha256?: string;
}

/** A box only when it is four finite numbers: a row written by an older build, or by hand, may hold anything. */
function asFaceBox(v: unknown): FaceBox | null {
  if (!Array.isArray(v) || v.length !== 4 || !v.every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
  return v as unknown as FaceBox;
}

/** Intersection over union of two `[x, y, w, h]` boxes. A box with no area overlaps nothing, itself included (0 / 0 is not 1). */
export function boxIou(a: FaceBox, b: FaceBox): number {
  if (a[2] <= 0 || a[3] <= 0 || b[2] <= 0 || b[3] <= 0) return 0;
  const w = Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]);
  const h = Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]);
  if (w <= 0 || h <= 0) return 0;
  const inter = w * h;
  return inter / (a[2] * a[3] + b[2] * b[3] - inter);
}

/**
 * Which stored row's label each face the gallery could not answer for keeps (bundle-236, C10).
 *
 * `rows` is the snapshot of the file's face rows taken BEFORE the run wrote any (the run's own upserts replace them by id), and `faces`
 * the faces to place, by index, with their boxes. A row is a candidate when the bytes it was made from are this run's (no
 * `sourceSha256` is a row from before the field, and counts as the same bytes), it carries a label and a box, and the person labelled
 * still exists. Pairs at IoU of {@link SAME_FACE_IOU} or more are taken best first, one-to-one: a label is one person's face, once.
 * The label and its score travel together. Returns the label per face index; a face absent from it keeps nothing.
 */
async function assignKeptLabels(
  spaceId: string,
  rows: StoredFaceRow[],
  faces: Array<{ index: number; box: FaceBox | null }>,
  sourceSha256: string | undefined,
): Promise<Map<number, { faceEntityId: string; faceScore?: number }>> {
  const pairs: Array<{ iou: number; face: number; row: number }> = [];
  rows.forEach((row, r) => {
    if (typeof row.faceEntityId !== 'string' || !row.faceEntityId) return;
    if (row.sourceSha256 !== undefined && row.sourceSha256 !== sourceSha256) return;
    const rowBox = asFaceBox(row.faceBbox);
    if (!rowBox) return;
    for (const f of faces) {
      const iou = f.box ? boxIou(f.box, rowBox) : 0;
      if (iou >= SAME_FACE_IOU) pairs.push({ iou, face: f.index, row: r });
    }
  });
  // A person who is gone is asked once per person, and a row of one is no candidate: the dangling reference would seed new labels.
  const resolves = new Map<string, boolean>();
  for (const p of pairs) {
    const id = rows[p.row]!.faceEntityId!;
    if (!resolves.has(id)) resolves.set(id, await labelStillResolves(spaceId, id));
  }
  pairs.sort((x, y) => y.iou - x.iou || x.face - y.face || x.row - y.row);
  const kept = new Map<number, { faceEntityId: string; faceScore?: number }>();
  const spentRows = new Set<number>();
  for (const p of pairs) {
    const row = rows[p.row]!;
    if (kept.has(p.face) || spentRows.has(p.row) || !resolves.get(row.faceEntityId!)) continue;
    kept.set(p.face, { faceEntityId: row.faceEntityId!, ...(typeof row.faceScore === 'number' ? { faceScore: row.faceScore } : {}) });
    spentRows.add(p.row);
  }
  return kept;
}

// ── Public API ─────────────────────────────────────────────────────────────

/**
 * Detect all faces in an image and persist one face-chunk record per face.
 *
 * Called from embedImage() when config.mediaEmbedding.faceRecognition.enabled
 * is true.  A failure of a face is non-fatal — the parent image job continues. **The loss of the run's claim is not a failure of a face**:
 * every row is written under the claim (`upsertDerivedFileRow`), the loop beats once per face and checks the lease before it spends a
 * gallery search, and abandonment propagates to the worker instead of being absorbed.
 *
 * @param spaceId  Space that owns the file
 * @param fileId   File _id (normalised path) — the parent FileMetaDoc
 * @param image  The file's plaintext, as a path and a size (`files/plaintext-file.ts`)
 * @param opts  The run's heartbeat, lease flag and claim (`MediaRunOpts`), and `galleryMayDefer: false` once the job's deferral cap
 *              is spent (a gallery that cannot answer then stores the face unlabelled instead of deferring the job again)
 */
export async function embedFaces(
  spaceId: string,
  fileId: string,
  image: PlaintextFile,
  opts: MediaRunOpts & { galleryMayDefer?: boolean },
): Promise<void> {
  const faceCfg = getFaceRecognitionConfig();

  // Two gates, and both must allow it: the instance-wide switch (which infra can pin) and the space
  // sitting at the `recognition` rung of the image ladder. A space on `caption` gets its images
  // described and no face data — which is the reason images have their own ladder at all, since the
  // face embeddings are the part of this pipeline carrying real privacy weight.
  if (!faceRecognitionAllowed(spaceId)) {
    log.debug(`Face recogniser: skipped for space '${spaceId}' — image analysis is below 'recognition'`);
    return;
  }

  // A run whose claim is gone (a delete, a move, a re-upload that revoked the job) pays for no decode and no detect call: the first
  // write would tell it nothing it makes is wanted, after the provider's quota and round trip were spent (a faces-only re-run has
  // nothing else to cost).
  await assertHoldsClaim(spaceId, opts.claim);

  // ── 1. Read the picture's size ──────────────────────────────────────────
  const decodeFailed = (err: unknown): void => {
    log.warn(`Face recogniser: image decode failed for ${spaceId}/${fileId}: ${err instanceof Error ? err.message : String(err)}`);
  };
  let picture: PictureSize;
  try {
    picture = await pictureSize(image.path);
  } catch (err) {
    decodeFailed(err);
    return;
  }

  const { width, height } = picture;
  const shorterSide = Math.min(width, height);
  const minFacePixels = shorterSide * faceCfg.minFaceSizeFraction;

  // ── 2. Detect + embed ────────────────────────────────────────────────────
  // An external provider gets first refusal, when one is configured AND its host is acknowledged. It
  // returns null on ANY failure. Both paths yield the same `{ embedding, boxRaw }` shape, so everything
  // below is shared.
  // Resolved once per image from THIS space's index, then used by both paths and by the chunk's sizeBytes.
  // Reading it per face would put a mongot round trip inside the per-face loop.
  const expectedDims = await faceDescriptorDimsFor(spaceId);

  let faces: Array<{ embedding?: number[]; boxRaw?: number[] }> | undefined =
    (await detectFacesExternal({ path: image.path, size: image.size }, expectedDims)) ?? undefined;
  // An answer ends an outage: the next failure is news, not a continuation of one already said.
  if (faces) noteExternalFaceProviderAnswered();

  // A configured provider that failed does NOT hand off to the bundled model unless the operator asked
  // for that. The two embedders emit the same width, so mixing them corrupts the gallery in a way no
  // check can see: the vectors are the right shape, they are simply from a different vector space, and
  // every similarity score computed against them is wrong. Returning here leaves the job to retry, which
  // is recoverable; writing one wrong vector is not.
  //
  // `externalFaceReady()` and not `!faces` is the whole point. An instance with NO external provider is
  // not falling back — in-process is its only path — and gating on `!faces` alone would silently switch
  // face recognition off for every single-model install.
  if (!faces && externalFaceReady() && !inProcessFallbackAllowed()) {
    sayFallbackDisabledOnce();
    log.debug(`Face recogniser: skipped ${spaceId}/${fileId} — external provider unavailable, fallback disabled`);
    return;
  }

  if (!faces) {
    const tooLarge = tooLargeForFaces(picture);
    if (tooLarge) {
      log.warn(`Face recogniser: ${spaceId}/${fileId} is not searched for faces: ${tooLarge}`);
      // The job still ends `complete`: the same bytes would be refused again, and any other end is run again when they are uploaded again.
      await markFileProcessing(spaceId, opts.claim, { mediaJobError: `Not searched for faces: ${tooLarge}` });
      return;
    }
    // The local model is only loaded when no external provider answered — initialising it otherwise
    // would pay the model-load cost on every image for nothing. The pixels are read after it, so a
    // model that cannot be loaded costs no pixel either.
    let human: HumanInstance;
    try {
      human = await getHuman();
    } catch (err) {
      log.warn(
        `Face recogniser: failed to initialise (model files missing?): ` +
        `${err instanceof Error ? err.message : String(err)}`,
      );
      return;
    }
    let pixels: Awaited<ReturnType<typeof facePixels>>;
    try {
      pixels = await facePixels(image.path);
    } catch (err) {
      decodeFailed(err);
      return;
    }
    // human.tf is typed as `any` by @vladmandic/human — safe to use directly.
    const tensor = human.tf.tensor3d(pixels.data, [pixels.height, pixels.width, 3], 'int32');
    let result: Result;
    try {
      result = await human.detect(tensor);
    } catch (err) {
      log.warn(`Face recogniser: detect() failed for ${spaceId}/${fileId}: ${err instanceof Error ? err.message : String(err)}`);
      return;
    } finally {
      // Always release the tensor — human does not dispose input tensors
      try { human.tf.dispose(tensor); } catch { /* ignore */ }
    }
    faces = result.face;
  }

  if (!faces || faces.length === 0) return;

  const now = new Date().toISOString();
  const author = authorRef();
  let autoLabelEntityId: string | undefined;
  /** The labelled faces' ids, read once for this image however many faces it holds — see `gallerySearch`. */
  const galleryMemo: PredicateIdMemo = new Map();

  // The file's stored face rows, read ONCE and before the loop: the loop's own upserts replace them by id, and a label a face already had
  // is kept only from what was stored before this run. A failed read throws - a snapshot nobody read is not "no rows".
  const stored = await col<FileMetaDoc>(spaceCollection(spaceId, 'files')).find(
    asFilter<FileMetaDoc>({ parentFileId: fileId, faceEmbedding: { $exists: true } }),
    { projection: { _id: 1, faceBbox: 1, faceEntityId: 1, faceScore: 1, sourceSha256: 1 } },
  ).toArray() as unknown as StoredFaceRow[];
  /** The faces the gallery could not answer for: written after the loop, once the rows' labels are shared out one-to-one. */
  const unanswered: Array<{ index: number; box: FaceBox | null; doc: FileMetaDoc }> = [];

  // ── 3. Process each detected face ────────────────────────────────────────
  for (let i = 0; i < faces.length; i++) {
    // The entry of each face is a hop of its own (a gallery search per face): beat, and stop if the claim is gone.
    opts.onProgress?.({ step: 'faces', steps: [...(opts.steps ?? IMAGE_STEPS)], done: i, total: faces.length });
    stopIfLeaseLost(spaceId, opts);
    const face = faces[i]!;

    const embedding: number[] | undefined = face.embedding;
    // Absent means FaceRes did not run for this face — routine, and not what the width guard is about.
    // Present-but-wrong-width is the case that must not stay quiet, so it goes through the shared guard.
    if (!embedding || !isUsableDescriptor(embedding, 'in-process', expectedDims)) continue;

    // Filter by minimum face size (fraction of shorter image side)
    const boxRaw = face.boxRaw; // [x, y, w, h] normalised 0–1
    if (boxRaw) {
      // Use the min of width/height fraction against the shorter image side
      const faceSizePx = Math.min(boxRaw[2], boxRaw[3]) * Math.max(width, height);
      if (faceSizePx < minFacePixels) continue;
    }

    // Gallery search — find the closest labeled face. A gallery that cannot answer defers the job, until the job's deferral is
    // spent (`job-queue.ts: DEFERRAL_CAP_MS`): then the face is stored matched to no one, counted, and said, rather than waited for again.
    let answer: GalleryAnswer;
    try {
      answer = await gallerySearch(spaceId, embedding, faceCfg.confidenceThreshold, galleryMemo);
    } catch (err) {
      if (!(err instanceof GalleryIncompleteError) || opts.galleryMayDefer !== false) throw err;
      deferralSpentSaid(spaceId, () => log.warn(`Face gallery of ${peerText(spaceId)}: ${peerText(err)} after the job's deferrals were `
        + 'spent; the face is stored matched to no one by the gallery (a label the face already had is kept)'));
      facesStoredUnmatchedTotal.labels({ reason: 'deferral_spent' }).inc();
      answer = { kind: 'could_not_answer', reason: 'deferral_spent' };
    }

    // Only a match is a label the gallery found: it alone seeds the parent's person link. A label kept below is not found, only kept.
    const faceEntityId = answer.kind === 'match' ? answer.entityId : undefined;
    const faceScore = answer.kind === 'match' ? answer.score : undefined;

    // Track the first auto-label for the parent file update
    if (faceEntityId && !autoLabelEntityId) {
      autoLabelEntityId = faceEntityId;
    }

    // ── 4. Upsert face-chunk record ─────────────────────────────────────
    const chunkId = `${fileId}#face-chunk${i}`;
    const chunkDoc: Omit<FileMetaDoc, 'faceEntityId' | 'faceScore' | 'faceBbox'> & {
      faceEmbedding: number[];
      faceEntityId?: string;
      faceScore?: number;
      faceBbox?: [number, number, number, number];
    } = {
      _id: chunkId,
      spaceId,
      path: chunkId,
      tags: [],
      createdAt: now,
      updatedAt: now,
      sizeBytes: expectedDims * 4, // float32 each — the space's own width, not the built-in default
      author,
      parentFileId: fileId,
      chunkIndex: i,
      faceEmbedding: Array.from(embedding),
      ...(faceEntityId !== undefined ? { faceEntityId } : {}),
      ...(faceScore !== undefined ? { faceScore } : {}),
      ...(boxRaw !== undefined ? { faceBbox: boxRaw as [number, number, number, number] } : {}),
    };

    // A face the gallery could not answer for waits for the loop's end: which stored row's label it keeps is decided across ALL such faces.
    if (answer.kind === 'could_not_answer') {
      unanswered.push({ index: i, box: asFaceBox(boxRaw), doc: chunkDoc as FileMetaDoc });
      continue;
    }

    // Through the one writer of a derived row, which holds the claim and reads the PARENT in the same transaction: a face row
    // written after the picture was deleted is a face recall still finds, for a file nobody can open.
    await upsertDerivedFileRow(spaceId, opts.claim, chunkDoc as FileMetaDoc);
  }

  // ── 4b. The faces the gallery could not answer for keep the label their stored row had ─────────────
  if (unanswered.length > 0) {
    const kept = await assignKeptLabels(spaceId, stored, unanswered, opts.claim.sourceSha256);
    for (const f of unanswered) {
      stopIfLeaseLost(spaceId, opts);
      const label = kept.get(f.index);
      await upsertDerivedFileRow(spaceId, opts.claim, (label ? { ...f.doc, ...label } : f.doc) as FileMetaDoc);
    }
    if (kept.size > 0) {
      log.info(`Face recogniser: kept the label of ${kept.size} of ${unanswered.length} face(s) of ${peerText(spaceId)}/${peerText(fileId)} `
        + 'that the gallery could not match');
    }
  }

  // ── 5. Auto-label parent file ───────────────────────────────────────────
  if (autoLabelEntityId) await linkMatchedFace(spaceId, fileId, autoLabelEntityId, opts.claim);
}

/**
 * Link the entity a face was matched with to the file the face is on.
 *
 * NOT under the claim, and said so: linking an entity to the file is an authored, seq-carrying write (`updateFileMeta`) that cannot
 * join the claim's transaction. It is guarded by a read of the claim just before it and by rethrowing abandonment, which narrows
 * the window in which a path reused in that instant could take the label and does not close it (see `parentIsLive`, which says the same).
 *
 * It asks for no room: nobody waits for this link, so its refusal at a storage limit would be seen in the log alone.
 */
async function linkMatchedFace(spaceId: string, fileId: string, entityId: string, claim: JobClaim): Promise<void> {
  try {
    await assertHoldsClaim(spaceId, claim);
    const parent = await col<FileMetaDoc>(spaceCollection(spaceId, 'files')).findOne(
      // The parent read decides the auto-label, so it asks whether the parent is still here: labelling links an
      // entity to a file, and a deleted file takes no label.
      asFilter<FileMetaDoc>({ _id: fileId, ...NOT_A_FLAGGED_ROW }),
      { projection: { _id: 1 } },
    ) as FileMetaDoc | null;

    /*
     * READ THE LINK ROWS, because the file's `entityIds` array went in 5.0 and `linkEntities` REPLACES
     * the class wholesale. Appending to what a projection returned would have quietly become "this file
     * links to exactly the one face I just recognised", deleting every other entity link on it.
     */
    const linked = parent
      ? (await linksStartingFrom(spaceId, [fileId])).filter(r => r.toKind === 'entity').map(r => r.to)
      : [];
    if (parent && !linked.includes(entityId)) {
      await withoutAskingForRoom(spaceId, () => updateFileMeta(spaceId, fileId, { linkEntities: [...linked, entityId] }));
      log.info(`Face recogniser: auto-labeled ${peerText(spaceId)}/${peerText(fileId)} → entity ${peerText(entityId)}`);
    }
  } catch (err) {
    if (isAbandonment(err)) throw err;
    log.warn(`Face recogniser: auto-label failed for ${peerText(spaceId)}/${peerText(fileId)}: ${peerText(err)}`);
  }
}

/**
 * Propagate a manual entity label to all existing face-chunk records of a file.
 *
 * Called from updateFileMeta() when entityIds changes so that face chunks
 * immediately enter the gallery and improve future auto-labeling accuracy.
 *
 * Uses the first entityId as the face identity (a face belongs to one person).
 */
export async function propagateFaceLabel(
  spaceId: string,
  fileId: string,
  entityId: string,
): Promise<void> {
  try {
    const now = new Date().toISOString();
    await col<FileMetaDoc>(spaceCollection(spaceId, 'files')).updateMany(
      asFilter<FileMetaDoc>({ parentFileId: fileId, faceEmbedding: { $exists: true } }),
      { $set: { faceEntityId: entityId, updatedAt: now } },
    );
  } catch (err) {
    log.warn(
      `Face recogniser: propagateFaceLabel failed for ${peerText(spaceId)}/${peerText(fileId)}: ` +
      `${peerText(err)}`,
    );
  }
}
