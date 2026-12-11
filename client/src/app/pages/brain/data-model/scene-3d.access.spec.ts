/**
 * The Data model scene can be used from the keyboard, speaks its words in the reader's language, keeps up with its own size and takes the pointer one
 * camera move per frame (D-96, the Q-1054 and Q-1053 reviews):
 *
 * - the scene takes focus and the boxes are one Tab stop (bundle-431, Q-1059; design 9.2): Tab enters at the selected box or the first drawn one in
 *   the list's order, plain arrows move between the drawn boxes in that order and leave the camera, Shift and an arrow still turn it;
 * - Enter or Space on a box selects it, the help says so, and no picture role holds a button;
 * - the "enum" mark and the required "*" are words in en, de and pl, and the "*" has a name a screen reader reads;
 * - a change of the scene's own size (the help opening, the sidebar collapsing) is measured once per frame, rebuilds a selection's plane, and the
 *   observer is let go when the scene goes;
 * - a burst of pointer moves is one camera move at the next frame, a press released outside the scene is no drag, and the last move is not lost to
 *   a release between two frames.
 */
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { CLIENT_ROOT } from '../../../testing/tracked-sources';
import { getTranslocoModule } from '../../../testing/transloco-testing';
import type { ErModel } from '../../../core/er-model.types';
import { Scene3dComponent } from './scene-3d.component';
import { yflowsErModel } from './er-model.fixture';
import { DRAG_DEGREES_PER_PX } from './look-defaults';
import { KIND_KEYS, kindId, sceneModelOf } from './er-scene-model';
import { focusOf } from './selection';
import { placeScene } from './scene-geometry';
import { VIEW_H, VIEW_W, camOf, cardOf, cards, mountScene, stubFrames, stubMotion } from './scene-test-harness';

const undo: (() => void)[] = [];
const ANGLE_DIGITS = 2, ZOOM_DIGITS = 3;
const PICK = 'Phase';
const BURST = 5, STEP_PX = 20;
const LEFT_BUTTON = 1;

const words = (lang: string): Record<string, string> => JSON.parse(readFileSync(resolve(CLIENT_ROOT, `public/assets/i18n/${lang}.json`), 'utf8')) as Record<string, string>;

/** The scene element's size, as the spec sets it now (jsdom lays nothing out); reads of its width are counted. */
const size = { w: VIEW_W, h: VIEW_H, reads: 0 };
function stubSize(): () => void {
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
  Object.defineProperty(proto, 'clientWidth', { configurable: true, get() { const s = (this as HTMLElement).classList?.contains('scene'); if (s) size.reads++; return s ? size.w : 0; } });
  Object.defineProperty(proto, 'clientHeight', { configurable: true, get() { return (this as HTMLElement).classList?.contains('scene') ? size.h : 0; } });
  return () => { delete proto['clientWidth']; delete proto['clientHeight']; };
}

/** A ResizeObserver the spec drives: the elements observed, the callbacks, and how many were let go. */
const observer = { watched: [] as Element[], callbacks: [] as (() => void)[], disconnected: 0 };
function stubObserver(): () => void {
  const g = globalThis as unknown as Record<string, unknown>, before = g['ResizeObserver'];
  observer.watched = []; observer.callbacks = []; observer.disconnected = 0;
  g['ResizeObserver'] = class { constructor(cb: () => void) { observer.callbacks.push(cb); } observe(el: Element): void { observer.watched.push(el); } unobserve(): void { /* unused */ } disconnect(): void { observer.disconnected++; } };
  return () => { if (before === undefined) delete g['ResizeObserver']; else g['ResizeObserver'] = before; };
}
const resized = (): void => observer.callbacks.forEach((cb) => cb());

