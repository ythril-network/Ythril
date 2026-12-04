/**
 * The Brain's Data model tab (D-96, rows C1 to C3): the space's data model in a tab of its own, out of the Overview. No title line: a bar with
 * the "?" that shows what the view is and how to move in it, Reset view and Zoom to fit at its right, and under it the 3D scene, which fills the
 * window down to its bottom edge.
 *
 * It reads the model itself (`BrainApi.getErModel`), as the Overview's panel did, so the shell preloads nothing for a tab nobody opened. While the
 * read is pending the area says so; a failed read shows the reason under its text and a Retry.
 *
 * ## What it prevents
 *
 * A page that scrolls under a scene sized for a window it is not in: the tab takes the height from its top to the window's bottom, less what the
 * page puts below it, on open, a frame after it, on every resize and whenever its layout moves it (the page's chrome settles after the tab is
 * drawn, with no window resize), and then has the scene frame its boxes in the size it got.
 *
 * A slow answer for the space the reader just left landing under the space they switched to: each read is cancelled when the space changes.
 */
import { ChangeDetectionStrategy, Component, ElementRef, HostListener, computed, effect, inject, input, output, signal, viewChild, type AfterViewInit, type OnDestroy } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { BrainApi } from '../../core/brain-api.service';
import { httpErrorReason } from '../../core/http-error';
import type { ErModel } from '../../core/er-model.types';
import { ErrorStateComponent } from '../../shared/error-state.component';
import { HelpToggleComponent } from '../../shared/help-toggle.component';
import { sceneModelOf } from './data-model/er-scene-model';
import { Scene3dComponent } from './data-model/scene-3d.component';
import { watchPlace } from './data-model/layout-watch';
import { oncePerFrame } from './data-model/per-frame';
import { cloudOf } from './data-model/scene-geometry';

/** The tab is never shorter than this, px: on a window too small for it the page scrolls rather than squashing the scene to nothing. */
const MIN_TAB_HEIGHT = 320;

