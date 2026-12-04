/**
 * The Brain's Graph tab as the whole-space cloud (Q-1075, Q-1076; D-97, mockup C of F-48): every record of the space, or of a personal view,
 * as a dot in 3D that the reader orbits, zooms and picks. It keeps the selector `app-graph-view` and the inputs `embeddedSpaceId` and
 * `focusEntityId` of the view it replaces, so the Brain page mounts it as it mounted that one.
 *
 * How it draws: it reads the cloud (`GET /api/brain/spaces/:spaceId/graph-cloud`), parses it once, lays it out through the layout cache
 * (`layoutCloud`: the stored positions, new records placed, or a full run streaming as it settles) and hands the positions to the WebGL2
 * renderer. One frame loop, started outside NgZone, moves the camera (a flight, a pull) and draws only when something changed; the labels are
 * spans it writes itself by `chooseLabels` (14 px rule, at most 45). Pointer and keyboard listeners are added outside NgZone too: nothing in a
 * frame or a pointer move writes Angular state but a pick, which writes signals.
 *
 * A pick fades every record outside its neighbourhood (depth 1 to 3 over the edges) and flies the camera to fit it, or under Pull forward lays
 * the neighbourhood out in front of the rest; reduced motion lands both at once. A click on empty space, or on the picked dot, clears the pick.
 * A pick also opens the record panel (Q-1077) beside the stage, its header from the cloud; the panel's close clears the pick the same way.
 *
 * What it prevents:
 * - A blank canvas. A slow read says it is waiting and why (`GraphLoadWatch`), gives up after `WAIT_GIVE_UP_MS` with Retry; a refused or
 *   malformed answer is an error with Retry; no WebGL2 is a state message, the counts still shown.
 * - A frame drawn after the tab is gone: destroy cancels the pending frame, and a frame that still fires returns before it draws or asks again.
 * - A layout kept for a scope the reader lost: a refused read (403, 404) asks `GraphCloudLayouts.forget`, which aborts this scope's running
 *   layout and then deletes its stored one; sign-out clears them all (`AuthService.logout`).
 */
import {
  AfterViewInit, ChangeDetectionStrategy, Component, ElementRef, Input, NgZone, OnDestroy, Renderer2, inject, signal, viewChild,
} from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Subscription, TimeoutError, timeout } from 'rxjs';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { DEFAULT_CAMERA, fitCamera, flyTo, orbit, pan, zoom, type Flight, type OrbitCamera } from '../../core/graph-cloud/camera';
import { parseGraphCloud, type GraphCloud } from '../../core/graph-cloud/cloud';
import { layoutCloud } from '../../core/graph-cloud/layout-cache';
import {
  MAX_DEPTH, MIN_DEPTH, narrowedAlpha, neighbourhood, pullForwardLayout, pulledPositions, type CloudAlpha, type Neighbourhood, type PullForward,
} from '../../core/graph-cloud/neighbourhood';
import { WebGl2UnavailableError, createCloudRenderer, type CloudRenderer } from '../../core/graph-cloud/renderer';
import { GRAPH_CLOUD_LAYOUT_RUNNER, GraphCloudLayouts } from '../../core/graph-cloud-layouts.service';
import { SpacesApi } from '../../core/spaces-api.service';
import { PluralText } from '../../core/plural-text.service';
import { WAIT_GIVE_UP_MS } from '../../core/wait-give-up';
import { loadFailureText } from '../../core/load-failure-text';
import { ErrorStateComponent } from '../../shared/error-state.component';
import { HelpToggleComponent } from '../../shared/help-toggle.component';
import { GraphLoadWatch } from './graph-load-watch';
import { readinessText, type ReadinessReason } from './graph-readiness';
import { chooseLabels } from './graph-labels';
import { GraphRecordPanelComponent, panelRecordOf, type PanelRecord } from './graph-record-panel.component';
import { GRAPH_CLOUD_STYLES } from './graph-cloud.styles';

