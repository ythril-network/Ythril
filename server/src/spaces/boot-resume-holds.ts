/**
 * Which spaces does the start's resume of space acts owe work to, and is each of them still waiting for its turn in the walk?
 *
 * ## What it prevents
 *
 * **A wait that answers before the work exists.** The resume walks its due spaces one after another, each after awaits, and the runner makes a
 * space's own background entry only when the walk reaches that space's act. A test or a reader that waits for a space right after the start would
 * find nothing running for it and answer early. Every due space is held here, in the resume's own turn, as work of kind `boot-resume` under its
 * space key, and released when its walk has ended (a failure included) or the whole walk has.
 */
import { holdInBackground } from '../util/background-work.js';

export interface BootResumeHolds {
  /** The entries' ids by the space they act on, in the order the spaces first appear. */
  readonly bySpace: ReadonlyMap<string, readonly string[]>;
  /** The walk of `spaceId` has ended: its hold leaves. */
  reached(spaceId: string): void;
  /** The whole walk has ended: every hold still standing leaves. */
  end(): void;
}

/** Group `entries` by space and hold each space as the boot's work, in the caller's turn. */
export function holdBootResume(entries: readonly { id: string; localId: string }[]): BootResumeHolds {
  const bySpace = new Map<string, string[]>();
  const releases = new Map<string, () => void>();
  for (const { id, localId } of entries) {
    const ids = bySpace.get(localId);
    if (ids) { ids.push(id); continue; }
    bySpace.set(localId, [id]);
    holdInBackground('boot-resume', localId, new Promise<void>(resolve => { releases.set(localId, resolve); }));
  }
  return {
    bySpace,
    reached: (spaceId) => { releases.get(spaceId)?.(); },
    end: () => { for (const release of releases.values()) release(); },
  };
}
