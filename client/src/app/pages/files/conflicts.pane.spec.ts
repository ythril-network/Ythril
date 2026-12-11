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
import { of } from 'rxjs';
import { provideRouter } from '@angular/router';
import { FilesApi } from '../../core/files-api.service';
import { SpacesApi } from '../../core/spaces-api.service';
import { ToastService } from '../../core/toast.service';
import { ConfirmDialogService } from '../../core/confirm-dialog.service';
import { getTranslocoModule } from '../../testing/transloco-testing';
import { locale } from '../../testing/files-page-harness';
import { ConflictsComponent } from './conflicts.component';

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
});