/** A press that travels less than this many CSS pixels is a click, not a drag (mockup C). */
export const CLICK_SLOP_PX = 4;
/** How long a pull forward, or back, takes, ms; reduced motion lands it at once. */
export const PULL_MS = 650;
/** Radians of orbit per CSS pixel dragged, the zoom per wheel delta unit, and the keyboard's steps (mockup C). */
const ORBIT_PER_PX = 0.006;
const ZOOM_PER_WHEEL = 0.0012;
const KEY_ORBIT = 0.06;
const KEY_ZOOM = 0.85;
/** The pointer button that pans (the secondary one), as Shift with the primary does. */
const PAN_BUTTON = 2;
/** The answers that say the reader may not read the scope, or that it is gone: its stored layout goes. */
const FORBIDDEN = 403;
const NOT_FOUND = 404;
const HALF = 0.5;
/** The depths offered, as buttons. */
const DEPTHS: readonly number[] = Array.from({ length: MAX_DEPTH - MIN_DEPTH + 1 }, (_, k) => MIN_DEPTH + k);

const cloudUrl = (space: string): string => `/api/brain/spaces/${encodeURIComponent(space)}/graph-cloud`;
const ease = (t: number): number => (t < HALF ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);
const prefersReducedMotion = (): boolean => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

interface Press { x: number; y: number; lastX: number; lastY: number; pans: boolean; }
interface Pulling { from: number; to: number; start: number; }

@Component({
  selector: 'app-graph-view',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslocoPipe, ErrorStateComponent, HelpToggleComponent, GraphRecordPanelComponent],
  styles: [GRAPH_CLOUD_STYLES],
  template: `
    <div class="cloud-bar">
      @if (counts(); as c) { <span class="cloud-counts">{{ countsText(c.records, c.edges) }}</span> }
      @if (selected() >= 0) {
        <span class="cloud-depth-label">{{ 'graph.cloud.depthLabel' | transloco }}</span>
        <div class="cloud-depth" role="group" [attr.aria-label]="'graph.cloud.depth' | transloco">
          @for (d of depths; track d) {
            <button type="button" [attr.aria-pressed]="depth() === d" (click)="setDepth(d)">{{ d }}</button>
          }
        </div>
      }
      <button type="button" class="btn btn-secondary btn-sm cloud-pull" [attr.aria-pressed]="pulled()" [attr.title]="'graph.cloud.pullHint' | transloco"
        (click)="togglePull()">{{ 'graph.cloud.pull' | transloco }}</button>
      <app-help-toggle label="graph.cloud.help.label">
        <p>{{ 'graph.cloud.help.whole' | transloco }}</p>
        <p>{{ 'graph.cloud.help.orbit' | transloco }}</p>
      </app-help-toggle>
    </div>
    <div class="cloud-main">
    <div class="cloud-stage" #stage>
      <canvas #canvas class="cloud-canvas" tabindex="0" role="img"
        [attr.aria-label]="'graph.cloud.canvasLabel' | transloco: { counts: counts() ? countsText(counts()!.records, counts()!.edges) : '' }"
        [style.visibility]="drawn() ? 'visible' : 'hidden'"></canvas>
      <div #labels class="cloud-labels" aria-hidden="true"></div>
      @if (loading()) {
        <div class="loading-overlay">
          <div class="loading-spinner"></div>
          @if (waiting()) {
            <div class="loading-waiting" role="status">
              <p class="loading-waiting-title">{{ 'graph.waiting.title' | transloco }}</p>
              @for (r of waitReasons(); track r.key) { <p class="loading-reason">{{ reasonText(r) }}</p> }
            </div>
          }
        </div>
      }
      @if (loadError() !== null && !loading()) {
        <div class="cloud-state">
          <app-error-state [message]="'graph.error.load' | transloco" [reason]="loadError() ?? ''" (retry)="load()" />
          @for (r of waitReasons(); track r.key) { <p class="loading-reason">{{ reasonText(r) }}</p> }
        </div>
      } @else if (noWebGl()) {
        <div class="cloud-state cloud-nowebgl" role="status">{{ 'graph.cloud.noWebGl' | transloco }}</div>
      }
    </div>
    @if (picked(); as p) { <app-graph-record-panel class="cloud-panel" [record]="p" (closed)="deselect()" /> }
    </div>
  `,
})
export class GraphCloudComponent implements AfterViewInit, OnDestroy {
  private readonly http = inject(HttpClient);
  private readonly zone = inject(NgZone);
  private readonly dom = inject(Renderer2);
  private readonly transloco = inject(TranslocoService);
  private readonly plural = inject(PluralText);
  private readonly layouts = inject(GraphCloudLayouts);
  private readonly runner = inject(GRAPH_CLOUD_LAYOUT_RUNNER);
  private readonly loadWatch = new GraphLoadWatch(inject(SpacesApi), this.transloco);

