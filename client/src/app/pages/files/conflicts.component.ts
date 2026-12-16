import { Component, ElementRef, Injector, afterNextRender, computed, inject, signal, viewChild, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ConflictRecord } from '../../core/api.types';
import { FilesApi } from '../../core/files-api.service';
import { SpacesApi } from '../../core/spaces-api.service';
import { RouterLink } from '@angular/router';
import { PhIconComponent } from '../../shared/ph-icon.component';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { ToastService } from '../../core/toast.service';
import { ConfirmDialogService } from '../../core/confirm-dialog.service';
import { HscrollTopDirective } from '../../shared/hscroll-top.directive';
import { ErrorStateComponent } from '../../shared/error-state.component';
import { HelpToggleComponent } from '../../shared/help-toggle.component';
import { StatusPillComponent } from '../../shared/status-pill.component';
import { httpErrorReason } from '../../core/http-error';
import { refusalText } from '../../core/refusal-text';
import { LiveAnnouncement } from '../../core/live-announcement';
import { watchMedia } from '../../core/media-query';
import { FILE_REFUSAL_PREFIX } from './file-listing.store';
import { PluralText } from '../../core/plural-text.service';
import { ConflictPaneComponent, type ConflictFailureLine, type MetadataDiffRow } from './conflict-pane.component';

type ResolveAction = 'keep-local' | 'keep-incoming' | 'keep-both' | 'save-to-space';

/**
 * The family of translation keys a refused conflict resolution names: `conflicts.refusal.<code>`. A prefix, not a key: the code
 * arrives with the answer. Its own family and not `files.refusal`, because its sentences are about a CONFLICT ("nothing was
 * moved", "choose another name or space") and the Files page's are about a file the operator moved.
 */
export const CONFLICT_REFUSAL_PREFIX = 'conflicts.refusal';

/** The label of each action, so a sentence that names the action the operator chose says the label and never the code. */
const ACTION_LABEL_KEYS: Record<ResolveAction, string> = {
  'keep-local': 'conflicts.action.keepLocal',
  'keep-incoming': 'conflicts.action.keepIncoming',
  'keep-both': 'conflicts.action.keepBoth',
  'save-to-space': 'conflicts.action.saveToSpace',
};

/** What the polite status says of a resolved METADATA conflict (Q-426): the row only disappears, and what happened to the metadata is told here. */
const METADATA_STATUS_KEYS: Partial<Record<ResolveAction, string>> = {
  'keep-local': 'conflicts.metadata.status.keepMine',
  'keep-incoming': 'conflicts.metadata.status.keepTheirs',
};

/** The widest screen the queue and the pane stack on, one above the other: there a chosen row scrolls the pane into view. */
const PHONE_WIDTH_PX = 760;

/** How far the pane sticks below the top of the scrolling area, and so (twice) how much shorter than the area under the top bar it is capped. */
const PANE_TOP_PX = 12;

/** The copies a row stands for: 1 for a record from before rows stood for several. */
const copiesOf = (c: ConflictRecord): number => c.copies ?? 1;

