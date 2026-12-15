/**
 * Styles of the Data model tab's 3D scene, ported from the green-lit mockup (D-96): the scene is one CSS 3D space (the camera is the transform of
 * the world, the perspective sits on the scene), a type is a glass slab of seven faces with its text on a plane just behind the front face, and the
 * lines and their counts are drawn over it. Every number of the look is in look-defaults.ts; the colours are the app's tokens. The component
 * sets --d, --fc and --sheen on every element that reads them; each var() still names a fallback (the depth default, no fill, no sheen) so a
 * declaration is never silently dropped.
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
  .card:focus-visible { outline: none; }
  .card:focus-visible .fc[data-face="front"] { outline: 2px solid var(--accent); outline-offset: 2px; }
  .world { position: absolute; left: 0; top: 0; width: 0; height: 0; transform-style: preserve-3d; pointer-events: none; }

  .card { position: absolute; transform-style: preserve-3d; pointer-events: none; }
  .fc { position: absolute; left: 0; top: 0; width: 100%; height: 100%; box-sizing: border-box; backface-visibility: visible;
    background-color: var(--fc, transparent); border: 1px solid rgba(255, 255, 255, 0); }
  .fc[data-face="front"], .fc[data-face="back"], .fc[data-face="fill"] { border-radius: 6px; }
  .fc[data-face="front"] { transform: translateZ(calc(var(--d, 24px) / 2)); background-image: linear-gradient(135deg, rgba(255, 255, 255, var(--sheen, 0)), rgba(255, 255, 255, 0) 45%); }
  .fc[data-face="back"] { transform: translateZ(calc(var(--d, 24px) / -2)); }
  .fc[data-face="right"] { left: calc(100% - var(--d, 24px) / 2); width: var(--d, 24px); transform: rotateY(90deg); }
  .fc[data-face="left"] { left: calc(var(--d, 24px) / -2); width: var(--d, 24px); transform: rotateY(90deg); }
  .fc[data-face="top"] { top: calc(var(--d, 24px) / -2); height: var(--d, 24px); transform: rotateX(90deg); }
  .fc[data-face="bottom"] { top: calc(100% - var(--d, 24px) / 2); height: var(--d, 24px); transform: rotateX(90deg); }
  .card.undeclared .fc[data-face="front"], .card.endpoint .fc[data-face="front"] { border-color: rgba(210, 153, 34, .6); border-style: dashed; }
  .card.kindbox .fc[data-face="front"] { border-style: dashed; border-color: var(--kc, var(--text-muted)); background-image: none; }
  .card.kindbox .head { background: color-mix(in srgb, var(--kc, #fff) 18%, transparent); }
  .card.kindbox .nm { color: var(--kc, var(--text-primary)); }

  .plane { border: 0; transform: translateZ(calc(var(--d, 24px) / 2 - min(10px, calc(var(--d, 24px) * 0.3)))); }
  .face { display: block; position: relative; width: 100%; height: 100%; color: var(--text-primary); border-radius: var(--radius-md); overflow: hidden; text-shadow: 0 1px 2px rgba(0, 0, 0, .55); }
  .head { display: flex; align-items: center; gap: 6px; height: 26px; padding: 0 12px 0 14px; background: rgba(255, 255, 255, .06); }
  .nm { flex: 1; min-width: 0; font-size: 13px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .selfj { flex: none; font: 11.5px var(--font-mono); color: var(--text-secondary); border: 1px solid var(--border); border-radius: 3px; padding: 0 4px; line-height: 14px; }
  .cnt { flex: none; font: 12px var(--font-mono); color: var(--text-secondary); }
  .pen { flex: none; display: grid; place-items: center; width: 20px; height: 20px; padding: 0; border: 1px solid var(--border); border-radius: var(--radius-sm);
    background: var(--bg-overlay); color: var(--text-secondary); cursor: pointer; pointer-events: auto; }
  .pen:hover { color: var(--text-primary); }
  .pen:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .rows { display: block; padding: 8px 12px 0 14px; }
  .row { display: flex; align-items: baseline; gap: 4px; height: 15px; font: 11.5px/15px var(--font-mono); }
  .pn { flex: 1 1 auto; min-width: 0; color: var(--text-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .rq { flex: none; color: var(--accent); }
  .en { flex: none; font-size: 11.5px; line-height: 13px; padding: 0 4px; border: 1px solid var(--border); border-radius: 3px; background: rgba(33, 38, 45, .7); color: var(--text-secondary); }
  .pt { flex: none; max-width: 40%; color: var(--text-muted); font-size: 11.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .more, .note { display: block; font: italic 11.5px/15px var(--font-mono); color: var(--text-muted); }
  .note.warn { color: var(--warning); }
  .trace.self { position: absolute; left: auto; right: -14px; top: -14px; width: 28px; height: 28px; box-sizing: border-box; border-radius: 50%; border: 1px solid var(--text-secondary);
    background: none; transform: translateZ(calc(var(--d, 24px) / 2 + 2px)); }

  .scene { cursor: grab; touch-action: none; }
  /* only while a drag moves (set by the scene): a state rule here restyled every box and line at each press, before its click (Q-1115) */
  .scene.grabbing { cursor: grabbing; }
  .face { pointer-events: auto; cursor: pointer; }
  .card.sel .fc[data-face="front"] { border-color: var(--accent); border-width: 1.5px; }
  .card.end .fc[data-face="front"] { border-color: var(--graph-edge-hover); outline: 2px solid var(--graph-edge-hover); outline-offset: 1px; }
  /* the search's hits (bundle-431, Q-1056): an outline on each, a thicker one on the current hit, so the mark is a shape and not only a colour */
  .card.hit .fc[data-face="front"] { outline: 1px dashed var(--warning); outline-offset: 3px; }
  .card.hit-current .fc[data-face="front"] { outline: 2px solid var(--warning); outline-offset: 3px; }
  @media (forced-colors: active) { .card.hit .fc[data-face="front"], .card.hit-current .fc[data-face="front"] { outline-color: Highlight; } }

  /* A line is a flat ribbon in the world, turned to the viewer about its own axis, so a nearer box is drawn over it. The ribbon is the content
     box; the transparent padding around it is what the pointer hits. A routed line holds one such ribbon per piece. */
  .trace:not(.self), .trace .seg { position: absolute; top: calc(var(--lw, 1px) / -2 - 7px); height: var(--lw, 1px); box-sizing: content-box; padding: 7px 0;
    background: var(--lc, var(--text-secondary)); background-clip: content-box; border-radius: 1px; pointer-events: auto; cursor: pointer; }
  .trace.routed { width: 0; height: 0; padding: 0; top: 0; left: 0; background: none; transform-style: preserve-3d; }
  .trace[data-link="facts"] { --lc: var(--kind-facts); } .trace[data-link="chrono"] { --lc: var(--kind-chrono); } .trace[data-link="files"] { --lc: var(--kind-files); }
  .trace.focused { --lc: var(--accent); }
  .trace.hover { --lc: var(--graph-edge-hover); }
  .lbl { position: absolute; left: 0; top: 0; transform-origin: 0 0; font: 11px var(--font-mono); color: var(--text-secondary); white-space: nowrap;
    background: rgba(13, 17, 23, .8); padding: 0 3px; border-radius: 3px; pointer-events: none; }
  .lbl[data-link="facts"] { color: var(--kind-facts); } .lbl[data-link="chrono"] { color: var(--kind-chrono); } .lbl[data-link="files"] { color: var(--kind-files); }
  .lbl.focused { color: var(--accent); }
  .lbl.hover { color: var(--graph-edge-hover); }
  /* the electron that shoots a new line while it is routed (Q-1115, layout B): a dot in the accent, placed by one transform at the shot's tip */
  .electron { position: absolute; left: -3.5px; top: -3.5px; width: 7px; height: 7px; border-radius: 50%; background: var(--accent);
    box-shadow: 0 0 6px 2px var(--accent); pointer-events: none; }
  /* while the lines are still routed: a 2 px hairline at the scene's foot that grows with the steps, and in help mode the words and one help line;
     --dm-over is how far the tab's right panel lies over the scene's right side (0 where it stands beside it), and both stop short of it;
     the words stand at the top, since the shelf of unjoined kinds holds the bottom-left corner and opens upward */
  .route-hair { position: absolute; left: 0; right: var(--dm-over, 0px); bottom: 0; height: 2px; pointer-events: none; z-index: 1; }
  .route-hair i { display: block; height: 100%; background: var(--accent); transform-origin: left center; transition: transform 500ms ease; }
  .route-words { position: absolute; right: calc(12px + var(--dm-over, 0px)); top: 10px; z-index: 2; max-width: min(420px, calc(100% - 24px)); margin: 0; pointer-events: none;
    font-size: 12px; color: var(--text-secondary); text-align: right; }
  .route-words p { margin: 0 0 2px; }
  .route-state { color: var(--text-primary); }
  @media (prefers-reduced-motion: reduce) { .route-hair i { transition: none; } }
  @media (forced-colors: active) { .electron, .route-hair i { background: Highlight; box-shadow: none; } }

  .shelf { position: absolute; left: 12px; bottom: 12px; z-index: 2; display: flex; flex-direction: column-reverse; align-items: flex-start; gap: 6px; max-width: min(520px, calc(100% - 24px)); }
  .shelf-toggle { font: inherit; font-size: 12.5px; color: var(--text-primary); background: rgba(28, 33, 40, .97); border: 1px solid var(--border); border-radius: var(--radius-md); padding: 5px 10px; cursor: pointer; text-align: left; }
  .shelf-toggle:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .shelf-box { max-height: min(260px, 50vh); overflow: auto; background: rgba(28, 33, 40, .97); border: 1px solid var(--border); border-radius: var(--radius-md); box-shadow: var(--shadow-md); padding: 8px 10px; }
  .shelf ul { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 6px 8px; }
  .shelf-chip { font-size: 11.5px; font-family: var(--font-mono); color: var(--text-muted); border: 1px solid var(--border); border-radius: var(--radius-sm); padding: 2px 8px; }
`;
