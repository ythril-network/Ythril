/**
 * The switch of the Data model scene's test hook (Q-1118, V8): a list that is never shown (display: none), one item per drawn box and line
 * with the data attributes the CSS 3D page carried (screen centre, drawn size, depth, opacity; a line's ends, its route's points and its
 * motion) and the states as attributes, written from the scene's `snapshot()`. It is rendered only while the switch is on, so the user's page
 * carries no copy of the picture: the specs turn it on through `setSceneHook`, the bench through the page global `ythrilSceneHook = true`
 * (set before the app loads).
 *
 * What it prevents: a hook in the user's DOM that grows with the model and is written on every frame of an orbit.
 */

let on = false;

/** Turn the hook on or off for the scenes rendered from now on (the specs' switch); answers the previous state, for an undo. */
export function setSceneHook(value: boolean): boolean {
  const was = on;
  on = value;
  return was;
}

/** Whether the scene renders its hook: the specs' switch, or the bench's page global. */
export function sceneHookOn(): boolean {
  return on || (globalThis as { ythrilSceneHook?: unknown }).ythrilSceneHook === true;
}
