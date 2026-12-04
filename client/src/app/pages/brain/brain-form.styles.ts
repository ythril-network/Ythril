/**
 * Styles shared between the brain shell's create/edit forms and the extracted record drawer
 * (A17.9b-5). Angular's Emulated encapsulation scopes styles per component, so the chip/flyout rules
 * the forms use and the drawer reuses must be available in BOTH components — sourcing them from one
 * const keeps them from drifting. `BRAIN_DRAWER_STYLES` is drawer-only (the shell no longer renders
 * the drawer, so it does not import it).
 */
import { STACK } from '../../shared/stacking';

/** Entity-chip + inline reference-picker styling, used by every form, the ref-field components, and
 *  the drawer. (The old click-to-open flyout was retired once file-meta moved to the inline pickers.) */
export const BRAIN_CHIP_STYLES = `
    .chip-list { display: flex; flex-wrap: wrap; gap: 5px; margin-bottom: 8px; min-height: 24px; }
    .chip {
      display: inline-flex; align-items: center; gap: 3px; padding: 2px 8px;
      border-radius: 10px; background: var(--accent-dim); border: 1px solid var(--accent);
      color: var(--accent); font-size: 11px; font-weight: 500; max-width: 200px;
    }
    .chip-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .chip-remove {
      background: none; border: none; color: var(--accent); cursor: pointer;
      font-size: 13px; line-height: 1; padding: 0 1px; flex-shrink: 0;
    }
    .entity-multi { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; min-height: 28px; padding: 2px 0; }
    .chip-add { font-size: 11px; padding: 2px 8px; background: transparent;
      border: 1px dashed var(--border); border-radius: 10px;
      color: var(--text-muted); cursor: pointer;
    }
    .chip-add:hover { border-color: var(--accent); color: var(--accent); }
    /* Inline memory picker (chrono form + drawer, slice 3c): input + absolute results dropdown. */
    .mem-pick { position: relative; }
    .mem-pick-menu {
      position: absolute; top: calc(100% + 4px); left: 0; right: 0; z-index: 60;
      background: var(--bg-surface); border: 1px solid var(--border);
      border-radius: var(--radius-md); box-shadow: var(--shadow-lg);
      max-height: 200px; overflow-y: auto;
    }
    .mem-pick-item {
      display: block; width: 100%; text-align: left; padding: 6px 10px;
      background: transparent; border: none; border-bottom: 1px solid var(--border-muted);
      color: var(--text-primary); font-size: 12px; cursor: pointer;
    }
    .mem-pick-item:last-child { border-bottom: none; }
    .mem-pick-item:hover { background: var(--bg-elevated); }
`;

/** The detail drawer's own layout (overlay, panel, header, fields, read-only rows). Drawer-only. */
export const BRAIN_DRAWER_STYLES = `
    .drawer-overlay {
      position: fixed; inset: 0; background: var(--bg-scrim);
      z-index: ${STACK.drawer}; display: flex; justify-content: flex-end;
    }
    .drawer {
      width: min(480px, 100vw); background: var(--bg-primary); height: 100%;
      overflow-y: auto; padding: 20px 24px;
      box-shadow: var(--shadow-drawer);
      display: flex; flex-direction: column;
      animation: drawer-in .18s ease;
    }
    @keyframes drawer-in { from { transform: translateX(100%); } to { transform: translateX(0); } }
    .drawer-header {
      display: flex; justify-content: space-between; align-items: flex-start;
      margin-bottom: 20px; padding-bottom: 14px;
      border-bottom: 1px solid var(--border); gap: 12px;
    }
    .drawer-title { font-size: 16px; font-weight: 600; color: var(--text-primary); word-break: break-word; }
    .drawer-field { margin-bottom: 16px; }
    .drawer-label {
      font-size: 10px; font-weight: 600; color: var(--text-muted);
      text-transform: uppercase; letter-spacing: .05em; margin-bottom: 4px;
    }
    .drawer-value { font-size: 13px; color: var(--text-primary); white-space: pre-wrap; word-break: break-word; line-height: 1.5; }
    .drawer-muted { color: var(--text-muted); }
    .drawer-view-notice { margin: 0 0 12px; font-size: 12px; color: var(--text-muted); }
    .drawer fieldset:disabled { opacity: 0.65; cursor: not-allowed; }
    .drawer-hr { border: none; border-top: 1px solid var(--border-muted); margin: 16px 0; }
    .drawer-readonly-value {
      font-size: 13px; color: var(--text-muted); padding: 5px 8px;
      border: 1px solid var(--border-muted); border-radius: var(--radius-sm);
      background: var(--bg-surface); word-break: break-all; line-height: 1.4;
    }
    .drawer input[type=text], .drawer input[type=number], .drawer input[type=datetime-local],
    .drawer textarea, .drawer select {
      width: 100%; padding: 5px 8px; border: 1px solid var(--border);
      border-radius: var(--radius-sm); font-size: 13px;
      background: var(--bg-primary); color: var(--text-primary); box-sizing: border-box;
    }
    .drawer textarea { resize: vertical; }
    .drawer select { cursor: pointer; }
`;

