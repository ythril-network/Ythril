/**
 * The Graph tab's cloud (Q-1075): a bar of counts and controls over a stage that holds the canvas, the label layer and the state messages,
 * in mockup C's look (F-48): the cloud on its dark ground, labels as small pills beside their dots, the pick's label in the accent colour.
 * A pick's record panel (Q-1077) sits beside the stage; on a phone (`GRAPH_PHONE_MAX_WIDTH`) it is a bottom sheet over the stage's lower part and the bar's controls
 * fold behind one button (Q-1080).
 */
/**
 * The width, in px, at or below which the Graph tab is a phone's: the record panel a sheet and the bar's controls folded. The one spelling of
 * it: the tab's media query, this stylesheet and the record panel's styles all interpolate it, so none can be moved without the others.
 */
export const GRAPH_PHONE_MAX_WIDTH = 700;

export const GRAPH_CLOUD_STYLES = `
  :host {
    display: flex;
    flex-direction: column;
    height: 70vh;
    min-height: 400px;
  }

  .cloud-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 12px;
    padding: 8px 0;
  }
  .cloud-counts { color: var(--text-muted); font-size: 13px; font-variant-numeric: tabular-nums; }
  .cloud-note { color: var(--text-muted); font-size: 12px; }
  .cloud-depth-label { color: var(--text-muted); font-size: 12px; }
  .cloud-depth { display: inline-flex; border: 1px solid var(--border); border-radius: 6px; overflow: hidden; }
  .cloud-depth button {
    min-width: 30px;
    padding: 3px 8px;
    border: 0;
    background: transparent;
    color: var(--text-secondary);
    font: inherit;
    font-size: 12px;
    cursor: pointer;
  }
  .cloud-depth button + button { border-left: 1px solid var(--border); }
  .cloud-depth button[aria-pressed='true'] { background: color-mix(in srgb, var(--accent) 22%, transparent); color: var(--text-primary); }
  .cloud-pull[aria-pressed='true'] { border-color: var(--accent); color: var(--text-primary); }

  /* the controls the bar folds behind one button on a phone; beside the counts elsewhere, where the button is not drawn */
  .cloud-tools { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; }
  .cloud-tools-toggle { display: none; }

  .cloud-main { display: flex; flex: 1; min-height: 0; gap: 10px; }
  .cloud-panel { flex: 0 0 380px; max-width: 40%; }
  @media (max-width: ${GRAPH_PHONE_MAX_WIDTH}px) {
    :host { display: flex; height: auto; min-height: 0; }
    .cloud-tools-toggle { display: inline-flex; align-items: center; gap: 4px; }
    .cloud-tools { display: none; }
    .cloud-tools.open { display: flex; flex-basis: 100%; }
    .cloud-main { flex: none; position: relative; }
    /* the stage is the screen's height under the bar, so the cloud is usable at once */
    .cloud-stage { flex: none; width: 100%; height: max(320px, calc(100dvh - 8rem)); }
    /*
     * the record a pick opens is a bottom sheet (mockup C): while it is open the stage is the 42 % row and the sheet the row below it, under the
     * same height the stage had alone, so the cloud is framed for the part that shows; its grip raises the sheet over the stage to full height
     */
    .cloud-main.record-open { flex-direction: column; height: max(320px, calc(100dvh - 8rem)); }
    .cloud-stage.record-open { flex: 0 0 42%; height: auto; }
    .cloud-panel { position: relative; flex: 1 1 0; max-width: none; margin-top: -10px; z-index: 6; border-radius: 14px 14px 0 0; box-shadow: 0 -8px 24px rgba(0, 0, 0, 0.45); }
    .cloud-panel.sheet-full { position: absolute; left: 0; right: 0; bottom: 0; top: 6%; margin-top: 0; }
  }

  .cloud-stage {
    position: relative;
    flex: 1;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: #0d1117;
  }
  .cloud-canvas { display: block; width: 100%; height: 100%; touch-action: none; cursor: grab; }
  .cloud-canvas:active { cursor: grabbing; }
  .cloud-canvas:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }

  .cloud-labels { position: absolute; inset: 0; pointer-events: none; overflow: hidden; }
  .cloud-labels span {
    position: absolute;
    left: 0;
    top: 0;
    padding: 1px 5px;
    border-radius: 4px;
    background: rgba(13, 17, 23, 0.72);
    color: #c9d1d9;
    font-size: 11px;
    line-height: 14px;
    white-space: nowrap;
    will-change: transform;
  }
  .cloud-labels span.hover { color: #fff; }
  .cloud-labels span.pick { color: #fff; background: color-mix(in srgb, var(--accent) 70%, #0d1117); font-weight: 600; }

  .loading-overlay {
    position: absolute;
    z-index: 1;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 14px;
    outline: none;
  }
  .loading-spinner {
    width: 36px;
    height: 36px;
    border: 3px solid color-mix(in srgb, var(--accent) 25%, transparent);
    border-top-color: var(--accent);
    border-radius: 50%;
    animation: graph-cloud-spin 0.8s linear infinite;
  }
  @keyframes graph-cloud-spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .loading-spinner { animation: none; } }
  .loading-waiting { max-width: 420px; padding: 0 16px; text-align: center; color: var(--text-muted); font-size: 13px; }
  .loading-waiting p { margin: 0 0 6px; }
  .loading-waiting .loading-waiting-title { color: var(--text-primary); }
  .loading-reason { margin: 0 0 4px; }

  .cloud-state {
    position: absolute;
    z-index: 1;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 16px;
    text-align: center;
    color: var(--text-muted);
    font-size: 13px;
  }
`;
