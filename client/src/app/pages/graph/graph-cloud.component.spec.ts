/**
 * The Graph tab as the whole-space cloud (Q-1075, Q-1076; rows B2 and B3 of the f48 decomposition), mounted as the Brain page mounts it.
 *
 * Each case is a clause of B2 or B3: the tab reads the space's cloud (or a personal view's), draws it from streamed or cached positions and
 * counts records and edges; a focus id opens on that record; the frame loop starts outside NgZone and stops on destroy; a slow load says it is
 * waiting and why, gives up with Retry; no WebGL2 is a state message, not a blank canvas; a pick fades the rest to 0.05 and flies to fit; depth
 * 1 to 3 widens it; Pull forward toggles with aria-pressed; reduced motion jumps; a click on empty space or on the picked dot deselects; a lost
 * space deletes its stored layout after aborting the running one.
 *
 * The browser parts jsdom lacks are stood in for at their edge: a fake WebGL2 context that records what is drawn, a frame queue the case runs
 * with chosen timestamps, the stage's size. The server is `HttpTestingController`; the layout runs through the tab's runner token, streaming
 * one frame and answering fixed positions, into an in-memory store.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NgZone, reflectComponentType } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { of } from 'rxjs';
import { getTranslocoModule } from '../../testing/transloco-testing';
import { SpacesApi } from '../../core/spaces-api.service';
import { WAIT_GIVE_UP_MS } from '../../core/wait-give-up';
import { DEFAULT_CAMERA, FLY_MS, boundingSphere, fitCamera, type OrbitCamera } from '../../core/graph-cloud/camera';
import type { GraphCloudAnswer } from '../../core/graph-cloud/cloud';
import type { LayoutRequest } from '../../core/graph-cloud/layout.worker';
import { PROJECTED, projectDots } from '../../core/graph-cloud/pick';
import { ACCENT_COLOUR, BASE_DOT_ALPHA, dotSize } from '../../core/graph-cloud/renderer';
import { POINT_ATTRIBUTES } from '../../core/graph-cloud/shaders';
import { GlRecord, fakeGl } from '../../core/graph-cloud/fake-webgl2.fixture';
import { RecordingLayoutStore } from '../../core/graph-cloud/recording-layout-store.fixture';
import { GRAPH_CLOUD_LAYOUT_RUNNER, GRAPH_CLOUD_LAYOUT_STORE, GraphCloudLayouts } from '../../core/graph-cloud-layouts.service';
import { BrainComponent } from '../brain/brain.component';
import { GraphComponent } from './graph.component';
import { WAIT_EXPLAIN_MS } from './graph-load-watch';
import { GraphCloudComponent } from './graph-cloud.component';

const W = 800, H = 600;
/** Row B3: a record outside the picked neighbourhood is drawn at this alpha. */
const FADED = 0.05;
/** A press that travels less than this is a click (row B3, mockup C). */
const CLICK_SLOP_PX = 4;
/** Turns of the event loop the read, the store and the layout take to settle. */
const SETTLE_TURNS = 8;
const STEP = 200;

const NAMES = ['Hub', 'Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon'];
const IDS = ['hub', 'a', 'b', 'c', 'd', 'e'];
/** hub-a, hub-b, a-c, and the pair d-e on their own. */
const EDGES = [0, 1, 0, 2, 1, 3, 4, 5];

function answer(space: string, members: string[] = [space], memberRecords: number[] = [IDS.length]): GraphCloudAnswer {
  return {
    space, revision: 'rev-1', members, memberRecords, ids: IDS, names: NAMES, types: ['person', 'thing'], type: [0, 1, 1, 1, 0, 1],
    labels: ['knows'], edges: EDGES, edgeLabel: EDGES.filter((_, k) => k % 2 === 0).map(() => 0), edgesLeftOut: 0,
  };
}
const urlOf = (space: string): string => `/api/brain/spaces/${encodeURIComponent(space)}/graph-cloud`;

/** The layout's answer: record i on the x axis, `STEP` apart, round the origin. */
const FINAL = Float32Array.from({ length: IDS.length * 3 }, (_, k) => (k % 3 === 0 ? (k / 3 - (IDS.length - 1) / 2) * STEP : 0));
const STREAMED = FINAL.map((v) => v / 2);
const SIZES = Float32Array.from([2, 2, 1, 1, 1, 1], (d) => dotSize(d));

