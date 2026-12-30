/**
 * The Data model tab fills the window under the bar with no page scroll, and the scene refits when the window changes (D-96, Q-1053, row C2):
 * the tab takes the height from its top to the window's bottom, less whatever the page puts below it, and the scene frames every box inside its
 * own size with the fit margin, at 1280x900, 1600x1000 and 1100x700 and again after a resize.
 *
 * jsdom lays nothing out, so the window size, the tab's top, the page's height and the scene's size are stubbed as a browser would report them.
 */
import { TestBed, ComponentFixture } from '@angular/core/testing';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { NEVER, Subject, of, throwError, type Observable } from 'rxjs';
import { BrainApi } from '../../core/brain-api.service';
import type { ErModel, TypeStatsAnswer } from '../../core/er-model.types';
import { getTranslocoModule } from '../../testing/transloco-testing';
import { DataModelTabComponent } from './data-model-tab.component';
import { Scene3dComponent } from './data-model/scene-3d.component';
import { SCENE_MIN_HEIGHT } from './data-model/scene-3d.styles';
import { yflowsErModel } from './data-model/er-model.fixture';
import { BOX_W, FIT_MARGIN, HEAD_H, OPEN_MS, OPEN_ZOOM_MAX } from './data-model/look-defaults';
import { HALF } from './data-model/vec3';
import { installSceneGl, stubFrames, stubMotion } from './data-model/scene-test-harness';
import { VIEW_BAR_MIN_HEIGHT } from '../../shared/view-bar';
import { kindWordKey } from '../../core/graph-cloud/record-kinds';
import { kindId } from './data-model/er-scene-model';
import { provideRouter } from '@angular/router';
import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import type { SpaceMetaResponse } from '../../core/api.types';
import { BrainStore } from './brain-store.service';
import { PHONE_QUERY } from './data-model/phone';
import { heldRouteSteps } from './data-model/route-steps-harness';
import { ROUTE_STEPS } from './data-model/route-steps-token';

// The scene draws on a WebGL2 canvas (Q-1118): every case gets the fake context and the scene's test hook, which the readers below read.
beforeEach(() => installSceneGl());

/** The scene's test hook (scene-hook.ts): one item per drawn box and line, and the camera's. */
const BOX = '.scene-hook [data-box]', LINE = '.scene-hook [data-line]';
const boxesOf = (el: HTMLElement): HTMLElement[] => [...el.querySelectorAll<HTMLElement>(BOX)];
const linesOf = (el: HTMLElement): HTMLElement[] => [...el.querySelectorAll<HTMLElement>(LINE)];
/** A drawn box by its id, read from its dataset: a kind box's id holds a NUL, which a CSS attribute selector turns into another character. */
const boxOf = (el: HTMLElement, id: string): HTMLElement | undefined => boxesOf(el).find((c) => c.dataset['node'] === id);
const cameraOf = (el: HTMLElement): HTMLElement => el.querySelector<HTMLElement>('.scene-hook [data-camera]')!;
/** The whole camera as the scene reports it, to compare two moments. */
const camText = (el: HTMLElement): string => JSON.stringify({ ...cameraOf(el).dataset });
/** Where the pick answers a hook item, on its scene's canvas; fails by name when it is drawn nowhere on top. */
function canvasPoint(item: HTMLElement): { canvas: HTMLElement; x: number; y: number } {
  const x = item.dataset['atX'], y = item.dataset['atY'];
  if (x === undefined || y === undefined) throw new Error(`${item.dataset['node'] ?? item.dataset['pair']} is drawn nowhere the pick answers it: ${JSON.stringify({ ...item.dataset })}`);
  return { canvas: item.closest('app-scene-3d')!.querySelector<HTMLElement>('canvas')!, x: Number(x), y: Number(y) };
}
/** A reader's click on `target`: a drawn box or line is clicked on the canvas where the pick answers it, anything else as itself. */
function press(target: HTMLElement): void {
  if (target.dataset['box'] === undefined && target.dataset['line'] === undefined) { target.click(); return; }
  // a box drawn too faint to take the pointer (painter.ts BOX_PICK_OPACITY) is picked the other way a reader picks it: its item in the list
  if (target.dataset['box'] !== undefined && target.dataset['atX'] === undefined) {
    const label = target.dataset['label'] ?? '';
    const item = [...target.ownerDocument.querySelectorAll<HTMLElement>('app-data-model-sr-list li')]
      .find((li) => (li.textContent ?? '').trim().startsWith(label) && !/^[\w-]/.test((li.textContent ?? '').trim().slice(label.length)));
    if (!item) throw new Error(`${label} is drawn nowhere the pick answers it, and the list has no item for it`);
    item.querySelector<HTMLElement>('button')!.click();
    return;
  }
  const { canvas, x, y } = canvasPoint(target);
  canvas.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, buttons: 1, clientX: x, clientY: y }));
  canvas.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0, buttons: 0, clientX: x, clientY: y }));
}
/** The pointer comes to rest on a drawn box or line. */
function pointAt(target: HTMLElement): void {
  const { canvas, x, y } = canvasPoint(target);
  canvas.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, buttons: 0, clientX: x, clientY: y }));
}

/** Where the tab starts on the page (the app's header, the Brain's space chips and tab strip), and what the page puts below it, px. */
const TAB_TOP = 150, BELOW = 16;
/** The window's size, and the tab's own width where it is narrower than the window (the page's sidebar stands beside it); 0 is the window's. */
const layout = { w: 0, h: 0, tabW: 0 };
/** Where the tab's top stands now: the page's chrome above it can grow after the tab mounted, with no window resize. */
const place = { top: TAB_TOP };
/** The tab's host element (TestBed hosts a component in a div of its own, not in an element named by the selector). */
let tabEl: HTMLElement | null = null;
const undo: (() => void)[] = [];

function stub<T extends object>(target: T, key: string, get: () => unknown): void {
  const before = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { configurable: true, get });
  undo.push(() => (before ? Object.defineProperty(target, key, before) : delete (target as Record<string, unknown>)[key]));
}

/** A browser window of w x h: the tab's top is TAB_TOP; the scene is the tab's width and its height under the bar. */
function windowOf(w: number, h: number): void {
  layout.w = w; layout.h = h;
}

function installLayout(): void {
  place.top = TAB_TOP;
  layout.tabW = 0;
  stub(window, 'innerWidth', () => layout.w);
  stub(window, 'innerHeight', () => layout.h);
  const rect = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement): DOMRect {
    if (this === tabEl) {
      const height = parseFloat(this.style.height) || 0;
      const width = layout.tabW || layout.w;
      return { top: place.top, left: 0, width, height, bottom: place.top + height, right: width, x: 0, y: place.top, toJSON: () => ({}) } as DOMRect;
    }
    return rect.call(this);
  };
  undo.push(() => { HTMLElement.prototype.getBoundingClientRect = rect; });
  const tabHeight = (): number => (tabEl ? parseFloat(tabEl.style.height) || 0 : 0);
  // The page: everything above the tab, the tab, and what the page puts below it.
  // As a browser reports it: never less than the window's height, however short the content (a page shorter than the window does not scroll).
  stub(document.documentElement, 'scrollHeight', () => Math.max(layout.h, place.top + tabHeight() + BELOW));
  const bar = (): number => document.querySelector<HTMLElement>('.dm-bar') ? BAR_H : 0;
  stub(HTMLElement.prototype, 'clientWidth', function (this: HTMLElement) { return this.classList?.contains('scene') ? layout.w : 0; } as never);
  stub(HTMLElement.prototype, 'clientHeight', function (this: HTMLElement) { return this.classList?.contains('scene') ? Math.max(0, tabHeight() - bar()) : 0; } as never);
}

/** The API the tab reads: the model, and type statistics that never answer unless a case says otherwise. */
type TabApi = Pick<BrainApi, 'getErModel' | 'getEntityTypeStats'>;

/**
 * What the Brain page gives the tab: the shell's store (its `spaceMeta`, Q-1058), the router (the details panel's count link) and an HTTP backend
 * the spec holds, so a request the tab sends past the stubbed API shows. `before` runs once the injector stands, before the tab is made.
 */
const PAGE_PROVIDERS = [BrainStore, provideRouter([]), provideHttpClient(), provideHttpClientTesting()];

function mount(
  model: ErModel = yflowsErModel(), api: Partial<TabApi> = {}, before?: () => void, words: Record<string, string> = {},
): ComponentFixture<DataModelTabComponent> {
  const useValue: TabApi = { getErModel: () => of(model), getEntityTypeStats: () => NEVER, ...api };
  TestBed.configureTestingModule({
    imports: [DataModelTabComponent, getTranslocoModule({ translation: { en: words } })],
    providers: [{ provide: BrainApi, useValue }, ...PAGE_PROVIDERS],
  });
  before?.();
  const fixture = TestBed.createComponent(DataModelTabComponent);
  fixture.componentRef.setInput('spaceId', 'y-flows');
  tabEl = fixture.nativeElement as HTMLElement;
  // What the page puts below the tab: its container's bottom padding.
  const page = document.createElement('main');
  page.style.paddingBottom = `${BELOW}px`;
  // the page's content area scrolls (the shell's main), not the window
  page.style.overflowY = 'auto';
  page.appendChild(tabEl);
  document.body.appendChild(page);
  fixture.detectChanges();
  fixture.detectChanges();
  fixture.detectChanges();
  return fixture;
}

/** Half a pixel of rounding in a written position; the zoom as written (4 digits) is at its bound within this; a framed cloud spans this share of the room. */
const ROUNDING = 0.5, ZOOM_SLACK = 1e-3, FILLS = 0.97;
/** The windows the tab is checked in (width, height), the larger and smaller of them for the resize, and the bar's height the scene stub leaves. */
const WINDOWS = [[1280, 900], [1600, 1000], [1100, 700]] as const;
const WIDE = WINDOWS[1], NARROW = WINDOWS[2];
/** jsdom lays nothing out: the scene stub leaves the shared view bar its least height, the bar's own constant. */
const BAR_H = VIEW_BAR_MIN_HEIGHT;

/** Every drawn box lies inside the scene, with the fit margin on each side (half a pixel of rounding allowed). */
function expectFramed(el: HTMLElement, w: number, h: number): void {
  const boxes = boxesOf(el);
  expect(boxes.length, 'no box is drawn').toBeGreaterThan(0);
  const n = (b: HTMLElement, k: string): number => Number(b.dataset[k]);
  const left = Math.min(...boxes.map((b) => n(b, 'sx') - n(b, 'w') / 2)), right = Math.max(...boxes.map((b) => n(b, 'sx') + n(b, 'w') / 2));
  const top = Math.min(...boxes.map((b) => n(b, 'sy') - n(b, 'h') / 2)), bottom = Math.max(...boxes.map((b) => n(b, 'sy') + n(b, 'h') / 2));
  expect(left, 'a box sticks out on the left').toBeGreaterThanOrEqual(FIT_MARGIN - ROUNDING);
  expect(right, 'a box sticks out on the right').toBeLessThanOrEqual(w - FIT_MARGIN + ROUNDING);
  expect(top, 'a box sticks out at the top').toBeGreaterThanOrEqual(FIT_MARGIN - ROUNDING);
  expect(bottom, 'a box sticks out at the bottom').toBeLessThanOrEqual(h - FIT_MARGIN + ROUNDING);
  // fills: the boxes span the scene on one axis up to the margins, unless the zoom stopped at its upper bound
  const spanX = (right - left) / (w - 2 * FIT_MARGIN), spanY = (bottom - top) / (h - 2 * FIT_MARGIN);
  const zoom = Number(cameraOf(el).dataset['zoom']);
  if (zoom < OPEN_ZOOM_MAX - ZOOM_SLACK) expect(Math.max(spanX, spanY), 'the boxes do not fill the scene').toBeGreaterThan(FILLS);
}

describe('the Data model tab fills the window (C2)', () => {
  beforeEach(() => { TestBed.resetTestingModule(); installLayout(); });
  afterEach(() => { while (undo.length) undo.pop()!(); tabEl?.parentElement?.remove(); tabEl = null; });

  for (const [w, h] of WINDOWS) {
    it(`at ${w}x${h} the tab reaches the window's bottom with no page scroll, and the scene frames every box`, () => {
      windowOf(w, h);
      const fixture = mount();
      const el = fixture.nativeElement as HTMLElement;
      expect(parseFloat(el.style.height), 'the tab does not end at the window bottom').toBe(h - TAB_TOP - BELOW);
      expect(document.documentElement.scrollHeight, 'the page scrolls').toBeLessThanOrEqual(h);
      expectFramed(el, w, h - TAB_TOP - BELOW - BAR_H);
    });
  }

  it('D2-1: at 1100x700 with the tab starting where the bench page has it (382 px) the tab ends at the window\'s bottom, so the page does not scroll', () => {
    // drive 2 (f4212f1fd): about 290 px were free, and the tab took the 320 px floor, so `main` overflowed by 30 px
    windowOf(...NARROW);
    place.top = 382;
    const el = mount().nativeElement as HTMLElement;
    expect(parseFloat(el.style.height), 'the tab is taller than the room under it').toBe(NARROW[1] - 382 - BELOW);
    expect(document.documentElement.scrollHeight, 'the page scrolls').toBeLessThanOrEqual(NARROW[1]);
  });

  it('D2-1: the least height of the tab is what its content needs (the bar and the scene\'s own minimum), never more: a floor above it is a page that scrolls for nothing', () => {
    windowOf(1100, 400);
    const el = mount().nativeElement as HTMLElement;
    expect(parseFloat(el.style.height), 'a window too short for the scene gave a tab of another height than its content\'s least').toBe(BAR_H + SCENE_MIN_HEIGHT);
  });

  it('refits on resize: a smaller window gives a shorter tab and the boxes framed again', () => {
    windowOf(...WIDE);
    const fixture = mount();
    const el = fixture.nativeElement as HTMLElement;
    const before = camText(el);
    const frames = stubFrames();
    undo.push(frames.undo);
    windowOf(...NARROW);
    window.dispatchEvent(new Event('resize'));
    window.dispatchEvent(new Event('resize'));
    fixture.detectChanges();
    expect(camText(el), 'the scene measured on the resize event, not at the next frame').toBe(before);
    frames.flush();
    fixture.detectChanges();
    fixture.detectChanges();
    const [w, h] = NARROW;
    expect(parseFloat(el.style.height)).toBe(h - TAB_TOP - BELOW);
    expect(camText(el), 'the camera did not refit').not.toBe(before);
    expectFramed(el, w, h - TAB_TOP - BELOW - BAR_H);
  });
});

