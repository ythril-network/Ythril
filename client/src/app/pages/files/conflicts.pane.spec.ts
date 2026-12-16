/**
 * The Conflicts page with its pane (bundle-423, layout B; Q-83: U1, U3, U6, A3): one queue row per record, the copies it stands for said
 * in the operator's language, a partial resolution kept in view, and the focus kept in the queue.
 *
 * The rules:
 *  - the queue shows one row per record the server lists, and a row standing for several copies says how many, through a plural key
 *    (`PluralText`): in Polish 2 and 22 take one form and 5 another, in English all three take one;
 *  - a resolution answered `{ status: 'partial', olderFailed }` closes nothing on the page: the row stays, and each failed copy's path is
 *    shown;
 *  - the chosen row is marked `aria-current`, and after a resolution the focus goes to the row that took its place in the queue, never
 *    into the pane (`focusAfterResolve` reads the queue's rows only).
 *
 * The page is mounted with the REAL translation files: the transloco test module echoes keys, and an echoed key has no plural form.
 * The pane is reached through the page that hosts it (`conflict-pane.component.ts` is new in this bundle), so these cases hold whatever
 * inputs the pane is given.
 *
 * Seen red on 85adc78d2: rows say no count of copies, a partial answer drops the row as a resolved one, and no row is marked current.
 */
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach } from 'vitest';
import { HttpErrorResponse } from '@angular/common/http';
import { of, throwError, type Observable } from 'rxjs';
import { provideRouter } from '@angular/router';
import type { ConflictRecord } from '../../core/api.types';
import { MAX_DIFF_BYTES } from '../../core/line-diff';
import { FilesApi } from '../../core/files-api.service';
import { SpacesApi } from '../../core/spaces-api.service';
import { ToastService } from '../../core/toast.service';
import { ConfirmDialogService } from '../../core/confirm-dialog.service';
import { getTranslocoModule } from '../../testing/transloco-testing';
import { locale } from '../../testing/files-page-harness';
import { ConflictsComponent } from './conflicts.component';
import { ConflictPaneComponent } from './conflict-pane.component';

const NAMES = ['alpha', 'bravo', 'charlie', 'delta'];

/** A copy conflict standing for `copies` copies, detected now (so no relative date puts a number beside the count). */
function record(i: number, copies: number) {
  const name = NAMES[i]!;
  return {
    id: `row-${name}`, spaceId: 'work', kind: 'copy', originalPath: `docs/${name}.txt`, conflictPath: `docs/${name}.conflict-${copies}.txt`,
    peerInstanceId: 'peer-1', peerInstanceLabel: 'Peer', detectedAt: new Date().toISOString(), copies,
  };
}

function mount(opts: { lang?: string; list: ReturnType<typeof record>[]; resolveAnswer?: unknown }) {
  const lang = opts.lang ?? 'en';
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [ConflictsComponent, getTranslocoModule({ langs: { [lang]: locale(lang) }, translocoConfig: { availableLangs: [lang], defaultLang: lang } })],
    providers: [
      provideRouter([]),
      { provide: FilesApi, useValue: {
        listConflicts: () => of({ conflicts: opts.list, total: opts.list.length }),
        getConflict: (id: string) => of(opts.list.find(c => c.id === id)),
        resolveConflict: () => of(opts.resolveAnswer ?? { status: 'resolved' }),
        bulkResolveConflicts: () => of({ resolved: opts.list.length, failed: [] }),
      } },
      { provide: SpacesApi, useValue: { listSpaces: () => of({ spaces: [{ id: 'work', label: 'Work' }] }) } },
      { provide: ToastService, useValue: { success: () => 0, error: () => 0, info: () => 0, show: () => 0 } },
      { provide: ConfirmDialogService, useValue: { confirm: () => Promise.resolve(true) } },
    ],
  });
  const fixture = TestBed.createComponent(ConflictsComponent);
  fixture.detectChanges();
  const el = fixture.nativeElement as HTMLElement;
  const settle = async () => { for (let i = 0; i < 3; i++) { await new Promise<void>(r => setTimeout(r, 0)); fixture.detectChanges(); } };
  /** The queue rows that show `path`. */
  const rowsOf = (path: string) => Array.from(el.querySelectorAll<HTMLElement>('tr')).filter(tr => (tr.textContent ?? '').includes(path));
  return { fixture, c: fixture.componentInstance as any, el, settle, rowsOf };
}

