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
  const bar = (): number => document.querySelector<HTMLElement>('.dm-bar') ? 40 : 0;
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

/** Every drawn box lies inside the scene, with the fit margin on each side (half a pixel of rounding allowed). */
function expectFramed(el: HTMLElement, w: number, h: number): void {
  const boxes = [...el.querySelectorAll<HTMLElement>('.world .card')];
  expect(boxes.length, 'no box is drawn').toBeGreaterThan(0);
  const n = (b: HTMLElement, k: string): number => Number(b.dataset[k]);
  const left = Math.min(...boxes.map((b) => n(b, 'sx') - n(b, 'w') / 2)), right = Math.max(...boxes.map((b) => n(b, 'sx') + n(b, 'w') / 2));
  const top = Math.min(...boxes.map((b) => n(b, 'sy') - n(b, 'h') / 2)), bottom = Math.max(...boxes.map((b) => n(b, 'sy') + n(b, 'h') / 2));
  expect(left, 'a box sticks out on the left').toBeGreaterThanOrEqual(FIT_MARGIN - 0.5);
  expect(right, 'a box sticks out on the right').toBeLessThanOrEqual(w - FIT_MARGIN + 0.5);
  expect(top, 'a box sticks out at the top').toBeGreaterThanOrEqual(FIT_MARGIN - 0.5);
  expect(bottom, 'a box sticks out at the bottom').toBeLessThanOrEqual(h - FIT_MARGIN + 0.5);
  // fills: the boxes span the scene on one axis up to the margins, unless the zoom stopped at its upper bound
  const spanX = (right - left) / (w - 2 * FIT_MARGIN), spanY = (bottom - top) / (h - 2 * FIT_MARGIN);
  const zoom = Number(el.querySelector<HTMLElement>('.world')!.dataset['zoom']);
  if (zoom < OPEN_ZOOM_MAX - 1e-3) expect(Math.max(spanX, spanY), 'the boxes do not fill the scene').toBeGreaterThan(0.97);
}

describe('the Data model tab fills the window (C2)', () => {
  beforeEach(() => { TestBed.resetTestingModule(); installLayout(); });
  afterEach(() => { while (undo.length) undo.pop()!(); tabEl?.parentElement?.remove(); tabEl = null; });

  for (const [w, h] of [[1280, 900], [1600, 1000], [1100, 700]] as const) {
    it(`at ${w}x${h} the tab reaches the window's bottom with no page scroll, and the scene frames every box`, () => {
      windowOf(w, h);
      const fixture = mount();
      const el = fixture.nativeElement as HTMLElement;
      expect(parseFloat(el.style.height), 'the tab does not end at the window bottom').toBe(h - TAB_TOP - BELOW);
      expect(document.documentElement.scrollHeight, 'the page scrolls').toBeLessThanOrEqual(h);
      expectFramed(el, w, h - TAB_TOP - BELOW - 40);
    });
  }

  it('refits on resize: a smaller window gives a shorter tab and the boxes framed again', () => {
    windowOf(1600, 1000);
    const fixture = mount();
    const el = fixture.nativeElement as HTMLElement;
    const before = el.querySelector<HTMLElement>('.world')!.style.transform;
    windowOf(1100, 700);
    window.dispatchEvent(new Event('resize'));
    fixture.detectChanges();
    fixture.detectChanges();
    expect(parseFloat(el.style.height)).toBe(700 - TAB_TOP - BELOW);
    expect(el.querySelector<HTMLElement>('.world')!.style.transform, 'the camera did not refit').not.toBe(before);
    expectFramed(el, 1100, 700 - TAB_TOP - BELOW - 40);
  });
});
