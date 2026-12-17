/**
 * The rules the WebGL2 scene wrote twice now have one copy each (Q-1118, duplicate-rule sweep D1 to D10); each case fails if a caller of that copy
 * gets another result than the copies it replaced gave.
 *
 * - D1/D2: one easing; the hover fade and the pulse are pure functions of a start time and now, and the painter draws by the start time the frame
 *   carries (the scene's one `hoverSince`), not by a time of its own;
 * - D3: the kind keys and tokens come from one list;
 * - D4: one pixel-ratio clamp;
 * - D5: one table of system colours for forced colours, one font reader;
 * - D6: the pencil's rectangle and the row at a y are the face's own layout;
 * - D7: one grow rule for the frame's arrays;
 * - D8: the frame writer and `screenOf` project one point to one place.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GlRecord, fakeGl } from '../../../../core/graph-cloud/fake-webgl2.fixture';
import { install2d, type Ctx2dRecord } from '../../../../core/graph-cloud/fake-2d.fixture';
import { ease } from '../../../../core/graph-cloud/camera';
import { KIND_TOKEN, KIND_TOKEN_NAME, kindIndexOfKey, systemColourOf } from '../../../../core/graph-cloud/kind-palette';
import { MAX_PIXEL_RATIO, clampedPixelRatio } from '../../../../core/webgl2/gl-kit';
import { BODY_PAD_TOP, BOX_W, HEAD_H, ROW_H } from '../look-defaults';
import * as motion from '../route-motion';
import { DIST, screenOf, type Camera } from '../scene-geometry';
import type { Vec3 } from '../vec3';
import { FrameWriter } from './frame-writer';
import { BOX_HOVER, FACE_FRONT, HOVER_FADE_MS, createSceneFrame, createScenePainter, grown, hoverFadeShare, pulseActive } from './painter';
import { PEN_SIZE, createFaceAtlas, penRectOf, rowAtY, type FaceContent, type FaceEnv } from './face-texture';

describe('D1, D2: one easing; the fade and the pulse are functions of a start time and now', () => {
  it('the route motion no longer has an easing of its own, and the hover fade runs on the camera\'s', () => {
    expect('easeInOut' in motion, 'route-motion.ts still exports an easing of its own').toBe(false);
    for (const u of [0, 0.1, 0.25, 0.5, 0.8, 1]) expect(hoverFadeShare(u * HOVER_FADE_MS, 0, false), `the fade at ${u} of its time is not the shared easing`).toBeCloseTo(ease(u), 12);
  });

  it('the fade is 0 at its start, whole after HOVER_FADE_MS, clamped outside, whole at once under reduced motion or with no start', () => {
    expect(hoverFadeShare(1000, 1000, false)).toBe(0);
    expect(hoverFadeShare(1000 + HOVER_FADE_MS, 1000, false)).toBe(1);
    expect(hoverFadeShare(1000 + 5 * HOVER_FADE_MS, 1000, false)).toBe(1);
    expect(hoverFadeShare(900, 1000, false)).toBe(0);
    expect(hoverFadeShare(1000, 1000, true)).toBe(1);
    expect(hoverFadeShare(1000, Number.NaN, false)).toBe(1);
  });

  it('the pulse runs from its start, through the ease back, and not under reduced motion or with no start', () => {
    expect(pulseActive(500, 0, Number.NaN, false), 'a pulse that began and was not stopped is not active').toBe(true);
    expect(pulseActive(500, Number.NaN, Number.NaN, false), 'a pulse that never began is active').toBe(false);
    expect(pulseActive(500, 0, Number.NaN, true), 'a pulse runs under reduced motion').toBe(false);
    expect(pulseActive(450, 0, 400, false), 'the ease back is over before its 200 ms').toBe(true);
    expect(pulseActive(600, 0, 400, false), 'the pulse still runs after its ease back').toBe(false);
  });

  it('the painter asks for frames while the fade it draws runs, by the start time the frame carries', () => {
    const rec = new GlRecord();
    const canvas = document.createElement('canvas');
    vi.spyOn(canvas, 'getContext').mockImplementation(((id: string) => (id === 'webgl2' ? fakeGl(rec) : null)) as never);
    const painter = createScenePainter(canvas, () => undefined);
    painter.resize({ width: 400, height: 300 }, 1);
    const f = createSceneFrame();
    f.reset();
    f.box('a', BOX_HOVER, 0, [0, 0, 10, 100, 0, 10, 0, 40, 10, 100, 40, 10], 0, 100, 40, 6);
    f.quad(FACE_FRONT, [0, 0, 10, 100, 0, 10, 0, 40, 10, 100, 40, 10], 0, 100, 40, 6, 1, [0, 0, 0, 0], null);
    f.now = 5000;
    f.hoverSince = 5000;
    expect(painter.draw(f), 'a fade that has not begun to run asked for no frame').toBe(true);
    f.now = 5000 + HOVER_FADE_MS / 2;
    expect(painter.draw(f), 'a fade half run asked for no frame').toBe(true);
    f.now = 5000 + HOVER_FADE_MS;
    expect(painter.draw(f), 'a fade that has run its time still asked for a frame').toBe(false);
    painter.dispose();
  });
});

describe('D3: the kind keys and tokens come from one list', () => {
  it('the facts, chrono and files keys name indexes 1, 2 and 3; anything else is 0; the tokens are the list\'s names', () => {
    expect([kindIndexOfKey('facts'), kindIndexOfKey('chrono'), kindIndexOfKey('files')]).toEqual([1, 2, 3]);
    expect([kindIndexOfKey(undefined), kindIndexOfKey(null), kindIndexOfKey(''), kindIndexOfKey('entity'), kindIndexOfKey('files2')]).toEqual([0, 0, 0, 0, 0]);
    expect(KIND_TOKEN_NAME).toEqual([null, '--kind-facts', '--kind-chrono', '--kind-files']);
    expect(KIND_TOKEN).toEqual([null, 'var(--kind-facts)', 'var(--kind-chrono)', 'var(--kind-files)']);
  });
});

describe('D4: one pixel-ratio clamp', () => {
  it('a positive ratio is capped at MAX_PIXEL_RATIO; anything else is 1', () => {
    expect([clampedPixelRatio(1), clampedPixelRatio(1.5), clampedPixelRatio(MAX_PIXEL_RATIO + 1)]).toEqual([1, 1.5, MAX_PIXEL_RATIO]);
    expect([clampedPixelRatio(0), clampedPixelRatio(-2), clampedPixelRatio(Number.NaN)]).toEqual([1, 1, 1]);
  });
});

describe('D5: one table of system colours and one font reader', () => {
  let ctx: Ctx2dRecord;
  let undo: () => void;
  beforeEach(() => { ({ rec: ctx, undo } = install2d()); });
  afterEach(() => undo());

  it('each token takes the system colour the scene\'s styles give it under forced colours', () => {
    const want: Record<string, string> = {
      '--accent': 'Highlight', '--graph-edge-hover': 'Highlight', '--graph-edge-lit': 'Highlight', '--warning': 'Highlight', '--text-primary': 'CanvasText', '--text-secondary': 'CanvasText',
      '--text-muted': 'GrayText', '--bg-primary': 'Canvas', '--bg-overlay': 'Canvas', '--border': 'CanvasText',
      '--kind-facts': 'CanvasText', '--kind-chrono': 'CanvasText', '--kind-files': 'CanvasText',
    };
    for (const [token, colour] of Object.entries(want)) expect(systemColourOf(token), `${token} takes another system colour`).toBe(colour);
    expect(systemColourOf('--not-a-token')).toBe('CanvasText');
  });

  it('a face drawn under forced colours uses those system colours for its name, rows, type, required mark and pencil', () => {
    const env: FaceEnv = { language: 'en', ratio: 1, rasterStep: 1, themeEpoch: 1, forcedColours: true, canEdit: true };
    const content: FaceContent = { id: 'T', name: 'Thing', count: '3', selfJoin: false, rows: [{ name: 'title', type: 'string', required: true }], more: null, pencil: true, declared: true };
    createFaceAtlas(() => undefined).face(content, env);
    const fillOf = (text: string): unknown => ctx.named('fillText').find((c) => c.args[0] === text)?.fillStyle;
    expect(fillOf('Thing'), 'the name is not in the primary text colour').toBe('CanvasText');
    expect(fillOf('title'), 'a row name is not in the secondary text colour').toBe('CanvasText');
    expect(fillOf('string'), 'a type is not in the muted colour').toBe('GrayText');
    expect(fillOf('*'), 'the required mark is not in the accent colour').toBe('Highlight');
  });
});

describe('D6: the pencil and the rows are where the face draws them', () => {
  let ctx: Ctx2dRecord;
  let undo: () => void;
  beforeEach(() => { ({ rec: ctx, undo } = install2d()); vi.stubGlobal('Path2D', class { }); });
  afterEach(() => { undo(); vi.unstubAllGlobals(); });

  it('the pencil\'s icon is drawn inside penRectOf, and each row\'s text at a y rowAtY maps back to the row', () => {
    const env: FaceEnv = { language: 'en', ratio: 1, rasterStep: 1, themeEpoch: 1, forcedColours: false, canEdit: true };
    const rows = ['first', 'second', 'third'];
    createFaceAtlas(() => undefined).face({ id: 'T', name: 'Thing', count: '3', selfJoin: false, rows, more: null, pencil: true, declared: true }, env);
    const pen = penRectOf(), icon = 12;
    expect(pen, 'the pencil is not the square the face\'s right padding leaves').toEqual({ x: BOX_W - 12 - PEN_SIZE, y: (HEAD_H - PEN_SIZE) / 2, w: PEN_SIZE, h: PEN_SIZE });
    const translates = ctx.named('translate').map((c) => [c.args[0], c.args[1]]);
    expect(translates, 'the pencil\'s icon is not drawn at the middle of its rectangle').toContainEqual([pen.x + pen.w / 2 - icon / 2, pen.y + pen.h / 2 - icon / 2]);
    rows.forEach((row, i) => {
      const y = ctx.named('fillText').find((c) => c.args[0] === row)!.args[2] as number;
      expect(rowAtY(y), `${row}: the row at its text's y is not its own`).toBe(i);
      expect(y, `${row}: its text is not inside its row`).toBeGreaterThan(HEAD_H + BODY_PAD_TOP + i * ROW_H);
    });
  });
});

describe('D7: one grow rule', () => {
  it('a list that holds the need is returned as it is; a short one is doubled at least, keeping its numbers', () => {
    const a = new Float32Array([1, 2, 3]);
    expect(grown(a, 3, (n) => new Float32Array(n))).toBe(a);
    const b = grown(a, 4, (n) => new Float32Array(n));
    expect([b.length, [...b.subarray(0, 3)]]).toEqual([6, [1, 2, 3]]);
    const c = grown(new Uint8Array([9]), 50, (n) => new Uint8Array(n));
    expect([c.length, c[0]]).toEqual([50, 9]);
  });
});

describe('D8: the frame writer and screenOf project one point to one place', () => {
  it('a scene point lands at the same screen x, y and depth by both', () => {
    const cam: Camera = { turn: 20, tilt: 10, zoom: 1.3, px: 12, py: -7, fly: 30, fx: 5, fy: -3 };
    const view = { width: 1280, height: 760 }, w = new FrameWriter(), f = createSceneFrame();
    w.begin(f, cam, view);
    for (const p of [[100, -50, 80], [-300, 40, -120], [0, 0, 0]] as Vec3[]) {
      expect(w.project(p)).toBe(true);
      const s = screenOf(p, cam, view);
      expect([w.at[0], w.at[1]], 'the frame writer put a point somewhere else than screenOf').toEqual([s.x, s.y]);
      expect(w.at[2], 'the frame writer\'s depth is not the distance DIST / s').toBeCloseTo(DIST / s.s, 9);
    }
  });
});