/** The word a row puts after its count of copies: what the count is said with. */
function countWord(text: string, n: number): string | undefined {
  return new RegExp(`(?:^|\\s)${n}\\s+([^\\s\\d]+)`).exec(text.replace(/\s+/g, ' '))?.[1];
}

/** For each count, the word its row says it with. */
function wordsFor(lang: string, counts: number[]): Record<number, string | undefined> {
  const list = counts.map((n, i) => record(i, n));
  const m = mount({ lang, list });
  return Object.fromEntries(list.map(r => {
    const rows = m.rowsOf(r.originalPath);
    expect(rows.length, `the record ${r.originalPath} is not one row of the queue`).toBe(1);
    return [r.copies, countWord(rows[0]!.textContent ?? '', r.copies)];
  }));
}

beforeEach(() => TestBed.resetTestingModule());

describe('the conflict queue beside its pane', () => {
  it('en: one row per record, each saying its count of copies in one form for 2, 5 and 22', () => {
    const w = wordsFor('en', [2, 5, 22]);
    expect(w[2], 'a row standing for 2 copies does not say so').toBeTruthy();
    expect(w[2]).not.toMatch(/^conflicts\./);
    expect([w[5], w[22]]).toEqual([w[2], w[2]]);
  });

  it('pl: "N copies" is plural: 2 and 22 take one form, 5 another', () => {
    const w = wordsFor('pl', [2, 5, 22]);
    expect(w[2], 'a row standing for 2 copies does not say so').toBeTruthy();
    expect(w[2]).not.toMatch(/^conflicts\./);
    expect(w[22], 'pl: 22 copies do not take the form of 2').toBe(w[2]);
    expect(w[5], 'pl: 5 copies take the form of 2').not.toBe(w[2]);
    expect(w[5]).toBeTruthy();
  });

  it('a partial answer keeps the row and shows each failed copy\'s path', async () => {
    const list = [record(0, 3), record(1, 1)];
    const failed = ['docs/alpha.conflict-1.txt', 'docs/alpha.conflict-2.txt'];
    const m = mount({ list, resolveAnswer: { status: 'partial', olderFailed: failed.map(path => ({ path, error: 'Permission denied' })) } });
    m.c.resolve(list[0]);
    await m.settle();
    expect(m.c.conflicts().map((r: { id: string }) => r.id), 'a partial resolution dropped the row as resolved').toEqual(['row-alpha', 'row-bravo']);
    const text = m.el.textContent ?? '';
    for (const path of failed) expect(text, `the failed copy ${path} is not shown`).toContain(path);
  });

  it('marks the chosen row aria-current, and after a resolution puts the focus on the row that took its place in the queue', async () => {
    const list = [record(0, 1), record(1, 2), record(2, 1)];
    const m = mount({ list });
    const chosen = m.rowsOf('docs/bravo.txt')[0]!;
    chosen.click();
    await m.settle();
    const current = Array.from(m.el.querySelectorAll('[aria-current]')).filter(e => e.getAttribute('aria-current') !== 'false');
    expect(current.length, 'no row is marked as the chosen one').toBe(1);
    expect(current[0]!.textContent).toContain('docs/bravo.txt');
    m.c.resolve(list[1]);
    await m.settle();
    const focused = document.activeElement as HTMLElement | null;
    expect(focused?.closest('tr')?.textContent ?? '', 'the focus did not land in the queue row that took the resolved row\'s place').toContain('docs/charlie.txt');
  });

  it('keeps the queue and its scroll bar in one grid item, so the split holds exactly the queue and the pane (8)', async () => {
    const m = mount({ list: [record(0, 1), record(1, 1)] });
    await m.settle();
    const split = m.el.querySelector('.split')!;
    const items = Array.from(split.children);
    expect(items.length, 'the split grid holds more than the queue and the pane: the table is pushed into the pane\'s column').toBe(2);
    expect(items[0]!.querySelector('table.conflict-queue'), 'the first grid item is the queue').not.toBeNull();
    expect(items[1]!.id, 'the second grid item is the pane').toBe('conflict-pane');
  });

  it('caps the pane at the viewport and lets it scroll, so a long diff cannot push the Resolve button off screen (3)', async () => {
    const m = mount({ list: [record(0, 1)] });
    await m.settle();
    const pane = m.el.querySelector<HTMLElement>('#conflict-pane')!;
    const style = getComputedStyle(pane);
    expect(style.maxHeight, 'the pane has no height cap').toMatch(/vh/);
    expect(style.overflowY, 'a capped pane must scroll').toBe('auto');
  });
});