  private readonly stage = viewChild.required<ElementRef<HTMLDivElement>>('stage');
  private readonly canvas = viewChild.required<ElementRef<HTMLCanvasElement>>('canvas');
  private readonly labelLayer = viewChild.required<ElementRef<HTMLDivElement>>('labels');

  protected readonly depths = DEPTHS;
  protected readonly loading = this.loadWatch.loading;
  protected readonly waiting = this.loadWatch.waiting;
  protected readonly waitReasons = this.loadWatch.reasons;
  protected readonly space = signal('');
  protected readonly counts = signal<{ records: number; edges: number } | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly noWebGl = signal(false);
  protected readonly drawn = signal(false);
  protected readonly selected = signal(-1);
  protected readonly depth = signal(MIN_DEPTH);
  protected readonly pulled = signal(false);
  /** The picked record as the record panel's header shows it; null with no pick. */
  protected readonly picked = signal<PanelRecord | null>(null);

  /** The view the cloud is seen from; the frame loop moves it. */
  private camera: OrbitCamera = DEFAULT_CAMERA;
  private cloud: GraphCloud | null = null;
  private base: Float32Array | null = null;
  private renderer: CloudRenderer | null = null;
  private hood: Neighbourhood | null = null;
  private alpha: CloudAlpha | null = null;
  private pull: PullForward | null = null;
  private pullT = 0;
  private pulling: Pulling | null = null;
  private flight: { f: Flight; start: number } | null = null;
  private hover = -1;
  private dirty = false;
  private moved = false;
  private press: Press | null = null;
  private pendingFocus: string | null = null;
  private viewReady = false;
  private destroyed = false;
  private raf = 0;
  private read: Subscription | null = null;
  private run: AbortController | null = null;
  private resizeWatch: ResizeObserver | null = null;
  private readonly labelSpans: HTMLSpanElement[] = [];
  private readonly unlisten: Array<() => void> = [];

  @Input() set embeddedSpaceId(v: string | undefined) {
    if (!v || v === this.space()) return;
    this.space.set(v);
    if (this.viewReady) this.load();
  }

  /** The record a table's "view in graph" sent: picked once the cloud is drawn. */
  @Input() set focusEntityId(v: string | undefined) {
    if (!v) return;
    this.pendingFocus = v;
    if (this.renderer) this.applyFocus();
  }

  ngAfterViewInit(): void {
    this.viewReady = true;
    this.zone.runOutsideAngular(() => {
      this.listen();
      this.raf = requestAnimationFrame(this.frame);
    });
    this.load();
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    for (const off of this.unlisten) off();
    this.resizeWatch?.disconnect();
    this.stopLoad();
    this.loadWatch.end();
  }

  protected countsText(records: number, edges: number): string {
    return `${this.plural.text('graph.cloud.records', records)} · ${this.plural.text('graph.stats.edges', edges)}`;
  }

  protected reasonText(reason: ReadinessReason): string {
    return readinessText(this.transloco, this.plural, reason);
  }

  /** Read the cloud of the space or view and lay it out; Retry calls it again. */
  load(): void {
    const space = this.space();
    if (!space || !this.viewReady) return;
    this.stopLoad();
    this.loadError.set(null);
    this.noWebGl.set(false);
    this.counts.set(null);
    this.loadWatch.begin(space);
    const run = this.layouts.begin(space);
    this.run = run;
    this.read = this.http.get<unknown>(cloudUrl(space)).pipe(timeout(WAIT_GIVE_UP_MS)).subscribe({
      next: (body) => { this.loadWatch.end(); void this.layOut(body, run); },
      error: (e: unknown) => { this.loadWatch.end(); this.readFailed(space, run, e); },
    });
  }

