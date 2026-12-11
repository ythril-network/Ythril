import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { forkJoin, of, switchMap } from 'rxjs';
import type { ConflictFileFacts, ConflictRecord } from '../../core/api.types';
import { FilesApi } from '../../core/files-api.service';
import { ActiveLanguage } from '../../core/active-language';
import { PluralText } from '../../core/plural-text.service';
import { cachedIntl } from '../../core/intl-cache';
import { MAX_DIFF_BYTES, lineDiff, unifiedView, type DiffLine, type SkippedLines } from '../../core/line-diff';
import { InstantComponent } from '../../shared/instant.component';
import { HelpToggleComponent } from '../../shared/help-toggle.component';
import { FilePreviewComponent, type PreviewKind } from './file-preview.component';
import { FilePreviewStore, previewKindOf } from './file-preview.store';
import { SIZE_UNITS, baseName, sizeStep } from './file-format';

/** One older copy a resolution could not handle, in words: its path and the sentence for why. */
export interface ConflictFailureLine { path: string; sentence: string }

/** One field of a metadata conflict that differs: the displaced value (`mine`) and the standing one (`theirs`). */
export interface MetadataDiffRow { field: string; mine: string | undefined; theirs: string | undefined }

/**
 * The file kinds read as lines, by the file preview's own extension rule (`previewKindOf`), never a copied list: plain text and
 * Markdown, which the preview renders formatted but which is text all the same.
 */
const LINE_DIFF_KINDS: ReadonlySet<PreviewKind> = new Set<PreviewKind>(['text', 'markdown']);

/**
 * The kinds the pane shows through `file-preview` beside their facts. Not text or Markdown: the preview renders those into
 * `innerHTML`, and a peer's text is only ever interpolated here.
 */
const SIDE_PREVIEW_KINDS: ReadonlySet<PreviewKind> = new Set<PreviewKind>(['image', 'pdf', 'xlsx']);

/** Unchanged lines kept around each change in the unified view, as git and GitHub keep them. */
const DIFF_CONTEXT_LINES = 3;

/** What the pane shows for the chosen conflict. */
type PaneView =
  | { kind: 'metadata' }
  | { kind: 'loading' }
  | { kind: 'failed' }
  /** No file facts: the caller lacks the files right, or the record is from before they existed. */
  | { kind: 'none' }
  | { kind: 'gone'; incoming: ConflictFileFacts | undefined }
  | { kind: 'diff'; lines: Array<DiffLine | SkippedLines> }
  | { kind: 'facts'; original: ConflictFileFacts; incoming: ConflictFileFacts; tooDifferent: boolean };

/** Both files' text, or `unreadable` when the files read was refused or failed: the pane then shows the facts only. */
type Texts = { local: string; incoming: string } | 'unreadable';

/**
 * One side of a binary conflict through the file preview. Each side is its own instance so each has its own preview store: the
 * store holds one file, and the two sides are two files.
 */
@Component({
  selector: 'app-conflict-side-preview',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [FilePreviewStore],
  imports: [FilePreviewComponent],
  styles: [`:host { display: block; max-height: 240px; overflow: auto; }`],
  template: `<app-file-preview [preview]="store.model()" />`,
})
export class ConflictSidePreviewComponent {
  readonly spaceId = input.required<string>();
  readonly path = input.required<string>();
  readonly facts = input.required<ConflictFileFacts>();
  protected readonly store = inject(FilePreviewStore);
  private readonly filesApi = inject(FilesApi);

  constructor() {
    effect(() => {
      const path = this.path(), spaceId = this.spaceId(), facts = this.facts();
      const entry = { name: baseName(path), size: facts.size ?? 0, isFile: true, isDirectory: false, modified: facts.modifiedAt ?? '' };
      untracked(() => this.store.open(entry, this.filesApi.getFileDownloadUrl(spaceId, path)));
    });
    // The store holds a blob URL for an image or a PDF; it is released with the side that showed it.
    inject(DestroyRef).onDestroy(() => this.store.close());
  }
}

/**
 * The comparison of the chosen conflict (bundle-423, layout B): what differs between the local file and the newest incoming
 * copy, the older copies the row stands for, and the copies a resolution left open.
 *
 * For a text pair under the line diff's bounds it shows a unified line diff; past them, for any other type, or when the files
 * read is refused, the size, sha256 and modified time of both sides, with the file preview for a type that has one. A local file
 * that no longer exists is said so, with Keep local recommended. Every line of peer text is interpolated, never bound as HTML.
 *
 * The page owns the choice of action and the Resolve: this pane only shows.
 */
