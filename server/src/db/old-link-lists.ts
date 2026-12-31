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
 * The way out of an old list is a start on 6.5, and that start can lose links in every other state of the table below: it clears the lists of every
 * marked space without asking, takes an unlisted `general` for converted, and goes on with an unfinished rename or drops it. So the line names that
 * step only when spaces to convert are ALL that was found. Anything else is said first, what stops no start by itself included, and the next start
 * of this version says the step then.
 *
 * ## A rename or a deletion that is not finished
 *
 * 1. **The step on 6.5 and the merge of two collections are named only when `pendingSpaceOp` holds no entry at all.** The entry is saved before the
 *    first record moves, so without one no interrupted operation has split a space.
 * 2. **Otherwise the line says the reason and one step: repair what it names, start this version again.** This version clears nothing under the ids
 *    of an entry and takes the operation up again, so that step is safe however often it is done.
 * 3. **No text gives a recipe to move, merge or delete records by hand, or to edit the entry, while a link from before 5.0 can depend on it.** Each
 *    such recipe loses links in some state.
 *
 * This module decides and words it; it neither prints nor ends the process (`index.ts` does). It imports nothing that reaches the creation of a
 * space, so the creation can import it without a circle.
 */
import { getDb } from './mongo.js';
import { MERGE_STEPS_AT, NEW_SUFFIX, OLD_SUFFIX } from './rename-memories-to-facts.js';
import { CONVERT_LINKS_FIRST } from '../brain/link-labels.js';
import { END_A_HELD_RENAME } from '../spaces/space-op-marker.js';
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
/** An entry of `pendingSpaceOp` that stands after the start tried to finish it. */
export interface UnfinishedOperation {
  /** `neither`: an entry that names no operation, which the resume drops once it comes to it. */
  kind: 'rename' | 'deletion' | 'neither';
  /** The old and the new id of a rename, the id of a deletion. */
  ids: string[];
  /** Why it stands; and, when an id could not be asked, why not. */
  reason: string;
  /** One of its ids holds an old list or could not be asked, so a link can depend on it. */
  mayHoldLists: boolean;
}

/** What a start found that keeps a space from being served, or from a start on 6.5, by the reason. */
export interface SpacesNotToServe {
  /** Every rename and every deletion that is not finished. */
  unfinished: UnfinishedOperation[];
  /** A record holds a link in an old list, the only copy of it. */
  unconverted: string[];
  /** Those of `unconverted` and `mergeFirst` that 6.5 would take for converted, because its row could not be written into the settings file. */
  markStays: SpaceWithReason[];
  /** Facts under the name from before 5.0 hold a link, or a list names a fact that lies only there: the two collections have to be merged first. */
  mergeFirst: string[];
  /** Not marked, and the space could not be asked. */
  notAsked: SpaceWithReason[];
  /** Marked, and the space could not be asked. */
  markedNotAsked: SpaceWithReason[];
}

const quoted = (id: string): string => `'${peerText(id, { max: NAME_QUOTED })}'`;
const named = (ids: readonly string[]): string => peerList(ids.map(quoted));
const spaces = (found: readonly SpaceWithReason[]): string => peerList(found.map(s => `${quoted(s.spaceId)} (${s.reason})`));

const OPERATION: Record<UnfinishedOperation['kind'], string> = {
  rename: 'rename of ', deletion: 'deletion of ', neither: 'an entry that names no rename and no deletion',
};
const operation = ({ ids, reason }: UnfinishedOperation): string => `${ids.map(quoted).join(' to ')} (${reason})`;

/** Every entry that stands. While a link can depend on one of them none is to be edited, so then none is said with a way to end it. */
function sayUnfinished({ unfinished }: SpacesNotToServe): string {
  if (unfinished.some(o => o.mayHoldLists)) {
    return `A rename or a deletion could not be finished, and links from before 5.0 can depend on it: ${peerList(unfinished.map(o => OPERATION[o.kind] + operation(o)))}. `
      + 'Repair what the reason names and start this version again. Until then leave "pendingSpaceOp" in config.json as it is, and do not start this data on 6.5. '
      + 'See docs/integration-guide/06c-space-deletion-and-wipe-api.md, "A rename or a deletion that could not be finished".';
  }
  const of = (kind: UnfinishedOperation['kind']): string => peerList(unfinished.filter(o => o.kind === kind).map(operation));
  const [renames, deletions] = [of('rename'), of('deletion')];
  return [
    renames && `A rename could not be finished: ${renames}. Neither id holds a link from before 5.0. It has to be finished or ended before the next step: `
      + `it is ended when an operator has settled which data belongs to which space and ${END_A_HELD_RENAME}.`,
    deletions && `A deletion could not be finished: ${deletions}. Its space holds no link from before 5.0. It has to be finished before the next step: `
      + 'repair what the reason names and start this version again.',
  ].filter(Boolean).join(' ');
}