const key = (target: Element, k: string): void => { target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); };
const selected = (el: HTMLElement): string[] => cards(el).filter((c) => c.classList.contains('sel')).map((c) => c.dataset['node']!);
/** The boxes Tab stops on. */
const stops = (el: HTMLElement): string[] => cards(el).filter((c) => c.getAttribute('tabindex') === '0').map((c) => c.dataset['node']!);
/**
 * The drawn boxes in the order of the tab's list (design 9.2, 9.10): types by their count, most first, then by name; then the kind boxes in their
 * placing order. Read from the fixture's model, not from the scene, so a scene that orders them otherwise fails.
 */
function listOrder(el: HTMLElement): string[] {
  const m = yflowsErModel(), count = new Map(m.entityTypes.map((t) => [t.type, t.count]));
  const drawn = cards(el).map((c) => c.dataset['node']!);
  const types = drawn.filter((id) => !KIND_KEYS.some((k) => kindId(k) === id))
    .sort((a, b) => (count.get(b) ?? 0) - (count.get(a) ?? 0) || (a < b ? -1 : a > b ? 1 : 0));
  return [...types, ...KIND_KEYS.map(kindId).filter((id) => drawn.includes(id))];
}

describe('the scene from the keyboard', () => {
  beforeEach(() => { TestBed.resetTestingModule(); size.w = VIEW_W; size.h = VIEW_H; undo.push(stubSize(), stubMotion(true)); });
  afterEach(() => { while (undo.length) undo.pop()!(); });

  it('the boxes are one Tab stop: Tab enters at the first drawn box in list order, every other box takes focus by the arrow keys', () => {
    const { el } = mountScene();
    expect(el.querySelector('.scene')!.getAttribute('tabindex'), 'the scene cannot be focused').toBe('0');
    expect(stops(el), 'more or fewer than one box takes Tab').toEqual([listOrder(el)[0]]);
    const loose = cards(el).filter((c) => c.getAttribute('tabindex') !== '0' && c.getAttribute('tabindex') !== '-1').map((c) => c.dataset['node']);
    expect(loose, 'a box cannot be focused at all').toEqual([]);
  });

  it('an admin\'s boxes are still one Tab stop: the pencils inside the boxes take no Tab, the details panel\'s pencil is the keyboard way in (drive finding 2)', () => {
    const { fixture, el } = mountScene();
    fixture.componentRef.setInput('canEdit', true);
    fixture.detectChanges();
    const pencils = [...el.querySelectorAll<HTMLElement>('.world .pen')];
    expect(pencils.length, 'premise: an admin\'s boxes carry pencils').toBeGreaterThan(1);
    for (const p of pencils) expect(p.getAttribute('tabindex'), `${p.getAttribute('aria-label')}: the pencil is a Tab stop`).toBe('-1');
    // everything inside the world that Tab reaches: a native control or a tabindex that is not -1
    const reached = [...el.querySelectorAll<HTMLElement>('.world button, .world a[href], .world input, .world select, .world textarea, .world [tabindex]')]
      .filter((n) => n.getAttribute('tabindex') !== '-1');
    expect(reached.map((n) => n.dataset['node'] ?? n.className), 'more or fewer than one stop among the boxes').toEqual([listOrder(el)[0]]);
  });

  it('Tab enters at the selected box', () => {
    const { fixture, el } = mountScene();
    const pick = listOrder(el)[2]!;
    cardOf(el, pick).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    fixture.detectChanges();
    expect(selected(el), 'premise: the click selected the box').toEqual([pick]);
    expect(stops(el), 'the Tab stop is not on the selected box').toEqual([pick]);
  });

  it('every box takes focus by the arrow keys: plain arrows move between drawn boxes in list order and leave the camera, Shift and an arrow turn it', () => {
    const { fixture, el } = mountScene();
    const order = listOrder(el), cam = (): string => JSON.stringify(camOf(el));
    const at = (i: number, why: string): void => {
      expect(document.activeElement, `${why}: the focus is not on ${order[i]}`).toBe(cardOf(el, order[i]!));
      expect(stops(el), `${why}: the Tab stop did not follow the focus`).toEqual([order[i]]);
    };
    cardOf(el, order[0]!).focus();
    const before = cam();
    for (const [k, i] of [['ArrowRight', 1], ['ArrowDown', 2], ['ArrowLeft', 1], ['ArrowUp', 0]] as const) {
      key(document.activeElement!, k);
      fixture.detectChanges();
      at(i, k);
    }
    expect(cam(), 'a plain arrow moved the camera').toBe(before);
    expect(selected(el), 'a plain arrow selected a box').toEqual([]);
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true, cancelable: true }));
    fixture.detectChanges();
    expect(camOf(el).turn, 'Shift and an arrow no longer turn the camera').not.toBe(JSON.parse(before).turn);
    at(0, 'Shift+ArrowRight');
  });

  it('Alt with a camera key is the browser\'s, as it is on a focused box: Alt and + zoom nothing, plain + does (Q-1109 review B2)', () => {
    const { fixture, el } = mountScene();
    const press = (init: KeyboardEventInit): void => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true, cancelable: true, ...init }));
      fixture.detectChanges();
    };
    const zoom0 = camOf(el).zoom;
    press({ altKey: true });
    expect(camOf(el).zoom, 'Alt and + zoomed the camera').toBe(zoom0);
    press({});
    expect(camOf(el).zoom, 'premise: plain + zooms').toBeGreaterThan(zoom0);
  });

  it('Enter or Space on a focused box selects it, Escape leaves it', () => {
    const { fixture, el } = mountScene();
    key(cardOf(el, PICK), 'Enter');
    fixture.detectChanges();
    expect(selected(el), 'Enter did not select the box').toEqual([PICK]);
    key(cardOf(el, PICK), 'Escape');
    fixture.detectChanges();
    expect(selected(el), 'Escape did not leave the selection').toEqual([]);
    key(cardOf(el, PICK), ' ');
    fixture.detectChanges();
    expect(selected(el), 'Space did not select the box').toEqual([PICK]);
  });

  it('Enter on the pencil inside a box edits the type and does not select the box', () => {
    const { fixture, el } = mountScene();
    fixture.componentRef.setInput('canEdit', true);
    fixture.detectChanges();
    const edited: string[] = [];
    fixture.componentInstance.editType.subscribe((t) => edited.push(t));
    key(cardOf(el, PICK).querySelector('.pen')!, 'Enter');
    fixture.detectChanges();
    expect(edited).toEqual([PICK]);
    expect(selected(el), 'the pencil selected its box').toEqual([]);
  });

  it('no element with the picture role holds a button or anything that takes focus, and one carries the scene label', () => {
    const { el } = mountScene();
    const pictures = [...el.querySelectorAll<HTMLElement>('[role="img"]')];
    expect(pictures.find((p) => p.getAttribute('aria-label') === 'brain.dataModel.sceneLabel'), 'no picture carries the scene label').toBeDefined();
    for (const p of pictures) expect(p.querySelector('button, [tabindex], a[href], input'), `a picture holds an interactive element: ${p.className}`).toBeNull();
  });

  it('the help says how to select a box from the keyboard, in every language', () => {
    for (const lang of ['en', 'de', 'pl']) {
      const help = words(lang)['brain.dataModel.cameraHelp']!;
      expect(help, `${lang}: the camera help does not name Enter`).toMatch(/Enter/);
      expect(help, `${lang}: the camera help does not name Space`).toMatch(/Spacebar|Leertaste|odstępu/);
    }
  });

  it('the help names + and - as the zoom keys, in every language', () => {
    for (const lang of ['en', 'de', 'pl']) {
      const help = words(lang)['brain.dataModel.cameraHelp']!;
      expect(help, `${lang}: the camera help does not name the + key`).toMatch(/\+/);
      expect(help, `${lang}: the camera help does not name the - key with a hyphen (the key camera.ts reads, not U+2212)`).toMatch(/(^|[\s(])-([\s),.]|$)/);
    }
  });
});