@Component({
  selector: 'app-conflicts',
  standalone: true,
  imports: [RouterLink, FormsModule, PhIconComponent, TranslocoPipe, HscrollTopDirective, ErrorStateComponent,
    HelpToggleComponent, ConflictPaneComponent, StatusPillComponent],
  styles: [`
    .help-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 16px; }
    .help-row .alert { flex: 1; margin: 0; }
    .split { display: grid; grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr); gap: 16px; align-items: start; }
    .queue { min-width: 0; }
    .conflict-queue tbody tr { cursor: pointer; }
    .conflict-queue tbody tr.chosen td { background: var(--bg-elevated); }
    .conflict-queue tbody tr.chosen td:first-child { box-shadow: inset 3px 0 0 var(--accent); }
    .path-button { padding: 0; border: 0; background: none; color: var(--text-primary); font-family: var(--font-mono); font-size: 12px;
      text-align: left; overflow-wrap: anywhere; cursor: pointer; }
    .unknown { color: var(--text-muted); }
    .copies-chip { margin-left: 6px; }
    /* Capped at the area under the app's top bar (the page scrolls inside it) and scrolling inside, so a long diff cannot push the
       Resolve button below the fold; capped at the whole window, it stood 32 px taller than that area at 1280x800. */
    .conflict-pane { border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--bg-surface); padding: 16px;
      position: sticky; top: ${PANE_TOP_PX}px; max-height: calc(100vh - var(--topbar-height) - ${2 * PANE_TOP_PX}px); overflow-y: auto; }
    .conflict-pane h2 { font-size: 15px; font-weight: 600; margin-bottom: 8px; font-family: var(--font-mono); overflow-wrap: anywhere; }
    /* Pinned to the pane's foot: a long diff scrolls inside the pane, and Resolve stays in sight beside it (re-drive at 1280×800). */
    .pane-actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; border-top: 1px solid var(--border); margin-top: 14px;
      padding-top: 12px; padding-bottom: 4px; position: sticky; bottom: 0; background: var(--bg-surface); }
    @media (max-width: ${PHONE_WIDTH_PX}px) {
      .split { grid-template-columns: minmax(0, 1fr); }
      .conflict-pane { position: static; max-height: none; overflow-y: visible; }
      .pane-actions { position: static; }
    }
  `],
  template: `
    <!-- What a screen reader hears of a resolution: the row just leaves the table. Always in the DOM, because a live region that
         appears together with its text is not announced. -->
    <div class="sr-only" role="status" aria-live="polite">{{ announcement.text() }}</div>

    <div style="display:flex; justify-content:flex-end; margin-bottom:12px;">
      <!-- The Files tab of the Brain: there is no /files route any more, and the old link led to a page that no longer shows the files. -->
      <a routerLink="/brain" [queryParams]="{ tab: 'files' }" class="btn-secondary btn btn-sm"><ph-icon name="arrow-left" [size]="14"/> {{ 'conflicts.backToFiles' | transloco }}</a>
    </div>

    @if (loading()) {
      <div class="loading-overlay"><span class="spinner"></span></div>
    } @else if (loadError() !== null) {
      <!-- Before the empty state, and deliberately: that empty state is a green "All clear", which is the
           worst possible thing to show when we do not actually know whether there are conflicts. -->
      <app-error-state [message]="'conflicts.loadError' | transloco" [reason]="loadError() ?? ''" (retry)="reload()" />
    } @else if (conflicts().length === 0) {
      <div class="empty-state">
        <div class="empty-state-icon"><ph-icon name="check-circle" [size]="48"/></div>
          <!-- Where the focus goes when the last conflict is resolved: a visible heading that says what the page now holds. -->
          <h3 #emptyTitle tabindex="-1">{{ 'conflicts.empty.title' | transloco }}</h3>
          <p>{{ 'conflicts.empty.body' | transloco }}</p>
      </div>
    } @else {
      <div class="help-row">
        <div class="alert alert-warning">{{ 'conflicts.unresolvedCount' | transloco: { count: conflicts().length } }}</div>
        <app-help-toggle label="conflicts.help.pageLabel">{{ 'conflicts.help.page' | transloco }}</app-help-toggle>
      </div>
      @if (truncated()) {
        <div class="alert alert-info" style="margin-bottom:16px;">
          {{ truncatedText(conflicts().length) }}
        </div>
      }

      <!-- Bulk action bar -->
      @if (conflicts().length > 1) {
        <div style="display:flex; align-items:center; gap:8px; margin-bottom:12px; padding:8px 12px; background:var(--bg-secondary); border-radius:8px;">
          <label style="display:flex; align-items:center; gap:4px; cursor:pointer;">
            <input type="checkbox" [checked]="allSelected()" (change)="toggleSelectAll()"/>
            <span style="font-size:13px">{{ 'conflicts.selectAll' | transloco }}</span>
          </label>
          <span style="flex:1"></span>
          @if (selectedIds().length > 0) {
            <select [ngModel]="chosenBulkAction()" (ngModelChange)="bulkAction = $event" [attr.aria-label]="'conflicts.bulkActionAriaLabel' | transloco" style="width:auto;">
              @for (a of bulkActionsOffered(); track a) {
                <option [value]="a">{{ bulkLabelKey(a) | transloco }}</option>
              }
            </select>
            <button class="btn btn-sm btn-primary" (click)="bulkResolve()"
                    [disabled]="bulkResolving()">
              {{ bulkResolving() ? ('conflicts.resolving' | transloco) : ('conflicts.resolveSelected' | transloco: { count: selectedIds().length }) }}
            </button>
          }
        </div>
      }

      <div class="split">
        <!-- One grid item: hscrollTop adds its scroll bar beside the table wrapper, and as a grid item of its own it took the first column. -->
        <div class="queue">
        <div class="table-wrapper" hscrollTop>
          <table class="conflict-queue">
            <thead>
              <tr>
                <th scope="col" style="width:30px"><span class="sr-only">{{ 'conflicts.table.selectColumn' | transloco }}</span></th>
                <th scope="col">{{ 'conflicts.table.network' | transloco }}</th>
                <th scope="col">{{ 'conflicts.table.space' | transloco }}</th>
                <th scope="col">{{ 'conflicts.table.file' | transloco }}</th>
                <th scope="col">{{ 'conflicts.table.fromPeer' | transloco }}</th>
              </tr>
            </thead>
            <tbody>
              @for (c of conflicts(); track c.id) {
                <tr [class.chosen]="c.id === chosen()?.id" [attr.aria-current]="c.id === chosen()?.id ? 'true' : null" (click)="choose(c)">
                  <td>
                    <input type="checkbox" [checked]="selectedIds().includes(c.id)"
                           [attr.aria-label]="'conflicts.table.select' | transloco: { path: c.originalPath, peer: peerName(c) }"
                           (click)="$event.stopPropagation()" (change)="toggleSelect(c.id)"/>
                  </td>
                  <td style="white-space:nowrap">
                    @if (c.networkLabel) { {{ c.networkLabel }} } @else { <span class="unknown">{{ 'conflicts.network.unknown' | transloco }}</span> }
                  </td>
                  <td><span class="badge badge-blue mono">{{ c.spaceId }}</span></td>
                  <td>
                    <button type="button" class="path-button" aria-controls="conflict-pane" (click)="$event.stopPropagation(); choose(c)">{{ c.originalPath }}</button>
                    @if (copiesOf(c) > 1) { <app-status-pill class="copies-chip" variant="off"> {{ copiesText(c) }}</app-status-pill> }
                  </td>
                  <td>
                    <span title="{{ c.peerInstanceId }}" class="mono" style="font-size:12px">{{ peerName(c) }}</span>
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </div>
        </div>

        @if (chosen(); as c) {
          <section #pane id="conflict-pane" class="conflict-pane" aria-labelledby="conflict-pane-title">
            <h2 #paneTitle id="conflict-pane-title" tabindex="-1">{{ c.originalPath }}
              @if (copiesOf(c) > 1) { <app-status-pill class="copies-chip" variant="off"> {{ copiesText(c) }}</app-status-pill> }</h2>
            <app-conflict-pane [conflict]="c" [metadataRows]="c.kind === 'metadata' ? diffRows(c) : []" [failures]="failuresOf(c)"/>
            <div class="pane-actions">
              <select [(ngModel)]="conflictActions[c.id]"
                      [attr.aria-label]="'conflicts.resolveActionAriaLabel' | transloco"
                      style="width:auto;">
                @for (a of actionsFor(c); track a) {
                  <option [value]="a">{{ actionLabelKey(c, a) | transloco }}</option>
                }
              </select>
              @if (conflictActions[c.id] === 'save-to-space') {
                <select [(ngModel)]="conflictTargetSpace[c.id]"
                        [attr.aria-label]="'conflicts.targetSpaceAriaLabel' | transloco"
                        style="width:auto;">
                  @for (s of spaces(); track s.id) {
                    @if (s.id !== c.spaceId) {
                      <option [value]="s.id">{{ s.label || s.id }}</option>
                    }
                  }
                </select>
              }
              <button class="btn-primary btn btn-sm" (click)="resolve(c)" [disabled]="resolving() === c.id">
                {{ resolving() === c.id ? ('conflicts.resolving' | transloco) : ('conflicts.resolveButton' | transloco) }}
              </button>
            </div>
          </section>
        }
      </div>
    }
  `,
})
export class ConflictsComponent implements OnInit {
  private filesApi = inject(FilesApi);
  private spacesApi = inject(SpacesApi);
  private transloco = inject(TranslocoService);
  private readonly plural = inject(PluralText);

