/**
 * The Data model scene can be used from the keyboard, speaks its words in the reader's language, keeps up with its own size and takes the pointer one
 * camera move per frame (D-96, the Q-1054 and Q-1053 reviews):
 *
 * - the scene is no Tab stop since it is one picture (Q-1118, V5, decision 24; the drive's V4 found it still was) and a script can still focus it;
 *   the keyboard reaches the boxes through the list after it, the box whose item holds focus is marked on the canvas, and Shift and an arrow still turn the camera;
 * - a click selects a box, Escape leaves it, the pencil drawn on a box edits its type, the help says how, and no picture role holds a button;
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
import { BOX_W, DRAG_DEGREES_PER_PX, HEAD_H } from './look-defaults';
import { HALF } from './vec3';
import { KIND_KEYS, kindId, sceneModelOf } from './er-scene-model';
import { focusOf } from './selection';
import { placeScene } from './scene-geometry';
import { VIEW_H, VIEW_W, camOf, cardOf, cards, clickAt, clickBox, faceTexts, hoverAt, installSceneGl, mountScene, stubFrames, stubMotion } from './scene-test-harness';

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
const selected = (el: HTMLElement): string[] => cards(el).filter((c) => c.dataset['sel'] === '1').map((c) => c.dataset['node']!);
/** Everything inside the scene that Tab reaches: a native control or a tabindex that is not -1, the scene's own element included (the shelf of unjoined kinds is a control of its own, as before). */
const stops = (el: HTMLElement): HTMLElement[] => [...el.querySelectorAll<HTMLElement>('.scene, .scene button, .scene a[href], .scene input, .scene select, .scene textarea, .scene [tabindex]')]
  .filter((n) => n.getAttribute('tabindex') !== '-1' && !n.closest('.scene-hook') && !n.closest('.shelf'));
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

  // The scene is one picture (Q-1118, V5): the keyboard reaches the boxes through the list after the scene (sr-list.component.spec.ts holds
  // its Tab stop, arrows, Enter and the selection's stop), and the scene itself is one stop with nothing inside it that Tab reaches.
  it('the scene is no Tab stop (decision 24, drive V4): nothing in it takes Tab, a script can still focus it (Retry does), and the canvas is hidden from a screen reader', () => {
    const { el } = mountScene();
    const scene = el.querySelector<HTMLElement>('.scene')!;
    expect(scene.getAttribute('tabindex'), 'the scene is in the Tab order').toBe('-1');
    expect(stops(el).map((n) => n.className), 'something in the scene takes Tab').toEqual([]);
    scene.focus();
    expect(document.activeElement, 'a script cannot focus the scene').toBe(scene);
    expect(cards(el).length, 'premise: no box is drawn').toBeGreaterThan(1);
    expect(el.querySelector('canvas')!.getAttribute('aria-hidden'), 'the canvas is read out').toBe('true');
  });

  it('an admin\'s scene is still no Tab stop: the pencils drawn on the boxes take no Tab, the details panel\'s pencil is the keyboard way in (drive finding 2)', () => {
    const { fixture, el } = mountScene();
    fixture.componentRef.setInput('canEdit', true);
    fixture.detectChanges();
    expect(cards(el).filter((c) => c.dataset['pen']).length, 'premise: an admin\'s boxes carry pencils').toBeGreaterThan(1);
    expect(stops(el).length, 'something in the scene takes Tab').toBe(0);
  });

  it('the box whose list item holds focus is marked on the canvas, and only that one', () => {
    const { fixture, el } = mountScene();
    const id = listOrder(el)[2]!;
    fixture.componentRef.setInput('focused', id);
    fixture.detectChanges();
    expect(cards(el).filter((c) => c.dataset['focused'] === '1').map((c) => c.dataset['node']), 'the focus ring is not on the list item\'s box').toEqual([id]);
    fixture.componentRef.setInput('focused', null);
    fixture.detectChanges();
    expect(cards(el).filter((c) => c.dataset['focused'] === '1'), 'the focus ring stayed after the list let focus go').toEqual([]);
  });

  it('on the scene, plain arrows and Shift with an arrow turn the camera and select nothing', () => {
    const { fixture, el } = mountScene();
    const scene = el.querySelector<HTMLElement>('.scene')!;
    scene.focus();
    const before = camOf(el).turn;
    scene.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true, cancelable: true }));
    fixture.detectChanges();
    expect(camOf(el).turn, 'Shift and an arrow no longer turn the camera').not.toBe(before);
    expect(selected(el), 'an arrow selected a box').toEqual([]);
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

  it('a click selects a box and Escape on the scene leaves it', () => {
    const { fixture, el } = mountScene();
    clickBox(el, PICK);
    fixture.detectChanges();
    expect(selected(el), 'the click did not select the box').toEqual([PICK]);
    key(el.querySelector('.scene')!, 'Escape');
    fixture.detectChanges();
    expect(selected(el), 'Escape did not leave the selection').toEqual([]);
  });

  it('a click on the pencil drawn on a box edits the type and does not select the box', () => {
    const { fixture, el } = mountScene();
    fixture.componentRef.setInput('canEdit', true);
    fixture.detectChanges();
    const edited: string[] = [];
    fixture.componentInstance.editType.subscribe((t) => edited.push(t));
    const box = cardOf(el, PICK), canvas = el.querySelector('canvas')!;
    const w = Number(box.dataset['w']), left = Number(box.dataset['sx']) - w / 2, y = Number(box.dataset['sy']) - Number(box.dataset['h']) / 2 + HEAD_H * HALF * (w / BOX_W);
    // along the head row from the right edge in, to where the canvas's tooltip names the pencil
    let x = NaN;
    for (let u = 0.99; u > 0.6 && Number.isNaN(x); u -= 0.01) {
      hoverAt(el, left + w * u, y);
      fixture.detectChanges();
      if (/schema/i.test(canvas.getAttribute('title') ?? '')) x = left + w * u;
    }
    expect(x, 'no pencil is drawn on the box\'s head').not.toBeNaN();
    clickAt(el, x, y);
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

  // The marks are drawn into the box's face (Q-1118): the face atlas is given the translated word; the required field's name a screen reader
  // reads stands in the details panel (details-panel.component.ts), as the canvas is hidden from it.
  it('the enum mark drawn on the face is a translated word, not a literal', () => {
    installSceneGl();
    const frames = stubFrames();
    undo.push(frames.undo);
    TestBed.configureTestingModule({ imports: [Scene3dComponent, getTranslocoModule()] });
    const fixture = TestBed.createComponent(Scene3dComponent);
    const drawnBefore = faceTexts().length;
    fixture.componentRef.setInput('model', withEnum());
    fixture.detectChanges();
    fixture.detectChanges();
    // the faces are drawn with the frame
    for (let i = 0; i < 4; i++) { frames.flush(); fixture.detectChanges(); }
    const marks = faceTexts().slice(drawnBefore).filter((t) => /enum/i.test(t));
    expect(marks.length, 'the face draws no enum mark').toBeGreaterThan(0);
    expect(marks, 'the enum mark is a literal, not a key').toEqual(marks.map(() => 'brain.dataModel.enumMark'));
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

  it('a burst of size asks (the tab\'s window resize events) is measured once, at the next frame, and the boxes are framed again; the observer, which a browser calls once a frame, measures in its own frame (U4)', () => {
    const frames = stubFrames();
    undo.push(frames.undo);
    const { fixture, el } = mountScene();
    const before = JSON.stringify(camOf(el)), reads = size.reads;
    size.w = 900; size.h = 500;
    for (let i = 0; i < BURST; i++) (fixture.componentInstance as unknown as { measureSoon(): void }).measureSoon();
    expect(size.reads, 'the scene measured before the frame').toBe(reads);
    frames.flush();
    fixture.detectChanges();
    expect(size.reads - reads, 'a burst of size changes was not one measure').toBe(1);
    expect(JSON.stringify(camOf(el)), 'the boxes were not framed again').not.toBe(before);
  });

  it('a selection\'s plane is built again for the new size', () => {
    const frames = stubFrames();
    undo.push(frames.undo);
    const { fixture, el } = mountScene();
    const scene = sceneModelOf(yflowsErModel()), home = placeScene(scene), sel = { kind: 'type', id: PICK } as const;
    const zoomAt = (w: number, h: number): number => focusOf(scene, home, sel, { width: w, height: h }).camera.zoom;
    const SMALL = { w: 700, h: 420 };
    expect(zoomAt(SMALL.w, SMALL.h), 'the spec\'s sizes give the plane the same zoom, so it proves nothing').not.toBeCloseTo(zoomAt(VIEW_W, VIEW_H), ZOOM_DIGITS);
    clickBox(el, PICK);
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
    clickBox(el, PICK);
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
