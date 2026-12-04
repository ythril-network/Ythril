/**
 * The Brain's Data model tab (D-96, rows C1 to C3): the space's data model in a tab of its own, out of the Overview. No title line: a bar with
 * the "?" that shows what the view is and how to move in it, Reset view and Zoom to fit at its right, and under it the 3D scene, which fills the
 * window down to its bottom edge.
 *
 * It reads the model itself (`BrainApi.getErModel`), as the Overview's panel did, so the shell preloads nothing for a tab nobody opened.
 *
 * ## What it prevents
 *
 * A page that scrolls under a scene sized for a window it is not in: the tab takes the height from its top to the window's bottom, less what the
 * page puts below it, on open and on every resize, and then has the scene frame its boxes in the size it got.
 */
import { ChangeDetectionStrategy, Component, ElementRef, HostListener, effect, inject, input, output, signal, viewChild, type AfterViewInit } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { BrainApi } from '../../core/brain-api.service';
import type { ErModel } from '../../core/er-model.types';
import { Scene3dComponent } from './data-model/scene-3d.component';

/** The tab is never shorter than this, px: on a window too small for it the page scrolls rather than squashing the scene to nothing. */
const MIN_TAB_HEIGHT = 320;

@Component({
  selector: 'app-data-model-tab',
  standalone: true,
  imports: [TranslocoPipe, Scene3dComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [`
    :host { display: flex; flex-direction: column; min-height: 0; }
    .dm-bar { display: flex; align-items: center; gap: 10px; flex: none; padding: 6px 2px 8px; }
    .dm-help-toggle { width: 22px; height: 22px; padding: 0; border-radius: 50%; border: 1px solid var(--border); background: var(--bg-surface);
      color: var(--text-secondary); font: 600 12px/1 var(--font-sans, inherit); cursor: pointer; }
    .dm-help-toggle[aria-expanded="true"] { color: var(--text-primary); border-color: var(--accent); }
    .dm-help-toggle:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .dm-help { flex: 1 1 auto; min-width: 0; font-size: 12.5px; color: var(--text-secondary); }
    .dm-help p { margin: 0 0 4px; }
    .dm-tools { display: flex; gap: 6px; margin-left: auto; flex: none; }
    .dm-tools button { font: inherit; font-size: 12.5px; color: var(--text-primary); background: var(--bg-surface); border: 1px solid var(--border);
      border-radius: var(--radius-md); padding: 3px 10px; cursor: pointer; }
    .dm-tools button:hover { border-color: var(--text-muted); }
    .dm-tools button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .dm-state { padding: 24px 4px; color: var(--text-secondary); font-size: 13px; }
    .dm-state.error { color: var(--error); }
  `],
  template: `
    <div class="dm-bar">
      <button type="button" class="dm-help-toggle" [attr.aria-expanded]="helpOpen()" aria-controls="dm-help"
              [attr.aria-label]="'brain.dataModel.helpToggle' | transloco" [attr.title]="'brain.dataModel.helpToggle' | transloco"
              (click)="helpOpen.set(!helpOpen())">?</button>
      <div class="dm-help" id="dm-help" [hidden]="!helpOpen()">
        <p>{{ 'brain.dataModel.help' | transloco }}</p>
        <p>{{ 'brain.dataModel.cameraHelp' | transloco }}</p>
      </div>
      @if (model()?.entityTypes?.length) {
        <span class="dm-tools">
          <button type="button" class="dm-reset" (click)="scene()?.resetView()">{{ 'brain.dataModel.resetView' | transloco }}</button>
          <button type="button" class="dm-fit" (click)="scene()?.zoomToFit()">{{ 'brain.dataModel.zoomToFit' | transloco }}</button>
        </span>
      }
    </div>
    @if (failed()) {
      <p class="dm-state error" role="alert">{{ 'brain.dataModel.loadFailed' | transloco }}</p>
    } @else if (model(); as m) {
      @if (m.entityTypes.length) {
        <app-scene-3d [model]="m" [canEdit]="canEditSchema()" (editType)="editSchemaType.emit($event)" />
      } @else {
        <p class="dm-state">{{ 'brain.dataModel.empty' | transloco }}</p>
      }
    }
  `,
})
export class DataModelTabComponent implements AfterViewInit {
  readonly spaceId = input.required<string>();
  /** Whether the token holds the schema right on the space: each type's box then carries the pencil. */
  readonly canEditSchema = input(false);
  /** A type's pencil was pressed: the page opens the space's settings on that type's schema. */
  readonly editSchemaType = output<string>();

  private readonly api = inject(BrainApi);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  protected readonly scene = viewChild(Scene3dComponent);
  protected readonly model = signal<ErModel | null>(null);
  protected readonly failed = signal(false);
  protected readonly helpOpen = signal(false);

  constructor() {
    effect(() => {
      const id = this.spaceId();
      this.model.set(null);
      this.failed.set(false);
      this.api.getErModel(id).subscribe({ next: (m) => this.model.set(m), error: () => this.failed.set(true) });
    });
  }

  ngAfterViewInit(): void { this.fit(); }

  /** Take the height from the tab's top to the window's bottom, less what the page puts below the tab, then let the scene frame itself in it. */
  @HostListener('window:resize')
  fit(): void {
    const el = this.host.nativeElement, top = el.getBoundingClientRect().top + window.scrollY;
    el.style.height = `${Math.max(MIN_TAB_HEIGHT, Math.floor(window.innerHeight - top - spaceBelow(el)))}px`;
    this.scene()?.measure();
  }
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
