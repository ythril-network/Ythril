/**
 * One request to place a scene (Q-1121): what crosses to the placement's worker, and the handler that answers it with progress, then the points of
 * every drawn box and the opening view.
 *
 * A request holds the drawn boxes only (`cloudOf`: a box on the shelf has no place) and each join as two box numbers in one flat array, so a space of
 * thousands of types crosses in well under a megabyte. The handler runs `placeSceneSteps` and `openingViewSteps`, the steps that `placeScene` and
 * `openingView` run to their end, so a space stands the same wherever it is placed. It posts `progress` with the share done at most every
 * {@link PROGRESS_EVERY_MS}, then one `done`, or one `failed` with the reason.
 *
 * `runPlacementRequest` answers a request whole, in the worker (`placement.worker.ts`) and in the unit tests; `startPlacementRequest` runs it a step
 * at a time, for the page's own thread where no worker starts (`placement-host.ts`).
 *
 * ## What it prevents
 *
 * A large space that stands otherwise than the page would place it, and a worker loaded with the model's properties, which no place depends on.
 */
import { DIM } from '../../../core/diagram-layout';
import { kindOfId, type SceneModel } from './er-scene-model';
import { cloudOf, openingViewSteps, placeSceneSteps, sharesWithin, type Camera, type PlacedInput, type Viewport } from './scene-geometry';
import type { Vec3 } from './vec3';

export interface PlacementRequest {
  /** The drawn boxes in the order the scene draws them; a kind box is known by its id (`kindOfId`). */
  readonly ids: readonly string[];
  readonly heights: readonly number[];
  /** The joins and the kinds' links, two box numbers each; a type joined to itself moves nothing and is left out. */
  readonly pairs: Int32Array;
  /** The size the opening view is chosen for. */
  readonly view: Viewport;
}

export type PlacementMessage =
  | { readonly kind: 'progress'; readonly share: number }
  /** `points`: x, y, z of each box of the request, in its order. */
  | { readonly kind: 'done'; readonly points: Float64Array; readonly open: Camera }
  | { readonly kind: 'failed'; readonly message: string };

export type PostPlacementMessage = (message: PlacementMessage) => void;

/** A scene with its places: the point of every drawn box of the whole model, and the opening view found for the size it was asked for. */
export interface PlacedScene { readonly scene: SceneModel; readonly points: ReadonlyMap<string, Vec3>; readonly open: Camera }

/** Places `scene`: the share done (0 to 1) to `onProgress` as it goes, then the places; rejects with `signal`'s reason once it aborts, or with why it failed. */
export type PlaceInStepsHost = (scene: SceneModel, view: Viewport, onProgress: (share: number) => void, signal: AbortSignal) => Promise<PlacedScene>;

/** Progress is posted at most this often, ms: often enough to be seen growing, and few enough posts to cost the page nothing. */
export const PROGRESS_EVERY_MS = 250;
/** The share of the whole work done when every box stands, from its measured time at 2,000 types: the search for the opening view takes the rest. */
const DONE_PLACED = 0.94;
/** The numbers a join takes in the flat array: its two ends. */
const ENDS = 2;

export function requestOf(scene: SceneModel, view: Viewport): PlacementRequest {
  const cloud = cloudOf(scene), at = new Map(cloud.map((n, i) => [n.id, i] as const)), ends: number[] = [];
  for (const p of scene.pairs) {
    const a = at.get(p.a), b = at.get(p.b);
    if (!p.self && a !== undefined && b !== undefined) ends.push(a, b);
  }
  return { ids: cloud.map((n) => n.id), heights: cloud.map((n) => n.height), pairs: Int32Array.from(ends), view: { width: view.width, height: view.height } };
}

/** The scene of a request, as far as placing it reads one. */
function sceneOf({ ids, heights, pairs }: PlacementRequest): PlacedInput {
  const kinds = ids.map(kindOfId);
  return {
    nodes: ids.map((id, i) => ({ id, kind: kinds[i] ? 'kind' : 'type', height: heights[i]! })),
    pairs: Array.from({ length: pairs.length / ENDS }, (_, i) => {
      const a = pairs[ENDS * i]!, b = pairs[ENDS * i + 1]!, link = kinds[a] ?? kinds[b];
      return { a: ids[a]!, b: ids[b]!, self: false, ...(link ? { link } : {}) };
    }),
    shelf: [],
  };
}

function* answer(request: PlacementRequest): Generator<number, PlacementMessage> {
  const scene = sceneOf(request);
  const { points } = yield* sharesWithin(0, DONE_PLACED, placeSceneSteps(scene));
  const open = yield* sharesWithin(DONE_PLACED, 1, openingViewSteps(scene, points, request.view));
  const flat = new Float64Array(DIM * request.ids.length);
  request.ids.forEach((id, i) => flat.set(points.get(id)!, DIM * i));
  return { kind: 'done', points: flat, open };
}

/** The points of an answer by box id, in the request's order. */
export const pointsOf = (ids: readonly string[], flat: Float64Array): Map<string, Vec3> =>
  new Map(ids.map((id, i) => [id, [...flat.subarray(DIM * i, DIM * (i + 1))] as unknown as Vec3]));

/** Begin `request`: nothing runs until `advance`, which runs one step and answers true once `done` or `failed` is posted. */
export function startPlacementRequest(request: PlacementRequest, post: PostPlacementMessage): { advance(): boolean } {
  const steps = answer(request);
  let postedAt = performance.now();
  return {
    advance() {
      // the placement's own work in the try, the post after it: a post that throws is the caller's fault, not a failed placement
      let message: PlacementMessage;
      try {
        const r = steps.next();
        message = r.done ? r.value : { kind: 'progress', share: r.value };
      } catch (e) {
        message = { kind: 'failed', message: e instanceof Error ? e.message : String(e) };
      }
      if (message.kind === 'progress') {
        const now = performance.now();
        if (now - postedAt < PROGRESS_EVERY_MS) return false;
        postedAt = now;
      }
      post(message);
      return message.kind !== 'progress';
    },
  };
}

/** Run `request` to its end at once, posting its progress, then `done` or `failed`. */
export function runPlacementRequest(request: PlacementRequest, post: PostPlacementMessage): void {
  const run = startPlacementRequest(request, post);
  while (!run.advance()) { /* each advance runs one step */ }
}
