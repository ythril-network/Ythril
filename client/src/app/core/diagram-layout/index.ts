/**
 * The diagram layout engine of the Data model tab (D-96, bundle-428): where each type's card stands, and how the lines between them run.
 *
 * ## What it answers
 *
 * Given a space's type model (type names, the pairs of types that are joined, each card's height): a place for every type in a 3D volume
 * (`placeTypes3d`, joined types nearer, cards apart, the same on every load; `placeTypes3dSteps` the same in short steps, Q-1121); for a selected type or pair, the focus plane its neighbours stand on,
 * mirrored about the selection (`focusPlane`), or for a phone one-sided, the selection left and its neighbours in one column right of it
 * (`columnPlane`, Q-1060); and on either plane a right-angled route for every line, each end on a face of its own box, the ports of a side in the
 * order of their targets (`routeFocusPlane`, layout B's router in typed form). For the Graph tab's whole-space cloud (D-97), a
 * seeded Barnes-Hut force layout of thousands of records (`createForceLayout3d`), whose seed is its only randomness. The long runs leave the
 * page's thread: the focus plane's lines in steps from a module Web Worker (`routeInSteps`, Q-1114), and both it and the cloud's layout through
 * one worker host that ends its worker on every way a run ends (`runInWorker`, with `runSliced` as the same-thread fallback).
 *
 * ## What it prevents
 *
 * A layout that depends on the page that draws it. The engine is plain TypeScript over numbers: it imports nothing of Angular, rxjs or the app
 * and nothing outside this folder (`testing/standalone/the-diagram-layout-imports-nothing-of-the-app.test.js` refuses it), so the flows' diagram
 * skill can reuse it as it is, and its results are asserted without a browser. Nothing in it is random but a fixed seed: the same model gives the same picture.
 */
export * from './placement-3d';
export * from './focus-plane';
export * from './column-plane';
export * from './orthogonal-router';
export * from './focus-plane-routes';
export * from './force-layout-3d';
export * from './worker-stream';
export * from './route-request';
export * from './route-steps';
