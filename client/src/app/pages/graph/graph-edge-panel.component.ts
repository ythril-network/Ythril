import { AfterViewInit, ChangeDetectionStrategy, Component, DestroyRef, ElementRef, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { TimeoutError, catchError, map, of, timeout } from 'rxjs';
import type { Edge } from '../../core/api.types';
import { AuthApi } from '../../core/auth-api.service';
import { filterCall } from '../../core/filter-call';
import { EDGE_LINE, kindAt, type GraphCloud } from '../../core/graph-cloud/cloud';
import { endKindFilter } from '../../core/graph-cloud/entity-end';
import { LatestWins } from '../../core/latest-wins';
import { loadFailureText } from '../../core/load-failure-text';
import { pageTranslator } from '../../core/page-translator';
import { canWriteAnywhere } from '../../core/token-capability';
import { WAIT_GIVE_UP_MS } from '../../core/wait-give-up';
import { EntryPopupComponent } from '../../shared/entry-popup.component';
import { ErrorStateComponent } from '../../shared/error-state.component';
import { InstantComponent } from '../../shared/instant.component';
import { PhIconComponent } from '../../shared/ph-icon.component';
import { PropertiesViewComponent } from '../../shared/properties-view.component';
import { lineWord } from './graph-cloud-lines';
import { gaveUpText } from './graph-load-watch';

/** The most edges of one pair and label the panel reads to find the line's place among them; past it the panel says it cannot tell which. */
export const SAME_PAIR_READ_LIMIT = 1000;

/** More edges join the pair than the panel reads: the line's place among them cannot be told. A class of its own, so the panel says it in the page's words. */
class TooManyEdgesError extends Error {}

/** Where line `e` of `cloud` is read: its member, its ends with their kinds, its label, and its ordinal among the same (member, ends, label). */
export interface EdgeAddress {
  readonly space: string;
  readonly filter: Readonly<Record<string, unknown>>;
  /** The line's place among the edges of that member, pair and label, counted in `_id` order, from 0. */
  readonly ordinal: number;
}

/**
 * The read of edge line `e` (D-F1): through the member that holds its start record (a personal view's cloud draws every member's edges), with
 * the kind of each end (an entity's is absent or `entity`, so a fact with an entity's id is not that entity and the filter names both ends), and
 * its ordinal among the cloud's edges of the same member, ends and label, so a pair joined twice under one label opens the edge the reader clicked.
 */
export function edgeAddress(cloud: GraphCloud, e: number): EdgeAddress {
  const a = cloud.src[e] ?? 0, b = cloud.dst[e] ?? 0, label = cloud.label[e] ?? 0;
  const filter = { from: cloud.ids[a] ?? '', to: cloud.ids[b] ?? '', label: cloud.labels[label] ?? '', fromKind: endKindFilter(kindAt(cloud, a)), toKind: endKindFilter(kindAt(cloud, b)) };
  let ordinal = 0;
  // the same start and end index is the same member, kind and id: the ordinal counts the edges before it of that pair and label
  for (let k = 0; k < e; k++) if (cloud.src[k] === a && cloud.dst[k] === b && cloud.label[k] === label && cloud.edgeKind[k] === EDGE_LINE) ordinal++;
  return { space: cloud.members[cloud.member[a] ?? -1] ?? cloud.space, filter, ordinal };
}

/** Stored ids in the store's order, which is code point order: UTF-16's `<` disagrees with it above U+D7FF. */
function byCodePoint(a: string, b: string): number {
  const x = Array.from(a), y = Array.from(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = (x[i]?.codePointAt(0) ?? 0) - (y[i]?.codePointAt(0) ?? 0);
    if (d !== 0) return d;
  }
  return x.length - y.length;
}

/**
 * The edge of `ordinal` among `edges` in `_id` order, the order the cloud lists its lines in; null when there is none. The filter door answers
 * newest landing first and takes no `_id` sort, so the order is made here, over every edge of the pair and label.
 */
export function edgeAtOrdinal<T extends { readonly _id: string }>(edges: readonly T[], ordinal: number): T | null {
  return [...edges].sort((p, q) => byCodePoint(p._id, q._id))[ordinal] ?? null;
}

type EdgeRead =
  | { readonly kind: 'loading' }
  | { readonly kind: 'shown'; readonly edge: Edge }
  | { readonly kind: 'gone' }
  | { readonly kind: 'failed'; readonly reason: string }
  /** A link line: nothing to read, the cloud says all there is. */
  | { readonly kind: 'link' };

/**
 * The edge panel of the Graph tab (bundle-443, Q-1091; design revision 2: D-F1, C-F5): a click on a line, or a relation row's open-edge button,
 * opens it in the record panel's slot. It shows the line's word (an edge's label, a link's class word, never the frozen class token), both ends
 * as buttons that pick their record, and once the edge is read its properties, its dates and Open in Brain, which opens it in Brain's record
 * editor as an edge.
 *
 * What it prevents:
 * - Another member's edge, or the edge to a fact's entity twin, shown for the line clicked: the read names its member and both end kinds
 *   (`edgeAddress`).
 * - The other of two edges of one pair and label shown for the line clicked: the cloud counts them in `_id` order and the filter door answers
 *   newest first with no `_id` sort, so the panel reads every edge of the pair and label and takes the line's ordinal among them in `_id` order
 *   itself (`edgeAtOrdinal`).
 * - A late answer filling the next line's panel: the read goes through one `LatestWins` slot; one that never answers gives up after
 *   `WAIT_GIVE_UP_MS` into the failed state with Retry.
 * - Open in Brain on nothing: it waits for the read, and a link line, which is not an edge record, has none.
 */
@Component({
  selector: 'app-graph-edge-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslocoPipe, PhIconComponent, ErrorStateComponent, EntryPopupComponent, InstantComponent, PropertiesViewComponent],
  styles: [`
    :host { display: flex; flex-direction: column; min-height: 0; overflow: auto; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-surface); }
    .edge-head { padding: 12px 14px; border-bottom: 1px solid var(--border); }
    .edge-top { display: flex; align-items: center; gap: 8px; }
    .edge-close { flex-shrink: 0; margin-left: auto; display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; border: 1px solid transparent;
      border-radius: var(--radius-md); background: none; color: var(--text-muted); cursor: pointer; }
    .edge-close:hover { border-color: var(--border); color: var(--text-primary); }
    .edge-label { margin: 10px 0 0; font: 600 15px/1.35 var(--font-mono, ui-monospace, Consolas, monospace); color: var(--text-primary); overflow-wrap: anywhere; }
    .edge-ends { display: flex; flex-direction: column; gap: 4px; margin-top: 10px; }
    .edge-end { display: flex; align-items: center; gap: 6px; width: 100%; padding: 4px 6px; border: 1px solid var(--border); border-radius: var(--radius-md);
      background: var(--bg-surface); color: var(--text-primary); font: inherit; font-size: 12.5px; text-align: left; cursor: pointer; }
    .edge-end:hover { border-color: var(--text-muted); }
    .edge-arrow { color: var(--text-muted); }
    .edge-end-name { min-width: 0; overflow-wrap: anywhere; }
    .edge-acts { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 12px; }
    .edge-acts button { font: inherit; font-size: 12.5px; color: var(--text-primary); background: var(--bg-surface); border: 1px solid var(--border);
      border-radius: var(--radius-md); padding: 3px 10px; cursor: pointer; }
    .edge-acts button:disabled { opacity: 0.55; cursor: default; }
    button:focus-visible, .edge-label:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .edge-dates { display: flex; flex-wrap: wrap; gap: 4px 16px; padding: 10px 14px; border-bottom: 1px solid var(--border); font-size: 12px; }
    .edge-k { color: var(--text-muted); margin-right: 6px; }
    .edge-sec { padding: 12px 14px; }
    .edge-sec h3 { margin: 0 0 8px; font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.05em; color: var(--text-muted); }
    .edge-state, .edge-help { margin: 0; padding: 12px 14px; color: var(--text-muted); font-size: 12.5px; }
  `],
  template: `
    <section class="edge" [attr.aria-label]="word()">
      <header class="edge-head">
        <div class="edge-top">
          <span class="badge">{{ (link() ? 'graph.edge.kindLink' : 'graph.edge.kindEdge') | transloco }}</span>
          <button type="button" class="edge-close" [attr.aria-label]="'graph.record.close' | transloco" (click)="closed.emit()"><ph-icon name="x" [size]="16" /></button>
        </div>
        <h2 class="edge-label" tabindex="-1">{{ word() }}</h2>
        <div class="edge-ends">
          <button type="button" class="edge-end" [attr.aria-label]="'graph.edge.endFrom' | transloco: { name: nameOf(from()) }" (click)="pick.emit(from())"><span class="edge-arrow" aria-hidden="true">●</span><span class="edge-end-name">{{ nameOf(from()) }}</span></button>
          <button type="button" class="edge-end" [attr.aria-label]="'graph.edge.endTo' | transloco: { name: nameOf(to()) }" (click)="pick.emit(to())"><span class="edge-arrow" aria-hidden="true">→</span><span class="edge-end-name">{{ nameOf(to()) }}</span></button>
        </div>
        @if (!link()) {
          <div class="edge-acts">
            <button type="button" class="edge-open" [disabled]="read().kind !== 'shown'" (click)="open()">{{ 'graph.record.openInBrain' | transloco }}</button>
          </div>
        }
      </header>
      @if (help()) { <p class="edge-help">{{ 'graph.cloud.help.edge' | transloco }}</p> }
      @switch (read().kind) {
        @case ('loading') { <p class="edge-state" role="status">{{ 'graph.record.loading' | transloco }}</p> }
        @case ('gone') { <p class="edge-state" role="status">{{ 'graph.record.gone' | transloco }}</p> }
        @case ('failed') { <app-error-state [message]="'graph.record.readFailed' | transloco" [reason]="failedReason()" (retry)="load()" /> }
        @case ('shown') {
          @if (shown(); as e) {
            <div class="edge-dates">
              <span><span class="edge-k">{{ 'graph.data.created' | transloco }}</span><app-instant [value]="e.createdAt" /></span>
              <span><span class="edge-k">{{ 'graph.data.updated' | transloco }}</span><app-instant [value]="e.updatedAt" /></span>
            </div>
            @if (e.properties) {
              <section class="edge-sec"><h3>{{ 'common.form.properties' | transloco }}</h3><app-properties-view [properties]="e.properties" /></section>
            }
          }
        }
      }
    </section>
    @if (editing(); as e) {
      <app-entry-popup [record]="e" recordType="edge" [spaceId]="address().space" [canEdit]="canEdit()" (closed)="editing.set(null)" (saved)="show($event); editing.set(null)" (savedWithWarnings)="show($event)" />
    }
  `,
})
export class GraphEdgePanelComponent implements AfterViewInit {
  private readonly http = inject(HttpClient);
  private readonly transloco = inject(TranslocoService);
  /** Says a key in the language the page shows, and moves when the words arrive: the line's word is computed, so it must read it. */
  private readonly say = pageTranslator();
  private readonly slot = new LatestWins(inject(DestroyRef));
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  readonly cloud = input.required<GraphCloud>();
  /** The line's index in the cloud's `src`/`dst`. */
  readonly edge = input.required<number>();
  /** The app's Help setting is on. */
  readonly help = input(false);
  /** The panel was opened from a list (a relation row's open-edge button): its label takes the focus the row held, which went with the record panel. */
  readonly takeFocus = input(false);
  /** An end's record, by its index in the cloud, to be picked. */
  readonly pick = output<number>();
  readonly closed = output<void>();

  protected readonly from = computed(() => this.cloud().src[this.edge()] ?? 0);
  protected readonly to = computed(() => this.cloud().dst[this.edge()] ?? 0);
  protected readonly link = computed(() => this.cloud().edgeKind[this.edge()] !== EDGE_LINE);
  protected readonly word = computed(() => lineWord(this.cloud(), this.edge(), (k) => this.say(k)));
  protected readonly address = computed(() => edgeAddress(this.cloud(), this.edge()));
  protected readonly read = signal<EdgeRead>({ kind: 'loading' });
  protected readonly shown = computed(() => { const r = this.read(); return r.kind === 'shown' ? r.edge : null; });
  protected readonly failedReason = computed(() => { const r = this.read(); return r.kind === 'failed' ? r.reason : ''; });
  protected readonly editing = signal<Record<string, unknown> | null>(null);
  protected readonly canEdit = signal(false);

  constructor() {
    effect(() => {
      this.cloud(); this.edge();
      untracked(() => { this.editing.set(null); this.load(); });
    });
    // only greys the editor out: every write it enables is checked again by the server
    inject(AuthApi).getMe().pipe(catchError(() => of(null))).subscribe((me) => this.canEdit.set(canWriteAnywhere(me?.rights ?? null)));
  }

  ngAfterViewInit(): void {
    if (this.takeFocus()) this.host.nativeElement.querySelector<HTMLElement>('.edge-label')?.focus();
  }

  protected nameOf(i: number): string { return this.cloud().names[i] ?? ''; }

  /** Read the edge, or for a link line nothing: a link is not an edge record. */
  protected load(): void {
    if (this.link()) { this.read.set({ kind: 'link' }); return; }
    this.read.set({ kind: 'loading' });
    const a = this.address();
    const one = filterCall<{ results: Edge[]; total?: number }>(this.http, { space: a.space, collection: 'edges', filter: a.filter, limit: SAME_PAIR_READ_LIMIT }).pipe(
      map((r) => {
        const rows = r.results ?? [];
        // a place among edges can only be told from all of them: a wrong edge shown is worse than none
        if ((r.total ?? rows.length) > rows.length) throw new TooManyEdgesError();
        return edgeAtOrdinal(rows, a.ordinal);
      }),
      timeout(WAIT_GIVE_UP_MS),
    );
    this.slot.run(one, {
      next: (e) => this.read.set(e ? { kind: 'shown', edge: e } : { kind: 'gone' }),
      error: (err) => this.read.set({ kind: 'failed', reason: this.reasonOf(err) }),
    });
  }

  /** What a failed read says, in the page's words: a give-up, too many edges to tell the line's place among, or the load failure's own text. */
  private reasonOf(err: unknown): string {
    if (err instanceof TimeoutError) return gaveUpText(this.transloco);
    if (err instanceof TooManyEdgesError) return this.transloco.translate('graph.edge.tooMany');
    return loadFailureText(this.transloco, err);
  }

  /** The record as a save in the editor left it: a new label or start gives an edge a new id, so the one read first may be gone. */
  protected show(saved: Record<string, unknown>): void {
    this.read.set({ kind: 'shown', edge: saved as unknown as Edge });
  }

  protected open(): void {
    const e = this.shown();
    if (e) this.editing.set(e as unknown as Record<string, unknown>);
  }
}
