/**
 * Open versions of a chrono entry that became a second copy of what stands beside them, because dates were turned: they are removed, and they take no
 * place where an entry has as many as it may have (Q-631).
 *
 * ## Where they come from
 *
 * The id of an open version is made from its text, so one that was set aside before 7.0 keeps the text it was sent with, `25 Dec 2026`. The entries
 * themselves are turned. When two members that had not met since then compare their entries, the copy that loses is set aside as `2026-12-25`, under
 * another id, beside the old one; and the copy that wins can be the one that the old open version holds.
 *
 * ## What it prevents
 *
 * - A person asked to choose between two versions that say the same, one of which nobody wrote.
 * - Two members that keep two entries for good. Where an entry has as many open versions as it may have, a copy that would be set aside is refused, and
 *   the copy that would become the entry with it. A member that counts a second text of one content there refuses what another one takes.
 *
 * ## The rule, and why members agree on it
 *
 * What a version says is the id it would have with its dates in the standard form ({@link saidBy}).
 *
 * - **Of several open versions that say the same, the one with the lowest id stays.** The answer is the same in whichever order they arrive, and
 *   the one that stays is offered to the others like any row.
 * - **An open version in a text from before 7.0 goes when its entry says the same at the same version.** Only such a text. An open version in the
 *   standard form that says what the entry says is an ordinary state: the sender's entry has moved on, and the newer version of it is on its way.
 *   That one goes only where its place is needed: where the open versions say more than the entry may have beside it.
 * - **Places are counted by content**, here and in the plan of a page that can pass the limit ({@link placesByContent}): what the entry or another
 *   version says takes none. So for the time of a page an entry can have more rows than places. It keeps one content more than ten when it has moved on
 *   from one that is open beside it, because nothing else says that one here any more; and what is open already is not refused. One more stays where a
 *   newer entry overtakes the copy that a content was set aside for, and none beyond that one ({@link MOST_CONTENTS}).
 *
 * Removed after a page that set a copy aside or brought an open version, and never by the pass over the stored dates: what was open before the upgrade
 * stays open until somebody decides, and a member whose entry has moved on meanwhile would keep what another one removed.
 *
 * No tombstone: nothing goes that is not still said here, and each member does it for itself. A redacted version is left alone and takes its place,
 * because a member that still holds its full text would bring it back.
 *
 * ## Two pages at one moment
 *
 * What still says a content is the entry or another open version, and a second page may be about to replace that entry, relying on the very version
 * that is removed here. The content would be stored nowhere. So the pages of a space that set copies aside or bring versions take turns
 * ({@link inTurnOfVersions}), each until it has removed what is repeated.
 *
 * **The turn comes before the plan.** People settle, change and delete entries without one, and a page can wait for seconds. A plan made before would
 * open again what somebody had just settled, and bring back an entry that somebody had just deleted. A page that had written a part of it and then waited
 * too long would leave out for good what it still had to set aside. So a page asks first whether it has anything to set aside, waits, and only then
 * plans, from what stands here by that time.
 */
import { col, asFilter } from '../db/mongo.js';
import { readRowsById } from '../db/read-by-id.js';
import { spaceCollection } from '../db/space-collection.js';
import { waitForShared } from '../db/write-bound.js';
import { StoreTimeout } from '../db/write-timeout.js';
import { contentOf } from '../brain/stated-dates.js';
import { keyedLock } from '../util/keyed-lock.js';
import { bodyProjectionOf } from './authored-content.js';
import { forkIdFor, MAX_FORKS_PER_RECORD, type ArrivalDoc, type ArrivalVerdict, type PlacesByContent } from './upsert-plan.js';

type Row = Record<string, unknown> & ArrivalDoc;
const READ: Readonly<Record<string, 1>> = bodyProjectionOf('chrono');
/** The most contents an entry has open: each it may have, one it moved on from, and one set aside for a copy that a newer entry then overtook. */
const MOST_CONTENTS = MAX_FORKS_PER_RECORD + 2;
/** The most open versions an entry has for the time of one page: beside each content a second copy of what it says. */
const MOST_VERSIONS = MOST_CONTENTS + MOST_CONTENTS;

const turns = keyedLock();

/**
 * Run `act`, which has the turn of the space from its call of `takeTurn` until it ends: no other page sets copies aside, replaces an entry by an arriving
 * copy or removes repeated versions meanwhile. It may call it again, and waits for nobody while it does not. Never nested.
 *
 * The wait takes only a part of the time the caller has (`waitForShared`): behind a slow page it would be answered after its sender has given up. Then
 * `takeTurn` fails as a store that is too slow does, which a sender repeats.
 */
export async function inTurnOfVersions<T>(spaceId: string, act: (takeTurn: () => Promise<void>) => Promise<T>): Promise<T> {
  let end!: () => void;
  const ended = new Promise<void>(resolve => { end = resolve; });
  let begun: Promise<void> | undefined;
  const takeTurn = async (): Promise<void> => {
    begun ??= new Promise<void>(begin => { void turns.run(spaceId, () => { begin(); return ended; }); });
    const { finished } = await waitForShared(`the turn of versions in ${spaceId}`, begun);
    if (!finished) throw new StoreTimeout('the turn of a page that sets versions of chrono entries aside');
  };
  // A turn that comes after its page gave up is over at once.
  try { return await act(takeTurn); } finally { end(); }
}

/** What a row says that can be compared with nothing: no other row says it. */
const itsOwn = (id: string): string => `only ${id}`;