@Component({
  selector: 'app-conflict-pane',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslocoPipe, InstantComponent, HelpToggleComponent, ConflictSidePreviewComponent],
  styles: [`
    :host { display: block; font-size: 13px; }
    .help-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-bottom: 8px; }
    .head { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 2px 12px; margin: 0 0 10px; }
    .head dt { color: var(--text-muted); font-size: 12px; }
    .head dd { font-size: 12px; margin: 0; overflow-wrap: anywhere; }
    .mono { font-family: var(--font-mono); }
    .line-diff { border: 1px solid var(--border); border-radius: var(--radius-sm); overflow-x: auto; font-family: var(--font-mono);
      font-size: 12px; background: var(--bg-primary); }
    .diff-legend { display: flex; gap: 16px; padding: 6px 10px; border-bottom: 1px solid var(--border); font-family: var(--font);
      color: var(--text-secondary); background: var(--bg-surface); }
    .diff-legend .removed { color: var(--diff-removed-fg); }
    .diff-legend .added { color: var(--diff-added-fg); }
    .diff-line { display: grid; grid-template-columns: 40px 40px 18px minmax(0, 1fr); white-space: pre-wrap; overflow-wrap: anywhere;
      line-height: 1.7; }
    .diff-line .ln { color: var(--text-muted); text-align: right; padding-right: 6px; user-select: none; }
    .diff-line.same .txt { color: var(--text-secondary); }
    .diff-line.removed { background: var(--diff-removed-bg); }
    .diff-line.removed .sign, .diff-line.removed .txt { color: var(--diff-removed-fg); }
    .diff-line.added { background: var(--diff-added-bg); }
    .diff-line.added .sign, .diff-line.added .txt { color: var(--diff-added-fg); }
    .diff-skip { padding: 2px 10px; color: var(--text-muted); font-family: var(--font); background: var(--bg-surface); }
    .facts { width: auto; min-width: 320px; border: 1px solid var(--border); border-radius: var(--radius-sm); }
    .facts th[scope=row] { text-transform: none; letter-spacing: 0; font-size: 12px; color: var(--text-muted); background: none; }
    .facts td, .facts th { padding: 6px 10px; }
    .facts td { font-family: var(--font-mono); font-size: 12px; overflow-wrap: anywhere; }
    .facts td.differs { color: var(--warning); }
    .previews { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; margin-top: 8px; }
    .older { margin-top: 12px; }
    .older h3 { font-size: 12px; font-weight: 600; color: var(--text-secondary); margin-bottom: 4px; }
    .older ul { margin: 0; padding-left: 18px; font-size: 12px; }
    .older-fact { margin-left: 10px; color: var(--text-muted); }
    .failed ul { margin: 4px 0 0; padding-left: 18px; }
    .state { margin-bottom: 10px; }
  `],
  template: `
    @let c = conflict();
    @if (failures().length > 0) {
      <div class="alert alert-error alert-stack failed" role="alert">
        <span>{{ failedText() }}</span>
        <ul>
          @for (f of failures(); track f.path) { <li><span class="mono">{{ f.path }}</span>: {{ f.sentence }}</li> }
        </ul>
      </div>
    }

    <dl class="head">
      <dt>{{ 'conflicts.table.network' | transloco }}</dt>
      <dd>
        @if (c.networkLabel) { {{ c.networkLabel }} } @else {
          <span class="help-row">{{ 'conflicts.network.unknown' | transloco }}
            <app-help-toggle label="conflicts.help.unknownNetworkLabel">{{ 'conflicts.help.unknownNetwork' | transloco }}</app-help-toggle>
          </span>
        }
      </dd>
      <dt>{{ 'conflicts.pane.peerId' | transloco }}</dt><dd class="mono">{{ c.peerInstanceId }}</dd>
      @if (c.kind !== 'metadata') {
        <dt>{{ 'conflicts.pane.incomingCopy' | transloco }}</dt><dd class="mono">{{ c.conflictPath }}</dd>
      }
      <dt>{{ 'conflicts.table.detected' | transloco }}</dt><dd><app-instant [value]="c.detectedAt" variant="datetime"/></dd>
      @if (copies() > 1) {
        <dt>{{ 'conflicts.pane.copies' | transloco }}</dt>
        <dd class="help-row">{{ newestOfText() }}
          <app-help-toggle label="conflicts.help.copiesLabel">{{ copiesHelpText() }}</app-help-toggle>
        </dd>
      }
    </dl>

    @switch (view().kind) {
      @case ('metadata') {
        <table class="facts meta-diff">
          <thead>
            <tr>
              <th scope="col">{{ 'conflicts.metadata.field' | transloco }}</th>
              <th scope="col">{{ 'conflicts.metadata.mine' | transloco }}</th>
              <th scope="col">{{ 'conflicts.metadata.theirs' | transloco }}</th>
            </tr>
          </thead>
          <tbody>
            @for (d of metadataRows(); track d.field) {
              <tr>
                <th scope="row">{{ 'conflicts.metadata.field.' + d.field | transloco }}</th>
                <td>{{ d.mine ?? ('conflicts.metadata.notSet' | transloco) }}</td>
                <td>{{ d.theirs ?? ('conflicts.metadata.notSet' | transloco) }}</td>
              </tr>
            }
          </tbody>
        </table>
      }
      @case ('loading') { <span class="spinner" role="status" [attr.aria-label]="'conflicts.pane.loading' | transloco"></span> }
      @case ('failed') { <p class="state">{{ 'conflicts.pane.loadError' | transloco }}</p> }
      @case ('gone') {
        @if (goneView(); as g) {
          <div class="alert alert-info alert-stack state">
            <strong>{{ 'conflicts.pane.originalGone' | transloco }}</strong>
            <span>{{ 'conflicts.pane.originalGoneDetail' | transloco: { path: c.originalPath, space: c.spaceId } }}</span>
          </div>
          <div class="help-row"><app-help-toggle label="conflicts.help.goneLabel">{{ 'conflicts.help.gone' | transloco }}</app-help-toggle></div>
          @if (g.incoming; as inc) {
            <table class="facts">
              <thead><tr>
                <th scope="col"><span class="sr-only">{{ 'conflicts.metadata.field' | transloco }}</span></th>
                <th scope="col">{{ 'conflicts.pane.incoming' | transloco }}</th>
              </tr></thead>
              <tbody>
                <tr><th scope="row">{{ 'conflicts.pane.size' | transloco }}</th><td>{{ sizeOf(inc) }}</td></tr>
                <tr><th scope="row">{{ 'conflicts.pane.sha256' | transloco }}</th><td>{{ inc.sha256 }}</td></tr>
                <tr><th scope="row">{{ 'conflicts.pane.modified' | transloco }}</th><td>@if (inc.modifiedAt) { <app-instant [value]="inc.modifiedAt" variant="datetime"/> }</td></tr>
              </tbody>
            </table>
          }
        }
      }
      @case ('diff') {
        @if (diffView(); as d) {
          <div class="line-diff" role="table" [attr.aria-label]="'conflicts.pane.diffLabel' | transloco">
            <div class="diff-legend" role="row">
              <span class="removed" role="columnheader">− {{ 'conflicts.pane.local' | transloco }}</span>
              <span class="added" role="columnheader">+ {{ 'conflicts.pane.incoming' | transloco }}</span>
            </div>
            @for (l of d.lines; track $index) {
              @if (l.kind === 'skipped') {
                <div class="diff-skip" role="row"><span role="cell">{{ unchangedText(l.count) }}</span></div>
              } @else {
                <div class="diff-line" [class]="l.kind" role="row">
                  <span class="ln" role="cell">{{ l.aLine ?? '' }}</span>
                  <span class="ln" role="cell">{{ l.bLine ?? '' }}</span>
                  <span class="sign" role="cell">{{ signOf(l.kind) }}</span>
                  <span class="txt" role="cell">{{ l.text }}</span>
                </div>
              }
            }
          </div>
          <div class="help-row"><app-help-toggle label="conflicts.help.diffLabel">{{ 'conflicts.help.diff' | transloco }}</app-help-toggle></div>
        }
      }
      @case ('facts') {
        @if (factsView(); as f) {
          @if (f.tooDifferent) { <p class="state">{{ 'conflicts.pane.tooDifferent' | transloco }}</p> }
          <table class="facts">
            <thead><tr>
              <th scope="col"><span class="sr-only">{{ 'conflicts.metadata.field' | transloco }}</span></th>
              <th scope="col">{{ 'conflicts.pane.local' | transloco }}</th>
              <th scope="col">{{ 'conflicts.pane.incoming' | transloco }}</th>
            </tr></thead>
            <tbody>
              <tr>
                <th scope="row">{{ 'conflicts.pane.size' | transloco }}</th>
                <td>{{ sizeOf(f.original) }}</td>
                <td [class.differs]="differs(f.original.size, f.incoming.size)">{{ sizeOf(f.incoming) }}
                  @if (differs(f.original.size, f.incoming.size)) { <span class="sr-only">{{ 'conflicts.pane.differs' | transloco }}</span> }</td>
              </tr>
              <tr>
                <th scope="row">{{ 'conflicts.pane.sha256' | transloco }}</th>
                <td>{{ f.original.sha256 }}</td>
                <td [class.differs]="differs(f.original.sha256, f.incoming.sha256)">{{ f.incoming.sha256 }}
                  @if (differs(f.original.sha256, f.incoming.sha256)) { <span class="sr-only">{{ 'conflicts.pane.differs' | transloco }}</span> }</td>
              </tr>
              <tr>
                <th scope="row">{{ 'conflicts.pane.modified' | transloco }}</th>
                <td>@if (f.original.modifiedAt) { <app-instant [value]="f.original.modifiedAt" variant="datetime"/> }</td>
                <td>@if (f.incoming.modifiedAt) { <app-instant [value]="f.incoming.modifiedAt" variant="datetime"/> }</td>
              </tr>
            </tbody>
          </table>
          @if (sidePreview()) {
            <div class="previews">
              <app-conflict-side-preview [spaceId]="c.spaceId" [path]="c.originalPath" [facts]="f.original"/>
              <app-conflict-side-preview [spaceId]="c.spaceId" [path]="c.conflictPath ?? ''" [facts]="f.incoming"/>
            </div>
          }
          <div class="help-row"><app-help-toggle label="conflicts.help.factsLabel">{{ 'conflicts.help.facts' | transloco }}</app-help-toggle></div>
        }
      }
    }

    @if (olderCopies().length > 0) {
      <section class="older" [attr.aria-label]="'conflicts.pane.olderCopies' | transloco">
        <h3>{{ 'conflicts.pane.olderCopies' | transloco }}</h3>
        <ul>
          @for (o of olderCopies(); track o.path) {
            <li><span class="mono">{{ o.path }}</span>
              <span class="older-fact"><app-instant [value]="o.detectedAt" variant="datetime"/></span>
              @if (o.size !== undefined) { <span class="older-fact">{{ sizeText(o.size) }}</span> }</li>
          }
        </ul>
      </section>
    }
  `,
})
export class ConflictPaneComponent {
  /** The chosen row, as the list has it. */
  readonly conflict = input.required<ConflictRecord>();
  /** For a metadata conflict, the fields that differ (the page computes them: its field list is held to the server's by a gate). */
  readonly metadataRows = input<readonly MetadataDiffRow[]>([]);
  /** The older copies a resolution of this row could not handle. */
  readonly failures = input<readonly ConflictFailureLine[]>([]);

