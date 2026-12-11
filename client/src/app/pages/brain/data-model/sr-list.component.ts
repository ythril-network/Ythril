/**
 * The Data model tab's visually hidden list (bundle-431, Q-1059; design 4, 8.7, 9.4, 9.10, 10.9): one item per drawn type, ordered by its count
 * and then its name, each naming its count and its relationships (the other end and their count), then one item per drawn kind box.
 *
 * Unlike the Graph tab's list (graph-cloud-sr-list.component.ts, read-only), this one is the keyboard route to selection: it is one Tab stop
 * with a roving tabindex (the arrow keys move it, Enter picks), it marks the selection with `aria-current`, and while focus is inside it it shows
 * as an overlay at the scene's corner that takes no layout space, so a keyboard reader sees where they are (WCAG 2.4.7). Each item is the shared
 * pick row (design 8.8).
 *
 * What it prevents: a screen reader or keyboard reader who cannot reach the scene's boxes, and a second, different order of the boxes (the
 * scene's arrow keys move in `listOrderOf`'s order).
 */
import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import type { ErModel } from '../../../core/er-model.types';
import { kindWordKey } from '../../../core/graph-cloud/record-kinds';
import { PluralText } from '../../../core/plural-text.service';
import { formatCount } from '../../../core/plural-text';
import { ActiveLanguage } from '../../../core/active-language';
import { pageTranslator } from '../../../core/page-translator';
import { rovingIndex } from '../../../shared/roving-focus';
import { PickRowComponent } from '../../../shared/pick-row.component';
import { KIND_KEYS, kindId, type KindKey, type SceneModel, type SceneNode } from './er-scene-model';
import { recordKindOfBox } from './categories';
import { cloudOf, listOrderOf } from './scene-geometry';
import type { Selection } from './selection';

/** A phrase and the other ends it counts: "7 relationships: Gate 4, Flow 2". */
const withEnds = (phrase: string, ends: readonly string[]): string => (ends.length ? `${phrase}: ${ends.join(', ')}` : phrase);

/**
 * Each box's relationships by the other end: for every type or endpoint, the other end's name and the sum of their counts. A relationship of a
 * box to itself is one entry, its own name. Built once per model, so an item reads its box's ends instead of scanning every relationship.
 */
function relationshipEndsOf(model: ErModel): Map<string, Map<string, number>> {
  const ends = new Map<string, Map<string, number>>();
  const add = (box: string, other: string, count: number): void => {
    const byEnd = ends.get(box) ?? new Map<string, number>();
    byEnd.set(other, (byEnd.get(other) ?? 0) + count);
    ends.set(box, byEnd);
  };
  for (const r of model.relationships) {
    add(r.from, r.to, r.count);
    if (r.to !== r.from) add(r.to, r.from, r.count);
  }
  return ends;
}

/** One item: its box, the selection it picks, its name and what is said after it. */
interface Item { readonly id: string; readonly pick: Selection; readonly name: string; readonly note: string | null; readonly words: string }

