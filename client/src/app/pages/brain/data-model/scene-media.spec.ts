/**
 * The two media queries of the Data model scene have one reader (Q-1118 pre-ship lens, L-A2). The painter used to watch forced colours and reduced
 * motion itself while the scene read reduced motion once, as it was built, so after a live change of the reader's setting the two disagreed: the
 * painter held a pulse still while the scene went on starting one. The scene now watches both, live, in one module (scene-media.ts), and writes
 * them into each frame it hands the painter; the painter draws by the frame and listens to nothing.
 *
 * - a live change of reduced motion reaches the scene's own motion (a pick starts no pulse) and the frame the painter is handed;
 * - a live change of forced colours reaches the frame;
 * - the painter asks `matchMedia` for nothing, draws no pulse for a frame that says reduced, and one for a frame that does not;
 * - the phone view, which stands in the scene's place under the unavailable state, follows a live change of reduced motion too, and stops its watch
 *   with the view;
 * - each query is spelled in one module of the scene's files.
 *
 * What it prevents: the painter and the scene answering the reader's setting differently for the rest of a session after one change.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { GlRecord, fakeGl } from '../../../core/graph-cloud/fake-webgl2.fixture';
import { getTranslocoModule } from '../../../testing/transloco-testing';
import { Scene3dComponent } from './scene-3d.component';
import { PhoneViewComponent } from './phone-view.component';
import { sceneModelOf } from './er-scene-model';
import { yflowsErModel } from './er-model.fixture';
import { heldRouteSteps, routeStepsProvider } from './route-steps-harness';
import { createSceneFrame, createScenePainter } from './scene-gl/painter';
import { endScene, fakeClock, installGpu, pickType, tick } from './scene-gl/scene-gl.harness.fixture';
import { frameOf, stubSceneSize, VIEW_H, VIEW_W } from './scene-test-harness';

type Listener = (e: { matches: boolean }) => void;

/** A browser whose two queries the spec flips: `set(part, matches)` changes the query whose text holds `part` and tells its listeners. */
function liveMedia(): { set(part: string, matches: boolean): void; watching(part: string): number; asked: string[]; undo(): void } {
  const w = window as unknown as Record<string, unknown>, before = w['matchMedia'];
  const lists = new Map<string, { matches: boolean; fns: Set<Listener> }>(), asked: string[] = [];
  w['matchMedia'] = (query: string) => {
    asked.push(query);
    let l = lists.get(query);
    if (!l) { l = { matches: false, fns: new Set() }; lists.set(query, l); }
    const list = l;
    return {
      get matches() { return list.matches; }, media: query,
      addEventListener: (_t: string, fn: Listener) => list.fns.add(fn), removeEventListener: (_t: string, fn: Listener) => list.fns.delete(fn),
    };
  };
  return {
    asked,
    watching(part) { return [...lists].filter(([q]) => q.includes(part)).reduce((n, [, l]) => n + l.fns.size, 0); },
    set(part, matches) { for (const [q, l] of lists) if (q.includes(part)) { l.matches = matches; for (const fn of [...l.fns]) fn({ matches }); } },
    undo() { if (before === undefined) delete w['matchMedia']; else w['matchMedia'] = before; },
  };
}

describe('the scene and the painter follow the reader\'s live settings together (L-A2)', () => {
  const undo: (() => void)[] = [];
  beforeEach(() => { TestBed.resetTestingModule(); undo.push(stubSceneSize(VIEW_W, VIEW_H)); fakeClock(); });
  afterEach(() => { while (undo.length) undo.pop()!(); endScene(); });

  function mount() {
    const media = liveMedia();
    undo.push(media.undo);
    const gpu = installGpu();
    TestBed.configureTestingModule({ imports: [Scene3dComponent, getTranslocoModule()], providers: [routeStepsProvider(heldRouteSteps().host)] });
    const fixture = TestBed.createComponent(Scene3dComponent);
    fixture.componentRef.setInput('model', yflowsErModel());
    fixture.detectChanges();
    fixture.detectChanges();
    return { fixture, media, gpu };
  }

  it('reduced motion turned on while the scene is open: the frame says so, and a pick then starts no pulse', async () => {
    const { fixture, media } = mount();
    await tick(fixture, 100);
    expect(frameOf(fixture).reduced, 'premise: the frame says reduced before the reader asked').toBe(false);
    media.set('reduce', true);
    await tick(fixture, 100);
    expect(frameOf(fixture).reduced, 'the frame the painter is handed does not follow a live change of reduced motion').toBe(true);
    pickType(fixture, 'Phase');
    await tick(fixture, 100);
    expect(Number.isNaN(frameOf(fixture).pulseSince), 'the scene started a pulse for a reader who asked for reduced motion after it opened').toBe(true);
  });

  it('reduced motion turned off again: the pulse comes back with it', async () => {
    const { fixture, media } = mount();
    media.set('reduce', true);
    await tick(fixture, 100);
    media.set('reduce', false);
    await tick(fixture, 100);
    pickType(fixture, 'Phase');
    await tick(fixture, 100);
    expect(frameOf(fixture).reduced).toBe(false);
    expect(Number.isNaN(frameOf(fixture).pulseSince), 'the scene stayed still after the reader turned reduced motion off').toBe(false);
  });

  it('forced colours turned on while the scene is open: the frame says so', async () => {
    const { fixture, media } = mount();
    await tick(fixture, 100);
    expect(frameOf(fixture).forcedColours, 'premise: the frame says forced colours before the reader asked').toBe(false);
    media.set('forced-colors', true);
    await tick(fixture, 100);
    expect(frameOf(fixture).forcedColours, 'the frame does not follow a live change of forced colours').toBe(true);
  });
});

