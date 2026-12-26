/**
 * How the Data model tab waits for the places of a large space (Q-1121): above `PLACE_AT_ONCE_MAX` drawn boxes the scene is mounted only once its
 * places are there, found off the page's thread (`PLACE_IN_STEPS`), and until then the tab shows how far that is.
 *
 * ## What it answers
 *
 * - `arrive`: shows a model that was read. A small one at once. A large one in turns of the page: the scene model, then the panels, the list, and
 *   the request for its places (`parts`), and once they are there the scene, since together they would hold the page for longer than each alone.
 * - `ready`: the scene can be mounted, a small space's always. `placed` is what it is mounted with, null for a small space, which places itself.
 * - `share`, `failed` and `status` say how the placement stands. `retry` places again and leaves the model and the selection alone.
 *
 * The count is of the whole model with every kind of record on, so a switch neither starts a placement nor makes a large space a small one.
 *
 * ## What it prevents
 *
 * - A scene without places: its camera, its clicks and its focus ring are written for places that are there.
 * - The answer for a space that was left, drawn under another: a run ends with its scene model, and an answer after that reaches no one.
 * - A placement on a phone, where no scene is drawn (there is no stage to place it for), and a second one after a visit to the phone width.
 */
import { ElementRef, Injector, afterNextRender, computed, effect, inject, signal, untracked, type Signal } from '@angular/core';
import type { ErModel } from '../../../core/er-model.types';
import { nextTask } from '../../../core/diagram-layout';
import { sceneModelOf, type SceneModel } from './er-scene-model';
import { oneATurn } from './one-a-turn';
import type { PlacedScene } from './placement-request';
import { PLACE_IN_STEPS } from './placement-token';
import { cloudOf } from './scene-geometry';
import { viewportOf } from './scene-types';
import { TurnRow } from './turn-row';

/** A space of at most this many drawn boxes is placed in the page's own turn as it opens (well under a second); a larger one waits for its places. */
export const PLACE_AT_ONCE_MAX = 150;
/** The parts of a large model in the order they arrive, one a turn of the page. */
export const PART_PANELS = 1, PART_LIST = 2, PART_PLACES = 3;

type Placement = { readonly scene: SceneModel } & (
  | { readonly kind: 'placing'; readonly share: number }
  | { readonly kind: 'placed'; readonly placed: PlacedScene }
  | { readonly kind: 'failed'; readonly reason: string });

const isLarge = (scene: SceneModel): boolean => cloudOf(scene).length > PLACE_AT_ONCE_MAX;

/** Made in an injection context (a field of the tab): its effects end with the tab, and with them a run. */
export class ScenePlacing {
  private readonly host = inject(PLACE_IN_STEPS);
  private readonly injector = inject(Injector);
  private readonly turns = inject(TurnRow);
  /** How many parts of the model have arrived; all of them for a small space. */
  readonly parts = signal(PART_PLACES);
  private readonly state = signal<Placement | null>(null);
  /** Counts the Retry presses. */
  private readonly attempt = signal(0);
  private readonly large = computed(() => { const s = this.whole(); return s && isLarge(s) ? s : null; });
  /** The placement of the model shown now: one of a model that went is none. */
  private readonly current = computed(() => { const s = this.state(); return s && s.scene === this.large() ? s : null; });
  readonly placed = computed(() => { const c = this.current(); return c?.kind === 'placed' ? c.placed : null; });
  readonly ready = computed(() => !this.large() || this.placed() !== null);
  readonly failed = computed(() => { const c = this.current(); return c?.kind === 'failed' ? c : null; });
  readonly share = computed(() => { const c = this.current(); return c?.kind === 'placing' ? c.share : 0; });
  /** What the tab's status region says, as a key; it holds no share, which would be read out again at every step. */
  readonly status = computed(() => { const k = this.current()?.kind; return k === 'placing' ? 'brain.dataModel.placing' : k === 'placed' ? 'brain.dataModel.placed' : null; });
  private run: AbortController | null = null;

  constructor(private readonly whole: Signal<SceneModel | null>, private readonly stage: Signal<ElementRef<HTMLElement> | undefined>) {
    oneATurn(this.parts, () => PART_PLACES);
    // a run belongs to its scene model: it ends when another comes, when the model goes, and with the tab
    effect((onCleanup) => {
      this.large();
      onCleanup(() => { this.run?.abort(new DOMException('the model was left', 'AbortError')); this.run = null; });
      untracked(() => this.state.set(null));
    });
    // the stage stands only on a wide window, so this waits for one, and a stage that comes back finds its run going on
    effect(() => {
      const scene = this.large(), stage = this.stage()?.nativeElement, all = this.parts() >= PART_PLACES;
      this.attempt();
      if (scene && stage && all) untracked(() => { if (!this.run) this.place(scene, stage); });
    });
  }

  /** Shows `model` by `show`: at once, or for a large one in a turn after its scene model is made, unless it was left by then (`left`). */
  arrive(model: ErModel, show: () => void, left: () => boolean): void {
    if (!model.entityTypes.length || !isLarge(sceneModelOf(model))) { this.parts.set(PART_PLACES); show(); return; }
    void nextTask().then(() => { if (!left()) { this.parts.set(0); show(); } });
  }

  /** The failure's Retry: its button goes with the failure, so the stage takes the focus until the scene stands. */
  retry(): void {
    this.stage()?.nativeElement.focus({ preventScroll: true });
    this.run = null;
    this.attempt.update((n) => n + 1);
  }

  private place(scene: SceneModel, stage: HTMLElement): void {
    const run = (this.run = new AbortController());
    const set = (next: Placement): void => { if (this.run === run && !run.signal.aborted) this.state.set(next); };
    set({ scene, kind: 'placing', share: 0 });
    this.host(scene, viewportOf(stage), (share) => set({ scene, kind: 'placing', share }), run.signal).then(
      // the scene is mounted in a turn of its own, or a list's part would share the layout with it
      (placed) => void this.turns.ask(() => {
        if (run.signal.aborted) return;
        const held = document.activeElement;
        set({ scene, kind: 'placed', placed });
        // a focus that waited on the stage goes on to the scene, which answers the camera keys
        if (held?.classList.contains('dm-stage')) afterNextRender(() => held.querySelector<HTMLElement>('.scene')?.focus({ preventScroll: true }), { injector: this.injector });
      }),
      (e: unknown) => set({ scene, kind: 'failed', reason: e instanceof Error ? e.message : String(e) }),
    );
  }
}
