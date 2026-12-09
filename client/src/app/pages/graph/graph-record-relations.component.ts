import {
  ChangeDetectionStrategy, Component, DestroyRef, ElementRef, InjectionToken, Injector, afterNextRender, computed, effect, inject, input, output, signal, untracked,
  type Signal,
} from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { TimeoutError, catchError, map, of, switchMap, timeout, type Observable } from 'rxjs';
import type { GraphCloud } from '../../core/graph-cloud/cloud';
import { LatestWins } from '../../core/latest-wins';
import { loadFailureText } from '../../core/load-failure-text';
import { RELATIONS_PAGE_SIZE, relationsPage, type Relation, type RelationDirection } from '../../core/record-relations';
import { WAIT_GIVE_UP_MS } from '../../core/wait-give-up';
import { ErrorStateComponent } from '../../shared/error-state.component';
import { gaveUpText } from './graph-load-watch';
import { linkedChronoPage, linkedFactsPage, type LinkedPage } from './graph-linked-fetch';
import { linkWordKey } from './graph-cloud-lines';
import { RECORD_KINDS } from '../../core/graph-cloud/record-kinds';

/**
 * One label's relations of a record to other records of the cloud, in one direction: the far records by index, in the cloud's edge order, and
 * beside each the line that joins them. `link` marks a group of link lines, whose label is a class token shown by its word.
 */
export interface LabelGroup {
  readonly out: boolean;
  readonly label: string;
  readonly link: boolean;
  readonly records: readonly number[];
  readonly lines: readonly number[];
}

/** A line's kind in `GraphCloud.edgeKind`: a link record. */
const LINK = 1;

/** The key a record of the cloud is known by outside it: its kind and its id, so a fact with an entity's id is not that entity (D-F2). */
const kindKeyOf = (kind: string, id: string): string => `${kind}\u0000${id}`;

/**
 * What the cloud shows under its filters, for the Relations tab's mark (bundle-441, the owner's Relations decision of 2026-12-09): the Graph
 * tab provides it, so the record panel between them carries nothing it does not use.
 */
export interface CloudShown {
  /** One byte per record of the cloud, 1 where the filters show it; null while there is no cloud. */
  readonly shownDots: Signal<Uint8Array | null>;
}
export const CLOUD_SHOWN = new InjectionToken<CloudShown>('the records of the Graph tab\'s cloud its filters show');

/** How many records of one label the tab lists before Show all (mockup C). */
export const RELATIONS_SHOWN = 6;

/** How many more records of one label a press of its button lists: a hub with thousands of neighbours under one label is never drawn whole. */
export const RELATIONS_STEP = 100;

/** How many pages of edges one read goes through, at most, looking for the edges the cloud does not hold. */
const MAX_PAGES_PER_READ = 5;

/**
 * Record `i`'s relations to other records of `cloud`, grouped by direction and label: outgoing before incoming, then the larger group first,
 * then by label. A record joined to another twice under one label lists it twice, as the cloud holds two edges.
 */