const SAID_NEXT_TIME = 'Settle what is named before first and start this version again; it then says the step for these.';

/** The spaces whose step is the start on 6.5, unless something is said before it. */
const toConvert = (out: SpacesNotToServe): string[] => out.unconverted.filter(id => !out.markStays.some(s => s.spaceId === id));

/** How a state is said. `stops`: it ends a start by itself. `before`: it does not, and is said because it comes before the step of what does. */
interface Said { stops: (out: SpacesNotToServe) => boolean; before?: (out: SpacesNotToServe) => boolean; say: (out: SpacesNotToServe) => string }
const always = (): boolean => true;

/** Every state but the one whose step is the start on 6.5, in the order they are said. The type asks for a row for every state of {@link SpacesNotToServe}. */
const SAID_BEFORE_THE_STEP: Record<Exclude<keyof SpacesNotToServe, 'unconverted'>, Said> = {
  unfinished: {
    // A deletion ends no start by itself: its space does, when it holds a list.
    stops: out => out.unfinished.some(o => o.kind === 'rename' && o.mayHoldLists),
    before: out => out.unfinished.some(o => o.mayHoldLists) || toConvert(out).length > 0 || out.mergeFirst.length > 0,
    say: sayUnfinished,
  },
  markStays: {
    stops: always,
    say: out => `Links in lists from before 5.0 in a space that 6.5 would take for converted, because its row could not be written into the settings file: ${spaces(out.markStays)}. `
      + 'Repair what the reason names and start this version again. Do not start this data on 6.5 before that: it would clear the lists.',
  },
  mergeFirst: {
    stops: always,
    say: out => `Facts with links under the collection name from before 5.0 (<space>${OLD_SUFFIX}), or a listed link to a fact that is only there: ${named(out.mergeFirst)}. `
      + (out.unfinished.length > 0 ? SAID_NEXT_TIME : `Merge that collection into <space>${NEW_SUFFIX}, remove it and start this version again. ${MERGE_STEPS_AT}`),
  },
  notAsked: {
    stops: always,
    say: out => `Not marked as converted, and the database could not say whether links from before 5.0 are left: ${spaces(out.notAsked)}. `
      + 'Repair what it reports and start this version again; the next start asks again.',
  },
  markedNotAsked: {
    stops: () => false,
    before: out => toConvert(out).length > 0,
    say: out => `Marked as converted, but the database could not say whether links from before 5.0 are left: ${spaces(out.markedNotAsked)}. `
      + 'Repair what it reports and start this version again.',
  },
};
const rowsOf = (out: SpacesNotToServe): Said[] => (Object.keys(SAID_BEFORE_THE_STEP) as (keyof typeof SAID_BEFORE_THE_STEP)[])
  .filter(state => out[state].length > 0).map(state => SAID_BEFORE_THE_STEP[state]);

/** The same without the spaces whose deletion is not finished: each is said with its deletion alone, which is its step and leaves no such space. */
function besideTheDeletions(found: SpacesNotToServe): SpacesNotToServe {
  const going = new Set(found.unfinished.filter(o => o.kind === 'deletion').flatMap(o => o.ids));
  const stays = (id: string): boolean => !going.has(id);
  return {
    ...found, unconverted: found.unconverted.filter(stays), mergeFirst: found.mergeFirst.filter(stays),
    notAsked: found.notAsked.filter(s => stays(s.spaceId)), markedNotAsked: found.markedNotAsked.filter(s => stays(s.spaceId)),
  };
}

/**
 * Why this start must not go on, as one line with every space, its reason and the step out of it; or null when every space can be served.
 *
 * The step for a space with old lists is held back by any other sentence of the line, not by a list of states, so a state that is added later holds it
 * back as well.
 */
export function refusalToStart(found: SpacesNotToServe): string | null {
  if (toConvert(found).length === 0 && !rowsOf(found).some(row => row.stops(found))) return null;
  const out = besideTheDeletions(found);
  const sentences = rowsOf(out).filter(row => row.stops(out) || row.before?.(out)).map(row => row.say(out));
  const convert = toConvert(out);
  if (convert.length > 0) {
    sentences.push(`Links in lists from before 5.0, which this version does not convert: ${named(convert)}. ${sentences.length === 0 ? CONVERT_LINKS_FIRST : SAID_NEXT_TIME}`);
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
