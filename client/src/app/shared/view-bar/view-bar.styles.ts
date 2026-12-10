/**
 * The declarations the shared view bar's controls draw alike (bundle-441, design 4; mockup C r2's `#bar-btns .ctl`): the pill's height,
 * radius and colours, its hover, its pressed or marked state and its focus ring. Used by the bar's own components only, so a pill, a menu's
 * summary and whatever bundle-431 adds next to them cannot drift apart.
 *
 * Every colour is a token of styles.scss. A pressed or marked control carries a mark beside the accent (a thicker border), so the state does
 * not rest on colour alone (WCAG 1.4.1), and a forced-colours rule keeps the border and the focus ring in the system's colours.
 */
export const VIEW_BAR_TOKENS = `
  .vb-pill {
    display: inline-flex;
    align-items: center;
    box-sizing: border-box;
    min-height: 24px;
    height: 24px;
    padding: 0 7px;
    font: inherit;
    font-size: 11.5px;
    line-height: 1;
    white-space: nowrap;
    color: var(--text-primary);
    background: var(--bg-elevated);
    border: 1px solid var(--border);
    border-radius: 12px;
    cursor: pointer;
    transition: border-color var(--transition);
  }
  .vb-pill:not(.vb-on):not([aria-pressed='true']):hover { border-color: var(--text-muted); }
  .vb-pill:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .vb-pill[aria-pressed='true'], .vb-on {
    border-color: var(--accent);
    color: var(--accent);
    box-shadow: inset 0 0 0 1px var(--accent);
  }
  @media (prefers-reduced-motion: reduce) { .vb-pill { transition: none; } }
  @media (forced-colors: active) {
    .vb-pill { border-color: ButtonText; forced-color-adjust: none; color: ButtonText; background: ButtonFace; }
    /* a hovered plain pill takes the system's highlight for its border only; pressed or marked ones keep their double border (review-d 4) */
    .vb-pill:not(.vb-on):not([aria-pressed='true']):hover { border-color: Highlight; }
    .vb-pill.vb-pill[aria-pressed='true'], .vb-pill.vb-on { border-color: Highlight; color: Highlight; box-shadow: inset 0 0 0 1px Highlight; }
    .vb-pill:focus-visible { outline-color: Highlight; }
  }
`;

/** A `var(--token)` colour, its token's name captured. */
const TOKEN_OF_VAR = /^var\(--([a-z0-9-]+)\)$/;

/**
 * The name of the theme token a `var(--token)` colour reads (`kind-facts`); null for any other colour. The bar's switch takes a token's name,
 * never a colour, so a host that holds the palette as CSS variables turns them into names here.
 */
export function tokenNameOf(colour: string | null): string | null {
  return TOKEN_OF_VAR.exec(colour ?? '')?.[1] ?? null;
}