describe('the scene speaks the reader\'s language', () => {
  beforeEach(() => { TestBed.resetTestingModule(); size.w = VIEW_W; size.h = VIEW_H; undo.push(stubSize(), stubMotion(true)); });
  afterEach(() => { while (undo.length) undo.pop()!(); });

  const withEnum = (): ErModel => {
    const m = yflowsErModel();
    m.entityTypes[0]!.properties = [{ name: 'status', type: 'string', required: true, enumValues: ['open', 'closed'] }];
    return m;
  };

  it('the enum mark is a translated word and the required "*" has a name', () => {
    TestBed.configureTestingModule({ imports: [Scene3dComponent, getTranslocoModule()] });
    const fixture = TestBed.createComponent(Scene3dComponent);
    fixture.componentRef.setInput('model', withEnum());
    fixture.detectChanges();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('.row .en')!.textContent, 'the enum mark is a literal, not a key').toBe('brain.dataModel.enumMark');
    const star = el.querySelector<HTMLElement>('.row .rq')!;
    expect(star.getAttribute('aria-label'), 'the required "*" has no accessible name').toBe('brain.dataModel.requiredMark');
  });

  it('both marks have words in en, de and pl', () => {
    for (const lang of ['en', 'de', 'pl']) {
      const w = words(lang);
      for (const k of ['brain.dataModel.enumMark', 'brain.dataModel.requiredMark']) expect(w[k]?.trim(), `${lang} has no ${k}`).toBeTruthy();
    }
    expect(words('en')['brain.dataModel.enumMark']).toBe('enum');
  });
});