  /** "Showing the first N conflicts ...", in the plural form the reader's language uses for N. */
  protected truncatedText(count: number): string {
    return this.plural.text('conflicts.truncated', count);
  }
  private toast = inject(ToastService);
  private confirmDialog = inject(ConfirmDialogService);
  private host = inject<ElementRef<HTMLElement>>(ElementRef);
  private injector = inject(Injector);
  private emptyTitle = viewChild<ElementRef<HTMLElement>>('emptyTitle');
  private pane = viewChild<ElementRef<HTMLElement>>('pane');
  private paneTitle = viewChild<ElementRef<HTMLElement>>('paneTitle');
  /** The polite status: what a screen reader hears of a resolution, whose only trace on screen is a row leaving. */
  protected readonly announcement = new LiveAnnouncement();

  loading = signal(true);
  /** Null until the last load failed — checked before the empty state, so a failure never reads as "All clear". */
  loadError = signal<string | null>(null);
  conflicts = signal<ConflictRecord[]>([]);
  /** True when the server capped the list — the user is NOT seeing every conflict (resolve some to see more). */
  truncated = signal(false);
  resolving = signal<string | null>(null);
  bulkResolving = signal(false);
  selectedIds = signal<string[]>([]);
  spaces = signal<{ id: string; label: string }[]>([]);
  /** The row the operator chose; null for the first row, which the pane shows until another is chosen. */
  private readonly chosenId = signal<string | null>(null);
  /** The row the pane shows: the chosen one while it is listed, else the first. */
  protected readonly chosen = computed<ConflictRecord | null>(() => {
    const list = this.conflicts();
    return list.find(c => c.id === this.chosenId()) ?? list[0] ?? null;
  });
  /** Per row, the older copies a resolution could not handle (a `partial` answer, or a bulk `failed` entry): the row stays and says them. */
  protected readonly failures = signal<Record<string, ConflictFailureLine[]>>({});

