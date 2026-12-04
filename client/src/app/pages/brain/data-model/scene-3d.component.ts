/**
 * The Data model tab's 3D scene (D-96, row C2): the space's types as glass boxes in a volume, facing the camera, farther ones smaller and dimmer,
 * one straight line per pair with its count at its middle, the kinds of record as dashed boxes in their colours, and a shelf for what has nothing
 * to draw. This slice draws the opening view only: the camera (C3) and the selection (C4) come next.
 *
 * The browser does the 3D drawing: the scene carries the perspective, the world carries the camera as one transform, and each box turns back
 * exactly what the camera turned, so it always faces the viewer. Where everything lands is computed in `scene-geometry.ts`, and each element
 * carries those numbers as data attributes (screen centre, drawn size, depth, scale, opacity; a line's two ends), which is what the specs read.
 */
import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, input, output, signal, viewChild, type AfterViewInit } from '@angular/core';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { ActiveLanguage } from '../../../core/active-language';
import type { ErModel } from '../../../core/er-model.types';
import { PluralPipe } from '../../../core/plural.pipe';
import { PhIconComponent } from '../../../shared/ph-icon.component';
import { sceneModelOf } from './er-scene-model';
import { DIST, drawScene, openingView, placeScene, type Camera, type DrawnBox, type DrawnLine, type FaceName, type Viewport } from './scene-geometry';
import { BOX_W, KIND_COLOUR, LOOK } from './look-defaults';
import { SCENE_3D_STYLES } from './scene-3d.styles';

/** The size the scene assumes while it has none of its own (not laid out yet, or a test without layout), px. */
const UNMEASURED: Viewport = { width: 960, height: 600 };
/** Below this a measured side is no size to frame in, px. */
const MIN_SIDE = 40;
/** The sheen on the front pane grows with the light, up to this strength. */
const SHEEN_BASE = 0.04, SHEEN_PER_LIGHT = 0.08, SHEEN_LIGHT_MAX = 1.5;
/** A line is never drawn thinner than this, px. */
const MIN_LINE_PX = 0.9;
const HALF = 0.5;
const DEG = 180 / Math.PI;
/** Digits written for a position (px), an angle or opacity, a scale, and a perspective scale (the specs compare its order across boxes). */
const POS_DIGITS = 1, FINE_DIGITS = 3, SCALE_DIGITS = 4, PERSPECTIVE_DIGITS = 5;
/** Below this opacity a box is hidden outright (see `invisible`). */
const INVISIBLE_OPACITY = 0.005;
/** The sheen is rounded to hundredths. */
const SHEEN_STEPS = 100;
const f1 = (v: number): string => v.toFixed(POS_DIGITS);
const f3 = (v: number): string => v.toFixed(FINE_DIGITS);
const f4 = (v: number): string => v.toFixed(SCALE_DIGITS);
const f5 = (v: number): string => v.toFixed(PERSPECTIVE_DIGITS);

/** The world's transform: the camera as one CSS transform (to the view centre and pan, zoom on x and y, tilt, turn). */
function cameraTransform(c: Camera, size: Viewport): string {
  const cx = size.width * HALF + c.px, cy = size.height * HALF + c.py;
  return `translate(${f1(cx)}px, ${f1(cy)}px) scale3d(${f4(c.zoom)}, ${f4(c.zoom)}, 1) rotateX(${f3(-c.tilt)}deg) rotateY(${f3(c.turn)}deg)`;
}

