/**
 * The Graph tab's cloud (Q-1075): the shared view bar (bundle-441: search, the filter menus and the controls) over a stage that holds the
 * canvas, the label layer, the state messages, Whole cloud in its top-left corner and the readout (the counts, and a cut cloud's notice) at its foot, or at its top when cut, in mockup C's look (F-48): the
 * cloud on its dark ground, labels as small pills beside their dots, the pick's label in the accent colour.
 * A pick's record panel (Q-1077), or with no pick the whole-space panel (bundle-441), sits beside the stage; on a phone (`GRAPH_PHONE_MAX_WIDTH`) it is a bottom sheet over the stage's lower part and the bar's controls
 * fold behind one button (Q-1080).
 */
/**
 * The width, in px, at or below which the Graph tab is a phone's: the record panel a sheet and the bar's controls folded. The one spelling of
 * it: the tab's media query, this stylesheet and the record panel's styles all interpolate it, so none can be moved without the others.
 */
export const GRAPH_PHONE_MAX_WIDTH = 700;

/**
 * On a phone the counts box at the stage's foot, in px, and the keys line above it. The box's height is fixed (one line of `line`, `pad`
 * above and below, a 1 px border), so the line's offset is derived from it: drive 3 of bundle-441 found a guessed offset left the keys line's
 * text resting on the box at 390 px.
 */
const PHONE_COUNTS = { bottom: 6, line: 17, pad: 4, border: 1 };
const PHONE_COUNTS_HEIGHT = PHONE_COUNTS.line + 2 * PHONE_COUNTS.pad + 2 * PHONE_COUNTS.border;
/** The gap, in px, between the keys line and the counts box under it. */
const PHONE_HINT_GAP = 6;

/**
 * Whole cloud's pill in the stage's top-left corner: its offset and its height (the shared pill's, `VIEW_BAR_TOKENS`), and the gap below it. The
 * readout drawn at the stage's top starts under that row, so no width puts the counts chip over the pill (drive 3, V3).
 */
const CORNER = { top: 10, pill: 24, gap: 6 };
const READOUT_TOP = CORNER.top + CORNER.pill + CORNER.gap;

