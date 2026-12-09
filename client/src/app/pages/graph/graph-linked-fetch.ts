/**
 * Which memories and chrono entries does the record panel's Relations tab (Q-1078) list for a picked record?
 *
 * It needs a failed read to say so, never to read as an empty list, and the count the server holds beside a page of rows.
 * `linkedFactsPage` and `linkedChronoPage` give it that: one page of the records linked to an entity, with how many there are in all, and a
 * failed read fails the observable.
 */
import { Observable, of } from 'rxjs';
import { map, switchMap } from 'rxjs/operators';
import type { HttpClient } from '@angular/common/http';
import type { Fact, ChronoEntry } from '../../core/api.types';
import { filterCall } from '../../core/filter-call';
import { recordsLinkingTo } from '../../core/record-links';

/**
 * One page of the records linked to an entity: the rows, where the next page starts (`sent`), how many records are linked in all, and the ids of
 * all of them in the order the links list them (`ids`), which a later page of the same entity is given so the link list is read once.
 */
export interface LinkedPage<T> {
  readonly rows: readonly T[];
  readonly sent: number;
  readonly total: number;
  readonly ids: readonly string[];
}

/**
 * The `limit` records of `collection` linked to `entityId` from `skip` on, in the order the links list them. The links name the records, so the
 * total is the number of records linked, and a page is exactly the ids it names. With `known` (the `ids` an earlier page of this entity answered)
 * the link list is not read again: the first page reads it, every later page only the records it names. A failed link read or record read fails
 * the observable.
 */
function linkedPage<T>(http: HttpClient, spaceId: string, entityId: string, kind: 'fact' | 'chrono', collection: 'facts' | 'chrono', skip: number, limit: number, known: readonly string[] | undefined): Observable<LinkedPage<T>> {
  const linked$: Observable<readonly string[]> = known ? of(known) : recordsLinkingTo(http, spaceId, kind, [entityId]);
  return linked$.pipe(switchMap((ids) => {
    const page = ids.slice(skip, skip + limit);
    const sent = skip + page.length;
    if (page.length === 0) return of<LinkedPage<T>>({ rows: [], sent, total: ids.length, ids });
    return filterCall<{ results?: T[] }>(http, { space: spaceId, collection, filter: { _id: { $in: page } }, limit: page.length })
      .pipe(map((r): LinkedPage<T> => ({ rows: r.results ?? [], sent, total: ids.length, ids })));
  }));
}

/** One page of the facts that mention an entity, reading the link list unless `known` is the ids an earlier page answered; a failed read fails the observable. */
export function linkedFactsPage(http: HttpClient, spaceId: string, entityId: string, skip: number, limit: number, known?: readonly string[]): Observable<LinkedPage<Fact>> {
  return linkedPage<Fact>(http, spaceId, entityId, 'fact', 'facts', skip, limit, known);
}

/** One page of the chrono entries that mention an entity, reading the link list unless `known` is the ids an earlier page answered; a failed read fails the observable. */
export function linkedChronoPage(http: HttpClient, spaceId: string, entityId: string, skip: number, limit: number, known?: readonly string[]): Observable<LinkedPage<ChronoEntry>> {
  return linkedPage<ChronoEntry>(http, spaceId, entityId, 'chrono', 'chrono', skip, limit, known);
}
