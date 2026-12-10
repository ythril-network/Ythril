/**
 * The Graph tab's spec harness (bundle-441, slice S0): the cloud every Graph spec mounts, the fake WebGL2 context, the frame queue, `mount` and
 * `loaded`, and the helpers that read what the tab draws. Moved here from graph-cloud.component.spec.ts so the search, filter, help and access
 * specs mount the tab exactly as the B2-B4 cases do. Importing it registers its beforeEach and afterEach in the importing file.
 */
import { afterEach, beforeEach, vi } from 'vitest';
import { NgZone } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideHttpClient, type HttpRequest } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting, type RequestMatch, type TestRequest } from '@angular/common/http/testing';
import { of } from 'rxjs';
import { getTranslocoModule } from '../../testing/transloco-testing';
import { SpacesApi } from '../../core/spaces-api.service';
import { DEFAULT_CAMERA, fitCamera, type OrbitCamera } from '../../core/graph-cloud/camera';
import type { GraphCloudAnswer } from '../../core/graph-cloud/cloud';
import type { LayoutRequest } from '../../core/graph-cloud/layout.worker';
import { PROJECTED, projectDots } from '../../core/graph-cloud/pick';
import { dotSize } from '../../core/graph-cloud/renderer';
import { POINT_ATTRIBUTES } from '../../core/graph-cloud/shaders';
import { GlRecord, fakeGl } from '../../core/graph-cloud/fake-webgl2.fixture';
import { RecordingLayoutStore } from '../../core/graph-cloud/recording-layout-store.fixture';
import { GRAPH_CLOUD_LAYOUT_RUNNER, GRAPH_CLOUD_LAYOUT_STORE, GraphCloudLayouts } from '../../core/graph-cloud-layouts.service';
import { GraphCloudComponent } from './graph-cloud.component';

/** The refusals and faults the cloud read can answer with, and the keys pressed to move the camera away from its first fit. */
export const NOT_FOUND = 404, SERVER_FAULT = 500, KEY_TURNS = 5;
export const HOSTILE = '<img src=x onerror=window.__hostile=1>';

export const W = 800, H = 600;
/** Row B3: a record outside the picked neighbourhood is drawn at this alpha. */
export const FADED = 0.05;
/** Turns of the event loop the read, the store and the layout take to settle. */
export const SETTLE_TURNS = 8;
export const STEP = 200;

export const NAMES = ['Hub', 'Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon'];
export const IDS = ['hub', 'a', 'b', 'c', 'd', 'e'];
/** hub-a, hub-b, a-c, and the pair d-e on their own. */
export const EDGES = [0, 1, 0, 2, 1, 3, 4, 5];

export function answer(space: string, members: string[] = [space], memberRecords: number[] = [IDS.length]): GraphCloudAnswer {
  return {
    space, revision: 'rev-1', members, memberRecords, ids: IDS, names: NAMES, types: ['person', 'thing'], type: [0, 1, 1, 1, 0, 1],
    labels: ['knows'], edges: EDGES, edgeLabel: EDGES.filter((_, k) => k % 2 === 0).map(() => 0), edgesLeftOut: 0,
  };
}
export const urlOf = (space: string): string => `/api/brain/spaces/${encodeURIComponent(space)}/graph-cloud`;

/** The layout's answer: record i on the x axis, `STEP` apart, round the origin. */
export const FINAL = Float32Array.from({ length: IDS.length * 3 }, (_, k) => (k % 3 === 0 ? (k / 3 - (IDS.length - 1) / 2) * STEP : 0));
export const STREAMED = FINAL.map((v) => v / 2);
export const SIZES = Float32Array.from([2, 2, 1, 1, 1, 1], (d) => dotSize(d));

