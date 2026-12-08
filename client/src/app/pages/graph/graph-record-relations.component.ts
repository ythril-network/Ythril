import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { TimeoutError, catchError, map, merge, of, switchMap, timeout, type Observable } from 'rxjs';
import { BrainApi } from '../../core/brain-api.service';
import type { GraphCloud } from '../../core/graph-cloud/cloud';
import { LatestWins } from '../../core/latest-wins';
import { loadFailureText } from '../../core/load-failure-text';
import { RELATIONS_PAGE_SIZE, relationsPage, type Relation, type RelationDirection } from '../../core/record-relations';
import { WAIT_GIVE_UP_MS } from '../../core/wait-give-up';
import { ErrorStateComponent } from '../../shared/error-state.component';
import { gaveUpText } from './graph-load-watch';
import { linkedToNode } from './graph-linked-fetch';

/** One label's relations of a record to other records of the cloud, in one direction: the far records by index, in the cloud's edge order. */
export interface LabelGroup {
  readonly out: boolean;
  readonly label: string;
  readonly records: readonly number[];
}

/** How many records of one label the tab lists before Show all (mockup C). */
export const RELATIONS_SHOWN = 6;

/** How many pages of edges one read goes through, at most, looking for the edges the cloud does not hold. */
const MAX_PAGES_PER_READ = 5;

/**
 * Record `i`'s relations to other records of `cloud`, grouped by direction and label: outgoing before incoming, then the larger group first,
 * then by label. A record joined to another twice under one label lists it twice, as the cloud holds two edges.
 */
export function cloudRelationGroups(cloud: GraphCloud, i: number): LabelGroup[] {
  const groups = new Map<string, { out: boolean; label: string; records: number[] }>();
  for (let k = cloud.neighbourStart[i] ?? 0, end = cloud.neighbourStart[i + 1] ?? 0; k < end; k++) {
    const e = cloud.neighbourEdge[k] ?? 0;
    const out = cloud.src[e] === i, label = cloud.labels[cloud.label[e] ?? -1] ?? '';
    const key = `${out ? 'o' : 'i'}\u0000${label}`;
    let g = groups.get(key);
    if (!g) { g = { out, label, records: [] }; groups.set(key, g); }
    g.records.push(cloud.neighbours[k] ?? 0);
  }
  return [...groups.values()].sort((a, b) => Number(b.out) - Number(a.out) || b.records.length - a.records.length || a.label.localeCompare(b.label));
}

/** The paged groups: the record's edges the cloud does not hold, by direction, and the facts and chrono that mention it. */
type Part = 'out' | 'in' | 'facts' | 'chrono';
const PARTS: readonly Part[] = ['out', 'in', 'facts', 'chrono'];

/** One row of a paged group: the edge's label (none for a mention), the far record's name, and its kind (none for a mention). */
interface Row { readonly id: string; readonly label: string; readonly name: string; readonly kind: string; }

type PartState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly reason: string }
  /** `sent`: rows the server has sent so far (where the next page starts); `total`: the record's edges or mentions in this group's read. */
  | { readonly kind: 'shown'; readonly rows: readonly Row[]; readonly count: number; readonly sent: number; readonly total: number; readonly more: boolean };

type Update = readonly (readonly [Part, PartState])[];

const LOADING: PartState = { kind: 'loading' };

/**
 * The Relations tab of the Graph tab's record panel (Q-1078; row C1 of the f48 decomposition, mockup C, D-97): a record's data and its
 * relations are two tabs, never one long view.
 *
 * The record's relations to other records of the cloud come from the cloud in memory, grouped by label, outgoing first, `RELATIONS_SHOWN`
 * per label with Show all; each is a button that asks the cloud to pick that record (`pick`), so a pick from here takes the cloud's one pick
 * path. Every other relation is read: the record's edges in each direction through the relations module (`relationsPage`), of which the tab
 * lists those the cloud's adjacency does not hold (a far end not in the cloud, whatever its kind, and a relation to itself, listed once among
 * the outgoing), and the facts and chrono that mention the record through the linked fetch. The counts over all groups add up to the record's
 * edges in both directions.
 *
 * What it prevents:
 * - A blank first section: a record with no relation in the cloud says so. That sentence cannot stand for a failed read, since the groups come
 *   from the cloud in memory, which is loaded before any record can be picked.
 * - A late answer filling the next record's tab: every read goes through one `LatestWins` slot, so a new pick cancels the reads in flight.
 * - A failed or hanging read shown as an empty group: a group whose read fails, or does not answer in `WAIT_GIVE_UP_MS`, is an error with
 *   Retry; Retry reads again every group not shown, so no read in flight is dropped by the slot.
 * - A group that looks empty because its first page held only edges the cloud already lists: a read goes on through the following pages
 *   until it has a page of rows the cloud does not hold, or the record's edges are all read, at most `MAX_PAGES_PER_READ` pages at a time;
 *   Show more reads on from there.
 */