/** The drawer's Relations section (Q-949): the record's relations in and out, or an edge's two ends, as the green-lit mockup draws them. */
export const RECORD_RELATIONS_STYLES = `
    .rel-section { margin-bottom: 16px; }
    .rel-heading {
      display: flex; align-items: baseline; gap: 6px; margin: 0 0 8px;
      font-size: 10px; font-weight: 600; color: var(--text-muted); text-transform: uppercase; letter-spacing: .05em;
    }
    .rel-count { font-variant-numeric: tabular-nums; color: var(--text-secondary); }
    .rel-group { margin-bottom: 12px; }
    .rel-group:last-child { margin-bottom: 0; }
    .rel-group-title { display: flex; align-items: center; gap: 6px; margin: 0 0 4px; font-size: 12px; font-weight: 500; color: var(--text-secondary); }
    .rel-list { list-style: none; margin: 0; padding: 0; border: 1px solid var(--border-muted); border-radius: var(--radius-sm); background: var(--bg-surface); }
    .rel-row { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; padding: 4px 6px; border-bottom: 1px solid var(--border-muted); min-height: 34px; font-size: 13px; }
    .rel-row:last-child { border-bottom: none; }
    .rel-label {
      flex-shrink: 0; padding: 1px 8px; border-radius: 10px; font-family: var(--font-mono, monospace); font-size: 11.5px; font-weight: 500;
      background: var(--bg-elevated); color: var(--text-secondary); border: 1px solid var(--border); line-height: 1.5; cursor: pointer;
    }
    .rel-label:hover { color: var(--text-primary); border-color: var(--text-muted); }
    .rel-arrow { color: var(--text-muted); flex-shrink: 0; }
    .rel-name {
      min-width: 0; max-width: 100%; padding: 2px 4px; background: none; border: none; color: var(--text-primary); font-size: 13px; font-weight: 400;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap; display: block; text-align: left; border-radius: var(--radius-sm); cursor: pointer;
    }
    .rel-name:hover { color: var(--accent); background: var(--bg-elevated); text-decoration: underline; }
    span.rel-name { cursor: default; }
    span.rel-name:hover { color: var(--text-primary); background: none; text-decoration: none; }
    .rel-kind { flex-shrink: 0; margin-left: auto; font-size: 11px; color: var(--text-muted); }
    .rel-gone { flex-basis: 100%; font-size: 12px; color: var(--error); }
    .rel-none { margin: 0; padding: 2px 0 0; font-size: 12px; color: var(--text-muted); }
    .rel-empty { margin: 0; padding: 5px 8px; font-size: 13px; color: var(--text-muted); border: 1px dashed var(--border-muted); border-radius: var(--radius-sm); }
    .rel-more { margin-top: 6px; display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--text-muted); }
    .rel-self { width: 52px; flex-shrink: 0; color: var(--text-muted); font-style: italic; }
`;