export const EN = {
  'graph.record.relations.one': '{{count}} relation', 'graph.record.relations.other': '{{count}} relations',
  'graph.cloud.depthButton': 'Depth {{depth}}',
  // bundle-441: the counts read shown of total, the search counts its matches, and the live region and the lists read these words
  'graph.cloud.shownRecords.one': '{{shown}} of {{count}} record', 'graph.cloud.shownRecords.other': '{{shown}} of {{count}} records',
  'graph.cloud.shownEdges.one': '{{shown}} of {{count}} edge', 'graph.cloud.shownEdges.other': '{{shown}} of {{count}} edges',
  'graph.cloud.search.count.one': '{{count}} match', 'graph.cloud.search.count.other': '{{count}} matches',
  'graph.cloud.panel.onlyLabel': 'Show only {{type}}',
  'graph.cloud.panel.more.one': '{{count}} more not listed', 'graph.cloud.panel.more.other': '{{count}} more not listed',
  'graph.record.neighbourhood': 'Neighbourhood ({{count}})',
};

/** The frame queue that stands in for requestAnimationFrame. */
export class Frames {
  private queue: Array<{ id: number; cb: FrameRequestCallback }> = [];
  private next = 1;
  readonly requested: Array<{ id: number; outside: boolean }> = [];
  readonly cancelled: number[] = [];
  outside = false;
  request = (cb: FrameRequestCallback): number => {
    const id = this.next++;
    this.queue.push({ id, cb });
    this.requested.push({ id, outside: this.outside });
    return id;
  };
  cancel = (id: number): void => { this.cancelled.push(id); this.queue = this.queue.filter((f) => f.id !== id); };
  pending(): Array<{ id: number; cb: FrameRequestCallback }> { return [...this.queue]; }
  run(at: number): void { const due = this.queue; this.queue = []; for (const f of due) f.cb(at); }
}

type Matcher = string | RequestMatch | ((req: HttpRequest<unknown>) => boolean);

/**
 * The testing controller a page's specs read the tab's requests through. The cloud is read with query parameters (`kinds=all`, bundle-443), and
 * a URL given as a string would match only a request without any (`urlWithParams`): here a string matches a request by its path (`r.url`), so
 * every spec that names the cloud's URL reads the tab's request whatever parameters it carries.
 */
class PathMatchingController extends HttpTestingController {
  constructor(private readonly inner: HttpTestingController) { super(); }
  private static byPath(m: Matcher): RequestMatch | ((req: HttpRequest<unknown>) => boolean) {
    return typeof m === 'string' ? (r: HttpRequest<unknown>) => r.url === m : m;
  }
  override match(m: Matcher): TestRequest[] { return this.inner.match(PathMatchingController.byPath(m)); }
  override expectOne(m: Matcher, description?: string): TestRequest { return this.inner.expectOne(PathMatchingController.byPath(m), description); }
  override expectNone(m: Matcher, description?: string): void { this.inner.expectNone(PathMatchingController.byPath(m), description); }
  override verify(opts?: { ignoreCancelled?: boolean }): void { this.inner.verify(opts); }
}

export interface Page {
  fixture: ComponentFixture<GraphCloudComponent>;
  c: GraphCloudComponent;
  http: HttpTestingController;
  rec: GlRecord;
  gl: WebGL2RenderingContext;
  store: RecordingLayoutStore;
  runs: LayoutRequest[];
  frames: Frames;
  controllers: AbortController[];
}

export let frames: Frames;
export let rec: GlRecord;
export let gl: WebGL2RenderingContext;
export let webgl: boolean;

/** A fresh fake context for the next mount: the canvas hands out this one (its enums are numbered by first use, so a case reads through it). */
export function freshGl(): void {
  rec = new GlRecord();
  gl = fakeGl(rec);
}

beforeEach(() => {
  frames = new Frames();
  freshGl();
  webgl = true;
  vi.stubGlobal('requestAnimationFrame', frames.request);
  vi.stubGlobal('cancelAnimationFrame', frames.cancel);
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }));
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(W);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(H);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => (webgl ? gl : null)) as never);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  TestBed.resetTestingModule();
});

export const reducedMotion = (): void => {
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce'), addEventListener: () => undefined, removeEventListener: () => undefined }));
};

export type Runner = (req: LayoutRequest, onPositions?: (p: Float32Array) => void) => Promise<Float32Array>;

