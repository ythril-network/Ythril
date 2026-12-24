import { Injectable, inject, signal } from '@angular/core';
import { Subject, type Subscription } from 'rxjs';
import { FilesApi } from '../../core/files-api.service';
import { httpErrorReason } from '../../core/http-error';
import { splitWriteWarnings, withSavedLinks } from '../../core/write-warnings';
import type { FileMeta } from '../../core/api.types';
// The model type lives with the EDITOR that binds to it, not here: a second declaration of one shape is
// how the comma-joined `linkEntities` would end up an array on one side and a string on the other.
import type { FileMetaModel } from './file-meta-editor.component';

/** Which write failed, so the page can pick the wording. The MESSAGE is never this store's business. */
export type MetaFailure = 'save' | 'requeue';

/**
 * A file's metadata record: the three requests, the edit model, and the rules that connect them.
 *
 * `G-3`'s tenth cut, and the last of the four `filesApi` groups the page shell owned.
 *
 * ## The edit model stays a PLAIN OBJECT
 *
 * Everything else here is a signal. This is not, and it is the one piece of state on the page that a
 * signal-based rewrite would silently change the semantics of — which is why a characterization case has
 * stood over it since the fifth cut. It is re-seeded wholesale on open, on cancel and after a save, and the
 * form binds into its fields with `ngModel`; a signal would make each of those a set() and change when the
 * template sees a half-updated model.
 *
 * `tags`, `linkFacts` and `linkChronos` are arrays and `linkEntities` is a comma-joined STRING, because its
 * control is free text. A rewrite that made all four the same shape breaks the round trip in one direction
 * only, and only for entity references.
 *
 * ## What this store deliberately does NOT do
 *
 * **It does not prime the picker.** `seed()` publishes the model it built and the page primes the entity,
 * memory and chrono chip labels from it — the picker is a `ViewChild`, and a store reaching for one would
 * couple this file to the template's shape.
 *
 * **It does not toast, and it does not reload the directory.** Both are the page's: the wording is the
 * page's (this file holds no translations, same rule as the listing store) and the directory belongs to the
 * listing store. What this publishes is that a write SUCCEEDED, which is the fact both of those follow from.
 *
 * ## The rule that is easy to get almost right
 *
 * A successful save re-seeds from the RESPONSE, never from what was typed. The server normalises — it may
 * drop an id it cannot resolve, or return the description it actually stored — so re-seeding from the model
 * that was just sent shows the user what they asked for instead of what exists, and the difference only
 * surfaces on a later reload, by which time nobody connects the two.
 */
@Injectable()
export class FileMetaStore {
  private readonly filesApi = inject(FilesApi);

  /** The loaded record, or `null` when the file has none yet — which is not an error. */
  readonly selectedMeta = signal<FileMeta | null>(null);
  readonly saving = signal(false);
  readonly error = signal<string | null>(null);

  /** The path whose embedding is being re-queued, or `''`. One at a time, by path, so one row greys out. */
  readonly requeueingPath = signal('');

  /** The form model. Replaced wholesale rather than mutated — see the class note. */
  model: FileMetaModel = { description: '', tags: [], linkEntities: '', linkFacts: [], linkChronos: [] };

  /** A fresh model was seeded. The page primes the picker's chip labels from it. */
  readonly seeded = new Subject<FileMetaModel>();
  /** A write succeeded — the page toasts and reloads the listing, both of which are its business. */
  readonly saved = new Subject<void>();
  readonly requeued = new Subject<void>();
  /** A write failed. The page owns the wording; this says only which one. */
  readonly failed = new Subject<MetaFailure>();

  /** Copy a record into the form model, or clear it when there is none. */
  seed(fm: FileMeta | null): void {
    this.model = {
      description: fm?.description ?? '',
      tags: [...(fm?.tags ?? [])],
      linkEntities: (fm?.linkEntities ?? []).join(', '),
      linkFacts: [...(fm?.linkFacts ?? [])],
      linkChronos: [...(fm?.linkChronos ?? [])],
    };
    // Copied, not referenced: editing the form must not reach back into the loaded record, or cancelling
    // would restore the edits it is supposed to discard.
    this.seeded.next(this.model);
  }

  /** Re-seed from the record as loaded, discarding edits. Used by both cancel and opening the edit face. */
  reseed(): void {
    this.seed(this.selectedMeta());
    this.error.set(this.at?.unread ?? null);
  }

  /** The file the form is about, by where its details are read, new with every `load`. `unread`: why the first read failed, or null. */
  private at: { spaceId: string; path: string; unread: string | null } | null = null;
  private loading?: Subscription;
  /** The page asked for a refresh while a read was under way: that read may still answer with what stood there before. */
  private askedMeanwhile = false;
  /** The first read of the open file is under way: the form does not hold its details yet, so it cannot be saved. */
  readonly reading = signal(false);

