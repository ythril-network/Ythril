/**
 * Links in the form from before 5.0: which records hold them, which spaces stop a start because of them, and why no space is created over them.
 *
 * ## The defect
 *
 * Before 5.0 a link was an id in a list on the record (`fact.entityIds` and its five siblings). This version neither converts such a list nor
 * reads it, and none of its writers knows of it: in a space that is served with one, a merge, a delete, a copy or a sync loses the link, and an
 * answer without the link looks like an answer of a space that never had it.
 *
 * ## The rule
 *
 * **A running server serves no space with such a list.** So nothing else has to know of the lists, and the question is asked where a space
 * comes into a server:
 *
 * - **a start** asks every space before any service runs (`drop-link-arrays.ts`), and ends when one must not be served ({@link refusalToStart});
 * - **a creation** asks the collections of its id before it writes anything ({@link oldLinkListsRefusal}, thrown by `assertNoOldLinkLists` in
 *   `spaces/unknown-space.ts`): a new space is marked as converted from birth, and collections of an earlier space of that id can still stand.
 *
 * ## Which spaces stop a start
 *
 * A space whose links are known to be lost by serving it, and a space without the mark (`completeLinkage`) that could not be asked. Not one that
 * is being deleted: the start is what ends its deletion, and the walk does not ask it. Not a marked one that could not be read either: it holds
 * such a list only when somebody copied records into the database, and one unreadable collection would keep every other space from its users.
 *
 * This module decides and words it; it neither prints nor ends the process (`index.ts` does). It imports nothing that reaches the creation of a
 * space, so the creation can import it without a circle.
 */
import { getDb } from './mongo.js';
import { MERGE_STEPS_AT, NEW_SUFFIX, OLD_SUFFIX } from './rename-memories-to-facts.js';
import { CONVERT_LINKS_FIRST } from '../brain/link-labels.js';
import { LIVE_FILE_ROW } from '../files/live-file-row.js';
import { NAME_QUOTED, peerList, peerText } from '../util/log.js';

/** The six, written out: they no longer exist anywhere to derive them from. */
export const ARRAYS_BY_SUFFIX: Record<string, readonly string[]> = {
  facts: ['entityIds'],
  chrono: ['entityIds', 'memoryIds'],
  files: ['entityIds', 'memoryIds', 'chronoIds'],
};

/** Does a record of the collection hold a link in one of `fields`? The read ends at the first it finds. */
async function holdsArrayLinks(name: string, fields: readonly string[], rows: Record<string, unknown> = {}): Promise<boolean> {
  const found = await getDb().collection(name).findOne(
    { $or: fields.map(f => ({ [`${f}.0`]: { $exists: true } })), ...rows }, { projection: { _id: 1 } },
  );
  return found !== null;
}

/** The collection of the space's facts under the name from before 5.0 when a fact in it holds a link, or null. No walk over a space reads it. */
export async function formerFactsWithLinks(spaceId: string): Promise<string | null> {
  const name = spaceId + OLD_SUFFIX;
  return await holdsArrayLinks(name, ARRAYS_BY_SUFFIX['facts']!) ? name : null;
}

/** Does a record the space serves hold a link in one of the six lists? A deleted file's list does not count: no conversion makes links of it. */
export async function servedRecordsHoldLinks(spaceId: string): Promise<boolean> {
  for (const [suffix, fields] of Object.entries(ARRAYS_BY_SUFFIX)) {
    if (await holdsArrayLinks(`${spaceId}_${suffix}`, fields, suffix === 'files' ? LIVE_FILE_ROW : {})) return true;
  }
  return false;
}