/**
 * The layout observers the page would run, held by the spec: each has its callback and what it watches, and `resized()` fires every live one.
 * The tab and its scene both make one; the spec reads which elements are watched and whether they are let go.
 */
const observers: { cb: () => void; targets: Set<Element>; live: boolean }[] = [];
function stubResizeObserver(): void {
  const g = globalThis as unknown as Record<string, unknown>, before = g['ResizeObserver'];
  observers.length = 0;
  g['ResizeObserver'] = class {
    private readonly o: { cb: () => void; targets: Set<Element>; live: boolean };
    constructor(cb: () => void) { this.o = { cb, targets: new Set(), live: true }; observers.push(this.o); }
    observe(el: Element): void { this.o.targets.add(el); }
    unobserve(el: Element): void { this.o.targets.delete(el); }
    disconnect(): void { this.o.live = false; this.o.targets.clear(); }
  };
  undo.push(() => { if (before === undefined) delete g['ResizeObserver']; else g['ResizeObserver'] = before; });
}
const resized = (): void => observers.filter((o) => o.live).forEach((o) => o.cb());
const watched = (): Set<Element> => new Set(observers.filter((o) => o.live).flatMap((o) => [...o.targets]));
/** Run every animation frame asked for, and those that run asked for (the tab measures, then the scene does). */
const FRAME_ROUNDS = 3;
const settleFrames = (frames: { flush: () => number }): void => { for (let i = 0; i < FRAME_ROUNDS; i++) frames.flush(); };

/** A scene shorter than this is no scene: the tab leaves it at least this, and the page scrolls to it below that, px. */
const MIN_SCENE = 200;
/** The page's chrome grew by this after the tab mounted, px. */
const CHROME_GREW = 150;

describe('the Data model tab measures its own top from layout, not from the window (D-96, Q-1052)', () => {
  beforeEach(() => { TestBed.resetTestingModule(); installLayout(); stubResizeObserver(); });
  afterEach(() => { while (undo.length) undo.pop()!(); tabEl?.parentElement?.remove(); tabEl = null; });

  it('the tab\'s top moves after mount with no window resize: when the layout observer fires, the height follows and the scene frames in it', () => {
    windowOf(...WIDE);
    const frames = stubFrames();
    undo.push(frames.undo);
    const fixture = mount();
    const el = fixture.nativeElement as HTMLElement;
    settleFrames(frames);
    const [w, h] = WIDE;
    expect(parseFloat(el.style.height), 'the tab did not fit its first top').toBe(h - TAB_TOP - BELOW);
    place.top = TAB_TOP + CHROME_GREW;
    resized();
    settleFrames(frames);
    fixture.detectChanges();
    expect(parseFloat(el.style.height), 'the tab kept the height of its old top').toBe(h - place.top - BELOW);
    expectFramed(el, w, h - place.top - BELOW - BAR_H);
  });

  it('the first frame after the tab is drawn measures its top again: what the page settled after the tab mounted is not missed', () => {
    windowOf(...WIDE);
    const frames = stubFrames();
    undo.push(frames.undo);
    const fixture = mount();
    const el = fixture.nativeElement as HTMLElement;
    place.top = TAB_TOP + CHROME_GREW;
    settleFrames(frames);
    fixture.detectChanges();
    expect(parseFloat(el.style.height), 'the tab never read its top after it was drawn').toBe(WIDE[1] - place.top - BELOW);
  });

  it('a burst of layout changes is one measure at the next frame', () => {
    windowOf(...WIDE);
    const frames = stubFrames();
    undo.push(frames.undo);
    const fixture = mount();
    settleFrames(frames);
    let reads = 0;
    const rect = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement): DOMRect { if (this === tabEl) reads++; return rect.call(this); };
    undo.push(() => { HTMLElement.prototype.getBoundingClientRect = rect; });
    place.top = TAB_TOP + CHROME_GREW;
    for (let i = 0; i < FRAME_ROUNDS; i++) resized();
    expect(reads, 'the tab measured before the frame').toBe(0);
    frames.flush();
    fixture.detectChanges();
    expect(reads, 'a burst of layout changes was not one measure').toBe(1);
  });

  it('watches the tab and the page\'s scroll container, and lets them go when the tab goes', () => {
    windowOf(...WIDE);
    const fixture = mount();
    const el = fixture.nativeElement as HTMLElement;
    expect(watched().has(el), 'the tab does not watch itself').toBe(true);
    expect(watched().has(el.parentElement!), 'the tab does not watch the page\'s scroll container').toBe(true);
    fixture.destroy();
    expect(watched().size, 'an observer outlives the tab').toBe(0);
  });

  it('the scene keeps a minimum height of its own, so a crowded page scrolls to it instead of squashing it', () => {
    windowOf(...WIDE);
    const el = mount().nativeElement as HTMLElement;
    for (const target of [el.querySelector<HTMLElement>('app-scene-3d')!, el.querySelector<HTMLElement>('.scene')!]) {
      expect(Number.parseFloat(getComputedStyle(target).minHeight || '0'), `${target.className || target.tagName} has no minimum height`).toBeGreaterThanOrEqual(MIN_SCENE);
    }
  });
});

/** Key presses that turn the camera well away from the opening view, and wheel notches that fly it into the cloud. */
const TURNS = 9, NOTCH = -100, NOTCHES = 3;

describe('the Data model tab\'s camera buttons (C3)', () => {
  beforeEach(() => {
    TestBed.resetTestingModule(); installLayout();
    const w = window as unknown as Record<string, unknown>, before = w['matchMedia'];
    w['matchMedia'] = (q: string) => ({ matches: q.includes('reduce'), media: q, addEventListener: () => undefined, removeEventListener: () => undefined });
    undo.push(() => { if (before === undefined) delete w['matchMedia']; else w['matchMedia'] = before; });
  });
  afterEach(() => { while (undo.length) undo.pop()!(); tabEl?.parentElement?.remove(); tabEl = null; });

  function moveAway(el: HTMLElement): void {
    for (let i = 0; i < TURNS; i++) document.body.dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true }));
    for (let i = 0; i < NOTCHES; i++) el.querySelector('.scene')!.dispatchEvent(new WheelEvent('wheel', { deltaY: NOTCH, bubbles: true, cancelable: true }));
  }
  // bundle-441 (design 4.7): Reset view and Zoom to fit are the shared pill, whose host carries the class and renders the button
  const button = (el: HTMLElement, cls: string): HTMLButtonElement => el.querySelector<HTMLButtonElement>(`.dm-bar .${cls} button`)!;

  it('Reset view brings back the opening view', () => {
    windowOf(...WIDE);
    const fixture = mount();
    const el = fixture.nativeElement as HTMLElement;
    const opening = camText(el);
    moveAway(el);
    fixture.detectChanges();
    expect(camText(el), 'the camera did not move').not.toBe(opening);
    expect(button(el, 'dm-reset'), 'the bar has no Reset view').not.toBeNull();
    button(el, 'dm-reset').click();
    fixture.detectChanges();
    expect(camText(el), 'Reset view did not bring back the opening view').toBe(opening);
  });

  it('Zoom to fit frames the drawn boxes with the fit margin from where the camera is turned', () => {
    windowOf(...WIDE);
    const fixture = mount();
    const el = fixture.nativeElement as HTMLElement;
    moveAway(el);
    fixture.detectChanges();
    const turned = cameraOf(el).dataset['turn'];
    expect(button(el, 'dm-fit'), 'the bar has no Zoom to fit').not.toBeNull();
    button(el, 'dm-fit').click();
    fixture.detectChanges();
    expect(cameraOf(el).dataset['turn'], 'Zoom to fit turned the camera').toBe(turned);
    const [w, h] = WIDE;
    expectFramed(el, w, h - TAB_TOP - BELOW - BAR_H);
  });
});

/** A model of one type with `count` records, named for the space it answers. */
const modelOf = (spaceId: string, type: string, count: number): ErModel => ({
  spaceId, entityTypes: [{ type, count, declared: true, properties: [], linkedFrom: { facts: 0, chrono: 0, files: 0 } }],
  relationships: [], danglingEdges: 0, truncated: null, totals: { entities: count, edges: 0 },
});

