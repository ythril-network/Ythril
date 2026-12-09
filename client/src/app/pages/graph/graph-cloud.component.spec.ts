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
import { WAIT_EXPLAIN_MS } from './graph-load-watch';
import { GraphCloudComponent } from './graph-cloud.component';
import { By } from '@angular/platform-browser';
import { PULL_MEMBER_CAP } from '../../core/graph-cloud/neighbourhood';
import { CLICK_SLOP_PX, NO_PICK, type Selection } from '../../core/graph-cloud/selection';
import { declared, declaredText } from './declared-style.fixture';
import { GraphRecordPanelComponent } from './graph-record-panel.component';
import { GRAPH_CLOUD_STYLES } from './graph-cloud.styles';

/** The refusals and faults the cloud read can answer with, and the keys pressed to move the camera away from its first fit. */
const NOT_FOUND = 404, SERVER_FAULT = 500, KEY_TURNS = 5;
const HOSTILE = '<img src=x onerror=window.__hostile=1>';

const W = 800, H = 600;
/** Row B3: a record outside the picked neighbourhood is drawn at this alpha. */
const FADED = 0.05;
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
  'graph.cloud.depthButton': 'Depth {{depth}}',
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
    const deps = (BrainComponent as unknown as { ɵcmp: { dependencies: unknown } }).ɵcmp.dependencies;
    const list = (typeof deps === 'function' ? (deps as () => unknown[])() : deps) as unknown[];
    expect(list).toContain(GraphCloudComponent);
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

  it('opens on the focus record a table sent (row C4): picked once drawn, its record panel open, its neighbourhood at depth 2 lit, the rest faded', async () => {
    reducedMotion();
    const page = await loaded('work', 'c');
    page.frames.run(1);
    page.fixture.detectChanges();
    expect(el(page).querySelector('app-graph-record-panel .rec-name')?.textContent?.trim(), 'the focus record\'s panel is open').toBe('Gamma');
    expect(button(page, '.cloud-depth button', '2').getAttribute('aria-pressed'), 'the depth is 2').toBe('true');
    const alpha = dotAlpha(page);
    // c-a is one step and a-hub the second; hub-b is the third, and d-e is not joined to c at all
    for (const id of ['c', 'a', 'hub']) expect(alpha[IDS.indexOf(id)], `${id} is within depth 2`).toBe(1);
    for (const id of ['b', 'd', 'e']) expect(alpha[IDS.indexOf(id)], `${id} is beyond depth 2`).toBeCloseTo(FADED, 6);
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

describe('the five deselect ways go through one selection reducer (C2, Q-1079)', () => {
  const corner: [number, number] = [2, 2];
  const selection = (p: Page): Selection => priv<() => Selection>(p, 'selection')();
  const escapeFrom = (p: Page, from: Element): void => {
    from.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    p.fixture.detectChanges();
  };
  const panelButton = (p: Page): HTMLButtonElement => panelOf(p)?.querySelector('[role="tab"]') as HTMLButtonElement;
  /** A page with record 0 picked, its camera landed (reduced motion), so a dot is clicked where it is drawn. */
  async function pickedPage(): Promise<Page> {
    reducedMotion();
    const page = await loaded();
    const [x, y] = screenOf(0);
    click(page, x, y);
    page.frames.run(1);
    page.fixture.detectChanges();
    expect(panelOf(page), 'record 0 is picked').not.toBeNull();
    return page;
  }
  const ways: ReadonlyArray<[string, (p: Page) => void]> = [
    ['a click on empty space', (p) => click(p, corner[0], corner[1])],
    ['a click on the picked dot', (p) => { const [x, y] = screenOf(0, camera(p)); click(p, x, y); }],
    ['Escape with the focus inside the record panel', (p) => { panelButton(p).focus(); escapeFrom(p, panelButton(p)); }],
    ['the panel\'s close', (p) => { (panelOf(p)?.querySelector('button.rec-close') as HTMLButtonElement).click(); p.fixture.detectChanges(); }],
    ['Whole cloud', (p) => { el(p).querySelector<HTMLButtonElement>('.cloud-whole')?.click(); p.fixture.detectChanges(); }],
  ];

  for (const [way, act] of ways) {
    it(`${way} clears the pick in the reducer's state: the panel gone, every dot back`, async () => {
      const page = await pickedPage();
      act(page);
      page.frames.run(2);
      expect(panelOf(page)).toBeNull();
      expect(dotAlpha(page).every((a) => Math.abs(a - BASE_DOT_ALPHA) < 1e-6)).toBe(true);
      expect(selection(page).picked).toBe(NO_PICK);
    });
  }

  it('Escape from inside the record panel puts the focus on the canvas, as the panel\'s close does', async () => {
    const page = await pickedPage();
    panelButton(page).focus();
    escapeFrom(page, panelButton(page));
    expect(panelOf(page)).toBeNull();
    expect(document.activeElement).toBe(canvas(page));
  });

  it('Escape from a text field inside the tab is the field\'s: the pick stays, where the same key from a button clears it', async () => {
    const page = await pickedPage();
    const field = document.createElement('input');
    panelOf(page)?.querySelector('section')?.appendChild(field);
    field.focus();
    escapeFrom(page, field);
    expect(panelOf(page), 'the pick stays').not.toBeNull();
    expect(document.activeElement, 'the field keeps the focus').toBe(field);
    escapeFrom(page, panelButton(page));
    expect(panelOf(page), 'Escape from a button clears the pick').toBeNull();
    expect(selection(page).picked).toBe(NO_PICK);
  });

  it('a pick from the Relations tab is the reducer\'s pick, so the five ways clear it', async () => {
    const page = await pickedPage();
    panelButton(page).parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1]?.click();
    page.fixture.detectChanges();
    Array.from(panelOf(page)?.querySelectorAll<HTMLButtonElement>('button.rel-btn') ?? []).find((b) => b.textContent?.includes('Alpha'))?.click();
    page.fixture.detectChanges();
    expect(panelOf(page)?.querySelector('.rec-name')?.textContent?.trim()).toBe('Alpha');
    expect(selection(page)).toEqual({ picked: IDS.indexOf('a'), search: '' });
    escapeFrom(page, canvas(page));
    expect(selection(page).picked).toBe(NO_PICK);
  });

  it('Escape clears the pick with the focus fallen to the page body, as after a click on plain text in the panel', async () => {
    const page = await pickedPage();
    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.activeElement, 'the focus is on the body').toBe(document.body);
    escapeFrom(page, document.body);
    expect(panelOf(page)).toBeNull();
    expect(selection(page).picked).toBe(NO_PICK);
    expect(document.activeElement, 'the focus goes to the canvas').toBe(canvas(page));
  });

  it('Escape with the focus on the page body while the entity editor is open keeps the pick and the editor, so an unsaved edit is not dropped (fix round 4, item 5)', async () => {
    const page = await pickedPage();
    const read = page.http.match((r) => r.url === '/api/filter')[0]!;
    read.flush({ ok: true, data: { results: [{ _id: 'hub', name: 'Hub', type: 'person', description: 'Leads.', tags: [] }] } });
    page.fixture.detectChanges();
    (panelOf(page)?.querySelector('button.rec-open') as HTMLButtonElement).click();
    page.fixture.detectChanges();
    expect(panelOf(page)?.querySelector('app-entry-popup'), 'the editor is open').not.toBeNull();
    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.activeElement, 'the focus is on the body').toBe(document.body);
    escapeFrom(page, document.body);
    expect(panelOf(page), 'the pick stays').not.toBeNull();
    expect(panelOf(page)?.querySelector('app-entry-popup'), 'the editor stays').not.toBeNull();
    expect(selection(page).picked).toBe(0);
  });

  it('Escape with an open editor that carries no aria-modal keeps the pick and the editor: the editor clause of the guard holds alone (fix round 5, item 5)', async () => {
    const page = await pickedPage();
    page.http.match((r) => r.url === '/api/filter')[0]!.flush({ ok: true, data: { results: [{ _id: 'hub', name: 'Hub', type: 'person', description: 'Leads.', tags: [] }] } });
    page.fixture.detectChanges();
    (panelOf(page)?.querySelector('button.rec-open') as HTMLButtonElement).click();
    page.fixture.detectChanges();
    expect(panelOf(page)?.querySelector('app-entry-popup'), 'the editor is open').not.toBeNull();
    // the popup carries appModal, which the guard's other clause would also see: take every aria-modal away so only the editor itself is left to hold the key
    document.querySelectorAll('[aria-modal]').forEach((m) => m.removeAttribute('aria-modal'));
    expect(document.querySelector('[aria-modal="true"]'), 'no modal marker is left in the page').toBeNull();
    (document.activeElement as HTMLElement | null)?.blur();
    escapeFrom(page, document.body);
    expect(panelOf(page), 'the pick stays').not.toBeNull();
    expect(panelOf(page)?.querySelector('app-entry-popup'), 'the editor stays').not.toBeNull();
    expect(selection(page).picked).toBe(0);
  });

  it('Escape with a modal dialog outside the tab open and no editor keeps the pick: the modal clause of the guard holds alone (fix round 5, item 5)', async () => {
    const page = await pickedPage();
    expect(panelOf(page)?.querySelector('app-entry-popup'), 'no editor is open').toBeNull();
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    document.body.appendChild(dialog);
    (document.activeElement as HTMLElement | null)?.blur();
    escapeFrom(page, document.body);
    dialog.remove();
    expect(panelOf(page), 'the pick stays').not.toBeNull();
    expect(selection(page).picked).toBe(0);
  });

  it('an Escape another control handled (default prevented), or one aimed at an element outside the tab, leaves the pick', async () => {
    const page = await pickedPage();
    const outside = document.createElement('button');
    document.body.appendChild(outside);
    escapeFrom(page, outside);
    expect(panelOf(page), 'a button outside the tab').not.toBeNull();
    outside.remove();
    const handled = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.body.addEventListener('keydown', (e) => e.preventDefault(), { once: true });
    document.body.dispatchEvent(handled);
    expect(panelOf(page), 'a handled Escape').not.toBeNull();
  });

  it('after the tab is destroyed an Escape on the page body changes nothing and the listener is gone', async () => {
    const page = await pickedPage();
    // the tab's own handler is watched: a listener left on the document would still call it, whatever other keydown listener was removed
    const handler = vi.spyOn(page.c as unknown as { onEscape: (e: KeyboardEvent) => void }, 'onEscape');
    page.fixture.destroy();
    const after = selection(page);
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(handler, 'the document listener is gone: the Escape never reaches the destroyed tab').not.toHaveBeenCalled();
    expect(selection(page), 'and the destroyed tab\'s state is not written').toBe(after);
  });

  describe('a pointer that went far and came back is a drag, not a click', () => {
    const pointer = (p: Page, type: string, x: number, y: number, button = 0): void => {
      canvas(p).dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y, bubbles: true, button }));
      p.fixture.detectChanges();
    };

    it('a press on empty space dragged 40 px and lifted within 3 px of its start leaves the pick', async () => {
      const page = await pickedPage();
      pointer(page, 'pointerdown', corner[0], corner[1]);
      pointer(page, 'pointermove', corner[0] + 40, corner[1]);
      pointer(page, 'pointermove', corner[0] + 3, corner[1]);
      pointer(page, 'pointerup', corner[0] + 3, corner[1]);
      expect(selection(page).picked).toBe(IDS.indexOf('hub'));
      expect(panelOf(page)).not.toBeNull();
    });

    it('a press dragged away and lifted back on another dot does not pick it', async () => {
      const page = await pickedPage();
      const [x, y] = screenOf(IDS.indexOf('e'), camera(page));
      pointer(page, 'pointerdown', x, y);
      pointer(page, 'pointermove', x + 40, y + 40);
      pointer(page, 'pointermove', x, y);
      pointer(page, 'pointerup', x, y);
      expect(selection(page).picked).toBe(IDS.indexOf('hub'));
    });

    it('a press that stayed within the slop still clicks', async () => {
      const page = await pickedPage();
      pointer(page, 'pointerdown', corner[0], corner[1]);
      pointer(page, 'pointermove', corner[0] + CLICK_SLOP_PX - 1, corner[1]);
      pointer(page, 'pointerup', corner[0] + CLICK_SLOP_PX - 1, corner[1]);
      expect(selection(page).picked).toBe(NO_PICK);
    });

    it('a chorded press (right down, left down, right up, left up) reaches the canvas as one pointerup of the left button and is no click', async () => {
      const page = await pickedPage();
      pointer(page, 'pointerdown', corner[0], corner[1], 2);
      pointer(page, 'pointerup', corner[0], corner[1], 0);
      expect(selection(page).picked, 'the pick stays').toBe(IDS.indexOf('hub'));
    });
  });

  it('a lost WebGL context drops the pick with the picture, so the panel is not left beside a hidden canvas', async () => {
    const page = await pickedPage();
    canvas(page).dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
    page.fixture.detectChanges();
    expect(selection(page).picked).toBe(NO_PICK);
    expect(panelOf(page)).toBeNull();
  });

  it('no second path sets the pick: the component writes the reducer\'s state in one place and the pick\'s panel record in dispatch and onSaved only', () => {
    const code = readFileSync('src/app/pages/graph/graph-cloud.component.ts', 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
    expect(code.match(/\bselection\.(set|update)\(/g) ?? [], 'one write of the reducer\'s state').toHaveLength(1);
    expect(code.match(/\bselectionStep\(/g) ?? [], 'one call of the reducer').toHaveLength(1);
    expect(code.match(/\bpicked\.(set|update)\(/g) ?? [], 'the panel record is written by dispatch and onSaved').toHaveLength(2);
    expect(code.match(/\bselected\.(set|update)\(/g) ?? [], 'the picked index is read from the reducer\'s state, never set').toEqual([]);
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

  it('an entry of the Relations tab picks its record the way a click on its dot does: the panel and the neighbourhood are that record\'s (C1)', async () => {
    const page = await loaded();
    const [x, y] = screenOf(0);
    click(page, x, y);
    (panel(page)?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1] as HTMLButtonElement).click();
    page.fixture.detectChanges();
    const alpha = Array.from(panel(page)?.querySelectorAll<HTMLButtonElement>('button.rel-btn') ?? []).find((b) => b.textContent?.includes('Alpha'));
    expect(alpha).toBeDefined();
    alpha!.click();
    page.fixture.detectChanges();
    page.frames.run(1);
    expect(panelText(page, '.rec-name')).toBe('Alpha');
    expect(reads(page).map((r) => r.request.body)).toContainEqual(expect.objectContaining({ collection: 'entities', filter: { _id: { $in: ['a'] } } }));
    const alpha2 = dotAlpha(page);
    for (const i of [0, 1, 3]) expect(alpha2[i], IDS[i]).toBe(1);
    for (const i of [2, 4, 5]) expect(alpha2[i], IDS[i]).toBeCloseTo(FADED, 6);
    expect(panel(page)?.querySelector('[role="tab"][aria-selected="true"]')?.textContent?.trim()).toBe('graph.record.tab.relations');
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

/** A hub joined to `leaves` records, laid out on a line `SPREAD` apart: the shape a Pull forward on a hub meets. */
const SPREAD = 10;
function star(leaves: number): GraphCloudAnswer {
  const ids = ['hub', ...Array.from({ length: leaves }, (_, k) => `leaf${k}`)];
  const spokes = ids.slice(1);
  return {
    space: 'work', revision: 'rev-star', members: ['work'], memberRecords: [ids.length], ids, names: ids, types: ['person'], type: ids.map(() => 0),
    labels: ['knows'], edges: spokes.flatMap((_, k) => [0, k + 1]), edgeLabel: spokes.map(() => 0), edgesLeftOut: 0,
  };
}
const onALine: Runner = async (req) => Float32Array.from({ length: req.count * 3 }, (_, k) => (k % 3 === 0 ? Math.floor(k / 3) * SPREAD : 0));
const priv = <T>(p: Page, key: string): T => (p.c as unknown as Record<string, T>)[key];

describe('Pull forward on a hub (review of Q-1076)', () => {
  async function pulledHub(members: number): Promise<Page> {
    reducedMotion();
    const page = await loaded('work', 'hub', undefined, onALine, star(members - 1));
    el(page).querySelector<HTMLButtonElement>('.cloud-pull')?.click();
    page.fixture.detectChanges();
    return page;
  }

  it('pulls a neighbourhood of as many records as the cap', async () => {
    const page = await pulledHub(PULL_MEMBER_CAP);
    expect(priv<unknown>(page, 'pull')).not.toBeNull();
    expect(el(page).querySelector('.cloud-pull-capped')).toBeNull();
  });

  it('does not run the layout for one record more: it fades and flies, and the bar says so', async () => {
    const page = await pulledHub(PULL_MEMBER_CAP + 1);
    expect(priv<unknown>(page, 'pull')).toBeNull();
    expect(el(page).querySelector('.cloud-pull-capped')?.textContent).toContain('graph.cloud.pullCapped');
    expect(dotAlpha(page).every((a) => a >= FADED - 1e-6), 'the pick is still drawn').toBe(true);
    expect(priv<unknown>(page, 'flight')).not.toBeNull();
  });

  it('says the cap in en, de and pl', () => {
    for (const lang of ['en', 'de', 'pl']) {
      const words = JSON.parse(readFileSync(`public/assets/i18n/${lang}.json`, 'utf8')) as Record<string, string>;
      expect(words['graph.cloud.pullCapped'], lang).toMatch(/\{\{limit\}\}/);
    }
  });
});

describe('the frame loop never freezes silently (finding 9)', () => {
  it('a draw that throws shows the error state with Retry, never a frozen canvas', async () => {
    const page = await loaded();
    const call = page.rec.call.bind(page.rec);
    page.rec.call = (name, args) => { if (name === 'drawArrays') throw new Error('GPU gone'); return call(name, args); };
    canvas(page).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(() => page.frames.run(1)).not.toThrow();
    page.fixture.detectChanges();
    expect(el(page).querySelector('.cloud-state app-error-state')).not.toBeNull();
    expect(el(page).textContent).toContain('GPU gone');
    expect(canvas(page).style.visibility).toBe('hidden');
    el(page).querySelector<HTMLButtonElement>('.cloud-state .retry-btn')?.click();
    page.http.expectOne(urlOf('work'));
  });
});

describe('a record panel\'s close and the tab\'s focus (findings 5 and drive 2)', () => {
  it('puts the focus on the canvas when the panel\'s close clears the pick, so it does not fall to the page', async () => {
    const page = await loaded();
    const [x, y] = screenOf(0);
    click(page, x, y);
    const close = el(page).querySelector('app-graph-record-panel button.rec-close') as HTMLButtonElement;
    close.focus();
    close.click();
    page.fixture.detectChanges();
    expect(el(page).querySelector('app-graph-record-panel')).toBeNull();
    expect(document.activeElement).toBe(canvas(page));
  });
});

describe('the cloud read that fails (finding 10)', () => {
  const failWith = (page: Page, status: number): void => {
    page.http.expectOne(urlOf('work')).flush({ error: 'no' }, { status, statusText: 'No' });
  };

  it('a space that is gone (404) deletes its stored layout, after aborting the running one', async () => {
    const page = mount();
    failWith(page, NOT_FOUND);
    await settle();
    expect(page.store.calls).toEqual([{ call: 'delete:work', abortedAtCall: [true] }]);
  });

  it('a server fault (500) keeps the stored layout and says so with Retry', async () => {
    const page = mount();
    failWith(page, SERVER_FAULT);
    await settle();
    page.fixture.detectChanges();
    expect(page.store.calls).toEqual([]);
    expect(el(page).querySelector('.cloud-state app-error-state')).not.toBeNull();
  });

  it('a read that gives up keeps the stored layout', () => {
    vi.useFakeTimers();
    const page = mount();
    page.http.expectOne(urlOf('work'));
    vi.advanceTimersByTime(WAIT_GIVE_UP_MS + 1);
    expect(page.store.calls).toEqual([]);
  });

  it('a store that cannot be opened is no reason to draw nothing: the cloud is laid out without a stored layout', async () => {
    const page = mount();
    vi.spyOn(TestBed.inject(GraphCloudLayouts), 'store').mockRejectedValue(new Error('IndexedDB is blocked'));
    page.http.expectOne(urlOf('work')).flush(answer('work'));
    await settle();
    page.frames.run(0);
    page.fixture.detectChanges();
    expect(page.runs).toHaveLength(1);
    expect(el(page).querySelector('.cloud-state app-error-state')).toBeNull();
    expect(canvas(page).style.visibility).toBe('visible');
  });
});

describe('a name that is markup is text (finding 10)', () => {
  const hostile = (): GraphCloudAnswer => ({ ...answer('work'), names: NAMES.map((n, i) => (i === 1 ? HOSTILE : n)) });

  it('on the tab, in the label of the hovered dot and in the panel of the picked one, creates no element', async () => {
    const page = await loaded('work', undefined, undefined, undefined, hostile());
    const [x, y] = screenOf(1);
    canvas(page).dispatchEvent(new MouseEvent('pointermove', { clientX: x, clientY: y, bubbles: true }));
    page.frames.run(1);
    const labels = Array.from(el(page).querySelectorAll('.cloud-labels span')).map((s) => s.textContent);
    expect(labels).toContain(HOSTILE);
    click(page, x, y);
    page.frames.run(2);
    expect(el(page).querySelector('app-graph-record-panel .rec-name')?.textContent?.trim()).toBe(HOSTILE);
    expect(el(page).querySelectorAll('img')).toHaveLength(0);
  });
});

describe('the depth buttons are named (drive 3)', () => {
  it('each says its depth to a screen reader and keeps its digit', async () => {
    const page = await loaded();
    const [x, y] = screenOf(0);
    click(page, x, y);
    const buttons = Array.from(el(page).querySelectorAll<HTMLButtonElement>('.cloud-depth button'));
    expect(buttons.map((b) => b.textContent?.trim())).toEqual(['1', '2', '3']);
    expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual(['Depth 1', 'Depth 2', 'Depth 3']);
  });

  it.each(['en', 'de', 'pl'])('the name is worded in %s', (lang) => {
    const words = JSON.parse(readFileSync(`public/assets/i18n/${lang}.json`, 'utf8')) as Record<string, string>;
    expect(words['graph.cloud.depthButton']).toMatch(/\{\{depth\}\}/);
  });
});

describe('a narrow screen (drive 1 and 4)', () => {
  const PHONE_W = 390, PHONE_H = 844;

  it('Whole cloud returns to the first fit for the canvas it has, whatever the camera did meanwhile', async () => {
    reducedMotion();
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(PHONE_W);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(PHONE_H);
    const page = await loaded();
    const first = fitCamera(DEFAULT_CAMERA, FINAL, null, PHONE_W, PHONE_H);
    for (let k = 0; k < KEY_TURNS; k++) canvas(page).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    canvas(page).dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true }));
    page.frames.run(1);
    expect(camera(page).theta, 'the camera moved').not.toBeCloseTo(first.theta, 3);
    el(page).querySelector<HTMLButtonElement>('.cloud-whole')?.click();
    page.frames.run(2);
    for (const key of ['distance', 'theta', 'phi'] as const) expect(camera(page)[key], key).toBeCloseTo(first[key], 3);
    expect(camera(page).target[0]).toBeCloseTo(first.target[0], 3);
  });

  it('the stage takes the screen\'s height under the bar, and a pick scrolls the panel into view', async () => {
    const scroll = vi.fn();
    HTMLElement.prototype.scrollIntoView = scroll;
    try {
      const page = await loaded();
      expect(declaredText('.cloud-stage', 'max-width')).toContain('100dvh');
      const [x, y] = screenOf(0);
      click(page, x, y);
      expect(scroll).toHaveBeenCalled();
      expect(scroll.mock.contexts[0]).toBe(el(page).querySelector('app-graph-record-panel'));
    } finally {
      delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });
});

describe('on a phone the record panel is a bottom sheet, and the bar folds into one button (C3, Q-1080)', () => {
  const PHONE = 'max-width: 700px';
  const LANGS = ['en', 'de', 'pl'];
  const DEPTH_TWO = 2;
  const selection = (p: Page): Selection => priv<() => Selection>(p, 'selection')();
  const fold = (p: Page): HTMLButtonElement => el(p).querySelector('button.cloud-tools-toggle') as HTMLButtonElement;
  const tools = (p: Page): HTMLElement | null => el(p).querySelector('.cloud-tools');
  async function pickedPage(): Promise<Page> {
    reducedMotion();
    const page = await loaded();
    document.body.appendChild(el(page));
    const [x, y] = screenOf(0);
    click(page, x, y);
    page.frames.run(1);
    page.fixture.detectChanges();
    expect(panelOf(page), 'record 0 is picked').not.toBeNull();
    return page;
  }

  it('below 700 px a picked record makes the stage a 42 % row and the sheet the row below it; only the full-height state overlays the stage (mockup C)', async () => {
    const page = await pickedPage();
    // while a record is open the stage and the main box carry the state the rules below read
    expect(el(page).querySelector('.cloud-stage')?.classList.contains('record-open')).toBe(true);
    expect(el(page).querySelector('.cloud-main')?.classList.contains('record-open')).toBe(true);
    const main = declaredText('.cloud-main.record-open', PHONE);
    expect(main).toMatch(/flex-direction:\s*column/);
    expect(main, 'the rows share the height the stage had alone').toContain('100dvh');
    const stage = declaredText('.cloud-stage.record-open', PHONE);
    expect(stage).toMatch(/flex:\s*0 0 42%/);
    expect(stage).toMatch(/height:\s*auto/);
    const sheet = declaredText('.cloud-panel', PHONE);
    expect(sheet, 'the sheet is the row below the stage, not laid over it').toMatch(/position:\s*relative/);
    expect(sheet).toMatch(/flex:\s*1 1 0/);
    const full = declaredText('.cloud-panel.sheet-full', PHONE);
    expect(full).toMatch(/position:\s*absolute/);
    expect(full).toMatch(/top:\s*6%/);
    expect(full).toMatch(/bottom:\s*0/);
    expect(declaredText('.cloud-main', PHONE)).toMatch(/position:\s*relative/);
    el(page).remove();
    // with no record the stage keeps the whole height
    const none = await loaded();
    expect(el(none).querySelector('.cloud-stage')?.classList.contains('record-open')).toBe(false);
    const styles = Array.from(document.querySelectorAll('style')).map((s) => s.textContent ?? '').filter((t) => t.includes('.cloud-stage'));
    expect(styles.some((t) => t.includes('max-width: 720px')), 'the old 720 px breakpoint is gone').toBe(false);
  });

  it('the sheet holds the grip and both tabs; raised to full height and closed from there, the pick is cleared through the reducer', async () => {
    const page = await pickedPage();
    const sheet = panelOf(page) as HTMLElement;
    expect(sheet.classList.contains('cloud-panel')).toBe(true);
    expect(sheet.querySelectorAll('[role="tab"]')).toHaveLength(2);
    const grip = sheet.querySelector('button.rec-grip') as HTMLButtonElement;
    expect(grip, 'the sheet has a grip').not.toBeNull();
    grip.click();
    page.fixture.detectChanges();
    expect(sheet.classList.contains('sheet-full')).toBe(true);
    expect(grip.getAttribute('aria-expanded')).toBe('true');
    (sheet.querySelector('button.rec-close') as HTMLButtonElement).click();
    page.fixture.detectChanges();
    expect(selection(page).picked).toBe(NO_PICK);
    expect(panelOf(page)).toBeNull();
    expect(document.activeElement).toBe(canvas(page));
    el(page).remove();
  });

  it('the bar\'s controls fold into one button on a phone, shown there only, opening a region that holds depth, Pull forward and Whole cloud', async () => {
    const page = await pickedPage();
    expect(fold(page), 'one button folds the bar').not.toBeNull();
    expect(fold(page).getAttribute('aria-expanded')).toBe('false');
    const region = tools(page) as HTMLElement;
    expect(fold(page).getAttribute('aria-controls')).toBe(region.id);
    for (const sel of ['.cloud-depth', '.cloud-pull', '.cloud-whole']) expect(region.querySelector(sel), sel).not.toBeNull();
    fold(page).click();
    page.fixture.detectChanges();
    expect(fold(page).getAttribute('aria-expanded')).toBe('true');
    expect(region.classList.contains('open')).toBe(true);
    expect(declared('.cloud-tools-toggle')['display']).toBe('none');
    expect(declaredText('.cloud-tools-toggle', PHONE)).toMatch(/display:\s*inline-flex/);
    expect(declaredText('.cloud-tools', PHONE)).toMatch(/display:\s*none/);
    expect(declaredText('.cloud-tools.open', PHONE)).toMatch(/display:\s*flex/);
    el(page).remove();
  });

  it('the fold button is named by its text in en, de and pl', async () => {
    const page = await loaded();
    const key = fold(page)?.textContent?.trim() ?? '';
    expect(key, 'the button shows a translation key the test words leave untranslated').toMatch(/^graph\./);
    for (const lang of LANGS) {
      const words = JSON.parse(readFileSync(`public/assets/i18n/${lang}.json`, 'utf8')) as Record<string, string>;
      expect(words[key] ?? '', `${lang}: ${key}`).toMatch(/\p{L}/u);
    }
  });

  it('Escape closes the open fold and keeps the pick, the focus back on its button; a pick in it closes it', async () => {
    const page = await pickedPage();
    fold(page).click();
    page.fixture.detectChanges();
    const pull = tools(page)?.querySelector('.cloud-pull') as HTMLButtonElement;
    pull.focus();
    pull.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    page.fixture.detectChanges();
    expect(fold(page).getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(fold(page));
    expect(selection(page).picked, 'the Escape was the fold\'s, not the pick\'s').toBe(0);
    fold(page).click();
    page.fixture.detectChanges();
    expect(fold(page).getAttribute('aria-expanded')).toBe('true');
    button(page, '.cloud-depth button', String(DEPTH_TWO)).click();
    page.fixture.detectChanges();
    expect(priv<() => number>(page, 'depth')()).toBe(DEPTH_TWO);
    expect(fold(page).getAttribute('aria-expanded')).toBe('false');
    el(page).remove();
  });

  describe('touch (pointerType touch)', () => {
    const FINGER_A = 11, FINGER_B = 12, DRAG_PX = 60, SPREAD_PX = 200;
    const touch = (p: Page, type: string, id: number, x: number, y: number): void => {
      const ev = new MouseEvent(type, { clientX: x, clientY: y, bubbles: true, button: 0 });
      Object.defineProperty(ev, 'pointerId', { value: id });
      Object.defineProperty(ev, 'pointerType', { value: 'touch' });
      canvas(p).dispatchEvent(ev);
      p.fixture.detectChanges();
    };

    it('one finger dragged orbits the camera and picks nothing', async () => {
      const page = await loaded();
      const [x, y] = screenOf(0);
      touch(page, 'pointerdown', FINGER_A, x, y);
      touch(page, 'pointermove', FINGER_A, x + DRAG_PX, y);
      expect(camera(page).theta).not.toBeCloseTo(startCamera().theta, 3);
      // the finger is lifted over another dot (where the turned camera draws record 1): a drag does not pick the dot it ends on
      const [ux, uy] = screenOf(1, camera(page));
      touch(page, 'pointerup', FINGER_A, ux, uy);
      expect(Math.hypot(ux - x, uy - y), 'the finger ended well away from where it went down').toBeGreaterThan(CLICK_SLOP_PX);
      expect(selection(page).picked).toBe(NO_PICK);
      expect(panelOf(page)).toBeNull();
    });

    it('two fingers spread zoom in, and lifting them over the picked dot neither picks nor clears', async () => {
      const page = await pickedPage();
      const before = camera(page).distance;
      const [x, y] = screenOf(0, camera(page));
      touch(page, 'pointerdown', FINGER_A, x, y);
      touch(page, 'pointerdown', FINGER_B, x + SPREAD_PX, y);
      touch(page, 'pointermove', FINGER_B, x + SPREAD_PX + SPREAD_PX, y);
      expect(camera(page).distance).toBeLessThan(before);
      touch(page, 'pointerup', FINGER_B, x + SPREAD_PX + SPREAD_PX, y);
      touch(page, 'pointerup', FINGER_A, x, y);
      expect(selection(page).picked, 'the pick stays').toBe(0);
      expect(panelOf(page)).not.toBeNull();
      el(page).remove();
    });

    it('a pinch over an unpicked dot, lifted, picks nothing', async () => {
      const page = await loaded();
      const [x, y] = screenOf(0);
      touch(page, 'pointerdown', FINGER_A, x, y);
      touch(page, 'pointerdown', FINGER_B, x + SPREAD_PX, y);
      touch(page, 'pointermove', FINGER_B, x + SPREAD_PX - DRAG_PX, y);
      touch(page, 'pointerup', FINGER_A, x, y);
      touch(page, 'pointerup', FINGER_B, x + SPREAD_PX - DRAG_PX, y);
      expect(selection(page).picked).toBe(NO_PICK);
      expect(panelOf(page)).toBeNull();
    });
  });
});

describe('a saved edit reaches the cloud (finding 2)', () => {
  it('the label, the panel and the type of the picked record are the saved ones', async () => {
    reducedMotion();
    const page = await loaded();
    const [x, y] = screenOf(IDS.indexOf('a'));
    click(page, x, y);
    const panel = page.fixture.debugElement.query(By.directive(GraphRecordPanelComponent)).componentInstance as GraphRecordPanelComponent;
    panel.saved.emit({ id: 'a', name: 'Alpha, renamed', type: 'organisation' });
    page.frames.run(1);
    page.fixture.detectChanges();
    const labels = Array.from(el(page).querySelectorAll('.cloud-labels span')).map((s) => s.textContent);
    expect(labels).toContain('Alpha, renamed');
    expect(priv<{ names: string[] }>(page, 'cloud').names[IDS.indexOf('a')]).toBe('Alpha, renamed');
    expect(el(page).querySelector('app-graph-record-panel .rec-type')?.textContent?.trim()).toBe('organisation');
  });
});

describe('fix round 3 of bundle-440 (C3 and C4 reviews, the drive)', () => {
  const PHONE_WIDTH_QUERY = '(max-width: 700px)';
  const SHEET_SHARE = 0.42, PANEL_WIDTH = 380, DEPTH_TWO = 2, PHONE_W = 390, PHONE_H = 844;
  const selection = (p: Page): Selection => priv<() => Selection>(p, 'selection')();
  const fold = (p: Page): HTMLButtonElement => el(p).querySelector('button.cloud-tools-toggle') as HTMLButtonElement;
  /** A page on the document with record 0 picked (reduced motion, so the camera lands at once). */
  async function pickedPage(): Promise<Page> {
    reducedMotion();
    const page = await loaded();
    document.body.appendChild(el(page));
    const [x, y] = screenOf(0);
    click(page, x, y);
    page.frames.run(1);
    page.fixture.detectChanges();
    expect(panelOf(page), 'record 0 is picked').not.toBeNull();
    return page;
  }
  /** A ResizeObserver that keeps its callback, so a case says when the stage changed size. */
  const watchResizes = (): { fire: () => void } => {
    const seen: { cb: (() => void) | null } = { cb: null };
    vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { seen.cb = cb; } observe(): void { /* the case calls the callback */ } disconnect(): void { /* nothing held */ } });
    return { fire: () => { expect(seen.cb, 'the tab watches its stage').not.toBeNull(); seen.cb?.(); } };
  };

  describe('the stage under a sheet (items 1 and 13)', () => {
    it('frames the neighbourhood for the stage\'s 42 % row once the record opens, not for the full height the sheet would cover', async () => {
      reducedMotion();
      // a phone: portrait while the stage has its full height, landscape once it is the 42 % row, so the fit differs
      vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(PHONE_W);
      vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(PHONE_H);
      const watch = watchResizes();
      const page = await loaded();
      const first = fitCamera(DEFAULT_CAMERA, FINAL, null, PHONE_W, PHONE_H);
      const dots = projectDots(FINAL, SIZES, first, PHONE_W, PHONE_H);
      click(page, dots[0], dots[1]);
      page.frames.run(1);
      const full = fitCamera(first, FINAL, [0, 1, 2], PHONE_W, PHONE_H);
      expect(camera(page).distance, 'the pick flew to the fit for the full height, read before the stage shrank').toBeCloseTo(full.distance, 3);
      const shrunk = Math.round(PHONE_H * SHEET_SHARE);
      vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(shrunk);
      watch.fire();
      page.frames.run(2);
      const want = fitCamera(first, FINAL, [0, 1, 2], PHONE_W, shrunk);
      expect(want.distance, 'the two heights frame differently, or this case proves nothing').not.toBeCloseTo(full.distance, 1);
      expect(camera(page).distance).toBeCloseTo(want.distance, 3);
    });

    it('a camera the reader turned is not framed again by a resize, nor is the cloud after its pick is cleared', async () => {
      reducedMotion();
      const watch = watchResizes();
      const page = await loaded();
      const [x, y] = screenOf(0);
      click(page, x, y);
      page.frames.run(1);
      canvas(page).dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true }));
      const turned = camera(page).distance;
      vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(Math.round(H * SHEET_SHARE));
      watch.fire();
      page.frames.run(2);
      expect(camera(page).distance, 'the reader\'s zoom stays').toBeCloseTo(turned, 6);
      click(page, 2, 2);
      page.frames.run(3);
      const after = camera(page).distance;
      vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(H);
      watch.fire();
      page.frames.run(4);
      expect(camera(page).distance, 'a cleared pick leaves nothing to frame again').toBeCloseTo(after, 6);
    });
  });

  describe('the fold and the focus (items 2, 3, 14)', () => {
    const controls: ReadonlyArray<[string, (p: Page) => HTMLButtonElement]> = [
      ['a depth button', (p) => button(p, '.cloud-depth button', String(DEPTH_TWO))],
      ['Pull forward', (p) => button(p, '.cloud-pull')],
      ['Whole cloud', (p) => button(p, '.cloud-whole')],
    ];
    it.each(controls)('%s pressed in the open fold closes it and puts the focus on the fold\'s button, not on the page', async (_, control) => {
      const page = await pickedPage();
      fold(page).click();
      page.fixture.detectChanges();
      const target = control(page);
      target.focus();
      expect(document.activeElement).toBe(target);
      target.click();
      page.fixture.detectChanges();
      expect(fold(page).getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement, 'the focus is on the fold\'s button').toBe(fold(page));
      el(page).remove();
    });

    it('a control pressed while the bar is not folded keeps the focus it has (the fold\'s button is not shown there)', async () => {
      const page = await pickedPage();
      const pull = button(page, '.cloud-pull');
      pull.focus();
      pull.click();
      page.fixture.detectChanges();
      expect(document.activeElement).toBe(pull);
      el(page).remove();
    });

    it('an open fold is closed when the width widens past 700 px, so a later Escape is the pick\'s', async () => {
      const listeners: Array<(e: { matches: boolean }) => void> = [];
      vi.stubGlobal('matchMedia', (q: string) => ({
        matches: q.includes('reduce'),
        addEventListener: (_: string, fn: (e: { matches: boolean }) => void) => { if (q === PHONE_WIDTH_QUERY) listeners.push(fn); },
        removeEventListener: () => undefined,
      }));
      const page = await loaded();
      document.body.appendChild(el(page));
      const [x, y] = screenOf(0);
      click(page, x, y);
      fold(page).click();
      page.fixture.detectChanges();
      expect(fold(page).getAttribute('aria-expanded')).toBe('true');
      expect(listeners.length, 'the tab listens for the width crossing 700 px').toBeGreaterThan(0);
      for (const fn of listeners) fn({ matches: false });
      page.fixture.detectChanges();
      expect(fold(page).getAttribute('aria-expanded'), 'the fold shut as the width widened').toBe('false');
      fold(page).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      page.fixture.detectChanges();
      expect(selection(page).picked, 'the Escape reached the pick').toBe(NO_PICK);
      el(page).remove();
    });
  });

  describe('a lost WebGL context while Pull forward is capped (item 4)', () => {
    it('takes the capped note with the pick: Retry stands alone', async () => {
      reducedMotion();
      const page = await loaded('work', 'hub', undefined, onALine, star(PULL_MEMBER_CAP));
      el(page).querySelector<HTMLButtonElement>('.cloud-pull')?.click();
      page.fixture.detectChanges();
      expect(el(page).querySelector('.cloud-pull-capped'), 'the hub is past the cap').not.toBeNull();
      canvas(page).dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
      page.fixture.detectChanges();
      expect(el(page).querySelector('.cloud-state .retry-btn')).not.toBeNull();
      expect(el(page).querySelector('.cloud-pull-capped'), 'a note about a pick that is gone').toBeNull();
    });
  });

  describe('Retry keeps the keyboard on the tab (item 7, Q-209)', () => {
    const failWith = (p: Page): void => { p.http.expectOne(urlOf('work')).flush({ error: 'down' }, { status: SERVER_FAULT, statusText: 'Down' }); p.fixture.detectChanges(); };
    const active = (): HTMLElement | null => document.activeElement as HTMLElement | null;
    function failedPage(): Page {
      const page = mount();
      document.body.appendChild(el(page));
      failWith(page);
      return page;
    }
    const pressRetry = (p: Page): void => {
      const retry = el(p).querySelector<HTMLButtonElement>('.cloud-state .retry-btn') as HTMLButtonElement;
      retry.focus();
      expect(document.activeElement).toBe(retry);
      retry.click();
      p.fixture.detectChanges();
    };

    it('after a second failure the focus is on the new error\'s Retry', async () => {
      const page = failedPage();
      pressRetry(page);
      failWith(page);
      await vi.waitFor(() => {
        page.fixture.detectChanges();
        expect(active()?.classList.contains('retry-btn'), 'the Retry button of the new error').toBe(true);
      }, { timeout: 1500 });
      el(page).remove();
    });

    it('while it loads the focus is in the tab, not on the page body; after a success it is on the canvas', async () => {
      const page = failedPage();
      pressRetry(page);
      await vi.waitFor(() => {
        expect(active(), 'not the page body').not.toBe(document.body);
        expect(active()?.closest('.loading-overlay'), 'the loading box holds it').toBeTruthy();
      }, { timeout: 1500 });
      page.http.expectOne(urlOf('work')).flush(answer('work'));
      await settle();
      page.frames.run(0);
      await vi.waitFor(() => {
        page.fixture.detectChanges();
        expect(active(), 'the canvas the cloud is drawn in').toBe(canvas(page));
      }, { timeout: 1500 });
      el(page).remove();
    });

    it('a lost WebGL context\'s Retry hands the focus on the same way', async () => {
      const page = await loaded();
      document.body.appendChild(el(page));
      canvas(page).dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
      page.fixture.detectChanges();
      pressRetry(page);
      page.http.expectOne(urlOf('work')).flush(answer('work'));
      await settle();
      page.frames.run(0);
      await vi.waitFor(() => {
        page.fixture.detectChanges();
        expect(active()).toBe(canvas(page));
      }, { timeout: 1500 });
      el(page).remove();
    });
  });

  describe('a focus record set after the cloud is drawn (item 11)', () => {
    it('is picked at once: its record panel open, the depth 2 the table link opens at', async () => {
      reducedMotion();
      const page = await loaded();
      expect(selection(page).picked).toBe(NO_PICK);
      page.fixture.componentRef.setInput('focusEntityId', 'c');
      page.fixture.detectChanges();
      expect(selection(page).picked).toBe(IDS.indexOf('c'));
      expect(panelOf(page)).not.toBeNull();
      expect(priv<() => number>(page, 'depth')()).toBe(DEPTH_TWO);
    });
  });

  describe('the record panel is 380 px wide beside the stage (item 15, row C3)', () => {
    it('its flex basis in the tab\'s styles is 380 px', () => {
      const rule = /\.cloud-panel\s*\{[^}]*\}/.exec(GRAPH_CLOUD_STYLES)?.[0] ?? '';
      expect(rule).toMatch(new RegExp(`flex:\\s*0 0 ${PANEL_WIDTH}px`));
    });
  });

  describe('a press whose pointerup never comes (the lost pointer capture)', () => {
    const FINGER_A = 21, FINGER_B = 22, DRAG_PX = 60;
    const touch = (p: Page, type: string, id: number, x: number, y: number): void => {
      const ev = new MouseEvent(type, { clientX: x, clientY: y, bubbles: true, button: 0 });
      Object.defineProperty(ev, 'pointerId', { value: id });
      Object.defineProperty(ev, 'pointerType', { value: 'touch' });
      canvas(p).dispatchEvent(ev);
      p.fixture.detectChanges();
    };

    it('ends the press, so the next one finger is a drag that orbits, not the second pointer of a pinch', async () => {
      const page = await loaded();
      const [x, y] = screenOf(0);
      const first = camera(page);
      touch(page, 'pointerdown', FINGER_A, x, y);
      // the browser took the capture away (the tab was hidden under the finger): the pointerup goes elsewhere
      touch(page, 'lostpointercapture', FINGER_A, x, y);
      touch(page, 'pointerdown', FINGER_B, x, y);
      touch(page, 'pointermove', FINGER_B, x + DRAG_PX, y);
      expect(camera(page).theta, 'one finger orbits').not.toBeCloseTo(first.theta, 3);
      expect(camera(page).distance, 'and does not zoom').toBeCloseTo(first.distance, 6);
    });
  });
});
