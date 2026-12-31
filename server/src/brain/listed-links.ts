/**
 * What the links in a space's 4.x lists still wait for: a conversion, or first a merge of two facts collections.
 *
 * ## What it prevents
 *
 * A start clears the lists of a space that is marked as converted. The mark says that every link was a record when it was set, and it does not
 * say so of a record that came into the space afterwards by another way than a write (facts copied over in the database). Such a list is the
 * only copy of its links, so it is asked before the lists are cleared.
 *
 * ## When a listed link is settled
 *
 * - its link record stands, under the id every link has (`linkIdFor`); or
 * - a tombstone stands under that id: the link was removed on purpose, and its list entry is a left-over; or
 * - the record it names does not exist: no reader could follow the link.
 *
 * ## A fact that lies only under the collection name from before 5.0
 *
 * It does not exist for the last rule, because the space does not serve it, so a start would clear the list of a marked space and lose the link,
 * although a merge of the two collections brings the fact back. A conversion would write a link that leads nowhere until then. So that is a question
 * of its own ({@link listsAnUnmergedFact}), asked before the other one and before a conversion.
 *
 * A row outside its class's scope (a deleted file, a chunk) is not asked: no conversion makes links of it.
 */
import { col } from '../db/mongo.js';
import { spaceCollection } from '../db/space-collection.js';
import { idKeysetPage } from '../db/id-keyset-page.js';
import { readStoredById } from '../db/read-by-id.js';
import { OLD_SUFFIX } from '../db/rename-memories-to-facts.js';
import { missingRefs } from './entity-refs.js';
import { LINK_CLASSES, legacyField, type LinkClass } from './link-adjacency.js';
import { linkIdFor } from './link-id.js';
import { storedLinkRowIds } from './relink-references.js';

/** Rows read per round trip. */
const PAGE = 200;

/** A row of a page: its id and the one list the page was read for. */
type ListingRow = Readonly<Record<string, unknown>> & { _id: string };

/** What the rows of the page name in links of which neither the record nor a tombstone stands, each once. */
async function openTargets(spaceId: string, { kind, toKind }: LinkClass, rows: readonly ListingRow[]): Promise<string[]> {
  const targetOf = new Map<string, string>();
  for (const row of rows) {
    const list = row[legacyField(toKind)];
    for (const to of Array.isArray(list) ? list : []) if (typeof to === 'string') targetOf.set(linkIdFor(row._id, kind, to, toKind), to);
  }
  for (const id of await storedLinkRowIds(spaceId, [...targetOf.keys()])) targetOf.delete(id);
  for (const id of (await readStoredById(spaceCollection(spaceId, 'tombstones'), [...targetOf.keys()], {})).keys()) targetOf.delete(id);
  return [...new Set(targetOf.values())];
}

/** True at the first page of the lists of `classes` with open targets that `holds` says yes to; a space without one is read whole, a page at a time. */
async function somePageOfLists(
  spaceId: string, classes: readonly LinkClass[], holds: (toKind: LinkClass['toKind'], targets: readonly string[]) => Promise<boolean>,
): Promise<boolean> {
  for (const c of classes) {
    const field = legacyField(c.toKind);
    const spec = {
      collection: spaceCollection(spaceId, c.collection),
      filter: { [`${field}.0`]: { $exists: true }, ...c.scope }, projection: { [field]: 1 } as const, size: PAGE,
    };
    for (let after: string | undefined, end = false; !end;) {
      const page = await idKeysetPage<ListingRow>(spec, after);
      const targets = await openTargets(spaceId, c, page.rows);
      if (targets.length > 0 && await holds(c.toKind, targets)) return true;
      ({ last: after, end } = page);
    }
  }
  return false;
}

/** Does a list of the space hold a link that is not settled? The list is then the only copy of it. */
export async function holdsUnsettledListedLinks(spaceId: string): Promise<boolean> {
  return somePageOfLists(spaceId, LINK_CLASSES, async (toKind, targets) =>
    (await missingRefs(spaceId, toKind, targets)).length < targets.length);
}

/**
 * Does a list of the space name a fact that lies only in the facts collection from before 5.0, in a link that is not settled? The two collections
 * have to be merged before a conversion then. A space without a record in that collection is asked nothing more.
 */
export async function listsAnUnmergedFact(spaceId: string): Promise<boolean> {
  const older = spaceId + OLD_SUFFIX;
  if (await col(older).findOne({}, { projection: { _id: 1 } }) === null) return false;
  return somePageOfLists(spaceId, LINK_CLASSES.filter(c => c.toKind === 'fact'), async (toKind, targets) =>
    (await readStoredById(older, await missingRefs(spaceId, toKind, targets), {})).size > 0);
}
