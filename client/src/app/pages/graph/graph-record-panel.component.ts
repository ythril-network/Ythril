import { AfterViewInit, ChangeDetectionStrategy, Component, DestroyRef, ElementRef, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { TimeoutError, catchError, map, of, timeout, type Observable } from 'rxjs';
import { AuthApi } from '../../core/auth-api.service';
import { BrainApi } from '../../core/brain-api.service';
import { FilesApi } from '../../core/files-api.service';
import { RECORD_KINDS, type RecordKind } from '../../core/graph-cloud/record-kinds';
import { LatestWins } from '../../core/latest-wins';
import { loadFailureText } from '../../core/load-failure-text';
import { PluralText } from '../../core/plural-text.service';
import { prefersReducedMotion } from '../../core/prefers-reduced-motion';
import { canWriteAnywhere } from '../../core/token-capability';
import { WAIT_GIVE_UP_MS } from '../../core/wait-give-up';
import type { GraphCloud } from '../../core/graph-cloud/cloud';
import { EntryPopupComponent } from '../../shared/entry-popup.component';
import { ErrorStateComponent } from '../../shared/error-state.component';
import { PhIconComponent } from '../../shared/ph-icon.component';
import { rovingIndex } from '../../shared/roving-focus';
import { GRAPH_PHONE_MAX_WIDTH } from './graph-cloud.styles';
import { GraphRecordDataComponent, type ShownRecord } from './graph-record-data.component';
import { GraphRecordRelationsComponent } from './graph-record-relations.component';
import { gaveUpText } from './graph-load-watch';
import { GraphRecordRowComponent } from './graph-record-row.component';

/** What the cloud knows of a picked record, enough for the panel's header before the record is read. */
export interface PanelRecord {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly relations: number;
  /** The space that holds the record: the cloud's own, or on a personal view the member it came from. */
  readonly space: string;
  /** Which kind of record it is (bundle-443): the read and the Data tab follow it. Absent: an entity. */
  readonly kind?: RecordKind;
}

/** A record as its read answered it: its id, and the fields the Data tab shows. */
type ReadRecord = ShownRecord & { readonly _id?: string; readonly name?: string };

/** The record editor's type for each kind it opens; a file is not opened there. */
const EDITOR_TYPE: Readonly<Record<RecordKind, 'entity' | 'fact' | 'chrono' | null>> = { entity: 'entity', fact: 'fact', chrono: 'chrono', file: null };

/** A record as an edit through the panel's editor saved it: what the cloud takes for that record's name and type. */
export interface SavedRecord {
  readonly id: string;
  readonly name: string;
  readonly type: string;
}

/**
 * Record `i` of `cloud` as the panel's header shows it: its relations are the edges at it in the graph (its degree, which leaves out an edge to
 * itself and an edge the server left out), its space the member holding it.
 */
export function panelRecordOf(cloud: GraphCloud, i: number): PanelRecord {
  return {
    id: cloud.ids[i] ?? '', name: cloud.names[i] ?? '', type: cloud.types[cloud.type[i] ?? -1] ?? '',
    relations: cloud.degree[i] ?? 0, space: cloud.members[cloud.member[i] ?? -1] ?? cloud.space, kind: RECORD_KINDS[cloud.kind[i] ?? 0] ?? 'entity',
  };
}

type RecordRead =
  | { readonly kind: 'loading' }
  | { readonly kind: 'shown'; readonly entity: ReadRecord }
  | { readonly kind: 'gone' }
  | { readonly kind: 'failed'; readonly reason: string };

let panels = 0;

/** The panel's tabs, in their order: a record's data and its relations are two tabs, never one long view (D-97). */
type Tab = 'data' | 'relations';
const TABS: readonly Tab[] = ['data', 'relations'];

/**
 * The record panel a pick in the Graph tab's cloud opens (Q-1077; row B4 of the f48 decomposition, mockup C, D-97). One header over two tabs,
 * Data and Relations (Q-1078, row C1), a tablist whose Left and Right keys switch them; one tab panel shows at a time, and the Relations tab is
 * made only while it shows, so its reads start when the reader opens it. A record picked from the Relations tab is asked of the cloud (`pick`),
 * which picks it as a click on its dot does.
 *
 * The header renders from the cloud at once (type, relation count, name) with Open in Brain, Copy name and close; the Data tab fills from the
 * record's read. Open in Brain opens the record in Brain's record editor (the entry popup Brain's tables and today's graph open), so it waits
 * for the read; close asks the cloud to deselect, which clears the pick as a click on empty space does.
 *
 * What it prevents:
 * - A slow first read filling the panel of a later pick: every read goes through one `LatestWins` slot, so a new pick cancels the read in
 *   flight, and its answer never arrives.
 * - A record deleted since the cloud loaded read as a failure or a blank tab: it is read by id through the filter door, which answers an empty
 *   list for a gone record, and that is a state message; only a refused or failed read is an error with Retry.
 * - A read that never answers showing "Reading the record" for good: it gives up after `WAIT_GIVE_UP_MS`, as the cloud's read does, into the
 *   failed state with Retry.
 * - A header, a Copy name and a cloud that keep the name a record had before an edit: the header takes the name and type the read answers, and
 *   a read that follows a save (`saved` or `savedWithWarnings` of the editor) tells the cloud (`saved`), which renames and retypes that record.
 * - An editor that opens read-only for a moment: the permission to edit is read once when the panel is made, not when the editor opens.
 * - A pick from the Relations tab that drops the focus to the page, or leaves it on an entry that now names another record: the focus moves to
 *   the record's heading and a polite live region says which record is shown.
 * - A record that opens out of sight: the panel scrolls itself into view when it opens (`block: 'nearest'`). On a phone it is a bottom
 *   sheet over the lower part of the stage (Q-1080), so the scroll moves the page only by the part of the sheet under the fold and the
 *   cloud's upper part stays in view; the sheet's grip, a button with aria-expanded, raises it to full height and back.
 */
@Component({
  selector: 'app-graph-record-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslocoPipe, PhIconComponent, ErrorStateComponent, EntryPopupComponent, GraphRecordDataComponent, GraphRecordRelationsComponent, GraphRecordRowComponent],
  host: { '[class.sheet-full]': 'sheetFull()' },
  styles: [`
    :host { display: flex; flex-direction: column; min-height: 0; overflow: auto; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-surface); }
    .rec-head { position: sticky; top: 0; z-index: 1; padding: 12px 14px; border-bottom: 1px solid var(--border); background: var(--bg-surface); }
    .rec-top { display: flex; align-items: center; gap: 8px; }
    .rec-type { min-width: 0; white-space: normal; overflow-wrap: anywhere; }
    .rec-relations { flex-shrink: 0; color: var(--text-muted); font-size: 12px; font-variant-numeric: tabular-nums; white-space: nowrap; }
    .rec-close { flex-shrink: 0; margin-left: auto; display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; border: 1px solid transparent;
      border-radius: var(--radius-md); background: none; color: var(--text-muted); cursor: pointer; }
    .rec-close:hover { border-color: var(--border); color: var(--text-primary); }
    .rec-name { margin: 10px 0 0; font: 600 15px/1.35 var(--font-mono, ui-monospace, Consolas, monospace); color: var(--text-primary); overflow-wrap: anywhere; }
    .rec-acts { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 12px; }
    .rec-acts button { font: inherit; font-size: 12.5px; color: var(--text-primary); background: var(--bg-surface); border: 1px solid var(--border);
      border-radius: var(--radius-md); padding: 3px 10px; cursor: pointer; }
    .rec-acts button:hover:not(:disabled) { border-color: var(--text-muted); }
    .rec-acts button:disabled { opacity: 0.55; cursor: default; }
    .rec-open { border-color: color-mix(in srgb, var(--accent) 55%, var(--border)) !important; }
    button:focus-visible, .rec-name:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .rec-tabs { display: flex; gap: 4px; padding: 0 14px; border-bottom: 1px solid var(--border); }
    .rec-tabs button { padding: 7px 10px; border: 0; border-bottom: 2px solid transparent; background: none; color: var(--text-secondary); font: inherit; font-size: 12.5px; cursor: pointer; }
    .rec-tabs button[aria-selected='true'] { border-bottom-color: var(--accent); color: var(--text-primary); }
    .rec-state { margin: 0; padding: 16px 14px; color: var(--text-muted); font-size: 13px; }
    .rec-hood { margin: 0; padding: 10px 14px 14px; border-top: 1px solid var(--border); }
    .rec-hood summary { min-height: 24px; cursor: pointer; font-size: 12.5px; color: var(--text-secondary); }
    .rec-hood summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .rec-hood-list { list-style: none; margin: 6px 0 0; padding: 0; }
    .rec-hood-more { margin: 6px 0 0; font-size: 12px; color: var(--text-muted); }
    .rec-grip { display: none; }
    @media (max-width: ${GRAPH_PHONE_MAX_WIDTH}px) {
      .rec-grip { display: flex; justify-content: center; align-items: center; position: sticky; top: 0; z-index: 2; width: 100%; height: 20px; padding: 0;
        border: 0; border-radius: 14px 14px 0 0; background: var(--bg-surface); cursor: pointer; }
      .rec-grip-bar { display: block; width: 36px; height: 4px; border-radius: 2px; background: var(--text-muted); }
      .rec-head { top: 20px; padding-top: 4px; }
    }
  `],
  template: `
    <section class="rec" [attr.aria-label]="'graph.record.label' | transloco: { name: head().name }">
      <button type="button" class="rec-grip" [attr.aria-label]="'graph.record.sheetFull' | transloco" [attr.aria-expanded]="sheetFull()"
        (click)="sheetFull.set(!sheetFull())"><span class="rec-grip-bar" aria-hidden="true"></span></button>
      <header class="rec-head">
        <div class="rec-top">
          <span class="badge rec-type">{{ head().type }}</span>
          <span class="rec-relations">{{ relationsText() }}</span>
          <button type="button" class="rec-close" [attr.aria-label]="'graph.record.close' | transloco" (click)="closed.emit()"><ph-icon name="x" [size]="16" /></button>
        </div>
        <h2 class="rec-name" tabindex="-1">{{ head().name }}</h2>
        <span class="sr-only rec-picked" aria-live="polite">{{ pickedAnnouncement() }}</span>
        <div class="rec-acts">
          <button type="button" class="rec-open" [disabled]="read().kind !== 'shown' || !editorType()" (click)="open()">{{ 'graph.record.openInBrain' | transloco }}</button>
          <button type="button" class="rec-copy" (click)="copyName()">{{ copyLabel() | transloco }}</button>
          <span class="sr-only" aria-live="polite">{{ copied() === 'idle' ? '' : (copyLabel() | transloco) }}</span>
        </div>
      </header>
      <div class="rec-tabs" role="tablist" [attr.aria-label]="'graph.record.tabs' | transloco" (keydown)="onTabKey($event)">
        @for (t of tabs; track t) {
          <button type="button" role="tab" [id]="tabIds[t]" [attr.aria-selected]="tab() === t" [attr.tabindex]="tab() === t ? 0 : -1"
            [attr.aria-controls]="bodyIds[t]" (click)="tab.set(t)">{{ tabKeys[t] | transloco }}</button>
        }
      </div>
      <div role="tabpanel" [id]="bodyIds.data" [attr.aria-labelledby]="tabIds.data" [hidden]="tab() !== 'data'">
        @switch (read().kind) {
          @case ('loading') { <p class="rec-state" role="status">{{ 'graph.record.loading' | transloco }}</p> }
          @case ('gone') { <p class="rec-state rec-gone" role="status">{{ 'graph.record.gone' | transloco }}</p> }
          @case ('failed') { <app-error-state [message]="'graph.record.readFailed' | transloco" [reason]="failedReason()" (retry)="load(record())" /> }
          @default { @if (shown(); as e) { <app-graph-record-data [entity]="e" [kind]="kind()" /> } }
        }
      </div>
      <div role="tabpanel" [id]="bodyIds.relations" [attr.aria-labelledby]="tabIds.relations" [hidden]="tab() !== 'relations'">
        @if (tab() === 'relations') {
          <app-graph-record-relations [cloud]="cloud()" [index]="index()" [space]="record().space" (pick)="onRelationPick($event)" (pickEdge)="pickEdge.emit($event)" />
        }
      </div>
      @if (members(); as hood) {
        @if (hood.length > 0) {
          <details class="rec-hood">
            <summary>{{ 'graph.record.neighbourhood' | transloco: { count: hoodCount() } }}</summary>
            <ul class="rec-hood-list">
              @for (i of hood; track i) {
                <li><app-graph-record-row [cloud]="cloud()" [index]="i" [current]="i === index()" (press)="onRelationPick($event)" /></li>
              }
            </ul>
            @if (hoodNotListed() > 0) { <p class="rec-hood-more">{{ hoodMoreText() }}</p> }
          </details>
        }
      }
    </section>
    @if (editing(); as e) {
      <app-entry-popup [record]="e" [recordType]="editorType() ?? 'entity'" [spaceId]="record().space" [canEdit]="canEdit()"
        (closed)="editing.set(null)" (saved)="afterSave()" (savedWithWarnings)="afterWarnings()" />
    }
  `,
})
export class GraphRecordPanelComponent implements AfterViewInit {
  private readonly brain = inject(BrainApi);
  private readonly files = inject(FilesApi);
  private readonly auth = inject(AuthApi);
  private readonly transloco = inject(TranslocoService);
  private readonly plural = inject(PluralText);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly slot = new LatestWins(inject(DestroyRef));
  /** The record the panel is showing, by space and id: a change of the record's name or type alone is not a new record, and reads nothing. */
  private shownKey = '';
  /** The read in flight (or the next one) follows a save: its answer is what the cloud is told. */
  private followsSave = false;

  readonly record = input.required<PanelRecord>();
  /** The cloud the record was picked in, and its index there: the Relations tab lists the record's relations from it. */
  readonly cloud = input.required<GraphCloud>();
  readonly index = input.required<number>();
  /**
   * The records in view for this pick (`recordsInView`, the open record first): the Neighbourhood list, the same array the tab's screen-reader
   * list names, so every record named there is a button here (R28, challenge F9). Null or empty: no Neighbourhood section.
   */
  readonly members = input<Int32Array | null>(null);
  /** How many records the neighbourhood shows before the list's cap; the heading counts these, not the listed ones (review-c 3). Null: the list's length. */
  readonly memberCount = input<number | null>(null);
  protected readonly hoodCount = computed(() => Math.max(this.memberCount() ?? 0, this.members()?.length ?? 0));
  protected readonly hoodNotListed = computed(() => this.hoodCount() - (this.members()?.length ?? 0));
  protected readonly hoodMoreText = computed(() => this.plural.text('graph.cloud.panel.more', this.hoodNotListed()));
  /** The panel opened from a side list: its heading takes the focus when it is made, so the focus is not lost with the row that held it (challenge F8). */
  readonly takeFocus = input(false);
  /** A record the Relations tab asks to pick, by its index in the cloud. */
  readonly pick = output<number>();
  /** A line a relation row's open-edge button asks to open, by its index in the cloud (bundle-443, C-F5). */
  readonly pickEdge = output<number>();
  readonly closed = output<void>();
  /** The record as an edit through the editor saved it, once its read after the save answered. */
  readonly saved = output<SavedRecord>();

  protected readonly tabs = TABS;
  protected readonly tabKeys: Readonly<Record<Tab, string>> = { data: 'graph.record.tab.data', relations: 'graph.record.tab.relations' };
  private readonly n = ++panels;
  protected readonly tabIds: Readonly<Record<Tab, string>> = { data: `graph-record-tab-data-${this.n}`, relations: `graph-record-tab-relations-${this.n}` };
  protected readonly bodyIds: Readonly<Record<Tab, string>> = { data: `graph-record-body-data-${this.n}`, relations: `graph-record-body-relations-${this.n}` };
  /** The tab shown; it stays when the reader picks another record, so walking from record to record keeps the Relations tab open. */
  protected readonly tab = signal<Tab>('data');
  /** On a phone the panel is a bottom sheet (Q-1080): raised to full height by its grip while this is set; it stays for the next pick. */
  protected readonly sheetFull = signal(false);
  protected readonly read = signal<RecordRead>({ kind: 'loading' });
  protected readonly copied = signal<'idle' | 'copied' | 'failed'>('idle');
  protected readonly editing = signal<Record<string, unknown> | null>(null);
  protected readonly canEdit = signal(false);
  /** The name and type the record's read last answered: they outrank the cloud's, which was read when the cloud loaded. */
  private readonly named = signal<{ name: string; type: string } | null>(null);

  protected readonly head = computed(() => this.named() ?? this.record());
  protected readonly kind = computed<RecordKind>(() => this.record().kind ?? 'entity');
  /** The record editor's type for this kind, or null for a file, which Open in Brain does not open. */
  protected readonly editorType = computed(() => EDITOR_TYPE[this.kind()]);
  protected readonly relationsText = computed(() => this.plural.text('graph.record.relations', this.record().relations));
  protected readonly shown = computed(() => { const r = this.read(); return r.kind === 'shown' ? r.entity : null; });
  protected readonly failedReason = computed(() => { const r = this.read(); return r.kind === 'failed' ? r.reason : ''; });
  /** What a screen reader is told after a pick from the Relations tab: which record the panel shows now. */
  protected readonly pickedAnnouncement = signal('');
  protected readonly copyLabel = computed(() => ({ idle: 'graph.record.copyName', copied: 'graph.record.copied', failed: 'graph.record.copyFailed' })[this.copied()]);

  constructor() {
    effect(() => {
      const r = this.record();
      untracked(() => {
        const key = `${r.space}\u0000${r.kind ?? 'entity'}\u0000${r.id}`;
        if (key === this.shownKey) return;
        this.shownKey = key;
        this.named.set(null);
        this.followsSave = false;
        this.copied.set('idle');
        this.editing.set(null);
        this.load(r);
      });
    });
    // Only greys the editor out: every write it enables is checked again by the server per space and area. Read once, so the editor never opens read-only first.
    this.auth.getMe().pipe(catchError(() => of(null)), takeUntilDestroyed()).subscribe((me) => this.canEdit.set(canWriteAnywhere(me?.rights ?? null)));
  }

  /** A pick brings the panel into view: on a phone the sheet's lower part may be under the fold when the page is scrolled up. */
  ngAfterViewInit(): void {
    this.host.nativeElement.scrollIntoView?.({ block: 'nearest', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    if (this.takeFocus()) this.host.nativeElement.querySelector<HTMLElement>('.rec-name')?.focus();
  }

  /** Read `r` by id from the space that holds it; a pick that comes before the answer cancels it, and one that never comes is given up on. */
  protected load(r: PanelRecord): void {
    this.read.set({ kind: 'loading' });
    this.slot.run(this.readOf(r).pipe(timeout(WAIT_GIVE_UP_MS)), {
      next: (e) => this.answered(r, e),
      error: (err) => this.read.set({ kind: 'failed', reason: err instanceof TimeoutError ? gaveUpText(this.transloco) : loadFailureText(this.transloco, err) }),
    });
  }

  /**
   * Record `r` read from its own kind's collection (D-F6): an entity and a fact or a chrono entry by id through the filter door, a file through
   * the files client by its path (its metadata, then its links). A record of one kind is never read as another, so a fact with an entity's id
   * shows the fact.
   */
  private readOf(r: PanelRecord): Observable<ReadRecord | null> {
    const kind = r.kind ?? 'entity';
    if (kind === 'file') return this.files.getFileMeta(r.space, r.id);
    if (kind === 'entity') return this.brain.getEntitiesByIds(r.space, [r.id]).pipe(map((a) => a.entities.find((e) => e._id === r.id) ?? null));
    return this.brain.getRecordsByIds<ReadRecord>(r.space, kind === 'fact' ? 'facts' : 'chrono', [r.id]).pipe(map((rows) => rows.find((x) => x._id === r.id) ?? null));
  }

  private answered(r: PanelRecord, e: ReadRecord | null): void {
    this.read.set(e ? { kind: 'shown', entity: e } : { kind: 'gone' });
    // the header takes an entity's name and type from its read; another kind keeps the cloud's name (a fact's whole statement is on the Data tab)
    if (!e || (r.kind ?? 'entity') !== 'entity') return;
    const type = e.type ?? '', name = e.name ?? '';
    this.named.set({ name, type });
    if (this.followsSave) { this.followsSave = false; this.saved.emit({ id: r.id, name, type }); }
  }

  protected open(): void {
    const e = this.shown();
    if (e) this.editing.set(e as unknown as Record<string, unknown>);
  }

  protected afterSave(): void {
    this.editing.set(null);
    this.afterWarnings();
  }

  /** The record is saved (the editor stays open for what it warns of): read it again, and tell the cloud what it now is. */
  protected afterWarnings(): void {
    this.followsSave = true;
    this.load(this.record());
  }

  /**
   * A record picked from the Relations tab or the Neighbourhood list: the entry that held the focus names the record before it, and goes when
   * the next record has no such entry, which drops the focus to the page. So the focus moves to the record's heading, and the record now shown
   * is announced.
   */
  protected onRelationPick(v: number): void {
    // the open record's own row: it is shown already, so nothing is announced, moved or picked again (review-c 8)
    if (v === this.index()) return;
    this.pickedAnnouncement.set(this.transloco.translate('graph.record.rel.picked', { name: this.cloud().names[v] ?? '' }));
    this.host.nativeElement.querySelector<HTMLElement>('.rec-name')?.focus();
    this.pick.emit(v);
  }

  /** The tablist's keys: Left and Right move to the tab before and after (round), Home and End to the first and last; the focus follows. */
  protected onTabKey(ev: KeyboardEvent): void {
    const to = rovingIndex(ev.key, TABS.indexOf(this.tab()), TABS.length, { axis: 'horizontal', wrap: true });
    if (to < 0) return;
    ev.preventDefault();
    const next = TABS[to] ?? 'data';
    this.tab.set(next);
    this.host.nativeElement.querySelector<HTMLElement>(`#${this.tabIds[next]}`)?.focus();
  }

  /** The clipboard is absent outside a secure context and can be refused: either says Copy failed, never nothing. */
  protected async copyName(): Promise<void> {
    try {
      if (!navigator.clipboard) throw new Error('no clipboard');
      await navigator.clipboard.writeText(this.head().name);
      this.copied.set('copied');
    } catch {
      this.copied.set('failed');
    }
  }
}