describe('the Data model tab reads its space (the D-96 review)', () => {
  beforeEach(() => { TestBed.resetTestingModule(); localStorage.removeItem('ythril.help'); });
  afterEach(() => { while (undo.length) undo.pop()!(); localStorage.removeItem('ythril.help'); tabEl?.remove(); tabEl = null; });

  /** The tab on space `a`, each read answered by the spec when it likes: `reads` holds one subject per call, in order, with the space it asked. */
  function mountReading(): { fixture: ComponentFixture<DataModelTabComponent>; el: HTMLElement; reads: { id: string; answer: Subject<ErModel> }[]; show: (id: string) => void } {
    const reads: { id: string; answer: Subject<ErModel> }[] = [];
    TestBed.configureTestingModule({
      imports: [DataModelTabComponent, getTranslocoModule()],
      providers: [{ provide: BrainApi, useValue: { getErModel: (id: string): Observable<ErModel> => { const answer = new Subject<ErModel>(); reads.push({ id, answer }); return answer; }, getEntityTypeStats: () => NEVER } }, ...PAGE_PROVIDERS],
    });
    const fixture = TestBed.createComponent(DataModelTabComponent);
    fixture.componentRef.setInput('spaceId', 'a');
    const el = fixture.nativeElement as HTMLElement;
    tabEl = el;
    document.body.appendChild(el);
    const settle = (): void => { fixture.detectChanges(); fixture.detectChanges(); fixture.detectChanges(); };
    settle();
    return { fixture, el, reads, show: (id) => { fixture.componentRef.setInput('spaceId', id); settle(); } };
  }
  const typesDrawn = (el: HTMLElement): string[] => boxesOf(el).map((c) => c.dataset['type'] ?? '');

  it('a slow answer for the space left is not shown under the space switched to', () => {
    const { fixture, el, reads, show } = mountReading();
    show('b');
    expect(reads.map((r) => r.id)).toEqual(['a', 'b']);
    reads[1]!.answer.next(modelOf('b', 'OnlyB', 3));
    fixture.detectChanges();
    reads[0]!.answer.next(modelOf('a', 'OnlyA', 2));
    fixture.detectChanges();
    expect(typesDrawn(el), "space a's model landed after b's").toEqual(['OnlyB']);
  });

  it('while the read is pending the area says it is loading', () => {
    const { fixture, el, reads } = mountReading();
    const state = el.querySelector<HTMLElement>('.dm-state.loading');
    expect(state, 'the area is blank while the model is read').not.toBeNull();
    expect(state!.getAttribute('role')).toBe('status');
    expect(state!.textContent).toContain('common.loading');
    reads[0]!.answer.next(modelOf('a', 'OnlyA', 2));
    fixture.detectChanges();
    expect(el.querySelector('.dm-state.loading'), 'the loading line stays after the answer').toBeNull();
  });

  it('a failed read shows its reason and a Retry that reads again', () => {
    const { fixture, el, reads } = mountReading();
    reads[0]!.answer.error(new Error('disk full'));
    fixture.detectChanges();
    const alert = el.querySelector<HTMLElement>('[role="alert"]');
    expect(alert, 'no failure is shown').not.toBeNull();
    expect(alert!.textContent).toContain('brain.dataModel.loadFailed');
    expect(alert!.textContent, 'the reason is not under the failure text').toContain('disk full');
    const retry = [...alert!.querySelectorAll('button')].find((b) => b.textContent?.includes('common.retry'));
    expect(retry, 'no Retry button').toBeDefined();
    retry!.click();
    fixture.detectChanges();
    expect(reads.map((r) => r.id), 'Retry did not read again').toEqual(['a', 'a']);
    expect(el.querySelector('[role="alert"]'), 'the failure stays while the new read is pending').toBeNull();
    reads[1]!.answer.next(modelOf('a', 'OnlyA', 2));
    fixture.detectChanges();
    expect(typesDrawn(el)).toEqual(['OnlyA']);
  });

  /** The description of a space as the page's store holds it: one type, with what its schema says of it, or none; `rest` is what else it holds. */
  const described = (spaceId: string, type: string | null, rest: Partial<SpaceMetaResponse> = {}): SpaceMetaResponse =>
    ({ spaceId, typeSchemas: { entity: type === null ? {} : { [type]: {} } }, ...rest }) as SpaceMetaResponse;
  /** The page's store takes a new description, as it does when the space was saved in its settings. */
  const nowDescribed = (fixture: ComponentFixture<DataModelTabComponent>, meta: SpaceMetaResponse): void => { TestBed.inject(BrainStore).spaceMeta.set(meta); fixture.detectChanges(); };
  const undeclared = (type: string): ErModel => { const m = modelOf('a', type, 2); return { ...m, entityTypes: m.entityTypes.map((t) => ({ ...t, declared: false })) }; };
  /** The model of `OnlyA` with a second type, `New`, which stands on the shelf when it has no records. */
  const withNew = (records = 1): ErModel => { const m = modelOf('a', 'OnlyA', 2); return { ...m, entityTypes: [...m.entityTypes, ...modelOf('a', 'New', records).entityTypes] }; };

  it('a save that changes the types reads the model again: the old one stands until the new one is there, and the selection stays, brought forward beside a box the old one did not hold', () => {
    const { fixture, el, reads } = mountReading(), sayNoSchema = (): number => [...el.querySelectorAll('.dm-right .dp-note')].filter((p) => p.textContent!.includes('stats.noSchema')).length;
    nowDescribed(fixture, described('a', null));
    reads[0]!.answer.next(undeclared('OnlyA'));
    fixture.detectChanges();
    press(boxOf(el, 'OnlyA')!);
    fixture.detectChanges();
    expect(sayNoSchema(), 'premise: the type is selected, and has no schema').toBe(1);
    nowDescribed(fixture, described('a', 'OnlyA'));
    expect(reads.map((r) => r.id), 'the model was not read again').toEqual(['a', 'a']);
    expect([typesDrawn(el), el.querySelector('.dm-state.loading')], 'the model went while the new one is read').toEqual([['OnlyA'], null]);
    reads[1]!.answer.next(withNew());
    fixture.detectChanges();
    fixture.detectChanges();
    expect([sayNoSchema(), el.querySelectorAll('.dm-right app-details-panel').length], 'the selected type\'s details still say the old schema, or went').toEqual([0, 1]);
    expect(typesDrawn(el).sort()).toEqual(['New', 'OnlyA']);
    expect(boxOf(el, 'OnlyA')!.dataset['sel'], 'the selection was lost').toBe('1');
  });

  it('with motion on, a model read again once the boxes of a pick have moved has a scene of its own: a box the old one did not hold stands in it at once', async () => {
    undo.push(stubMotion(false), () => vi.useRealTimers());
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'Date'] });
    const { fixture, el, reads } = mountReading();
    const moveEnds = async (): Promise<void> => { await vi.advanceTimersByTimeAsync(2 * OPEN_MS); fixture.detectChanges(); };
    nowDescribed(fixture, described('a', null));
    reads[0]!.answer.next(modelOf('a', 'OnlyA', 2));
    fixture.detectChanges();
    await moveEnds();
    const before = camText(el);
    press(boxOf(el, 'OnlyA')!);
    fixture.detectChanges();
    expect(camText(el), 'premise: motion is on, so the pick has moved nothing yet').toBe(before);
    await moveEnds();
    expect(camText(el), 'premise: the pick has moved the scene').not.toBe(before);
    nowDescribed(fixture, described('a', 'New'));
    reads[1]!.answer.next(withNew());
    fixture.detectChanges();
    fixture.detectChanges();
    expect(typesDrawn(el).sort()).toEqual(['New', 'OnlyA']);
    expect(boxOf(el, 'OnlyA')!.dataset['sel'], 'the selection was lost').toBe('1');
  });

  it('a save after which the selected type is gone, its records under another name, leaves the selection: its panel closes, and the focus stays in the tab', () => {
    const { fixture, el, reads } = mountReading();
    nowDescribed(fixture, described('a', 'OnlyA'));
    reads[0]!.answer.next(modelOf('a', 'OnlyA', 2));
    fixture.detectChanges();
    press(boxOf(el, 'OnlyA')!);
    fixture.detectChanges();
    el.querySelector<HTMLElement>('.dm-right a.dp-count')!.focus();
    expect(document.activeElement?.className, 'premise: the focus stands in the details').toContain('dp-count');
    nowDescribed(fixture, described('a', 'Renamed'));
    reads[1]!.answer.next(modelOf('a', 'Renamed', 2));
    fixture.detectChanges();
    fixture.detectChanges();
    expect(typesDrawn(el)).toEqual(['Renamed']);
    expect(el.querySelector('.dm-right'), 'the details of a type that is gone still stand').toBeNull();
    expect(el.contains(document.activeElement), 'the focus went with the panel').toBe(true);
  });

  it('a save that changes nothing the model shows leaves the scene as it stands, with its camera and its open shelf', () => {
    const { fixture, el, reads } = mountReading();
    nowDescribed(fixture, described('a', 'OnlyA'));
    reads[0]!.answer.next(withNew(0));
    fixture.detectChanges();
    el.querySelector<HTMLElement>('.shelf-toggle')!.click();
    fixture.detectChanges();
    const scene = el.querySelector('app-scene-3d');
    expect([scene === null, el.querySelector('.shelf-toggle')!.getAttribute('aria-expanded')], 'premise: the scene stands, its shelf open').toEqual([false, 'true']);
    nowDescribed(fixture, described('a', 'Another'));
    reads[1]!.answer.next(withNew(0));
    fixture.detectChanges();
    expect(el.querySelector('app-scene-3d') === scene, 'the same model has a scene of its own').toBe(true);
    expect(el.querySelector('.shelf-toggle')!.getAttribute('aria-expanded')).toBe('true');
  });

  it('a description that leaves the types as they are reads no model again, nor does the first one of a space', () => {
    const { fixture, reads, show } = mountReading();
    nowDescribed(fixture, described('a', 'OnlyA'));
    nowDescribed(fixture, described('a', 'OnlyA', { validationMode: 'strict' }));
    expect(reads.map((r) => r.id)).toEqual(['a']);
    show('b');
    nowDescribed(fixture, described('b', 'OnlyB'));
    expect(reads.map((r) => r.id)).toEqual(['a', 'b']);
  });

  it('a model read again that fails leaves the one that is shown; with none shown yet the failure is said', () => {
    const { fixture, el, reads } = mountReading();
    nowDescribed(fixture, described('a', null));
    nowDescribed(fixture, described('a', 'OnlyA'));
    expect(reads.map((r) => r.answer.observed), 'the answer from before the save can still land').toEqual([false, true]);
    reads[1]!.answer.error(new Error('down'));
    fixture.detectChanges();
    expect(el.querySelectorAll('[role="alert"]').length, 'nothing is shown, and no word says why').toBe(1);
    nowDescribed(fixture, described('a', 'Another'));
    reads[2]!.answer.next(modelOf('a', 'OnlyA', 2));
    fixture.detectChanges();
    nowDescribed(fixture, described('a', 'OnlyA'));
    reads[3]!.answer.error(new Error('down'));
    fixture.detectChanges();
    expect([typesDrawn(el), el.querySelectorAll('[role="alert"]').length]).toEqual([['OnlyA'], 0]);
  });

  it('lets the read go when the tab goes', () => {
    const { fixture, reads } = mountReading();
    expect(reads[0]!.answer.observed, 'the read is not pending').toBe(true);
    fixture.destroy();
    expect(reads[0]!.answer.observed, 'the read outlives the tab').toBe(false);
  });

  it('a space with no types says so and offers no camera buttons', () => {
    const { fixture, el, reads } = mountReading();
    reads[0]!.answer.next({ ...modelOf('a', 'x', 0), entityTypes: [] });
    fixture.detectChanges();
    expect(el.querySelector('.dm-state')!.textContent).toContain('brain.dataModel.empty');
    expect(el.querySelector('.dm-tools'), 'Reset view and Zoom to fit are offered with nothing to frame').toBeNull();
  });

  it('a model with relationships and no types shows the empty text and no camera buttons: the scene is not mounted, so there is nothing to frame', () => {
    const { fixture, el, reads } = mountReading();
    reads[0]!.answer.next({ ...modelOf('a', 'x', 0), entityTypes: [], relationships: [{ from: 'A', to: 'B', label: 'knows', count: 2 }] });
    fixture.detectChanges();
    expect(el.querySelector('app-scene-3d'), 'the scene is mounted over a model with no types').toBeNull();
    expect(el.querySelector('.dm-state')!.textContent).toContain('brain.dataModel.empty');
    expect(el.querySelector('.dm-tools'), 'Reset view and Zoom to fit are offered over the empty text').toBeNull();
  });

  it('when every type sits on the shelf nothing is drawn: no camera buttons and a camera with numbers in it', () => {
    const { fixture, el, reads } = mountReading();
    reads[0]!.answer.next(modelOf('a', 'Idle', 0));
    fixture.detectChanges();
    fixture.detectChanges();
    expect(typesDrawn(el)).toEqual([]);
    el.querySelector<HTMLButtonElement>('.shelf-toggle')!.click();
    fixture.detectChanges();
    expect(el.querySelector('.shelf-chip'), 'the type is not on the shelf').not.toBeNull();
    expect(el.querySelector('.dm-tools'), 'Reset view and Zoom to fit are offered with nothing drawn').toBeNull();
    expect(camText(el), 'the camera has no number').not.toMatch(/NaN|null/);
    expect(cameraOf(el).dataset['px'] ?? '', 'the pan has no number').not.toMatch(/NaN/);
  });

  it("the \"?\" is the shared help toggle: it starts as the reader's help setting says", () => {
    localStorage.setItem('ythril.help', 'shown');
    const { el } = mountReading();
    const toggle = el.querySelector<HTMLElement>('app-help-toggle button[aria-expanded]');
    expect(toggle, 'the bar does not use app-help-toggle').not.toBeNull();
    expect(toggle!.getAttribute('aria-expanded'), 'the reader asked for help open and the tab ignored it').toBe('true');
    expect(el.querySelector<HTMLElement>('#' + toggle!.getAttribute('aria-controls'))!.hidden).toBe(false);
  });

  it('the camera keys answer while focus is on Reset view or Zoom to fit, not only on the body', () => {
    const { fixture, el, reads } = mountReading();
    reads[0]!.answer.next(modelOf('a', 'OnlyA', 2));
    fixture.detectChanges();
    fixture.detectChanges();
    const turn = (): number => Number(cameraOf(el).dataset['turn']);
    const reset = el.querySelector<HTMLButtonElement>('.dm-reset button')!;
    reset.focus();
    expect(document.activeElement).toBe(reset);
    const before = turn();
    reset.dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true }));
    fixture.detectChanges();
    expect(turn(), 'the key did nothing with focus on Reset view').not.toBe(before);
  });
});

/**
 * The bar's category switches and search (bundle-431, Q-1056; design 1, 8.1, 8.4, 8.5, 10.1, 10.2), driven through the tab on the y-flows model:
 * Memories link to Phase and Gate, Files to Flow, Chrono to nothing (its box is on the shelf); "item" names Work-Item, Check-Item and Plan-Item.
 *
 * Each case is a clause of the design:
 * - a switch hides its kind's boxes and lines, leaves every other box where it was, and leaves a selection it hides;
 * - Ctrl+F (Cmd+F) and "/" put the focus in the search;
 * - the arrows step through the hits and wrap, Enter selects the current one, Escape in the search clears it and keeps the selection;
 * - a regex the guard refuses is said under the field;
 * - Reset view switches every kind back on, clears the search and leaves the selection;
 * - Reset view is offered while the whole model draws a box, Zoom to fit while the shown model does;
 * - the query runs 120 ms after the last keystroke.
 *
 * The scene's hook marks the hits `data-hit`, the current one also `data-hit-current`, and the selection `data-sel`.
 */
