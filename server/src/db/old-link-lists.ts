/**
 * Links in the form from before 5.0: which records hold them, which spaces stop a start because of them, and why no space comes in over them.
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
 * - **a creation and a rename** ask the collections of the new id before they write or move anything ({@link oldLinkListsRefusal}, thrown by
 *   `assertNoOldLinkLists` in `spaces/unknown-space.ts`): collections of an earlier space of that id can still stand;
 * - **first setup** asks those of the first space before it writes the settings file ({@link setupOverOldListsRefusal}).
 *
 * ## Which spaces stop a start
 *
 * Every space that holds such a list, without exception: one that is being deleted and one that is being renamed as well. And every one that could
 * not be asked and of which nothing else says that it holds none: one without the mark (`completeLinkage`), and both ids of an unfinished rename.
 * Not a marked one that could not be read: it holds such a list only when somebody copied records into the database, and one unreadable collection
 * would keep every other space from its users.
 *
 * ## One step at a time
 *
 * The way out of an old list is a start on 6.5, and that start loses links in every other state of the table below: it clears the lists of every
 * marked space without asking, takes an unlisted `general` for converted, and goes on with an unfinished rename or drops it. So the line names that
 * step only when spaces to convert are ALL that was found. Anything else is said first, what stops no start by itself included, and the next start
 * of this version says the step then.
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

/** The plain question: does any collection of this id hold a link in an old list? Asked of an id whether or not a space of it is listed or marked. */
export async function holdsOldList(id: string): Promise<boolean> {
  return await formerFactsWithLinks(id) !== null || await servedRecordsHoldLinks(id);
}

/** A space with the reason that was found for it. */
export interface SpaceWithReason { spaceId: string; reason: string }
/** A rename that stands after the start tried to finish it. `reason`: why it stands, or why one of its ids could not be read. */
export interface RenameWithReason extends SpaceWithReason { newId: string }

/** What a start found that keeps a space from being served, or from a start on 6.5, by the reason. */
export interface SpacesNotToServe {
  /** A record holds a link in an old list, the only copy of it. */
  unconverted: string[];
  /** Those of `unconverted` and `mergeFirst` that 6.5 would take for converted, because the settings file could not be written. */
  markStays: SpaceWithReason[];
  /** Facts under the name from before 5.0 hold a link, or a list names a fact that lies only there: the two collections have to be merged first. */
  mergeFirst: string[];
  /** Not marked, and the space could not be asked. */
  notAsked: SpaceWithReason[];
  /** An old list stands under one of the two ids of an unfinished rename. */
  movingWithLists: RenameWithReason[];
  /** One of the two ids of an unfinished rename could not be asked: finished later, it would bring in what nobody has seen. */
  movingNotAsked: RenameWithReason[];
  /** An unfinished rename without an old list under either id. */
  moving: RenameWithReason[];
  /** Marked, and the space could not be asked. */
  markedNotAsked: SpaceWithReason[];
}

const quoted = (id: string): string => `'${peerText(id, { max: NAME_QUOTED })}'`;
const named = (ids: readonly string[]): string => peerList(ids.map(quoted));
const spaces = (found: readonly SpaceWithReason[]): string => peerList(found.map(s => `${quoted(s.spaceId)} (${s.reason})`));
const renames = (found: readonly RenameWithReason[]): string => peerList(found.map(r => `${quoted(r.spaceId)} to ${quoted(r.newId)} (${r.reason})`));

const SETTLE_THE_RENAME = 'Settle which data belongs to which id and start this version again. '
  + 'The steps are in docs/integration-guide/06-spaces-api.md, "A rename that could not be finished".';

/**
 * Every state but the one whose step is the start on 6.5, in the order they are said. `stops`: it ends a start by itself; one that does not is said
 * only beside a space to convert, which it keeps from that step. The type asks for a row for every state of {@link SpacesNotToServe}.
 */
