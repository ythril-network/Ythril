/**
 * The Webhooks page's styles take what the app already has (Q-149, lens findings L1.6, L1.7 and L4.5), read from the sources:
 *
 * - **No shadow colour of its own** (L1.6): a popup or tooltip lifts with `--shadow-md` or `--shadow-lg`, so a theme that changes the
 *   elevation changes these too; a `rgba(0,0,0,...)` in a component's styles does not follow it.
 * - **The dialog shell comes from `DIALOG_STYLES`** (L1.7): the editor and the delivery-log dialog apply the shared constant and do not
 *   write `.dialog-backdrop` and `.dialog` again, so the backdrop, stacking and decoration stay one rule.
 * - **One pill-chip rule** (L4.5): the picker's chips and the overview's "from" chips take `.chip-pill` from `PILL_CHIP_STYLES`
 *   (`shared/chip.styles.ts`) and each writes only its own size.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';
import { stripComments } from '../../testing/strip-comments';

const dir = resolve(__dirname);
const read = (name: string) => stripComments(readFileSync(resolve(dir, name), 'utf8'));
const pageSources = readdirSync(dir).filter(f => /^webhooks?[.-].*\.ts$/.test(f) && !/\.(spec|harness)\.ts$/.test(f));
const APPLIES = (src: string, constant: string) => new RegExp(`styles:\\s*\\[[^\\]]*\\b${constant}\\b`).test(src);

describe('the webhooks page styles', () => {
  it('finds the page\'s components', () => {
    expect(pageSources.length, `found ${pageSources.join(', ')}`).toBeGreaterThanOrEqual(5);
  });

  it('no component writes a shadow colour of its own', () => {
    const own = pageSources.filter(f => /rgba?\(\s*0\s*,\s*0\s*,\s*0/.test(read(f)));
    expect(own, 'these style a shadow with a literal colour, not --shadow-md or --shadow-lg').toEqual([]);
  });

  it('the editor and the delivery-log dialog apply DIALOG_STYLES and do not write the shell again', () => {
    for (const f of ['webhook-editor.component.ts', 'webhooks.component.ts']) {
      const src = read(f);
      expect(APPLIES(src, 'DIALOG_STYLES'), `${f} does not apply DIALOG_STYLES`).toBe(true);
      expect(src, `${f} writes .dialog-backdrop itself`).not.toMatch(/\.dialog-backdrop\s*\{/);
      expect(src, `${f} writes .dialog itself`).not.toMatch(/\.dialog\s*\{/);
    }
  });

  it('the picker\'s chips and the overview\'s "from" chips share one pill rule', () => {
    const chips = read('../../shared/chip.styles.ts');
    expect(chips, 'shared/chip.styles.ts has no .chip-pill rule').toMatch(/\.chip-pill\s*\{/);
    for (const f of ['webhook-multi-picker.component.ts', 'webhooks-overview.component.ts']) {
      const src = read(f);
      expect(APPLIES(src, 'PILL_CHIP_STYLES'), `${f} does not apply PILL_CHIP_STYLES`).toBe(true);
      expect(src, `${f} renders no .chip-pill`).toMatch(/class="chip-pill\b/);
      expect(src, `${f} writes the pill's round border itself`).not.toMatch(/border-radius:\s*999px/);
    }
  });
});
