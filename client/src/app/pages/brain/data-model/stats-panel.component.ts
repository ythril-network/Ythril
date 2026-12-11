/**
 * The Data model tab's left panel (bundle-431, Q-1057; design 2, 8.6, 9.3, 9.8, 9.10, 10.4, 10.5): what the space holds, or what the selected
 * type, line or kind holds.
 *
 * - Nothing selected: the five busiest shown types (count, and share "of the records read"), the model's `truncated` in words, the types with
 *   no records, the undeclared types, the dangling edges.
 * - A type: its count and share, each field's fill (filled of scanned, `truncated` in words), the newest and last changed record (name, date),
 *   the facts, chrono and files linking to it, its edges out and in.
 * - A line: the pair's relationships with counts, both ways. A kind: the records of that kind linking to each shown type.
 *
 * Every type, relationship and kind name is a button that emits `pick`.
 *
 * ## What it prevents
 *
 * A panel that follows hover (its inputs are the selection and the shown scene only), and a hidden category still listed (every list reads
 * `shown`, never the whole model).
 */
import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import type { ErModel, ErRelationship, TypeStatsMember } from '../../../core/er-model.types';
import { ActiveLanguage } from '../../../core/active-language';
import { cachedIntl } from '../../../core/intl-cache';
import { DateFormatService } from '../../../core/date-format.service';
import { formatCount } from '../../../core/plural-text';
import { pageTranslator } from '../../../core/page-translator';
import { isRecordKind, kindWordKey, type RecordKind } from '../../../core/graph-cloud/record-kinds';
import { recordKindOf, recordKindOfBox } from './categories';
import { KIND_KEYS, kindId, pairKeyOf, sceneModelOf, type KindKey, type SceneModel } from './er-scene-model';
import { selectionName, type Selection } from './selection';
import type { StatsState } from './type-stats-queue';

/** How many of the busiest types the panel lists with nothing selected. */
const BUSIEST = 5;
const PERCENT = 100;
/** One percent as a fraction: what a share that rounds to none is said to be under. */
const UNDER_ONE = 1 / PERCENT;

/** A type in a list: its name, its records and their share of the records read. */
interface TypeRow { name: string; count: number; share: number }
/** A relationship from the selected type's side: its label, the other end, its count, and the pair it picks. */
interface EdgeRow { label: string; other: string; count: number; pair: Selection }
/** A field's fill. */
interface FieldRow { name: string; declared: boolean | undefined; filled: number; of: number }

