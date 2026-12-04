import { computed, signal, type DestroyRef } from '@angular/core';
import type { HttpClient } from '@angular/common/http';
import { map, type Observable } from 'rxjs';
import type { Edge } from './api.types';
import { filterCall } from './filter-call';
import { LatestWins } from './latest-wins';

/**
 * The relations of one record, one page at a time (Q-949): the edges that start at it and the edges that end at it.
 *
 * ## What it answers
 *
 * One question: "which relations does this record have, in this direction, from here on?". The record drawer renders it as
 * "Starts here" and "Ends here"; the Graph view or any later surface can render the same answer without asking it again.
 *
 * ## Why through the filter door, and nothing new
 *
 * `/api/filter` on `edges` already takes `{ from: id }` or `{ to: id }`, a `limit` and a `skip`, answers `total` beside the page,
 * and hydrates each edge's `fromName` and `toName`. Two calls per record, one per direction, give each group its rows, the far
 * end's name and its count; no route, tool or field is added.
 *
 * ## What it prevents
 *
 * - A group read with no bound: every read asks `RELATIONS_PAGE_SIZE` rows, so a record with thousands of edges costs one page.
 * - A slow answer for the record opened before landing under the one open now: a group reads through one `LatestWins` slot, so
 *   opening another record cancels the read still running for the first.
 * - A refused read drawn as "None.": a failure is its own state (`failed`, `total` null), never an empty group.
 */

/** How many relations one read asks for, per group. */
export const RELATIONS_PAGE_SIZE = 10;

/** `out`: the record is the edge's `from` (the relation starts here). `in`: the record is its `to` (it ends here). */
export type RelationDirection = 'out' | 'in';

/** The kinds of record an edge end can be (the server's `REF_KINDS`); an end that names none is an entity. */
export type RelationEndKind = 'entity' | 'fact' | 'chrono' | 'file';

const END_KINDS: readonly string[] = ['entity', 'fact', 'chrono', 'file'];

/** One relation as seen from the record: the edge, and the record at its other end. */
export interface Relation {
  edge: Edge;
  otherId: string;
  /** The far end's name as the server hydrated it, or its id when the server could not name it. */
  otherName: string;
  otherKind: RelationEndKind;
}

export interface RelationsPage {
  relations: Relation[];
  /** How many relations the record has in this direction, across every page. */
  total: number;
}

/** An edge row as the filter door answers it: an edge, with the kinds of its two ends when they are not entities. */
type EdgeRow = Edge & { fromKind?: string; toKind?: string };

/** The kind of record an edge end names; an end that names none (or one no collection holds) is an entity. */
export function relationEndKind(value: string | undefined): RelationEndKind {
  return value && END_KINDS.includes(value) ? (value as RelationEndKind) : 'entity';
}

function relationOf(row: EdgeRow, direction: RelationDirection): Relation {
  const otherId = direction === 'out' ? row.to : row.from;
  const name = direction === 'out' ? row.toName : row.fromName;
  return { edge: row, otherId, otherName: name || otherId, otherKind: relationEndKind(direction === 'out' ? row.toKind : row.fromKind) };
}

/** One page of a record's relations in one direction, starting at `skip`. */
export function relationsPage(http: HttpClient, spaceId: string, recordId: string, direction: RelationDirection, skip = 0): Observable<RelationsPage> {
  return filterCall<{ results?: EdgeRow[]; total?: number }>(http, {
    space: spaceId,
    collection: 'edges',
    filter: { [direction === 'out' ? 'from' : 'to']: recordId },
    limit: RELATIONS_PAGE_SIZE,
    ...(skip > 0 ? { skip } : {}),
  }).pipe(map(r => {
    const rows = r.results ?? [];
    return { relations: rows.map(row => relationOf(row, direction)), total: r.total ?? rows.length };
  }));
}

/**
 * One direction of one record's relations, as state a view renders: the rows read so far, the total, and whether a read failed.
 * `load` starts over for a record; `more` appends the next page.
 */
export class RelationGroup {
  readonly relations = signal<readonly Relation[]>([]);
  /** The record's count in this direction; null until the first page answered, and after a failed first read. */
  readonly total = signal<number | null>(null);
  readonly loading = signal(false);
  readonly failed = signal(false);
  /** How many relations exist beyond the rows read so far. */
  readonly notShown = computed(() => Math.max(0, (this.total() ?? 0) - this.relations().length));

  private readonly slot: LatestWins;
  private spaceId = '';
  private recordId = '';

  constructor(private readonly http: HttpClient, readonly direction: RelationDirection, destroyRef?: DestroyRef) {
    this.slot = new LatestWins(destroyRef);
  }

  /** Read the first page of `recordId`'s relations, dropping whatever was shown or still being read. */
  load(spaceId: string, recordId: string): void {
    this.spaceId = spaceId;
    this.recordId = recordId;
    this.relations.set([]);
    this.total.set(null);
    this.failed.set(false);
    this.read(0);
  }

  /** Read the next page and append it. */
  more(): void {
    if (!this.recordId || this.loading()) return;
    this.read(this.relations().length);
  }

  /** Stop any read in flight (the record closed, or it has no relations to read). */
  clear(): void {
    this.slot.cancel();
    this.recordId = '';
    this.relations.set([]);
    this.total.set(null);
    this.failed.set(false);
    this.loading.set(false);
  }

  private read(skip: number): void {
    this.loading.set(true);
    this.slot.run(relationsPage(this.http, this.spaceId, this.recordId, this.direction, skip), {
      next: page => {
        this.relations.update(rows => (skip === 0 ? page.relations : [...rows, ...page.relations]));
        this.total.set(page.total);
        this.failed.set(false);
      },
      error: () => {
        this.failed.set(true);
        if (skip === 0) { this.relations.set([]); this.total.set(null); }
      },
      finally: superseded => { if (!superseded) this.loading.set(false); },
    });
  }
}