  conflictActions: Record<string, ResolveAction> = {};
  conflictTargetSpace: Record<string, string> = {};
  bulkAction: ResolveAction = 'keep-local';
  /** One conflict's actions, in the order the label table lists them (ACTION_LABEL_KEYS: a label is spelled once and an action cannot be offered without one). */
  protected readonly rowActions = Object.keys(ACTION_LABEL_KEYS) as ResolveAction[];
  /** A bulk resolution names no target space, so it offers every action but the one that needs one. */
  private readonly bulkActionsOfCopies = this.rowActions.filter(a => a !== 'save-to-space');
  protected readonly copiesOf = copiesOf;

  /**
   * What a METADATA conflict (Q-426) can be resolved with: the two that mean something when there is no copy of the file. The server refuses the other two
   * (`not_a_file_copy`), so the page never offers them for such a row.
   */
  private static readonly METADATA_ACTIONS: readonly ResolveAction[] = ['keep-local', 'keep-incoming'];
  /** The words of a metadata conflict's two actions: what each does to the metadata, not to a file. */
  private static readonly METADATA_ACTION_LABEL_KEYS: Partial<Record<ResolveAction, string>> = {
    'keep-local': 'conflicts.metadata.keepMine',
    'keep-incoming': 'conflicts.metadata.keepTheirs',
  };
  /** The fields a metadata conflict compares, in the order a reader looks for them: the server's `SHOWN_METADATA_KEYS`, which a gate holds this list equal to. */
  private static readonly METADATA_FIELDS = ['description', 'descriptionSource', 'tags', 'properties', 'suppressEmbeddings'] as const;