@Component({
  selector: 'app-graph-record-relations',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslocoPipe, ErrorStateComponent],
  styles: [`
    :host { display: block; }
    .rel-sec { padding: 12px 14px; border-bottom: 1px solid var(--border); }
    .rel-sec:last-child { border-bottom: 0; }
    .rel-sec h3 { display: flex; align-items: center; gap: 6px; margin: 0 0 8px; font-size: 11px; font-weight: 600; text-transform: uppercase;
      letter-spacing: 0.05em; color: var(--text-muted); }
    .rel-n { color: var(--text-muted); font-size: 11px; font-weight: 500; font-variant-numeric: tabular-nums; }
    .rel-group + .rel-group { margin-top: 10px; }
    .rel-group h4 { display: flex; align-items: center; gap: 6px; margin: 0 0 3px; font-size: 12px; font-weight: 600; color: var(--text-primary); }
    .rel-arrow { width: 12px; color: var(--text-muted); }
    .rel-label { font: 500 11px var(--font-mono, ui-monospace, Consolas, monospace); overflow-wrap: anywhere; }
    .rel-list { list-style: none; margin: 0; padding: 0; }
    .rel-btn { display: flex; align-items: center; gap: 7px; width: 100%; padding: 4px 6px 4px 18px; border: 0; border-radius: 4px; background: none;
      color: var(--text-primary); font: inherit; font-size: 12px; text-align: left; cursor: pointer; }
    .rel-btn:hover, .rel-btn:focus-visible { background: var(--bg-elevated, var(--bg-surface)); }
    .rel-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .rel-type { margin-left: auto; flex: none; color: var(--text-muted); font-size: 11px; }
    .rel-row { display: flex; gap: 7px; align-items: baseline; padding: 4px 6px; font-size: 12px; color: var(--text-primary); }
    .rel-row .rel-label { flex: none; color: var(--text-secondary); }
    .rel-row .rel-name { white-space: normal; overflow-wrap: anywhere; }
    .rel-more { margin-top: 4px; padding: 2px 0; border: 0; background: none; color: var(--accent); font: inherit; font-size: 12px; cursor: pointer; }
    .rel-more:hover { text-decoration: underline; }
    button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .rel-state, .rel-none { margin: 0; color: var(--text-muted); font-size: 12.5px; }
  `],
  template: `
    <section class="rel-sec">
      <h3>{{ 'graph.record.rel.inGraph' | transloco }} <span class="rel-n">{{ inGraph() }}</span></h3>
      @for (g of groups(); track g.out + g.label) {
        <div class="rel-group">
          <h4>
            <span class="rel-arrow" aria-hidden="true">{{ g.out ? '→' : '←' }}</span>
            <span class="rel-label">{{ g.label }}</span>
            <span class="sr-only rel-dir">{{ (g.out ? 'graph.record.rel.outgoing' : 'graph.record.rel.incoming') | transloco }}</span>
            <span class="rel-n">{{ g.records.length }}</span>
          </h4>
          <ul class="rel-list">
            @for (v of listed(g); track $index) {
              <li>
                <button type="button" class="rel-btn" [attr.aria-label]="'graph.record.rel.open' | transloco: { name: nameOf(v), type: typeOf(v) }" (click)="pick.emit(v)">
                  <span class="rel-name">{{ nameOf(v) }}</span><span class="rel-type">{{ typeOf(v) }}</span>
                </button>
              </li>
            }
          </ul>
          @if (g.records.length > shownCap) {
            <button type="button" class="rel-more" [attr.aria-expanded]="isOpen(g)" (click)="toggle(g)">
              {{ (isOpen(g) ? 'graph.record.rel.showFewer' : 'graph.record.rel.showAll') | transloco }}
            </button>
          }
        </div>
      }
      @if (groups().length === 0) { <p class="rel-none">{{ 'graph.record.rel.none' | transloco }}</p> }
    </section>
    @for (part of parts; track part) {
      @let s = state()[part];
      @if (s.kind !== 'shown' || s.count > 0) {
        <section class="rel-sec rel-paged" [attr.data-part]="part">
          <h3>{{ titleKey[part] | transloco }} @if (s.kind === 'shown') { <span class="rel-n">{{ s.count }}</span> }</h3>
          @if (s.kind === 'loading') {
            <p class="rel-state" role="status">{{ 'graph.record.rel.reading' | transloco }}</p>
          } @else if (s.kind === 'failed') {
            <app-error-state [message]="'graph.record.rel.readFailed' | transloco" [reason]="s.reason" (retry)="retry()" />
          } @else {
              <ul class="rel-list">
                @for (r of s.rows; track r.id) {
                  <li class="rel-row">
                    @if (r.label) { <span class="rel-label">{{ r.label }}</span> }
                    <span class="rel-name">{{ r.name }}</span>
                    @if (r.kind) { <span class="rel-type">{{ kindKey[r.kind] | transloco }}</span> }
                  </li>
                }
              </ul>
              @if (s.more) { <button type="button" class="rel-more" (click)="more(part)">{{ 'graph.record.rel.showMore' | transloco }}</button> }
          }
        </section>
      }
    }
  `,
})
export class GraphRecordRelationsComponent {
  private readonly http = inject(HttpClient);
  private readonly brain = inject(BrainApi);
  private readonly transloco = inject(TranslocoService);
  private readonly slot = new LatestWins(inject(DestroyRef));
  private shownKey = '';

