/**
 * A large scene placed off the page's thread (Q-1121): the module Web Worker's listener, which answers each request with `runPlacementRequest`
 * (`placement-request.ts`). The page starts it as `new Worker(new URL('./placement.worker', import.meta.url), { type: 'module' })`
 * (`placement-host.ts`), and nothing else names this file.
 */
import { runPlacementRequest, type PlacementMessage, type PlacementRequest } from './placement-request';

/** The part of a dedicated worker's global scope the listener uses (the client compiles against the DOM library, not the worker one). */
interface PlacementWorkerScope {
  addEventListener(type: 'message', listener: (event: MessageEvent<PlacementRequest>) => void): void;
  postMessage(message: PlacementMessage): void;
}

if ('WorkerGlobalScope' in globalThis) {
  const scope = globalThis as unknown as PlacementWorkerScope;
  scope.addEventListener('message', (event) => runPlacementRequest(event.data, (message) => scope.postMessage(message)));
}
