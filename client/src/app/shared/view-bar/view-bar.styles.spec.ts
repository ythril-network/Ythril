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

describe('the Graph tab\'s Whole cloud (review-b 8)', () => {
  it('places the shared pill in the stage corner and draws none of the pill\'s look itself', () => {
    const corner = /\.vb-corner\s*\{([^}]*)\}/.exec(GRAPH_CLOUD_STYLES)?.[1] ?? '';
    expect(corner).toContain('position: absolute');
    for (const look of ['border', 'background', 'color', 'border-radius', 'font-size']) {
      expect(corner, `.vb-corner sets no ${look}: the pill's tokens do`).not.toMatch(new RegExp(`(^|;|\\s)${look}\\s*:`));
    }
  });
});