/** A copy conflict as the server answers it alone, with the facts of both sides. */
function detail(paths: { original: string; incoming: string }, facts: { original: object; incoming: object }) {
  return {
    id: 'row-detail', spaceId: 'work', kind: 'copy', originalPath: paths.original, conflictPath: paths.incoming, peerInstanceId: 'peer-1',
    peerInstanceLabel: 'Peer', detectedAt: new Date().toISOString(), copies: 1, ...facts,
  } as unknown as ConflictRecord;
}

/** The pane alone, fed a record, with the files read answered by `getFileText`. */
function mountPane(record: ConflictRecord, getFileText: (spaceId: string, path: string) => Observable<string> = () => of('')) {
  TestBed.resetTestingModule();
  const reads: string[] = [];
  TestBed.configureTestingModule({
    imports: [ConflictPaneComponent, getTranslocoModule({ langs: { en: locale('en') }, translocoConfig: { availableLangs: ['en'], defaultLang: 'en' } })],
    providers: [{ provide: FilesApi, useValue: {
      getConflict: () => of(record),
      getFileText: (spaceId: string, path: string) => { reads.push(path); return getFileText(spaceId, path); },
    } }],
  });
  const fixture = TestBed.createComponent(ConflictPaneComponent);
  fixture.componentRef.setInput('conflict', record);
  fixture.detectChanges();
  const el = fixture.nativeElement as HTMLElement;
  const settle = async () => { for (let i = 0; i < 3; i++) { await new Promise<void>(r => setTimeout(r, 0)); fixture.detectChanges(); } };
  return { el, reads, settle };
}

describe('the pane\'s facts table: a size or hash the server does not know is unknown (1)', () => {
  it('a null size shows no "0 B" and no differs mark', async () => {
    const m = mountPane(detail({ original: 'docs/a.bin', incoming: 'docs/a.conflict.bin' }, {
      original: { exists: true, size: 2048, sha256: null, modifiedAt: null },
      incoming: { exists: true, size: null, sha256: null, modifiedAt: null },
    }));
    await m.settle();
    const row = Array.from(m.el.querySelectorAll('table.facts tr')).find(tr => tr.querySelector('th')?.textContent?.trim() === 'Size')!;
    expect(row, 'the facts table has no size row').toBeTruthy();
    const [local, incoming] = Array.from(row.querySelectorAll('td'));
    expect(local!.textContent).toContain('2');
    expect(incoming!.textContent?.trim(), 'an unknown size is said as 0 B').toBe('');
    expect(incoming!.classList.contains('differs'), 'an unknown size is marked as differing').toBe(false);
    const hashRow = Array.from(m.el.querySelectorAll('table.facts tr')).find(tr => tr.querySelector('th')?.textContent?.trim() === 'sha256')!;
    expect(hashRow.querySelector('td.differs'), 'an unknown hash is marked as differing').toBeNull();
  });
});

