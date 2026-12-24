/**
 * The details of an open file follow the job that is still writing them, however slow the reads are (Q-1176).
 *
 * ## The rule
 *
 * While a file is at work, the Files page lists its folder again every few seconds and reads the open file's details with it. A tick
 * never ends a read that is under way, or a read slower than the ticks is never answered. Once the listing shows that the job is over,
 * the details are read once more: every read asked for before may hold what stood there before the job's last write.
 *
 * ## What is driven
 *
 * The real page against one modelled server. A request waits until the run answers it, late and in any order, with what the server
 * held when it was asked. The first case draws its orders from a seed, and names the seed and the steps when it fails.
 */
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Observable, of } from 'rxjs';
import { AuthService } from '../../core/auth.service';
import { BrainApi } from '../../core/brain-api.service';
import { seededRandom } from '../../core/diagram-layout/seeded-random';
import { FilesApi } from '../../core/files-api.service';
import { SpacesApi } from '../../core/spaces-api.service';
import { getTranslocoModule } from '../../testing/transloco-testing';
import { BrainStore } from '../brain/brain-store.service';
import { EntityRefPicker } from '../brain/entity-ref-picker.service';
import { FileManagerComponent } from './file-manager.component';
import { PROGRESS_POLL_MS } from './file-progress-poll';

const SEEDS = 60;
const STEPS = 40;
/** How often each situation must have come up over all seeds: fewer proves nothing. */
const SEEN_AT_LEAST = 50;
const LATE_ENDS_AT_LEAST = 5;

/** A request nobody has answered yet. `ended`: the page gave it up first. */
interface Held { path: string; ended: boolean; answer(): void; fail(): void }

function open() {
  const file = { description: 'before the job', working: true };
  const reads: Held[] = [], listings: Held[] = [];
  const hold = <T>(kept: Held[], path: string, value: T): Observable<T> => new Observable<T>(to => {
    const drop = (): void => { const at = kept.indexOf(held); if (at >= 0) kept.splice(at, 1); };
    let settled = false;
    const held: Held = {
      path, ended: false,
      answer: () => { settled = true; drop(); to.next(value); to.complete(); },
      fail: () => { settled = true; drop(); to.error({ status: 503 }); },
    };
    kept.push(held);
    return () => { held.ended = !settled; drop(); };
  });
  const asked: string[] = [];
  const api = {
    listSpaces: () => of({ spaces: [] }),
    listFiles: (_s: string, path: string) => hold(listings, path, {
      path, entries: [{ name: 'doc.bin', isFile: true, isDirectory: false, size: 1, modified: '', embeddingStatus: file.working ? 'processing' : 'complete' }],
    }),
    getFileDownloadUrl: () => '/x',
    getFileMeta: (_s: string, path: string) => {
      asked.push(path);
      return hold(reads, path, { path, description: file.description, tags: [], linkEntities: [], linkFacts: [], linkChronos: [] });
    },
    moveFile: () => of({}),
  };
  const brain = new BrainStore();
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [FileManagerComponent, getTranslocoModule()],
    providers: [
      { provide: FilesApi, useValue: api },
      { provide: SpacesApi, useValue: api },
      { provide: AuthService, useValue: { token: () => '' } },
      { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: { get: () => '' } } } },
      { provide: BrainStore, useValue: brain },
      // The edit face's reference fields ask the Brain shell's picker, which stands above this page wherever a file can be edited.
      EntityRefPicker,
      { provide: BrainApi, useValue: {
        listEntities: () => of({ entities: [] }), getEntitiesByIds: () => of({ entities: [] }), listFacts: () => of({ facts: [] }),
        getMemoriesByIds: () => of({ facts: [] }), listChrono: () => of({ chrono: [] }), getChrono: () => of({}),
      } },
    ],
  });
  const fixture = TestBed.createComponent(FileManagerComponent);
  fixture.componentRef.setInput('embeddedSpaceId', 'work');
  fixture.detectChanges();
  const page = fixture.componentInstance as any;
  const answerAll = (kept: Held[]): void => { for (const held of [...kept]) if (!held.ended) held.answer(); };
  answerAll(listings);
  page.openPreview({ name: 'doc.bin', isFile: true, isDirectory: false, size: 1, modified: '' });
  return {
    page, file, reads, listings, asked,
    tick: () => vi.advanceTimersByTime(PROGRESS_POLL_MS),
    /** The server says that something about a file changed. */
    liveEvent: () => { brain.liveRefreshTick.update(n => n + 1); fixture.detectChanges(); },
    list: () => answerAll(listings),
    read: () => answerAll(reads),
    shown: (): string | undefined => page.metaStore.selectedMeta()?.description,
  };
}