describe('the scene keeps up with its own size', () => {
  beforeEach(() => { TestBed.resetTestingModule(); size.w = VIEW_W; size.h = VIEW_H; undo.push(stubSize(), stubMotion(true), stubObserver()); });
  afterEach(() => { while (undo.length) undo.pop()!(); });

  it('watches the scene element and lets it go when the scene is destroyed', () => {
    const { fixture, el } = mountScene();
    expect(observer.watched, 'the scene watches nothing').toEqual([el.querySelector('.scene')]);
    fixture.destroy();
    expect(observer.disconnected, 'the observer outlives the scene').toBe(1);
  });

  it('a burst of size changes is measured once, at the next frame, and the boxes are framed again', () => {
    const frames = stubFrames();
    undo.push(frames.undo);
    const { fixture, el } = mountScene();
    const before = el.querySelector<HTMLElement>('.world')!.style.transform, reads = size.reads;
    size.w = 900; size.h = 500;
    for (let i = 0; i < BURST; i++) resized();
    expect(size.reads, 'the scene measured before the frame').toBe(reads);
    frames.flush();
    fixture.detectChanges();
    expect(size.reads - reads, 'a burst of size changes was not one measure').toBe(1);
    expect(el.querySelector<HTMLElement>('.world')!.style.transform, 'the boxes were not framed again').not.toBe(before);
  });

  it('a selection\'s plane is built again for the new size', () => {
    const frames = stubFrames();
    undo.push(frames.undo);
    const { fixture, el } = mountScene();
    const scene = sceneModelOf(yflowsErModel()), home = placeScene(scene), sel = { kind: 'type', id: PICK } as const;
    const zoomAt = (w: number, h: number): number => focusOf(scene, home, sel, { width: w, height: h }).camera.zoom;
    const SMALL = { w: 700, h: 420 };
    expect(zoomAt(SMALL.w, SMALL.h), 'the spec\'s sizes give the plane the same zoom, so it proves nothing').not.toBeCloseTo(zoomAt(VIEW_W, VIEW_H), ZOOM_DIGITS);
    cardOf(el, PICK).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    fixture.detectChanges();
    expect(camOf(el).zoom).toBeCloseTo(zoomAt(VIEW_W, VIEW_H), ZOOM_DIGITS);
    size.w = SMALL.w; size.h = SMALL.h;
    resized();
    frames.flush();
    fixture.detectChanges();
    expect(camOf(el).zoom, 'the plane still has the zoom of the old size').toBeCloseTo(zoomAt(SMALL.w, SMALL.h), ZOOM_DIGITS);
  });

  it('a size change leaves a camera the reader has turned away from the plane where it is', () => {
    const frames = stubFrames();
    undo.push(frames.undo);
    const { fixture, el } = mountScene();
    cardOf(el, PICK).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    key(document.body, ']');
    fixture.detectChanges();
    const turned = camOf(el);
    size.w = 700; size.h = 420;
    resized();
    frames.flush();
    fixture.detectChanges();
    expect([camOf(el).turn, camOf(el).tilt], 'the camera was turned back to the plane').toEqual([turned.turn, turned.tilt]);
  });
});

