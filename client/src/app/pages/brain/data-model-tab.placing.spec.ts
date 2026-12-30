/**
 * The Data model tab while a large space is placed (Q-1121): above `PLACE_AT_ONCE_MAX` drawn boxes the boxes are placed off the page's thread, the
 * scene is mounted only when its places are there, and until then the tab says so and stays usable.
 *
 * What it prevents: a page that stands still for the minute the placement of 2,000 types takes; a scene without places, whose camera, clicks and
 * focus ring were written for places that are there; and what a reader does meanwhile (a pick, a switch, Escape, the phone width, another space)
 * being lost or done twice.
 *
 * The placement's host is held by the spec, which hands over its share, its answer or its failure when it chooses. The answer it hands over is the
 * page's own placement of the same model.
 */
import type { Provider } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { NEVER, of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SpaceMetaResponse } from '../../core/api.types';
import { BrainApi } from '../../core/brain-api.service';
import type { ErModel } from '../../core/er-model.types';
import { getTranslocoModule } from '../../testing/transloco-testing';
import { BrainStore } from './brain-store.service';
import { DataModelTabComponent } from './data-model-tab.component';
import { manyTypes } from './data-model/er-model-many.fixture';
import type { SceneModel } from './data-model/er-scene-model';
import type { PlacedScene, PlaceInStepsHost } from './data-model/placement-request';
import { PLACE_IN_STEPS } from './data-model/placement-token';
import { PHONE_QUERY } from './data-model/phone';
import { cloudOf, openingView, placeScene, type Viewport } from './data-model/scene-geometry';
import { installSceneGl } from './data-model/scene-test-harness';
import { heldTurns, turnsWithoutFrames } from './data-model/turn-row.fixture';
import type { Vec3 } from './data-model/vec3';

/** One more box than is placed at once, and exactly as many: the model draws a box a type and no kind box. */
const LARGE = 151, AT_ONCE = 150;
/** Enough boxes for a list of several parts, and the most rows a turn may add to one. */
const ROWS = 450, A_TURN = 100;
/** `count` boxes with a join each: the limit counts boxes, and the thousands of lines of `manyTypes` would only be drawn, for seconds a mount. */
const boxes = (count: number): ErModel => { const many = manyTypes(count); return { ...many, relationships: many.relationships.slice(0, count) }; };
const STAGE = { width: 1200, height: 700 };
const WORDS = { 'brain.dataModel.placing': 'Placing the types', 'brain.dataModel.placed': 'The model is shown', 'brain.dataModel.placingFailed': 'The types could not be placed' };

interface HeldPlacement {
  readonly scene: SceneModel;
  readonly view: Viewport;
  readonly signal: AbortSignal;
  share(s: number): void;
  /** Answers the places, the page's own unless others are given. */
  answer(points?: PlacedScene['points']): void;
  fail(reason: string): void;
}
let calls: HeldPlacement[] = [];
/** It ignores its signal on purpose: a late answer must be dropped by the tab, whatever the host does. */
const held: PlaceInStepsHost = (scene, view, onProgress, signal) => new Promise<PlacedScene>((resolve, reject) => {
  calls.push({
    scene, view, signal, share: onProgress,
    answer: (points = placeScene(scene)) => { resolve({ scene, points, open: openingView(scene, points, view) }); },
    fail: (reason) => reject(new Error(reason)),
  });
});

const phone = { matches: false, listeners: [] as ((e: { matches: boolean }) => void)[] };
const undo: (() => void)[] = [];
let page: HTMLElement | null = null;