describe('the Data model bar\'s switches and search (Q-1056)', () => {
  /** The search runs this long after the last keystroke (design 10.2). */
  const QUERY_WAIT_MS = 120;
  const ITEMS = ['Work-Item', 'Check-Item', 'Plan-Item'];
  const FILES = kindId('files');
  /** Each switch's word, in RECORD_KINDS order: Types for the entity kind (design 8.2), the kind's own word for the others. */
  const WORDS = { entity: 'brain.dataModel.category.types', fact: kindWordKey('fact'), chrono: kindWordKey('chrono'), file: kindWordKey('file') } as const;

  beforeEach(() => {
    TestBed.resetTestingModule(); installLayout();
    const w = window as unknown as Record<string, unknown>, before = w['matchMedia'];
    w['matchMedia'] = (q: string) => ({ matches: q.includes('reduce'), media: q, addEventListener: () => undefined, removeEventListener: () => undefined });
    undo.push(() => { if (before === undefined) delete w['matchMedia']; else w['matchMedia'] = before; });
    windowOf(...WIDE);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    undo.push(() => vi.useRealTimers());
  });
  afterEach(() => { while (undo.length) undo.pop()!(); tabEl?.parentElement?.remove(); tabEl = null; });

  const switches = (el: HTMLElement): HTMLButtonElement[] => [...el.querySelectorAll<HTMLButtonElement>('.dm-bar app-view-bar-switch button[role="switch"]')];
  const switchOf = (el: HTMLElement, word: string): HTMLButtonElement => {
    const s = switches(el).find((b) => b.textContent?.trim() === word);
    expect(s, `no switch worded ${word}`).toBeDefined();
    return s!;
  };
  const field = (el: HTMLElement): HTMLInputElement => {
    const f = el.querySelector<HTMLInputElement>('.dm-bar app-view-bar-search input[type="search"]');
    expect(f, 'the bar has no search field').not.toBeNull();
    return f!;
  };
  /** The drawn boxes in state `state` ('' every box; '.hit', '.hit-current', '.sel' as the hook's data-hit, data-hit-current, data-sel). */
  const ids = (el: HTMLElement, state: string): string[] => {
    const key = state.replace(/^\./, '').replace(/-(\w)/g, (_, c: string) => c.toUpperCase());
    return boxesOf(el).filter((c) => !key || c.dataset[key] === '1').map((c) => c.dataset['node'] ?? '').sort();
  };
  const lineEnds = (el: HTMLElement): string[] => linesOf(el).filter((t) => t.dataset['hidden'] !== '1').flatMap((t) => [t.dataset['a'] ?? '', t.dataset['b'] ?? '']);
  const centres = (el: HTMLElement): Map<string, string> => new Map(boxesOf(el).map((c) => [c.dataset['node'] ?? '', `${c.dataset['sx']},${c.dataset['sy']}`]));
  const cardOf = (el: HTMLElement, id: string): HTMLElement => boxOf(el, id)!;

  function typeQuery(fixture: ComponentFixture<DataModelTabComponent>, el: HTMLElement, text: string, wait = QUERY_WAIT_MS): void {
    const f = field(el);
    f.value = text;
    f.dispatchEvent(new Event('input', { bubbles: true }));
    vi.advanceTimersByTime(wait);
    fixture.detectChanges();
  }
  function keyOn(fixture: ComponentFixture<DataModelTabComponent>, target: Element, init: KeyboardEventInit): KeyboardEvent {
    const e = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(e);
    fixture.detectChanges();
    return e;
  }
  function click(fixture: ComponentFixture<DataModelTabComponent>, target: HTMLElement): void {
    press(target);
    fixture.detectChanges();
  }

  it('draws four switches in the order of the kinds, every one on', () => {
    const el = mount().nativeElement as HTMLElement;
    expect(switches(el).map((s) => s.textContent?.trim())).toEqual([WORDS.entity, WORDS.fact, WORDS.chrono, WORDS.file]);
    expect(switches(el).map((s) => s.getAttribute('aria-checked'))).toEqual(['true', 'true', 'true', 'true']);
  });

  it('a switch hides its kind\'s boxes and lines and leaves every other box where it was', () => {
    const fixture = mount(), el = fixture.nativeElement as HTMLElement;
    expect(ids(el, ''), 'premise: the Files box is drawn').toContain(FILES);
    expect(lineEnds(el), 'premise: a line runs to the Files box').toContain(FILES);
    const before = centres(el);
    click(fixture, switchOf(el, WORDS.file));
    expect(switchOf(el, WORDS.file).getAttribute('aria-checked')).toBe('false');
    expect(ids(el, ''), 'the Files box is drawn').not.toContain(FILES);
    expect(lineEnds(el), 'a line runs to the Files box').not.toContain(FILES);
    const after = centres(el);
    expect(after.size).toBe(before.size - 1);
    for (const [id, at] of after) expect(at, `${id} moved`).toBe(before.get(id));
    click(fixture, switchOf(el, WORDS.entity));
    expect(ids(el, ''), 'with Types off only the Memories box is left').toEqual([kindId('facts')]);
    expect(lineEnds(el), 'with Types off no line is left').toEqual([]);
  });

  it('a switch that hides the selection leaves it, and one that hides something else keeps it', () => {
    const fixture = mount(), el = fixture.nativeElement as HTMLElement;
    click(fixture, cardOf(el, 'Phase'));
    expect(ids(el, '.sel')).toEqual(['Phase']);
    click(fixture, switchOf(el, WORDS.file));
    expect(ids(el, '.sel'), 'Files off took the selection of Phase').toEqual(['Phase']);
    click(fixture, switchOf(el, WORDS.file));
    click(fixture, cardOf(el, FILES));
    expect(ids(el, '.sel')).toEqual([FILES]);
    click(fixture, switchOf(el, WORDS.file));
    expect(ids(el, '.sel'), 'the hidden Files box is still selected').toEqual([]);
  });

  it('a type named `kind:facts` is a box of its own: the Memories switch leaves it drawn, and picking it selects the type, not the Memories box', () => {
    const m = yflowsErModel();
    m.entityTypes.push({ type: 'kind:facts', count: 4, declared: true, properties: [], linkedFrom: { facts: 0, chrono: 0, files: 0 } });
    m.relationships.push({ from: 'kind:facts', to: 'Phase', label: 'joins', count: 1 });
    const fixture = mount(m), el = fixture.nativeElement as HTMLElement;
    expect(ids(el, ''), 'premise: the type and the Memories box are both drawn').toEqual(expect.arrayContaining(['kind:facts', kindId('facts')]));
    click(fixture, switchOf(el, WORDS.fact));
    expect(ids(el, ''), 'Memories off took the type named like its box').toContain('kind:facts');
    expect(ids(el, ''), 'Memories off left its own box').not.toContain(kindId('facts'));
    click(fixture, cardOf(el, 'kind:facts'));
    expect(ids(el, '.sel')).toEqual(['kind:facts']);
    expect(el.querySelector('app-details-panel .dp-count'), 'the details panel is not the type\'s').not.toBeNull();
  });

  it('Ctrl+F, Cmd+F and "/" put the focus in the search, from the scene', () => {
    for (const init of [{ key: 'f', ctrlKey: true }, { key: 'f', metaKey: true }, { key: '/' }]) {
      TestBed.resetTestingModule();
      tabEl?.parentElement?.remove();
      const fixture = mount(), el = fixture.nativeElement as HTMLElement;
      // the scene is one picture (Q-1118): its own element holds the focus a box held
      const box = el.querySelector<HTMLElement>('app-scene-3d .scene')!;
      box.focus();
      const e = keyOn(fixture, box, init);
      expect(document.activeElement, `${JSON.stringify(init)}: the focus`).toBe(field(el));
      expect(e.defaultPrevented, `${JSON.stringify(init)}: the browser's own find or quick find ran too`).toBe(true);
    }
  });

  it('the arrows step through the hits in drawn order and wrap; Enter selects the current hit; Escape in the search clears it and keeps the selection', () => {
    const fixture = mount(), el = fixture.nativeElement as HTMLElement;
    typeQuery(fixture, el, 'item');
    expect(ids(el, '.hit')).toEqual([...ITEMS].sort());
    const current = (): string[] => ids(el, '.hit-current');
    expect(current(), 'the first hit is current').toEqual(['Work-Item']);
    const f = field(el);
    keyOn(fixture, f, { key: 'ArrowDown' });
    expect(current()).toEqual(['Check-Item']);
    keyOn(fixture, f, { key: 'ArrowDown' });
    keyOn(fixture, f, { key: 'ArrowDown' });
    expect(current(), 'down from the last wraps to the first').toEqual(['Work-Item']);
    keyOn(fixture, f, { key: 'ArrowUp' });
    expect(current(), 'up from the first wraps to the last').toEqual(['Plan-Item']);
    keyOn(fixture, f, { key: 'Enter' });
    expect(ids(el, '.sel'), 'Enter did not select the current hit').toEqual(['Plan-Item']);
    const esc = keyOn(fixture, f, { key: 'Escape' });
    vi.advanceTimersByTime(QUERY_WAIT_MS);
    fixture.detectChanges();
    expect(esc.defaultPrevented).toBe(true);
    expect(f.value).toBe('');
    expect(ids(el, '.hit'), 'the hits stay marked').toEqual([]);
    expect(ids(el, '.sel'), 'Escape in the search took the selection').toEqual(['Plan-Item']);
  });

  it('a regex the guard refuses is said under the field and finds nothing; a safe one finds and says nothing', () => {
    const fixture = mount(), el = fixture.nativeElement as HTMLElement;
    const pill = el.querySelector<HTMLButtonElement>('.dm-bar [vbSearchMode] button[aria-pressed]');
    expect(pill, 'no regex toggle in the search').not.toBeNull();
    click(fixture, pill!);
    expect(pill!.getAttribute('aria-pressed')).toBe('true');
    const note = (): string => el.querySelector('.dm-bar app-view-bar-search .vb-note')?.textContent?.trim() ?? '';
    for (const refused of ['(a+)+$', '[']) {
      typeQuery(fixture, el, refused);
      expect(note(), `${refused}: no note`).not.toBe('');
      expect(ids(el, '.hit'), `${refused}: hits`).toEqual([]);
    }
    typeQuery(fixture, el, '^plan');
    expect(note(), 'a note under a safe pattern').toBe('');
    expect(ids(el, '.hit')).toEqual(['Plan', 'Plan-Item']);
  });

  it('Reset view switches every kind back on, clears the search and leaves the selection', () => {
    const fixture = mount(), el = fixture.nativeElement as HTMLElement;
    click(fixture, switchOf(el, WORDS.file));
    typeQuery(fixture, el, 'item');
    click(fixture, cardOf(el, 'Phase'));
    expect([ids(el, '.hit').length, ids(el, '.sel').length], 'premise: hits and a selection').toEqual([ITEMS.length, 1]);
    click(fixture, el.querySelector<HTMLButtonElement>('.dm-bar .dm-reset button')!);
    expect(switches(el).map((s) => s.getAttribute('aria-checked'))).toEqual(['true', 'true', 'true', 'true']);
    expect(ids(el, ''), 'the Files box is back').toContain(FILES);
    expect(field(el).value).toBe('');
    expect(ids(el, '.hit')).toEqual([]);
    expect(ids(el, '.sel')).toEqual([]);
  });

  it('offers Reset view while the whole model draws a box, and Zoom to fit only while the shown model does', () => {
    const fixture = mount(), el = fixture.nativeElement as HTMLElement;
    for (const word of [WORDS.entity, WORDS.fact, WORDS.file]) click(fixture, switchOf(el, word));
    expect(ids(el, ''), 'premise: nothing is drawn (Chrono links to nothing)').toEqual([]);
    expect(el.querySelector('.dm-bar .dm-reset button'), 'Reset view is not offered').not.toBeNull();
    expect(el.querySelector('.dm-bar .dm-fit button'), 'Zoom to fit is offered with nothing to frame').toBeNull();
    click(fixture, switchOf(el, WORDS.file));
    expect(el.querySelector('.dm-bar .dm-fit button'), 'Zoom to fit is not offered back').not.toBeNull();
  });

  it('runs the query 120 ms after the last keystroke, not on each one', () => {
    const fixture = mount(), el = fixture.nativeElement as HTMLElement;
    typeQuery(fixture, el, 'ite', QUERY_WAIT_MS - 20);
    typeQuery(fixture, el, 'item', QUERY_WAIT_MS - 1);
    expect(ids(el, '.hit'), 'the query ran before the wait after the last keystroke').toEqual([]);
    vi.advanceTimersByTime(1);
    fixture.detectChanges();
    expect(ids(el, '.hit')).toEqual([...ITEMS].sort());
  });
});

/**
 * The left statistics panel in the tab, with the real scene (bundle-431, Q-1057; design 2, 10.4, 10.10): it follows the selection and never
 * hover, a switched-off kind drops from it, and a selected type's statistics are asked once, 300 ms after the pick, and never for `(untyped)`.
 * The panel is `app-stats-panel`; the requests are read off the API stub by space and type.
 */