/** The spaces a start found that must not be served, by the reason. */
export interface SpacesNotToServe {
  /** A record holds a link in an old list, the only copy of it. */
  unconverted: string[];
  /** Those of `unconverted` that the settings file still calls converted, because it could not be written. */
  markStays: { spaceId: string; reason: string }[];
  /** Facts under the name from before 5.0 hold a link: the two collections have to be merged first. */
  mergeFirst: string[];
  /** Not marked, and a rename of the space is not finished: a part of its records stands under the new id, where nobody asked. */
  moving: string[];
  /** Not marked, and the space could not be asked. */
  notAsked: { spaceId: string; reason: string }[];
}

const quoted = (id: string): string => `'${peerText(id, { max: NAME_QUOTED })}'`;
const named = (ids: readonly string[]): string => peerList(ids.map(quoted));
const namedWithReason = (spaces: readonly { spaceId: string; reason: string }[]): string => peerList(spaces.map(s => `${quoted(s.spaceId)} (${s.reason})`));

/**
 * Why this start must not go on, as one line with every space, its reason and the step out of it; or null when every space can be served.
 *
 * The step for a space with old lists is a start on 6.5, and three of the other states lose links by exactly that start: 6.5 clears the lists of a
 * space that is marked, and marks one whose rename is half done or whose older facts are not merged. So those are said first, and while one of
 * them stands the step is kept back. A space that could not be asked keeps nothing back: 6.5 marks no space that it cannot read.
 */
export function refusalToStart(out: SpacesNotToServe): string | null {
  const harmedByTheStep: string[] = [];
  if (out.moving.length > 0) {
    harmedByTheStep.push(`A rename that is not finished, so a part of the records can stand under another id: ${named(out.moving)}. `
      + 'Nothing of it was changed; restore the backup from before the rename.');
  }
  if (out.markStays.length > 0) {
    harmedByTheStep.push('Links in lists from before 5.0 in a space that the settings file still calls converted, because it could not be written: '
      + `${namedWithReason(out.markStays)}. Make the settings file writable and start this version again. `
      + 'Do not start this data on 6.5 before that: it would clear the lists.');
  }
  if (out.mergeFirst.length > 0) {
    harmedByTheStep.push(`Facts with links under the collection name from before 5.0 (<space>${OLD_SUFFIX}): ${named(out.mergeFirst)}. `
      + `Merge that collection into <space>${NEW_SUFFIX}, remove it and start this version again. ${MERGE_STEPS_AT}`);
  }
  const reasons = [...harmedByTheStep];
  const toConvert = out.unconverted.filter(id => !out.markStays.some(s => s.spaceId === id));
  if (toConvert.length > 0) {
    reasons.push(`Links in lists from before 5.0, which this version does not convert: ${named(toConvert)}. `
      + (harmedByTheStep.length === 0 ? CONVERT_LINKS_FIRST : 'Settle the spaces named before first and start this version again; it then says the step for these.'));
  }
  if (out.notAsked.length > 0) {
    reasons.push(`Not marked as converted, and the database could not say whether links from before 5.0 are left: ${namedWithReason(out.notAsked)}. `
      + 'Repair what it reports and start again; the next start asks again.');
  }
  return reasons.length === 0 ? null : `Refusing to start, because serving these spaces could lose links. ${reasons.join(' ')}`;
}

/** Why no space may be created as `spaceId`, with the way out, or null when no collection of that id holds a link in the form from before 5.0. */
export async function oldLinkListsRefusal(spaceId: string): Promise<string | null> {
  const former = await formerFactsWithLinks(spaceId);
  if (former === null && !await servedRecordsHoldLinks(spaceId)) return null;
  return `${quoted(spaceId)} cannot be created: the database still holds collections of an earlier space of this id, with links in the form `
    + 'from before 5.0, which a new space would lose. Nothing was changed. '
    + (former === null
      ? 'To keep them, put the space back into config.json without `completeLinkage` and start this data on the latest 6.5 release until its log says that the space is converted. '
      : `To keep them, merge ${peerText(former)} into ${peerText(spaceId)}${NEW_SUFFIX} first. ${MERGE_STEPS_AT} `)
    + 'If nothing in them is needed, drop them; or create the space under another id.';
}