function stubSizes(): void {
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
  const measured = (e: HTMLElement): boolean => !!e.classList?.contains('scene') || !!e.classList?.contains('dm-stage');
  Object.defineProperty(proto, 'clientWidth', { configurable: true, get(this: HTMLElement) { return measured(this) ? STAGE.width : 0; } });
  Object.defineProperty(proto, 'clientHeight', { configurable: true, get(this: HTMLElement) { return measured(this) ? STAGE.height : 0; } });
  undo.push(() => { delete proto['clientWidth']; delete proto['clientHeight']; });
}
function stubMedia(): void {
  const w = window as unknown as Record<string, unknown>, before = w['matchMedia'];
  w['matchMedia'] = (q: string) => (q === PHONE_QUERY
    ? { get matches() { return phone.matches; }, media: q, addEventListener: (_: string, fn: (e: { matches: boolean }) => void) => phone.listeners.push(fn), removeEventListener: () => undefined }
    : { matches: q.includes('reduce'), media: q, addEventListener: () => undefined, removeEventListener: () => undefined });
  undo.push(() => { if (before === undefined) delete w['matchMedia']; else w['matchMedia'] = before; });
}

function mount(model: ErModel, turns: Provider = turnsWithoutFrames): ComponentFixture<DataModelTabComponent> {
  TestBed.configureTestingModule({
    imports: [DataModelTabComponent, getTranslocoModule({ translation: { en: WORDS } })],
    providers: [
      // each read answers an object of its own, as one from the server does
      { provide: BrainApi, useValue: { getErModel: () => of({ ...model }), getEntityTypeStats: () => NEVER } }, { provide: PLACE_IN_STEPS, useValue: held },
      BrainStore, provideRouter([]), provideHttpClient(), provideHttpClientTesting(), turns,
    ],
  });
  const fixture = TestBed.createComponent(DataModelTabComponent);
  fixture.componentRef.setInput('spaceId', 'large');
  page = document.createElement('main');
  page.appendChild(fixture.nativeElement as HTMLElement);
  document.body.appendChild(page);
  fixture.detectChanges();
  return fixture;
}

const elOf = (f: ComponentFixture<DataModelTabComponent>): HTMLElement => f.nativeElement as HTMLElement;
/** Until `see` stops throwing: the parts of a large model arrive in turns of the page of their own. */
const until = (f: ComponentFixture<DataModelTabComponent>, see: () => void): Promise<void> => vi.waitFor(() => { f.detectChanges(); see(); }, { timeout: 10_000, interval: 5 });
const asked = (f: ComponentFixture<DataModelTabComponent>, n = 1): Promise<void> => until(f, () => expect(calls.length, 'the placement was not asked for').toBe(n));
/** More turns than a list of `ROWS` rows takes to fill, for what must not have happened by then. */
const turnsPass = async (f: ComponentFixture<DataModelTabComponent>): Promise<void> => { for (let i = 0; i < 2 * ROWS / A_TURN + 1; i++) { await new Promise((r) => setTimeout(r, 0)); f.detectChanges(); } };
/** Places for a case that does not look at them: finding the page's own for this many boxes takes seconds. */
const inAGrid = (scene: SceneModel): PlacedScene['points'] => new Map<string, Vec3>(cloudOf(scene).map((n, i) => [n.id, [(i % 24) * 260, Math.floor(i / 24) * 170, 0]]));
const sceneIn = (el: HTMLElement): Element | null => el.querySelector('app-scene-3d');
const boxOf = (el: HTMLElement, id: string): HTMLElement | undefined => [...el.querySelectorAll<HTMLElement>('.scene-hook [data-box]')].find((b) => b.dataset['node'] === id);
const itemOf = (el: HTMLElement, id: string): HTMLButtonElement => [...el.querySelectorAll<HTMLElement>('app-data-model-sr-list li')].find((li) => new RegExp(`^\\s*${id}(?![\\w-])`).test(li.textContent ?? ''))!.querySelector('button')!;
const statusOf = (el: HTMLElement): HTMLElement | null => el.querySelector<HTMLElement>('.dm-placing-status[role="status"]');
const widthTo = (f: ComponentFixture<DataModelTabComponent>, narrow: boolean): void => { phone.matches = narrow; phone.listeners.forEach((fn) => fn({ matches: narrow })); f.detectChanges(); };

beforeEach(() => { TestBed.resetTestingModule(); installSceneGl(); calls = []; phone.matches = false; phone.listeners = []; stubSizes(); stubMedia(); });
afterEach(() => { while (undo.length) undo.pop()!(); page?.remove(); page = null; });

