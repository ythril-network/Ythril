/**
 * No table row is a button, and nothing with `role="button"` holds a button or a link (Q-120).
 *
 * ## What it prevents
 *
 * `<tr role="button">` takes the table semantics away from a screen reader: the row stops being a row of cells, so the
 * column headers no longer read with the cells. A button role also makes its children presentational, so a rotate and a
 * revoke button inside one are hidden from the accessibility tree or announced as buttons in a button. The token table
 * shipped exactly that (`<tr tabindex="0" role="button">` around two buttons) and no gate saw it.
 *
 * The way in that keeps the table is a real `<button type="button">` in one cell; a row may still carry `(click)` as a
 * pointer convenience, as long as the button is the keyboard's way in.
 *
 * Two rules, both read from every tracked template through `componentTemplates()` and the shared tag reader:
 *  - `table-row-role`: a `<tr>` (or `<th>`, `<td>`) with `role="button"`, also bound as `[attr.role]="'button'"`;
 *  - `button-holds-control`: any element with `role="button"` whose content has a `<button>` or an `<a>`.
 *
 * ## Seen red
 *
 * Red at cf58c1858 (unchanged code): `table-row-role` and `button-holds-control` both on token-table.component.ts:134.
 */
import { describe, expect, it } from 'vitest';
import { buttonElements, componentTemplates, hasButtonRole, type ComponentTemplate } from './component-templates';

export interface Finding { rule: 'table-row-role' | 'button-holds-control'; site: string }

const CELLS = new Set(['tr', 'th', 'td']);

function findingsOf(t: ComponentTemplate): Finding[] {
  const out: Finding[] = [];
  for (const b of buttonElements(t)) {
    if (!hasButtonRole(b.attrs)) continue;
    const site = `${t.file}:${b.line} <${b.name}${b.attrs.replace(/\s+/g, ' ').trimEnd()}>`;
    if (CELLS.has(b.name)) out.push({ rule: 'table-row-role', site });
    if (/<(button|a)[\s>/]/.test(b.body)) out.push({ rule: 'button-holds-control', site });
  }
  return out;
}

const tpl = (text: string, file = 'x.component.ts'): ComponentTemplate => ({ file, text, startLine: 1, declaresRequiredInput: false });
const rules = (text: string): string[] => findingsOf(tpl(text)).map(f => f.rule);

describe('a button role is never on a table row and never holds a control', () => {
  it('refuses a table row or cell that is a button', () => {
    expect(rules('<tr role="button" tabindex="0"><td>x</td></tr>')).toEqual(['table-row-role']);
    expect(rules('<tr [attr.role]="\'button\'"><td>x</td></tr>'), 'bound to a literal').toEqual(['table-row-role']);
    expect(rules('<td role="button">x</td>')).toEqual(['table-row-role']);
    expect(rules('<tr class="row" (click)="open()"><td>x</td></tr>'), 'a clickable row without the role is fine').toEqual([]);
    expect(rules('<tr role="row"><td>x</td></tr>')).toEqual([]);
  });

  it('refuses a button role that holds a button or a link, however deep', () => {
    expect(rules('<div role="button"><button type="button">x</button></div>')).toEqual(['button-holds-control']);
    expect(rules('<div role="button"><span><a href="/x">x</a></span></div>')).toEqual(['button-holds-control']);
    expect(rules('<tr role="button"><td><button>x</button></td></tr>'), 'a row says both').toEqual(['table-row-role', 'button-holds-control']);
    expect(rules('<div role="button"><ph-icon name="x"/> Edit</div>'), 'plain content is fine').toEqual([]);
    expect(rules('<div role="button"><abbr>x</abbr></div>'), 'an abbr is not an anchor').toEqual([]);
    expect(rules('<div><button>x</button></div>'), 'a button in a plain container is fine').toEqual([]);
  });

  it('finds neither in any template of the client', () => {
    const templates = componentTemplates();
    const rolesRead = templates.flatMap(t => buttonElements(t)).filter(b => hasButtonRole(b.attrs));
    expect(rolesRead.length, 'the reader found no element with a button role, so it is broken, not the client clean').toBeGreaterThan(0);
    const found = templates.flatMap(findingsOf);
    const byRule = (r: Finding['rule']): string[] => found.filter(f => f.rule === r).map(f => f.site);
    expect({ tableRowRole: byRule('table-row-role'), buttonHoldsControl: byRule('button-holds-control') })
      .toEqual({ tableRowRole: [], buttonHoldsControl: [] });
  });
});
