import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpParams, HttpHeaders } from '@angular/common/http';
import { Observable, Subscription, of } from 'rxjs';
import { map, switchMap } from 'rxjs/operators';
import type { FileEntry, FileListing, FileMeta, FileExtract, UploadProgress, ConflictRecord, BulkConflictFailure, ConflictResolveAnswer } from './api.types';
import { filterCall } from './filter-call';
import { hydrateLinks } from './record-links';

/** How often a file in parts is sent at most. Twice is enough: after the first time, every part that the server holds is this upload's own. */
const MAX_PASSES = 2;

/** Every part of a file was sent, and no answer said that the server stored it. It holds no sentence: the page has one in the reader's language. */
export class UploadNotStored extends Error {}

/** File store (listing, upload, download), brain file-metadata, and sync file conflicts. */
@Injectable({ providedIn: 'root' })
export class FilesApi {
  private http = inject(HttpClient);

  // ── Files ─────────────────────────────────────────────────────────────────

  listFiles(spaceId: string, path = '/'): Observable<FileListing> {
    const params = new HttpParams().set('path', path);
    return this.http.get<any>(`/api/files/${spaceId}`, { params }).pipe(
      map(res => ({
        entries: (res.entries ?? []).map((e: any) => ({
          name: e.name,
          size: e.size ?? 0,
          isFile: e.type === 'file',
          isDirectory: e.type === 'dir',
          modified: e.modifiedAt ?? '',
          embeddingStatus: e.embeddingStatus,
          tags: e.tags,
          // Present only for files still in flight; absent leaves the row on its plain status pill.
          progress: e.progress,
          progressAt: e.progressAt,
        } as FileEntry)),
        // Only a non-empty list is a report: an absent field and an empty one both mean nothing failed, and the page never reads "no reasons" as a failure.
        ...(Array.isArray(res.metadataIncomplete) && res.metadataIncomplete.length > 0 ? { metadataIncomplete: res.metadataIncomplete as string[] } : {}),
      })),
    );
  }

  /**
   * Delete a file, or a directory with everything in it.
   *
   * `confirm: true` goes out ONLY for a directory, and `isDirectory` defaults to false so a caller that forgets it is refused
   * (`confirm_required`) rather than deleting a folder it did not mean to. It used to be sent for every delete, which made the
   * server's guard useless for the case it exists for: a row that was a file when the list loaded and has since become a
   * folder was deleted, with its contents, on a click that was made on a file.
   */
  deleteFile(spaceId: string, path: string, isDirectory = false): Observable<void> {
    const params = new HttpParams().set('path', path);
    return this.http.delete<void>(`/api/files/${spaceId}`, { params, body: isDirectory ? { confirm: true } : undefined });
  }

  createDir(spaceId: string, path: string): Observable<void> {
    const params = new HttpParams().set('path', path);
    return this.http.post<void>(`/api/files/${spaceId}/mkdir`, null, { params });
  }

  moveFile(spaceId: string, from: string, to: string): Observable<void> {
    const params = new HttpParams().set('path', from);
    return this.http.patch<void>(`/api/files/${spaceId}`, { destination: to }, { params });
  }

