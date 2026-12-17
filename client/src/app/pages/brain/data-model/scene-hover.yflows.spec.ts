/**
 * The hover follows the pick on the y-flows model's selected and turned views (Q-1118 drive 2, D2-7, at 57cf6765c).
 *
 * The drive found 28 wrong hovers in the selected view and 1 in the turned view; the selected view's came from drive 1's V1 (the canvas was 628 CSS px
 * wide with a 958 px buffer, so the picture was stretched and the pick disagreed with it; fixed in 57cf6765c after the drive's commit), and the turned
 * view's one was a point of open space the hook hovered Work-Item at. This pins both views at the points the drive judged (the points are those of
 * sus-hover-yflows-selected.json and sus-hover-yflows-turned.json, at the sizes the drive had: 628 x 441 with a panel open, 958 x 441): at each the item
 * the scene hovers is the one the screen pick answers over the frame the painter was handed, and where the pick answers nothing the scene hovers nothing.
 *
 * What it prevents: a hover that names an item the picture does not show under the pointer, at points a reader's pointer passes over.
 */
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OPEN_MS } from './look-defaults';
import type { SceneTarget } from './scene-gl/pick';
import { frameOf, hoverAt, mountScene, stubMotion, stubSceneSize } from './scene-test-harness';

/** The points of sus-hover-yflows-selected.json (CSS px from the canvas's top left, a selected view, routed, the scene 628 px wide beside the details panel). */
const SELECTED: readonly (readonly [number, number])[] = [
  [92.1, 200.9], [93.4, 209.4], [99.3, 199.6], [185.2, 140], [201.6, 136.7], [233, 138.6], [135.4, 219.9], [44.2, 125.5], [48.8, 157], [175.4, 136],
  [93.4, 205.5], [91.4, 221.2], [129.5, 227.8], [111.1, 47.5], [400.2, 205.5], [223.2, 76.4], [412.7, 10.8], [386.4, 204.9], [124.9, 148.5], [197, 155.7],
  [118.3, 220.6], [71.1, 191.7], [181.3, 22], [88.2, 99.3], [98, 195.7], [129.5, 75.7], [127.5, 184.5], [72.4, 197], [118.3, 223.9], [88.2, 233],
  [77.7, 175.4], [80.3, 237.6], [138, 133.4], [29.8, 172.1], [111.1, 124.9], [127.5, 113.1], [85.5, 160.9], [112.4, 96.7], [81, 100], [238.3, 172.1],
  [147.8, 155], [65.9, 191.7], [139.3, 149.8], [86.9, 169.5], [79, 236.3], [25.2, 178], [227.1, 182.6], [44.2, 111.8], [98.7, 84.2], [231.1, 211.4],
  [94.7, 77.7], [178.6, 191.7], [97.3, 183.9], [122.3, 185.2], [174.7, 210.1], [8.2, 97.3], [47.5, 207.5], [54.1, 147.2], [39.7, 161.6], [223.2, 105.2],
];
/** The points of sus-hover-yflows-turned.json (the opening view dragged 240 px right and 160 px down from the scene's lower left, 958 px wide); [504.5, 342.5] is open space. */
const TURNED: readonly (readonly [number, number])[] = [
  [493.5, 310.5], [483.5, 363.5], [423.5, 350.5], [385.5, 397.5], [466.5, 311.5], [409.5, 261.5], [411.5, 326.5], [462.5, 327.5], [489.5, 384.5], [427.5, 281.5],
  [474.5, 308.5], [482.5, 361.5], [455.5, 5.5], [326.5, 366.5], [373.5, 288.5], [457.5, 295.5], [343.5, 16.5], [594.5, 391.5], [663.5, 225.5], [570.5, 411.5],
  [446.5, 207.5], [549.5, 297.5], [466.5, 415.5], [431.5, 334.5], [412.5, 317.5], [407.5, 327.5], [436.5, 286.5], [490.5, 280.5], [502.5, 273.5], [454.5, 403.5],
  [437.5, 308.5], [488.5, 376.5], [438.5, 366.5], [415.5, 301.5], [449.5, 365.5], [397.5, 361.5], [424.5, 414.5], [378.5, 360.5], [457.5, 291.5], [466.5, 385.5],
  [393.5, 337.5], [392.5, 291.5], [424.5, 325.5], [390.5, 340.5], [462.5, 392.5], [376.5, 362.5], [459.5, 396.5], [448.5, 332.5], [446.5, 364.5], [498.5, 260.5],
  [442.5, 390.5], [504.5, 342.5], [430.5, 310.5], [448.5, 324.5], [420.5, 320.5], [354.5, 338.5], [386.5, 352.5], [532.5, 370.5], [516.5, 264.5], [394.5, 400.5],
];
const OPEN_SPACE: readonly [number, number] = [504.5, 342.5];
const HEIGHT = 441;