describe('the Data model tab\'s statistics panel (Q-1057)', () => {
  const STATS_WAIT_MS = 300;
  const UNTYPED = '(untyped)';

  beforeEach(() => {
    TestBed.resetTestingModule(); installLayout();
    const w = window as unknown as Record<string, unknown>, before = w['matchMedia'];
    w['matchMedia'] = (q: string) => ({ matches: q.includes('reduce'), media: q, addEventListener: () => undefined, removeEventListener: () => undefined });
    undo.push(() => { if (before === undefined) delete w['matchMedia']; else w['matchMedia'] = before; });
    windowOf(...WIDE);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    undo.push(() => vi.useRealTimers());
  });
  afterEach(() => { while (undo.length) undo.pop()!(); tabEl?.parentElement?.remove(); tabEl = null; });

  /** The y-flows model with Chrono linking to Phase, and, when asked, a type of records that name no type. */
  function modelWith({ untyped = false } = {}): ErModel {
    const m = yflowsErModel();
    const entityTypes = m.entityTypes.map((t) => (t.type === 'Phase' ? { ...t, linkedFrom: { ...t.linkedFrom, chrono: 5 } } : t));
    if (untyped) entityTypes.push({ type: UNTYPED, count: 3, declared: false, properties: [], linkedFrom: { facts: 0, chrono: 0, files: 0 } });
    return { ...m, entityTypes };
  }
  /** Mount the tab on `model`, recording every statistics request by space and type. None is answered unless `answer` does it. */
  function mountAsking(
    model: ErModel, answer: (spaceId: string, type: string) => Observable<TypeStatsAnswer> = () => NEVER,
  ): { fixture: ComponentFixture<DataModelTabComponent>; el: HTMLElement; asked: [string, string][] } {
    const asked: [string, string][] = [];
    const fixture = mount(model, { getEntityTypeStats: (spaceId: string, type: string) => { asked.push([spaceId, type]); return answer(spaceId, type); } });
    return { fixture, el: fixture.nativeElement as HTMLElement, asked };
  }
  const panelText = (el: HTMLElement): string => {
    const p = el.querySelector('app-stats-panel');
    expect(p, 'the tab draws no statistics panel').not.toBeNull();
    return (p!.textContent ?? '').replace(/\s+/g, ' ').trim();
  };
  const pickCard = (fixture: ComponentFixture<DataModelTabComponent>, el: HTMLElement, id: string): void => {
    const card = boxOf(el, id);
    expect(card, `no box of ${id}`).toBeDefined();
    press(card!);
    fixture.detectChanges();
  };
  const wait = (fixture: ComponentFixture<DataModelTabComponent>, ms: number): void => { vi.advanceTimersByTime(ms); fixture.detectChanges(); };

  it('pointing at a line leaves the panel as it was: it follows the selection, never hover', () => {
    const { fixture, el } = mountAsking(modelWith());
    pickCard(fixture, el, 'Phase');
    wait(fixture, STATS_WAIT_MS);
    const before = panelText(el);
    expect(before, 'the panel says nothing about the selected type').toContain('Phase');
    const shown = linesOf(el).filter((t) => t.dataset['atX'] !== undefined);
    const trace = shown.find((t) => t.dataset['focused'] !== '1') ?? shown[0];
    expect(trace, 'premise: a line is drawn').toBeDefined();
    const key = trace!.dataset['pair'];
    pointAt(trace!);
    fixture.detectChanges();
    expect(linesOf(el).find((t) => t.dataset['pair'] === key)?.dataset['hover'], 'premise: the scene took the pointer as hover').toBe('1');
    expect(panelText(el), 'the panel followed the hover').toBe(before);
  });

  it('switching Chrono off drops it from the panel', () => {
    const { fixture, el } = mountAsking(modelWith());
    pickCard(fixture, el, 'Phase');
    const chrono = kindWordKey('chrono');
    expect(panelText(el), 'the panel does not name the Chrono linking to Phase').toContain(chrono);
    const sw = [...el.querySelectorAll<HTMLButtonElement>('.dm-bar app-view-bar-switch button[role="switch"]')].find((b) => b.textContent?.trim() === chrono);
    expect(sw, 'no Chrono switch').toBeDefined();
    sw!.click();
    fixture.detectChanges();
    expect(panelText(el), 'the switched-off Chrono is still in the panel').not.toContain(chrono);
  });

  it('a selected type\'s statistics are asked once, 300 ms after the pick', () => {
    const { fixture, el, asked } = mountAsking(modelWith());
    pickCard(fixture, el, 'Phase');
    wait(fixture, STATS_WAIT_MS - 1);
    expect(asked, 'asked before the wait').toEqual([]);
    wait(fixture, 1);
    expect(asked).toEqual([['y-flows', 'Phase']]);
    wait(fixture, STATS_WAIT_MS * 10);
    expect(asked, 'asked again with nothing new picked').toEqual([['y-flows', 'Phase']]);
  });

  it.each([
    ['were answered', (spaceId: string) => of({ spaceId, members: [] })],
    ['are still on their way', () => NEVER],
  ])('a save that changes the types asks for the selected type\'s statistics again when those from before it %s: they say which fields are declared', (_, answer) => {
    const model = modelWith(), { spaceId } = model;
    const { fixture, el, asked } = mountAsking(model, answer), store = TestBed.inject(BrainStore);
    const saved = (typeSchemas: object): void => { store.spaceMeta.set({ spaceId, typeSchemas } as SpaceMetaResponse); fixture.detectChanges(); };
    saved({});
    pickCard(fixture, el, 'Phase');
    wait(fixture, STATS_WAIT_MS);
    expect(asked, 'premise: they were asked once').toEqual([[spaceId, 'Phase']]);
    saved({ entity: { Phase: {} } });
    wait(fixture, STATS_WAIT_MS);
    expect(asked, 'they were not asked again').toEqual([[spaceId, 'Phase'], [spaceId, 'Phase']]);
  });

  /*
   * What a folded panel shows is made anew when it opens (Q-1121), from what the tab holds: nothing is read again, and the reader finds it as it was.
   * The request is answered here: while one is open, a second for the same type never leaves the queue, and nobody would see that it was asked.
   */
  it.each(['.dm-left', '.dm-right'])('%s folded and opened again shows what it showed, asks for nothing, and its chevron keeps the focus and says which it is', (side) => {
    const { fixture, el, asked } = mountAsking(modelWith(), (spaceId, type) => of({ spaceId, members: [{
      spaceId, type, count: 7, scanned: 7, fields: [{ name: 'answered-field', filled: 7 }], fieldsSampled: 7, newest: null, lastChanged: null, truncated: null,
    }] }));
    pickCard(fixture, el, 'Phase');
    wait(fixture, STATS_WAIT_MS);
    expect(panelText(el), 'premise: the statistics were answered').toContain('answered-field');
    const shell = el.querySelector<HTMLElement>(side)!, chevron = shell.querySelector<HTMLButtonElement>('button.side-chevron')!;
    const words = (): string => (shell.querySelector('.side-body')?.textContent ?? '').replace(/\s+/g, ' ').trim();
    const before = words(), label = chevron.getAttribute('aria-label');
    expect(before, 'premise: the panel says something of the selected type').toContain('Phase');
    chevron.focus();
    for (const open of [false, true]) {
      chevron.click();
      wait(fixture, STATS_WAIT_MS * 10);
      expect(chevron.getAttribute('aria-expanded'), 'the chevron does not say whether the panel is open').toBe(String(open));
      expect(chevron.getAttribute('aria-label'), 'the chevron\'s name changed').toBe(label);
      expect(document.activeElement, `the focus left the chevron, the panel ${open ? 'open' : 'folded'}`).toBe(chevron);
      expect(words(), open ? 'the panel opened again shows something else' : 'the folded panel still shows its content').toBe(open ? before : '');
    }
    expect(asked, 'the statistics were asked again').toEqual([['y-flows', 'Phase']]);
  });

  it('a failed read of the statistics offers Retry, which asks for the selected type again at once', () => {
    const asked: string[] = [];
    const failing = (): Observable<never> => throwError(() => new HttpErrorResponse({ status: 500, statusText: 'broken' }));
    const fixture = mount(modelWith(), { getEntityTypeStats: (_s: string, type: string) => { asked.push(type); return asked.length === 1 ? failing() : NEVER; } });
    const el = fixture.nativeElement as HTMLElement;
    pickCard(fixture, el, 'Phase');
    wait(fixture, STATS_WAIT_MS);
    expect(asked).toEqual(['Phase']);
    const retry = el.querySelector<HTMLButtonElement>('app-stats-panel button.sp-retry');
    expect(retry, 'no Retry after a failed read').not.toBeNull();
    retry!.click();
    fixture.detectChanges();
    expect(asked, 'Retry did not ask again at once').toEqual(['Phase', 'Phase']);
    expect(el.querySelector('app-stats-panel button.sp-retry'), 'Retry is still offered while the request is out').toBeNull();
  });

  it('destroying the tab lets go of the statistics request that waits and of the search that waits: neither runs after it', () => {
    const { fixture, el, asked } = mountAsking(modelWith());
    const tab = fixture.componentInstance;
    pickCard(fixture, el, 'Phase');
    const f = el.querySelector<HTMLInputElement>('.dm-bar app-view-bar-search input[type="search"]')!;
    f.value = 'phase';
    f.dispatchEvent(new Event('input', { bubbles: true }));
    expect(tab['state']().query, 'premise: the query waits').toBe('');
    fixture.destroy();
    vi.advanceTimersByTime(STATS_WAIT_MS * 10);
    expect(asked, 'the statistics were asked after the tab went').toEqual([]);
    expect(tab['state']().query, 'the search ran after the tab went').toBe('');
  });

  it('nothing is asked for (untyped): the panel says the statistics are not available, and the next type is asked', () => {
    const { fixture, el, asked } = mountAsking(modelWith({ untyped: true }));
    pickCard(fixture, el, UNTYPED);
    wait(fixture, STATS_WAIT_MS * 10);
    expect(asked).toEqual([]);
    expect(panelText(el)).toContain('brain.dataModel.stats.unavailable');
    pickCard(fixture, el, 'Phase');
    wait(fixture, STATS_WAIT_MS);
    expect(asked, 'the type picked after (untyped) was not asked').toEqual([['y-flows', 'Phase']]);
  });
});

/**
 * The right details panel and the shared side panel in the tab, with the real scene (bundle-431, Q-1058; design 3, 8.5, 8.6, 9.3, 9.9, 10.3,
 * 10.8, 10.10): both panels stand in `app-side-panel`, the right one only while something is selected and after the scene; both pencils reach
 * `editSchemaType`; closing the right panel with focus inside it puts the focus on the box that was selected, or the scene; PageUp, PageDown
 * and Home inside a panel stay with the panel; Reset view with the right panel open closes it and measures the scene before the camera moves;
 * the meta is the shell's (`BrainStore.spaceMeta`), never read again.
 */
