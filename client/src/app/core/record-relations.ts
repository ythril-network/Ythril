import { computed, signal, type DestroyRef } from '@angular/core';
import type { HttpClient } from '@angular/common/http';
import { map, type Observable } from 'rxjs';
import type { Edge } from './api.types';
import { filterCall } from './filter-call';
import { LatestWins } from './latest-wins';
import { RECORD_KINDS, isRecordKind, type RecordKind } from './graph-cloud/record-kinds';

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

/** The kinds of record an edge end can be (record-kinds.ts, the server's `REF_KINDS`); an end that names none is an entity. */
export type RelationEndKind = RecordKind;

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
  return isRecordKind(value) ? value : 'entity';
}

/**
 * Whether a failed read of one record means the record is gone, as against a read that failed (refused, server error, network).
 * `BrainApi` answers "no such record" with its own `Error` ("<collection> '<id>' not found"); an HTTP failure reaches here as an
 * `HttpErrorResponse` and a refusal in the envelope as a different message, and neither says the record is gone.
 */
export function recordIsGone(err: unknown): boolean {
  return err instanceof Error && / not found$/.test(err.message);
}

function relationOf(row: EdgeRow, direction: RelationDirection): Relation {
  const otherId = direction === 'out' ? row.to : row.from;
  const name = direction === 'out' ? row.toName : row.fromName;
  return { edge: row, otherId, otherName: name || otherId, otherKind: relationEndKind(direction === 'out' ? row.toKind : row.fromKind) };
}

/** The kinds an edge end stored with no kind (or, from an older writer, `entity`) is never. */
const NOT_ENTITY: readonly RecordKind[] = RECORD_KINDS.filter(k => k !== 'entity');

/**
 * The filter for "this edge end is record `id` of `kind`". An end is a pair, an id and a kind (`fromKind`/`toKind`, absent for an entity), so
 * a fact that shares an entity's id is another record: the entity's end is the one whose kind is none of the other kinds, a fact's the one that says `fact`.
 */
function endIs(side: 'from' | 'to', id: string, kind: RecordKind): Record<string, unknown> {
  return { [side]: id, [`${side}Kind`]: kind === 'entity' ? { $nin: NOT_ENTITY } : kind };
}

/**
 * One page of the relations of the record `recordId` of `kind` in one direction, starting at `skip`. The kind is required, never defaulted: an
 * edge end is a pair of id and kind, so a caller that forgot the record's kind would read an entity's relations for a fact (bundle-443, A1).
 */
export function relationsPage(
  http: HttpClient, spaceId: string, recordId: string, direction: RelationDirection, skip: number, kind: RecordKind,
): Observable<RelationsPage> {
  return filterCall<{ results?: EdgeRow[]; total?: number }>(http, {
    space: spaceId,
    collection: 'edges',
    // A relation from the record to itself starts AND ends here: it is listed and counted once, under "Starts here".
    filter: direction === 'out' ? endIs('from', recordId, kind) : { ...endIs('to', recordId, kind), $nor: [endIs('from', recordId, kind)] },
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
  /** The first page could not be read: the group has no rows and no count. */
  readonly failed = signal(false);
  /** A page after the first could not be read: the rows already read stay, and `more` tries that page again. */
  readonly moreFailed = signal(false);
  /** How many relations exist beyond the rows the server has sent so far (a row it repeated counts as sent). */
  readonly notShown = computed(() => Math.max(0, (this.total() ?? 0) - this.sent()));

  /** How many rows the server has sent for this record: where the next page starts, whatever was dropped as a repeat. */
  private readonly sent = signal(0);
  private readonly slot: LatestWins;
  private spaceId = '';
  private recordId = '';
  private kind: RecordKind = 'entity';

  constructor(private readonly http: HttpClient, readonly direction: RelationDirection, destroyRef?: DestroyRef) {
    this.slot = new LatestWins(destroyRef);
  }

  /** Read the first page of the relations of the record `recordId` of `kind`, dropping whatever was shown or still being read. */
  load(spaceId: string, recordId: string, kind: RecordKind): void {
    this.spaceId = spaceId;
    this.recordId = recordId;
    this.kind = kind;
    this.relations.set([]);
    this.total.set(null);
    this.failed.set(false);
    this.moreFailed.set(false);
    this.sent.set(0);
    this.read(0);
  }

  /** Read the next page and append it. */
  more(): void {
    if (!this.recordId || this.loading()) return;
    this.read(this.sent());
  }

  /** Stop any read in flight (the record closed, or it has no relations to read). */
  clear(): void {
    this.slot.cancel();
    this.recordId = '';
    this.relations.set([]);
    this.total.set(null);
    this.failed.set(false);
    this.moreFailed.set(false);
    this.sent.set(0);
    this.loading.set(false);
  }

  private read(skip: number): void {
    this.loading.set(true);
    this.moreFailed.set(false);
    this.slot.run(relationsPage(this.http, this.spaceId, this.recordId, this.direction, skip, this.kind), {
      next: page => {
        // A relation written between two pages shifts the newest-first order, so a later page can repeat a row already listed: keep it once.
        this.relations.update(rows => {
          if (skip === 0) return page.relations;
          const listed = new Set(rows.map(r => r.edge._id));
          return [...rows, ...page.relations.filter(r => !listed.has(r.edge._id))];
        });
        this.sent.set(skip + page.relations.length);
        this.total.set(page.total);
        this.failed.set(false);
      },
      error: () => {
        if (skip === 0) { this.failed.set(true); this.relations.set([]); this.total.set(null); } else this.moreFailed.set(true);
      },
      finally: superseded => { if (!superseded) this.loading.set(false); },
    });
  }
}