/**
 * What a row says, an entry at its version and an open version at the one it was made at: the id an open version has that says it with its dates in the
 * standard form. A redacted row, whose text is gone, says something of its own.
 */
function saidBy(row: ArrivalDoc): string {
  const at = row.forkOf === undefined ? row.seq : row.forkAt;
  if (typeof at !== 'number' || row.contentRedacted === true) return itsOwn(row._id);
  return forkIdFor(row.forkOf ?? row._id, at, contentOf('chrono', row as Row).text);
}

const chrono = (spaceId: string) => col<Row>(spaceCollection(spaceId, 'chrono'));

/** The open versions of the entries `ids`. */
const versionsOf = (spaceId: string, ids: readonly string[]): Promise<Row[]> =>
  chrono(spaceId).find(asFilter<Row>({ forkOf: { $in: ids } }), { projection: READ }).limit(ids.length * MOST_VERSIONS).toArray();

/** The entries `ids` themselves. */
const entriesOf = (spaceId: string, ids: readonly string[]): Promise<Row[]> => readRowsById<Row>(spaceCollection(spaceId, 'chrono'), ids, READ);

/**
 * The places of the entries that the page `docs` can bring past the most open versions an entry may have; `siblings` is how many each has now.
 * `undefined` when it can bring none there, which is nearly every page and costs no read.
 */
export async function placesByContent(spaceId: string, docs: readonly ArrivalDoc[], siblings: ReadonlyMap<string, number>): Promise<PlacesByContent | undefined> {
  const most = new Map(siblings);
  for (const { _id, forkOf = _id } of docs) most.set(forkOf, (most.get(forkOf) ?? 0) + 1);
  const ids = [...most].flatMap(([id, n]) => (n > MAX_FORKS_PER_RECORD ? [id] : []));
  if (ids.length === 0) return undefined;

  /** What each entry says, and what each of its open versions says, by the id of the version. */
  const entries = new Map<string, string>();
  const versions = new Map(ids.map(id => [id, new Map<string, string>()]));
  const hold = (row: ArrivalDoc): void => {
    if (row.forkOf !== undefined) versions.get(row.forkOf)?.set(row._id, saidBy(row));
    else if (versions.has(row._id)) entries.set(row._id, saidBy(row));
  };
  for (const row of [...await entriesOf(spaceId, ids), ...await versionsOf(spaceId, ids)]) hold(row);
  return {
    hold,
    free: (fork, entryAfter) => {
      const held = versions.get(fork.forkOf!);
      if (held === undefined || held.size >= MOST_VERSIONS) return false;
      const contents = new Set(held.values());
      const says = saidBy(fork);
      const next = entryAfter && saidBy(entryAfter);
      // A copy that becomes the entry and is open already gives up its place to the content it sets aside. Overtaken by a newer entry it never becomes the
      // entry and keeps its place: so only while there is one to spare.
      if (contents.has(says) || (next !== undefined && contents.has(next) && contents.size < MOST_CONTENTS)) return true;
      const byEntry = next ?? entries.get(fork.forkOf!);
      return [...contents, says].filter(content => content !== byEntry).length <= MAX_FORKS_PER_RECORD;
    },
  };
}

/**
 * The entries whose open versions a page may leave with one content twice: those it brings a version of or sets a copy of aside. By the verdicts and not
 * by what landed, so that a page sent again after a failure asks again; and by a copy that came with a newer one of its entry, because it can have left
 * the content it won against as an open version, whatever its verdict is now.
 *
 * Not one that replaced its entry alone, sent again: it reads like any copy that is here already, and asking for those would cost every page a read. What
 * a failure left twice there goes with the next page that brings or makes a version of the entry, or when somebody settles one of the two.
 */
export function entriesTouched(docs: ReadonlyArray<ArrivalDoc | undefined>, verdicts: readonly ArrivalVerdict[]): string[] {
  const copies = new Map<string, number>();
  for (const doc of docs) if (doc !== undefined) copies.set(doc._id, (copies.get(doc._id) ?? 0) + 1);
  return [...new Set(docs.flatMap((doc, i) => {
    if (doc === undefined) return [];
    return doc.forkOf ?? (verdicts[i] === 'forked' || copies.get(doc._id)! > 1 ? doc._id : []);
  }))];
}

/** Remove what is said twice under the entries `ids`, by the rule above. */
export async function dropRepeatedVersions(spaceId: string, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  const versions = (await versionsOf(spaceId, ids)).map(v => ({ id: v._id, of: v.forkOf!, says: saidBy(v) })).sort((a, b) => (a.id < b.id ? -1 : 1));
  const contents = new Map(ids.map(id => [id, new Set<string>()]));
  for (const { of, says } of versions) contents.get(of)?.add(says);
  const tooMany = (entry: string): boolean => (contents.get(entry)?.size ?? 0) > MAX_FORKS_PER_RECORD;
  if (versions.every(({ id, of, says }) => (says === id || says === itsOwn(id)) && !tooMany(of))) return;

  const byEntry = new Set((await entriesOf(spaceId, ids)).map(saidBy));
  const kept = new Set<string>();
  const repeated = versions.filter(({ id, of, says }) => {
    if (kept.has(says) || (byEntry.has(says) && (says !== id || tooMany(of)))) return true;
    kept.add(says);
    return false;
  });
  if (repeated.length > 0) await chrono(spaceId).deleteMany(asFilter<Row>({ _id: { $in: repeated.map(v => v.id) }, forkOf: { $exists: true } }));
}
