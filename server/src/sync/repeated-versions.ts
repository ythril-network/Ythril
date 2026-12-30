/**
 * Open versions of a chrono entry that became a second copy of what stands beside them, because dates were turned, are removed (Q-631).
 *
 * ## Where they come from
 *
 * The id of an open version is made from its text, so one that was set aside before 7.0 keeps the text it was sent with, `25 Dec 2026`. The entries
 * themselves are turned. When two members that had not met since then compare their entries, the copy that loses is set aside as `2026-12-25`, under
 * another id, beside the old one; and the copy that wins can be the one that the old open version holds.
 *
 * ## What it prevents
 *
 * A person asked to choose between two versions that say the same, one of which nobody wrote.
 *
 * ## The rule, and why members agree on it
 *
 * - **Of several open versions that say the same, the one with the lowest id stays.** The answer is the same in whichever order they arrive, and
 *   the one that stays is offered to the others like any row.
 * - **An open version in a text from before 7.0 goes when its entry says the same at the same version.** Only such a text. An open version in the
 *   standard form that says what the entry says is an ordinary state: the sender's entry has moved on, and the newer version of it is on its way.
 *
 * Asked after a page that set a copy aside or brought an open version, and never by the pass over the stored dates: what was open before the upgrade
 * stays open until somebody decides, and a member whose entry has moved on meanwhile would keep what another one removed.
 *
 * No tombstone: nothing goes that is not still said here, and each member does it for itself. A redacted version is left alone, because a member
 * that still holds its full text would bring it back.
 *
 * For the time of one page both copies stand, so an entry that has as many open versions as it may have takes a copy that says what one of them says
 * ({@link idsInStandardForm}, asked by the plan): refused, it would be reported as dropped although it is held.
 */
import { col, asFilter } from '../db/mongo.js';
import { spaceCollection } from '../db/space-collection.js';
import { turnDates } from '../brain/stated-dates.js';
import { authoredContentHash, bodyProjectionOf } from './authored-content.js';
import { forkIdFor, MAX_FORKS_PER_RECORD } from './upsert-plan.js';

type Row = Record<string, unknown> & { _id: string; seq?: number; forkOf?: string; forkAt?: number };
const READ: Readonly<Record<string, 1>> = bodyProjectionOf('chrono');
/** The most open versions an entry has for the time of one page: each it may have, and beside it the second copy of what it says. */
const MOST_VERSIONS = MAX_FORKS_PER_RECORD + MAX_FORKS_PER_RECORD;

/** What `row` says of the entry `parent` at version `at`: the id an open version has that says it with its dates in the standard form. */
const saidOf = (parent: string, at: number, row: Row): string => forkIdFor(parent, at, authoredContentHash('chrono', turnDates(row).entry).text);

/** The open versions of the entries `parents`, by id, each with the id it would have with its dates in the standard form. */
async function openVersionsOf(spaceId: string, parents: readonly string[]): Promise<Array<{ id: string; says: string }>> {
  if (parents.length === 0) return [];
  const rows = await col<Row>(spaceCollection(spaceId, 'chrono'))
    .find(asFilter<Row>({ forkOf: { $in: parents }, forkAt: { $type: 'number' }, contentRedacted: { $ne: true } }), { projection: READ })
    .limit(parents.length * MOST_VERSIONS).toArray();
  return rows.map(v => ({ id: v._id, says: saidOf(v.forkOf!, v.forkAt!, v) })).sort((a, b) => (a.id < b.id ? -1 : 1));
}

/** The ids that the open versions of `parents` in a text from before 7.0 would have in the standard form. */
export async function idsInStandardForm(spaceId: string, parents: readonly string[]): Promise<Set<string>> {
  return new Set((await openVersionsOf(spaceId, parents)).filter(v => v.says !== v.id).map(v => v.says));
}

/** Remove what is said twice under the entries `parents`, by the rule above. */
export async function dropRepeatedVersions(spaceId: string, parents: readonly string[]): Promise<void> {
  const versions = await openVersionsOf(spaceId, parents);
  if (versions.every(v => v.says === v.id)) return;
  const chrono = col<Row>(spaceCollection(spaceId, 'chrono'));
  const entries = await chrono.find(asFilter<Row>({ _id: { $in: parents } }), { projection: READ }).limit(parents.length).toArray();
  const byEntry = new Set(entries.flatMap(e => (e.seq === undefined ? [] : [saidOf(e._id, e.seq, e)])));
  const kept = new Set<string>();
  const repeated = versions.filter(({ id, says }) => {
    if (kept.has(says) || (says !== id && byEntry.has(says))) return true;
    kept.add(says);
    return false;
  });
  if (repeated.length > 0) await chrono.deleteMany(asFilter<Row>({ _id: { $in: repeated.map(v => v.id) }, forkOf: { $exists: true } }));
}
