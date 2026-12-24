/**
 * What a person typed into the details of an open file is never dropped without a question (Q-1156).
 *
 * ## What went wrong
 *
 * Leaving the page, reloading and switching the Brain tab asked before typed text was lost. The ways that stay on the page did not: the
 * Preview and the Extract tab, the pane's close button and another file in the list each dropped it at once.
 *
 * ## The rule
 *
 * - Each of these ways asks the app's one discard question when something is typed. "Keep editing" leaves the file, the face and the text as
 *   they were; "Discard changes" goes where the person wanted to go. With nothing typed, nothing asks.
 * - While a save is under way its text is not lost and nothing asks: leaving waits for the answer. It goes on when the save is stored, and
 *   stays with the text when it is refused. The last way chosen counts.
 * - A deleted file has nothing left to keep, so its pane closes without the question.
 *
 * ## What is driven
 *
 * The real page with its real edit form, tabs, rows and dialog; only the requests are answered here.
 */
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Observable, Subject, of } from 'rxjs';
import { AuthService } from '../../core/auth.service';
import { BrainApi } from '../../core/brain-api.service';
import { FilesApi } from '../../core/files-api.service';
import { SpacesApi } from '../../core/spaces-api.service';
import { getTranslocoModule } from '../../testing/transloco-testing';
import { BrainStore } from '../brain/brain-store.service';
import { EntityRefPicker } from '../brain/entity-ref-picker.service';
import { FileManagerComponent } from './file-manager.component';

