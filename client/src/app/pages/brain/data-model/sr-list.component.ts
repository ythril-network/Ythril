/**
 * The Data model tab's visually hidden list (bundle-431, Q-1059; design 4, 8.7, 9.4, 9.10, 10.9): one item per drawn type, ordered by its count
 * and then its name, each naming its count and its relationships (the other end and their count), then one item per drawn kind box.
 *
 * Unlike the Graph tab's list (graph-cloud-sr-list.component.ts, read-only), this one is the keyboard route to selection: it is one Tab stop
 * with a roving tabindex (the arrow keys move it, Enter picks), it marks the selection with `aria-current`, and while focus is inside it it shows
 * as an overlay at the scene's corner that takes no layout space, so a keyboard reader sees where they are (WCAG 2.4.7). Each item is the shared
 * pick row (design 8.8).
 *
 * The scene's boxes are drawn on a canvas (Q-1118, D5 as amended by V5), so the list is the keyboard route to a box: `focusedId` tells the scene
 * which box's item holds focus (it draws the focus ring there), and `focusItem(id)` moves focus to a box's item (after a panel pick and after
 * the 600 px flip). The overlay opens when focus comes into the list by the keyboard or a click (where the browser's `:focus-visible` would show
 * a ring), never when `focusItem` moves focus there while the canvas draws (`canvasRings`): the ring on the canvas is the indicator then, until the
 * canvas stops drawing (`canvasRings` turns false) with focus still on an item: the overlay opens at that moment. The rule is not read from `:focus-visible`
 * itself: the arrow keys move focus by script, and jsdom answers false for a script's `focus()`, so the matcher would differ from the browser.
 *
 * A large space's list is made a part at a time, one a turn of the page (Q-1121). It starts empty, so its items are told the height they may take
 * (`watchRoom`) before the first of them stands and not worked out twice. An item asked for before its part is there (`focusItem`, the End key) is
 * made at once, with every part before it. The list of a space small enough to be placed at once (`PLACE_AT_ONCE_MAX`) stands at once too.
 *
 * What it prevents: a screen reader or keyboard reader who cannot reach the scene's boxes, a second, different order of the boxes (the
 * scene's arrow keys move in `listOrderOf`'s order), and a tab that stands still for seconds while the list of thousands of types is made.
 */
import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, Injector, afterNextRender, computed, effect, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import type { ErEntityType, ErModel } from '../../../core/er-model.types';
import { kindWordKey } from '../../../core/graph-cloud/record-kinds';
import { PluralText } from '../../../core/plural-text.service';
import { formatCount } from '../../../core/plural-text';
import { ActiveLanguage } from '../../../core/active-language';
import { pageTranslator } from '../../../core/page-translator';
import { rovingIndex } from '../../../shared/roving-focus';
import { PickRowComponent } from '../../../shared/pick-row.component';
import { KIND_KEYS, kindId, type KindKey, type SceneModel, type SceneNode } from './er-scene-model';
import { recordKindOfBox } from './categories';
import { PART_ROWS, partsMade } from './one-a-turn';
import { cloudOf, listOrderOf } from './scene-geometry';
import { PLACE_AT_ONCE_MAX } from './scene-placing';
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

/**
 * The most other ends an item's words list before "+K more". The words are clamped to the overlay's height at a whole line, which gives a sighted reader
 * no sign that more follows; an item with more ends than this shows this many and the count of the rest, in its text, so the cue is never clipped
 * with the words past it.
 */
const ENDS_SHOWN = 6;

/**
 * One item: its box, the selection it picks, its name and what is said after it. `words` is what a sighted reader sees; `full` is every end, kept for
 * a screen reader when `words` leaves ends out (null when it leaves none out).
 */
interface Item { readonly id: string; readonly pick: Selection; readonly name: string; readonly note: string | null; readonly words: string; readonly full: string | null }

