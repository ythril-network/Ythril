/**
 * Places a large scene off the page's thread (Q-1121): `placeInSteps` runs the placement in a module Web Worker through the shared worker host
 * (`core/diagram-layout/worker-stream.ts`), says how far it is, and answers every box's point and the opening view. Where no worker starts, the
 * same steps run on the page's thread, a turn of the page between two.
 *
 * The last result is kept, one, in memory only, and known again by the whole content of its request (boxes, heights, joins): a tab opened a second
 * time reads its model anew, and has its places at once. Another size keeps the angle found and only frames it (`openingViewAt`).
 *
 * ## What it prevents
 *
 * - A page that stands still while thousands of types are placed.
 * - A space placed as if nothing were joined, with no error: the request is copied to the worker and never handed over, since the page's thread needs
 *   it again when the worker's script did not load.
 * - The page repeating what has just ended a worker: one that died after it had answered (out of memory, say) ends the placement with its reason.
 *   Only a worker that never answered hands over to the page's thread.
 */
import { WorkerStartError, runInWorker, runSliced } from '../../../core/diagram-layout';
import { pointsOf, requestOf, startPlacementRequest, type PlaceInStepsHost, type PlacedScene, type PlacementMessage, type PlacementRequest } from './placement-request';
import { openingViewAt } from './scene-geometry';

const LABEL = 'placement worker';

let kept: { readonly request: PlacementRequest; readonly points: PlacedScene['points']; readonly open: PlacedScene['open'] } | null = null;

/** Lets go of the kept result (the specs, between two cases). */
export function forgetPlacements(): void { kept = null; }

function sameList(a: ArrayLike<unknown>, b: ArrayLike<unknown>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
const sameContent = (a: PlacementRequest, b: PlacementRequest): boolean => sameList(a.ids, b.ids) && sameList(a.heights, b.heights) && sameList(a.pairs, b.pairs);

export const placeInSteps: PlaceInStepsHost = async (scene, view, onProgress, signal) => {
  signal.throwIfAborted();
  const request = requestOf(scene, view);
  if (kept && sameContent(kept.request, request)) return { scene, points: kept.points, open: openingViewAt(scene, kept.points, kept.open, view) };
  const done = await answerOf(request, onProgress, signal);
  // an abort that came between the last message and this turn: the answer reaches no one
  signal.throwIfAborted();
  kept = { request, points: pointsOf(request.ids, done.points), open: done.open };
  return { scene, points: kept.points, open: kept.open };
};

type Done = Extract<PlacementMessage, { kind: 'done' }>;

async function answerOf(request: PlacementRequest, onProgress: (share: number) => void, signal: AbortSignal): Promise<Done> {
  let heard = false;
  try {
    return await runInWorker<PlacementMessage, Done>({
      label: LABEL,
      create: () => new Worker(new URL('./placement.worker', import.meta.url), { type: 'module' }),
      request,
      signal,
      onStream: (m) => { heard = true; if (m.kind === 'progress') onProgress(m.share); },
      onDone: (m) => m as Done,
    });
  } catch (e) {
    if (!(e instanceof WorkerStartError) || heard) throw e;
    // said once, with the failure's own message and nothing of the space's data, so a browser whose workers never start leaves something to diagnose
    console.warn(`${e.message}; the types are placed on the page's thread`);
  }
  const ends: PlacementMessage[] = [];
  const run = startPlacementRequest(request, (m) => { if (m.kind === 'progress') onProgress(m.share); else ends.push(m); });
  await runSliced(() => run.advance(), signal);
  const end = ends[0];
  if (end?.kind !== 'done') throw new Error(end?.kind === 'failed' ? end.message : `${LABEL}: the placement ended without an answer`);
  return end;
}