/** The list with `a.bin` open on its edit face. The files have an extract, so the third tab is there. */
async function editing() {
  const names = ['a.bin', 'b.bin'];
  const saves: { path: string; description: string; answer: Subject<object> }[] = [];
  const api = {
    listSpaces: () => of({ spaces: [] }),
    listFiles: (_s: string, path: string) => of({
      path, entries: names.map(name => ({ name, isFile: true, isDirectory: false, size: 1, modified: '', embeddingStatus: 'complete' })),
    }),
    getFileDownloadUrl: () => '/x',
    getFileMeta: (_s: string, path: string) =>
      of({ path, description: `about ${path}`, tags: [], linkEntities: [], linkFacts: [], linkChronos: [], chunkCount: 1 }),
    getFileExtract: (_s: string, path: string) => of({ path, chunks: [], chunkTotal: 0, limit: 50, skip: 0, images: [] }),
    updateFileMeta: (_s: string, path: string, { description }: { description: string }): Observable<object> => {
      const answer = new Subject<object>();
      saves.push({ path, description, answer });
      return answer;
    },
    deleteFile: (_s: string, path: string) => { names.splice(names.indexOf(path.replace(/^\//, '')), 1); return of({}); },
  };
  TestBed.configureTestingModule({
    imports: [FileManagerComponent, getTranslocoModule()],
    providers: [
      { provide: FilesApi, useValue: api },
      { provide: SpacesApi, useValue: api },
      { provide: AuthService, useValue: { token: () => '' } },
      { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: { get: () => '' } } } },
      { provide: BrainStore, useValue: new BrainStore() },
      // The edit face's reference fields ask the Brain shell's picker, which stands above this page wherever a file can be edited.
      EntityRefPicker,
      { provide: BrainApi, useValue: {
        listEntities: () => of({ entities: [] }), getEntitiesByIds: () => of({ entities: [] }), listFacts: () => of({ facts: [] }),
        getMemoriesByIds: () => of({ facts: [] }), listChrono: () => of({ chrono: [] }), getChrono: () => of({}),
      } },
    ],
  });
  const fixture = TestBed.createComponent(FileManagerComponent);
  // In the document, so that focus and the dialog behave as on a page.
  document.body.appendChild(fixture.nativeElement);
  fixture.componentRef.setInput('embeddedSpaceId', 'work');
  const page = fixture.componentInstance as any;
  const el = fixture.nativeElement as HTMLElement;
  // The dialog's answer reaches the page over several promises, which `whenStable` does not wait for: a turn of the event loop does.
  const settle = async (): Promise<void> => {
    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise<void>(r => setTimeout(r, 0));
    fixture.detectChanges();
    await fixture.whenStable();
  };
  const press = async (button: HTMLElement | undefined | null, what: string): Promise<void> => {
    if (!button) throw new Error(`no ${what} to press`);
    button.click();
    await settle();
  };
  const tab = (key: string) => press([...el.querySelectorAll<HTMLElement>('[role="tab"]')].find(b => b.textContent?.trim() === key), key);
  const row = (name: string) => press([...el.querySelectorAll<HTMLElement>('.file-name-btn')].find(b => b.textContent?.trim() === name), name);
  const box = (): HTMLTextAreaElement | null => el.querySelector('textarea[name="detailDesc"]');
  await settle();
  await row('a.bin');
  await tab('files.detail.metaTab');
  return {
    page, saves, settle,
    /** The four ways out of the edit face, each by the control a person presses. */
    ways: {
      'the Preview tab': () => tab('files.detail.previewTab'),
      'the Extract tab': () => tab('files.detail.extractTab'),
      'the close button': () => press(el.querySelector<HTMLElement>('app-file-detail-pane .icon-btn'), 'close button'),
      'another file': () => row('b.bin'),
    },
    type: async (text: string) => { const b = box()!; b.value = text; b.dispatchEvent(new Event('input')); await settle(); },
    save: () => press(el.querySelector<HTMLElement>('.detail-meta-actions [type="submit"]'), 'Save'),
    /** What the pane shows: its file, its face, and the text in the form while that is shown. */
    shown: () => ({ file: page.preview.file()?.name, face: page.preview.file() ? page.detailMode() : undefined, text: box()?.value }),
    questions: () => document.querySelectorAll('app-confirm-dialog').length,
    answer: (yes: boolean) => press(document.querySelector<HTMLElement>(`app-confirm-dialog ${yes ? '.btn-danger' : '.btn-secondary'}`), 'answer'),
  };
}

/** Where each way leads. */
const WAYS = [
  { way: 'the Preview tab', there: { file: 'a.bin', face: 'preview', text: undefined } },
  { way: 'the Extract tab', there: { file: 'a.bin', face: 'extract', text: undefined } },
  { way: 'the close button', there: { file: undefined, face: undefined, text: undefined } },
  { way: 'another file', there: { file: 'b.bin', face: 'preview', text: undefined } },
] as const;
const TYPED = { file: 'a.bin', face: 'meta', text: 'typed' };

beforeEach(() => TestBed.resetTestingModule());
afterEach(() => { TestBed.resetTestingModule(); document.querySelectorAll('app-file-manager, .cdk-overlay-container').forEach(e => e.remove()); });

describe.each(WAYS)('leaving the edit face by $way', ({ way, there }) => {
  it('goes there at once when nothing is typed', async () => {
    const p = await editing();
    await p.ways[way]();
    expect(p.questions()).toBe(0);
    expect(p.shown()).toEqual(there);
  });

  it('asks when something is typed, and "Keep editing" keeps the file, the face and the text', async () => {
    const p = await editing();
    await p.type('typed');
    await p.ways[way]();
    expect(p.questions()).toBe(1);
    expect(p.shown(), 'nothing moves before the answer').toEqual(TYPED);
    await p.answer(false);
    expect(p.questions()).toBe(0);
    expect(p.shown()).toEqual(TYPED);
  });

  it('goes there after "Discard changes", and sends nothing', async () => {
    const p = await editing();
    await p.type('typed');
    await p.ways[way]();
    await p.answer(true);
    expect(p.shown()).toEqual(there);
    expect(p.saves).toEqual([]);
  });

  it('waits for a save under way, and goes there once it is stored', async () => {
    const p = await editing();
    await p.type('typed');
    await p.save();
    await p.ways[way]();
    expect(p.questions(), 'the text is sent, so nothing would be lost').toBe(0);
    expect(p.shown().face, 'the answer is not there yet').toBe('meta');
    p.saves[0]!.answer.next({ path: 'a.bin', description: 'typed', tags: [] });
    await p.settle();
    expect(p.shown()).toEqual(there);
  });

  it('stays with the text when the save under way is refused, and asks the next time', async () => {
    const p = await editing();
    await p.type('typed');
    await p.save();
    await p.ways[way]();
    p.saves[0]!.answer.error({ status: 503 });
    await p.settle();
    expect(p.shown()).toEqual(TYPED);
    await p.ways[way]();
    expect(p.questions()).toBe(1);
  });
});

describe('leaving the edit face', () => {
  it('by two ways while a save is under way ends where the last one leads', async () => {
    const p = await editing();
    await p.type('typed');
    await p.save();
    await p.ways['another file']();
    await p.ways['the Extract tab']();
    p.saves[0]!.answer.next({ path: 'a.bin', description: 'typed', tags: [] });
    await p.settle();
    expect(p.shown()).toEqual({ file: 'a.bin', face: 'extract', text: undefined });
  });

  it('by "Discard changes" on the close button puts the focus on the row of the file', async () => {
    const p = await editing();
    await p.type('typed');
    await p.ways['the close button']();
    await p.answer(true);
    expect(document.activeElement?.textContent?.trim()).toBe('a.bin');
  });

  it('because the file was deleted asks nothing', async () => {
    const p = await editing();
    await p.type('typed');
    p.page.listing.remove('work', '/a.bin', '/', false);
    await p.settle();
    expect(p.questions()).toBe(0);
    expect(p.shown().file).toBeUndefined();
  });
});