@Component({
  selector: 'app-data-model-tab',
  standalone: true,
  imports: [TranslocoPipe, Scene3dComponent, HelpToggleComponent, ErrorStateComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [`
    :host { display: flex; flex-direction: column; min-height: 0; }
    .dm-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; flex: none; padding: 6px 2px 8px; }
    .dm-help { font-size: 12.5px; color: var(--text-secondary); }
    .dm-help p { margin: 0 0 4px; }
    .dm-tools { display: flex; gap: 6px; margin-left: auto; flex: none; }
    .dm-tools button { font: inherit; font-size: 12.5px; color: var(--text-primary); background: var(--bg-surface); border: 1px solid var(--border);
      border-radius: var(--radius-md); padding: 3px 10px; cursor: pointer; }
    .dm-tools button:hover { border-color: var(--text-muted); }
    .dm-tools button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .dm-state { padding: 24px 4px; color: var(--text-secondary); font-size: 13px; }
  `],
  template: `
    <div class="dm-bar">
      <app-help-toggle label="brain.dataModel.helpToggle">
        <div class="dm-help">
          <p>{{ 'brain.dataModel.help' | transloco }}</p>
          <p>{{ 'brain.dataModel.cameraHelp' | transloco }}</p>
        </div>
      </app-help-toggle>
      @if (hasBoxes()) {
        <span class="dm-tools">
          <button type="button" class="dm-reset" (click)="scene()?.resetView()">{{ 'brain.dataModel.resetView' | transloco }}</button>
          <button type="button" class="dm-fit" (click)="scene()?.zoomToFit()">{{ 'brain.dataModel.zoomToFit' | transloco }}</button>
        </span>
      }
    </div>
    @if (failed(); as f) {
      <app-error-state [message]="'brain.dataModel.loadFailed' | transloco" [reason]="f.reason" (retry)="retry()" />
    } @else if (model(); as m) {
      @if (m.entityTypes.length) {
        <app-scene-3d [model]="m" [canEdit]="canEditSchema()" [keyRoot]="hostEl" (editType)="editSchemaType.emit($event)" />
      } @else {
        <p class="dm-state">{{ 'brain.dataModel.empty' | transloco }}</p>
      }
    } @else {
      <p class="dm-state loading" role="status">{{ 'common.loading' | transloco }}</p>
    }
  `,
})
export class DataModelTabComponent implements AfterViewInit, OnDestroy {
  readonly spaceId = input.required<string>();
  /** Whether the token holds the schema right on the space: each type's box then carries the pencil. */
  readonly canEditSchema = input(false);
  /** A type's pencil was pressed: the page opens the space's settings on that type's schema. */
  readonly editSchemaType = output<string>();

  private readonly api = inject(BrainApi);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  /** The tab's own element: the camera keys answer while focus is anywhere inside it (Reset view, Zoom to fit, the "?"), not only in the scene. */
  protected readonly hostEl = this.host.nativeElement;
  protected readonly scene = viewChild(Scene3dComponent);
  protected readonly model = signal<ErModel | null>(null);
  /** The last read failed, with the reason the request gave (an empty one when it gave none). */
  protected readonly failed = signal<{ reason: string } | null>(null);
  /** Counts the Retry presses: each one reads the model again. */
  private readonly attempt = signal(0);
  /**
   * Whether the scene is mounted and draws a box: with no scene (a model with no types, whatever its relationships) or none drawn (every type on the
   * shelf) there is nothing for Reset view or Zoom to fit to frame. The first half is the template's own condition for mounting the scene.
   */
  protected readonly hasBoxes = computed(() => { const m = this.model(); return !!m && m.entityTypes.length > 0 && cloudOf(sceneModelOf(m)).length > 0; });

  constructor() {
    effect((onCleanup) => {
      const id = this.spaceId();
      this.attempt();
      this.model.set(null);
      this.failed.set(null);
      // the read is cancelled when the space changes (or the tab goes): its answer can no longer land under another space
      const read = this.api.getErModel(id).subscribe({ next: (m) => this.model.set(m), error: (err: unknown) => this.failed.set({ reason: httpErrorReason(err) }) });
      onCleanup(() => read.unsubscribe());
    });
  }

  /** The tab measures at the next frame, however many times it is asked before then (the observers and the window ask). */
  private readonly fitFrame = oncePerFrame(() => this.fit());
  private unwatch: (() => void) | null = null;

  /**
   * The scene measured itself before the tab had its height (a child's view is ready first): once more, now. And once more at the next frame, and
   * whenever the layout moves the tab (the page's chrome settles after the tab is drawn, with no window resize).
   */
  ngAfterViewInit(): void {
    this.setHeight();
    this.scene()?.measure();
    this.unwatch = watchPlace(this.host.nativeElement, () => this.fitFrame.ask());
    this.fitFrame.ask();
  }

  ngOnDestroy(): void {
    this.unwatch?.();
    this.fitFrame.cancel();
  }

  protected retry(): void { this.attempt.update((n) => n + 1); }

  /** The window changed: the height again, and the scene frames itself in it at the next frame, once however many resize events came. */
  @HostListener('window:resize')
  fit(): void { this.setHeight(); this.scene()?.measureSoon(); }

  /** Take the height from the tab's top (as the page stands unscrolled) to the window's bottom, less what the page puts below the tab. */
  private setHeight(): void {
    const el = this.host.nativeElement, top = el.getBoundingClientRect().top + scrolledAbove(el);
    const height = `${Math.max(MIN_TAB_HEIGHT, Math.floor(window.innerHeight - top - spaceBelow(el)))}px`;
    if (el.style.height !== height) el.style.height = height;
  }
}

/** How far the page is scrolled above an element, the window's and every scrolling ancestor's: a scrolled page moves the top, not the room. */
function scrolledAbove(el: HTMLElement): number {
  let sum = window.scrollY;
  for (let p = el.parentElement; p; p = p.parentElement) sum += p.scrollTop;
  return sum;
}

/**
 * What the page puts below an element: its own bottom margin and the bottom padding, border and margin of every element that holds it. Read from
 * the styles, not from the page's scroll height, which a browser never reports below the window's height: a page shorter than the window would
 * read as having the whole rest of the window below the tab.
 */
function spaceBelow(el: HTMLElement): number {
  const px = (v: string): number => parseFloat(v) || 0;
  let sum = px(getComputedStyle(el).marginBottom);
  for (let p = el.parentElement; p; p = p.parentElement) {
    const s = getComputedStyle(p);
    sum += px(s.paddingBottom) + px(s.borderBottomWidth) + px(s.marginBottom);
  }
  return sum;
}