  /**
   * Upload a file with automatic chunking for files > 10 MB.
   * Emits progress events ({ percent, done }) for UI updates.
   * Retries each chunk up to 3 times on transient failure.
   *
   * A chunked file is done when the server says that it stored it: the answer carries the `sha256` of the stored file. The
   * status does not say it, since `202` also answers a chunk ("received so far"). The hash counts once every chunk has gone
   * out: the server puts the file together as soon as it holds all chunks, and some may be left from an earlier try. With
   * every chunk sent and no such answer, the file goes out once more; after that the upload ends with {@link UploadNotStored}.
   *
   * The returned observable is **cold**: no work runs and no progress event is
   * emitted until the caller subscribes, so a late subscriber can never miss the
   * initial `{ percent: 0 }` (with the old hot Subject the upload started before
   * `return`, and any event emitted synchronously was lost). Unsubscribing tears
   * the upload down — it flips a `cancelled` flag that halts the chunk loop and
   * unsubscribes the in-flight request (HttpClient aborts the underlying XHR on
   * teardown). That is exactly how the UI cancels an upload mid-flight.
   */
  uploadFileChunked(spaceId: string, dirPath: string, file: File): Observable<UploadProgress> {
    // The browser already knows the type; sending `application/octet-stream` for every upload threw
    // that away and told the server "bytes". Media processing then had nothing to go on: external
    // vision built `data:application/octet-stream;base64,…` and strict model servers rejected it
    // outright. The server derives from the extension too, so this is belt-and-braces — but the
    // browser's sniffed type is the better evidence when it has one.
    //
    // `application/json` is the one type that must NOT be forwarded. The global `express.json` body
    // parser is mounted ahead of the file router, so a .json upload sent with its true type would be
    // parsed into an object and then taken by the route's JSON `{content, encoding}` branch instead
    // of the raw-bytes path — a corrupted upload, and a 413 above the parser's 10 MB cap. Nothing is
    // lost by withholding it: the server resolves `.json` from the extension, and no media provider
    // is involved.
    const browserType = file.type ?? '';
    const uploadType = browserType.length > 0 && !/^application\/json\s*(;|$)/i.test(browserType)
      ? browserType
      : 'application/octet-stream';
    const CHUNK_THRESHOLD = 10 * 1024 * 1024; // 10 MB
    const CHUNK_SIZE = 5 * 1024 * 1024; // 5 MB
    const MAX_RETRIES = 3;
    const filePath = dirPath.endsWith('/') ? `${dirPath}${file.name}` : `${dirPath}/${file.name}`;

    return new Observable<UploadProgress>(subscriber => {
      let cancelled = false;
      let httpSub: Subscription | null = null;
      // A rejected arrayBuffer() (e.g. the file moved/was revoked) must surface,
      // but never after the caller unsubscribed.
      const fail = (err: unknown): void => { if (!cancelled) subscriber.error(err); };

      if (file.size <= CHUNK_THRESHOLD) {
        // Small file: single upload.
        subscriber.next({ percent: 0, done: false });
        file.arrayBuffer().then(ab => {
          if (cancelled) return;
          const headers = new HttpHeaders({ 'Content-Type': uploadType });
          const params = new HttpParams().set('path', filePath);
          httpSub = this.http.post<void>(`/api/files/${spaceId}`, ab, { headers, params }).subscribe({
            next: () => {
              subscriber.next({ percent: 100, done: true });
              subscriber.complete();
            },
            error: fail,
          });
        }).catch(fail);
      } else {
        // Chunked upload.
        const total = file.size;
        let offset = 0;
        let pass = 1;

        const sendNextChunk = (): void => {
          if (cancelled || offset >= total) return;
          const end = Math.min(offset + CHUNK_SIZE, total);
          const slice = file.slice(offset, end);
          const start = offset;
          const byteEnd = end - 1;

          slice.arrayBuffer().then(ab => {
            if (cancelled) return;
            const sendChunk = (retriesLeft: number): void => {
              if (cancelled) return;
              const headers = new HttpHeaders({
                'Content-Type': uploadType,
                'Content-Range': `bytes ${start}-${byteEnd}/${total}`,
              });
              const params = new HttpParams().set('path', filePath);
              httpSub = this.http.post<{ sha256?: unknown } | null>(`/api/files/${spaceId}`, ab, { headers, params }).subscribe({
                next: answer => {
                  offset = end;
                  const everyChunkSent = pass > 1 || offset >= total;
                  if (everyChunkSent && typeof answer?.sha256 === 'string') {
                    subscriber.next({ percent: 100, done: true });
                    subscriber.complete();
                    return;
                  }
                  if (offset >= total) {
                    if (pass === MAX_PASSES) { subscriber.error(new UploadNotStored()); return; }
                    pass++;
                    offset = 0;
                  }
                  const percent = Math.floor((offset / total) * 100);
                  subscriber.next({ percent, done: false });
                  sendNextChunk();
                },
                error: err => {
                  if (cancelled) return;
                  if (retriesLeft > 0) {
                    sendChunk(retriesLeft - 1);
                  } else {
                    subscriber.error(err);
                  }
                },
              });
            };
            sendChunk(MAX_RETRIES);
          }).catch(fail);
        };

        subscriber.next({ percent: 0, done: false });
        sendNextChunk();
      }

      // Teardown — cancel: stop the loop and abort any in-flight chunk request.
      return () => {
        cancelled = true;
        httpSub?.unsubscribe();
      };
    });
  }

  getFileDownloadUrl(spaceId: string, path: string): string {
    return `/api/files/${spaceId}?path=${encodeURIComponent(path)}`;
  }

  // ── File metadata (brain) ─────────────────────────────────────────────────