  protected actionsFor(c: ConflictRecord): readonly ResolveAction[] {
    return c.kind === 'metadata' ? ConflictsComponent.METADATA_ACTIONS : this.rowActions;
  }

  /** The older copies a resolution of `c` left open, none when it left none. */
  protected failuresOf(c: ConflictRecord): readonly ConflictFailureLine[] {
    return this.failures()[c.id] ?? [];
  }

  /** "3 copies", in the plural form the reader's language uses for the count. */
  protected copiesText(c: ConflictRecord): string {
    return this.plural.text('conflicts.copies', copiesOf(c));
  }

  /** The selected conflicts, as records. */
  private selectedConflicts(): ConflictRecord[] {
    const ids = new Set(this.selectedIds());
    return this.conflicts().filter(c => ids.has(c.id));
  }

  /**
   * What the bulk bar offers: only what EVERY selected row accepts (the review of bundle-45, #3). A metadata conflict takes two of the four, and the server refuses
   * the others for it (`not_a_file_copy`), so a selection holding one is offered those two, and a selection of file copies only keeps the three it always had.
   */
  protected bulkActionsOffered(): readonly ResolveAction[] {
    const selected = this.selectedConflicts();
    return selected.some(c => c.kind === 'metadata')
      ? this.bulkActionsOfCopies.filter(a => ConflictsComponent.METADATA_ACTIONS.includes(a))
      : this.bulkActionsOfCopies;
  }

  /** The action the select shows and the resolution runs: the one chosen when the selection still offers it, else the first offered (the one the page starts on). */
  protected chosenBulkAction(): ResolveAction {
    const offered = this.bulkActionsOffered();
    return offered.includes(this.bulkAction) ? this.bulkAction : offered[0]!;
  }

  /** The words of a bulk action: the metadata words when every selected row is a metadata conflict, else the copy words. */
  protected bulkLabelKey(a: ResolveAction): string {
    const selected = this.selectedConflicts();
    return (selected.length > 0 && selected.every(c => c.kind === 'metadata') ? ConflictsComponent.METADATA_ACTION_LABEL_KEYS[a] : undefined) ?? ACTION_LABEL_KEYS[a];
  }

  protected actionLabelKey(c: ConflictRecord, a: ResolveAction): string {
    return (c.kind === 'metadata' ? ConflictsComponent.METADATA_ACTION_LABEL_KEYS[a] : undefined) ?? ACTION_LABEL_KEYS[a];
  }

  /** A metadata value as a reader sees it: text as it is, anything else as its JSON, nothing as `undefined` (the template says "not set"). */
  private static shown(v: unknown): string | undefined {
    if (v === undefined || v === null) return undefined;
    return typeof v === 'string' ? v : JSON.stringify(v);
  }

  /** The fields of a metadata conflict whose value differs between the metadata that was displaced (`mine`) and the metadata that stands (`theirs`). */
  protected diffRows(c: ConflictRecord): MetadataDiffRow[] {
    return ConflictsComponent.METADATA_FIELDS
      .map(field => ({ field, mine: ConflictsComponent.shown(c.losing?.[field]), theirs: ConflictsComponent.shown(c.current?.[field]) }))
      .filter(r => r.mine !== r.theirs);
  }

  ngOnInit(): void {
    this.load();
    this.spacesApi.listSpaces().subscribe({
      next: (r) => this.spaces.set(r.spaces || []),
      error: () => {},
    });
  }

  allSelected(): boolean {
    return this.conflicts().length > 0 && this.selectedIds().length === this.conflicts().length;
  }

  toggleSelectAll(): void {
    if (this.allSelected()) {
      this.selectedIds.set([]);
    } else {
      this.selectedIds.set(this.conflicts().map(c => c.id));
    }
  }