export function cloudRelationGroups(cloud: GraphCloud, i: number): LabelGroup[] {
  const groups = new Map<string, { out: boolean; label: string; link: boolean; records: number[]; lines: number[] }>();
  for (let k = cloud.neighbourStart[i] ?? 0, end = cloud.neighbourStart[i + 1] ?? 0; k < end; k++) {
    const e = cloud.neighbourEdge[k] ?? 0;
    const out = cloud.src[e] === i, label = cloud.labels[cloud.label[e] ?? -1] ?? '', link = cloud.edgeKind[e] === LINK;
    const key = `${out ? 'o' : 'i'}\u0000${link ? 'l' : 'e'}\u0000${label}`;
    let g = groups.get(key);
    if (!g) { g = { out, label, link, records: [], lines: [] }; groups.set(key, g); }
    g.records.push(cloud.neighbours[k] ?? 0);
    g.lines.push(e);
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
  /** `kept`: the group as shown when a Show more failed, so its rows stay and Retry reads on from where that read stopped. */
  | { readonly kind: 'failed'; readonly reason: string; readonly kept?: Shown }
  /**
   * `sent`: rows the server has sent so far (where the next page starts); `total`: the record's edges or mentions in this group's read;
   * `reading`: a Show more read is in flight, so its button stays (disabled, saying so) and keeps the focus; `ids`: a mentions group's linked
   * ids, read once for the picked record, so Show more reads only the next page of records.
   */
  | { readonly kind: 'shown'; readonly rows: readonly Row[]; readonly count: number; readonly sent: number; readonly total: number; readonly more: boolean; readonly reading: boolean; readonly ids?: readonly string[] };

type Shown = Extract<PartState, { kind: 'shown' }>;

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
 * - A relation dropped because the Graph tab's filters hide its far record: every relation is listed whatever the filters hide (the owner,
 *   2026-12-09), and one whose record they hide is marked "hidden by a filter" (`CLOUD_SHOWN`), in its text and its accessible name.
 * - A blank first section: a record with no relation in the cloud says so. That sentence cannot stand for a failed read, since the groups come
 *   from the cloud in memory, which is loaded before any record can be picked.
 * - A late answer filling the next record's tab: each group reads through its own `LatestWins` slot, so a new pick cancels the reads in flight.
 * - Two groups' reads cancelling each other (Show more on one, then on another, or Retry): a read of a group is replaced only by a newer read of
 *   that group, so its rows and its Show more never depend on what the reader clicked next.
 * - A failed or hanging read shown as an empty group: a group whose read fails (the facts and the chrono included), or does not answer in
 *   `WAIT_GIVE_UP_MS`, is an error with Retry for that group alone.
 * - A count that stops at the first page: the facts and chrono are read a page at a time with the server's total beside, and Show more.
 * - A row listed twice: an edge written between two page reads shifts the order, and a later page can repeat a row; each is listed once.
 * - A group that looks empty because its first page held only edges the cloud already lists: a read goes on through the following pages
 *   until it has a page of rows the cloud does not hold, or the record's edges are all read, at most `MAX_PAGES_PER_READ` pages at a time;
 *   Show more reads on from there.
 * - A focus lost to the page: Show more stays, disabled and reading, while its read is in flight, and a group's Retry hands the focus to the
 *   group's heading before its error state goes. A focus that sat in a group when its read answers does not fall to the body: the last page
 *   moves it to the first row just read, a failed read to the group's heading (the rows read stay, and Retry reads on from them), and a Retry
 *   that leaves no row to draw to the next section's heading.
 * - A hub drawn whole: a label's records are listed `RELATIONS_SHOWN`, then `RELATIONS_STEP` more for each press of its button, so a record with
 *   thousands of neighbours under one label adds no thousands of buttons at once.
 * - The link list read again for every page: a mentions group reads it for its first page and Show more reads only the next page of records.
 * - A relation listed twice, or a cloud relation taken for one outside it (bundle-443, D-F2): the cloud holds facts, chrono entries and files
 *   too, so a far record is in the cloud by its kind and id, never by its id alone; a fact with an entity's id is not that entity.
 * - A line reached only by a pointer (C-F5, WCAG 2.1.1): each row of the cloud's relations has a button that opens its line (`pickEdge`).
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
    .rel-item { display: flex; align-items: center; gap: 2px; }
    .rel-item .rel-btn { flex: 1; min-width: 0; }
    .rel-edge { flex: none; min-width: 24px; min-height: 24px; padding: 0 6px; border: 1px solid transparent; border-radius: 4px; background: none;
      color: var(--text-muted); font: inherit; font-size: 12px; cursor: pointer; }
    .rel-edge:hover { border-color: var(--border); color: var(--text-primary); }
    .rel-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .rel-type { margin-left: auto; flex: none; color: var(--text-muted); font-size: 11px; }
    .rel-hidden { flex: none; color: var(--text-muted); font-size: 11px; font-style: italic; }
    .rel-row { display: flex; gap: 7px; align-items: baseline; padding: 4px 6px; font-size: 12px; color: var(--text-primary); }
    .rel-row .rel-label { flex: none; color: var(--text-secondary); }
    .rel-row .rel-name { white-space: normal; overflow-wrap: anywhere; }
    .rel-more { margin-top: 4px; padding: 2px 0; border: 0; background: none; color: var(--accent); font: inherit; font-size: 12px; cursor: pointer; }
    .rel-more:hover { text-decoration: underline; }
    button:focus-visible, .rel-sec h3:focus-visible, .rel-row:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .rel-more[aria-disabled='true'] { color: var(--text-muted); cursor: default; }
    .rel-more[aria-disabled='true']:hover { text-decoration: none; }
    .rel-state, .rel-none { margin: 0; color: var(--text-muted); font-size: 12.5px; }
  `],
  template: `
    <section class="rel-sec">
      <h3 tabindex="-1">{{ 'graph.record.rel.inGraph' | transloco }} <span class="rel-n">{{ inGraph() }}</span></h3>
      @for (g of groups(); track g.out + g.label + g.link) {
        <div class="rel-group">
          <h4>
            <span class="rel-arrow" aria-hidden="true">{{ g.out ? '→' : '←' }}</span>
            <span class="rel-label">{{ g.link ? (linkKey(g.label) | transloco) : g.label }}</span>
            <span class="sr-only rel-dir">{{ (g.out ? 'graph.record.rel.outgoing' : 'graph.record.rel.incoming') | transloco }}</span>
            <span class="rel-n">{{ g.records.length }}</span>
          </h4>
          <ul class="rel-list">
            @for (v of listed(g); track $index) {
              <li class="rel-item">
                @let hidden = hiddenByFilter(v);
                <button type="button" class="rel-btn"
                  [attr.aria-label]="('graph.record.rel.open' | transloco: { name: nameOf(v), type: typeOf(v) }) + (hidden ? ', ' + ('graph.record.rel.hiddenByFilter' | transloco) : '')"
                  (click)="pick.emit(v)">
                  <span class="rel-name">{{ nameOf(v) }}</span>
                  @if (hidden) { <span class="rel-hidden">{{ 'graph.record.rel.hiddenByFilter' | transloco }}</span> }
                  <span class="rel-type">{{ typeOf(v) }}</span>
                </button>
                <!-- the line itself, with no pointer (C-F5, WCAG 2.1.1): opens the edge panel for this row's line -->
                <button type="button" class="rel-edge" [attr.aria-label]="'graph.record.rel.openEdge' | transloco: { name: nameOf(v) }"
                  [attr.title]="'graph.record.rel.openEdge' | transloco: { name: nameOf(v) }" (click)="pickEdge.emit(g.lines[$index])">{{ g.out ? '→' : '←' }}</button>
              </li>
            }
          </ul>
          @if (g.records.length > shownCap) {
            <button type="button" class="rel-more" [attr.aria-expanded]="allShown(g)" (click)="step(g)">
              @if (allShown(g)) { {{ 'graph.record.rel.showFewer' | transloco }} }
              @else if (g.records.length - shownOf(g) <= stepSize) { {{ 'graph.record.rel.showAll' | transloco }} }
              @else { {{ 'graph.record.rel.showNext' | transloco: { count: stepSize } }} }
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
          <h3 tabindex="-1">{{ titleKey[part] | transloco }} @if (s.kind === 'shown') { <span class="rel-n">{{ s.count }}</span> } @else if (s.kind === 'failed' && s.kept) { <span class="rel-n">{{ s.kept.count }}</span> }</h3>
          @if (s.kind === 'loading') {
            <p class="rel-state" role="status">{{ 'graph.record.rel.reading' | transloco }}</p>
          } @else if (s.kind === 'failed') {
            @if (s.kept) {
              <ul class="rel-list">
                @for (r of s.kept.rows; track r.id) {
                  <li class="rel-row" tabindex="-1">
                    @if (r.label) { <span class="rel-label">{{ r.label }}</span> }
                    <span class="rel-name">{{ r.name }}</span>
                    @if (r.kind) { <span class="rel-type">{{ kindKey[r.kind] | transloco }}</span> }
                  </li>
                }
              </ul>
            }
            <app-error-state [message]="'graph.record.rel.readFailed' | transloco" [reason]="s.reason" (retry)="retry(part)" />
          } @else {
              <ul class="rel-list">
                @for (r of s.rows; track r.id) {
                  <li class="rel-row" tabindex="-1">
                    @if (r.label) { <span class="rel-label">{{ r.label }}</span> }
                    <span class="rel-name">{{ r.name }}</span>
                    @if (r.kind) { <span class="rel-type">{{ kindKey[r.kind] | transloco }}</span> }
                  </li>
                }
              </ul>
              @if (s.more || s.reading) {
                <button type="button" class="rel-more" [attr.aria-disabled]="s.reading ? 'true' : null" (click)="more(part)">
                  {{ (s.reading ? 'graph.record.rel.reading' : 'graph.record.rel.showMore') | transloco }}
                </button>
              }
          }
        </section>
      }
    }
  `,
})
export class GraphRecordRelationsComponent {
  private readonly http = inject(HttpClient);
  private readonly transloco = inject(TranslocoService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  /** One slot per group: a read of one group never cancels the read of another, only a newer read of the same group or a new pick does. */
  private readonly slots: Readonly<Record<Part, LatestWins>> = ((destroyRef) => ({
    out: new LatestWins(destroyRef), in: new LatestWins(destroyRef), facts: new LatestWins(destroyRef), chrono: new LatestWins(destroyRef),
  }))(inject(DestroyRef));
  private shownKey = '';

  readonly cloud = input.required<GraphCloud>();
  readonly index = input.required<number>();
  /** The space that holds the record: the cloud's own, or on a personal view the member it came from. */
  readonly space = input.required<string>();
  /** A relation's far record, by its index in the cloud, to be picked as a click on its dot picks it. */
  readonly pick = output<number>();
  /** A relation row's line, by its index in the cloud's `src`/`dst`, to be opened in the edge panel (bundle-443, C-F5). */
  readonly pickEdge = output<number>();

  protected readonly parts = PARTS;
  protected readonly shownCap = RELATIONS_SHOWN;
  protected readonly stepSize = RELATIONS_STEP;
  protected readonly titleKey: Readonly<Record<Part, string>> = {
    out: 'graph.record.rel.outsideOut', in: 'graph.record.rel.outsideIn', facts: 'graph.record.rel.facts', chrono: 'graph.record.rel.chrono',
  };
  protected readonly kindKey: Readonly<Record<string, string>> = {
    entity: 'graph.record.rel.kind.entity', fact: 'graph.record.rel.kind.fact', chrono: 'graph.record.rel.kind.chrono', file: 'graph.record.rel.kind.file',
  };
  protected readonly groups = computed(() => cloudRelationGroups(this.cloud(), this.index()));
  protected readonly inGraph = computed(() => this.groups().reduce((n, g) => n + g.records.length, 0));
  protected readonly state = signal<Readonly<Record<Part, PartState>>>({ out: LOADING, in: LOADING, facts: LOADING, chrono: LOADING });
  /** How many records the reader has had listed of the groups opened past the first six, by direction and label; a new pick closes them all. */
  private readonly revealed = signal<ReadonlyMap<string, number>>(new Map());
  private readonly shown = inject(CLOUD_SHOWN, { optional: true });

  constructor() {
    effect(() => {
      const cloud = this.cloud(), i = this.index(), space = this.space();
      untracked(() => {
        // a record is its kind and id: picking the fact that shares the open entity's id reads the fact's relations anew
        const key = kindKeyOf(`${space}\u0000${RECORD_KINDS[cloud.kind[i] ?? 0] ?? 'entity'}`, cloud.ids[i] ?? '');
        if (key === this.shownKey) return;
        this.shownKey = key;
        this.revealed.set(new Map());
        for (const p of PARTS) this.start(p, null);
      });
    });
  }

  protected nameOf(v: number): string { return this.cloud().names[v] ?? ''; }
  protected linkKey(label: string): string { return linkWordKey(label); }
  protected typeOf(v: number): string { const c = this.cloud(); return c.types[c.type[v] ?? -1] ?? ''; }
  /**
   * Whether the cloud's filters hide record `v`: it is still listed and opens on a click (the owner: "if i search for a node i still want to see
   * relations from that node"), marked so the reader knows why it is not in the picture. Without the Graph tab around it nothing is marked.
   */
  protected hiddenByFilter(v: number): boolean {
    const dots = this.shown?.shownDots();
    return !!dots && dots[v] !== 1;
  }
  private keyOf(g: LabelGroup): string { return `${g.out ? 'o' : 'i'}\u0000${g.link ? 'l' : 'e'}\u0000${g.label}`; }
  /** How many of the group's records are listed: the first six, then a step of `RELATIONS_STEP` for each press, never more than the group holds. */
  protected shownOf(g: LabelGroup): number { return Math.min(g.records.length, this.revealed().get(this.keyOf(g)) ?? RELATIONS_SHOWN); }
  protected allShown(g: LabelGroup): boolean { return this.shownOf(g) >= g.records.length; }
  protected listed(g: LabelGroup): readonly number[] { return g.records.slice(0, this.shownOf(g)); }

  /** The group's button: list `RELATIONS_STEP` more records, or, with every record listed, the first six again. */
  protected step(g: LabelGroup): void {
    const k = this.keyOf(g), shown = this.shownOf(g), all = this.allShown(g);
    this.revealed.update((m) => {
      const next = new Map(m);
      if (all) next.delete(k); else next.set(k, Math.min(g.records.length, shown + RELATIONS_STEP));
      return next;
    });
  }

  /**
   * Read a failed group again, from its first page; no other group's read is touched. The error state, which holds the focus on its Retry, goes
   * while the group reads again, so the focus moves to the group's heading first and does not fall to the page.
   */
  protected retry(part: Part): void {
    const was = this.state()[part];
    if (was.kind !== 'failed') return;
    this.host.nativeElement.querySelector<HTMLElement>(`.rel-paged[data-part="${part}"] h3`)?.focus();
    this.start(part, was.kept ?? null);
  }

  /** Read on in one group from where its last read stopped: its rows stay, and no other group's read is touched. */
  protected more(part: Part): void {
    const was = this.state()[part];
    if (was.kind === 'shown' && was.more && !was.reading) this.start(part, was);
  }

  /**
   * Read one group of the shown record through the group's own slot, from the first page or, with `from` (the group as shown), on from where it
   * stopped. A group reading on keeps its Show more, disabled and saying Reading, until the read answers, so one read of a group is in flight at a
   * time and the button never leaves the page under the reader's focus.
   */
  private start(part: Part, from: Shown | null): void {
    const cloud = this.cloud(), i = this.index(), space = this.space(), id = cloud.ids[i] ?? '';
    const answer = part === 'out' || part === 'in' ? this.edges(cloud, i, space, id, part, from) : this.linked(space, id, part, from);
    this.state.update((s) => ({ ...s, [part]: from ? { ...from, more: false, reading: true } : LOADING }));
    this.slots[part].run(answer.pipe(this.giveUp(from)), (v) => this.land(part, v, from));
  }

  /**
   * A group's read answered. A focus that sits in the group goes with what the answer takes away, so it is handed on once the answer is drawn:
   * the Show more that read the last page, to the first row it read (else the last row); a failed read, to the group's heading; a Retry that
   * leaves no row to draw (the group goes with its heading), to the next section's heading.
   */
  private land(part: Part, v: PartState, from: Shown | null): void {
    const section = this.host.nativeElement.querySelector<HTMLElement>(`.rel-paged[data-part="${part}"]`), active = document.activeElement;
    const inGroup = !!section && !!active && section.contains(active), onMore = inGroup && active.classList.contains('rel-more');
    this.state.update((s) => ({ ...s, [part]: v }));
    if (!inGroup) return;
    afterNextRender(() => {
      const mine = this.host.nativeElement.querySelector<HTMLElement>(`.rel-paged[data-part="${part}"]`);
      if (!mine) { this.heading(part)?.focus(); return; }
      if (v.kind === 'failed') mine.querySelector<HTMLElement>('h3')?.focus();
      else if (v.kind === 'shown' && onMore && !v.more) {
        const listed = mine.querySelectorAll<HTMLElement>('.rel-row');
        (listed[from?.rows.length ?? 0] ?? listed[listed.length - 1] ?? mine.querySelector<HTMLElement>('h3'))?.focus();
      }
    }, { injector: this.injector });
  }

  /** The heading of the section that follows a group which is not drawn, else the one before it, else the heading of the groups in the graph. */
  private heading(part: Part): HTMLElement | null {
    const host = this.host.nativeElement, at = PARTS.indexOf(part);
    for (const p of [...PARTS.slice(at + 1), ...PARTS.slice(0, at).reverse()]) {
      const h = host.querySelector<HTMLElement>(`.rel-paged[data-part="${p}"] h3`);
      if (h) return h;
    }
    return host.querySelector<HTMLElement>('.rel-sec h3');
  }

  /** A read that fails or does not answer in time is its group's error state, never an error of the whole tab. */
  private giveUp(from: Shown | null): (o: Observable<PartState>) => Observable<PartState> {
    return (o) => o.pipe(
      timeout(WAIT_GIVE_UP_MS),
      catchError((err: unknown) => of<PartState>({
        kind: 'failed', reason: err instanceof TimeoutError ? gaveUpText(this.transloco) : loadFailureText(this.transloco, err), ...(from ? { kept: from } : {}),
      })),
    );
  }

  /** The facts or chrono entries that mention the record, a page at a time from where `from` stopped; the count is how many the server holds. */
  private linked(space: string, id: string, part: 'facts' | 'chrono', from: Shown | null): Observable<PartState> {
    // the link list is read for the first page only: Show more is given the ids that page answered and reads just the next page of records
    const skip = from?.sent ?? 0, known = from?.ids;
    const page$: Observable<LinkedPage<Row>> = part === 'facts'
      ? linkedFactsPage(this.http, space, id, skip, RELATIONS_PAGE_SIZE, known).pipe(map((p) => ({ ...p, rows: p.rows.map((f): Row => ({ id: f._id, label: '', name: f.fact, kind: '' })) })))
      : linkedChronoPage(this.http, space, id, skip, RELATIONS_PAGE_SIZE, known).pipe(map((p) => ({ ...p, rows: p.rows.map((c): Row => ({ id: c._id, label: '', name: c.title, kind: '' })) })));
    return page$.pipe(map((p): PartState => ({
      kind: 'shown', rows: [...(from?.rows ?? []), ...p.rows], count: p.total, sent: p.sent, total: p.total, more: p.sent < p.total, reading: false, ids: p.ids,
    })));
  }

  /**
   * Record `i`'s edges in `direction` that its cloud does not hold, read page by page from where `from` stopped (or from the first), until a
   * page of them is read, the edges the cloud's count leaves are all listed, the edges run out, or `MAX_PAGES_PER_READ` pages were read. The cloud
   * was read before this, so its count of the record's edges can be stale: Show more stays while the server has edges unread, and the count is
   * the server's total less the cloud's edges until every edge is read, then the rows listed.
   */
  private edges(cloud: GraphCloud, i: number, space: string, id: string, direction: RelationDirection, from: Shown | null): Observable<PartState> {
    const near = new Set<string>();
    let held = 0;
    for (let k = cloud.neighbourStart[i] ?? 0, end = cloud.neighbourStart[i + 1] ?? 0; k < end; k++) {
      const e = cloud.neighbourEdge[k] ?? 0;
      if ((direction === 'out') !== (cloud.src[e] === i)) continue;
      held++;
      const v = cloud.neighbours[k] ?? 0;
      near.add(kindKeyOf(RECORD_KINDS[cloud.kind[v] ?? 0] ?? 'entity', cloud.ids[v] ?? ''));
    }
    const base = from?.rows.length ?? 0;
    // the cloud holds a far record of every kind: it is in the cloud when its kind and id are, never by its id alone (D-F2)
    const self = kindKeyOf(RECORD_KINDS[cloud.kind[i] ?? 0] ?? 'entity', id);
    const outside = (r: Relation): boolean => { const key = kindKeyOf(r.otherKind, r.otherId); return key === self || !near.has(key); };
    const step = (skip: number, rows: readonly Row[], pages: number): Observable<PartState> =>
      relationsPage(this.http, space, id, direction, skip, RECORD_KINDS[cloud.kind[i] ?? 0] ?? 'entity').pipe(switchMap((page) => {
        const sent = skip + page.relations.length;
        // a relation written between two page reads shifts the order, so a later page can repeat an edge already listed: it is listed once
        const kept = [...rows], listed = new Set(rows.map((r) => r.id));
        for (const r of page.relations) {
          if (!outside(r) || listed.has(r.edge._id)) continue;
          listed.add(r.edge._id);
          kept.push({ id: r.edge._id, label: r.edge.label, name: r.otherName, kind: r.otherKind });
        }
        const left = page.relations.length > 0 && sent < page.total;
        const unheld = page.total - held;
        if (left && kept.length - base < RELATIONS_PAGE_SIZE && kept.length < unheld && pages + 1 < MAX_PAGES_PER_READ) return step(sent, kept, pages + 1);
        const count = left ? Math.max(kept.length, unheld) : kept.length;
        return of<PartState>({ kind: 'shown', rows: kept, count, sent, total: page.total, more: left, reading: false });
      }));
    return from ? step(from.sent, from.rows, 0) : step(0, [], 0);
  }
}
