/**
 * Does a space hold a link in a 4.x list that is not settled: nowhere a link record, and not known to be gone?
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
 * A row outside its class's scope (a deleted file, a chunk) is not asked: no conversion makes links of it.
 */
import { spaceCollection } from '../db/space-collection.js';
import { idKeysetPage } from '../db/id-keyset-page.js';
import { readStoredById } from '../db/read-by-id.js';
import { missingRefs } from './entity-refs.js';
import { LINK_CLASSES, legacyField, type LinkClass } from './link-adjacency.js';
import { linkIdFor } from './link-id.js';

/** Rows read per round trip. */
const PAGE = 200;

/** A row of a page: its id and the one list the page was read for. */
type ListingRow = Readonly<Record<string, unknown>> & { _id: string };

/** Does a row of the page list a link that is not settled? */
async function pageHoldsUnsettled(spaceId: string, { kind, toKind }: LinkClass, rows: readonly ListingRow[]): Promise<boolean> {
  const targetOf = new Map<string, string>();
  for (const row of rows) {
    const list = row[legacyField(toKind)];
    for (const to of Array.isArray(list) ? list : []) if (typeof to === 'string') targetOf.set(linkIdFor(row._id, kind, to, toKind), to);
  }
  for (const settledIn of [spaceCollection(spaceId, 'links'), spaceCollection(spaceId, 'tombstones')]) {
    if (targetOf.size === 0) return false;
    for (const id of (await readStoredById(settledIn, [...targetOf.keys()], {})).keys()) targetOf.delete(id);
  }
  const targets = [...new Set(targetOf.values())];
  return (await missingRefs(spaceId, toKind, targets)).length < targets.length;
}

/** True at the first listed link that is not settled; a space without one is read whole, a page at a time. */
export async function holdsUnsettledListedLinks(spaceId: string): Promise<boolean> {
  for (const c of LINK_CLASSES) {
    const field = legacyField(c.toKind);
    const spec = {
      collection: spaceCollection(spaceId, c.collection),
      filter: { [`${field}.0`]: { $exists: true }, ...c.scope }, projection: { [field]: 1 } as const, size: PAGE,
    };
    for (let after: string | undefined, end = false; !end;) {
      const page = await idKeysetPage<ListingRow>(spec, after);
      if (await pageHoldsUnsettled(spaceId, c, page.rows)) return true;
      ({ last: after, end } = page);
    }
  }
  return false;
}