@Component({
  selector: 'app-scene-3d',
  standalone: true,
  imports: [TranslocoPipe, PluralPipe, PhIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [SCENE_3D_STYLES],
  template: `
    <div class="scene" #scene role="img" [attr.aria-label]="'brain.dataModel.sceneLabel' | transloco"
         [style.perspective.px]="dist" [style.perspective-origin]="origin()">
      <div class="world" [style.transform]="worldTransform()" [attr.data-turn]="cam().turn" [attr.data-tilt]="cam().tilt" [attr.data-zoom]="f4(cam().zoom)"
           [style.--d.px]="depth" [style.--sheen]="sheen">
        @for (b of drawn().boxes; track b.node.id) {
          <div class="card" [class.kindbox]="b.node.kind === 'kind'" [class.endpoint]="b.node.kind === 'endpoint'" [class.undeclared]="b.node.kind === 'type' && !b.node.declared"
               [attr.data-node]="b.node.id" [attr.data-type]="b.node.kind === 'type' ? b.node.id : null" [attr.data-kind]="b.node.kindKey ?? null"
               [attr.data-sx]="f3(b.sx)" [attr.data-sy]="f3(b.sy)" [attr.data-w]="f3(b.w)" [attr.data-h]="f3(b.h)"
               [attr.data-depth]="f3(b.z)" [attr.data-s]="f5(b.s)" [attr.data-op]="f4(b.op)" [attr.data-comp]="f4(b.comp)"
               [style.width.px]="boxW" [style.height.px]="b.node.height" [style.left.px]="-boxW / 2" [style.top.px]="-b.node.height / 2"
               [style.visibility]="b.op < invisible ? 'hidden' : null" [style.transform]="cardTransform(b)" [style.--kc]="b.node.kindKey ? kindColour[b.node.kindKey] : null">
            <div class="fc" data-face="front" aria-hidden="true" [style.--fc]="b.faces.front" [style.opacity]="b.op"></div>
            @for (f of sideFaces; track f) {
              <div class="fc" [attr.data-face]="f" aria-hidden="true" [style.--fc]="b.faces[f]" [style.display]="b.faces[f] ? null : 'none'" [style.opacity]="b.op"></div>
            }
            @if (b.selfCount) { <span class="trace self" aria-hidden="true" [attr.data-pair]="b.node.id + '|' + b.node.id" [style.opacity]="b.op"></span> }
            <div class="plane fc" data-face="fill" [style.--fc]="b.faces.fill" [style.opacity]="b.op">
              <div class="face" role="group" [attr.aria-label]="b.node.count | plural:'brain.dataModel.records':{ name: labelOf(b.node.id, b.node.kindKey) }">
                <span class="head">
                  <span class="nm" [attr.title]="labelOf(b.node.id, b.node.kindKey)">{{ labelOf(b.node.id, b.node.kindKey) }}</span>
                  @if (b.selfCount) {
                    <span class="selfj" aria-hidden="true" [attr.title]="b.selfCount | plural:'brain.dataModel.selfJoin'">↻{{ b.selfCount }}</span>
                  }
                  <span class="cnt">{{ b.node.count }}</span>
                  @if (canEdit() && b.node.kind === 'type') {
                    <button type="button" class="pen" (click)="editType.emit(b.node.id)" (keydown.enter)="$event.preventDefault(); editType.emit(b.node.id)"
                            [attr.aria-label]="((b.node.declared ? 'brain.dataModel.editSchema' : 'brain.dataModel.declareSchema') | transloco) + ' ' + b.node.id"
                            [attr.title]="((b.node.declared ? 'brain.dataModel.editSchema' : 'brain.dataModel.declareSchema') | transloco) + ' ' + b.node.id">
                      <ph-icon [name]="b.node.declared ? 'pencil-simple' : 'plus'" [size]="12" />
                    </button>
                  }
                </span>
                <span class="rows">
                  @if (b.node.kind === 'kind') {
                    <span class="note">{{ 'brain.dataModel.linkedRecords' | transloco }}</span>
                  } @else if (!b.node.props.length) {
                    <span class="note" [class.warn]="!b.node.declared">{{ (b.node.declared ? 'brain.dataModel.noProps' : 'brain.dataModel.notDeclared') | transloco }}</span>
                  }
                  @for (r of b.node.props; track r.name) {
                    <span class="row"><span class="pn" [attr.title]="r.name">{{ r.name }}</span>@if (r.required) {<span class="rq">*</span>}@if (r.enumValues) {<span class="en">enum</span>}<span class="pt">{{ r.type ?? '' }}</span></span>
                  }
                  @if (b.node.more) { <span class="more">{{ 'brain.dataModel.more' | transloco: { count: b.node.more } }}</span> }
                </span>
              </div>
            </div>
          </div>
        }
      </div>
      <div class="lines" aria-hidden="true">
        @for (l of drawn().lines; track l.key) {
          <div class="trace" [attr.data-pair]="l.key" [attr.data-a]="l.a" [attr.data-b]="l.b" [attr.data-link]="l.link ?? null" [attr.data-count]="l.count"
               [attr.data-x1]="f3(l.x1)" [attr.data-y1]="f3(l.y1)" [attr.data-x2]="f3(l.x2)" [attr.data-y2]="f3(l.y2)" [attr.data-hidden]="l.hidden ? '1' : '0'"
               [style.display]="l.hidden ? 'none' : null" [style.width.px]="lengthOf(l)" [style.height.px]="lineWidth" [style.opacity]="f3(l.op)"
               [style.transform]="lineTransform(l)"></div>
          <div class="lbl" [attr.data-pair]="l.key" [attr.data-link]="l.link ?? null" [attr.data-mx]="f3(l.mx)" [attr.data-my]="f3(l.my)"
               [style.display]="l.hidden ? 'none' : null" [style.opacity]="f3(l.labelOp)"
               [style.transform]="'translate(' + f1(l.mx) + 'px, ' + f1(l.my) + 'px) scale(' + f3(l.labelScale) + ') translate(-50%, -50%)'">{{ l.count }}</div>
        }
      </div>
      @if (shelf().length) {
        <div class="shelf">
          <button type="button" class="shelf-toggle" [attr.aria-expanded]="shelfOpen()" aria-controls="dm-shelf" (click)="shelfOpen.set(!shelfOpen())">
            {{ 'brain.dataModel.shelf' | transloco: { count: shelf().length } }}
          </button>
          <div class="shelf-box" id="dm-shelf" [hidden]="!shelfOpen()">
            <ul>
              @for (id of shelf(); track id) { <li class="shelf-chip" [attr.data-node]="id">{{ shelfLabel(id) }}</li> }
            </ul>
          </div>
        </div>
      }
    </div>
  `,
})
export class Scene3dComponent implements AfterViewInit {
  readonly model = input.required<ErModel>();
  /** Whether the token holds the schema right on the space: each type's box then carries the pencil that opens its schema. */
  readonly canEdit = input(false);
  readonly editType = output<string>();

  private readonly sceneEl = viewChild.required<ElementRef<HTMLElement>>('scene');
  private readonly size = signal<Viewport>(UNMEASURED);
  protected readonly shelfOpen = signal(false);

  protected readonly dist = DIST;
  protected readonly depth = LOOK.depth;
  protected readonly boxW = BOX_W;
  protected readonly kindColour = KIND_COLOUR;
  protected readonly lineWidth = Math.max(LOOK.lineWidth, MIN_LINE_PX);
  protected readonly sheen = String(Math.round((SHEEN_BASE + SHEEN_PER_LIGHT * Math.min(SHEEN_LIGHT_MAX, LOOK.lightStrength)) * SHEEN_STEPS) / SHEEN_STEPS);
  /** The faces of the slab besides the front and the body behind the text, each drawn only while it faces the eye. */
  protected readonly sideFaces: readonly FaceName[] = ['back', 'left', 'right', 'top', 'bottom'];
  /**
   * A box faded below this opacity is hidden outright: Edge drew the farthest box (opacity 0, the look's far opacity) as a pale slab, its faces'
   * opacity 0 not honoured inside the 3D context.
   */
  protected readonly invisible = INVISIBLE_OPACITY;
  protected readonly f1 = f1;
  protected readonly f3 = f3;
  protected readonly f4 = f4;
  protected readonly f5 = f5;

  private readonly scene = computed(() => sceneModelOf(this.model()));
  private readonly home = computed(() => placeScene(this.scene()));
  protected readonly cam = computed(() => openingView(this.scene(), this.home(), this.size()));
  protected readonly drawn = computed(() => drawScene(this.scene(), this.home(), this.cam(), this.size()));
  protected readonly shelf = computed(() => this.scene().shelf);
  protected readonly origin = computed(() => `${f1(this.size().width * HALF + this.cam().px)}px ${f1(this.size().height * HALF + this.cam().py)}px`);
  protected readonly worldTransform = computed(() => cameraTransform(this.cam(), this.size()));

  ngAfterViewInit(): void { this.measure(); }

  /** Read the scene's own size and frame the opening view in it; the tab calls this whenever the window changes. */
  measure(): void {
    const el = this.sceneEl().nativeElement, width = el.clientWidth, height = el.clientHeight;
    const next = width >= MIN_SIDE && height >= MIN_SIDE ? { width, height } : UNMEASURED;
    const now = this.size();
    if (next.width !== now.width || next.height !== now.height) this.size.set(next);
  }

  /** A box in the world: at its point, turned back by the camera's turn and tilt so it faces the viewer, scaled up by the text floor. */
  protected cardTransform(b: DrawnBox): string {
    const c = this.cam();
    const [x, y, z] = b.p, k = f4(b.comp);
    return `translate3d(${f1(x)}px, ${f1(y)}px, ${f1(z)}px) rotateY(${f3(-c.turn)}deg) rotateX(${f3(c.tilt)}deg) scale3d(${k}, ${k}, ${k})`;
  }

  protected lengthOf(l: DrawnLine): number { return Math.hypot(l.x2 - l.x1, l.y2 - l.y1); }
  protected lineTransform(l: DrawnLine): string {
    return `translate(${f1(l.x1)}px, ${f1(l.y1 - this.lineWidth * HALF)}px) rotate(${f3(Math.atan2(l.y2 - l.y1, l.x2 - l.x1) * DEG)}deg)`;
  }

  private readonly transloco = inject(TranslocoService);
  private readonly active = inject(ActiveLanguage);
  /** A type's name as stored; a kind's name in the reader's language (reading the language's signals redraws it when the language changes). */
  protected labelOf(id: string, kind?: string): string {
    if (!kind) return id;
    this.active.revision();
    // Chrono and Files are named as their Brain tabs are; Memories has a word of its own (the tab says Facts).
    const key = kind === 'facts' ? 'brain.dataModel.kind.facts' : kind === 'chrono' ? 'brain.tab.chrono' : 'brain.tab.files';
    return this.transloco.translate(key, {}, this.active.language());
  }
  protected shelfLabel(id: string): string {
    const node = this.scene().nodes.find((n) => n.id === id);
    return this.labelOf(id, node?.kindKey);
  }
}