export const GRAPH_CLOUD_STYLES = `
  :host {
    display: flex;
    flex-direction: column;
    height: 70vh;
    min-height: 400px;
  }

  /* the shared view bar lays the bar out (app-view-bar); its tools slot is this row, wrapping, the help "?" at its end */
  .cloud-bar { flex: none; }
  .cloud-tools-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 6px; min-width: 0; }
  .cloud-note { color: var(--text-muted); font-size: 12px; }
  .cloud-depth-label { color: var(--text-muted); font-size: 11.5px; }
  /* the depth group in the pills' look (r2's .ctl in tokens): one pill, its buttons the segments */
  .cloud-depth { display: inline-flex; height: 24px; border: 1px solid var(--border); border-radius: 12px; overflow: hidden; background: var(--bg-elevated); }
  .cloud-depth button {
    min-width: 24px;
    min-height: 24px;
    padding: 0 8px;
    border: 0;
    background: transparent;
    color: var(--text-secondary);
    font: inherit;
    font-size: 11.5px;
    cursor: pointer;
  }
  .cloud-depth button + button { border-left: 1px solid var(--border); }
  .cloud-depth button[aria-pressed='true'] { background: color-mix(in srgb, var(--accent) 22%, transparent); color: var(--text-primary); font-weight: 600; }
  .cloud-depth button:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }

  /* the controls the bar folds behind one button on a phone; in the tools row elsewhere, where the button is not drawn */
  .cloud-tools { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 6px; }
  .cloud-tools-toggle { display: none; }

  /* the kind pills, left of the search (mockup r2): the bar gives them a column as wide as they are; stacked under 1100 px they sit centred between the search and the tools */
  .cloud-kinds { display: flex; flex: none; flex-wrap: wrap; align-items: center; gap: 6px; min-width: 0; max-width: 100%; }
  @media (max-width: 1099px) { .cloud-kinds { justify-content: center; } }
  /* the pills follow the search in the document, so Tab reaches the search first where it is the bar's first row (under 1100 px); in the one row they are drawn left of it */
  @media (min-width: 1100px) { .cloud-kinds { order: -1; } }

  /* the counts at the stage's foot (r2 .stats-ov), shown of total */
  .cloud-readout {
    position: absolute;
    right: 10px;
    bottom: 10px;
    z-index: 2;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 4px;
    max-width: calc(100% - 20px);
    pointer-events: none;
  }
  .cloud-counts {
    margin: 0;
    padding: 4px 8px;
    font-size: 11.5px;
    font-variant-numeric: tabular-nums;
    color: var(--text-muted);
    background: color-mix(in srgb, var(--bg-primary) 85%, transparent);
    border: 1px solid var(--border);
    border-radius: 6px;
    pointer-events: none;
  }
  /* the keys, at the stage's foot left of the counts while the app's Help switch is on (r2 .hint) */
  .cloud-hint {
    position: absolute;
    left: 10px;
    bottom: 10px;
    z-index: 2;
    max-width: calc(100% - 300px);
    margin: 0;
    font-size: 11.5px;
    line-height: 1.4;
    color: var(--text-muted);
    pointer-events: none;
  }
  /* Whole cloud in the stage's top-left corner; its look is the shared pill's (vb-pill, VIEW_BAR_TOKENS), only its place is here */
  .vb-corner { position: absolute; top: ${CORNER.top}px; left: 10px; z-index: 2; }
  /*
   * a cut cloud's readout (the counts and the cut notice, drive 3 V1) is drawn at the stage's top, under the Whole cloud pill's row: on a laptop the
   * stage's foot is under the page's fold, and the pill's row keeps the chip from meeting the pill at any width (V3)
   */
  .cloud-stage.cut .cloud-readout { bottom: auto; top: ${READOUT_TOP}px; }
  @media (forced-colors: active) { .cloud-counts { border-color: CanvasText; } }
  .cloud-main { display: flex; flex: 1; min-height: 0; gap: 10px; }
  .cloud-panel { flex: 0 0 380px; max-width: 40%; }
  @media (max-width: ${GRAPH_PHONE_MAX_WIDTH}px) {
    :host { display: flex; height: auto; min-height: 0; }
    .cloud-tools-toggle { display: inline-flex; align-items: center; gap: 4px; }
    .cloud-tools { display: none; }
    .cloud-tools.open { display: flex; flex-basis: 100%; justify-content: center; }
    .cloud-kinds { display: none; }
    .cloud-kinds.open { display: flex; }
    .cloud-readout { bottom: ${PHONE_COUNTS.bottom}px; right: 6px; max-width: calc(100% - 12px); }
    .cloud-counts { font-size: 10.5px; line-height: ${PHONE_COUNTS.line}px; padding: ${PHONE_COUNTS.pad}px 8px; }
    /* too narrow to sit beside the counts: the keys line spans the stage just above them */
    .cloud-hint { left: 6px; right: 6px; bottom: ${PHONE_COUNTS.bottom + PHONE_COUNTS_HEIGHT + PHONE_HINT_GAP}px; max-width: none; font-size: 10.5px; }
    .cloud-stage.record-open .cloud-hint { bottom: 16px; }
    /* the sheet's top edge is laid over the stage's foot: the readout moves to the stage's top-right, under the Whole cloud pill's row, where the sheet does not reach */
    .cloud-stage.record-open .cloud-readout { bottom: auto; top: ${READOUT_TOP}px; }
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
    /* with nothing picked the whole-space panel stacks below the stage (vet g1), not as a sheet over it */
    .cloud-main:not(.record-open) { flex-direction: column; }
    .cloud-whole-panel { flex: none; margin-top: 0; z-index: auto; border-radius: 8px; box-shadow: none; max-height: 60vh; }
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
  /* the pick's label: dark text on the accent (about 16:1); white on the dimmed accent read 2.26:1, under WCAG's 4.5:1 (the drive's axe scan) */
  .cloud-labels span.pick { color: var(--bg-primary); background: var(--accent); font-weight: 600; }
  /* the lines' labels (bundle-443): the focused lines' with Labels on, the picked line's always, at each line's middle, in italics beside the names */
  .cloud-line-labels { position: absolute; inset: 0; pointer-events: none; overflow: hidden; }
  .cloud-line-labels span {
    position: absolute;
    left: 0;
    top: 0;
    padding: 0 4px;
    border-radius: 4px;
    background: rgba(13, 17, 23, 0.6);
    color: #8b949e;
    font-size: 10.5px;
    font-style: italic;
    line-height: 13px;
    white-space: nowrap;
    will-change: transform;
  }
  .cloud-line-labels span.picked { color: var(--bg-primary); background: var(--accent); font-style: normal; font-weight: 600; }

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