describe('the Data model tab\'s details panel and side panels (Q-1058)', () => {
  /** The right panel's width, px (design 9.5): the scene stub gives it up while the panel is drawn. */
  const RIGHT_W = 330;
  /** A window tall enough that the opening view is framed by the scene's width, so a narrower scene frames it differently. */
  const TALL: readonly [number, number] = [1100, 1400];
  /** The shell's meta: Phase's description, which only the meta knows. */
  const META = {
    spaceId: 'y-flows', spaceName: 'y-flows', stats: { spaceId: 'y-flows', facts: 0, entities: 0, edges: 0, chrono: 0, files: 0 },
    typeSchemas: { entity: { Phase: { description: 'A step of a flow.' } } },
  } as SpaceMetaResponse;

  beforeEach(() => {
    TestBed.resetTestingModule(); installLayout();
    const w = window as unknown as Record<string, unknown>, before = w['matchMedia'];
    w['matchMedia'] = (q: string) => ({ matches: q.includes('reduce'), media: q, addEventListener: () => undefined, removeEventListener: () => undefined });
    undo.push(() => { if (before === undefined) delete w['matchMedia']; else w['matchMedia'] = before; });
    windowOf(...WIDE);
  });
  afterEach(() => { while (undo.length) undo.pop()!(); tabEl?.parentElement?.remove(); tabEl = null; });

  const cardOf = (el: HTMLElement, id: string): HTMLElement => {
    const c = boxOf(el, id);
    expect(c, `no box of ${id}`).toBeDefined();
    return c!;
  };
  const pick = (fixture: ComponentFixture<DataModelTabComponent>, el: HTMLElement, id: string): void => { press(cardOf(el, id)); fixture.detectChanges(); };
  /** The keyboard list's item for box `id` (the scene is one picture: the list holds the focus a box held, Q-1118 V5). */
  const listItemOf = (el: HTMLElement, id: string): HTMLElement | undefined =>
    [...el.querySelectorAll<HTMLElement>('app-data-model-sr-list li')].find((li) => (li.textContent ?? '').trim().startsWith(id) && !/^[\w-]/.test((li.textContent ?? '').trim().slice(id.length)));
  const focusedIn = (item: HTMLElement | undefined): boolean => !!item && item.contains(document.activeElement);
  /** Press the pencil drawn on box `id`'s head: along the head row from the right edge in, where the canvas's tooltip names the pencil. */
  function pressPencil(fixture: ComponentFixture<DataModelTabComponent>, el: HTMLElement, id: string): boolean {
    const box = cardOf(el, id), canvas = box.closest('app-scene-3d')!.querySelector<HTMLElement>('canvas')!;
    const n = (k: string): number => Number(box.dataset[k]), w = n('w'), left = n('sx') - w / 2, y = n('sy') - n('h') / 2 + HEAD_H * HALF * (w / BOX_W);
    for (let u = 0.99; u > 0.6; u -= 0.01) {
      const x = left + w * u;
      canvas.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, buttons: 0, clientX: x, clientY: y }));
      fixture.detectChanges();
      if (!/schema/i.test(canvas.getAttribute('title') ?? '')) continue;
      canvas.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, buttons: 1, clientX: x, clientY: y }));
      canvas.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0, buttons: 0, clientX: x, clientY: y }));
      return true;
    }
    return false;
  }
  const details = (el: HTMLElement): HTMLElement | null => el.querySelector<HTMLElement>('app-details-panel');
  const openDetails = (el: HTMLElement): HTMLElement => {
    const d = details(el);
    expect(d, 'no details panel while a type is selected').not.toBeNull();
    return d!;
  };
  const selected = (el: HTMLElement): string[] => boxesOf(el).filter((c) => c.dataset['sel'] === '1').map((c) => c.dataset['node'] ?? '');
  function keyOn(fixture: ComponentFixture<DataModelTabComponent>, target: Element, key: string): KeyboardEvent {
    const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    target.dispatchEvent(e);
    fixture.detectChanges();
    return e;
  }

  it('both panels stand in the shared side panel, the right one only while something is selected and after the scene; collapsing it keeps the selection', () => {
    const fixture = mount(), el = fixture.nativeElement as HTMLElement;
    const shells = (): HTMLElement[] => [...el.querySelectorAll<HTMLElement>('app-side-panel')];
    expect(details(el), 'the right panel is drawn with nothing selected').toBeNull();
    expect(shells().length, 'the left panel is not in the shared shell').toBe(1);
    expect(shells()[0]!.querySelector('app-stats-panel')).not.toBeNull();
    pick(fixture, el, 'Phase');
    expect(shells().length, 'the right panel is not in the shared shell').toBe(2);
    const right = openDetails(el).closest<HTMLElement>('app-side-panel')!;
    expect(right, 'the details panel is not in a side panel').not.toBeNull();
    const scene = el.querySelector('app-scene-3d')!;
    expect(scene.compareDocumentPosition(right) & Node.DOCUMENT_POSITION_FOLLOWING, 'the right panel is not after the scene').toBeTruthy();
    right.querySelector<HTMLButtonElement>('button.side-chevron')!.click();
    fixture.detectChanges();
    expect(selected(el), 'collapsing the right panel changed the selection').toEqual(['Phase']);
  });

  it('both pencils reach editSchemaType: the box\'s and the panel\'s', () => {
    const fixture = mount(), el = fixture.nativeElement as HTMLElement;
    fixture.componentRef.setInput('canEditSchema', true);
    fixture.detectChanges();
    const edits: string[] = [];
    fixture.componentInstance.editSchemaType.subscribe((t) => edits.push(t));
    expect(cardOf(el, 'Phase').dataset['pen'], 'premise: the box carries its pencil').toBe('edit');
    expect(pressPencil(fixture, el, 'Phase'), 'the canvas names no pencil on the box\'s head').toBe(true);
    fixture.detectChanges();
    expect(edits).toEqual(['Phase']);
    if (!selected(el).includes('Phase')) pick(fixture, el, 'Phase');
    const panelPen = openDetails(el).querySelector<HTMLButtonElement>('button.dp-edit');
    expect(panelPen, 'the details panel has no pencil for a token with the schema right').not.toBeNull();
    panelPen!.click();
    fixture.detectChanges();
    expect(edits, 'the panel\'s pencil did not reach editSchemaType').toEqual(['Phase', 'Phase']);
  });

  it('closing the right panel with focus inside it moves the focus to the box that was selected, or the scene', () => {
    const fixture = mount(), el = fixture.nativeElement as HTMLElement;
    pick(fixture, el, 'Phase');
    const inside = openDetails(el).querySelector<HTMLElement>('a.dp-count');
    expect(inside, 'premise: the details panel holds its count link').not.toBeNull();
    inside!.focus();
    expect(document.activeElement).toBe(inside);
    keyOn(fixture, inside!, 'Escape');
    fixture.detectChanges();
    expect(details(el), 'Escape did not close the right panel').toBeNull();
    const landed = document.activeElement;
    expect(focusedIn(listItemOf(el, 'Phase')) || landed === el.querySelector('.scene'), `the focus fell to ${landed?.tagName ?? 'nothing'}`).toBe(true);
  });

  it('a box focused from the list while the scene cannot draw shows the list as an overlay, since no ring is drawn on a canvas (lens D, WCAG 2.4.7)', () => {
    const fixture = mount(), el = fixture.nativeElement as HTMLElement;
    pick(fixture, el, 'Phase');
    // the drawing goes: no WebGL2 for the scene's painter, so the unavailable state covers the canvas
    (fixture.componentInstance as unknown as { scene(): { painting: { showUnavailable(why: string): void } } }).scene().painting.showUnavailable('noContext');
    fixture.detectChanges();
    expect(el.querySelector('app-webgl2-unavailable'), 'premise: the scene shows its unavailable state').not.toBeNull();
    const inside = openDetails(el).querySelector<HTMLElement>('a.dp-count');
    inside!.focus();
    keyOn(fixture, inside!, 'Escape');
    fixture.detectChanges();
    expect(focusedIn(listItemOf(el, 'Phase')), 'premise: the focus went to the box\'s item in the list').toBe(true);
    expect(el.querySelector('app-data-model-sr-list ul')!.classList.contains('sr-overlay'), 'focus is on a hidden list item with no overlay and no canvas ring').toBe(true);
  });

  describe('a pick from inside a panel that re-renders it keeps the focus in the page, not on the body', () => {
    const inside = (el: HTMLElement, sel: string): boolean => !!el.querySelector(sel)?.contains(document.activeElement);

    it('a type picked in the statistics panel\'s busiest list: the focus stays inside the panel', () => {
      const fixture = mount(), el = fixture.nativeElement as HTMLElement;
      const name = el.querySelector<HTMLButtonElement>('.dm-left .sp-busiest button.sp-name');
      expect(name, 'premise: the panel lists the busiest types').not.toBeNull();
      name!.focus();
      name!.click();
      fixture.detectChanges();
      expect(selected(el), 'premise: the pick selected a type').toHaveLength(1);
      expect(name!.isConnected, 'premise: the pick took the focused button away').toBe(false);
      expect(document.activeElement, 'the focus fell to the body').not.toBe(document.body);
      expect(inside(el, '.dm-left'), 'the focus left the statistics panel').toBe(true);
    });

    it('an edge label picked in the statistics panel: the focus stays inside the panel', () => {
      const fixture = mount(), el = fixture.nativeElement as HTMLElement;
      pick(fixture, el, yflowsErModel().relationships[0]!.from);
      const label = el.querySelector<HTMLButtonElement>('.dm-left .sp-edges-out button.sp-name');
      expect(label, 'premise: the type has a relationship out').not.toBeNull();
      label!.focus();
      label!.click();
      fixture.detectChanges();
      expect(el.querySelector('.dm-left .sp-pair'), 'premise: the line is selected').not.toBeNull();
      expect(inside(el, '.dm-left'), 'the focus left the statistics panel').toBe(true);
    });

    it('a type picked from a line in the details panel: the focus stays inside the panel', () => {
      const fixture = mount(), el = fixture.nativeElement as HTMLElement;
      press(linesOf(el).find((t) => t.dataset['atX'] !== undefined)!);
      fixture.detectChanges();
      const name = el.querySelector<HTMLButtonElement>('.dm-right .dp-pair button.dp-name');
      expect(name, 'premise: the details panel lists the line\'s relationships').not.toBeNull();
      name!.focus();
      name!.click();
      fixture.detectChanges();
      expect(el.querySelector('.dm-right .dp-pair'), 'premise: the pick left the line').toBeNull();
      expect(inside(el, '.dm-right'), 'the focus left the details panel').toBe(true);
    });

    it('where the pick collapses the left panel to a rail, the focus goes to the new selection\'s box', () => {
      windowOf(...NARROW);
      const fixture = mount(), el = fixture.nativeElement as HTMLElement;
      el.querySelector<HTMLButtonElement>('.dm-left button.side-chevron')!.click();
      fixture.detectChanges();
      const name = el.querySelector<HTMLButtonElement>('.dm-left .sp-busiest button.sp-name');
      expect(name, 'premise: the opened panel lists the busiest types').not.toBeNull();
      const type = name!.textContent!.trim();
      name!.focus();
      name!.click();
      fixture.detectChanges();
      expect(el.querySelector('.dm-left.collapsed'), 'premise: the pick collapsed the left panel').not.toBeNull();
      expect(focusedIn(listItemOf(el, type)), 'the focus is not on the picked type\'s box (its item in the keyboard list)').toBe(true);
    });

    it('whether both panels fit is judged from the tab\'s own width, not the window\'s: a 1000 px tab in a 1280 px window turns the left panel to a rail on a pick (drive finding 5)', () => {
      windowOf(1280, 900);
      layout.tabW = 1000;
      const fixture = mount(), el = fixture.nativeElement as HTMLElement;
      el.querySelector<HTMLButtonElement>('.dm-left button.side-chevron')!.click();
      fixture.detectChanges();
      expect(el.querySelector('.dm-left.collapsed'), 'premise: the left panel is open before the pick').toBeNull();
      pick(fixture, el, 'Phase');
      expect(el.querySelector('.dm-right:not(.collapsed)'), 'premise: the pick opened the details panel').not.toBeNull();
      expect(el.querySelector('.dm-left.collapsed'), 'the scene was left less than half the tab: the left panel is a rail').not.toBeNull();
    });

    it('a tab as wide as both panels need leaves the left panel open on a pick, the window\'s width having no say', () => {
      windowOf(1280, 900);
      layout.tabW = 1280 - 40;
      const fixture = mount(), el = fixture.nativeElement as HTMLElement;
      el.querySelector<HTMLButtonElement>('.dm-left button.side-chevron')!.click();
      fixture.detectChanges();
      pick(fixture, el, 'Phase');
      expect(el.querySelector('.dm-left.collapsed'), 'a tab wide enough kept its left panel').toBeNull();
    });

    it('a pick reads no layout: whether both panels fit is judged from the width the tab last measured (Q-1115: a forced style and layout of 120 ms in the click on 120 types)', () => {
      windowOf(1280, 900);
      layout.tabW = 1000;
      const fixture = mount(), el = fixture.nativeElement as HTMLElement;
      el.querySelector<HTMLButtonElement>('.dm-left button.side-chevron')!.click();
      fixture.detectChanges();
      let reads = 0;
      const rect = HTMLElement.prototype.getBoundingClientRect;
      HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement): DOMRect { if (this === tabEl) reads++; return rect.call(this); };
      undo.push(() => { HTMLElement.prototype.getBoundingClientRect = rect; });
      pick(fixture, el, 'Phase');
      expect(el.querySelector('.dm-left.collapsed'), 'premise: the tab is too narrow for both panels, so the pick turns the left one to a rail').not.toBeNull();
      expect(reads, 'the pick read the tab\'s layout in the click, which forces the page\'s style and layout there').toBe(0);
    });

    /** The browser's answer to the query that draws the right panel over the scene; any other query as the beforeEach answers it. */
    const answerOver = (over: boolean): void => {
      const w = window as unknown as { matchMedia: (q: string) => unknown }, was = w.matchMedia;
      w.matchMedia = (q: string) => (q === '(max-width: 999px)' ? { matches: over, media: q, addEventListener: () => undefined, removeEventListener: () => undefined } : was(q));
      undo.push(() => { w.matchMedia = was; });
    };
    const widthTold = (): number[] => {
      const told: number[] = [];
      const real = Scene3dComponent.prototype.expectWidthChange;
      Scene3dComponent.prototype.expectWidthChange = function (this: Scene3dComponent, dx: number): void { told.push(dx); real.call(this, dx); };
      undo.push(() => { Scene3dComponent.prototype.expectWidthChange = real; });
      return told;
    };

    /** What the scene is told a pick leaves it, with the window reading `innerWidth` and the browser answering the over-the-scene query `over`. */
    const toldByPick = (innerWidth: number, over: boolean): number[] => {
      windowOf(innerWidth, 900);
      layout.tabW = 1500;
      answerOver(over);
      const told = widthTold();
      const fixture = mount(), el = fixture.nativeElement as HTMLElement;
      pick(fixture, el, 'Phase');
      return told;
    };

    it('R5: a window of 999.1 px (it reads 999, the query does not match) leaves the scene without the right panel\'s width: the panel is not drawn over it', () => {
      expect(toldByPick(999, false), 'the scene was told the panel takes none of its width where the media query does not draw it over the scene').toEqual([-RIGHT_W]);
    });

    it('R5: where the browser says the query matches, the scene keeps all its width, whatever the window reads', () => {
      expect(toldByPick(1200, true),'the scene was told the panel takes its width where the media query draws it over the scene').toEqual([0]);
    });

    /** The browser's answer to the over-the-scene query, which can change later: `change` is what the browser does when the window crosses 999 px. */
    const liveOver = (over: boolean): { change(matches: boolean): void } => {
      const w = window as unknown as { matchMedia: (q: string) => unknown }, was = w.matchMedia;
      const listeners: Array<(e: { matches: boolean }) => void> = [];
      w.matchMedia = (q: string) => (q === '(max-width: 999px)'
        ? { matches: over, media: q, addEventListener: (_: string, fn: (e: { matches: boolean }) => void) => { listeners.push(fn); }, removeEventListener: () => undefined }
        : was(q));
      undo.push(() => { w.matchMedia = was; });
      return { change: (matches) => { for (const fn of listeners) fn({ matches }); } };
    };

    it('G1: the window crossing 999 px changes what the next pick tells the scene, both ways', () => {
      windowOf(1200, 900);
      layout.tabW = 1500;
      const query = liveOver(false);
      const told = widthTold();
      const fixture = mount(), el = fixture.nativeElement as HTMLElement;
      query.change(true);
      pick(fixture, el, 'Phase');
      expect(told, 'the pick did not read the query\'s change to "over the scene"').toEqual([0]);
      keyOn(fixture, el.querySelector<HTMLElement>('app-details-panel a.dp-count')!, 'Escape');
      expect(el.querySelector('app-details-panel'), 'premise: Escape ended the selection').toBeNull();
      query.change(false);
      pick(fixture, el, 'Gate');
      expect(told, 'the pick did not read the query\'s change back').toEqual([0, -RIGHT_W]);
    });

    /** The right inset the stage gives what stands at the scene's foot (the hairline, the words): the custom property the tab writes on the stage. */
    const insetOf = (el: HTMLElement): string => el.querySelector<HTMLElement>('.dm-stage')!.style.getPropertyValue('--dm-over');

    it('F-UX1: where the right panel is drawn over the scene the stage tells its right inset: the panel\'s width open, the rail collapsed, none without a selection', () => {
      windowOf(900, 900);
      layout.tabW = 900;
      const query = liveOver(true);
      const fixture = mount(), el = fixture.nativeElement as HTMLElement;
      expect(insetOf(el), 'no panel is drawn before a pick').toBe('0px');
      pick(fixture, el, 'Phase');
      expect(insetOf(el), 'the open panel lies over the scene\'s right 330 px').toBe(`${RIGHT_W}px`);
      el.querySelector<HTMLButtonElement>('.dm-right button.side-chevron')!.click();
      fixture.detectChanges();
      expect(el.querySelector('.dm-right.collapsed'), 'premise: the panel is a rail').not.toBeNull();
      expect(insetOf(el), 'the rail lies over the scene\'s right 38 px').toBe('38px');
      query.change(false);
      fixture.detectChanges();
      expect(insetOf(el), 'the panel takes its own width beside the scene when it is not drawn over it').toBe('0px');
    });

    it('F-UX1: where the panel stands beside the scene the stage has no inset', () => {
      windowOf(1280, 900);
      layout.tabW = 1280;
      answerOver(false);
      const fixture = mount(), el = fixture.nativeElement as HTMLElement;
      pick(fixture, el, 'Phase');
      expect(el.querySelector('.dm-right:not(.collapsed)'), 'premise: the details panel is open').not.toBeNull();
      expect(insetOf(el)).toBe('0px');
    });

    it('R7: a pick reads neither the window\'s width nor a media query in the click', () => {
      windowOf(1280, 900);
      layout.tabW = 1000;
      const fixture = mount(), el = fixture.nativeElement as HTMLElement;
      el.querySelector<HTMLButtonElement>('.dm-left button.side-chevron')!.click();
      fixture.detectChanges();
      let widthReads = 0, queries = 0;
      stub(window, 'innerWidth', () => { widthReads++; return layout.w; });
      const w = window as unknown as { matchMedia: (q: string) => unknown }, was = w.matchMedia;
      w.matchMedia = (q: string) => { queries++; return was(q); };
      undo.push(() => { w.matchMedia = was; });
      pick(fixture, el, 'Phase');
      expect(el.querySelector('.dm-left.collapsed'), 'premise: the pick judged both panels and turned the left one to a rail').not.toBeNull();
      expect(widthReads, 'the pick read window.innerWidth in the click').toBe(0);
      expect(queries, 'the pick asked a media query in the click').toBe(0);
    });
  });

  it('PageUp, PageDown and Home inside a panel do not move the camera, in the left panel and in the right', () => {
    const fixture = mount(), el = fixture.nativeElement as HTMLElement;
    const camera = (): string => camText(el);
    // the camera turned away from the opening view, so Home would have somewhere to go
    document.body.focus();
    for (let i = 0; i < 3; i++) document.body.dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true }));
    fixture.detectChanges();
    const keysStay = (side: string, target: HTMLElement): void => {
      for (const key of ['PageUp', 'PageDown', 'Home']) {
        target.focus();
        expect(document.activeElement, `premise: the focus is in the ${side} panel`).toBe(target);
        const before = camera();
        const e = keyOn(fixture, target, key);
        expect(camera(), `${key} in the ${side} panel moved the camera`).toBe(before);
        expect(e.defaultPrevented, `${key} in the ${side} panel was taken from the panel`).toBe(false);
      }
    };
    const inLeft = el.querySelector<HTMLElement>('app-stats-panel button.sp-name');
    expect(inLeft, 'premise: the left panel lists a type').not.toBeNull();
    keysStay('left', inLeft!);
    pick(fixture, el, 'Phase');
    const inRight = openDetails(el).querySelector<HTMLElement>('a.dp-count');
    expect(inRight, 'premise: the right panel holds its count link').not.toBeNull();
    keysStay('right', inRight!);
  });

  it('Reset view with the right panel open closes it and measures the scene before the camera moves', () => {
    windowOf(...TALL);
    // the scene is the window's width, less what the right panel takes while it is drawn, and less what a case narrows it by
    let narrowed = 0;
    stub(HTMLElement.prototype, 'clientWidth', function (this: HTMLElement) {
      return this.classList?.contains('scene') ? layout.w - narrowed - (tabEl?.querySelector('app-details-panel') ? RIGHT_W : 0) : 0;
    } as never);
    const frames = stubFrames();
    undo.push(frames.undo);
    const fixture = mount(), el = fixture.nativeElement as HTMLElement;
    settleFrames(frames);
    fixture.detectChanges();
    const opening = camText(el);
    const remeasure = (): void => { window.dispatchEvent(new Event('resize')); settleFrames(frames); fixture.detectChanges(); };
    narrowed = RIGHT_W;
    remeasure();
    expect(camText(el), 'premise: the opening view does not depend on the scene\'s width').not.toBe(opening);
    narrowed = 0;
    remeasure();
    expect(camText(el), 'premise: the full width does not frame the opening view again').toBe(opening);
    pick(fixture, el, 'Phase');
    openDetails(el);
    remeasure();
    el.querySelector<HTMLButtonElement>('.dm-bar .dm-reset button')!.click();
    fixture.detectChanges();
    expect(details(el), 'Reset view left the right panel open').toBeNull();
    expect(camText(el), 'the camera moved to the opening view of the scene with the panel still in it').toBe(opening);
  });

  /**
   * S1 (Q-1115, perf round 4). Measured on the 120-type space with motion on: the pick's plane was built for the scene's width before the details
   * panel opened (958 px), the panel then took 330 px of it, and at the next measure (3.9 s later on 120 types) the scene built the plane again for
   * 628 px and routed it a second time, on the spare worker. A pick that opens the docked panel builds its plane for the width the panel leaves.
   */
  it('a pick that opens the docked details panel routes once: its plane is built for the width the panel leaves, and the measure after it routes nothing again', () => {
    windowOf(1280, 900);
    stub(HTMLElement.prototype, 'clientWidth', function (this: HTMLElement) {
      return this.classList?.contains('scene') ? layout.w - (tabEl?.querySelector('app-details-panel') ? RIGHT_W : 0) : 0;
    } as never);
    const frames = stubFrames();
    undo.push(frames.undo);
    const held = heldRouteSteps();
    const fixture = mount(yflowsErModel(), {}, () => TestBed.overrideProvider(ROUTE_STEPS, { useValue: held.host })), el = fixture.nativeElement as HTMLElement;
    settleFrames(frames);
    fixture.detectChanges();
    pick(fixture, el, 'Phase');
    openDetails(el);
    expect(held.calls.length, 'premise: the pick asked for its routing').toBe(1);
    window.dispatchEvent(new Event('resize'));
    settleFrames(frames);
    fixture.detectChanges();
    expect(held.calls.length, 'the measure after the panel opened routed the pick a second time').toBe(1);
  });

  it('reads the meta from the shell\'s store and sends no meta request of its own', () => {
    const fixture = mount(yflowsErModel(), {}, () => TestBed.inject(BrainStore).spaceMeta.set(META)), el = fixture.nativeElement as HTMLElement;
    pick(fixture, el, 'Phase');
    expect((openDetails(el).querySelector('.dp-description')?.textContent ?? '').trim(), 'the panel does not show the store\'s meta').toBe('A step of a flow.');
    const sent = TestBed.inject(HttpTestingController).match(() => true);
    expect(sent.map((r) => r.request.urlWithParams), 'the tab read the meta again').toEqual([]);
  });

  const { spaceId, spaceName, stats } = META;
  it.each([
    ['the shell could not read the meta: it says that the schema could not be read', null, true, 1],
    ['the shell has not read the meta yet: it says nothing of the kind', null, false, 0],
    ['the space stores no schema: it says nothing of the kind', { spaceId, spaceName, stats } as SpaceMetaResponse, false, 0],
  ])('the details panel when %s', (_, meta, failed, notices) => {
    const fixture = mount(yflowsErModel(), {}, () => TestBed.inject(BrainStore).spaceMeta.set(meta)), el = fixture.nativeElement as HTMLElement;
    if (failed) fixture.componentRef.setInput('metaFailed', true);
    pick(fixture, el, 'Phase');
    expect(openDetails(el).querySelectorAll('.dp-schema-unavailable').length).toBe(notices);
  });
});

