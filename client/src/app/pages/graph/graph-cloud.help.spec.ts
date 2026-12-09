/**
 * Help on the Graph tab (bundle-441, Q-1084: R24 and R25; vet g2 D1; the drive's mockup comparison).
 *
 * The tab's help follows the app's Help switch (HelpModeService, `localStorage['ythril.help']`), never a toggle of its own, and sits where
 * mockup C r2 places it: the keys at the stage's foot, what the panel and search do under the whole-space panel's title. With help off none of
 * the lines is on the page; with help on all of them are, and the bar keeps its height.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { el, loaded, type Page } from './graph-cloud.harness.fixture';

const PANEL_LINES = ['graph.cloud.help.whole', 'graph.cloud.help.orbit', 'graph.cloud.help.search', 'graph.cloud.pullHint'];
/** One short line: the drive found the whole orbit paragraph squeezed into a 56 px column over the stage at 390 px. */
const STAGE_LINE = 'graph.cloud.help.keys';
/** Where the reader's help choice is kept (core/help-mode.service.ts). */
const HELP_PREFERENCE = 'ythril.help';

/** Every element whose own text is the line. */
function holders(p: Page, line: string): HTMLElement[] {
  return Array.from(el(p).querySelectorAll<HTMLElement>('*')).filter((n) => Array.from(n.childNodes).some((c) => c.nodeType === Node.TEXT_NODE && c.textContent?.includes(line)));
}

afterEach(() => localStorage.removeItem(HELP_PREFERENCE));

describe('the Graph tab\'s help (R24, R25)', () => {
  it('with the Help switch off, no help line is on the page, and the tab has no help toggle of its own', async () => {
    const p = await loaded();
    for (const line of [...PANEL_LINES, STAGE_LINE]) expect(holders(p, line), line).toEqual([]);
    expect(el(p).querySelector('app-help-toggle'), 'the app\'s switch governs, not a "?" in the bar').toBeNull();
  });

  it('with the Help switch on, the keys are at the stage\'s foot and the rest under the whole-space panel\'s title', async () => {
    localStorage.setItem(HELP_PREFERENCE, 'shown');
    const p = await loaded();
    const stage = holders(p, STAGE_LINE);
    expect(stage, STAGE_LINE).toHaveLength(1);
    expect(stage[0].closest('.cloud-stage'), 'at the stage').not.toBeNull();
    for (const line of PANEL_LINES) {
      const found = holders(p, line);
      expect(found, line).toHaveLength(1);
      expect(found[0].closest('app-graph-whole-panel'), `${line} in the whole-space panel`).not.toBeNull();
    }
    expect(el(p).querySelector('app-view-bar')?.textContent, 'the bar holds no help text').not.toContain('graph.cloud.help');
  });
});