  protected setDepth(d: number): void {
    this.depth.set(d);
    if (this.selected() >= 0) this.narrow();
  }

  protected togglePull(): void {
    this.pulled.set(!this.pulled());
    if (this.selected() >= 0) this.narrow();
  }

  private readFailed(space: string, run: AbortController, e: unknown): void {
    if (e instanceof TimeoutError) { this.layouts.end(run); this.loadError.set(this.loadWatch.gaveUpMessage()); return; }
    const status = (e as { status?: number } | null)?.status;
    // the scope is no longer readable: its running layout is aborted, then its stored layout deleted
    if (status === FORBIDDEN || status === NOT_FOUND) this.layouts.forget(space).catch(() => undefined);
    else this.layouts.end(run);
    this.loadError.set(loadFailureText(this.transloco, e));
  }

  private async layOut(body: unknown, run: AbortController): Promise<void> {
    let cloud: GraphCloud;
    try { cloud = parseGraphCloud(body); } catch (e) {
      this.layouts.end(run);
      this.loadError.set(e instanceof Error ? e.message : String(e));
      return;
    }
    this.cloud = cloud;
    this.counts.set({ records: cloud.ids.length, edges: cloud.src.length });
    const store = await this.layouts.store().catch(() => undefined);
    try {
      const laid = await layoutCloud(cloud, { store, run: this.runner, signal: run.signal, onPositions: (p) => { if (run === this.run) this.show(p, false); } });
      if (run === this.run) this.show(laid.positions, true);
    } catch (e) {
      if (!run.signal.aborted && run === this.run) this.loadError.set(e instanceof Error ? e.message : String(e));
    } finally {
      this.layouts.end(run);
    }
  }

  /** Draw `positions` (a streamed step, or the layout's answer when `final`). */
  private show(positions: Float32Array, final: boolean): void {
    const cloud = this.cloud;
    if (!cloud || this.destroyed) return;
    this.base = positions;
    if (!this.renderer) {
      if (this.noWebGl()) return;
      try {
        this.renderer = createCloudRenderer(this.canvas().nativeElement, cloud, positions);
      } catch (e) {
        if (!(e instanceof WebGl2UnavailableError)) throw e;
        this.noWebGl.set(true);
        return;
      }
      this.alpha = narrowedAlpha(cloud, null);
      this.resize();
      this.drawn.set(true);
    } else {
      this.renderer.setPositions(this.pull ? pulledPositions(positions, this.pull, this.pullT) : positions);
    }
    if (!this.moved && this.selected() < 0) this.camera = fitCamera(DEFAULT_CAMERA, positions, null, ...this.size());
    if (final) this.applyFocus();
    this.dirty = true;
  }

  private applyFocus(): void {
    const id = this.pendingFocus, cloud = this.cloud;
    if (!id || !cloud || !this.renderer) return;
    this.pendingFocus = null;
    const i = cloud.ids.indexOf(id);
    if (i >= 0) this.select(i);
  }

  private select(i: number): void {
    this.selected.set(i);
    if (this.cloud) this.picked.set(panelRecordOf(this.cloud, i));
    this.narrow();
  }

  /** The one way a pick is cleared: a click on empty space or on the picked dot, Escape, and the record panel's close. */
  protected deselect(): void {
    if (this.selected() < 0) return;
    this.selected.set(-1);
    this.picked.set(null);
    this.narrow();
  }

  /** Fade, fly and pull for the current pick, depth and Pull forward; with no pick, the whole cloud back. */
  private narrow(): void {
    const cloud = this.cloud, base = this.base, r = this.renderer;
    if (!cloud || !base || !r) return;
    const sel = this.selected();
    this.hood = sel >= 0 ? neighbourhood(cloud, sel, this.depth()) : null;
    this.alpha = narrowedAlpha(cloud, this.hood);
    r.setAlpha(this.alpha.dots, this.alpha.edges);
    if (this.hood && this.pulled()) {
      this.pull = pullForwardLayout(cloud, base, this.hood);
      this.startPull(1);
      this.flyToFit(this.pull.local, null);
    } else {
      if (this.pull) this.startPull(0);
      if (this.hood) this.flyToFit(base, this.hood.members);
    }
    this.dirty = true;
  }