  toggleSelect(id: string): void {
    this.selectedIds.update(ids =>
      ids.includes(id) ? ids.filter(x => x !== id) : [...ids, id]
    );
  }

  /**
   * Show `c` in the pane. On a phone the pane stands below the queue, so it is scrolled into view and its heading takes the focus;
   * beside the queue it is already in view, and the focus stays on the row.
   */
  choose(c: ConflictRecord): void {
    this.chosenId.set(c.id);
    if (!watchMedia(`(max-width: ${PHONE_WIDTH_PX}px)`).matches) return;
    afterNextRender(() => {
      this.pane()?.nativeElement.scrollIntoView?.({ block: 'start' });
      this.paneTitle()?.nativeElement.focus();
    }, { injector: this.injector });
  }

  /** Public so the error state's Retry can re-run the load. */
  reload(): void {
    this.load();
  }

  private load(): void {
    this.loading.set(true);
    this.loadError.set(null);
    this.filesApi.listConflicts().subscribe({
      next: ({ conflicts, truncated }) => {
        this.conflicts.set(conflicts);
        this.truncated.set(truncated === true);
        for (const c of conflicts) {
          if (!this.conflictActions[c.id]) this.conflictActions[c.id] = 'keep-local';
        }
        this.loading.set(false);
      },
      error: (err) => { this.loadError.set(httpErrorReason(err)); this.loading.set(false); },
    });
  }

  /** The peer a conflict came from, as a reader knows it: its label, or the start of its id. */
  peerName(c: ConflictRecord): string {
    return c.peerInstanceLabel || c.peerInstanceId.slice(0, 8);
  }

  async resolve(c: ConflictRecord): Promise<void> {
    const action = this.conflictActions[c.id] || 'keep-local';
    const opts: { targetSpaceId?: string } = {};
    if (action === 'save-to-space') {
      opts.targetSpaceId = this.conflictTargetSpace[c.id];
      if (!opts.targetSpaceId) {
        this.toast.error(this.transloco.translate('conflicts.error.selectTargetSpace'));
        return;
      }
    }
    // Keeping the incoming metadata replaces no file and nothing is lost by it that the row does not hold: no danger confirm.
    if (action === 'keep-incoming' && c.kind !== 'metadata' && !await this.askBeforeReplacing(this.transloco.translate('conflicts.confirm.keepIncoming', { path: c.originalPath }))) return;
    // Keep local deletes every copy the row stands for; past one, that is files the operator may never have opened, so it is asked and counted.
    if (action === 'keep-local' && c.kind !== 'metadata' && copiesOf(c) > 1 && !await this.askBeforeDeletingCopies(c)) return;
    this.resolving.set(c.id);
    this.filesApi.resolveConflict(c.id, action, opts).subscribe({
      next: (answer) => {
        this.resolving.set(null);
        // The newest copy was handled and some older ones were not: the record stays open holding them, so the row stays and says them.
        if (answer.status === 'partial') {
          const lines = (answer.olderFailed ?? []).map(f => ({ path: f.path, sentence: this.refusalSentence({ error: f }) }));
          this.failures.update(all => ({ ...all, [c.id]: lines }));
          this.conflicts.update(list => list.map(x => x.id === c.id ? { ...x, copies: Math.max(lines.length, 1) } : x));
          this.chosenId.set(c.id);
          this.announcement.say(this.plural.text('conflicts.status.partial', lines.length, { path: c.originalPath }));
          return;
        }
        const index = this.conflicts().findIndex(x => x.id === c.id);
        this.dropRows(new Set([c.id]), index);
        if (answer.resolved === 'nothing-to-place') {
          this.toast.info(this.transloco.translate('conflicts.resolved.gone'));
        } else if (action === 'save-to-space') {
          const target = this.spaces().find(s => s.id === opts.targetSpaceId);
          this.toast.success(this.transloco.translate('conflicts.resolved.movedToSpace', {
            // The page sends no rename, so the server places the copy under its own conflict-copy name, not the original's.
            space: target?.label || opts.targetSpaceId, path: c.conflictPath,
          }));
        } else if (c.kind === 'metadata') {
          const key = METADATA_STATUS_KEYS[action];
          if (key) this.announcement.say(this.transloco.translate(key, { path: c.originalPath }));
        } else {
          const said = this.copyStatus(action, c);
          if (said) this.announcement.say(said);
        }
      },
      // A refusal says why and stays: it tells the operator what to do, and a toast that expires takes that with it. The record
      // stays in the list, because nothing was resolved.
      error: (err) => {
        this.resolving.set(null);
        this.toast.error(this.refusalSentence(err), 0);
      },
    });
  }