  private readonly filesApi = inject(FilesApi);
  private readonly language = inject(ActiveLanguage);
  private readonly plural = inject(PluralText);

  /** The record as the server answers it alone: older copies and the file facts. Null until it arrives. */
  private readonly detail = signal<ConflictRecord | null>(null);
  private readonly detailFailed = signal(false);
  private readonly texts = signal<Texts | null>(null);

  protected readonly copies = computed(() => this.detail()?.copies ?? this.conflict().copies ?? 1);
  protected readonly olderCopies = computed(() => this.detail()?.olderCopies ?? []);

  constructor() {
    // Each row chosen asks for its record, and the bytes of both sides only when they can be diffed: a refused or failed read
    // leaves the facts view. Choosing another row cancels the request of the last.
    effect((onCleanup) => {
      const c = this.conflict();
      this.detail.set(null);
      this.detailFailed.set(false);
      this.texts.set(null);
      if (c.kind === 'metadata') return;
      const sub = this.filesApi.getConflict(c.id).pipe(
        switchMap(d => {
          this.detail.set(d);
          if (!this.lineDiffable(d)) return of(null);
          return forkJoin({ local: this.filesApi.getFileText(d.spaceId, d.originalPath), incoming: this.filesApi.getFileText(d.spaceId, d.conflictPath!) });
        }),
      ).subscribe({
        next: t => { if (t) this.texts.set(t); },
        error: () => { if (this.detail()) this.texts.set('unreadable'); else this.detailFailed.set(true); },
      });
      onCleanup(() => sub.unsubscribe());
    });
  }

