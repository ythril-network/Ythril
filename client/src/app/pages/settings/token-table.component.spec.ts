import { TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { of } from 'rxjs';
import { AuthApi } from '../../core/auth-api.service';
import { SpacesApi } from '../../core/spaces-api.service';
import { ToastService } from '../../core/toast.service';
import { ConfirmDialogService } from '../../core/confirm-dialog.service';
import { getTranslocoModule } from '../../testing/transloco-testing';
import { declaredValue } from '../../testing/declared-style';
import { TokensComponent } from './tokens.component';
import type { TokenRecord } from '../../core/api.types';

/**
 * The Tokens table's headers, search boxes and empty states — asserted through the PAGE.
 *
 * ## Why through the page rather than the component alone
 *
 * Because the wiring is the thing that can be wrong. `token-table.spec.ts` already exercises every ordering and
 * matching rule directly, so nothing here needs to re-check a comparator; what is untested until a page renders
 * is whether the header a user clicks reaches `setSort`, whether the box they type in reaches the filter, and
 * whether the two ever get connected to the same list.
 *
 * That is the mistake this repo has made before and caught late: a spec asserting `componentInstance.model()`
 * passed while the template handed a *copy* to every widget, so the page was inert and 84 tests were green.
 * Reaching the real elements is what makes these assertions mean anything.
 */
/**
 * The same provider set the page's own spec uses, including `verifyToken` — the page renders
 * `<app-own-token-rights/>`, which reads the caller's own record, and a stub without it fails every case here
 * with a message about the panel rather than about the table.
 */
function render(tokens: TokenRecord[], translation: Record<string, string> = {}) {
  TestBed.configureTestingModule({
    imports: [TokensComponent, getTranslocoModule({ translation: { en: translation } })],
    providers: [
      { provide: AuthApi, useValue: {
        getMe: () => of({ id: 'self', name: 'self' }),
        verifyToken: () => of({ id: 'self', name: 'self' }),
        listTokens: () => of({ tokens }),
      } },
      { provide: SpacesApi, useValue: { listSpaces: () => of({ spaces: [{ id: 'work', label: 'work' }] }) } },
      { provide: ToastService, useValue: { show: () => {}, error: () => {}, success: () => {} } },
      { provide: ConfirmDialogService, useValue: { confirm: () => Promise.resolve(true) } },
    ],
  });
  const fixture = TestBed.createComponent(TokensComponent);
  fixture.detectChanges();
  return { fixture, c: fixture.componentInstance, el: fixture.nativeElement as HTMLElement };
}

const tok = (over: Partial<TokenRecord> = {}): TokenRecord => ({
  id: 'id', name: 'token', createdAt: '2026-01-01T00:00:00.000Z', ...over,
} as TokenRecord);

/** Rights with a floor (every space), or with a row in each of `spaces`. */
const rights = (floor: boolean, spaces: string[] = []): TokenRecord['rights'] => ({
  instanceAdmin: false, createSpaces: false, floor: floor ? { knowledge: 'read' } : null,
  perSpace: Object.fromEntries(spaces.map(s => [s, { knowledge: 'write' as const }])), spaceAdmin: { floor: false, spaces: [] },
});

beforeEach(() => TestBed.resetTestingModule());

describe('the token table sorts on every column but the buttons', () => {
  it('seven headers are clickable and the actions column is not', () => {
    /*
     * The owner's request in one assertion: *"sortable on any column except the button one"*. Counted from the
     * rendered header rather than from a list in the component, because a column can be added to the template
     * without a sort field and nobody notices — the caret is small and its absence looks like a style.
     *
     * The shared header renders the label as a `<button>` only when a sort field is passed, which is what makes
     * "clickable" the thing to count.
     */
    const { el } = render([tok()]);
    const headers = [...el.querySelectorAll('thead th')];
    expect(headers.length, 'eight columns, the last being the actions').toBe(8);
    const sortable = headers.filter(h => h.querySelector('button'));
    expect(sortable.length).toBe(7);
    expect(headers[7]!.querySelector('button'), 'the actions column must not sort').toBeNull();
  });

  it('clicking a header sorts by it, and clicking it again flips the direction', () => {
    // Driven from the DOM: the click has to reach `setSort` through the child's output, which is the half a
    // component-only test cannot see.
    const { fixture, c, el } = render([tok({ id: 'a', name: 'zeta' }), tok({ id: 'b', name: 'Alpha' })]);
    const labelHeader = el.querySelector('thead th button') as HTMLButtonElement;

    labelHeader.click();
    fixture.detectChanges();
    expect(c.sortField()).toBe('label');
    expect(c.sortDir()).toBe('asc');
    expect([...el.querySelectorAll('tbody tr td:first-child')].map(td => td.textContent?.trim())[0])
      .toContain('Alpha');

    labelHeader.click();
    fixture.detectChanges();
    expect(c.sortDir()).toBe('desc');
    expect([...el.querySelectorAll('tbody tr td:first-child')].map(td => td.textContent?.trim())[0])
      .toContain('zeta');
  });

  it('an unsorted page renders the order the server sent', () => {
    /*
     * The default has to be a no-op, or this change would silently reorder a table every operator already
     * knows. `sortField` starts as `''`, which is not a column, and the comparator is never reached.
     */
    const { c, el } = render([tok({ id: 'a', name: 'zeta' }), tok({ id: 'b', name: 'Alpha' })]);
    expect(c.sortField()).toBe('');
    expect([...el.querySelectorAll('tbody tr td:first-child')].map(td => td.textContent?.trim())[0])
      .toContain('zeta');
  });
});

describe('the token table searches label and spaces', () => {
  it('there are exactly two search boxes, docked under those two headers', () => {
    /*
     * Two, because the owner named two: *"label/spaces have to be searchable"*. Asserted by position rather
     * than by count alone — two boxes under the wrong columns would satisfy a count and answer the wrong
     * question.
     */
    const { el } = render([tok()]);
    const headers = [...el.querySelectorAll('thead th')];
    expect(el.querySelectorAll('thead .col-filter-input').length).toBe(2);
    expect(headers[0]!.querySelector('.col-filter-input'), 'label').not.toBeNull();
    expect(headers[5]!.querySelector('.col-filter-input'), 'spaces').not.toBeNull();
  });

  it('typing in the label box narrows the rows', () => {
    const { fixture, el } = render([tok({ id: 'a', name: 'CI runner' }), tok({ id: 'b', name: 'laptop' })]);
    const box = el.querySelector('thead th .col-filter-input') as HTMLInputElement;
    box.value = 'runn';
    box.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    const names = [...el.querySelectorAll('tbody tr td:first-child')].map(td => td.textContent ?? '');
    expect(names.length).toBe(1);
    expect(names[0]).toContain('CI runner');
  });

  it('the spaces box matches the badge words, so "all" finds an unrestricted token', () => {
    // The case that would be missed by matching the space ids alone: an unrestricted token has no ids to match and
    // renders "all spaces", so the column would answer every query but the one about the widest rows.
    const { fixture, el } = render([tok({ id: 'a', name: 'wide', rights: rights(true) }), tok({ id: 'b', name: 'narrow', rights: rights(false, ['work']) })]);
    const box = [...el.querySelectorAll('thead .col-filter-input')][1] as HTMLInputElement;
    box.value = 'all';
    box.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    const names = [...el.querySelectorAll('tbody tr td:first-child')].map(td => td.textContent ?? '');
    expect(names.length).toBe(1);
    expect(names[0]).toContain('wide');
  });
});

describe('the spaces cell says what the rights reach', () => {
  it('every space, the named ones, or none, each in its own words', () => {
    const { el } = render([
      tok({ id: 'a', name: 'wide', rights: rights(true) }),
      tok({ id: 'b', name: 'narrow', rights: rights(false, ['work', 'home']) }),
      tok({ id: 'c', name: 'nowhere', rights: rights(false) }),
      tok({ id: 'd', name: 'library', schemaLibrary: true, rights: rights(false) }),
    ]);
    const cells = [...el.querySelectorAll('tbody tr')].map(tr => tr.querySelectorAll('td')[5]!.textContent!.trim());
    expect(cells).toEqual(['tokens.badge.allSpaces', 'work, home', 'tokens.badge.noSpaces', 'tokens.badge.schemaLibraryOnly']);
  });
});

describe('an empty table says which kind of empty it is', () => {
  it('filtered to nothing offers to clear the search, not to create a token', () => {
    /*
     * The two empties mean opposite things and one message cannot serve both. An operator who filters to
     * nothing and reads "you have no tokens yet" would reasonably believe their tokens had been revoked.
     */
    const { fixture, c, el } = render([tok({ name: 'laptop' })]);
    c.labelFilter.set('nothing-matches-this');
    fixture.detectChanges();
    // Counted as "no data row", not as "no first cell" — the empty state IS a row with a first cell, so a
    // naive count of `tbody tr td:first-child` reports one and the assertion would pass on a rendered token.
    expect(el.querySelectorAll('tbody tr td[colspan]').length, 'the empty row replaced the data').toBe(1);
    expect(el.querySelector('tbody')!.textContent, 'and no token survived the filter').not.toContain('laptop');
    const empty = el.querySelector('.empty-state');
    expect(empty, 'an empty state is shown').not.toBeNull();
    expect(empty!.textContent).toContain('tokens.empty.filteredTitle');
    expect(empty!.textContent).not.toContain('tokens.empty.title');
  });

  it('and the empty row spans all eight columns', () => {
    /*
     * It said seven while the table has eight, so the empty state stopped one cell short and the panel had a
     * notch cut out of its right edge. Fixed in passing, and pinned because a colspan is invisible in review
     * and only shows up as a shape.
     */
    const { el } = render([]);
    expect(el.querySelector('tbody td')?.getAttribute('colspan')).toBe('8');
  });
});

/**
 * One place edits a token: its row opens the editor dialog (Q-120).
 *
 * The dialog already sends the label, rights, rate limit and second factor in one request, so the row's pencils and its
 * inline label field were a second, partial way to do the same. Driven from the DOM through the page, so the row's
 * event has to reach `editRightsFor` and not only leave the table.
 */
describe('a token row opens the token editor (Q-120)', () => {
  const two = () => [tok({ id: 'a', name: 'alpha' }), tok({ id: 'b', name: 'beta' })];
  const rowOf = (el: HTMLElement, name: string) =>
    [...el.querySelectorAll<HTMLTableRowElement>('tbody tr')].find(r => r.textContent?.includes(name))!;
  const key = (target: Element, k: string) => {
    const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true });
    target.dispatchEvent(e);
    return e;
  };

  it('a click anywhere on a row opens the editor on that token', () => {
    const { fixture, c, el } = render(two());
    (rowOf(el, 'beta').querySelector('td:nth-child(4)') as HTMLElement).click();
    fixture.detectChanges();
    expect(c.editRightsFor()?.id, 'the clicked row is the token the editor opens on').toBe('b');
    expect(el.querySelector('app-token-rights-dialog'), 'and the dialog is on the page').not.toBeNull();
  });

  it('the name cell holds a real button that opens the editor once; Tab, Enter and Space are the button\'s own', () => {
    // A native button turns Enter and Space into a click, so driving the click is driving the keyboard. The row itself
    // answers neither key: it is not focusable (see the last case of this block).
    const { fixture, c, el } = render(two());
    const nameBtn = rowOf(el, 'alpha').querySelector('td:first-child button') as HTMLButtonElement | null;
    expect(nameBtn, 'a button in the name cell').not.toBeNull();
    expect(nameBtn!.getAttribute('type')).toBe('button');
    const opened = vi.spyOn(c.editRightsFor, 'set');
    nameBtn!.click();
    fixture.detectChanges();
    expect(c.editRightsFor()?.id, 'the button opens the editor on its own token').toBe('a');
    expect(opened, 'the click is not also the row\'s click: one open, not two').toHaveBeenCalledTimes(1);

    c.editRightsFor.set(null);
    key(rowOf(el, 'beta'), 'Enter');
    key(rowOf(el, 'beta'), ' ');
    fixture.detectChanges();
    expect(c.editRightsFor(), 'the row has no key handler of its own').toBeNull();
  });

  it('rotate and revoke run their own action and never open the editor, by click or by key', () => {
    const { fixture, c, el } = render(two());
    const rotate = vi.spyOn(c, 'regenerate').mockResolvedValue(undefined);
    const revoke = vi.spyOn(c, 'revoke').mockResolvedValue(undefined);
    const row = rowOf(el, 'alpha');
    const [rotateBtn, revokeBtn] = [...row.querySelectorAll<HTMLButtonElement>('td:last-child button')];

    rotateBtn!.click();
    key(rotateBtn!, 'Enter');
    revokeBtn!.click();
    key(revokeBtn!, ' ');
    fixture.detectChanges();
    expect(rotate).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledTimes(1);
    expect(c.editRightsFor(), 'no action button opens the editor').toBeNull();

    // The same row does open on a click outside its buttons, so the null above is the buttons' doing.
    (row.querySelector('td') as HTMLElement).click();
    fixture.detectChanges();
    expect(c.editRightsFor()?.id).toBe('a');
  });

  it('a row carries no edit pencil and no inline label field', () => {
    const { el } = render(two());
    expect(el.querySelectorAll('tbody ph-icon[name="pencil-simple"]').length, 'no pencil in any row').toBe(0);
    expect(el.querySelectorAll('tbody input').length, 'no inline field in any row').toBe(0);
    expect([...el.querySelectorAll('tbody tr')].map(r => r.querySelectorAll('button').length),
      'only the name button, rotate and revoke are buttons in a row').toEqual([3, 3]);
  });

  it('the row keeps the table semantics and its name button is named for its token', () => {
    const { el } = render(two(), { 'tokens.action.openEditorOf': 'Edit token {{name}}' });
    const row = rowOf(el, 'beta');
    expect(row.hasAttribute('role'), 'a role on the row would take the table semantics away').toBe(false);
    expect(row.hasAttribute('tabindex'), 'the row is not a tab stop; its button is').toBe(false);
    const btn = row.querySelector('td:first-child button')!;
    expect(btn.getAttribute('aria-label')).toBe('Edit token beta');
    expect(btn.textContent).toContain('beta');
  });
});

