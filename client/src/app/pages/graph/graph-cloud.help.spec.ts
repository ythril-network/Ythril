/**
 * Help on the Graph tab (bundle-441, Q-1084: R24 and R25; vet g2 D1).
 *
 * The orbit hint, the whole-space line and the search line sit in the tab bar's one "?" toggle, which starts open when HelpModeService says
 * shown (the reader's choice, `localStorage['ythril.help']`). With help closed none of the three is shown anywhere in the tab; with help shown
 * all three are. "Shown" is read as the toggle hides its box: no ancestor carries `hidden` (design section 2: the box is hidden, not removed).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { el, loaded, type Page } from './graph-cloud.harness.fixture';

const LINES = ['graph.cloud.help.orbit', 'graph.cloud.help.whole', 'graph.cloud.help.search'];
/** Where the reader's help choice is kept (core/help-mode.service.ts). */
const HELP_PREFERENCE = 'ythril.help';

/** Every element whose own text is one of the lines, by line. */
function holders(p: Page, line: string): HTMLElement[] {
  return Array.from(el(p).querySelectorAll<HTMLElement>('*')).filter((n) => Array.from(n.childNodes).some((c) => c.nodeType === Node.TEXT_NODE && c.textContent?.includes(line)));
}
const shown = (n: HTMLElement): boolean => n.closest('[hidden]') === null;

afterEach(() => localStorage.removeItem(HELP_PREFERENCE));

describe('the help toggle of the Graph tab (R24)', () => {
  it('the orbit, whole-space and search lines are inside the tab bar\'s one help toggle', async () => {
    const p = await loaded();
    const toggles = el(p).querySelectorAll('app-help-toggle');
    expect(toggles, 'one help toggle in the tab').toHaveLength(1);
    expect(toggles[0].closest('app-view-bar'), 'in the tab\'s bar').not.toBeNull();
    for (const line of LINES) {
      const found = holders(p, line);
      expect(found, line).toHaveLength(1);
      expect(found[0].closest('app-help-toggle'), line).toBe(toggles[0]);
    }
  });

  it('the help toggle starts open when HelpModeService says shown', async () => {
    localStorage.setItem(HELP_PREFERENCE, 'shown');
    const p = await loaded();
    expect(el(p).querySelector('app-help-toggle button')?.getAttribute('aria-expanded')).toBe('true');
  });
});

describe('help closed and shown (R25)', () => {
  it('with help closed none of the three lines is shown, and none appears elsewhere in the tab', async () => {
    const p = await loaded();
    expect(el(p).querySelector('app-help-toggle button')?.getAttribute('aria-expanded')).toBe('false');
    for (const line of LINES) {
      const found = holders(p, line);
      expect(found.length, line).toBeGreaterThan(0);
      expect(found.filter(shown), `${line} is shown with help closed`).toEqual([]);
      expect(found.every((n) => n.closest('app-help-toggle') !== null), `${line} sits outside the toggle`).toBe(true);
    }
  });

  it('with help shown all three lines are shown', async () => {
    localStorage.setItem(HELP_PREFERENCE, 'shown');
    const p = await loaded();
    for (const line of LINES) {
      const found = holders(p, line);
      expect(found.length, line).toBeGreaterThan(0);
      expect(found.every(shown), `${line} is hidden with help shown`).toBe(true);
    }
  });

  it('a click on "?" shows all three with help closed by default', async () => {
    const p = await loaded();
    el(p).querySelector<HTMLButtonElement>('app-help-toggle button')?.click();
    p.fixture.detectChanges();
    for (const line of LINES) expect(holders(p, line).every(shown), line).toBe(true);
  });
});