export function mount(space = 'work', focus?: string, store = new RecordingLayoutStore(), runner?: Runner): Page {
  // every tab draws into its own fake context: a second mount in one case would otherwise read the first tab's buffers (bundle-441's
  // reduced-motion case read the first tab's positions and saw Pull forward move nothing)
  freshGl();
  const runs: LayoutRequest[] = [];
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [GraphCloudComponent, getTranslocoModule({ translation: { en: EN } })],
    providers: [
      provideHttpClient(), provideHttpClientTesting(),
      { provide: SpacesApi, useValue: { listSpaces: () => of({ spaces: [{ id: space, indexStatus: 'building' }] }), getSpaceStats: () => of({ embedQueue: { pending: 0, processing: 0, failed: 0 } }) } },
      { provide: GRAPH_CLOUD_LAYOUT_STORE, useValue: async () => store },
      {
        provide: GRAPH_CLOUD_LAYOUT_RUNNER,
        useValue: async (req: LayoutRequest, onPositions?: (p: Float32Array) => void) => {
          runs.push(req);
          if (runner) return runner(req, onPositions);
          onPositions?.(STREAMED.slice());
          return FINAL.slice();
        },
      },
    ],
  });
  const zone = TestBed.inject(NgZone);
  vi.spyOn(zone, 'runOutsideAngular').mockImplementation(<T>(fn: () => T): T => {
    frames.outside = true;
    try { return fn(); } finally { frames.outside = false; }
  });
  const layouts = TestBed.inject(GraphCloudLayouts);
  const controllers: AbortController[] = [];
  const begin = layouts.begin.bind(layouts);
  vi.spyOn(layouts, 'begin').mockImplementation((scope: string) => { const c = begin(scope); controllers.push(c); return c; });
  store.watched = controllers;
  const fixture = TestBed.createComponent(GraphCloudComponent);
  fixture.componentRef.setInput('embeddedSpaceId', space);
  if (focus) fixture.componentRef.setInput('focusEntityId', focus);
  fixture.detectChanges();
  return { fixture, c: fixture.componentInstance, http: new PathMatchingController(TestBed.inject(HttpTestingController)), rec, gl, store, runs, frames, controllers };
}

export const settle = async (): Promise<void> => { for (let k = 0; k < SETTLE_TURNS; k++) await new Promise((r) => setTimeout(r)); };

/** A mounted tab whose cloud has loaded and been laid out, one frame drawn. */
export async function loaded(space = 'work', focus?: string, store?: RecordingLayoutStore, runner?: Runner, body?: GraphCloudAnswer): Promise<Page> {
  const page = mount(space, focus, store, runner);
  page.http.expectOne((r) => r.url === urlOf(space)).flush(body ?? answer(space));
  await settle();
  page.frames.run(0);
  page.fixture.detectChanges();
  return page;
}

export const el = (p: Page): HTMLElement => p.fixture.nativeElement as HTMLElement;
export const canvas = (p: Page): HTMLCanvasElement => el(p).querySelector('canvas') as HTMLCanvasElement;
export const camera = (p: Page): OrbitCamera => (p.c as unknown as { camera: OrbitCamera }).camera;
export const startCamera = (): OrbitCamera => fitCamera(DEFAULT_CAMERA, FINAL, null, W, H);
/** Where record `i` is drawn in the first picture. */
export function screenOf(i: number, cam = startCamera()): [number, number] {
  const p = projectDots(FINAL, SIZES, cam, W, H);
  return [p[i * PROJECTED], p[i * PROJECTED + 1]];
}
export function click(p: Page, x: number, y: number, travel = 0): void {
  canvas(p).dispatchEvent(new MouseEvent('pointerdown', { clientX: x, clientY: y, bubbles: true, button: 0 }));
  canvas(p).dispatchEvent(new MouseEvent('pointerup', { clientX: x + travel, clientY: y, bubbles: true, button: 0 }));
  p.fixture.detectChanges();
}
export const dotAlpha = (p: Page): number[] => Array.from(p.rec.attribute(p.gl.POINTS, POINT_ATTRIBUTES.alpha));
export const dotPositions = (p: Page): number[] => Array.from(p.rec.attribute(p.gl.POINTS, POINT_ATTRIBUTES.position));
export const labels = (p: Page): string[] => Array.from(el(p).querySelectorAll<HTMLElement>('.cloud-labels span')).filter((s) => s.style.display !== 'none').map((s) => s.textContent ?? '');
export const button = (p: Page, sel: string, text?: string): HTMLButtonElement =>
  Array.from(el(p).querySelectorAll<HTMLButtonElement>(sel)).find((b) => text === undefined || b.textContent?.trim() === text) as HTMLButtonElement;