describe('the Data model tab places a large space off the page\'s thread', () => {
  it('up to the limit: the scene stands in the turn the model arrives in, and nothing is asked of the host', () => {
    const el = elOf(mount(boxes(AT_ONCE)));
    expect(sceneIn(el), 'a small model waits for its scene').not.toBeNull();
    expect(boxOf(el, 'Type-0')).toBeDefined();
    expect(calls).toHaveLength(0);
    expect(el.querySelectorAll('app-data-model-sr-list li').length, 'the keyboard list of a small model waits for a turn').toBe(AT_ONCE);
  });

  it('above it: no scene until the places are there; the words are visible, the share stands outside the status, and the status region is there before it speaks', async () => {
    const f = mount(boxes(LARGE)), el = elOf(f), status = statusOf(el);
    expect(status, 'no status region stands in the tab before the wait').not.toBeNull();
    await asked(f);
    expect(calls[0]!.view, 'the stage was not measured').toEqual(STAGE);
    calls[0]!.share(0.42);
    f.detectChanges();
    expect(sceneIn(el), 'a scene is mounted without its places').toBeNull();
    const words = el.querySelector<HTMLElement>('.dm-placing')!;
    expect(words.textContent).toContain(WORDS['brain.dataModel.placing']);
    expect(words.textContent, 'the share is not shown').toContain('42');
    expect(words.closest('.sr-only'), 'the words are hidden from a sighted reader').toBeNull();
    expect(statusOf(el), 'the status region was made anew, so what it says may not be read').toBe(status);
    expect(status!.textContent).toContain(WORDS['brain.dataModel.placing']);
    expect(status!.textContent, 'the share is read out again at every step').not.toMatch(/\d/);
    calls[0]!.answer();
    await until(f, () => expect(boxOf(el, 'Type-0')).toBeDefined());
    expect(el.querySelector('.dm-placing')).toBeNull();
    expect(status!.textContent).toContain(WORDS['brain.dataModel.placed']);
  });

  it('a type picked in the list meanwhile is brought forward when the model stands', async () => {
    const f = mount(boxes(LARGE)), el = elOf(f);
    await asked(f);
    await until(f, () => expect(itemOf(el, 'Type-7')).toBeDefined());
    itemOf(el, 'Type-7').click();
    f.detectChanges();
    calls[0]!.answer();
    await until(f, () => expect(boxOf(el, 'Type-7')?.dataset['sel'], 'the pick was lost').toBe('1'));
    expect(calls, 'the pick placed the model again').toHaveLength(1);
  });

  it('Escape meanwhile leaves the selection, though no scene listens for it', async () => {
    const f = mount(boxes(LARGE)), el = elOf(f);
    await asked(f);
    await until(f, () => expect(itemOf(el, 'Type-7')).toBeDefined());
    itemOf(el, 'Type-7').click();
    f.detectChanges();
    expect(el.querySelector('.dm-right'), 'premise: the pick opened the details').not.toBeNull();
    itemOf(el, 'Type-7').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    f.detectChanges();
    expect(el.querySelector('.dm-right'), 'the selection stayed').toBeNull();
  });

  it('Escape meanwhile leaves the selection too when nothing holds the focus, and not when something outside the tab does', async () => {
    const f = mount(boxes(LARGE)), el = elOf(f), outside = document.createElement('button');
    page!.appendChild(outside);
    await asked(f);
    await until(f, () => expect(itemOf(el, 'Type-7')).toBeDefined());
    itemOf(el, 'Type-7').click();
    f.detectChanges();
    // a browser sends a key to the element that holds the focus, and to the body when none does, as after a click on plain text in the details
    const escape = (): void => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); f.detectChanges(); };
    outside.focus();
    escape();
    expect(el.querySelector('.dm-right'), 'a key meant for another part of the page took the selection').not.toBeNull();
    outside.blur();
    expect(document.activeElement, 'premise: nothing holds the focus').toBe(document.body);
    escape();
    expect(el.querySelector('.dm-right'), 'the selection stayed').toBeNull();
  });

  it('a kind switched off meanwhile leaves out no box of the placement, and the model is not placed on the page', async () => {
    const f = mount(boxes(LARGE)), el = elOf(f);
    await asked(f);
    el.querySelector<HTMLElement>('.dm-switches app-view-bar-switch button, .dm-switches app-view-bar-switch input')!.click();
    f.detectChanges();
    expect(sceneIn(el), 'the switch brought the model under the limit and placed it at once').toBeNull();
    expect(cloudOf(calls.at(-1)!.scene), 'the boxes switched off have no place').toHaveLength(LARGE);
  });

  it('on a phone nothing is placed; the first wide layout asks once, and the phone width and back does not ask again', async () => {
    phone.matches = true;
    const f = mount(boxes(LARGE)), el = elOf(f);
    await until(f, () => expect(el.querySelector('app-data-model-phone-view')).not.toBeNull());
    expect(calls, 'a phone view needs no places').toHaveLength(0);
    widthTo(f, false);
    await asked(f);
    widthTo(f, true);
    calls[0]!.answer();
    widthTo(f, false);
    await until(f, () => expect(boxOf(el, 'Type-0')).toBeDefined());
    expect(calls).toHaveLength(1);
  });

  it('another space ends the run, and its late answer reaches no one', async () => {
    const f = mount(boxes(LARGE)), el = elOf(f);
    await asked(f);
    f.componentRef.setInput('spaceId', 'other');
    await asked(f, 2);
    expect(calls[0]!.signal.aborted, 'the run of the space that was left goes on').toBe(true);
    calls[0]!.answer();
    await turnsPass(f);
    expect(sceneIn(el), 'the answer of the space that was left was drawn').toBeNull();
    calls[1]!.answer();
    await until(f, () => expect(sceneIn(el)).not.toBeNull());
  });

  it('the scene is mounted in a turn of its own: no list grows in the same one', async () => {
    const turns = heldTurns(), f = mount(boxes(ROWS), turns.provider), el = elOf(f);
    const look = (): { rows: number; scene: boolean } => ({ rows: el.querySelectorAll('app-data-model-sr-list li').length, scene: sceneIn(el) !== null });
    await until(f, () => expect(turns.run(), 'the model did not arrive').toBe(true));
    f.detectChanges();
    let before = look(), grown: number | null = null, answered = false;
    while (grown === null && turns.run()) {
      f.detectChanges();
      const now = look();
      if (now.scene) grown = now.rows - before.rows;
      before = now;
      // as on a second visit: the places are there as soon as they are asked for, while the list still fills
      if (!answered && calls.length) { answered = true; calls[0]!.answer(inAGrid(calls[0]!.scene)); }
      await new Promise((r) => setTimeout(r, 0));
    }
    expect(before.rows, 'premise: the list was still filling when the scene came').toBeLessThan(ROWS);
    expect(grown, 'rows made in the turn that mounted the scene (null: it never came)').toBe(0);
  });

  /*
   * What a panel holds is made only while the panel is open. Made all the time, the lists of a folded panel fill up unseen, and opening it lays out
   * every row of them in one turn: half a second for 5,000 types.
   */
  it('a folded panel fills nothing unseen: each time it is opened its lists begin with one part, and end with every row', async () => {
    const many = boxes(ROWS);
    const f = mount({ ...many, entityTypes: many.entityTypes.map((t) => ({ ...t, declared: false })) }), el = elOf(f);
    await asked(f);
    const rows = (): number => el.querySelectorAll('.dm-left .sp-undeclared li').length;
    const chevron = (): HTMLButtonElement => el.querySelector<HTMLButtonElement>('.dm-left .side-chevron')!;
    expect(chevron().getAttribute('aria-expanded'), 'premise: in this window the panel starts folded').toBe('false');
    await until(f, () => expect(el.querySelectorAll('app-data-model-sr-list li').length).toBe(ROWS));
    for (const time of ['first', 'second']) {
      await turnsPass(f);
      chevron().click();
      f.detectChanges();
      expect(rows(), `opened the ${time} time, the panel shows no row`).toBeGreaterThan(0);
      expect(rows(), `opened the ${time} time, the panel put too many rows into one turn`).toBeLessThanOrEqual(A_TURN);
      await until(f, () => expect(rows()).toBe(ROWS));
      chevron().click();
      f.detectChanges();
    }
  });

  it('ends its run when the tab closes', async () => {
    const f = mount(boxes(LARGE));
    await asked(f);
    f.destroy();
    expect(calls[0]!.signal.aborted).toBe(true);
  });

  it.each([
    ['the details', (el: HTMLElement) => el.querySelector<HTMLElement>('.dm-right a.dp-count')!, [], '.dp-count'],
    ['the list', (el: HTMLElement) => itemOf(el, 'Type-9'), ['Type-9'], '.scene'],
  ])('a model read again after its types changed is placed anew, with the selection kept and a focus in %s never on the page\'s body, nor its ring left on a box', async (_, from, before, after) => {
    const model = boxes(LARGE), f = mount(model), el = elOf(f), store = TestBed.inject(BrainStore);
    const ringed = (): (string | undefined)[] => [...el.querySelectorAll<HTMLElement>('.scene-hook [data-box]')].filter((b) => b.dataset['focused'] === '1').map((b) => b.dataset['node']);
    const described = (types: object): void => { store.spaceMeta.set({ spaceId: 'large', typeSchemas: { entity: types } } as SpaceMetaResponse); f.detectChanges(); };
    described({});
    await asked(f);
    calls[0]!.answer(inAGrid(calls[0]!.scene));
    // the scene and the list's first rows come in turns of their own, in either order
    await until(f, () => { expect(boxOf(el, 'Type-7')).toBeDefined(); expect(itemOf(el, 'Type-7')).toBeDefined(); });
    itemOf(el, 'Type-7').click();
    f.detectChanges();
    from(el).focus();
    f.detectChanges();
    expect([document.activeElement, ringed()], 'premise: where the focus stands, and the box that is ringed for it').toEqual([from(el), before]);
    model.entityTypes = boxes(LARGE + 1).entityTypes;
    described({ 'Type-7': {} });
    await asked(f, 2);
    expect(el.contains(document.activeElement), 'the focus went with what held it').toBe(true);
    calls[1]!.answer(inAGrid(calls[1]!.scene));
    await until(f, () => expect(boxOf(el, 'Type-7')?.dataset['sel'], 'the selection was lost').toBe('1'));
    await until(f, () => expect(document.activeElement?.matches(after), 'the focus is not where the reader goes on').toBe(true));
    expect(ringed(), 'a box is ringed, and no item of the list holds the focus').toEqual([]);
  });

  it('a failure says why inside the stage, keeps the list and the selection, and Retry places again with the focus kept in the stage', async () => {
    const f = mount(boxes(LARGE)), el = elOf(f);
    await asked(f);
    await until(f, () => expect(itemOf(el, 'Type-7')).toBeDefined());
    itemOf(el, 'Type-7').click();
    calls[0]!.fail('out of memory');
    await until(f, () => expect(el.querySelector('.dm-stage app-error-state')?.textContent).toContain('out of memory'));
    expect(el.querySelector('.dm-stage app-error-state')!.textContent).toContain(WORDS['brain.dataModel.placingFailed']);
    expect(itemOf(el, 'Type-7'), 'the list went with the failure').toBeDefined();
    const retry = el.querySelector<HTMLButtonElement>('.dm-stage app-error-state button')!;
    retry.focus();
    retry.click();
    await asked(f, 2);
    expect(el.querySelector('.dm-stage')!.contains(document.activeElement), 'the focus fell out of the stage with the Retry button').toBe(true);
    calls[1]!.answer();
    await until(f, () => expect(boxOf(el, 'Type-7')?.dataset['sel'], 'Retry dropped the selection').toBe('1'));
  });
});
