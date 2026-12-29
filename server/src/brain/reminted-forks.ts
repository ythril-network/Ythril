/**
 * The unresolved versions a re-mint moved, by id, and the embed work that is owed for them once it is stored.
 *
 * `remintForks` (`brain/forks.ts`) gives a version a new id, because its subject has a new one or because its body changed. A merge, a relabel, a file move
 * and a fork resolve each run it, inside their transaction. Afterwards all of them owe the same: the jobs of the ids that are gone, and a vector under
 * the ids the versions have now.
 */
import { retireEmbedJobs, enqueueWriteEmbedJobs, EMBED_PRIORITY } from './embed-queue.js';
import type { BrainEmbedRecordType } from '../config/types.js';
import { log, peerText } from '../util/log.js';

/** Forks that were re-minted, by id: the ones that are gone (one whose body was held already included) and the ones they have now. */
export interface ForkIds { readonly gone: readonly string[]; readonly now: readonly string[] }
export const NO_FORK_IDS: ForkIds = Object.freeze({ gone: [], now: [] });

/** What `remintForks` did to the forks it was asked for, by id. */
export const forkIdsOf = ({ reminted, alreadyHeld }: {
  readonly reminted: ReadonlyArray<{ from: string; to: string }>; readonly alreadyHeld: readonly string[];
}): ForkIds => ({ gone: [...reminted.map(r => r.from), ...alreadyHeld], now: reminted.map(r => r.to) });

/** Several of them as one, in the order they happened. */
export const allForkIds = (parts: readonly ForkIds[]): ForkIds => ({ gone: parts.flatMap(p => p.gone), now: parts.flatMap(p => p.now) });

/**
 * The embed work of re-minted forks, once their transaction has COMMITTED: the job under an id that is gone is retired (one that failed for good is
 * claimed by nobody, so it would outlive its row), and the fork is queued under the id it has now, because the text it is found by names its ends and
 * because a job still waiting under the old id was the only word that it has no vector. An id that was only passed through is queued for nobody.
 * Every caller of `remintForks` runs it, itself or through `settleRekeyedEmbeds`. Never thrown: the re-mint is stored.
 */
export async function settleRemintedForks(spaceId: string, kind: BrainEmbedRecordType, { gone, now }: ForkIds): Promise<void> {
  if (gone.length === 0) return;
  try { await retireEmbedJobs(spaceId, kind, gone); } catch (err) {
    log.warn(`forks: ${gone.length} re-minted ${kind} fork(s) in '${peerText(spaceId)}' kept the embed jobs of their old ids: ${peerText(err)}`);
  }
  const left = new Set(gone);
  const stored = now.filter(id => !left.has(id));
  if (stored.length > 0) await enqueueWriteEmbedJobs(spaceId, stored.map(recordId => ({ recordType: kind, recordId })), { priority: EMBED_PRIORITY.background });
}