  readonly cloud = input.required<GraphCloud>();
  readonly index = input.required<number>();
  /** The space that holds the record: the cloud's own, or on a personal view the member it came from. */
  readonly space = input.required<string>();
  /** A relation's far record, by its index in the cloud, to be picked as a click on its dot picks it. */
  readonly pick = output<number>();

  protected readonly parts = PARTS;
  protected readonly shownCap = RELATIONS_SHOWN;
  protected readonly titleKey: Readonly<Record<Part, string>> = {
    out: 'graph.record.rel.outsideOut', in: 'graph.record.rel.outsideIn', facts: 'graph.record.rel.facts', chrono: 'graph.record.rel.chrono',
  };
  protected readonly kindKey: Readonly<Record<string, string>> = {
    entity: 'graph.record.rel.kind.entity', fact: 'graph.record.rel.kind.fact', chrono: 'graph.record.rel.kind.chrono', file: 'graph.record.rel.kind.file',
  };
  protected readonly groups = computed(() => cloudRelationGroups(this.cloud(), this.index()));
  protected readonly inGraph = computed(() => this.groups().reduce((n, g) => n + g.records.length, 0));
  protected readonly state = signal<Readonly<Record<Part, PartState>>>({ out: LOADING, in: LOADING, facts: LOADING, chrono: LOADING });
  /** The groups the reader opened with Show all, by direction and label; a new pick closes them all. */
  private readonly opened = signal<ReadonlySet<string>>(new Set());

  constructor() {
    effect(() => {
      const cloud = this.cloud(), i = this.index(), space = this.space();
      untracked(() => {
        const key = `${space}\u0000${cloud.ids[i] ?? ''}`;
        if (key === this.shownKey) return;
        this.shownKey = key;
        this.opened.set(new Set());
        this.read(PARTS);
      });
    });
  }

  protected nameOf(v: number): string { return this.cloud().names[v] ?? ''; }
  protected typeOf(v: number): string { const c = this.cloud(); return c.types[c.type[v] ?? -1] ?? ''; }
  private keyOf(g: LabelGroup): string { return `${g.out ? 'o' : 'i'}\u0000${g.label}`; }
  protected isOpen(g: LabelGroup): boolean { return this.opened().has(this.keyOf(g)); }
  protected listed(g: LabelGroup): readonly number[] { return this.isOpen(g) ? g.records : g.records.slice(0, RELATIONS_SHOWN); }