/** What the items' words are made from, looked up once for the whole list: the drawn boxes, each box's relationships by the other end, each type by its name. */
interface About { readonly drawn: ReadonlySet<string>; readonly ends: ReadonlyMap<string, ReadonlyMap<string, number>>; readonly types: ReadonlyMap<string, ErEntityType> }

@Component({
  selector: 'app-data-model-sr-list',
  standalone: true,
  imports: [TranslocoPipe, PickRowComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [`
    :host { display: contents; }
    /*
     * what an item takes from the list is the same whether the list is hidden or open (Q-1121): the styles it inherits, and the width it is laid out
     * in. A change of either has every item worked out again as the list opens, a tenth of a second for 2,000 of them; and in the one pixel that the
     * page's own sr-only rule leaves a hidden box, the words of an item break at every letter, which took seconds to lay out. The room of the
     * scrollbar is kept in both, or the one that comes as the list opens makes every item narrower. The hidden list shows nothing and takes no
     * pointer all the same, since it is clipped to nothing.
     */
    ul.sr-only {
      list-style: none; white-space: normal; pointer-events: auto; scrollbar-gutter: stable;
      width: auto; max-width: min(420px, 100%); margin: 0; padding: 6px; border: 1px solid transparent;
    }
    /*
     * the room the overlay may take: the scene's corner inset, a box of its own size that no content moves. Its height is told to the items as
     * --sr-room (watchRoom). It takes no pointer: only the list inside does.
     */
    .sr-frame {
      position: absolute; inset: var(--sr-inset); z-index: 3; pointer-events: none;
      --sr-inset: 8px;
      /* what the overlay and an item spend on their own: the overlay's padding (6px) and border (1px) twice, an item's padding (3px) and border (1px) twice */
      --sr-chrome: 22px;
    }
    /*
     * while focus is inside, the list is drawn over the scene's top left corner: out of the layout (the scene keeps its size), the global
     * sr-only clip undone, scrolling on its own within the scene's height (design 9.4, 10.9). A focused item is scrolled to with the ring it draws
     * (2px at 1px out, so 4px) inside the overlay's scrollport.
     */
    .sr-only.sr-overlay {
      position: absolute; top: 0; left: 0; height: auto; max-height: 100%;
      overflow: auto; clip: auto; clip-path: none; scroll-padding: 6px;
      background: var(--bg-elevated); border-color: var(--border); border-radius: var(--radius-sm);
      box-shadow: 0 4px 12px rgb(0 0 0 / 0.25);
    }
    /*
     * a button keeps its text on one line by its own sheet, so the words say they wrap: an item's relationships end inside the overlay, not past it.
     * An item is never taller than the overlay (D6-3: one of 63 relationships was, and a focused one scrolled to its middle showed neither edge of its
     * ring): the words end at the last whole line that fits (the plain height first, for a browser with no round()). An item with many ends shows
     * the first few and "+K more" (a sighted reader's cue), and a copy of all of them that a screen reader reads (the shown words are aria-hidden).
     * No scroll-margin on the item: focus scrolls the button, which a margin on the li does not reach; the overlay's scroll-padding keeps the ring in.
     */
    .dl-words {
      flex: 2; min-width: 0; color: var(--text-secondary); font-size: 11.5px; white-space: normal; overflow-wrap: anywhere; overflow: hidden;
      max-height: calc(var(--sr-room) - var(--sr-chrome));
      max-height: round(down, calc(var(--sr-room) - var(--sr-chrome)), 1lh);
    }
    @media (forced-colors: active) { .sr-only.sr-overlay { border-color: CanvasText; } }
  `],
  template: `
    <div class="sr-frame" #frame>
      <ul class="sr-only" [class.sr-overlay]="inside()" [attr.aria-label]="'brain.dataModel.list.label' | transloco"
          (focusin)="onFocusIn($event)" (focusout)="onFocusOut($event)" (keydown)="onKey($event)">
        @for (it of items(); track it.id) {
          <li><app-pick-row [label]="it.name" [note]="it.note" [current]="isCurrent(it)" [roving]="it.id === stopId()" (press)="pick.emit(it.pick)">
            &ngsp;@if (it.full === null) {
              <span class="dl-words">{{ it.words }}</span>
            } @else {
              <span class="dl-words" aria-hidden="true">{{ it.words }}</span><span class="sr-only">{{ it.full }}</span>
            }
          </app-pick-row></li>
        }
      </ul>
    </div>
  `,
})
export class DataModelSrListComponent {
  /** The scene without the switched-off kinds: the list names what it draws. */
  readonly shown = input.required<SceneModel>();
  /** The whole model: each type's relationships and their counts. */
  readonly model = input.required<ErModel>();
  /** The selected type, kind or line, marked with `aria-current`. */
  readonly selection = input<Selection | null>(null);
  /**
   * The canvas draws the focus ring on the box whose item holds focus. False while the scene draws nothing (its chunk still loads, or it is
   * unavailable): `focusItem` then opens the overlay, as the keyboard does, so a focused item is never one with no indicator at all.
   */
  readonly canvasRings = input(true);
  /** An item was picked (Enter or a click). */
  readonly pick = output<Selection>();
  /**
   * The box whose item holds focus, each time it changes; null when focus leaves the list. It follows focusin and focusout, not the arrow keys'
   * Tab stop, which the selection resets.
   */
  readonly focusedId = output<string | null>();

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly plural = inject(PluralText);
  private readonly active = inject(ActiveLanguage);
  private readonly say = pageTranslator();
  private readonly injector = inject(Injector);

  /** Focus is inside the list: it shows as an overlay. */
  protected readonly inside = signal(false);
  /** The item the arrow keys moved the Tab stop to; null until they do, and again when the selection changes. */
  private readonly rover = signal<string | null>(null);
  /** The id last told through `focusedId`, so a move inside the list is told once. */
  private told: string | null = null;
  /** `focusItem` is moving focus: the overlay stays closed (the canvas's focus ring is the indicator). */
  private quiet = false;
  private readonly frame = viewChild.required<ElementRef<HTMLElement>>('frame');

  /** The boxes in the scene's order, whether their items are made or not. */
  private readonly order = computed(() => listOrderOf(this.shown()));
  /** The list in parts of {@link PART_ROWS}: a part's items are made when it is first read, and again when their words change. */
  private readonly parts = computed(() => {
    const nodes = this.order(), model = this.model();
    const about: About = { drawn: new Set(cloudOf(this.shown()).map((x) => x.id)), ends: relationshipEndsOf(model), types: new Map(model.entityTypes.map((t) => [t.type, t])) };
    return Array.from({ length: Math.ceil(nodes.length / PART_ROWS) }, (_, i) => {
      const some = nodes.slice(i * PART_ROWS, (i + 1) * PART_ROWS);
      return computed(() => some.map((n) => this.itemOf(n, about)));
    });
  });
  /** How many parts are made: all of a small space's at once, else none at first and one more a turn. A list once whole stays whole when the model is read again. */
  private readonly made = partsMade(() => this.parts().length, undefined, () => (this.order().length > PLACE_AT_ONCE_MAX ? 0 : this.parts().length));
  /** The items made so far, from the first on. */
  protected readonly items = computed<Item[]>(() => this.parts().slice(0, this.made()).flatMap((part) => part()));
  /** The one item that takes Tab: the one the arrows moved to, else the selected one, else the first. */
  protected readonly stopId = computed(() => {
    const ids = this.items().map((it) => it.id), r = this.rover(), s = this.selection();
    if (r !== null && ids.includes(r)) return r;
    const sel = s?.kind === 'type' ? s.id : s?.kind === 'record-kind' ? kindId(s.key) : null;
    return sel !== null && ids.includes(sel) ? sel : ids[0] ?? null;
  });

  constructor() {
    effect(() => { this.selection(); untracked(() => this.rover.set(null)); });
    // the canvas stopped drawing its rings (context lost, out of memory) while an item held focus that `focusItem` gave quietly: the overlay opens then
    effect(() => { if (!this.canvasRings()) untracked(() => { if (this.host.nativeElement.contains(this.host.nativeElement.ownerDocument.activeElement)) this.inside.set(true); }); });
    // the one guard for every path that opens the overlay (D7-2): the item that holds focus was scrolled to inside the 1 px clipped box, so once the overlay box exists it is scrolled into view there
    effect(() => { if (this.inside()) afterNextRender(() => this.scrollFocusedIntoView(), { injector: this.injector }); });
    const gone = inject(DestroyRef);
    afterNextRender(() => gone.onDestroy(this.watchRoom(this.frame().nativeElement)));
  }

  /**
   * Tells the items the height of the frame, now and whenever it changes, until what it returns is called. The styles could ask for that height
   * themselves, in container units (cqh), but then the browser lays the whole page out before it answers any question of style, and works out every
   * item again whenever the frame's width changes: a third of a second on a pick with 2,000 types (Q-1121).
   */
  private watchRoom(frame: HTMLElement): () => void {
    if (typeof ResizeObserver !== 'function') return () => undefined;
    let told = -1;
    const watch = new ResizeObserver(() => {
      const height = frame.clientHeight;
      if (height === told) return;
      told = height;
      frame.style.setProperty('--sr-room', `${height}px`);
    });
    watch.observe(frame);
    return () => watch.disconnect();
  }

  /** The item that holds focus, scrolled only as far as the overlay's scrollport needs (its scroll-padding keeps the ring in); nothing when focus is not on an item. */
  private scrollFocusedIntoView(): void {
    const focused = this.host.nativeElement.ownerDocument.activeElement;
    const at = this.buttons().findIndex((b) => b === focused || b.contains(focused));
    this.buttons()[at]?.scrollIntoView?.({ block: 'nearest' });
  }

  protected isCurrent(it: Item): boolean {
    const s = this.selection();
    return (s?.kind === 'type' && it.pick.kind === 'type' && s.id === it.pick.id) || (s?.kind === 'record-kind' && it.pick.kind === 'record-kind' && s.key === it.pick.key);
  }

  /**
   * Move focus to the item of box `id` and make it the Tab stop; an id the list does not hold leaves focus where it is. An item not rendered yet
   * (the list arrives with the wide layout, or its part was not made) is focused after the next render.
   */
  focusItem(id: string): void {
    const at = this.order().findIndex((n) => n.id === id);
    if (at < 0) return;
    this.makeUpTo(at);
    this.rover.set(id);
    const now = this.buttonOf(id);
    if (now) { this.focusQuietly(now); return; }
    afterNextRender(() => { const later = this.buttonOf(id); if (later) this.focusQuietly(later); }, { injector: this.injector });
  }

  /** Make every part up to the one that holds the item at `at`. */
  private makeUpTo(at: number): void {
    const parts = Math.floor(at / PART_ROWS) + 1;
    if (parts > this.made()) this.made.set(parts);
  }

  protected onFocusIn(e: FocusEvent): void {
    const target = e.target as Element | null;
    if (!this.quiet) this.inside.set(true);
    const at = this.buttons().findIndex((b) => b === target || b.contains(target));
    this.tell(at < 0 ? null : this.items()[at]?.id ?? null);
  }

  protected onFocusOut(e: FocusEvent): void {
    const next = e.relatedTarget as Node | null;
    if (next && this.host.nativeElement.contains(next)) return;
    this.inside.set(false);
    this.tell(null);
  }

  private tell(id: string | null): void {
    if (id === this.told) return;
    this.told = id;
    this.focusedId.emit(id);
  }

  private buttons(): HTMLButtonElement[] { return Array.from(this.host.nativeElement.querySelectorAll<HTMLButtonElement>('li button')); }

  private buttonOf(id: string): HTMLButtonElement | null {
    const at = this.items().findIndex((it) => it.id === id);
    return at < 0 ? null : this.buttons()[at] ?? null;
  }

  private focusQuietly(b: HTMLButtonElement): void {
    this.quiet = this.canvasRings();
    try { b.focus(); } finally { this.quiet = false; }
  }

  /** The arrows (and Home, End) move the Tab stop and the focus; Enter picks the focused item, once (the browser's click from it is prevented). */
  protected onKey(e: KeyboardEvent): void {
    const buttons = this.buttons();
    const at = buttons.findIndex((b) => b === e.target || b.contains(e.target as Node));
    if (at < 0) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      const it = this.items()[at];
      if (it) this.pick.emit(it.pick);
      return;
    }
    const order = this.order(), to = rovingIndex(e.key, at, order.length, { axis: 'vertical', wrap: false });
    if (to < 0) return;
    e.preventDefault();
    const id = order[to]?.id;
    if (id === undefined) return;
    this.makeUpTo(to);
    this.rover.set(id);
    if (buttons[to]) buttons[to].focus();
    else afterNextRender(() => this.buttonOf(id)?.focus(), { injector: this.injector });
  }

  private num(n: number): string { return formatCount(this.active.language() || 'en', n); }
  /**
   * The one place the "more than ENDS_SHOWN" rule is applied. `shown` is the ends a sighted reader sees: the first ENDS_SHOWN, then "+K more" for the rest.
   * `full` is every end, kept for a screen reader, or null when `shown` leaves none out.
   */
  private visibleEnds(ends: readonly string[]): { readonly shown: readonly string[]; readonly full: readonly string[] | null } {
    if (ends.length <= ENDS_SHOWN) return { shown: ends, full: null };
    return { shown: [...ends.slice(0, ENDS_SHOWN), this.say('brain.dataModel.more', { count: this.num(ends.length - ENDS_SHOWN) })], full: ends };
  }
  private kindWord(k: KindKey): string { return this.say(kindWordKey(recordKindOfBox(k))); }

  /** A box's item: a type with its count, its relationships by the other end and the drawn kinds linking to it; a kind with the types it links to. */
  private itemOf(n: SceneNode, { drawn, ends: endsOf, types: typeOf }: About): Item {
    if (n.kind === 'kind' && n.kindKey) {
      const key = n.kindKey;
      const types = [...typeOf.values()].filter((t) => t.linkedFrom[key] > 0 && drawn.has(t.type)).map((t) => `${t.type} ${this.num(t.linkedFrom[key])}`);
      const phrase = this.plural.text('brain.dataModel.list.links', n.count);
      const { shown, full } = this.visibleEnds(types);
      return { id: n.id, pick: { kind: 'record-kind', key }, name: this.kindWord(key), note: null, words: withEnds(phrase, shown), full: full && withEnds(phrase, full) };
    }
    const byEnd = endsOf.get(n.id) ?? new Map<string, number>();
    const total = [...byEnd.values()].reduce((s, c) => s + c, 0);
    const ends = [...byEnd].map(([other, c]) => `${other} ${this.num(c)}`);
    const type = typeOf.get(n.id);
    const kinds = KIND_KEYS.filter((k) => drawn.has(kindId(k)) && (type?.linkedFrom[k] ?? 0) > 0).map((k) => `${this.kindWord(k)} ${this.num(type!.linkedFrom[k])}`);
    const wordsOf = (listed: readonly string[]): string => [
      this.plural.text('brain.dataModel.list.records', n.count),
      withEnds(this.plural.text('brain.dataModel.list.relationships', total), listed),
      ...(kinds.length ? [withEnds(this.say('brain.dataModel.list.linkedFrom'), kinds)] : []),
    ].join('; ');
    const note = n.kind === 'type' && !n.declared ? this.say('brain.dataModel.list.undeclared') : null;
    const { shown, full } = this.visibleEnds(ends);
    return { id: n.id, pick: { kind: 'type', id: n.id }, name: n.id, note, words: wordsOf(shown), full: full && wordsOf(full) };
  }
}