/**
 * The tab from the keyboard and a screen reader (bundle-431, Q-1059; design 4, 8.7, 9.1-9.3): a polite live region says each selection, the
 * search's status says each step through its hits once, and Tab walks the page in one order: the search (with its regex pill), the switches, Reset view, Zoom to fit,
 * the "?", the left panel, the scene's one stop, the list, the right panel. The words are the spec's own, so the cases pin the key and its
 * parameters, not the shipped sentence.
 */
describe('the Data model tab from the keyboard and a screen reader (Q-1059)', () => {
  /** The search runs this long after the last keystroke (design 10.2). */
  const QUERY_WAIT_MS = 120;
  const WORDS = {
    'brain.dataModel.live.type.one': '{{name}} selected: {{count}} relationship',
    'brain.dataModel.live.type.other': '{{name}} selected: {{count}} relationships',
    'brain.dataModel.search.count.one': 'hit {{n}} of {{count}}',
    'brain.dataModel.search.count.other': 'hit {{n}} of {{count}}',
  };
  /** Each part of the page, by the element that holds it; the list first, so it is named the list wherever the tab puts it. */
  const PARTS: readonly (readonly [string, string])[] = [
    ['app-data-model-sr-list', 'list'], ['app-view-bar-search', 'search'], ['app-view-bar-switch', 'switches'], ['.dm-reset', 'reset'],
    ['.dm-fit', 'fit'], ['app-help-toggle', 'help'], ['.dm-left', 'left'], ['app-scene-3d', 'scene'], ['.dm-right', 'right'],
  ];

  beforeEach(() => {
    TestBed.resetTestingModule(); installLayout();
    const w = window as unknown as Record<string, unknown>, before = w['matchMedia'];
    w['matchMedia'] = (q: string) => ({ matches: q.includes('reduce'), media: q, addEventListener: () => undefined, removeEventListener: () => undefined });
    undo.push(() => { if (before === undefined) delete w['matchMedia']; else w['matchMedia'] = before; });
    windowOf(...WIDE);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    undo.push(() => vi.useRealTimers());
  });
  afterEach(() => { while (undo.length) undo.pop()!(); tabEl?.parentElement?.remove(); tabEl = null; });

  const cardOf = (el: HTMLElement, id: string): HTMLElement => {
    const c = boxOf(el, id);
    expect(c, `no box of ${id}`).toBeDefined();
    return c!;
  };
  const pick = (fixture: ComponentFixture<DataModelTabComponent>, el: HTMLElement, id: string): void => { press(cardOf(el, id)); fixture.detectChanges(); };
  const live = (el: HTMLElement): HTMLElement => {
    const regions = el.querySelectorAll<HTMLElement>('.dm-live');
    expect(regions, 'the tab has not exactly one live region').toHaveLength(1);
    return regions[0]!;
  };
  const said = (el: HTMLElement): string => (live(el).textContent ?? '').replace(/\s+/g, ' ').trim();
  /** A type's relationships in the model, by their count, both ways, a relationship to itself once (as the statistics panel counts them). */
  const relationshipsOf = (m: ErModel, type: string): number => m.relationships.filter((r) => r.from === type || r.to === type).reduce((s, r) => s + r.count, 0);

  it('a polite live region says each selection: the type\'s name and its relationships', () => {
    const m = yflowsErModel(), fixture = mount(m, {}, undefined, WORDS), el = fixture.nativeElement as HTMLElement;
    expect(live(el).getAttribute('aria-live')).toBe('polite');
    expect(said(el), 'the live region speaks before anything is selected').toBe('');
    for (const type of ['Phase', 'Gate']) {
      const n = relationshipsOf(m, type);
      expect(n, `premise: ${type} has more than one relationship`).toBeGreaterThan(1);
      pick(fixture, el, type);
      expect(said(el)).toBe(`${type} selected: ${n} relationships`);
    }
  });

  it('selecting the same item again after leaving it is said again: the region is emptied when the selection ends', () => {
    const fixture = mount(yflowsErModel(), {}, undefined, WORDS), el = fixture.nativeElement as HTMLElement;
    const first = (): string => { pick(fixture, el, 'Phase'); return said(el); };
    const sentence = first();
    expect(sentence, 'premise: the first selection is said').toContain('Phase selected');
    // the scene is one picture (Q-1118): Escape from the scene's own element, which holds the focus a box held
    const box = el.querySelector<HTMLElement>('app-scene-3d .scene')!;
    box.focus();
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    fixture.detectChanges();
    expect(el.querySelector('app-details-panel'), 'premise: Escape ended the selection').toBeNull();
    expect(said(el), 'the region still holds the sentence of a selection that ended').toBe('');
    expect(first(), 'the second selection of the same box is not said').toBe(sentence);
  });

  /**
   * Each step through the search's hits is said ONCE: by the search's count, a status on both tabs. The live region repeating it made a
   * screen reader say every step twice (bundle-431 lead review), so the region stays on the selection.
   */
  it('each step through the search\'s hits is said once, by the search\'s status: "hit 2 of 3"', () => {
    const fixture = mount(yflowsErModel(), {}, undefined, WORDS), el = fixture.nativeElement as HTMLElement;
    const f = el.querySelector<HTMLInputElement>('.dm-bar app-view-bar-search input[type="search"]')!;
    f.value = 'item';
    f.dispatchEvent(new Event('input', { bubbles: true }));
    vi.advanceTimersByTime(QUERY_WAIT_MS);
    fixture.detectChanges();
    expect(boxesOf(el).filter((c) => c.dataset['hit'] === '1'), 'premise: three hits').toHaveLength(3);
    for (const n of [2, 3]) {
      f.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
      fixture.detectChanges();
      const speaking = [...el.querySelectorAll<HTMLElement>('[role="status"], [aria-live]')]
        .filter((r) => (r.textContent ?? '').includes(`hit ${n} of 3`));
      expect(speaking.map((r) => r.className), `step ${n} is said by more or fewer than one region`).toHaveLength(1);
      expect(speaking[0]!.getAttribute('role'), 'the step is not said by the search\'s status').toBe('status');
    }
  });

  it('Tab walks the page in one order: search, switches, Reset view, Zoom to fit, "?", the left panel, the scene, the list, the right panel', () => {
    const fixture = mount(), el = fixture.nativeElement as HTMLElement;
    pick(fixture, el, 'Phase');
    const focusable = [...el.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]')]
      .filter((e) => e.getAttribute('tabindex') !== '-1' && !e.closest('[hidden], [inert]'));
    expect(focusable.filter((e) => Number(e.getAttribute('tabindex')) > 0), 'a positive tabindex reorders the page').toEqual([]);
    expect(focusable.filter((e) => e.classList.contains('scene')), 'the scene itself is a Tab stop (decision 24)').toEqual([]);
    const parts = focusable.map((e) => PARTS.find(([sel]) => e.closest(sel))?.[1] ?? `other:${e.tagName.toLowerCase()}.${e.className}`);
    const walk = parts.filter((p, i) => i === 0 || p !== parts[i - 1]);
    expect(walk).toEqual(['search', 'switches', 'reset', 'fit', 'help', 'left', 'scene', 'list', 'right']);
  });
});