  /**
   * What the polite status says of a resolved copy conflict, whose only trace on screen is a row leaving, or null for an outcome a
   * toast tells (a move, a copy already gone). Counted: a row stands for all its copies (Q-83). Each base is written out literally,
   * so the plural gate can check its forms in every language.
   */
  private copyStatus(action: ResolveAction, c: ConflictRecord): string | null {
    const params = { path: c.originalPath, copy: c.conflictPath };
    switch (action) {
      case 'keep-local': return this.plural.text('conflicts.status.keepLocal', copiesOf(c), params);
      case 'keep-incoming': return this.plural.text('conflicts.status.keepIncoming', copiesOf(c), params);
      case 'keep-both': return this.plural.text('conflicts.status.keepBoth', copiesOf(c), params);
      default: return null;
    }
  }

  /**
   * Take resolved rows off the queue, with their selection and their failures, and move the pane and the focus to the row that took
   * the place of the first of them.
   */
  private dropRows(gone: ReadonlySet<string>, firstGone: number): void {
    this.conflicts.update(list => list.filter(x => !gone.has(x.id)));
    this.selectedIds.update(ids => ids.filter(x => !gone.has(x)));
    this.failures.update(all => Object.fromEntries(Object.entries(all).filter(([id]) => !gone.has(id))));
    const left = this.conflicts();
    if (firstGone >= 0 && gone.has(this.chosenId() ?? '')) this.chosenId.set(left[Math.min(firstGone, left.length - 1)]?.id ?? null);
    this.focusAfterResolve(firstGone);
  }

  /**
   * The ask before a resolution REPLACES the local file with the other copy, which nothing brings back: a danger confirm, like a
   * delete. One place, so the single and the bulk resolution cannot ask it differently.
   */
  private askBeforeReplacing(message: string): Promise<boolean> {
    return this.confirmDialog.confirm({
      title: this.transloco.translate('conflicts.confirm.keepIncomingTitle'),
      message,
      confirmLabel: this.transloco.translate(ACTION_LABEL_KEYS['keep-incoming']),
      danger: true,
    });
  }

  /** The ask before Keep local deletes the copies of a row that stands for several, counting the files it deletes. */
  private askBeforeDeletingCopies(c: ConflictRecord): Promise<boolean> {
    return this.confirmDialog.confirm({
      title: this.transloco.translate('conflicts.confirm.keepLocalTitle'),
      message: this.plural.text('conflicts.confirm.keepLocalCopies', copiesOf(c), { path: c.originalPath }),
      confirmLabel: this.transloco.translate(ACTION_LABEL_KEYS['keep-local']),
      danger: true,
    });
  }

  /**
   * The sentence for a refused resolution. A code this page has words for is said in them. A file-act code the client knows (it
   * has a `files.refusal` sentence) but this page has none for says the localized generic sentence: the server's own sentence for
   * such a code is English, and an operator who reads another language must never be handed it. A code nobody has words for still
   * shows the server's sentence, which is all there is.
   */
  private refusalSentence(err: Parameters<typeof refusalText>[1]): string {
    const code = err?.error?.code;
    const worded = (prefix: string): boolean => !!code && this.transloco.translate(`${prefix}.${code}`) !== `${prefix}.${code}`;
    if (worded(FILE_REFUSAL_PREFIX) && !worded(CONFLICT_REFUSAL_PREFIX)) {
      return refusalText(this.transloco, { ...err, error: { ...err?.error, error: undefined } }, 'conflicts.error.resolveUnfinished', CONFLICT_REFUSAL_PREFIX);
    }
    return refusalText(this.transloco, err, 'conflicts.error.resolveFailed', CONFLICT_REFUSAL_PREFIX);
  }