  /**
   * Load the record for one file.
   *
   * A missing record is NOT an error: it means no description or links yet, so the model is seeded empty and
   * the error stays clear. Reporting it would put a red message on every file nobody has annotated.
   *
   * A read that FAILED says nothing about the file, so its reason is shown and `save` sends nothing: an empty form saved over a record
   * nobody saw detaches all its links (Q-1140).
   */
  load(spaceId: string, path: string): void {
    this.loading?.unsubscribe();
    this.askedMeanwhile = false;
    this.error.set(null);
    this.selectedMeta.set(null);
    this.reading.set(true);
    const at = this.at = { spaceId, path, unread: null as string | null };
    this.loading = this.filesApi.getFileMeta(spaceId, path).subscribe({
      next: (fm) => { this.reading.set(false); this.selectedMeta.set(fm); this.seed(fm); this.readEnded(); },
      error: (e) => {
        this.reading.set(false);
        at.unread = httpErrorReason(e);
        this.seed(null);
        this.error.set(at.unread);
        this.readEnded();
      },
    });
  }

  /**
   * Read the open file again, for what a finished job wrote: the file the form is about, not the one of its name in the folder on screen.
   * When that fails, the form keeps what it holds. A read still under way is waited for: ended by every tick of the page, one slower than
   * the ticks would never answer. One more follows it, because the tick that found it under way may have been the last.
   */
  refresh(): void {
    const at = this.at;
    if (!at) return;
    if (this.loading?.closed === false) { this.askedMeanwhile = true; return; }
    if (at.unread !== null) { this.load(at.spaceId, at.path); return; }
    this.loading = this.filesApi.getFileMeta(at.spaceId, at.path).subscribe({
      next: (fm) => { this.error.set(null); this.selectedMeta.set(fm); this.seed(fm); this.readEnded(); },
      error: () => this.readEnded(),
    });
  }

  /** A read was answered or failed: the one asked for meanwhile goes out. */
  private readEnded(): void {
    this.loading = undefined;
    if (!this.askedMeanwhile) return;
    this.askedMeanwhile = false;
    this.refresh();
  }

  /**
   * Persist the edited model. Re-seeds from the RESPONSE on success — see the class note — with the links as the save left them, which
   * the response does not name. It goes to the file the details were read from: the page works its path out from the folder on screen,
   * and that can hold another file of the same name by now.
   */
  save(spaceId: string, path: string): void {
    const at = this.at;
    if (this.reading()) return;
    if (at && at.unread !== null) { this.error.set(at.unread); return; }
    this.saving.set(true);
    this.error.set(null);
    const links = {
      // Blanks dropped: a trailing comma would otherwise post an empty id.
      linkEntities: this.model.linkEntities.split(',').map(s => s.trim()).filter(Boolean),
      linkFacts: [...this.model.linkFacts],
      linkChronos: [...this.model.linkChronos],
    };
    this.filesApi.updateFileMeta(at?.spaceId ?? spaceId, at?.path ?? path, {
      description: this.model.description.trim(),
      tags: this.model.tags,
      ...links,
    }).subscribe({
      next: (answer) => {
        // Another file was opened meanwhile: its form must not be filled with this one's details.
        if (this.at === at) {
          // A read asked for before this answer may hold what stood there before the save, or what a job wrote after it: asked anew.
          const askAgain = this.loading?.closed === false;
          this.loading?.unsubscribe();
          this.loading = undefined;
          this.askedMeanwhile = false;
          const { record, warnings } = splitWriteWarnings(answer);
          const fm = withSavedLinks(record, null, links, warnings);
          this.selectedMeta.set(fm);
          this.seed(fm);
          if (askAgain) this.refresh();
        } else this.loadIfReopened(at);
        this.saving.set(false);
        this.saved.next();
      },
      error: (e) => {
        // The model is left as typed. Losing an edit to a failed request is the one outcome that cannot be
        // undone by trying again.
        if (this.at !== at) this.loadIfReopened(at);
        this.error.set(httpErrorReason(e));
        this.saving.set(false);
        this.failed.next('save');
      },
    });
  }

  /**
   * A save of an earlier opening is over. When the same file is open again, what that opening read may be older than the save, and no
   * Save may send it: it is read anew. A save that failed on the way back may have been stored too.
   */
  private loadIfReopened(saved: { spaceId: string; path: string } | null): void {
    if (saved && this.at?.spaceId === saved.spaceId && this.at.path === saved.path) this.load(saved.spaceId, saved.path);
  }

  /** Re-queue embedding for one file. Same request from the row and from the pane, so one method. */
  requeue(spaceId: string, path: string): void {
    this.requeueingPath.set(path);
    this.filesApi.retryEmbedding(spaceId, path).subscribe({
      next: () => { this.requeueingPath.set(''); this.requeued.next(); },
      error: (e) => {
        this.requeueingPath.set('');
        this.error.set(httpErrorReason(e));
        this.failed.next('requeue');
      },
    });
  }
}