@Component({
  selector: 'app-data-model-sr-list',
  standalone: true,
  imports: [TranslocoPipe, PickRowComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [`
    :host { display: contents; }
    ul { list-style: none; }
    /*
     * while focus is inside, the list is drawn over the scene's top left corner: out of the layout (the scene keeps its size), the global
     * sr-only clip undone, scrolling on its own within the scene's height (design 9.4, 10.9)
     */
    .sr-only.sr-overlay {
      position: absolute; top: 8px; left: 8px; z-index: 3;
      width: auto; height: auto; max-width: min(420px, calc(100% - 16px)); max-height: calc(100% - 16px);
      margin: 0; padding: 6px; overflow: auto; clip: auto; clip-path: none; white-space: normal;
      background: var(--bg-elevated); border: 1px solid var(--border); border-radius: var(--radius-sm);
      box-shadow: 0 4px 12px rgb(0 0 0 / 0.25);
    }
    /* a button keeps its text on one line by its own sheet, so the words say they wrap: an item's relationships end inside the overlay, not past it */
    .dl-words { flex: 2; min-width: 0; color: var(--text-secondary); font-size: 11.5px; white-space: normal; overflow-wrap: anywhere; }
    @media (forced-colors: active) { .sr-only.sr-overlay { border-color: CanvasText; } }
  `],
  template: `
    <ul class="sr-only" [class.sr-overlay]="inside()" [attr.aria-label]="'brain.dataModel.list.label' | transloco"
        (focusin)="inside.set(true)" (focusout)="onFocusOut($event)" (keydown)="onKey($event)">
      @for (it of items(); track it.id) {
        <li><app-pick-row [label]="it.name" [note]="it.note" [current]="isCurrent(it)" [roving]="it.id === stopId()" (press)="pick.emit(it.pick)">
          &ngsp;<span class="dl-words">{{ it.words }}</span>
        </app-pick-row></li>
      }
    </ul>
  `,
})
export class DataModelSrListComponent {
  /** The scene without the switched-off kinds: the list names what it draws. */
  readonly shown = input.required<SceneModel>();
  /** The whole model: each type's relationships and their counts. */
  readonly model = input.required<ErModel>();
  /** The selected type, kind or line, marked with `aria-current`. */
  readonly selection = input<Selection | null>(null);
  /** An item was picked (Enter or a click). */
  readonly pick = output<Selection>();

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly plural = inject(PluralText);
  private readonly active = inject(ActiveLanguage);
  private readonly say = pageTranslator();

  /** Focus is inside the list: it shows as an overlay. */
  protected readonly inside = signal(false);
  /** The item the arrow keys moved the Tab stop to; null until they do, and again when the selection changes. */
  private readonly rover = signal<string | null>(null);

  protected readonly items = computed<Item[]>(() => {
    const shown = this.shown(), drawn = new Set(cloudOf(shown).map((x) => x.id)), ends = relationshipEndsOf(this.model());
    return listOrderOf(shown).map((n) => this.itemOf(n, drawn, ends));
  });
  /** The one item that takes Tab: the one the arrows moved to, else the selected one, else the first. */
  protected readonly stopId = computed(() => {
    const ids = this.items().map((it) => it.id), r = this.rover(), s = this.selection();
    if (r !== null && ids.includes(r)) return r;
    const sel = s?.kind === 'type' ? s.id : s?.kind === 'record-kind' ? kindId(s.key) : null;
    return sel !== null && ids.includes(sel) ? sel : ids[0] ?? null;
  });

  constructor() {
    effect(() => { this.selection(); untracked(() => this.rover.set(null)); });
  }

  protected isCurrent(it: Item): boolean {
    const s = this.selection();
    return (s?.kind === 'type' && it.pick.kind === 'type' && s.id === it.pick.id) || (s?.kind === 'record-kind' && it.pick.kind === 'record-kind' && s.key === it.pick.key);
  }

  protected onFocusOut(e: FocusEvent): void {
    const next = e.relatedTarget as Node | null;
    if (!next || !this.host.nativeElement.contains(next)) this.inside.set(false);
  }

  /** The arrows (and Home, End) move the Tab stop and the focus; Enter picks the focused item, once (the browser's click from it is prevented). */
  protected onKey(e: KeyboardEvent): void {
    const buttons = Array.from(this.host.nativeElement.querySelectorAll<HTMLButtonElement>('li button'));
    const at = buttons.findIndex((b) => b === e.target || b.contains(e.target as Node));
    if (at < 0) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      const it = this.items()[at];
      if (it) this.pick.emit(it.pick);
      return;
    }
    const to = rovingIndex(e.key, at, buttons.length, { axis: 'vertical', wrap: false });
    if (to < 0) return;
    e.preventDefault();
    const it = this.items()[to];
    if (!it) return;
    this.rover.set(it.id);
    buttons[to]?.focus();
  }

  private num(n: number): string { return formatCount(this.active.language() || 'en', n); }
  private kindWord(k: KindKey): string { return this.say(kindWordKey(recordKindOfBox(k))); }

  /** A box's item: a type with its count, its relationships by the other end and the drawn kinds linking to it; a kind with the types it links to. */
  private itemOf(n: SceneNode, drawn: ReadonlySet<string>, endsOf: ReadonlyMap<string, ReadonlyMap<string, number>>): Item {
    const model = this.model();
    if (n.kind === 'kind' && n.kindKey) {
      const key = n.kindKey;
      const types = model.entityTypes.filter((t) => t.linkedFrom[key] > 0 && drawn.has(t.type)).map((t) => `${t.type} ${this.num(t.linkedFrom[key])}`);
      const words = withEnds(this.plural.text('brain.dataModel.list.links', n.count), types);
      return { id: n.id, pick: { kind: 'record-kind', key }, name: this.kindWord(key), note: null, words };
    }
    const byEnd = endsOf.get(n.id) ?? new Map<string, number>();
    const total = [...byEnd.values()].reduce((s, c) => s + c, 0);
    const ends = [...byEnd].map(([other, c]) => `${other} ${this.num(c)}`);
    const type = model.entityTypes.find((t) => t.type === n.id);
    const kinds = KIND_KEYS.filter((k) => drawn.has(kindId(k)) && (type?.linkedFrom[k] ?? 0) > 0).map((k) => `${this.kindWord(k)} ${this.num(type!.linkedFrom[k])}`);
    const words = [
      this.plural.text('brain.dataModel.list.records', n.count),
      withEnds(this.plural.text('brain.dataModel.list.relationships', total), ends),
      ...(kinds.length ? [withEnds(this.say('brain.dataModel.list.linkedFrom'), kinds)] : []),
    ].join('; ');
    return { id: n.id, pick: { kind: 'type', id: n.id }, name: n.id, note: n.kind === 'type' && !n.declared ? this.say('brain.dataModel.list.undeclared') : null, words };
  }
}
