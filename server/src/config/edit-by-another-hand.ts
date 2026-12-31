/**
 * An edit that another hand made to `config.json` while the server runs: which spaces it added that nobody has asked yet, and the reload it is owed.
 *
 * ## The question it answers
 *
 * "May this space be served, and has everything of that edit come into effect?" A server serves only spaces whose links are records. A start asks every
 * space for links in the form from before 5.0; a row that somebody adds to the file after that question is the one way in that no start sees.
 *
 * ## What it prevents
 *
 * - **A space that is served before it was asked.** Any call that reads the file puts the new row into the config, at any moment. The id stands here
 *   from that same turn, and while it does the write gate refuses the space (`spaces/space-write-gate.ts`) and its row carries no mark
 *   (`completeLinkage`), so no link of it is read either. The row itself stays in the config: its id is taken, and a removal finds it.
 * - **An edit without its effect.** A write that reads the file first (`mutateConfig`) takes an edit in and records the file as known, so the watcher
 *   finds nothing to reload: the new space would never be initialised and a changed schedule never armed. Such a call owes the edit a reload.
 * - **A reload that causes the next one.** A reload reads the file through the same function; its own first read is no debt.
 *
 * ## Two things, not one
 *
 * **Closing** begins with the start's question about every space ({@link closedFromNowOn}), which is before anything watches the file. **Watching**
 * ({@link reloadsBegin}) is what can run a reload; an edit that a read took in before that is owed one, which is asked for as the watching begins.
 *
 * In memory only: a start asks every space, so what a restart forgets it also does. A process that neither asked nor watched (a script, a test that
 * loads the config alone) closes no space and owes no reload. One that has stopped watching is shutting down: it still closes, and reloads no more.
 *
 * It knows neither spaces nor the database, so the loader can import it; who asks a space is `askSpacesNotAsked` (`spaces/lifecycle.ts`).
 */
import type { Config } from './types.js';
import { log, peerList } from '../util/log.js';
import { keyedLock } from '../util/keyed-lock.js';
import { backgroundSettledWithin, holdInBackground, trackInBackground } from '../util/background-work.js';

// ── The spaces nobody has asked yet ─────────────────────────────────────────

const notAsked = new Set<string>();

/** Is `id` closed because nobody has asked it for links from before 5.0? */
export const spaceNotAskedYet = (id: string): boolean => notAsked.has(id);

/** Every such id, in the order they came in. A copy. */
export const spacesNotAskedYet = (): string[] => [...notAsked];

/** Close `id` until it was asked. */
export function closeUntilAsked(id: string): void { notAsked.add(id); }

/** `id` was asked and holds nothing old, or no space has it any more: it is closed no longer. */
export function closedNoLonger(id: string): void { notAsked.delete(id); }

/** A rename was committed: what was true of the old id is true of the new one, and the old one is free. */
export function closedUnderNewId(oldId: string, newId: string): void {
  if (notAsked.delete(oldId)) notAsked.add(newId);
  else notAsked.delete(newId);
}

/** Take the mark off every row of a space that nobody has asked, whoever wrote it there. Run on every config object the loader takes in or writes out. */
export function unmarkSpacesNotAsked(config: Config): void {
  if (notAsked.size === 0) return;
  for (const space of config.spaces) if (notAsked.has(space.id)) delete space.completeLinkage;
}

/**
 * The loader read `read` from the file and is about to put it in place of `held`. `foreign`: another hand wrote that version. The spaces it adds are
 * closed, and it is owed a reload unless this is a reload's own read. A space that was served keeps the mark that this process holds: an edit that
 * lost it says nothing about the links.
 */
export function takeInFile(read: Config, held: Config | null, foreign: boolean): void {
  const isTheReloads = ownReadDue;
  ownReadDue = false;
  if (!held || !closing) return;
  const marked = new Map(held.spaces.map(s => [s.id, s.completeLinkage === true]));
  for (const space of read.spaces) if (marked.get(space.id) === true) space.completeLinkage = true;
  if (!foreign) return;
  const added = read.spaces.map(s => s.id).filter(id => !marked.has(id) && !notAsked.has(id));
  for (const id of added) notAsked.add(id);
  if (added.length > 0) log.info(`config.json lists new space(s) ${peerList(added, ', ')}; they take no writes until they were asked for links from before 5.0`);
  if (!isTheReloads) askForReload();
}

// ── The reloads ─────────────────────────────────────────────────────────────

/** The reloads, one at a time in the order they were asked for: a reload never starts over one still running. One key, because there is one file. */
const reloadLock = keyedLock();
const RELOAD_KEY = 'config.json reload';
/** How long a reload waits for the background write of the file. That write gives up by itself; this is for one that hangs on a stuck mount. */
const FLUSH_WAIT_MS = 30_000;

/** The reload that the watcher runs, which reports its own failure; `null` while nobody watches the file. */
let watcher: (() => Promise<void>) | null = null;
/** A space that another hand adds is closed from here on; never unset. */
let closing = false;
/** A reload was asked for while no watcher stood. */
let owed = false;
/** Reloads asked for that have not begun to read the file: the next edit is theirs as well. */
let toBegin = 0;
/** A reload has begun, and the next read of the file is its own. */
let ownReadDue = false;

/** A space that another hand adds is closed from now on: a start says so before its question about every space, which would not meet the new one. */
export function closedFromNowOn(): void { closing = true; }

/** The file is watched from now on: the watcher's reloads, and those that an edit is owed, run `reload`. One that is owed already is asked for now. */
export function reloadsBegin(reload: () => Promise<void>): void {
  watcher = reload;
  closedFromNowOn();
  if (!owed) return;
  owed = false;
  askForReload();
}

/** The watching stopped: no reload begins for it any more, one that was asked for and has not begun included. */
export function reloadsEnd(): void { watcher = null; owed = false; }

/** Run `reload` with its own first read of the file marked as such. */
async function begun<T>(reload: () => Promise<T>): Promise<T> {
  ownReadDue = true;
  try { return await reload(); } finally { ownReadDue = false; }
}

/**
 * Run a reload of config.json under the one reload lock, so the watcher's reloads and `POST /api/admin/reload-config`
 * never overlap, held as `config-reload` background work, so the scheduling close and a test wait for both kinds there.
 */
export function runConfigReload<T>(reload: () => Promise<T>): Promise<T> {
  toBegin++;
  return trackInBackground('config-reload', null, reloadLock.run(RELOAD_KEY, () => { toBegin--; return begun(reload); }));
}

/**
 * Ask for a reload that nobody awaits: the watcher found the file changed, or a write of the server took an edit in. One that has not begun yet covers
 * it. While nobody watches the file it is remembered, for a watching that begins.
 */
export function askForReload(): void {
  if (!watcher) { owed = true; return; }
  if (toBegin > 0) return;
  toBegin++;
  // Queued on the lock in this turn, as the reload door's are. The lock never lets one reload's failure stop the next; the failure is handled inside.
  holdInBackground('config-reload', null, reloadLock.run(RELOAD_KEY, watchedReload));
}

async function watchedReload(): Promise<void> {
  // A reload reads the file, so a change that waits in memory for its background write would be lost with it. Its failure was said at its own site.
  try { await backgroundSettledWithin({ kind: 'config-flush' }, FLUSH_WAIT_MS); } finally { toBegin--; }
  if (watcher) await begun(watcher);
}
