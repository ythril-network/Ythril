/**
 * uploadFileChunked, a file sent in parts: it is done only when the server has stored this version of the file, whole.
 *
 * The rule has two halves, and both are read from the answers:
 *  - Only the `sha256` of the stored file says that the file is stored. The status does not: `202` also means "received so far".
 *  - The hash counts from the moment when this upload has sent every part itself. Before that, the file may hold parts that an earlier try
 *    left at the server.
 * An upload that has sent every part and has no such answer sends the file once more, and then ends as a failure.
 */
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach } from 'vitest';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { FilesApi } from './files-api.service';
import type { UploadProgress } from './api.types';
import { largeFile, serveUpload, STARTS, THIS_ONE, UploadDoor, type Situation } from '../testing/upload-parts';

const WHOLE = STARTS.map(() => THIS_ONE);
const [, SECOND, THIRD, LAST] = STARTS;

describe('FilesApi.uploadFileChunked: a file in parts is done when the server has stored this version, whole', () => {
  let api: FilesApi;
  let httpMock: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [FilesApi, provideHttpClient(), provideHttpClientTesting()] });
    api = TestBed.inject(FilesApi);
    httpMock = TestBed.inject(HttpTestingController);
  });

  /** One upload in `situation`, from its first part until it has settled. */
  async function upload(situation: Situation = {}) {
    const door = new UploadDoor(situation);
    const seen: UploadProgress[] = [];
    const end: { done: boolean; error?: unknown } = { done: false };
    api.uploadFileChunked('work', '/', largeFile()).subscribe({
      next: progress => seen.push(progress), error: (err: unknown) => { end.error = err; }, complete: () => { end.done = true; },
    });
    await serveUpload(httpMock, door, () => end.done || end.error !== undefined);
    return { ...end, seen, stored: door.stored, requests: door.requests };
  }

  it('is done when the answer to the last part carries the hash of the stored file', async () => {
    const out = await upload();
    expect(out).toMatchObject({ done: true, stored: WHOLE, requests: STARTS.length });
    expect(out.seen.at(-1)).toEqual({ percent: 100, done: true });
  });

  it('is done for a stored document that is still being indexed', async () => {
    expect(await upload({ document: true })).toMatchObject({ done: true, stored: WHOLE, requests: STARTS.length });
  });

  it('sends the file once more when the server could not record it and dropped its parts', async () => {
    expect(await upload({ unrecorded: [1] })).toMatchObject({ done: true, stored: WHOLE });
  });

  it('sends the file once more when its first parts were cleaned up before the last one came', async () => {
    expect(await upload({ cleanedBefore: 3 })).toMatchObject({ done: true, stored: WHOLE });
  });

  it.each([
    ['the last part', [LAST]], ['the last two parts', [THIRD, LAST]], ['all but the first part', [SECOND, THIRD, LAST]],
  ])('is done only with its own version when an earlier try left %s there', async (_which, left) => {
    expect(await upload({ left })).toMatchObject({ done: true, stored: WHOLE });
  });

  it('ends as a failure when the server cannot store the file', async () => {
    const out = await upload({ unrecorded: 'all' });
    expect(out).toMatchObject({ done: false, stored: undefined });
    expect(out.error, 'the upload never ended').toBeDefined();
  });

  it('says done, and 100 percent, for this version alone, whatever was left, lost or cleaned up', async () => {
    const wrong: string[] = [];
    let done = 0;
    let total = 0;
    for (let set = 0; set < 2 ** STARTS.length; set++) {
      const left = STARTS.filter((_start, i) => set & (1 << i));
      for (const unrecorded of [[], [1], [2], [1, 2]]) {
        for (const cleanedBefore of [undefined, 2, 4, 6]) {
          const out = await upload({ left, unrecorded, cleanedBefore });
          const which = JSON.stringify({ left, unrecorded, cleanedBefore });
          total++;
          if (out.done) done++;
          if (out.done === (out.error !== undefined)) wrong.push(`${which}: neither done nor failed`);
          if (out.done && JSON.stringify(out.stored) !== JSON.stringify(WHOLE)) wrong.push(`${which}: done with ${JSON.stringify(out.stored)} at the path`);
          if (out.seen.some(p => p.percent === 100 && !p.done) || (out.error !== undefined && out.seen.some(p => p.done))) wrong.push(`${which}: 100 percent and not done`);
          // One write that fails, or one clean-up while the parts go out the first time: the second try stores the file.
          const oneFault = cleanedBefore === undefined ? unrecorded.length === 0 || (unrecorded.length === 1 && unrecorded[0] === 1)
            : unrecorded.length === 0 && cleanedBefore <= STARTS.length;
          if (oneFault && !out.done) wrong.push(`${which}: failed, although a second try would have stored the file`);
        }
      }
    }
    expect(wrong.slice(0, 20), `${wrong.length} of ${total} situations`).toEqual([]);
    expect(done, 'situations that end as done').toBeGreaterThan(total / 2);
  });
});
