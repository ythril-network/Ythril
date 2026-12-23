import { Injectable, inject, signal } from '@angular/core';
import { Subject, type Subscription } from 'rxjs';
import { editedIds, idsOf, takenBack } from '../../core/edited-links';
import { splitWriteWarnings } from '../../core/write-warnings';
import { FilesApi } from '../../core/files-api.service';
import { httpErrorReason } from '../../core/http-error';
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
 * surfaces on a later reload, by which time nobody connects the two. The links are the exception: the
 * answer carries none, so the ones sent, or loaded where none were sent, are kept beside it without those its warnings
 * say were not linked (`save`).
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
  /**
   * A write succeeded — the page toasts and reloads the listing, both of which are its business. False when another file was opened
   * meanwhile: that one's edit face stays open.
   */
  readonly saved = new Subject<boolean>();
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

  /**
   * Re-seed from the record as loaded, discarding edits. Used by both cancel and opening the edit face. A refresh under way is
   * dropped: its answer would replace what is typed from here on.
   */
  reseed(): void {
    this.refreshing?.unsubscribe();
    this.seed(this.selectedMeta());
    this.error.set(this.unread?.reason ?? null);
  }

  /** Set while the open file's record is not known: `reason` is why the read failed, or null while it is still under way. */
  private unread: { reason: string | null } | null = null;
  /** The file the form is about, and the read under way for it: an answer about a file that was left must not fill this one's form. */
  private openFile = '';
  private loading?: Subscription;
  private refreshing?: Subscription;
  /** The first read of the open file is under way: the form is not filled yet, so it takes no typing and no Save. */
  readonly reading = signal(false);
  /** The link lists a save sent and no answer has come for: the server may hold them or not (`editedIds`). */
  private readonly unanswered = new Set<'linkEntities' | 'linkFacts' | 'linkChronos'>();

  /**
   * Load the record for one file.
   *
   * A missing record is NOT an error: it is answered as `null` and means no description or links yet, so the model is seeded
   * empty and the error stays clear. A read that FAILED says nothing about the file: its reason is shown, and `save` sends
   * nothing, because an empty form saved over a record nobody saw would replace its description and detach its links (Q-1065).
   */
  load(spaceId: string, path: string): void {
    this.loading?.unsubscribe();
    this.refreshing?.unsubscribe();
    this.openFile = `${spaceId}/${path}`;
    this.unread = { reason: null };
    this.reading.set(true);
    this.selectedMeta.set(null);
    this.error.set(null);
    this.loading = this.filesApi.getFileMeta(spaceId, path).subscribe({
      next: (fm) => this.known(fm),
      error: (e) => {
        this.reading.set(false);
        this.unread = { reason: httpErrorReason(e) };
        this.seed(null);
        this.error.set(this.unread.reason);
      },
    });
  }

  /**
   * Read the open file's record again, for what a finished job wrote. The page asks only while nothing is being edited, and
   * `reseed` drops one that is under way when the edit face opens. A failed one takes nothing away: what was read still stands,
   * and the next refresh asks again. A file whose first read failed is loaded afresh.
   */
  refresh(spaceId: string, path: string): void {
    if (this.reading()) return;
    if (this.unread) { this.load(spaceId, path); return; }
    this.refreshing?.unsubscribe();
    this.refreshing = this.filesApi.getFileMeta(spaceId, path).subscribe({ next: (fm) => this.known(fm), error: () => undefined });
  }

  /** A read or a save was answered: what the server holds is known, and the form shows it. */
  private known(fm: FileMeta | null): void {
    this.unread = null;
    this.reading.set(false);
    this.unanswered.clear();
    this.selectedMeta.set(fm);
    this.seed(fm);
  }

  /** `editedIds` for one list of the open file, noted as unanswered while it is on its way. */
  private listToSend(field: 'linkEntities' | 'linkFacts' | 'linkChronos', now: string[]): string[] | undefined {
    const ids = editedIds(now, this.selectedMeta()?.[field], this.unanswered.has(field));
    if (ids) this.unanswered.add(field);
    return ids;
  }

  /**
   * Persist the edited model. Re-seeds from the RESPONSE on success — see the class note — and keeps the links it was sent
   * or loaded with where the answer names none, which is today's answer. A link list goes out only when it was edited (`editedIds`).
   */
  save(spaceId: string, path: string): void {
    if (this.unread) { this.error.set(this.unread.reason); return; }
    this.saving.set(true);
    this.error.set(null);
    const was = this.selectedMeta(), savedFile = this.openFile;
    const linkEntities = this.listToSend('linkEntities', idsOf(this.model.linkEntities));
    const linkFacts = this.listToSend('linkFacts', this.model.linkFacts);
    const linkChronos = this.listToSend('linkChronos', this.model.linkChronos);
    this.filesApi.updateFileMeta(spaceId, path, {
      description: this.model.description.trim(),
      tags: this.model.tags,
      ...(linkEntities ? { linkEntities } : {}),
      ...(linkFacts ? { linkFacts } : {}),
      ...(linkChronos ? { linkChronos } : {}),
    }).subscribe({
      next: (answered) => {
        const stillOpen = this.openFile === savedFile;
        if (stillOpen) {
          const { record: answer, warnings } = splitWriteWarnings(answered);
          const gone = takenBack(warnings);
          // A read asked for before this answer may hold what stood there before the save.
          this.loading?.unsubscribe();
          this.refreshing?.unsubscribe();
          this.known({
            ...answer,
            linkEntities: (answer.linkEntities ?? linkEntities ?? was?.linkEntities)?.filter(id => !gone.has(id)),
            linkFacts: answer.linkFacts ?? linkFacts ?? was?.linkFacts,
            linkChronos: answer.linkChronos ?? linkChronos ?? was?.linkChronos,
          });
        }
        this.saving.set(false);
        this.saved.next(stillOpen);
      },
      error: (e) => {
        // The model is left as typed. Losing an edit to a failed request is the one outcome that cannot be
        // undone by trying again.
        if (this.openFile === savedFile) this.error.set(httpErrorReason(e));
        this.saving.set(false);
        this.failed.next('save');
      },
    });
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
