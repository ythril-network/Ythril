import type { TranslocoService } from '@jsverse/transloco';
import { httpErrorReason } from '../../core/http-error';
import { namedMessage } from '../../core/named-message';
import { answerCode, refusalText } from '../../core/refusal-text';
import type { ToastService } from '../../core/toast.service';
import { baseName } from './file-format';
import { FILE_REFUSAL_PREFIX, FILE_REFUSALS_WITH_REMEDY, listingFailureKey, type FileListingStore } from './file-listing.store';
import type { FileMetaStore } from './file-meta.store';

/**
 * Says each failed write of the Files page in a message that begins with the name of its file or folder (Q-1159). The stores publish the
 * failures and hold no words.
 *
 * Not ended with the page: a write that fails after the page was left has only this message to say so. The stores end with it anyway.
 * `formIsOpen`: the edit form is on screen. It shows why a save failed by itself, so a message as well would say it twice.
 */
export function sayFailedFileActs(
  listing: Pick<FileListingStore, 'mutationFailed'>, meta: Pick<FileMetaStore, 'requeueFailed' | 'saveFailed'>,
  toast: ToastService, words: TranslocoService, formIsOpen: () => boolean,
): void {
  listing.mutationFailed.subscribe(failure => {
    // The server's answer says WHY (`path_blocked`, `destination_exists`, ...): its code has words, and an answer without one still says the
    // server's own sentence before the generic line. A refusal that tells the operator what to do stays until dismissed.
    const remedy = FILE_REFUSALS_WITH_REMEDY.has(answerCode(failure.error));
    const reason = refusalText(words, failure.error, listingFailureKey(failure), FILE_REFUSAL_PREFIX);
    toast.error(namedMessage(baseName(failure.path), reason), remedy ? 0 : undefined);
  });
  // A failed requeue has no form to show its reason in.
  meta.requeueFailed.subscribe(({ path, error }) => {
    toast.error(namedMessage(baseName(path), `${words.translate('files.detail.retryFailed')} ${httpErrorReason(error)}`.trim()));
  });
  meta.saveFailed.subscribe(({ path, error, stillOpen }) => {
    if (!stillOpen || !formIsOpen()) toast.error(namedMessage(baseName(path), refusalText(words, error, 'refusal.failed.save')));
  });
}
