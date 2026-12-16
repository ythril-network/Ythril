/**
 * A WebGL2 context the browser takes away (a GPU reset, too many contexts), and one a view gives back itself (Q-1118, D1 as amended by V1).
 *
 * What it prevents:
 * - A blank canvas that says nothing: {@link watchContextLost} tells its caller of a lost context, so the view can say so, and prevents the
 *   event's default, without which the browser never offers the context back.
 * - A listener that outlives its view: the undo it returns removes it, and a caller removes it before {@link loseContext}, so its own release
 *   is not shown as a lost state.
 * - A throw on a browser without WEBGL_lose_context: getExtension may answer null for any extension, and {@link loseContext} then does nothing.
 */

/** What listening for a lost context needs of a canvas. An `HTMLCanvasElement` is one; a canvas without the two methods is never told. */
export interface ContextLostSource {
  addEventListener?(type: 'webglcontextlost', listener: (event: Event) => void): void;
  removeEventListener?(type: 'webglcontextlost', listener: (event: Event) => void): void;
}

/** Call `onLost` each time the browser takes `canvas`'s context away; the function returned stops it. */
export function watchContextLost(canvas: ContextLostSource, onLost: () => void): () => void {
  const lost = (e: Event): void => { e.preventDefault(); onLost(); };
  canvas.addEventListener?.('webglcontextlost', lost);
  return () => canvas.removeEventListener?.('webglcontextlost', lost);
}

/**
 * Give `gl`'s context back to the browser now, where the extension exists. Only for a canvas that leaves the page: a canvas whose context was
 * lost this way answers that dead context to every later getContext, so a view that re-creates its renderer on the same canvas (the Graph tab)
 * never calls it.
 */
export function loseContext(gl: WebGL2RenderingContext): void {
  const extension = gl.getExtension('WEBGL_lose_context') as { loseContext(): void } | null;
  extension?.loseContext();
}