  private flyToFit(positions: Float32Array, members: ArrayLike<number> | null): void {
    const to = fitCamera(this.camera, positions, members, ...this.size());
    this.flight = { f: flyTo(this.camera, to, prefersReducedMotion()), start: -1 };
  }

  private startPull(to: number): void {
    this.pulling = { from: this.pullT, to, start: -1 };
  }

  private readonly frame = (now: number): void => {
    this.raf = 0;
    if (this.destroyed) return;
    this.step(now);
    this.raf = requestAnimationFrame(this.frame);
  };

  private step(now: number): void {
    if (this.flight) {
      if (this.flight.start < 0) this.flight.start = now;
      const t = now - this.flight.start;
      this.camera = this.flight.f.at(t);
      if (this.flight.f.done(t)) this.flight = null;
      this.dirty = true;
    }
    if (this.pulling) this.stepPull(now);
    const r = this.renderer;
    if (!this.dirty || !r) return;
    this.dirty = false;
    r.draw(this.camera);
    this.drawLabels(r);
  }

  private stepPull(now: number): void {
    const p = this.pulling, base = this.base, r = this.renderer;
    if (!p || !base || !r) return;
    if (p.start < 0) p.start = now;
    const span = prefersReducedMotion() ? 0 : PULL_MS;
    const k = span > 0 ? Math.min(1, (now - p.start) / span) : 1;
    this.pullT = p.from + (p.to - p.from) * ease(k);
    if (k >= 1) { this.pullT = p.to; this.pulling = null; }
    if (this.pull && this.pullT > 0) r.setPositions(pulledPositions(base, this.pull, this.pullT));
    else { r.setPositions(base); if (!this.pulling) this.pull = null; }
    this.dirty = true;
  }

  private drawLabels(r: CloudRenderer): void {
    const cloud = this.cloud, alpha = this.alpha;
    if (!cloud || !alpha) return;
    const [width, height] = this.size();
    const placed = chooseLabels({
      projected: r.project(this.camera), alpha: alpha.dots, names: cloud.names, degree: cloud.degree, width, height,
      hover: this.hover, picked: this.selected(), matches: [], members: this.hood?.members ?? null,
    });
    const layer = this.labelLayer().nativeElement;
    while (this.labelSpans.length < placed.length) {
      const span = this.dom.createElement('span') as HTMLSpanElement;
      this.dom.appendChild(layer, span);
      this.labelSpans.push(span);
    }
    this.labelSpans.forEach((span, k) => {
      const l = placed[k];
      if (!l) { this.dom.setStyle(span, 'display', 'none'); return; }
      if (span.textContent !== l.text) this.dom.setProperty(span, 'textContent', l.text);
      this.dom.setAttribute(span, 'class', l.kind);
      this.dom.setStyle(span, 'transform', `translate(${l.x.toFixed(1)}px, ${l.y.toFixed(1)}px)`);
      this.dom.setStyle(span, 'display', '');
    });
  }

  private size(): [number, number] {
    const el = this.stage().nativeElement;
    return [Math.max(1, el.clientWidth), Math.max(1, el.clientHeight)];
  }

  private resize(): void {
    const [w, h] = this.size();
    this.renderer?.resize(w, h, typeof devicePixelRatio === 'number' ? devicePixelRatio : 1);
    this.dirty = true;
  }

  private stopLoad(): void {
    this.read?.unsubscribe();
    this.read = null;
    if (this.run) { this.run.abort(); this.layouts.end(this.run); this.run = null; }
    this.renderer?.destroy();
    this.renderer = null;
    this.cloud = null; this.base = null; this.hood = null; this.alpha = null; this.pull = null; this.pullT = 0;
    this.pulling = null; this.flight = null; this.hover = -1; this.moved = false;
    this.drawn.set(false);
    this.selected.set(-1);
    this.picked.set(null);
    for (const span of this.labelSpans) this.dom.setStyle(span, 'display', 'none');
  }