describe('the Data model tab below 600 px: the phone view (Q-1060)', () => {
  /** The listeners the tab added to the phone's query, and its answer now; `fire` changes the answer as a resized window does. */
  const phone = { matches: false, added: [] as unknown[], removed: [] as unknown[] };
  const fire = (fixture: ComponentFixture<DataModelTabComponent>, matches: boolean): void => {
    phone.matches = matches;
    for (const fn of phone.added) (fn as (e: { matches: boolean }) => void)({ matches });
    fixture.detectChanges();
  };
  const pickInPicker = (fixture: ComponentFixture<DataModelTabComponent>, el: HTMLElement, name: string): void => {
    const select = el.querySelector<HTMLSelectElement>('app-data-model-phone-view select.pv-select')!;
    select.value = [...select.options].find((o) => o.textContent!.trim() === name)!.value;
    select.dispatchEvent(new Event('change'));
    fixture.detectChanges();
  };
  const centreOf = (el: HTMLElement): SVGGElement | null => el.querySelector<SVGGElement>('app-data-model-phone-view g.pv-box[aria-current="true"]');

  beforeEach(() => {
    TestBed.resetTestingModule(); installLayout();
    phone.matches = false; phone.added = []; phone.removed = [];
    const w = window as unknown as Record<string, unknown>, before = w['matchMedia'];
    w['matchMedia'] = (q: string) => q === PHONE_QUERY
      ? {
        get matches() { return phone.matches; }, media: q,
        addEventListener: (t: string, fn: unknown) => { if (t === 'change') phone.added.push(fn); },
        removeEventListener: (t: string, fn: unknown) => { if (t === 'change') phone.removed.push(fn); },
      }
      : { matches: q.includes('reduce'), media: q, addEventListener: () => undefined, removeEventListener: () => undefined };
    undo.push(() => { if (before === undefined) delete w['matchMedia']; else w['matchMedia'] = before; });
    windowOf(...WIDE);
  });
  afterEach(() => { while (undo.length) undo.pop()!(); tabEl?.parentElement?.remove(); tabEl = null; });

  it('below 600 px the phone view replaces the scene and its list; back above, the scene returns; the selection is kept both ways, and the model is read once', () => {
    let reads = 0;
    const fixture = mount(yflowsErModel(), { getErModel: () => { reads++; return of(yflowsErModel()); } });
    const el = fixture.nativeElement as HTMLElement;
    press(boxOf(el, 'Phase')!);
    fixture.detectChanges();
    fire(fixture, true);
    expect(el.querySelector('app-scene-3d'), 'the 3D scene is mounted on a phone').toBeNull();
    expect(el.querySelector('app-data-model-sr-list'), 'the hidden list is mounted on a phone').toBeNull();
    expect(el.querySelector('app-data-model-phone-view'), 'no phone view').not.toBeNull();
    expect(centreOf(el)?.querySelector('title')?.textContent, 'the selection was lost going narrow').toBe('Phase');
    fire(fixture, false);
    expect(el.querySelector('app-data-model-phone-view')).toBeNull();
    expect(boxOf(el, 'Phase')?.dataset['sel'], 'the selection was lost going wide').toBe('1');
    expect(reads, 'a width change read the model again').toBe(1);
  });

  it('opened on a phone: no scene, the stage first in the body, the statistics panel folded, no fixed height and no Zoom to fit', () => {
    phone.matches = true;
    const fixture = mount();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('app-scene-3d')).toBeNull();
    expect(el.querySelector('.dm-body')!.firstElementChild?.classList.contains('dm-stage'), 'the stage is not first in DOM order').toBe(true);
    expect(el.querySelector('.dm-stage app-data-model-phone-view')).not.toBeNull();
    expect(el.querySelector('.dm-left')!.classList.contains('collapsed'), 'the statistics panel starts open on a phone').toBe(true);
    expect(el.style.height, 'the tab takes a fixed height on a phone').toBe('');
    expect(el.querySelector('.dm-fit'), 'Zoom to fit is offered with no scene to frame').toBeNull();
  });

  it('a pick in the phone view selects and brings the details panel folded; Escape on the drawing leaves the selection', () => {
    phone.matches = true;
    const fixture = mount();
    const el = fixture.nativeElement as HTMLElement;
    pickInPicker(fixture, el, 'Phase');
    expect(el.querySelector('.dm-right'), 'no details panel for the pick').not.toBeNull();
    expect(el.querySelector('.dm-right')!.classList.contains('collapsed'), 'the details panel opens over the drawing on a phone').toBe(true);
    centreOf(el)!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    fixture.detectChanges();
    expect(el.querySelector('.dm-right'), 'Escape in the phone view kept the selection').toBeNull();
  });

  it('Escape in the right panel ends the selection and puts the focus on the phone view\'s picker (the drawing goes with the selection), never on the body', () => {
    phone.matches = true;
    const fixture = mount();
    const el = fixture.nativeElement as HTMLElement;
    pickInPicker(fixture, el, 'Phase');
    const chevron = el.querySelector<HTMLButtonElement>('.dm-right button.side-chevron')!;
    chevron.focus();
    expect(document.activeElement, 'premise: the focus is in the right panel').toBe(chevron);
    chevron.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    fixture.detectChanges();
    expect(el.querySelector('.dm-right'), 'Escape in the panel kept the selection').toBeNull();
    expect(document.activeElement, 'the focus is not on the type picker').toBe(el.querySelector('app-data-model-phone-view select.pv-select'));
  });

  it('a save after which the type picked is gone leaves the selection, though no scene is there to say so, and puts the focus on the picker', () => {
    phone.matches = true;
    const answers = ['OnlyA', 'Renamed'].map((type) => modelOf('any', type, 2));
    const fixture = mount(answers[0], { getErModel: () => of(answers.shift()!) }), el = fixture.nativeElement as HTMLElement, spaceId = fixture.componentInstance.spaceId();
    const saved = (type: string): void => { TestBed.inject(BrainStore).spaceMeta.set({ spaceId, typeSchemas: { entity: { [type]: {} } } } as SpaceMetaResponse); fixture.detectChanges(); };
    saved('OnlyA');
    pickInPicker(fixture, el, 'OnlyA');
    el.querySelector<HTMLButtonElement>('.dm-right button.side-chevron')!.focus();
    expect(centreOf(el), 'premise: the type is picked').not.toBeNull();
    saved('Renamed');
    expect(answers, 'premise: the model was read again').toEqual([]);
    expect(el.querySelector('.dm-right'), 'the details of a type that is gone still stand').toBeNull();
    expect(document.activeElement, 'the focus is not on the type picker').toBe(el.querySelector('app-data-model-phone-view select.pv-select'));
  });

  describe('a focus inside the tab survives the window crossing 600 px, never on the body (review 1060 #6)', () => {
    it('going narrow with a box selected and focused: the phone view\'s selected box', () => {
      const fixture = mount();
      const el = fixture.nativeElement as HTMLElement;
      press(boxOf(el, 'Phase')!); fixture.detectChanges();
      // the scene is one picture (Q-1118): the box's focus is its item in the keyboard list
      (el.querySelector<HTMLElement>('app-data-model-sr-list [aria-current="true"]') ?? el.querySelector<HTMLElement>('app-data-model-sr-list button'))!.focus();
      expect(el.contains(document.activeElement), 'premise: the focus is in the tab').toBe(true);
      fire(fixture, true);
      fixture.detectChanges();
      expect(document.activeElement, 'the focus fell to the body going narrow').toBe(centreOf(el));
    });

    it('going narrow with nothing selected: the type picker', () => {
      const fixture = mount();
      const el = fixture.nativeElement as HTMLElement;
      el.querySelector<HTMLElement>('.scene')!.focus();
      expect(el.contains(document.activeElement), 'premise: the focus is in the tab').toBe(true);
      fire(fixture, true);
      fixture.detectChanges();
      expect(document.activeElement).toBe(el.querySelector('app-data-model-phone-view select.pv-select'));
    });

    it('going wide from the phone view\'s box: the scene\'s selected card', () => {
      phone.matches = true;
      const fixture = mount();
      const el = fixture.nativeElement as HTMLElement;
      pickInPicker(fixture, el, 'Phase');
      centreOf(el)!.focus();
      expect(document.activeElement, 'premise: the focus is on the phone view\'s box').toBe(centreOf(el));
      fire(fixture, false);
      fixture.detectChanges();
      const item = [...el.querySelectorAll<HTMLElement>('app-data-model-sr-list li')].find((li) => /^Phase(?![\w-])/.test((li.textContent ?? '').trim()));
      expect(!!item && item.contains(document.activeElement), `the focus fell to ${document.activeElement?.tagName} going wide, not the selected box's item in the list`).toBe(true);
    });

    it('a focus outside the tab stays where it is', () => {
      const outside = document.createElement('button');
      document.body.appendChild(outside);
      const fixture = mount();
      outside.focus();
      fire(fixture, true);
      fixture.detectChanges();
      expect(document.activeElement).toBe(outside);
      outside.remove();
    });
  });

  it('a flip each way asks the API nothing and sends no request: the panels drawn again read what the tab holds (review 1060, unproven)', () => {
    const calls: string[] = [];
    const stats = new Subject<never>();
    vi.useFakeTimers();
    try {
      const fixture = mount(yflowsErModel(), {
        getErModel: () => { calls.push('getErModel'); return of(yflowsErModel()); },
        getEntityTypeStats: (_s: string, type: string) => { calls.push(`getEntityTypeStats ${type}`); return stats; },
      });
      const el = fixture.nativeElement as HTMLElement;
      const http = TestBed.inject(HttpTestingController);
      press(boxOf(el, 'Phase')!);
      fixture.detectChanges();
      vi.advanceTimersByTime(5_000);
      const before = [...calls];
      expect(before, 'premise: the selection asked its statistics').toContain('getEntityTypeStats Phase');
      for (const m of [true, false, true, false]) { fire(fixture, m); vi.advanceTimersByTime(5_000); fixture.detectChanges(); }
      expect(calls, 'a flip asked the API again').toEqual(before);
      http.verify();
    } finally {
      vi.useRealTimers();
    }
  });

  it('the change listener is removed, the same function, when the tab goes', () => {
    const fixture = mount();
    expect(phone.added, 'the tab does not follow the phone query').toHaveLength(1);
    fixture.destroy();
    expect(phone.removed).toEqual(phone.added);
  });

  it('the styles build their phone block from the one constant', () => {
    const styles = (DataModelTabComponent as unknown as { ɵcmp: { styles: string[] } }).ɵcmp.styles.join('\n').replace(/\s+/g, '');
    expect(styles).toContain(`@media${PHONE_QUERY.replace(/\s+/g, '')}`);
  });
});
