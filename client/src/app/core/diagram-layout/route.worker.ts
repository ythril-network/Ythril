/**
 * The focus plane's lines routed off the page's thread (Q-1114): the module Web Worker's listener, which answers each request with
 * `runRouteRequest` (`route-request.ts`). The page starts it as `new Worker(new URL('./route.worker', import.meta.url), { type: 'module' })`
 * (`route-steps.ts`).
 *
 * Nothing but that line names this file: a module that another worker loads would register this listener there as well
 * (`testing/standalone/a-client-worker-loads-no-other-workers-listener.test.js` refuses it).
 */
import { runRouteRequest, type RouteMessage, type RouteRequest } from './route-request';

/** The part of a dedicated worker's global scope the listener uses (the client compiles against the DOM library, not the worker one). */
interface RouteWorkerScope {
  addEventListener(type: 'message', listener: (event: MessageEvent<RouteRequest>) => void): void;
  postMessage(message: RouteMessage): void;
}

if ('WorkerGlobalScope' in globalThis) {
  const scope = globalThis as unknown as RouteWorkerScope;
  scope.addEventListener('message', (event) => runRouteRequest(event.data, (message) => scope.postMessage(message)));
}
