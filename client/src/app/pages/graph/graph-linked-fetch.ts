/**
 * Which memories and chrono entries does the side panel list for a selected node, or a selected edge?
 *
 * Split out of `graph.component.ts` when it exceeded its size limit (`Q-162`). The node and edge panels each
 * carried their own copy of the same two-request fetch, differing only in what the edge did afterwards — so the
 * edge's answer is now the node's answer for its `from` end, narrowed.
 *
 * A failed request lists nothing rather than failing the panel: each half falls back to an empty list on its own,
 * so a chrono lookup that errors still leaves the memories on screen. That fallback is the part a hand-written
 * copy would drop, which is why it lives here and not at the call.
 *
 * The edge narrowing is ASYMMETRIC and preserved as found, not endorsed: memories are kept when they reference
 * `to`, chrono only when it references both `from` AND `to`. `graph.component.characterization.spec.ts` pins it,
 * so making the two agree is a visible decision rather than a tidy-up.
 *
 * The record panel's Relations tab (Q-1078) is the other way round: it needs a failed read to say so, never to read as an empty list, and
 * the count the server holds beside a page of rows. `linkedFactsPage` and `linkedChronoPage` give it that: one page of the records linked
 * to an entity, with how many there are in all, and a failed read fails the observable.
 */
import { Observable, forkJoin, of } from 'rxjs';
import { catchError, map, switchMap } from 'rxjs/operators';
import type { HttpClient } from '@angular/common/http';
import type { Fact, ChronoEntry } from '../../core/api.types';
import type { BrainApi } from '../../core/brain-api.service';
import { filterCall } from '../../core/filter-call';
import { recordsLinkingTo } from '../../core/record-links';

export interface LinkedRecords {
  facts: Fact[];
  chrono: ChronoEntry[];
}

type LinkedSource = Pick<BrainApi, 'listFacts' | 'chronoLinkedTo'>;

/** The records linked to one entity, each half empty when its own request fails. */
export function linkedToNode(api: LinkedSource, spaceId: string, entityId: string): Observable<LinkedRecords> {
  return forkJoin({
    facts: api.listFacts(spaceId, 100, 0, { entity: entityId }).pipe(
      map(r => r.facts),
      catchError(() => of([] as Fact[])),
    ),
    chrono: api.chronoLinkedTo(spaceId, entityId).pipe(
      catchError(() => of([] as ChronoEntry[])),
    ),
  });
}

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

/** What an edge between `from` and `to` lists, from what is linked to `from` — see the asymmetry above. */
export function narrowToEdge(linked: LinkedRecords, from: string, to: string): LinkedRecords {
  return {
    facts: linked.facts.filter(m => Array.isArray(m.linkEntities) && m.linkEntities.includes(to)),
    chrono: linked.chrono.filter(c =>
      Array.isArray(c.linkEntities) && c.linkEntities.includes(from) && c.linkEntities.includes(to)),
  };
}

/** The records an edge's panel lists. */
export function linkedToEdge(api: LinkedSource, spaceId: string, from: string, to: string): Observable<LinkedRecords> {
  return linkedToNode(api, spaceId, from).pipe(map(linked => narrowToEdge(linked, from, to)));
}