  /** The pointer, wheel and keyboard on the canvas, and the stage's size; added outside NgZone. */
  private listen(): void {
    const canvas = this.canvas().nativeElement;
    const on = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void, options?: AddEventListenerOptions): void => {
      canvas.addEventListener(type, fn as EventListener, options);
      this.unlisten.push(() => canvas.removeEventListener(type, fn as EventListener, options));
    };
    on('contextmenu', (e) => e.preventDefault());
    on('pointerdown', (e) => this.onDown(e));
    on('pointermove', (e) => this.onMove(e));
    on('pointerup', (e) => this.onUp(e));
    on('pointercancel', () => { this.press = null; });
    on('wheel', (e) => { e.preventDefault(); this.flight = null; this.moved = true; this.camera = zoom(this.camera, Math.exp(e.deltaY * ZOOM_PER_WHEEL)); this.dirty = true; }, { passive: false });
    on('keydown', (e) => this.onKey(e));
    if (typeof ResizeObserver === 'function') {
      this.resizeWatch = new ResizeObserver(() => this.resize());
      this.resizeWatch.observe(this.stage().nativeElement);
    }
  }

  private local(e: MouseEvent): [number, number] {
    const box = this.canvas().nativeElement.getBoundingClientRect();
    return [e.clientX - box.left, e.clientY - box.top];
  }

  private onDown(e: PointerEvent): void {
    const [x, y] = this.local(e);
    this.press = { x, y, lastX: x, lastY: y, pans: e.button === PAN_BUTTON || e.shiftKey };
    const id = (e as { pointerId?: number }).pointerId;
    if (id !== undefined) this.canvas().nativeElement.setPointerCapture?.(id);
  }

  private onMove(e: PointerEvent): void {
    const [x, y] = this.local(e);
    const p = this.press;
    if (!p) {
      const over = this.renderer ? this.renderer.pick(this.camera, x, y) : -1;
      if (over !== this.hover) { this.hover = over; this.dirty = true; }
      return;
    }
    const dx = x - p.lastX, dy = y - p.lastY;
    p.lastX = x; p.lastY = y;
    if (Math.hypot(x - p.x, y - p.y) < CLICK_SLOP_PX) return;
    this.flight = null;
    this.moved = true;
    this.camera = p.pans ? pan(this.camera, dx, dy, this.size()[1]) : orbit(this.camera, -dx * ORBIT_PER_PX, -dy * ORBIT_PER_PX);
    this.dirty = true;
  }

  private onUp(e: PointerEvent): void {
    const p = this.press;
    this.press = null;
    if (!p) return;
    const [x, y] = this.local(e);
    if (Math.hypot(x - p.x, y - p.y) >= CLICK_SLOP_PX || !this.renderer) return;
    const i = this.renderer.pick(this.camera, x, y);
    // a click on another dot picks it; on empty space, or on the picked dot again, it clears the pick (owner, 2026-12-04)
    if (i >= 0 && i !== this.selected()) this.select(i);
    else this.deselect();
  }

  private onKey(e: KeyboardEvent): void {
    const keys: Record<string, () => void> = {
      ArrowLeft: () => { this.camera = orbit(this.camera, -KEY_ORBIT, 0); },
      ArrowRight: () => { this.camera = orbit(this.camera, KEY_ORBIT, 0); },
      ArrowUp: () => { this.camera = orbit(this.camera, 0, -KEY_ORBIT); },
      ArrowDown: () => { this.camera = orbit(this.camera, 0, KEY_ORBIT); },
      '+': () => { this.camera = zoom(this.camera, KEY_ZOOM); },
      '=': () => { this.camera = zoom(this.camera, KEY_ZOOM); },
      '-': () => { this.camera = zoom(this.camera, 1 / KEY_ZOOM); },
      '0': () => { if (this.base) this.flyToFit(this.base, this.hood?.members ?? null); },
      Escape: () => this.deselect(),
      Enter: () => { if (this.hover >= 0) this.select(this.hover); },
    };
    const act = keys[e.key];
    if (!act) return;
    e.preventDefault();
    this.flight = e.key === '0' ? this.flight : null;
    act();
    this.dirty = true;
  }
}