describe('the last-use cell shows the address of the last use (Q-125)', () => {
  /** The last-use cell of a row: the fourth column, after label, rights and created. */
  const lastUseCell = (row: Element) => row.querySelectorAll('td')[3] as HTMLElement;

  it('shows the address under the date, in its own muted element', () => {
    const { el } = render([tok({ lastUsed: '2026-11-30T10:00:00.000Z', lastUsedIp: '198.51.100.7' })],
      { 'tokens.table.lastUsedIp': 'Address of the last use' });
    const cell = lastUseCell(el.querySelector('tbody tr')!);
    const stamp = cell.querySelector('app-timestamp');
    expect(stamp, 'the date is still shown').not.toBeNull();
    const ip = cell.querySelector('.last-used-ip') as HTMLElement | null;
    expect(ip, 'no address element in the last-use cell').not.toBeNull();
    expect(ip!.querySelector('.ip-address')?.textContent?.trim(), 'the address, in its own element').toBe('198.51.100.7');
    expect(ip!.getAttribute('title')).toBe('Address of the last use');
    // A title is a tooltip, not a name: a screen reader reads the bare address unless the label is text in the element.
    expect(ip!.querySelector('.sr-only')?.textContent?.trim(), 'a visually hidden label names the address').toBe('Address of the last use');
    // Under the date: the address follows the timestamp in document order.
    expect(stamp!.compareDocumentPosition(ip!) & Node.DOCUMENT_POSITION_FOLLOWING, 'the address is not after the date').toBeTruthy();
  });

  it('a long IPv6 address breaks anywhere, and the table adds no hover rule the global one already has', () => {
    const { el } = render([tok({ lastUsed: '2026-11-30T10:00:00.000Z', lastUsedIp: '2001:0db8:85a3:0000:0000:8a2e:0370:7334' })]);
    const ip = el.querySelector('.last-used-ip') as HTMLElement;
    expect(declaredValue(ip, 'word-break'), 'a column cannot be widened by an address with no space to wrap at').toBe('break-all');
    // `tbody tr:hover td` in styles.scss tints every table row; a second rule here would drift from it. Control: the
    // component's own `.token-row` rule is read, so an empty answer is not a stylesheet this loop cannot see.
    const selectors = [...document.styleSheets].flatMap(s => [...s.cssRules]).map(r => (r as CSSStyleRule).selectorText ?? '');
    expect(selectors.some(s => s.includes('token-row')), 'control: the component stylesheet is readable').toBe(true);
    expect(selectors.filter(s => s.includes('token-row') && s.includes(':hover')), 'a hover rule repeating the global one').toEqual([]);
  });

  it('shows nothing when the token has no address', () => {
    const { el } = render([tok({ lastUsed: '2026-11-30T10:00:00.000Z' }), tok({ id: 'n', name: 'never', lastUsedIp: null })]);
    const rows = [...el.querySelectorAll('tbody tr')];
    expect(rows.length, 'control: both rows render').toBe(2);
    for (const row of rows) {
      expect(lastUseCell(row).querySelector('.last-used-ip'), 'an address element without an address').toBeNull();
    }
  });
});