const SAID_BEFORE_THE_STEP: Record<Exclude<keyof SpacesNotToServe, 'unconverted'>, { stops: boolean; say: (out: SpacesNotToServe) => string }> = {
  movingWithLists: {
    stops: true,
    say: out => `Links in lists from before 5.0 under one of the two ids of a rename that is not finished: ${renames(out.movingWithLists)}. ${SETTLE_THE_RENAME}`,
  },
  movingNotAsked: {
    stops: true,
    say: out => 'A rename that is not finished, and the database could not say whether links from before 5.0 are left under its two ids: '
      + `${renames(out.movingNotAsked)}. Repair what it reports and start this version again; the next start asks again.`,
  },
  markStays: {
    stops: true,
    say: out => `Links in lists from before 5.0 in a space that 6.5 would take for converted, because the settings file could not be written: ${spaces(out.markStays)}. `
      + 'Make the settings file writable and start this version again. Do not start this data on 6.5 before that: it would clear the lists.',
  },
  mergeFirst: {
    stops: true,
    say: out => `Facts with links under the collection name from before 5.0 (<space>${OLD_SUFFIX}), or a listed link to a fact that is only there: ${named(out.mergeFirst)}. `
      + `Merge that collection into <space>${NEW_SUFFIX}, remove it and start this version again. ${MERGE_STEPS_AT}`,
  },
  notAsked: {
    stops: true,
    say: out => `Not marked as converted, and the database could not say whether links from before 5.0 are left: ${spaces(out.notAsked)}. `
      + 'Repair what it reports and start this version again; the next start asks again.',
  },
  moving: { stops: false, say: out => `A rename that is not finished: ${renames(out.moving)}. ${SETTLE_THE_RENAME}` },
  markedNotAsked: {
    stops: false,
    say: out => `Marked as converted, but the database could not say whether links from before 5.0 are left: ${spaces(out.markedNotAsked)}. `
      + 'Repair what it reports and start this version again.',
  },
};

/**
 * Why this start must not go on, as one line with every space, its reason and the step out of it; or null when every space can be served.
 *
 * The step for a space with old lists is held back by any other sentence of the line, not by a list of states, so a state that is added later holds it
 * back as well.
 */
export function refusalToStart(out: SpacesNotToServe): string | null {
  const found = (Object.keys(SAID_BEFORE_THE_STEP) as (keyof typeof SAID_BEFORE_THE_STEP)[])
    .filter(state => out[state].length > 0).map(state => SAID_BEFORE_THE_STEP[state]);
  const toConvert = out.unconverted.filter(id => !out.markStays.some(s => s.spaceId === id));
  if (toConvert.length === 0 && !found.some(state => state.stops)) return null;
  const sentences = found.filter(state => state.stops || toConvert.length > 0).map(state => state.say(out));
  if (toConvert.length > 0) {
    sentences.push(`Links in lists from before 5.0, which this version does not convert: ${named(toConvert)}. `
      + (sentences.length === 0 ? CONVERT_LINKS_FIRST : 'Settle what is named before first and start this version again; it then says the step for these.'));
  }
  return `Refusing to start, because serving these spaces could lose links. ${sentences.join(' ')}`;
}

/**
 * Why no space may get the id `spaceId`, by a creation, a join or a rename, with the way out; or null when no collection of that id holds a link in the
 * form from before 5.0. The way out goes over a start of this version, which says the next step for all that it finds.
 */
export async function oldLinkListsRefusal(spaceId: string): Promise<string | null> {
  const former = await formerFactsWithLinks(spaceId);
  if (former === null && !await servedRecordsHoldLinks(spaceId)) return null;
  return `${quoted(spaceId)} cannot be used for a space: the database still holds collections of an earlier space of this id, with links in the form `
    + 'from before 5.0, which would be lost. Nothing was changed. '
    + (former === null
      ? 'To keep them, put that space back into config.json without `completeLinkage` and start this version again; it then says how they are converted on the latest 6.5 release. '
      : `To keep them, merge ${peerText(former)} into ${peerText(spaceId)}${NEW_SUFFIX} first. ${MERGE_STEPS_AT} `)
    + 'If nothing in them is needed, drop them; or choose another id.';
}

/** Why no instance may be set up over this database, or null: its first space would take over an older one with links in the form from before 5.0. */
export async function setupOverOldListsRefusal(): Promise<string | null> {
  return await holdsOldList('general')
    ? 'This database already holds a space \'general\' with links in the form from before 5.0, which a new instance would lose. Nothing was written. '
      + 'Use the config.json that belongs to this database, or an empty database.'
    : null;
}
