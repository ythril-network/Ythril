/**
 * The Data model tab fills the window under the bar with no page scroll, and the scene refits when the window changes (D-96, Q-1053, row C2):
 * the tab takes the height from its top to the window's bottom, less whatever the page puts below it, and the scene frames every box inside its
 * own size with the fit margin, at 1280x900, 1600x1000 and 1100x700 and again after a resize.
 *
 * jsdom lays nothing out, so the window size, the tab's top, the page's height and the scene's size are stubbed as a browser would report them.
 */
import { TestBed, ComponentFixture } from '@angular/core/testing';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { of } from 'rxjs';
import { BrainApi } from '../../core/brain-api.service';
import { getTranslocoModule } from '../../testing/transloco-testing';
import { DataModelTabComponent } from './data-model-tab.component';
import { yflowsErModel } from './data-model/er-model.fixture';
import { FIT_MARGIN, OPEN_ZOOM_MAX } from './data-model/look-defaults';

/** Where the tab starts on the page (the app's header, the Brain's space chips and tab strip), and what the page puts below it, px. */
const TAB_TOP = 150, BELOW = 16;
const layout = { w: 0, h: 0 };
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
  stub(window, 'innerWidth', () => layout.w);
  stub(window, 'innerHeight', () => layout.h);
  const rect = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement): DOMRect {
    if (this === tabEl) {
      const height = parseFloat(this.style.height) || 0;
      return { top: TAB_TOP, left: 0, width: layout.w, height, bottom: TAB_TOP + height, right: layout.w, x: 0, y: TAB_TOP, toJSON: () => ({}) } as DOMRect;
    }
    return rect.call(this);
  };
  undo.push(() => { HTMLElement.prototype.getBoundingClientRect = rect; });
  const tabHeight = (): number => (tabEl ? parseFloat(tabEl.style.height) || 0 : 0);
  // The page: everything above the tab, the tab, and what the page puts below it.
  // As a browser reports it: never less than the window's height, however short the content (a page shorter than the window does not scroll).
  stub(document.documentElement, 'scrollHeight', () => Math.max(layout.h, TAB_TOP + tabHeight() + BELOW));
  const bar = (): number => document.querySelector<HTMLElement>('.dm-bar') ? BAR_H : 0;
  stub(HTMLElement.prototype, 'clientWidth', function (this: HTMLElement) { return this.classList?.contains('scene') ? layout.w : 0; } as never);
  stub(HTMLElement.prototype, 'clientHeight', function (this: HTMLElement) { return this.classList?.contains('scene') ? Math.max(0, tabHeight() - bar()) : 0; } as never);
}

function mount(): ComponentFixture<DataModelTabComponent> {
  TestBed.configureTestingModule({
    imports: [DataModelTabComponent, getTranslocoModule()],
    providers: [{ provide: BrainApi, useValue: { getErModel: () => of(yflowsErModel()) } }],
  });
  const fixture = TestBed.createComponent(DataModelTabComponent);
  fixture.componentRef.setInput('spaceId', 'y-flows');
  tabEl = fixture.nativeElement as HTMLElement;
  // What the page puts below the tab: its container's bottom padding.
  const page = document.createElement('main');
  page.style.paddingBottom = `${BELOW}px`;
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
const BAR_H = 40;

/** Every drawn box lies inside the scene, with the fit margin on each side (half a pixel of rounding allowed). */
function expectFramed(el: HTMLElement, w: number, h: number): void {
  const boxes = [...el.querySelectorAll<HTMLElement>('.world .card')];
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
  const zoom = Number(el.querySelector<HTMLElement>('.world')!.dataset['zoom']);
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

  it('refits on resize: a smaller window gives a shorter tab and the boxes framed again', () => {
    windowOf(...WIDE);
    const fixture = mount();
    const el = fixture.nativeElement as HTMLElement;
    const before = el.querySelector<HTMLElement>('.world')!.style.transform;
    windowOf(...NARROW);
    window.dispatchEvent(new Event('resize'));
    fixture.detectChanges();
    fixture.detectChanges();
    const [w, h] = NARROW;
    expect(parseFloat(el.style.height)).toBe(h - TAB_TOP - BELOW);
    expect(el.querySelector<HTMLElement>('.world')!.style.transform, 'the camera did not refit').not.toBe(before);
    expectFramed(el, w, h - TAB_TOP - BELOW - BAR_H);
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
  const button = (el: HTMLElement, cls: string): HTMLButtonElement => el.querySelector<HTMLButtonElement>(`.dm-bar button.${cls}`)!;

  it('Reset view brings back the opening view', () => {
    windowOf(...WIDE);
    const fixture = mount();
    const el = fixture.nativeElement as HTMLElement;
    const opening = el.querySelector<HTMLElement>('.world')!.style.transform;
    moveAway(el);
    fixture.detectChanges();
    expect(el.querySelector<HTMLElement>('.world')!.style.transform, 'the camera did not move').not.toBe(opening);
    expect(button(el, 'dm-reset'), 'the bar has no Reset view').not.toBeNull();
    button(el, 'dm-reset').click();
    fixture.detectChanges();
    expect(el.querySelector<HTMLElement>('.world')!.style.transform, 'Reset view did not bring back the opening view').toBe(opening);
  });

  it('Zoom to fit frames the drawn boxes with the fit margin from where the camera is turned', () => {
    windowOf(...WIDE);
    const fixture = mount();
    const el = fixture.nativeElement as HTMLElement;
    moveAway(el);
    fixture.detectChanges();
    const turned = el.querySelector<HTMLElement>('.world')!.dataset['turn'];
    expect(button(el, 'dm-fit'), 'the bar has no Zoom to fit').not.toBeNull();
    button(el, 'dm-fit').click();
    fixture.detectChanges();
    expect(el.querySelector<HTMLElement>('.world')!.dataset['turn'], 'Zoom to fit turned the camera').toBe(turned);
    const [w, h] = WIDE;
    expectFramed(el, w, h - TAB_TOP - BELOW - BAR_H);
  });
});