describe('the pane fetches the text of a pair only when it can be diffed (4)', () => {
  it('a side over MAX_DIFF_BYTES fetches no text and shows the facts', async () => {
    const m = mountPane(detail({ original: 'docs/a.txt', incoming: 'docs/a.conflict.txt' }, {
      original: { exists: true, size: 10, sha256: 'aa', modifiedAt: null },
      incoming: { exists: true, size: MAX_DIFF_BYTES + 1, sha256: 'bb', modifiedAt: null },
    }));
    await m.settle();
    expect(m.reads, 'the bytes of a side past the bound were fetched').toEqual([]);
    expect(m.el.querySelector('table.facts'), 'the facts table is not shown').not.toBeNull();
  });

  it('a refused text read falls back to the facts table', async () => {
    const m = mountPane(detail({ original: 'docs/a.txt', incoming: 'docs/a.conflict.txt' }, {
      original: { exists: true, size: 10, sha256: 'aa', modifiedAt: null },
      incoming: { exists: true, size: 12, sha256: 'bb', modifiedAt: null },
    }), () => throwError(() => new HttpErrorResponse({ status: 403 })));
    await m.settle();
    expect(m.reads.length, 'the text of the pair was not asked for').toBeGreaterThan(0);
    expect(m.el.querySelector('table.facts'), 'a refused read did not fall back to the facts').not.toBeNull();
    expect(m.el.querySelector('.line-diff')).toBeNull();
  });

  it('a line holding markup renders as its own text, never as elements', async () => {
    const m = mountPane(detail({ original: 'docs/a.txt', incoming: 'docs/a.conflict.txt' }, {
      original: { exists: true, size: 10, sha256: 'aa', modifiedAt: null },
      incoming: { exists: true, size: 12, sha256: 'bb', modifiedAt: null },
    }), (_space, path) => of(path.includes('conflict') ? 'same\n<b>incoming</b>\n' : 'same\n<b>local</b>\n'));
    await m.settle();
    const diff = m.el.querySelector('.line-diff');
    expect(diff, 'a readable text pair shows no line diff').not.toBeNull();
    expect(diff!.querySelector('b'), 'a peer\'s line became an element').toBeNull();
    expect(diff!.textContent).toContain('<b>incoming</b>');
    expect(diff!.textContent).toContain('<b>local</b>');
  });
});

/**
 * The re-drive at 1280×800 (b8f7b09e1): the queue's Detected column pushed the table past its half of the split, so a scroll bar stood
 * above it and the dates were cut; and the pane, capped at the whole window, stood taller than the area under the app's top bar, so its
 * Resolve button and title fell outside the view. Layout B, as green-lit, has no Detected column in the queue: the pane says when.
 */
describe('the queue fits its half of the split and the pane fits under the top bar (re-drive, 1280×800)', () => {
  it('the queue has no Detected column; the chosen row\'s pane says when it was detected', async () => {
    const m = mount({ list: [record(0, 3), record(1, 1)] });
    await m.settle();
    const heads = Array.from(m.el.querySelectorAll<HTMLElement>('table.conflict-queue thead th')).map(th => (th.textContent ?? '').trim());
    expect(heads, 'the queue still has a Detected column').not.toContain(locale('en')['conflicts.table.detected']);
    expect(heads.length, 'the queue\'s columns: select, network, space, file, peer').toBe(5);
    const pane = m.el.querySelector<HTMLElement>('#conflict-pane');
    expect(pane?.textContent, 'the pane does not say when the conflict was detected').toContain(locale('en')['conflicts.table.detected']);
  });

  it('the pane is capped at the height under the app\'s top bar, not at the whole window', () => {
    const css = ((ConflictsComponent as unknown as { ɵcmp: { styles: string[] } }).ɵcmp.styles ?? []).join(' ').replace(/\s+/g, ' ');
    // Angular scopes the selector (`.conflict-pane[_ngcontent-%COMP%]`), so the rule is found by its class up to the brace.
    const at = css.search(/\.conflict-pane(\[[^\]]*\])? \{/);
    expect(at, 'the page has no .conflict-pane rule').toBeGreaterThanOrEqual(0);
    const rule = css.slice(at, css.indexOf('}', at));
    expect(rule, 'the pane is capped at the whole window, taller than the area under the top bar').toMatch(/max-height: calc\(100vh - var\(--topbar-height\)/);
  });

  // Re-drive 2 at 1280×800: a long diff put Resolve below the pane's visible part until the pane was scrolled to its end.
  it('the Resolve row stays at the foot of the pane while its content scrolls, opaque over what scrolls under it', () => {
    const css = ((ConflictsComponent as unknown as { ɵcmp: { styles: string[] } }).ɵcmp.styles ?? []).join(' ').replace(/\s+/g, ' ');
    const at = css.search(/\.pane-actions(\[[^\]]*\])? \{/);
    expect(at, 'the page has no .pane-actions rule').toBeGreaterThanOrEqual(0);
    const rule = css.slice(at, css.indexOf('}', at));
    expect(rule, 'the Resolve row scrolls away with the diff').toMatch(/position: sticky; bottom: 0/);
    expect(rule, 'the pinned Resolve row lets the diff show through it').toMatch(/background: var\(--bg-surface\)/);
  });
});