  protected toggle(g: LabelGroup): void {
    const k = this.keyOf(g);
    this.opened.update((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  }

  /** Read again every group not shown: the slot cancels whatever it holds, so a group still loading is read again with the failed ones. */
  protected retry(): void {
    this.read(PARTS.filter((p) => this.state()[p].kind !== 'shown'));
  }

  /** Read on in one direction from where its last read stopped, with any group not shown yet. */
  protected more(part: Part): void {
    this.read([...new Set<Part>([part, ...PARTS.filter((p) => this.state()[p].kind !== 'shown')])], part);
  }

  /** Read `parts` of the shown record through the one slot; `onFrom` names a shown direction to read on from where it stopped. */
  private read(parts: readonly Part[], onFrom?: Part): void {
    const cloud = this.cloud(), i = this.index(), space = this.space(), id = cloud.ids[i] ?? '';
    const sources: Observable<Update>[] = [];
    const set: Partial<Record<Part, PartState>> = {};
    for (const p of parts) {
      if (p === 'out' || p === 'in') {
        const was = this.state()[p];
        const from = p === onFrom && was.kind === 'shown' ? was : null;
        if (!from) set[p] = LOADING;
        sources.push(this.edges(cloud, i, space, id, p, from).pipe(this.giveUp([p])));
      }
    }
    if (parts.includes('facts') || parts.includes('chrono')) {
      set.facts = LOADING; set.chrono = LOADING;
      sources.push(linkedToNode(this.brain, space, id).pipe(
        map((l): Update => [
          ['facts', shownAll(l.facts.map((f) => ({ id: f._id, label: '', name: f.fact, kind: '' })))],
          ['chrono', shownAll(l.chrono.map((c) => ({ id: c._id, label: '', name: c.title, kind: '' })))],
        ]),
        this.giveUp(['facts', 'chrono']),
      ));
    }
    this.state.update((s) => ({ ...s, ...set }));
    if (onFrom) {
      const was = this.state()[onFrom];
      if (was.kind === 'shown') this.state.update((s) => ({ ...s, [onFrom]: { ...was, more: false } }));
    }
    this.slot.run(merge(...sources), (u) => this.state.update((s) => {
      const n = { ...s };
      for (const [p, v] of u) n[p] = v;
      return n;
    }));
  }

  /** A read that fails or does not answer in time is its groups' error state, never an error of the whole tab. */
  private giveUp(parts: readonly Part[]): (o: Observable<Update>) => Observable<Update> {
    return (o) => o.pipe(
      timeout(WAIT_GIVE_UP_MS),
      catchError((err: unknown) => {
        const reason = err instanceof TimeoutError ? gaveUpText(this.transloco) : loadFailureText(this.transloco, err);
        return of(parts.map((p): readonly [Part, PartState] => [p, { kind: 'failed', reason }]));
      }),
    );
  }

  /**
   * Record `i`'s edges in `direction` that its cloud does not hold, read page by page from where `from` stopped (or from the first), until a
   * page of them is read, the edges run out, or `MAX_PAGES_PER_READ` pages were read. The count is the record's edges in this direction less
   * those the cloud holds.
   */
  private edges(cloud: GraphCloud, i: number, space: string, id: string, direction: RelationDirection, from: Extract<PartState, { kind: 'shown' }> | null): Observable<Update> {
    const near = new Set<string>();
    let held = 0;
    for (let k = cloud.neighbourStart[i] ?? 0, end = cloud.neighbourStart[i + 1] ?? 0; k < end; k++) {
      const e = cloud.neighbourEdge[k] ?? 0;
      if ((direction === 'out') !== (cloud.src[e] === i)) continue;
      held++;
      near.add(cloud.ids[cloud.neighbours[k] ?? 0] ?? '');
    }
    const base = from?.rows.length ?? 0;
    const outside = (r: Relation): boolean => r.otherKind !== 'entity' || r.otherId === id || !near.has(r.otherId);
    const step = (skip: number, rows: readonly Row[], pages: number): Observable<Update> =>
      relationsPage(this.http, space, id, direction, skip).pipe(switchMap((page) => {
        const sent = skip + page.relations.length;
        const kept = [...rows, ...page.relations.filter(outside).map((r): Row => ({ id: r.edge._id, label: r.edge.label, name: r.otherName, kind: r.otherKind }))];
        const left = page.relations.length > 0 && sent < page.total;
        if (left && kept.length - base < RELATIONS_PAGE_SIZE && pages + 1 < MAX_PAGES_PER_READ) return step(sent, kept, pages + 1);
        const count = Math.max(kept.length, page.total - held);
        return of<Update>([[direction, { kind: 'shown', rows: kept, count, sent, total: page.total, more: left && kept.length < count }]]);
      }));
    return from ? step(from.sent, from.rows, 0) : step(0, [], 0);
  }
}

function shownAll(rows: readonly Row[]): PartState {
  return { kind: 'shown', rows, count: rows.length, sent: rows.length, total: rows.length, more: false };
}
