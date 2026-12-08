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

/** One page of the records linked to an entity: the rows, where the next page starts (`sent`) and how many records are linked in all. */
export interface LinkedPage<T> {
  readonly rows: readonly T[];
  readonly sent: number;
  readonly total: number;
}

/**
 * The `limit` records of `collection` linked to `entityId` from `skip` on, in the order the links list them. The links name the records, so the
 * total is the number of records linked, and a page is exactly the ids it names. A failed link read or record read fails the observable.
 */
function linkedPage<T>(http: HttpClient, spaceId: string, entityId: string, kind: 'fact' | 'chrono', collection: 'facts' | 'chrono', skip: number, limit: number): Observable<LinkedPage<T>> {
  return recordsLinkingTo(http, spaceId, kind, [entityId]).pipe(switchMap((ids) => {
    const page = ids.slice(skip, skip + limit);
    const sent = skip + page.length;
    if (page.length === 0) return of<LinkedPage<T>>({ rows: [], sent, total: ids.length });
    return filterCall<{ results?: T[] }>(http, { space: spaceId, collection, filter: { _id: { $in: page } }, limit: page.length })
      .pipe(map((r): LinkedPage<T> => ({ rows: r.results ?? [], sent, total: ids.length })));
  }));
}

/** One page of the facts that mention an entity; a failed read fails the observable. */
export function linkedFactsPage(http: HttpClient, spaceId: string, entityId: string, skip: number, limit: number): Observable<LinkedPage<Fact>> {
  return linkedPage<Fact>(http, spaceId, entityId, 'fact', 'facts', skip, limit);
}

/** One page of the chrono entries that mention an entity; a failed read fails the observable. */
export function linkedChronoPage(http: HttpClient, spaceId: string, entityId: string, skip: number, limit: number): Observable<LinkedPage<ChronoEntry>> {
  return linkedPage<ChronoEntry>(http, spaceId, entityId, 'chrono', 'chrono', skip, limit);
}
