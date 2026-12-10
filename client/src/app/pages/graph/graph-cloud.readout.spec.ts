/**
 * Where the Graph tab's counts chip and cut notice sit in the stage (bundle-443, drive 3: V1 and V3).
 *
 * - V1: the cut notice with Load all sat at the stage's foot. On a laptop the stage starts under the page's tabs and its foot is under the fold
 *   (the notice was at y 967-1001 of a 900 px viewport), so nobody saw that the cloud was cut. A cut cloud's counts and notice are one readout at
 *   the stage's top, where the stage is in view whenever any of it is.
 * - V3: at 390 px the counts chip, drawn at the stage's top right, overlapped the Whole cloud pill at its top left. The readout starts below the
 *   pill's row wherever it is drawn at the top, whatever the width, so no width can make them meet.
 *
 * jsdom lays nothing out, so the places are read from the stylesheet and the markup; the drive measures the boxes in a browser.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GRAPH_CLOUD_STYLES } from './graph-cloud.styles';
import { VIEW_BAR_TOKENS } from '../../shared/view-bar/view-bar.styles';
import { kindsAnswer, type KindRow } from './graph-cloud-kinds.fixture';
import { el, mount, reducedMotion, settle, urlOf, type Page } from './graph-cloud.harness.fixture';

const ROWS: readonly KindRow[] = [
  { id: 'a', name: 'Alpha', kind: 'entity', type: 'thing', at: [0, 0, 0] },
  { id: 'b', name: 'Beta', kind: 'entity', type: 'thing', at: [300, 0, 0] },
];
const CUT = { records: { shown: 2, total: 9 }, edges: { shown: 1, total: 4 } };

async function page(cut?: typeof CUT): Promise<Page> {
  reducedMotion();
  const built = kindsAnswer({ space: 'work', rows: ROWS, edges: [['a', 'b', 'knows']], links: [], cut });
  const p = mount('work', undefined, undefined, built.runner);
  p.http.expectOne((r) => r.url === urlOf('work')).flush(built.body);
  await settle();
  p.frames.run(0);
  p.fixture.detectChanges();
  return p;
}

/** The declaration blocks of `css` whose selector list names `part`, with the selector: [selector, body]. */
function rulesNaming(css: string, part: string): Array<[string, string]> {
  return Array.from(css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g))
    .map((m): [string, string] => [m[1].trim(), m[2]])
    .filter(([selector]) => selector.includes(part));
}
const px = (body: string, property: string): number | undefined => {
  const m = new RegExp(`(?:^|[;\\s])${property}\\s*:\\s*(-?\\d+(?:\\.\\d+)?)px`).exec(body);
  return m ? Number(m[1]) : undefined;
};

describe('the counts chip and the cut notice are one readout in the stage', () => {
  it('holds the notice beside the chip, in the stage, so both move together', async () => {
    const p = await page(CUT);
    const readout = el(p).querySelector('.cloud-stage > .cloud-readout');
    expect(readout, 'a readout directly in the stage').not.toBeNull();
    expect(readout?.querySelector(':scope > .cloud-counts'), 'the chip in it').not.toBeNull();
    expect(readout?.querySelector(':scope > app-graph-cut-notice'), 'the notice in it').not.toBeNull();
    expect(el(p).querySelectorAll('.cloud-counts, app-graph-cut-notice').length, 'each drawn once').toBe(2);
  });

  it('holds the chip alone when nothing was cut', async () => {
    const p = await page();
    expect(el(p).querySelector('.cloud-stage > .cloud-readout > .cloud-counts'), 'the chip in the readout').not.toBeNull();
    expect(el(p).querySelector('app-graph-cut-notice'), 'no notice').toBeNull();
  });

  it('places the readout, not the chip or the notice: neither sets a place of its own', () => {
    for (const [selector, body] of rulesNaming(GRAPH_CLOUD_STYLES, '.cloud-counts')) {
      for (const property of ['position', 'top', 'bottom', 'left', 'right']) {
        expect(body, `${selector} sets no ${property}`).not.toMatch(new RegExp(`(?:^|[;\\s])${property}\\s*:`));
      }
    }
    const notice = readFileSync('src/app/pages/graph/graph-cut-notice.component.ts', 'utf8');
    const host = /:host\s*\{([^}]*)\}/.exec(notice)?.[1] ?? '';
    expect(host, 'the notice is not absolute').not.toMatch(/position\s*:\s*absolute/);
    expect(host, 'the notice has no foot of its own').not.toMatch(/(?:^|[;\s])bottom\s*:/);
  });
});

describe('a cut cloud\'s readout is at the stage\'s top, below the Whole cloud pill', () => {
  const pillBottom = (): number => {
    const corner = rulesNaming(GRAPH_CLOUD_STYLES, '.vb-corner').find(([s]) => s === '.vb-corner')?.[1] ?? '';
    const height = px(rulesNaming(VIEW_BAR_TOKENS, '.vb-pill').find(([s]) => s === '.vb-pill')?.[1] ?? '', 'height');
    expect(px(corner, 'top'), 'the corner pill sits at a top').toBeDefined();
    expect(height, 'the pill has a height').toBeDefined();
    return (px(corner, 'top') as number) + (height as number);
  };

  it('anchors a cut stage\'s readout to the top and not to the foot, at every width', () => {
    const cut = rulesNaming(GRAPH_CLOUD_STYLES, '.cloud-stage.cut .cloud-readout');
    expect(cut.length, 'a rule for a cut stage\'s readout').toBeGreaterThan(0);
    for (const [selector, body] of cut) {
      expect(body, `${selector} leaves the foot`).toMatch(/(?:^|[;\s])bottom\s*:\s*auto/);
      expect(px(body, 'top'), `${selector} sets a top`).toBeDefined();
    }
  });

  it('starts every top-drawn readout under the pill\'s row, the cut one and the one over a phone\'s open sheet', () => {
    const top = rulesNaming(GRAPH_CLOUD_STYLES, '.cloud-readout').filter(([, body]) => /(?:^|[;\s])top\s*:/.test(body) && /bottom\s*:\s*auto/.test(body));
    const selectors = top.map(([s]) => s).join(' | ');
    expect(selectors, 'the cut stage').toContain('.cloud-stage.cut .cloud-readout');
    expect(selectors, 'the open record sheet').toContain('.cloud-stage.record-open .cloud-readout');
    for (const [selector, body] of top) {
      expect(px(body, 'top') as number, `${selector} clears the pill (bottom edge ${pillBottom()} px)`).toBeGreaterThanOrEqual(pillBottom());
    }
  });
});