@Component({
  selector: 'app-stats-panel',
  standalone: true,
  imports: [TranslocoPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [`
    /* the panel stands in the tab's side panel shell (Q-1058), which gives it its width, its scroll and its aside */
    :host { display: block; font-size: 12.5px; color: var(--text-primary); }
    h2 { position: sticky; top: 0; z-index: 1; margin: 0; padding: 10px 12px 8px; font-size: 13px; font-weight: 600; background: var(--bg-secondary);
      border-bottom: 1px solid var(--border); overflow-wrap: anywhere; }
    section { padding: 8px 12px; border-bottom: 1px solid var(--border); }
    h3 { margin: 0 0 6px; font-size: 11.5px; font-weight: 600; color: var(--text-secondary); text-transform: uppercase; letter-spacing: 0.04em; }
    p { margin: 0 0 6px; }
    ul { list-style: none; margin: 0; padding: 0; }
    li { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: baseline; column-gap: 8px; padding: 2px 0; }
    li .sp-bar { grid-column: 1 / -1; }
    .sp-name { all: unset; cursor: pointer; color: var(--accent); overflow-wrap: anywhere; border-radius: 3px; }
    .sp-name:hover { text-decoration: underline; }
    .sp-name:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    .sp-nums { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; color: var(--text-secondary); }
    .sp-count { color: var(--text-primary); }
    .sp-share { margin-left: 6px; }
    .sp-bar { display: block; height: 4px; margin-top: 2px; border-radius: 2px; background: var(--border); overflow: hidden; }
    .sp-bar > span { display: block; height: 100%; background: var(--accent); }
    .sp-note, .sp-status, .sp-truncated, .sp-fill-truncated { color: var(--text-secondary); }
    /* the status line is a section of its own while it says something; a ready answer is said to a screen reader only (sr-only) */
    .sp-status:not(.sr-only) { margin: 0; padding: 8px 12px; border-bottom: 1px solid var(--border); }
    .sp-retry { padding: 3px 10px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg-elevated, var(--bg-secondary)); color: var(--text-primary); font: inherit; cursor: pointer; }
    .sp-retry:hover { border-color: var(--accent); }
    .sp-retry:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    .sp-truncated, .sp-fill-truncated { color: var(--warning, var(--text-secondary)); }
    .sp-edge { display: flex; flex-wrap: wrap; gap: 4px; align-items: baseline; min-width: 0; }
    .sp-arrow { color: var(--text-secondary); }
    .sp-date { margin-left: 6px; color: var(--text-secondary); font-variant-numeric: tabular-nums; }
    .sp-mark { color: var(--text-secondary); font-style: italic; }
    @media (forced-colors: active) { .sp-bar > span { background: CanvasText; } .sp-bar { border: 1px solid CanvasText; } }
  `],
  template: `
    <div class="sp-root">
      <h2>{{ heading() }}</h2>
      <!-- one status from the start, in every view: a status created with its text in it is not said, one whose text changes is (loading to ready) -->
      <div class="sp-live" role="status">
        @if (status(); as st) {
          <p class="sp-status" [class.sr-only]="st.silent">{{ st.text }}@if (st.reason; as m) { <span class="sp-reason">{{ m }}</span> }</p>
        }
      </div>
      @switch (view()) {
        @case ('space') {
          @if (model().truncated; as t) {
            <section><p class="sp-truncated">{{ 'brain.dataModel.stats.modelTruncated' | transloco: { scan: t.scan, limit: num(t.limit) } }}</p></section>
          }
          <section class="sp-busiest">
            <h3>{{ 'brain.dataModel.stats.busiest' | transloco }}</h3>
            <p class="sp-note">{{ 'brain.dataModel.stats.ofRecordsRead' | transloco }}</p>
            <ul>
              @for (r of busiest(); track r.name) {
                <li>
                  <button type="button" class="sp-name" (click)="pickType(r.name)">{{ r.name }}</button>
                  &ngsp;<span class="sp-nums"><span class="sp-count">{{ num(r.count) }}</span><span class="sp-share">{{ pct(r.share) }}</span></span>
                  <span class="sp-bar" aria-hidden="true"><span [style.width.%]="r.share * 100"></span></span>
                </li>
              }
            </ul>
          </section>
          @if (empty().length) {
            <section class="sp-empty">
              <h3>{{ 'brain.dataModel.stats.empty' | transloco }}</h3>
              <ul>
                @for (n of empty(); track n) { <li><button type="button" class="sp-name" (click)="pickType(n)">{{ n }}</button></li> }
              </ul>
            </section>
          }
          @if (undeclared().length) {
            <section class="sp-undeclared">
              <h3>{{ 'brain.dataModel.stats.undeclared' | transloco }}</h3>
              <ul>
                @for (r of undeclared(); track r.name) {
                  <li><button type="button" class="sp-name" (click)="pickType(r.name)">{{ r.name }}</button>&ngsp;<span class="sp-nums"><span class="sp-count">{{ num(r.count) }}</span></span></li>
                }
              </ul>
            </section>
          }
          @if (model().danglingEdges > 0) {
            <section class="sp-dangling">
              <h3>{{ 'brain.dataModel.stats.dangling' | transloco }}</h3>
              <p class="sp-note">{{ 'brain.dataModel.stats.danglingHint' | transloco }}</p>
              <ul>
                <li><span>{{ 'brain.dataModel.stats.danglingAll' | transloco }}</span>&ngsp;<span class="sp-nums"><span class="sp-count">{{ num(model().danglingEdges) }}</span></span></li>
                @for (d of dangling(); track d.kind) {
                  <li><span>{{ d.word | transloco }}</span>&ngsp;<span class="sp-nums"><span class="sp-count">{{ num(d.count) }}</span></span></li>
                }
              </ul>
            </section>
          }
        }
        @case ('type') {
          @let t = selectedType()!;
          <section class="sp-summary">
            <h3>{{ 'brain.dataModel.stats.records' | transloco }}</h3>
            <ul>
              <li>
                <span class="sp-note">{{ 'brain.dataModel.stats.ofRecordsRead' | transloco }}</span>
                &ngsp;<span class="sp-nums"><span class="sp-count">{{ num(t.count) }}</span><span class="sp-share">{{ pct(t.share) }}</span></span>
                <span class="sp-bar" aria-hidden="true"><span [style.width.%]="t.share * 100"></span></span>
              </li>
            </ul>
            @if (!t.declared) { <p class="sp-mark">{{ 'brain.dataModel.stats.noSchema' | transloco }}</p> }
          </section>
          <section class="sp-stats">
            @if (canRetry()) {
              <p><button type="button" class="sp-retry" (click)="retry.emit()">{{ 'common.retry' | transloco }}</button></p>
            }
            @if (member(); as m) {
              @if (m.truncated?.scan && m.truncated?.limit) {
                <p class="sp-truncated">{{ 'brain.dataModel.stats.countTruncated' | transloco: { limit: num(m.truncated!.limit!) } }}</p>
              }
              <h3>{{ 'brain.dataModel.stats.fields' | transloco }}</h3>
              @if (fields().length) {
                <ul class="sp-fields">
                  @for (f of fields(); track f.name) {
                    <li>
                      <span>{{ f.name }}@if (f.declared === false) { <span class="sp-mark">{{ 'brain.dataModel.notDeclared' | transloco }}</span> }</span>
                      &ngsp;<span class="sp-nums sp-fill">{{ num(f.filled) }} / {{ num(f.of) }}</span>
                      <span class="sp-bar" aria-hidden="true"><span [style.width.%]="f.of ? (f.filled / f.of) * 100 : 0"></span></span>
                    </li>
                  }
                </ul>
              } @else {
                <p class="sp-note">{{ 'brain.dataModel.stats.noFields' | transloco }}</p>
              }
              @if (m.truncated?.fill; as fill) {
                <p class="sp-fill-truncated">{{ 'brain.dataModel.stats.fillTruncated' | transloco: { scanned: num(fill.scanned), of: num(fill.of) } }}</p>
              }
              @if (m.truncated?.fields; as cap) {
                <p class="sp-fill-truncated">{{ 'brain.dataModel.stats.fieldsTruncated' | transloco: { fields: num(cap) } }}</p>
              }
              <p class="sp-newest"><span class="sp-note">{{ 'brain.dataModel.stats.newest' | transloco }}</span>
                @if (m.newest; as e) { <span class="sp-record">{{ e.name ?? e.id }}</span>@if (e.at) {<span class="sp-date">{{ dateOf(e.at) }}</span>} }
                @else { <span class="sp-record">{{ 'brain.dataModel.stats.none' | transloco }}</span> }
              </p>
              <p class="sp-last-changed"><span class="sp-note">{{ 'brain.dataModel.stats.lastChanged' | transloco }}</span>
                @if (m.lastChanged; as e) { <span class="sp-record">{{ e.name ?? e.id }}</span>@if (e.at) {<span class="sp-date">{{ dateOf(e.at) }}</span>} }
                @else { <span class="sp-record">{{ 'brain.dataModel.stats.none' | transloco }}</span> }
              </p>
            }
          </section>
          @if (linked().length) {
            <section>
              <h3>{{ 'brain.dataModel.stats.linked' | transloco }}</h3>
              <ul class="sp-linked">
                @for (k of linked(); track k.key) {
                  <li><button type="button" class="sp-name" (click)="pickKind(k.key)">{{ k.word | transloco }}</button>&ngsp;<span class="sp-nums"><span class="sp-count">{{ num(k.count) }}</span></span></li>
                }
              </ul>
            </section>
          }
          @if (edgesOut().length) {
            <section>
              <h3>{{ 'brain.dataModel.stats.edgesOut' | transloco }}</h3>
              <ul class="sp-edges-out">
                @for (e of edgesOut(); track e.label + '|' + e.other) {
                  <li><span class="sp-edge"><button type="button" class="sp-name" (click)="pick.emit(e.pair)">{{ e.label }}</button><span class="sp-arrow" aria-hidden="true">&ngsp;→&ngsp;</span><button type="button" class="sp-name" (click)="pickType(e.other)">{{ e.other }}</button></span>&ngsp;<span class="sp-nums"><span class="sp-count">{{ num(e.count) }}</span></span></li>
                }
              </ul>
            </section>
          }
          @if (edgesIn().length) {
            <section>
              <h3>{{ 'brain.dataModel.stats.edgesIn' | transloco }}</h3>
              <ul class="sp-edges-in">
                @for (e of edgesIn(); track e.label + '|' + e.other) {
                  <li><span class="sp-edge"><button type="button" class="sp-name" (click)="pickType(e.other)">{{ e.other }}</button><span class="sp-arrow" aria-hidden="true">&ngsp;→&ngsp;</span><button type="button" class="sp-name" (click)="pick.emit(e.pair)">{{ e.label }}</button></span>&ngsp;<span class="sp-nums"><span class="sp-count">{{ num(e.count) }}</span></span></li>
                }
              </ul>
            </section>
          }
        }
        @case ('pair') {
          <section>
            <h3>{{ 'brain.dataModel.stats.pair' | transloco }}</h3>
            <ul class="sp-pair">
              @for (r of pairRows(); track $index) {
                <li><span class="sp-edge">
                  @if (r.fromKind) { <button type="button" class="sp-name" (click)="pickKind(r.fromKind)">{{ r.from | transloco }}</button> }
                  @else { <button type="button" class="sp-name" (click)="pickType(r.from)">{{ r.from }}</button> }
                  <span class="sp-arrow" aria-hidden="true">&ngsp;→&ngsp;</span>
                  @if (r.label) { <span>{{ r.label }}</span><span class="sp-arrow" aria-hidden="true">&ngsp;→&ngsp;</span> }
                  <button type="button" class="sp-name" (click)="pickType(r.to)">{{ r.to }}</button>
                </span>&ngsp;<span class="sp-nums"><span class="sp-count">{{ num(r.count) }}</span></span></li>
              }
            </ul>
          </section>
        }
        @case ('kind') {
          <section>
            <h3>{{ 'brain.dataModel.stats.kind' | transloco }}</h3>
            <ul class="sp-kind">
              @for (r of kindRows(); track r.name) {
                <li><button type="button" class="sp-name" (click)="pickType(r.name)">{{ r.name }}</button>&ngsp;<span class="sp-nums"><span class="sp-count">{{ num(r.count) }}</span></span></li>
              }
            </ul>
          </section>
        }
      }
    </div>
  `,
})
export class StatsPanelComponent {
  readonly model = input.required<ErModel>();
  readonly shown = input.required<SceneModel>();
  readonly selection = input<Selection | null>(null);
  readonly stats = input<StatsState>({ status: 'idle' });
  readonly pick = output<Selection>();
  /** Retry was pressed after a failed read: the tab asks for the selected type again. */
  readonly retry = output<void>();

  private readonly language = inject(ActiveLanguage).language;
  private readonly dates = inject(DateFormatService);
  /** Words in the reader's language, followed by every computed that says them. */
  private readonly say = pageTranslator();

  /** The ids the shown scene draws or shelves: a name outside it is of a switched-off kind. */
  private readonly shownIds = computed(() => new Set(this.shown().nodes.map((n) => n.id)));
  /** The kinds of record switched off: those with a node in the whole model and none in the shown one. */
  private readonly hiddenKinds = computed(() => {
    const ids = this.shownIds(), hidden = new Set<RecordKind>();
    for (const n of sceneModelOf(this.model()).nodes) if (!ids.has(n.id)) hidden.add(recordKindOf(n));
    return hidden;
  });
  /** The records read: the sum of the type counts, which a share is of (not `totals.entities`, which a cut-short read did not reach). */
  private readonly recordsRead = computed(() => this.model().entityTypes.reduce((s, t) => s + t.count, 0));
  /** The model's types the shown scene holds, each with its share. */
  private readonly shownTypes = computed(() => {
    const ids = this.shownIds(), read = this.recordsRead();
    return this.model().entityTypes.filter((t) => ids.has(t.type))
      .map((t) => ({ name: t.type, count: t.count, declared: t.declared, share: read ? t.count / read : 0 }));
  });

  protected readonly view = computed<'space' | 'type' | 'pair' | 'kind'>(() => {
    const s = this.selection();
    if (!s) return 'space';
    if (s.kind === 'type') return 'type';
    return s.kind === 'pair' ? 'pair' : 'kind';
  });

  protected readonly heading = computed(() => {
    const s = this.selection();
    return s ? selectionName(s, this.say) : this.say('brain.dataModel.stats.title');
  });

  // ---- nothing selected

  protected readonly busiest = computed<TypeRow[]>(() => this.shownTypes().filter((t) => t.count > 0)
    .sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)).slice(0, BUSIEST));
  protected readonly empty = computed(() => this.shownTypes().filter((t) => t.count === 0).map((t) => t.name));
  protected readonly undeclared = computed<TypeRow[]>(() => this.shownTypes().filter((t) => !t.declared));
  /** The dangling edges by the kind of their missing end, a switched-off kind left out. */
  protected readonly dangling = computed(() => {
    const hidden = this.hiddenKinds();
    return Object.entries(this.model().danglingByKind ?? {})
      .filter(([kind, count]) => count > 0 && !(isRecordKind(kind) && hidden.has(kind)))
      .map(([kind, count]) => ({ kind, count, word: isRecordKind(kind) ? kindWordKey(kind) : kind }));
  });

  // ---- a type

  protected readonly selectedType = computed(() => {
    const s = this.selection();
    if (s?.kind !== 'type') return null;
    const t = this.model().entityTypes.find((x) => x.type === s.id), read = this.recordsRead();
    return { name: s.id, count: t?.count ?? 0, declared: t?.declared ?? false, share: read && t ? t.count / read : 0 };
  });

  /** The answer's member for this space, once the statistics of the selected type are ready. */
  protected readonly member = computed<TypeStatsMember | null>(() => {
    const st = this.stats(), sel = this.selection();
    if (st.status !== 'ready' || sel?.kind !== 'type' || st.type !== sel.id) return null;
    const members = st.answer.members;
    return members.find((m) => m.spaceId === this.model().spaceId) ?? members[0] ?? null;
  });

  protected readonly fields = computed<FieldRow[]>(() => {
    const m = this.member();
    return m ? m.fields.map((f) => ({ name: f.name, declared: f.declared, filled: f.filled, of: m.scanned })) : [];
  });

  /**
   * What the one status element says of the selected type's statistics, or nothing (none selected, no request yet, or the state is another
   * type's). A ready answer is said by a sentence only a screen reader gets (`silent`): the change from reading to ready is then a change of
   * the status's text, and not a status that empties.
   */
  protected readonly status = computed<{ text: string; silent: boolean; reason: string | null } | null>(() => {
    const s = this.stats(), sel = this.selection();
    if (sel?.kind !== 'type' || s.status === 'idle' || s.type !== sel.id) return null;
    const said = (text: string, reason: string | null = null, silent = false) => ({ text, silent, reason });
    switch (s.status) {
      case 'waiting': case 'loading': return said(this.say('brain.dataModel.stats.loading'));
      case 'busy': return said(this.say('brain.dataModel.stats.busy', { seconds: s.retryIn }));
      case 'unavailable': return said(this.say('brain.dataModel.stats.unavailable'));
      case 'ready': return said(this.say('brain.dataModel.stats.ready'), null, true);
      case 'failed': {
        const key = s.reason === 'forbidden' ? 'brain.dataModel.stats.forbidden' : s.reason === 'timeout' ? 'brain.dataModel.stats.timeout' : 'brain.dataModel.stats.failed';
        return said(this.say(key), s.reason === 'error' ? s.message ?? null : null);
      }
    }
  });
  /** A failed read of the selected type can be asked again. */
  protected readonly canRetry = computed(() => { const s = this.stats(), sel = this.selection(); return s.status === 'failed' && sel?.kind === 'type' && s.type === sel.id; });

  /** The facts, chrono and files linking to the selected type, a switched-off kind left out. */
  protected readonly linked = computed(() => {
    const t = this.selectedTypeOf();
    if (!t) return [];
    const ids = this.shownIds();
    return KIND_KEYS.filter((k) => t.linkedFrom[k] > 0 && ids.has(kindId(k)))
      .map((k) => ({ key: k, count: t.linkedFrom[k], word: kindWordKey(recordKindOfBox(k)) }));
  });

  protected readonly edgesOut = computed<EdgeRow[]>(() => this.edgesOf('out'));
  protected readonly edgesIn = computed<EdgeRow[]>(() => this.edgesOf('in'));

  // ---- a line, a kind

  /** The selected pair's relationships both ways, or for a kind's line its one link. */
  protected readonly pairRows = computed(() => {
    const s = this.selection();
    if (s?.kind !== 'pair') return [];
    const kindEnd = KIND_KEYS.find((k) => kindId(k) === s.a || kindId(k) === s.b);
    if (kindEnd) {
      const type = s.a === kindId(kindEnd) ? s.b : s.a;
      const p = this.shown().pairs.find((x) => x.key === s.key);
      return p ? [{ from: kindWordKey(recordKindOfBox(kindEnd)), fromKind: kindEnd as KindKey | null, label: null as string | null, to: type, count: p.count }] : [];
    }
    return this.model().relationships
      .filter((r) => (r.from === s.a && r.to === s.b) || (r.from === s.b && r.to === s.a))
      .map((r) => ({ from: r.from, fromKind: null as KindKey | null, label: r.label as string | null, to: r.to, count: r.count }));
  });

  protected readonly kindRows = computed(() => {
    const s = this.selection();
    if (s?.kind !== 'record-kind') return [];
    const ids = this.shownIds();
    return this.model().entityTypes.filter((t) => t.linkedFrom[s.key] > 0 && ids.has(t.type))
      .map((t) => ({ name: t.type, count: t.linkedFrom[s.key] }));
  });

  // ---- helpers

  protected pickType(id: string): void { this.pick.emit({ kind: 'type', id }); }
  protected pickKind(key: KindKey): void { this.pick.emit({ kind: 'record-kind', key }); }

  /** A count as the reader's language writes it. */
  protected num(n: number): string { return formatCount(this.language(), n); }
  /** A share in whole percent as the reader's language writes it ("40%", "40 %"); a share too small to round to 1 % is said as under it, not as none. */
  protected pct(share: number): string {
    const language = this.language() || 'en';
    const percent = cachedIntl<Intl.NumberFormat | null>(`PercentFormat|${language}`, () => new Intl.NumberFormat(language, { style: 'percent' }), () => null);
    const p = Math.round(share * PERCENT);
    const write = (fraction: number): string => (percent ? percent.format(fraction) : `${Math.round(fraction * PERCENT)}%`);
    return share > 0 && p === 0 ? `<${write(UNDER_ONE)}` : write(p / PERCENT);
  }
  /** A record's date as a calendar date in the reader's format. */
  protected dateOf(at: string): string {
    const d = new Date(at);
    return Number.isNaN(d.getTime()) ? '' : this.dates.calendarDate(d);
  }

  private selectedTypeOf() {
    const s = this.selection();
    return s?.kind === 'type' ? this.model().entityTypes.find((t) => t.type === s.id) ?? null : null;
  }

  /** The selected type's relationships out of it or into it, each to an end the shown scene holds; a self-relationship is in both. */
  private edgesOf(way: 'out' | 'in'): EdgeRow[] {
    const s = this.selection();
    if (s?.kind !== 'type') return [];
    const ids = this.shownIds();
    const mine = (r: ErRelationship): boolean => (way === 'out' ? r.from === s.id : r.to === s.id);
    return this.model().relationships.filter(mine).map((r) => {
      const other = way === 'out' ? r.to : r.from;
      const [a, b] = r.from < r.to ? [r.from, r.to] : [r.to, r.from];
      return { label: r.label, other, count: r.count, pair: { kind: 'pair', key: pairKeyOf(a, b), a, b } as Selection };
    }).filter((e) => ids.has(e.other));
  }

}