/** A gate a case opens when it wants a slow part to go on. */
export function gate(): { open: () => void; opened: Promise<void> } {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => { open = resolve; });
  return { open, opened };
}
export const overlay = (p: Page): Element | null => el(p).querySelector('.loading-overlay');
export const notice = (p: Page): string => Array.from(el(p).querySelectorAll('.cloud-state, .cloud-note')).map((n) => n.textContent ?? '').join(' ');
export const key = (p: Page, k: string): void => { canvas(p).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); };
export const pointer = (p: Page, type: string, id: number, x: number, y: number, button = 0): void => {
  const ev = new MouseEvent(type, { clientX: x, clientY: y, bubbles: true, button });
  Object.defineProperty(ev, 'pointerId', { value: id });
  canvas(p).dispatchEvent(ev);
};
export const panelOf = (p: Page): HTMLElement | null => el(p).querySelector('app-graph-record-panel');

/** The next mount's canvas answers no WebGL2 context. */
export function withoutWebGl(): void { webgl = false; }

/** A private member of the tab, read the way the B2-B4 cases read one. */
export const priv = <T>(p: Page, k: string): T => (p.c as unknown as Record<string, T>)[k];

/** Real time passing: the search's typing wait and the live region's settle run on real timers, as the read and the layout do. */
export const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
/** The search waits this long after the last keystroke before it runs: the tab's own constant, not a copy of it. */
import { SEARCH_WAIT_MS } from '../../core/search-wait';
export { SEARCH_WAIT_MS };
/** The live region of the counts waits this long after the last change before it speaks (design G6). */
export const COUNT_SETTLE_MS = 700;
/** Slack over a timer, for a loaded runner. */
export const TIMER_SLACK_MS = 60;

/** The tab's search field: the shared bar's search input. */
export const searchField = (p: Page): HTMLInputElement => el(p).querySelector('app-view-bar-search input') as HTMLInputElement;

/** Type `text` into the search field as a reader does (the value set, then an input event), without waiting. */
export function typeInto(p: Page, text: string): void {
  const f = searchField(p);
  f.focus();
  f.value = text;
  f.dispatchEvent(new Event('input', { bubbles: true }));
  p.fixture.detectChanges();
}

/** Type `text` and wait past the search's wait, then draw one frame. */
export async function typeSearch(p: Page, text: string, frameAt = 1): Promise<void> {
  typeInto(p, text);
  await wait(SEARCH_WAIT_MS + TIMER_SLACK_MS);
  p.fixture.detectChanges();
  p.frames.run(frameAt);
  p.fixture.detectChanges();
}

/** A key pressed on the search field. */
export function keyOnSearch(p: Page, k: string): KeyboardEvent {
  const ev = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true });
  searchField(p).dispatchEvent(ev);
  p.fixture.detectChanges();
  return ev;
}

/** The records' names, in the order given. */
export const namesOf = (records: ArrayLike<number>): string[] => Array.from(records, (i) => NAMES[i]);

/** The record panel's header name, or '' with no panel. */
export const openName = (p: Page): string => panelOf(p)?.querySelector('.rec-name')?.textContent?.trim() ?? '';

/** Pick record `i` by a click on its dot in the first picture, and draw a frame. */
export function pickDotOf(p: Page, i: number, frameAt = 1): void {
  const [x, y] = screenOf(i);
  click(p, x, y);
  p.frames.run(frameAt);
  p.fixture.detectChanges();
}

/** The Relations tab of the open record panel, opened. */
export function openRelations(p: Page): HTMLElement | null {
  const tab = panelOf(p)?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1];
  tab?.click();
  p.fixture.detectChanges();
  return panelOf(p);
}