describe('the pointer moves the camera once per frame', () => {
  beforeEach(() => { TestBed.resetTestingModule(); size.w = VIEW_W; size.h = VIEW_H; undo.push(stubSize(), stubMotion(true)); });
  afterEach(() => { while (undo.length) undo.pop()!(); });

  const at = (x: number, type: string, buttons: number): MouseEvent => new MouseEvent(type, { bubbles: true, button: 0, buttons, clientX: x, clientY: 0 });
  const turnOf = (el: HTMLElement): number => camOf(el).turn;

  it('a burst of moves is one camera update at the next frame, with every move counted', () => {
    const frames = stubFrames();
    undo.push(frames.undo);
    const { fixture, el } = mountScene();
    const scene = el.querySelector('.scene')!, t0 = turnOf(el);
    scene.dispatchEvent(at(0, 'pointerdown', LEFT_BUTTON));
    for (let i = 1; i <= BURST; i++) scene.dispatchEvent(at(i * STEP_PX, 'pointermove', LEFT_BUTTON));
    fixture.detectChanges();
    expect(turnOf(el), 'the camera moved on the pointer event, not at the frame').toBe(t0);
    frames.flush();
    fixture.detectChanges();
    expect(turnOf(el) - t0).toBeCloseTo(BURST * STEP_PX * DRAG_DEGREES_PER_PX, ANGLE_DIGITS);
  });

  it('releasing between two frames does not lose the last moves', () => {
    const frames = stubFrames();
    undo.push(frames.undo);
    const { fixture, el } = mountScene();
    const scene = el.querySelector('.scene')!, t0 = turnOf(el);
    scene.dispatchEvent(at(0, 'pointerdown', LEFT_BUTTON));
    for (let i = 1; i <= BURST; i++) scene.dispatchEvent(at(i * STEP_PX, 'pointermove', LEFT_BUTTON));
    scene.dispatchEvent(at(BURST * STEP_PX, 'pointerup', 0));
    fixture.detectChanges();
    expect(turnOf(el) - t0, 'the release dropped the pending moves').toBeCloseTo(BURST * STEP_PX * DRAG_DEGREES_PER_PX, ANGLE_DIGITS);
  });

  it('a press released outside the scene before the drag threshold is no drag: the next move with no button down turns nothing', () => {
    const frames = stubFrames();
    undo.push(frames.undo);
    const { fixture, el } = mountScene();
    const scene = el.querySelector('.scene')!, t0 = turnOf(el);
    scene.dispatchEvent(at(0, 'pointerdown', LEFT_BUTTON));
    // the button was let go outside the scene: no pointerup arrived, and the pointer comes back over it with no button down
    for (let i = 1; i <= BURST; i++) scene.dispatchEvent(at(i * STEP_PX, 'pointermove', 0));
    frames.flush();
    fixture.detectChanges();
    expect(turnOf(el), 'a stale press went on dragging the camera').toBe(t0);
  });
});