describe('the details of an open file follow the job that writes them', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { TestBed.resetTestingModule(); vi.useRealTimers(); });

  it('in every order of ticks, slow and failed answers, live events and edits: no tick ends a read, nothing typed is replaced, and what the job wrote is shown in the end', () => {
    let ticksOverARead = 0, endsOverAnOldRead = 0, editsLeft = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      const random = seededRandom(seed);
      const run = open();
      const { page, file, reads, listings } = run;
      const steps: string[] = [];
      const where = (): string => `seed ${seed}: ${steps.join(', ')}`;
      const one = (kept: Held[]): Held | undefined => kept[Math.floor(random() * kept.length)];
      const editing = (): boolean => page.detailMode() === 'meta';
      const tick = (): void => {
        steps.push('tick');
        const underWay = [...reads];
        run.tick();
        if (underWay.length) ticksOverARead++;
        expect(underWay.filter(read => read.ended), `a read ended by a tick, ${where()}`).toEqual([]);
      };
      const leaveTheEditFace = (): void => {
        steps.push('cancel');
        editsLeft++;
        expect(page.metaStore.model.description, where()).toBe('typed');
        page.cancelMeta();
      };
      for (let step = 0; step < STEPS; step++) {
        const roll = random();
        if (roll < 0.3) tick();
        else if (roll < 0.45) { if (file.working) { file.description = `written in step ${step}`; steps.push('the job writes'); } }
        else if (roll < 0.46) { if (file.working) { file.working = false; steps.push('the job ends'); } }
        else if (roll < 0.55) { steps.push('live event'); run.liveEvent(); }
        else if (roll < 0.7) { steps.push('listing answered'); one(listings)?.answer(); }
        else if (roll < 0.8) { steps.push('details answered'); one(reads)?.answer(); }
        // Only while the job runs: nothing asks again when the read after its end fails.
        else if (roll < 0.84) { if (file.working) { steps.push('details failed'); one(reads)?.fail(); } }
        else if (editing()) leaveTheEditFace();
        else if (run.shown() !== undefined) { steps.push('edit'); page.showMetaMode(); page.metaStore.model.description = 'typed'; }
      }
      // The listing is quick from here on, the details are not: what was asked before the job's end is still unanswered when it lands.
      const old = file.working && reads.length > 0;
      if (file.working) { file.description = 'the last words'; file.working = false; steps.push('the job ends'); }
      tick();
      if (old) endsOverAnOldRead++;
      run.list();
      if (editing()) leaveTheEditFace();
      steps.push('all answered');
      run.read();
      expect(run.shown(), where()).toBe(file.description);
      page.closePreview();
    }
    expect(ticksOverARead, 'ticks with a read under way').toBeGreaterThan(SEEN_AT_LEAST);
    expect(editsLeft, 'edit faces left').toBeGreaterThan(SEEN_AT_LEAST);
    expect(endsOverAnOldRead, 'jobs that ended over an old read').toBeGreaterThan(LATE_ENDS_AT_LEAST);
  });

  it('a read slower than two ticks still fills the form, and the next tick asks again', () => {
    const { file, reads, asked, tick, list, read, shown } = open();
    read();
    file.description = 'half way';
    tick(); list();
    tick(); list();
    expect(asked, 'the first read, and one for both ticks').toHaveLength(2);
    expect(reads.map(r => r.ended)).toEqual([false]);
    read();
    expect(shown()).toBe('half way');
    file.description = 'further';
    tick(); read();
    expect(shown()).toBe('further');
  });

  it('a read asked before the job ended does not have the last word', () => {
    const { file, reads, tick, list, read, shown } = open();
    read();
    tick(); list();
    const early = reads[0]!;
    Object.assign(file, { description: 'by the job', working: false });
    tick();
    expect(early.ended, 'by the tick').toBe(false);
    list();
    expect(early.ended, 'by the listing that shows the end').toBe(true);
    read();
    expect(shown()).toBe('by the job');
  });

  it('a job whose end a live event tells before any tick is read too', () => {
    const { file, liveEvent, list, read, shown } = open();
    read();
    Object.assign(file, { description: 'by the job', working: false });
    liveEvent(); list(); read();
    expect(shown()).toBe('by the job');
  });

  it('a failed read does not keep the next tick from asking', () => {
    const { file, reads, tick, read, shown } = open();
    read();
    tick();
    reads[0]!.fail();
    file.description = 'half way';
    tick(); read();
    expect(shown()).toBe('half way');
  });

  it('a rename ends the read a tick asked for, and reads the file under its new name', () => {
    const { page, reads, tick, read } = open();
    read();
    tick();
    const early = reads[0]!;
    page.listing.move('work', '/doc.bin', '/new.bin', '/');
    expect(early.ended).toBe(true);
    expect(reads.map(r => r.path)).toEqual(['new.bin']);
  });

  it('a page that is left reads nothing more', () => {
    const { asked, read } = open();
    read();
    const before = asked.length;
    TestBed.resetTestingModule();
    vi.advanceTimersByTime(PROGRESS_POLL_MS * 3);
    expect(asked).toHaveLength(before);
  });
});