  /** Both files exist, both are of a kind read as lines, and both are within the diff's byte bound, so their bytes are worth fetching. */
  private lineDiffable(d: ConflictRecord): boolean {
    const { original, incoming } = d;
    if (!original?.exists || !incoming?.exists || !d.conflictPath) return false;
    if ((original.size ?? Infinity) > MAX_DIFF_BYTES || (incoming.size ?? Infinity) > MAX_DIFF_BYTES) return false;
    return LINE_DIFF_KINDS.has(previewKindOf(d.originalPath)) && LINE_DIFF_KINDS.has(previewKindOf(d.conflictPath));
  }

  protected readonly view = computed<PaneView>(() => {
    const c = this.conflict();
    if (c.kind === 'metadata') return { kind: 'metadata' };
    const d = this.detail();
    if (!d) return { kind: this.detailFailed() ? 'failed' : 'loading' };
    const { original, incoming } = d;
    if (original && !original.exists) return { kind: 'gone', incoming };
    if (!original || !incoming) return { kind: 'none' };
    if (!this.lineDiffable(d)) return { kind: 'facts', original, incoming, tooDifferent: false };
    const texts = this.texts();
    if (texts === null) return { kind: 'loading' };
    const lines = texts === 'unreadable' ? null : lineDiff(texts.local, texts.incoming);
    if (lines) return { kind: 'diff', lines: unifiedView(lines, DIFF_CONTEXT_LINES) };
    return { kind: 'facts', original, incoming, tooDifferent: texts !== 'unreadable' };
  });

