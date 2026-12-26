/**
 * A large file, and what the server does with its parts, for the specs that ask when an upload is done.
 *
 * `UploadDoor` follows the server's own upload door in the three things those specs rest on (`server/src/files/chunks.ts`,
 * `server/src/api/files-upload.ts`):
 *  - it keeps each part by the place where it starts, whoever sent it and in whichever try, and a part sent again replaces the first;
 *  - it puts the file together as soon as the sizes of the parts reach the size of the file, and the parts are gone after that, whether
 *    the file could be recorded or not;
 *  - `202` answers a part ("received so far") and also a stored document that is still being indexed; only a stored file's answer
 *    carries `sha256`.
 */
import type { HttpTestingController } from '@angular/common/http/testing';

const MB = 1024 * 1024;
/** The size of the file, and where its four parts start: 5, 5, 5 and 1 MB. */
const TOTAL = 16 * MB;
export const STARTS: readonly number[] = [0, 5 * MB, 10 * MB, 15 * MB];

/** The two versions of the file: the one that an earlier try sent, and the one that this upload sends. */
export const EARLIER = 1;
export const THIS_ONE = 2;

/** The file of this upload. It says that it holds 16 MB; each of its parts carries one byte, the version. */
export function largeFile(name = 'data.db'): File {
  const file = new File(['x'], name, { type: 'application/octet-stream' });
  Object.defineProperty(file, 'size', { value: TOTAL });
  Object.defineProperty(file, 'slice', { value: () => ({ arrayBuffer: () => Promise.resolve(new Uint8Array([THIS_ONE]).buffer) }) });
  return file;
}

/** What meets an upload at the server. Left out, nothing does, and the file is stored. */
export interface Situation {
  /** Where the parts start that an earlier try of the other version left there. */
  left?: readonly number[];
  /** Which of the files that are put together cannot be recorded, counted from 1. `'all'`: none can. */
  unrecorded?: readonly number[] | 'all';
  /** The parts are cleaned up right before this request, counted from 1. */
  cleanedBefore?: number;
  /** The file is a document: stored, it is answered `202` while it is being indexed. */
  document?: boolean;
}

export class UploadDoor {
  /** The versions of the parts in the file that stands at the path now, in their order; undefined when none was stored. */
  stored?: number[];
  requests = 0;
  private assemblies = 0;
  private readonly parts = new Map<number, { size: number; version: number }>();

  constructor(private readonly situation: Situation = {}) {
    for (const start of situation.left ?? []) this.parts.set(start, { size: Math.min(5 * MB, TOTAL - start), version: EARLIER });
  }

  /** The answer to one part. */
  take(contentRange: string, version: number): { status: number; body: Record<string, unknown> } {
    if (++this.requests === this.situation.cleanedBefore) this.parts.clear();
    const [start, end] = contentRange.replace('bytes ', '').split('/')[0].split('-').map(Number);
    this.parts.set(start, { size: end - start + 1, version });
    const received = [...this.parts.values()].reduce((sum, part) => sum + part.size, 0);
    if (received < TOTAL) return { status: 202, body: { path: 'data.db', received, maxBodyBytes: 50 * MB } };

    const versions = [...this.parts].sort(([a], [b]) => a - b).map(([, part]) => part.version);
    this.parts.clear();
    const { unrecorded = [], document } = this.situation;
    if (unrecorded === 'all' || unrecorded.includes(++this.assemblies)) return { status: 500, body: { error: 'Chunked upload failed' } };
    this.stored = versions;
    const answer = { path: 'data.db', sha256: 'a'.repeat(64) };
    return document ? { status: 202, body: { ...answer, embeddingStatus: 'pending' } } : { status: 201, body: answer };
  }
}

/** Far more turns than an upload that has an end needs; one without an end stops here, unsettled. */
const MAX_TURNS = 400;

/** Answer the requests of an upload from `door` until it has settled. Each step of an upload waits for a promise that is already resolved. */
export async function serveUpload(http: HttpTestingController, door: UploadDoor, settled: () => boolean): Promise<void> {
  for (let turn = 0; turn < MAX_TURNS && !settled(); turn++) {
    await Promise.resolve();
    for (const waiting of http.match(r => r.url.startsWith('/api/files/'))) {
      const { status, body } = door.take(waiting.request.headers.get('Content-Range') ?? '', new Uint8Array(waiting.request.body as ArrayBuffer)[0]);
      waiting.flush(body, { status, statusText: 'x' });
    }
  }
}
