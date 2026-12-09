/**
 * The shared view bar's declared look (bundle-441 review-b 4, 5 and 8): a pressed or marked control keeps its accent while it is hovered or
 * its menu is open, in forced colours too, and the Graph tab's Whole cloud draws the shared pill instead of a copy of it.
 *
 * Read from the declarations: jsdom computes no cascade, so each case names the rule a later one would otherwise outrank.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { VIEW_BAR_TOKENS } from './view-bar.styles';
import { GRAPH_CLOUD_STYLES } from '../../pages/graph/graph-cloud.styles';

/** The text of the `@media (forced-colors: active)` block of `css`. */
function forcedBlock(css: string): string {
  const at = css.indexOf('@media (forced-colors: active)');
  expect(at, 'a forced-colours block').toBeGreaterThanOrEqual(0);
  let depth = 0;
  for (let k = css.indexOf('{', at); k < css.length; k++) {
    if (css[k] === '{') depth++;
    else if (css[k] === '}' && --depth === 0) return css.slice(at, k + 1);
  }
  throw new Error('an unclosed forced-colours block');
}

describe('the view bar\'s pill look', () => {
  it('a hover never takes the accent from a pressed or marked pill (review-b 4)', () => {
    const hover = /([^{}]*):hover\s*\{\s*border-color/.exec(VIEW_BAR_TOKENS.replace(forcedBlock(VIEW_BAR_TOKENS), ''));
    expect(hover?.[1].trim()).toBe(".vb-pill:not(.vb-on):not([aria-pressed='true'])");
  });

  it('forced colours draw a hovered plain pill\'s border, and a pressed or marked pill, in Highlight (review-b 4, review-d 4)', () => {
    const forced = forcedBlock(VIEW_BAR_TOKENS);
    expect(forced).toMatch(/\.vb-pill:not\(\.vb-on\):not\(\[aria-pressed='true'\]\):hover\s*\{[^}]*Highlight/);
    expect(forced).toMatch(/\.vb-pill\.vb-on\s*\{[^}]*Highlight/);
  });

  it('forced colours mark an open menu by a dashed border, so it differs from a resting pill (review-d 4)', () => {
    const src = readFileSync('src/app/shared/view-bar/view-bar-menu.component.ts', 'utf8');
    expect(forcedBlock(src)).toMatch(/\.vb-menu\[open\] > summary:not\(\.vb-on\)\s*\{[^}]*border-style:\s*dashed/);
  });
});

describe('a menu while it is open (review-b 5)', () => {
  it('the open look never takes the accent from a marked menu\'s summary, in forced colours too', () => {
    const src = readFileSync('src/app/shared/view-bar/view-bar-menu.component.ts', 'utf8');
    const open = src.match(/\.vb-menu\[open\] > summary[^{]*\{/g) ?? [];
    expect(open.length, 'the open rule and its forced-colours twin').toBe(2);
    for (const rule of open) expect(rule, 'a marked summary is left out of the open look').toContain(':not(.vb-on)');
  });
});

/**
 * Review of 2026-12-09, D1: at 1280 px the Graph tab's bar was 2 rows with nothing picked and 3 with a record picked, the tools in a 640 px column
 * beside a 320 px search and the rest empty. The rule that keeps the rows few is stated here, read from the declarations (jsdom measures no layout):
 * the search column is the search's width and no more (at most {@link SEARCH_COLUMN_MAX_PX}), the tools take every other pixel of the bar
 * (`minmax(0, 1fr)`), and they wrap only when what they hold passes that width.
 */
const SEARCH_COLUMN_MAX_PX = 240;

describe('the bar gives the tools the width the search leaves (review of 2026-12-09, D1)', () => {
  const frame = readFileSync('src/app/shared/view-bar/view-bar.component.ts', 'utf8');
  const columns = /:host\s*\{[^}]*grid-template-columns:\s*minmax\((\d+)px,\s*(\d+)px\)\s*minmax\(0,\s*1fr\)\s*;/.exec(frame);

  it('has the search column at most 240 px wide and the tools the rest of the row, where the search sits left and the tools keep the row', () => {
    expect(columns, 'the frame\'s two-column grid: the search column, then the tools').not.toBeNull();
    expect(Number(columns?.[2]), 'the search column\'s widest').toBeLessThanOrEqual(SEARCH_COLUMN_MAX_PX);
    expect(Number(columns?.[1]), 'the search column\'s least stays below its widest').toBeLessThanOrEqual(Number(columns?.[2]));
  });

  it('lets the Graph tab\'s tools row wrap, and its controls wrap with it, rather than fixing them to a width', () => {
    expect(/\.cloud-tools-row\s*\{[^}]*flex-wrap:\s*wrap/.test(GRAPH_CLOUD_STYLES), 'the tools row wraps').toBe(true);
    expect(/\.cloud-tools\s*\{[^}]*flex-wrap:\s*wrap/.test(GRAPH_CLOUD_STYLES), 'the controls wrap inside it').toBe(true);
    expect(/\.cloud-tools-row\s*\{[^}]*(?:^|[\s;])(?:max-)?width\s*:/.test(GRAPH_CLOUD_STYLES), 'the row takes the width it is given and is not set one').toBe(false);
  });

  it('leaves the centred bar of the Data model tab as it was: three columns around the search', () => {
    expect(frame).toMatch(/:host\(\.vb-centred\)\s*\{\s*grid-template-columns:\s*minmax\(0,\s*1fr\)\s*minmax\(180px,\s*320px\)\s*minmax\(0,\s*1fr\);/);
  });
});

describe('the Graph tab\'s Whole cloud (review-b 8)', () => {
  it('places the shared pill in the stage corner and draws none of the pill\'s look itself', () => {
    const corner = /\.vb-corner\s*\{([^}]*)\}/.exec(GRAPH_CLOUD_STYLES)?.[1] ?? '';
    expect(corner).toContain('position: absolute');
    for (const look of ['border', 'background', 'color', 'border-radius', 'font-size']) {
      expect(corner, `.vb-corner sets no ${look}: the pill's tokens do`).not.toMatch(new RegExp(`(^|;|\\s)${look}\\s*:`));
    }
  });
});