  /** The view narrowed for the template's branches. */
  protected readonly goneView = computed(() => { const v = this.view(); return v.kind === 'gone' ? v : null; });
  protected readonly diffView = computed(() => { const v = this.view(); return v.kind === 'diff' ? v : null; });
  protected readonly factsView = computed(() => { const v = this.view(); return v.kind === 'facts' ? v : null; });

  /** A binary pair whose type the file preview shows: both sides drawn beside the facts. */
  protected readonly sidePreview = computed(() => {
    const c = this.conflict(), f = this.factsView();
    return !!f && !f.tooDifferent && f.original.exists && f.incoming.exists && SIDE_PREVIEW_KINDS.has(previewKindOf(c.originalPath));
  });

  protected signOf(kind: DiffLine['kind']): string {
    return kind === 'removed' ? '−' : kind === 'added' ? '+' : '';
  }

  protected newestOfText(): string { return this.plural.text('conflicts.pane.newestOf', this.copies()); }
  protected copiesHelpText(): string {
    const c = this.conflict();
    return this.plural.text('conflicts.help.copies', this.copies(), { peer: c.peerInstanceLabel || c.peerInstanceId });
  }
  protected failedText(): string { return this.plural.text('conflicts.pane.failed', this.failures().length); }
  protected unchangedText(count: number): string { return this.plural.text('conflicts.pane.unchangedLines', count); }

  /** A side's size in words; nothing for one the server does not know (`null`), never "0 B". */
  protected sizeOf(facts: ConflictFileFacts): string {
    return facts.size === null || facts.size === undefined ? '' : this.sizeText(facts.size);
  }

  /** Whether two facts differ: only when both are known, since an unknown one is no evidence of a difference. */
  protected differs(a: string | number | null | undefined, b: string | number | null | undefined): boolean {
    return a != null && b != null && a !== b;
  }

  /** A byte count in the page's language: the file manager's unit and decimals (`sizeStep`), its digits, decimal mark and unit word by `Intl.NumberFormat`. */
  protected sizeText(bytes: number): string {
    const language = this.language.language() || 'en';
    const { value, unit, fractionDigits } = sizeStep(bytes);
    const format = cachedIntl<Intl.NumberFormat | null>(`ConflictSize|${language}|${unit}`, () => new Intl.NumberFormat(language, {
      style: 'unit', unit: SIZE_UNITS[unit], unitDisplay: 'short', minimumFractionDigits: fractionDigits, maximumFractionDigits: fractionDigits,
    }), () => null);
    return format?.format(value) ?? String(bytes);
  }
}