const EN = {
  'graph.cloud.records.one': '{{count}} record', 'graph.cloud.records.other': '{{count}} records',
  'graph.stats.edges.one': '{{count}} edge', 'graph.stats.edges.other': '{{count}} edges',
  'graph.record.relations.one': '{{count}} relation', 'graph.record.relations.other': '{{count}} relations',
};

/** The frame queue that stands in for requestAnimationFrame. */
class Frames {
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

interface Page {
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

let frames: Frames;
let rec: GlRecord;
let gl: WebGL2RenderingContext;
let webgl: boolean;

/** A fresh fake context for the next mount: the canvas hands out this one (its enums are numbered by first use, so a case reads through it). */
function freshGl(): void {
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

const reducedMotion = (): void => {
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce'), addEventListener: () => undefined, removeEventListener: () => undefined }));
};

type Runner = (req: LayoutRequest, onPositions?: (p: Float32Array) => void) => Promise<Float32Array>;

function mount(space = 'work', focus?: string, store = new RecordingLayoutStore(), runner?: Runner): Page {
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
  return { fixture, c: fixture.componentInstance, http: TestBed.inject(HttpTestingController), rec, gl, store, runs, frames, controllers };
}

const settle = async (): Promise<void> => { for (let k = 0; k < SETTLE_TURNS; k++) await new Promise((r) => setTimeout(r)); };

/** A mounted tab whose cloud has loaded and been laid out, one frame drawn. */
async function loaded(space = 'work', focus?: string, store?: RecordingLayoutStore, runner?: Runner, body?: GraphCloudAnswer): Promise<Page> {
  const page = mount(space, focus, store, runner);
  page.http.expectOne(urlOf(space)).flush(body ?? answer(space));
  await settle();
  page.frames.run(0);
  page.fixture.detectChanges();
  return page;
}

const el = (p: Page): HTMLElement => p.fixture.nativeElement as HTMLElement;
const canvas = (p: Page): HTMLCanvasElement => el(p).querySelector('canvas') as HTMLCanvasElement;
const camera = (p: Page): OrbitCamera => (p.c as unknown as { camera: OrbitCamera }).camera;
const startCamera = (): OrbitCamera => fitCamera(DEFAULT_CAMERA, FINAL, null, W, H);
/** Where record `i` is drawn in the first picture. */
function screenOf(i: number, cam = startCamera()): [number, number] {
  const p = projectDots(FINAL, SIZES, cam, W, H);
  return [p[i * PROJECTED], p[i * PROJECTED + 1]];
}
function click(p: Page, x: number, y: number, travel = 0): void {
  canvas(p).dispatchEvent(new MouseEvent('pointerdown', { clientX: x, clientY: y, bubbles: true, button: 0 }));
  canvas(p).dispatchEvent(new MouseEvent('pointerup', { clientX: x + travel, clientY: y, bubbles: true, button: 0 }));
  p.fixture.detectChanges();
}
const dotAlpha = (p: Page): number[] => Array.from(p.rec.attribute(p.gl.POINTS, POINT_ATTRIBUTES.alpha));
const dotPositions = (p: Page): number[] => Array.from(p.rec.attribute(p.gl.POINTS, POINT_ATTRIBUTES.position));
const labels = (p: Page): string[] => Array.from(el(p).querySelectorAll<HTMLElement>('.cloud-labels span')).filter((s) => s.style.display !== 'none').map((s) => s.textContent ?? '');
const button = (p: Page, sel: string, text?: string): HTMLButtonElement =>
  Array.from(el(p).querySelectorAll<HTMLButtonElement>(sel)).find((b) => text === undefined || b.textContent?.trim() === text) as HTMLButtonElement;

describe('the tab mounts as the Brain page mounts it (B2)', () => {
  it('keeps the selector app-graph-view and the inputs embeddedSpaceId and focusEntityId, and the Brain page mounts it', () => {
    const mirror = reflectComponentType(GraphCloudComponent);
    expect(mirror?.selector).toBe('app-graph-view');
    expect(mirror?.inputs.map((i) => i.propName).sort()).toEqual(['embeddedSpaceId', 'focusEntityId']);
    expect(reflectComponentType(GraphComponent)?.selector, 'the retired view no longer claims the selector').not.toBe('app-graph-view');
    const deps = (BrainComponent as unknown as { ɵcmp: { dependencies: unknown } }).ɵcmp.dependencies;
    const list = (typeof deps === 'function' ? (deps as () => unknown[])() : deps) as unknown[];
    expect(list).toContain(GraphCloudComponent);
    expect(list).not.toContain(GraphComponent);
  });
});

describe('loading and drawing the cloud (B2)', () => {
  it('reads the space cloud, draws the streamed positions, then the final ones, and counts records and edges', async () => {
    const page = mount();
    page.http.expectOne(urlOf('work')).flush(answer('work'));
    await settle();
    expect(page.runs.length).toBe(1);
    page.frames.run(0);
    page.fixture.detectChanges();
    expect(dotPositions(page)).toEqual(Array.from(FINAL));
    expect(page.rec.draws.some((d) => d.mode === page.gl.POINTS)).toBe(true);
    expect(el(page).querySelector('.cloud-counts')?.textContent?.trim()).toBe('6 records · 4 edges');
  });

  it('draws a cloud whose layout is stored from the store, with no layout run', async () => {
    const store = new RecordingLayoutStore();
    const first = await loaded('work', undefined, store);
    expect(first.runs.length).toBe(1);
    await settle();
    first.fixture.destroy();
    freshGl();
    const again = await loaded('work', undefined, store);
    expect(again.runs.length, 'the stored layout is drawn, not laid out again').toBe(0);
    expect(dotPositions(again)).toEqual(Array.from(FINAL));
  });

  it('works on a personal view: reads the view cloud by its name', async () => {
    const page = mount('@reading');
    page.http.expectOne(urlOf('@reading')).flush(answer('@reading', ['work', 'home'], [3, 3]));
    await settle();
    page.frames.run(0);
    page.fixture.detectChanges();
    expect(el(page).querySelector('.cloud-counts')?.textContent?.trim()).toBe('6 records · 4 edges');
  });

  it('opens on the focus record a table sent: its neighbourhood lit, the rest faded', async () => {
    reducedMotion();
    const page = await loaded('work', 'c');
    page.frames.run(1);
    const alpha = dotAlpha(page);
    expect(alpha[IDS.indexOf('c')]).toBe(1);
    expect(alpha[IDS.indexOf('a')]).toBe(1);
    expect(alpha[IDS.indexOf('hub')]).toBeCloseTo(FADED, 6);
  });

  it('labels no dot of the first picture, and labels the hovered one', async () => {
    const page = await loaded();
    expect(labels(page)).toEqual([]);
    const [x, y] = screenOf(0);
    canvas(page).dispatchEvent(new MouseEvent('pointermove', { clientX: x, clientY: y, bubbles: true }));
    page.frames.run(1);
    expect(labels(page)).toEqual(['Hub']);
  });
});

describe('the frame loop (B2)', () => {
  it('is started outside NgZone', async () => {
    const page = await loaded();
    expect(page.frames.requested.length).toBeGreaterThan(0);
    expect(page.frames.requested[0].outside).toBe(true);
  });

  it('stops on destroy: the pending frame is cancelled, and a frame that still fires draws nothing and asks for none', async () => {
    const page = await loaded();
    const pending = page.frames.pending();
    expect(pending.length).toBe(1);
    page.fixture.destroy();
    expect(page.frames.cancelled).toContain(pending[0].id);
    const draws = page.rec.draws.length, asked = page.frames.requested.length;
    pending[0].cb(FLY_MS);
    expect(page.rec.draws.length).toBe(draws);
    expect(page.frames.requested.length).toBe(asked);
  });
});

describe('a slow load, a failed one, and no WebGL2 (B2)', () => {
  it('says it is still waiting and why, then gives up with Retry, and Retry reads again', () => {
    vi.useFakeTimers();
    const page = mount();
    page.http.expectOne(urlOf('work'));
    vi.advanceTimersByTime(WAIT_EXPLAIN_MS + 1);
    page.fixture.detectChanges();
    const waiting = el(page).querySelector('.loading-waiting')?.textContent ?? '';
    expect(waiting).toContain('graph.waiting.title');
    expect(waiting).toContain('graph.waiting.indexBuilding');
    vi.advanceTimersByTime(WAIT_GIVE_UP_MS);
    page.fixture.detectChanges();
    expect(el(page).textContent).toContain('graph.waiting.gaveUp');
    const retry = el(page).querySelector<HTMLButtonElement>('.retry-btn');
    expect(retry).toBeTruthy();
    retry?.click();
    page.http.expectOne(urlOf('work'));
  });

  it('shows a state message, not a blank canvas, where the browser has no WebGL2', async () => {
    webgl = false;
    const page = await loaded();
    expect(el(page).querySelector('.cloud-nowebgl')?.textContent).toContain('graph.cloud.noWebGl');
    expect(canvas(page).style.visibility).toBe('hidden');
    expect(el(page).querySelector('.cloud-counts')?.textContent?.trim()).toBe('6 records · 4 edges');
  });

  it('a space the reader can no longer read deletes its stored layout, after aborting the running layout', async () => {
    const page = mount();
    page.http.expectOne(urlOf('work')).flush({ error: 'forbidden' }, { status: 403, statusText: 'Forbidden' });
    await settle();
    expect(page.store.calls).toEqual([{ call: 'delete:work', abortedAtCall: [true] }]);
  });
});

describe('a pick (B3)', () => {
  it('fades every record outside the neighbourhood to 0.05 and flies to fit it', async () => {
    const page = await loaded();
    const from = camera(page);
    const [x, y] = screenOf(0);
    click(page, x, y);
    page.frames.run(1);
    const alpha = dotAlpha(page);
    expect([alpha[0], alpha[1], alpha[2]]).toEqual([1, 1, 1]);
    for (const i of [3, 4, 5]) expect(alpha[i]).toBeCloseTo(FADED, 6);
    page.frames.run(1 + FLY_MS / 2);
    const mid = camera(page);
    expect(mid.distance === from.distance && mid.target.every((v, k) => v === from.target[k]), 'the camera is on its way, not landed at once').toBe(false);
    page.frames.run(1 + FLY_MS);
    const want = fitCamera(from, FINAL, [0, 1, 2], W, H);
    const sphere = boundingSphere(FINAL, [0, 1, 2]);
    expect(camera(page).target[0]).toBeCloseTo(sphere?.centre[0] ?? Number.NaN, 3);
    expect(camera(page).distance).toBeCloseTo(want.distance, 3);
    expect(labels(page)).toContain('Hub');
  });

  it('under reduced motion jumps to the fit at the next frame', async () => {
    reducedMotion();
    const page = await loaded();
    const [x, y] = screenOf(0);
    click(page, x, y);
    page.frames.run(1);
    expect(camera(page).distance).toBeCloseTo(fitCamera(startCamera(), FINAL, [0, 1, 2], W, H).distance, 3);
  });

  it('widens with depth 2 and 3 over the edges, each depth button pressed in turn', async () => {
    reducedMotion();
    const page = await loaded();
    const [x, y] = screenOf(IDS.indexOf('b'));
    click(page, x, y);
    page.frames.run(1);
    expect(dotAlpha(page)[IDS.indexOf('a')]).toBeCloseTo(FADED, 6);
    button(page, '.cloud-depth button', '2').click();
    page.fixture.detectChanges();
    page.frames.run(2);
    expect(dotAlpha(page)[IDS.indexOf('a')]).toBe(1);
    expect(dotAlpha(page)[IDS.indexOf('c')]).toBeCloseTo(FADED, 6);
    expect(button(page, '.cloud-depth button', '2').getAttribute('aria-pressed')).toBe('true');
    button(page, '.cloud-depth button', '3').click();
    page.fixture.detectChanges();
    page.frames.run(3);
    expect(dotAlpha(page)[IDS.indexOf('c')]).toBe(1);
    expect(dotAlpha(page)[IDS.indexOf('d')]).toBeCloseTo(FADED, 6);
  });

  it('Pull forward lays the neighbourhood out on its own and back again, toggled with aria-pressed', async () => {
    reducedMotion();
    const page = await loaded();
    const [x, y] = screenOf(0);
    click(page, x, y);
    page.frames.run(1);
    const pull = button(page, '.cloud-pull');
    expect(pull.getAttribute('aria-pressed')).toBe('false');
    pull.click();
    page.fixture.detectChanges();
    page.frames.run(2);
    expect(pull.getAttribute('aria-pressed')).toBe('true');
    expect(dotPositions(page)).not.toEqual(Array.from(FINAL));
    pull.click();
    page.fixture.detectChanges();
    page.frames.run(3);
    expect(pull.getAttribute('aria-pressed')).toBe('false');
    expect(dotPositions(page)).toEqual(Array.from(FINAL));
  });
});

describe('deselecting (B3, mockup C)', () => {
  const corner: [number, number] = [2, 2];

  it('a click on empty space clears the pick; a drag across it does not', async () => {
    const page = await loaded();
    const [x, y] = screenOf(0);
    click(page, x, y);
    page.frames.run(1);
    click(page, corner[0], corner[1], CLICK_SLOP_PX + 2);
    page.frames.run(2);
    expect(dotAlpha(page)[5]).toBeCloseTo(FADED, 6);
    click(page, corner[0], corner[1]);
    page.frames.run(3);
    expect(dotAlpha(page).every((a) => Math.abs(a - BASE_DOT_ALPHA) < 1e-6)).toBe(true);
  });

  it('a click on the picked dot clears the pick', async () => {
    reducedMotion();
    const page = await loaded();
    const [x, y] = screenOf(0);
    click(page, x, y);
    page.frames.run(1);
    const [x2, y2] = screenOf(0, camera(page));
    click(page, x2, y2);
    page.frames.run(2);
    expect(dotAlpha(page).every((a) => Math.abs(a - BASE_DOT_ALPHA) < 1e-6)).toBe(true);
  });
});

describe('a pick opens the record panel (B4)', () => {
  const corner: [number, number] = [2, 2];
  const reads = (p: Page) => p.http.match((r) => r.url === '/api/filter');
  const panel = (p: Page): HTMLElement | null => el(p).querySelector('app-graph-record-panel');
  const panelText = (p: Page, sel: string): string => panel(p)?.querySelector(sel)?.textContent?.trim() ?? '';

  it('shows the picked record\'s header from the cloud before its read answers, and reads that record of its space', async () => {
    const page = await loaded();
    expect(panel(page)).toBeNull();
    const [x, y] = screenOf(0);
    click(page, x, y);
    expect(panelText(page, '.rec-name')).toBe('Hub');
    expect(panelText(page, '.rec-type')).toBe('person');
    expect(panelText(page, '.rec-relations')).toBe('2 relations');
    const pending = reads(page);
    expect(pending).toHaveLength(1);
    expect(pending[0]!.request.body).toMatchObject({ space: 'work', collection: 'entities', filter: { _id: { $in: ['hub'] } } });
  });

  it('on a personal view reads the record from the member space that holds it', async () => {
    const page = mount('@reading');
    page.http.expectOne(urlOf('@reading')).flush(answer('@reading', ['work', 'home'], [3, 3]));
    await settle();
    page.frames.run(0);
    page.fixture.detectChanges();
    const [x, y] = screenOf(IDS.indexOf('d'));
    click(page, x, y);
    expect(panelText(page, '.rec-name')).toBe('Delta');
    expect(reads(page)[0]!.request.body).toMatchObject({ space: 'home', filter: { _id: { $in: ['d'] } } });
  });

  it('a second pick cancels the first read', async () => {
    reducedMotion();
    const page = await loaded();
    const [x, y] = screenOf(0);
    click(page, x, y);
    const [first] = reads(page);
    page.frames.run(1);
    const [x2, y2] = screenOf(IDS.indexOf('a'), camera(page));
    click(page, x2, y2);
    expect(first!.cancelled).toBe(true);
    expect(panelText(page, '.rec-name')).toBe('Alpha');
    expect(reads(page)[0]!.request.body).toMatchObject({ filter: { _id: { $in: ['a'] } } });
  });

  it('close deselects through the path a click on empty space takes: the whole cloud back and the panel gone', async () => {
    const page = await loaded();
    const [x, y] = screenOf(0);
    click(page, x, y);
    page.frames.run(1);
    expect(dotAlpha(page)[5]).toBeCloseTo(FADED, 6);
    (panel(page)?.querySelector('button.rec-close') as HTMLButtonElement).click();
    page.fixture.detectChanges();
    page.frames.run(2);
    expect(panel(page)).toBeNull();
    expect(dotAlpha(page).every((a) => Math.abs(a - BASE_DOT_ALPHA) < 1e-6)).toBe(true);
    expect(el(page).querySelector('.cloud-depth')).toBeNull();
  });

  it('a click on empty space closes the panel too', async () => {
    const page = await loaded();
    const [x, y] = screenOf(0);
    click(page, x, y);
    expect(panel(page)).not.toBeNull();
    click(page, corner[0], corner[1]);
    expect(panel(page)).toBeNull();
  });
});

/** A gate a case opens when it wants a slow part to go on. */
function gate(): { open: () => void; opened: Promise<void> } {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => { open = resolve; });
  return { open, opened };
}
const overlay = (p: Page): Element | null => el(p).querySelector('.loading-overlay');
const notice = (p: Page): string => Array.from(el(p).querySelectorAll('.cloud-state, .cloud-note')).map((n) => n.textContent ?? '').join(' ');
const key = (p: Page, k: string): void => { canvas(p).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); };
const pointer = (p: Page, type: string, id: number, x: number, y: number, button = 0): void => {
  const ev = new MouseEvent(type, { clientX: x, clientY: y, bubbles: true, button });
  Object.defineProperty(ev, 'pointerId', { value: id });
  canvas(p).dispatchEvent(ev);
};
const panelOf = (p: Page): HTMLElement | null => el(p).querySelector('app-graph-record-panel');

describe('the wait lasts until the first frame is drawn (Q-1075)', () => {
  it('keeps the wait and the hidden stage while a slow store has not answered, and ends them at the first frame', async () => {
    const slow = gate();
    const store = new RecordingLayoutStore();
    store.get = async () => { await slow.opened; return undefined; };
    const page = mount('work', undefined, store);
    page.http.expectOne(urlOf('work')).flush(answer('work'));
    await settle();
    page.fixture.detectChanges();
    expect(overlay(page), 'the read is over, the layout is not').not.toBeNull();
    expect(canvas(page).style.visibility).toBe('hidden');
    slow.open();
    await settle();
    page.frames.run(0);
    page.fixture.detectChanges();
    expect(overlay(page)).toBeNull();
    expect(canvas(page).style.visibility).toBe('visible');
  });

  it('keeps it while the first step of a slow layout has not come, and ends it with that step', async () => {
    const slow = gate();
    const page = mount('work', undefined, undefined, async (_req, on) => { await slow.opened; on?.(STREAMED.slice()); return FINAL.slice(); });
    page.http.expectOne(urlOf('work')).flush(answer('work'));
    await settle();
    page.fixture.detectChanges();
    expect(overlay(page)).not.toBeNull();
    slow.open();
    await settle();
    page.frames.run(0);
    page.fixture.detectChanges();
    expect(overlay(page)).toBeNull();
  });

  it('ends it with an error when the layout fails, and the error shows', async () => {
    const page = mount('work', undefined, undefined, async () => { throw new Error('the layout blew up'); });
    page.http.expectOne(urlOf('work')).flush(answer('work'));
    await settle();
    page.fixture.detectChanges();
    expect(overlay(page)).toBeNull();
    expect(notice(page)).toContain('the layout blew up');
  });
});

describe('the pointer and the keyboard (Q-1075)', () => {
  it('a + pressed during the first layout is not undone by the next streamed step', async () => {
    const next = gate();
    const page = await loaded('work', undefined, undefined, async (_req, on) => { on?.(STREAMED.slice()); await next.opened; on?.(FINAL.slice()); return FINAL.slice(); });
    key(page, '+');
    const zoomed = camera(page).distance;
    next.open();
    await settle();
    page.frames.run(1);
    expect(camera(page).distance).toBe(zoomed);
  });

  it('a press of the secondary button neither picks nor clears a pick', async () => {
    reducedMotion();
    const page = await loaded();
    const [x, y] = screenOf(0);
    pointer(page, 'pointerdown', 1, x, y, 2);
    pointer(page, 'pointerup', 1, x, y, 2);
    page.fixture.detectChanges();
    expect(panelOf(page), 'a right click picks nothing').toBeNull();
    click(page, x, y);
    expect(panelOf(page)).not.toBeNull();
    const [x2, y2] = screenOf(0, camera(page));
    pointer(page, 'pointerdown', 1, x2, y2, 2);
    pointer(page, 'pointerup', 1, x2, y2, 2);
    page.fixture.detectChanges();
    expect(panelOf(page), 'a right click on the picked dot does not clear the pick').not.toBeNull();
  });

  it('hover goes when the pointer leaves the canvas, so Enter picks nothing', async () => {
    const page = await loaded();
    const [x, y] = screenOf(0);
    canvas(page).dispatchEvent(new MouseEvent('pointermove', { clientX: x, clientY: y, bubbles: true }));
    page.frames.run(1);
    expect(labels(page)).toEqual(['Hub']);
    canvas(page).dispatchEvent(new MouseEvent('pointerleave'));
    page.frames.run(2);
    expect(labels(page)).toEqual([]);
    key(page, 'Enter');
    page.fixture.detectChanges();
    expect(panelOf(page)).toBeNull();
  });

  it('the canvas takes keys, so it is an interactive element with a name, not an image', async () => {
    const page = await loaded();
    expect(canvas(page).getAttribute('role')).not.toBe('img');
    expect(canvas(page).getAttribute('role')).toBe('application');
    expect(canvas(page).getAttribute('aria-label')).toMatch(/\p{L}/u);
  });

  it('a click on a faded record moves the pick to it', async () => {
    reducedMotion();
    const page = await loaded();
    const [x, y] = screenOf(IDS.indexOf('b'));
    click(page, x, y);
    page.frames.run(1);
    expect(dotAlpha(page)[IDS.indexOf('a')]).toBeCloseTo(FADED, 6);
    const [ax, ay] = screenOf(IDS.indexOf('a'), camera(page));
    click(page, ax, ay);
    expect(panelOf(page)?.querySelector('.rec-name')?.textContent?.trim()).toBe('Alpha');
  });

  it('two pointers moving apart zoom in, as one moves a pinch, and lifting them picks nothing', async () => {
    const page = await loaded();
    const start = camera(page).distance;
    const [x, y] = [300, 300];
    pointer(page, 'pointerdown', 1, x, y);
    pointer(page, 'pointerdown', 2, x + 200, y);
    pointer(page, 'pointermove', 2, x + 400, y);
    expect(camera(page).distance).toBeCloseTo(start / 2, 3);
    pointer(page, 'pointermove', 2, x + 200, y);
    expect(camera(page).distance).toBeCloseTo(start, 3);
    pointer(page, 'pointerup', 2, x + 200, y);
    pointer(page, 'pointerup', 1, x, y);
    page.fixture.detectChanges();
    expect(panelOf(page)).toBeNull();
    expect(camera(page).theta, 'a pinch does not also orbit').toBe(startCamera().theta);
  });
});

describe('the states the tab says in words (Q-1075)', () => {
  const emptyAnswer = (): GraphCloudAnswer => ({ ...answer('work'), memberRecords: [0], ids: [], names: [], type: [], edges: [], edgeLabel: [] });

  it('an empty space says it is empty and draws no canvas', async () => {
    const page = await loaded('work', undefined, undefined, undefined, emptyAnswer());
    expect(notice(page)).toContain('graph.cloud.empty');
    expect(overlay(page)).toBeNull();
    expect(page.rec.draws.length).toBe(0);
    expect(el(page).querySelector('.cloud-counts')?.textContent?.trim()).toBe('0 records · 0 edges');
  });

  it('a lost WebGL context says so, with Retry that reads the cloud again', async () => {
    const page = await loaded();
    canvas(page).dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
    page.fixture.detectChanges();
    expect(notice(page)).toContain('graph.cloud.contextLost');
    expect(canvas(page).style.visibility).toBe('hidden');
    el(page).querySelector<HTMLButtonElement>('.cloud-state .retry-btn')?.click();
    page.http.expectOne(urlOf('work'));
  });

  it('a focus record that is not in the cloud says so, and the cloud is still drawn', async () => {
    const page = await loaded('work', 'not-there');
    expect(notice(page)).toContain('graph.cloud.focusMissing');
    expect(canvas(page).style.visibility).toBe('visible');
    expect(panelOf(page)).toBeNull();
  });

  it('in a personal view a focus id held by two member spaces is not guessed: it says so and picks neither', async () => {
    const twice: GraphCloudAnswer = { ...answer('@reading', ['work', 'home'], [3, 3]), ids: ['hub', 'a', 'b', 'c', 'd', 'hub'] };
    const page = await loaded('@reading', 'hub', undefined, undefined, twice);
    expect(notice(page)).toContain('graph.cloud.focusAmbiguous');
    expect(panelOf(page)).toBeNull();
    const single = await loaded('@reading', 'a', undefined, undefined, twice);
    expect(panelOf(single)?.querySelector('.rec-name')?.textContent?.trim()).toBe('Alpha');
    expect(notice(single)).not.toContain('graph.cloud');
  });

  it.each(['en', 'de', 'pl'])('every sentence the tab adds is in %s', (lang) => {
    const words = JSON.parse(readFileSync(`public/assets/i18n/${lang}.json`, 'utf8')) as Record<string, string>;
    const english = JSON.parse(readFileSync('public/assets/i18n/en.json', 'utf8')) as Record<string, string>;
    for (const k of ['canvasLabel', 'empty', 'contextLost', 'focusMissing', 'focusAmbiguous', 'whole', 'pullHint']) {
      expect(words[`graph.cloud.${k}`], `${lang}: graph.cloud.${k}`).toMatch(/\p{L}{3}/u);
      if (lang !== 'en') expect(words[`graph.cloud.${k}`], `${lang} says graph.cloud.${k} in English`).not.toBe(english[`graph.cloud.${k}`]);
    }
  });
});

describe('help sits behind its toggle (Q-1075)', () => {
  it('Pull forward carries no explanation of its own; its sentence is in the closed help box', async () => {
    const page = await loaded();
    expect(button(page, '.cloud-pull').hasAttribute('title')).toBe(false);
    const sentences = Array.from(el(page).querySelectorAll('p')).filter((p) => p.textContent?.includes('graph.cloud.pullHint'));
    expect(sentences).toHaveLength(1);
    expect(sentences[0].closest('app-help-toggle')).not.toBeNull();
    expect(sentences[0].closest('[hidden]'), 'closed help shows no explanation').not.toBeNull();
    const titled = Array.from(el(page).querySelectorAll('[title]'));
    expect(titled.every((t) => t.closest('app-help-toggle') !== null), 'nothing outside the toggle explains by title').toBe(true);
  });
});

describe('framing and the way back (Q-1075, mockup C)', () => {
  it('a Whole cloud control flies back to the whole cloud after the pick is cleared', async () => {
    reducedMotion();
    const page = await loaded();
    const [x, y] = screenOf(IDS.indexOf('b'));
    click(page, x, y);
    page.frames.run(1);
    click(page, 2, 2);
    page.frames.run(2);
    expect(camera(page).distance, 'the camera stays where the pick left it').not.toBeCloseTo(startCamera().distance, 1);
    const whole = el(page).querySelector<HTMLButtonElement>('.cloud-whole');
    expect(whole?.textContent).toContain('graph.cloud.whole');
    whole?.click();
    page.frames.run(3);
    expect(camera(page).distance).toBeCloseTo(startCamera().distance, 3);
    expect(camera(page).target[0]).toBeCloseTo(startCamera().target[0], 3);
  });

  it('the picked dot, and the hovered one, are drawn in the accent colour', async () => {
    reducedMotion();
    const page = await loaded();
    const colourOf = (i: number): number[] => [0, 1, 2].map((channel) => page.rec.attribute(page.gl.POINTS, POINT_ATTRIBUTES.colour)[i * 3 + channel]);
    const accent = (ACCENT_COLOUR.match(/[0-9a-f]{2}/gi) ?? []).map((pair) => parseInt(pair, 16) / 255);
    const isAccent = (i: number): void => colourOf(i).forEach((channel, c) => expect(channel).toBeCloseTo(accent[c], 5));
    expect(colourOf(IDS.indexOf('a'))).not.toEqual(accent.map((c) => Math.fround(c)));
    const [x, y] = screenOf(IDS.indexOf('a'));
    canvas(page).dispatchEvent(new MouseEvent('pointermove', { clientX: x, clientY: y, bubbles: true }));
    page.frames.run(1);
    isAccent(IDS.indexOf('a'));
    const [hx, hy] = screenOf(0);
    click(page, hx, hy);
    page.frames.run(2);
    isAccent(0);
  });
});
