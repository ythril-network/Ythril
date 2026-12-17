/**
 * Styles of the Data model tab's 3D scene (Q-1118): the boxes, their text, the lines, their counts and the electrons are drawn on one WebGL2
 * canvas by the painter (scene-gl/painter.ts), so no element of the picture is styled here. What is left is the scene host (which takes the
 * pointer, the wheel and the keys), the canvas filling it, the routing's words in help mode, the shelf of what has nothing to draw, the
 * unavailable state with the phone view under it, and the test hook (a list that is never shown).
 *
 * NB: never put a backtick in a comment in here: it ends the template literal.
 */

/** The scene is never shorter than this, px: a page too crowded to give it more (the help open on a phone) scrolls to it instead of squashing it. */
export const SCENE_MIN_HEIGHT = 240;

export const SCENE_3D_STYLES = `
  :host { display: flex; flex-direction: column; flex: 1 1 0; min-height: ${SCENE_MIN_HEIGHT}px; position: relative; }
  .scene { position: relative; flex: 1 1 0; min-height: ${SCENE_MIN_HEIGHT}px; overflow: hidden; background: var(--bg-primary); user-select: none; }
  .scene:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .picture { position: absolute; inset: 0; pointer-events: none; }
  /* the painter's canvas fills the scene; its drawing buffer is sized by the painter (CSS px times the capped device pixel ratio) */
  .gl { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }

  /* the cursor follows the pick: a box, a line or a pencil takes the pointer; elsewhere the scene can be grabbed */
  .scene { cursor: grab; touch-action: none; }
  .scene.on-target { cursor: pointer; }
  /* only while a drag moves (set by the scene): a state rule here would restyle the scene at each press, before its click (Q-1115) */
  .scene.grabbing { cursor: grabbing; }

  /* the scene cannot draw: the shared state with Retry over the phone view, which draws the model and keeps the list and panels usable */
  .scene-loading { position: absolute; inset: 0; z-index: 2; display: flex; align-items: center; justify-content: center; margin: 0; color: var(--text-secondary); pointer-events: none; }
  .unavailable { position: absolute; inset: 0; z-index: 3; display: flex; flex-direction: column; overflow: auto; background: var(--bg-primary); cursor: default; }
  .unavailable app-data-model-phone-view { flex: 1 1 auto; }

  /* in help mode, while the lines are still routed: the words and one help line; --dm-over is how far the tab's right panel lies over the
     scene's right side (0 where it stands beside it), and they stop short of it; they stand at the top, since the shelf of unjoined kinds holds
     the bottom-left corner and opens upward */
  .route-words { position: absolute; right: calc(12px + var(--dm-over, 0px)); top: 10px; z-index: 2; max-width: min(420px, calc(100% - 24px)); margin: 0; pointer-events: none;
    font-size: 12px; color: var(--text-secondary); text-align: right; }
  .route-words p { margin: 0 0 2px; }
  .route-state { color: var(--text-primary); }

  .shelf { position: absolute; left: 12px; bottom: 12px; z-index: 2; display: flex; flex-direction: column-reverse; align-items: flex-start; gap: 6px; max-width: min(520px, calc(100% - 24px)); cursor: default; }
  .shelf-toggle { font: inherit; font-size: 12.5px; color: var(--text-primary); background: rgba(28, 33, 40, .97); border: 1px solid var(--border); border-radius: var(--radius-md); padding: 5px 10px; cursor: pointer; text-align: left; }
  .shelf-toggle:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .shelf-box { max-height: min(260px, 50vh); overflow: auto; background: rgba(28, 33, 40, .97); border: 1px solid var(--border); border-radius: var(--radius-md); box-shadow: var(--shadow-md); padding: 8px 10px; }
  .shelf ul { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 6px 8px; }
  .shelf-chip { font-size: 11.5px; font-family: var(--font-mono); color: var(--text-muted); border: 1px solid var(--border); border-radius: var(--radius-sm); padding: 2px 8px; }

  .scene-hook { display: none; }
`;