describe('D2-7: the hover is what the pick answers, on the y-flows model\'s selected and turned views', () => {
  const undo: (() => void)[] = [];
  beforeEach(() => { TestBed.resetTestingModule(); vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'Date'] }); });
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); while (undo.length) undo.pop()!(); });

  const frames = async (fixture: { detectChanges(): void }, ms: number): Promise<void> => { await vi.advanceTimersByTimeAsync(ms); fixture.detectChanges(); };
  /** What the scene says is hovered, as the bench reads it: `n:<box>`, `p:<line>` or null. */
  const hovered = (el: HTMLElement): string | null => {
    const box = el.querySelector<HTMLElement>('.scene-hook li[data-box][data-hover="1"]'), line = el.querySelector<HTMLElement>('.scene-hook li[data-line][data-hover="1"]');
    return box ? `n:${box.dataset['node']}` : line ? `p:${line.dataset['pair']}` : null;
  };
  const named = (t: SceneTarget | null): string | null => (t === null ? null : t.kind === 'box' ? `n:${t.id}` : `p:${t.key}`);

  /** Hovers each point and answers the points whose hover is not the pick's answer over the frame as it stands, with how many points answered nothing. */
  async function judge(width: number, view: (fixture: ReturnType<typeof mountScene>['fixture'], el: HTMLElement) => Promise<void>, points: readonly (readonly [number, number])[]) {
    undo.push(stubSceneSize(width, HEIGHT), stubMotion(false));
    const { fixture, el } = mountScene();
    await frames(fixture, OPEN_MS * 2);
    await view(fixture, el);
    const scene = fixture.componentInstance as unknown as { pick: { at(f: unknown, x: number, y: number, r: number): SceneTarget | null }; ratio(): number };
    const wrong: string[] = [];
    let open = 0, onBox = 0, onLine = 0;
    for (const [x, y] of points) {
      hoverAt(el, x, y);
      await frames(fixture, 60);
      const want = named(scene.pick.at(frameOf(fixture), x, y, scene.ratio())), got = hovered(el);
      if (want === null) open++; else if (want.startsWith('n:')) onBox++; else onLine++;
      if (got !== want) wrong.push(`(${x}, ${y}) the pick answers ${want}, the scene hovers ${got}`);
    }
    return { wrong, open, onBox, onLine };
  }

  it('a selected view, routed, in the scene a details panel leaves 628 px wide: each point hovers what the pick answers there', async () => {
    const r = await judge(628, async (fixture) => {
      fixture.componentRef.setInput('selection', { kind: 'type', id: 'Argument' });
      fixture.detectChanges();
      await frames(fixture, 3000);
    }, SELECTED);
    expect(r.onBox + r.onLine, 'premise: the pick answered something at the drive\'s points').toBeGreaterThan(0);
    expect(r.wrong, 'a hover that is not what the pick answers').toEqual([]);
  });

  it('a turned view: each point hovers what the pick answers there, and open space (504.5, 342.5 on the drive) hovers no box', async () => {
    const r = await judge(958, async (fixture, el) => {
      const canvas = el.querySelector<HTMLElement>('canvas')!, at = { bubbles: true, button: 0 };
      canvas.dispatchEvent(new MouseEvent('pointerdown', { ...at, buttons: 1, clientX: 60, clientY: HEIGHT - 60 }));
      for (let i = 1; i <= 10; i++) canvas.dispatchEvent(new MouseEvent('pointermove', { ...at, buttons: 1, clientX: 60 + (240 * i) / 10, clientY: HEIGHT - 60 + (160 * i) / 10 }));
      canvas.dispatchEvent(new MouseEvent('pointerup', { ...at, buttons: 0, clientX: 300, clientY: HEIGHT + 100 }));
      await frames(fixture, 1000);
    }, TURNED);
    expect(r.onBox + r.onLine, 'premise: the pick answered something at the drive\'s points').toBeGreaterThan(0);
    expect(r.wrong, 'a hover that is not what the pick answers').toEqual([]);
  });

  it('where the pick answers nothing the scene hovers nothing', async () => {
    const r = await judge(958, async () => undefined, [OPEN_SPACE, [2, 2], [950, 5], [5, 436], [956, 436]]);
    expect(r.open, 'premise: the corners and the open point are open space in the opening view').toBeGreaterThan(0);
    expect(r.wrong).toEqual([]);
  });
});