describe('the phone view, shown under the unavailable state, follows the same live setting as the scene (review 3, finding 2)', () => {
  const undo: (() => void)[] = [];
  beforeEach(() => { TestBed.resetTestingModule(); fakeClock(); });
  afterEach(() => { while (undo.length) undo.pop()!(); endScene(); });

  function mountPhone() {
    const media = liveMedia();
    undo.push(media.undo);
    TestBed.configureTestingModule({ imports: [PhoneViewComponent, getTranslocoModule()], providers: [routeStepsProvider(heldRouteSteps().host)] });
    const fixture = TestBed.createComponent(PhoneViewComponent);
    fixture.componentRef.setInput('shown', sceneModelOf(yflowsErModel()));
    fixture.componentRef.setInput('selection', { kind: 'type', id: 'Phase' });
    fixture.detectChanges();
    return { fixture, media, el: fixture.nativeElement as HTMLElement };
  }
  const moving = (el: HTMLElement): number => el.querySelectorAll('polyline.pv-line[data-motion]').length;

  it('reduced motion turned on while the view is open: the next pick shoots no line, and turned off again it does', async () => {
    const { fixture, media, el } = mountPhone();
    await tick(fixture, 100);
    expect(moving(el), 'premise: a pick shoots its lines before the reader asked for reduced motion').toBeGreaterThan(0);
    media.set('reduce', true);
    fixture.componentRef.setInput('selection', { kind: 'type', id: 'Gate' });
    await tick(fixture, 100);
    expect(moving(el), 'the phone view shot a line for a reader who asked for reduced motion after it opened').toBe(0);
    media.set('reduce', false);
    fixture.componentRef.setInput('selection', { kind: 'type', id: 'Phase' });
    await tick(fixture, 100);
    expect(moving(el), 'the phone view stayed still after the reader turned reduced motion off').toBeGreaterThan(0);
  });

  it('its watch of the setting ends with the view', () => {
    const { fixture, media } = mountPhone();
    expect(media.watching('reduce'), 'premise: the view watches reduced motion').toBeGreaterThan(0);
    fixture.destroy();
    expect(media.watching('reduce'), 'the view\'s watch of reduced motion outlived it').toBe(0);
  });
});

describe('the painter draws by the frame and listens to nothing (L-A2)', () => {
  const undo: (() => void)[] = [];
  afterEach(() => { while (undo.length) undo.pop()!(); vi.restoreAllMocks(); });

  function painterOn() {
    const media = liveMedia();
    undo.push(media.undo);
    const canvas = document.createElement('canvas');
    vi.spyOn(canvas, 'getContext').mockImplementation(((id: string) => (id === 'webgl2' ? fakeGl(new GlRecord()) : null)) as never);
    const painter = createScenePainter(canvas, () => undefined);
    return { painter, media };
  }

  it('creating, drawing and disposing it asks matchMedia for nothing', () => {
    const { painter, media } = painterOn();
    const f = createSceneFrame();
    painter.resize({ width: 400, height: 300 }, 1);
    painter.draw(f);
    painter.dispose();
    expect(media.asked, 'the painter watches a media query of its own').toEqual([]);
  });

  it('a pulse is drawn for a frame that does not say reduced, and none for one that does, whatever the browser says', () => {
    const { painter, media } = painterOn();
    const f = createSceneFrame();
    f.now = 100; f.pulseSince = 0; f.pulseStoppedAt = Number.NaN;
    f.reduced = false;
    expect(painter.draw(f), 'a frame with a pulse running asked for no more frames').toBe(true);
    f.reduced = true;
    expect(painter.draw(f), 'a frame that says reduced motion still asked for the pulse\'s frames').toBe(false);
    media.set('reduce', false);
    expect(painter.draw(f), 'the browser\'s answer overrode the frame\'s').toBe(false);
  });
});

describe('each media query has one reader among the scene\'s files (L-A2)', () => {
  const ROOT = `${process.cwd()}/src/app/pages/brain/data-model`;
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(`${dir}/${e.name}`) : e.name.endsWith('.ts') && !/\.spec\.ts$|fixture\.ts$/.test(e.name) ? [`${dir}/${e.name}`] : []));

  for (const query of ['(forced-colors: active)', '(prefers-reduced-motion: reduce)']) {
    it(`${query} is spelled in one file`, () => {
      // a CSS rule in a component's styles (`@media (...)`) is no reader: it is the page's styling, which the scene's code does not follow
      const spelled = files(ROOT).filter((f) => new RegExp(`['"\`]${query.replace(/[()]/g, '\\$&')}['"\`]`).test(readFileSync(f, 'utf8')));
      expect(spelled.map((f) => f.slice(ROOT.length + 1)), `the query is spelled in more than one file`).toHaveLength(1);
    });
  }
});