  /**
   * Once the list without the resolved row is drawn: the first control of the queue row that took its place (the last row when the
   * resolved one was last), else the empty-state heading. The row that held the focus is gone, and a keyboard user would be
   * left on the page body. Only the queue's own rows are counted: the pane holds tables of its own.
   */
  private focusAfterResolve(index: number): void {
    afterNextRender(() => {
      const rows = Array.from(this.host.nativeElement.querySelectorAll<HTMLElement>('table.conflict-queue > tbody > tr'));
      const control = rows[Math.min(Math.max(index, 0), rows.length - 1)]?.querySelector<HTMLElement>('input, select, button');
      (control ?? this.emptyTitle()?.nativeElement)?.focus();
    }, { injector: this.injector });
  }

  async bulkResolve(): Promise<void> {
    const ids = this.selectedIds();
    if (ids.length === 0) return;
    const action = this.chosenBulkAction();
    const label = this.transloco.translate(this.bulkLabelKey(action));
    const params = { action: label };
    // Keeping the incoming copy replaces a file, and only a file copy has one: the replacement confirm is asked over those rows and counts them, and a selection
    // of metadata conflicts only is asked the ordinary way (keeping the standing metadata replaces no file).
    const replaced = this.selectedConflicts().filter(c => c.kind !== 'metadata').length;
    const ok = action === 'keep-incoming' && replaced > 0
      ? await this.askBeforeReplacing(this.plural.text('conflicts.confirm.bulkResolveIrreversible', replaced, params))
      : await this.confirmDialog.confirm({
        title: this.transloco.translate('conflicts.confirm.bulkResolveTitle'),
        message: this.plural.text('conflicts.confirm.bulkResolve', ids.length, params),
      });
    if (!ok) return;
    this.bulkResolving.set(true);
    this.filesApi.bulkResolveConflicts(ids, action).subscribe({
      next: (r) => {
        // One line per failure, written BEFORE the list drops the resolved ones: a failure names its file by path (the answer's own,
        // which is an older copy's for a copy the act could not handle, else the conflict's), because an operator knows files and never a uuid.
        const failed = r.failed.map(f => ({
          id: f.id,
          path: f.path ?? this.conflicts().find(c => c.id === f.id)?.originalPath ?? f.id,
          sentence: this.refusalSentence({ error: f }),
        }));
        const details = failed.map(f => `${f.path}: ${f.sentence}`).join('\n');
        const failedIds = new Set(failed.map(f => f.id));
        // A row with a failure stays, and its pane lists each failed path.
        this.failures.update(all => {
          const next = { ...all };
          for (const id of failedIds) next[id] = failed.filter(f => f.id === id).map(({ path, sentence }) => ({ path, sentence }));
          return next;
        });
        const resolvedSet = new Set(ids.filter(id => !failedIds.has(id)));
        const firstGone = this.conflicts().findIndex(x => resolvedSet.has(x.id));
        this.bulkResolving.set(false);
        this.dropRows(resolvedSet, firstGone);
        if (r.resolved > 0) this.announcement.say(this.plural.text('conflicts.status.bulkResolved', r.resolved, { action: label }));
        if (r.failed.length > 0) {
          const summary = this.transloco.translate('conflicts.error.bulkResolveFailedSummary', {
            resolved: r.resolved,
            failed: r.failed.length,
          });
          this.toast.error(`${summary}\n${details}`, 0);
        }
      },
      // A refusal of the whole call (more copies than one call resolves) says why and stays, as the single resolve's does; nothing was resolved.
      error: (err) => {
        this.bulkResolving.set(false);
        this.toast.error(this.refusalSentence(err), 0);
      },
    });
  }
}
