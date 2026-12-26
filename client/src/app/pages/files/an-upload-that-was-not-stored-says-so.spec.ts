/**
 * The upload panel, for a large file that the server did not store: the row reads as failed, says so in the reader's language and offers
 * Retry. No refusal of the server stands behind it, so the panel has a sentence of its own; where the server gave a reason, that is shown.
 *
 * Run through the queue's store and the upload itself, so what the row says is what the answers of the server led to.
 */
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach } from 'vitest';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { getTranslocoModule } from '../../testing/transloco-testing';
import { largeFile, serveUpload, THIS_ONE, UploadDoor } from '../../testing/upload-parts';
import { FileUploadStore } from './file-upload.store';
import { UploadQueueComponent } from './upload-queue.component';

const NOT_STORED = 'files.upload.notStored';
const RETRY = 'common.retry';

describe('the row of a large file that the server did not store', () => {
  let store: FileUploadStore;
  let httpMock: HttpTestingController;
  let completed: number;

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [UploadQueueComponent, getTranslocoModule()],
      providers: [FileUploadStore, provideHttpClient(), provideHttpClientTesting()],
    });
    store = TestBed.inject(FileUploadStore);
    httpMock = TestBed.inject(HttpTestingController);
    completed = 0;
    store.completed.subscribe(() => { completed++; });
  });

  const status = () => store.items()[0].status;
  const settled = () => status() === 'done' || status() === 'failed';

  /** What the panel says for the queue as it stands (the test translations render each key). */
  function panelText(): string {
    const fixture = TestBed.createComponent(UploadQueueComponent);
    fixture.componentRef.setInput('uploads', store.items());
    fixture.detectChanges();
    return (fixture.nativeElement as HTMLElement).textContent ?? '';
  }

  it('reads as failed, says that the file was not stored, and offers Retry', async () => {
    store.enqueue('work', '/', [largeFile()]);
    await serveUpload(httpMock, new UploadDoor({ unrecorded: 'all' }), settled);
    expect(status()).toBe('failed');
    expect(completed, 'the page was told of a finished upload').toBe(0);
    expect(panelText()).toContain(NOT_STORED);
    expect(panelText()).toContain(RETRY);
  });

  it('says it no longer when Retry has stored the file', async () => {
    store.enqueue('work', '/', [largeFile()]);
    await serveUpload(httpMock, new UploadDoor({ unrecorded: 'all' }), settled);
    store.retry(store.items()[0]);
    expect(panelText()).not.toContain(NOT_STORED);
    const door = new UploadDoor();
    await serveUpload(httpMock, door, settled);
    expect(door.stored, 'Retry sent nothing').toEqual([THIS_ONE, THIS_ONE, THIS_ONE, THIS_ONE]);
    expect(status()).toBe('done');
    expect(completed).toBe(1);
    expect(panelText()).not.toContain(NOT_STORED);
  });

  it('shows the reason of the server where there is one (control)', async () => {
    store.enqueue('work', '/', [largeFile()]);
    const full = { take: () => ({ status: 507, body: { error: 'The space is full' } }) } as unknown as UploadDoor;
    await serveUpload(httpMock, full, settled);
    expect(status()).toBe('failed');
    expect(panelText()).toContain('The space is full');
    expect(panelText()).not.toContain(NOT_STORED);
  });
});