  /**
   * The one file-metadata record for an exact path.
   *
   * Through `filter` since 5.0, with `path` as an ARGUMENT rather than a predicate: the
   * argument is normalised server-side, so a path with the separators the other way round still finds the
   * record. A bare `filter: { path }` would be an exact equality and would answer an empty page, which
   * this method would hand back as `null` — indistinguishable from a file that genuinely has no metadata.
   *
   * `listFileMeta` used to sit beside this and is gone: it had no caller. The file manager lists through
   * the file STORE (`/api/files/:spaceId`), which is a different question — what is on disk, not what the
   * brain records about it.
   */
  getFileMeta(spaceId: string, path: string): Observable<FileMeta | null> {
    return filterCall<{ results: FileMeta[] }>(this.http, {
      space: spaceId, collection: 'files', path, limit: 1,
    }).pipe(
      map(r => r.results?.[0] ?? null),
      /*
       * THE LINKS COME SEPARATELY since 5.0. A file's connections are link records, so the metadata
       * record carries none — and the editor below draws chips from them, which would silently show a
       * file as linked to nothing.
       */
      switchMap(fm => (fm
        ? hydrateLinks(this.http, spaceId, 'file', [fm]).pipe(map(rows => rows[0] as FileMeta))
        : of(null))),
    );
  }

  /**
   * What retrieval sees for one file: the converted Markdown, the chunks in order, the extracted images.
   *
   * One request, because the three are only meaningful together and the partitioning is a server-side fact.
   * `limit`/`skip` page the chunks — a 500-page document has thousands, and this is a diagnostic view.
   */
  getFileExtract(spaceId: string, path: string, limit = 100, skip = 0, markdownSkip = 0): Observable<FileExtract> {
    let params = new HttpParams().set('path', path).set('limit', limit).set('skip', skip);
    if (markdownSkip) params = params.set('markdownSkip', markdownSkip);
    return this.http.get<FileExtract>(`/api/brain/spaces/${spaceId}/files/extract`, { params });
  }

  updateFileMeta(spaceId: string, path: string, body: Partial<{ description: string; tags: string[]; linkEntities: string[]; linkChronos: string[]; linkFacts: string[]; properties: Record<string, string | number | boolean> }>): Observable<FileMeta> {
    const params = new HttpParams().set('path', path);
    return this.http.patch<FileMeta>(`/api/brain/spaces/${spaceId}/files`, body, { params });
  }

  /** Re-queue embedding for a file whose embedding failed or is only partial. */
  retryEmbedding(spaceId: string, path: string): Observable<{ queued: boolean }> {
    const params = new HttpParams().set('path', path);
    return this.http.post<{ queued: boolean }>(`/api/files/${spaceId}/retry_embedding`, {}, { params });
  }

  // ── File conflicts ────────────────────────────────────────────────────────

  listConflicts(): Observable<{ conflicts: ConflictRecord[]; truncated?: boolean; returned?: number; total?: number }> {
    return this.http.get<any>('/api/conflicts');
  }

  /**
   * How many unresolved conflicts the caller reads, every space: the route's `total` asked with `limit=0`, so no rows and no views are
   * sent, and the number stays right past the list's 2 000-row page (Q-106).
   */
  conflictCount(): Observable<number> {
    return this.http.get<{ total: number }>('/api/conflicts', { params: new HttpParams().set('limit', 0) }).pipe(map(r => r.total));
  }

  /**
   * `resolved: 'nothing-to-place'` says the record closed because there was no copy left to place (it was already gone, or the
   * move was onto itself): the operator is told so, in words, rather than being shown a vanished row.
   */
  resolveConflict(id: string, action: string = 'keep-local', opts?: { rename?: string; targetSpaceId?: string }): Observable<ConflictResolveAnswer> {
    return this.http.post<ConflictResolveAnswer>(`/api/conflicts/${id}/resolve`, { action, ...opts });
  }

  /** One conflict with what the list leaves out: its older copies, and the facts of both files where the caller holds the files right. */
  getConflict(id: string): Observable<ConflictRecord> {
    return this.http.get<ConflictRecord>(`/api/conflicts/${encodeURIComponent(id)}`);
  }

  /** A stored file's bytes as text, through the session's HttpClient (its token and its 401 handling), for the conflict line diff. */
  getFileText(spaceId: string, path: string): Observable<string> {
    return this.http.get(this.getFileDownloadUrl(spaceId, path), { responseType: 'text' });
  }

  /**
   * A failed item is the same answer a single resolve gives, with the record's id: its `code` has words on the client, its `path`
   * names the record to a reader, and `error` is the server's own sentence for a code the client has none for.
   */
  bulkResolveConflicts(ids: string[], action: string, opts?: { rename?: string; targetSpaceId?: string }): Observable<{ resolved: number; failed: BulkConflictFailure[] }> {
    return this.http.post<any>('/api/conflicts/bulk-resolve', { ids, action, ...opts });
  }
}
