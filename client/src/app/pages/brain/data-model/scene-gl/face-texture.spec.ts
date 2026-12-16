/**
 * The box faces' texture atlas (Q-1118, D3 as amended by V3): each box's face (name, count, self-join mark, rows, more, pencil) is drawn by a 2D
 * canvas into an atlas page, keyed by what it shows and what it is shown under, and drawn again only when one of those changes.
 *
 * Each case is a rule of the design:
 * - a face asked twice under the same state is drawn once (the control every trigger below is measured against);
 * - each redraw trigger draws the face again: the fonts finishing loading (document.fonts loadingdone; Inter swaps in late), a device-pixel-ratio
 *   change caught by a resolution matchMedia listener (no resize comes with it), the theme epoch, forced colours, canEdit (the pencil) and the
 *   language;
 * - the two listeners are removed by dispose;
 * - a browser that gives no 2D context raises WebGl2UnavailableError, so the scene shows its unavailable state instead of blank boxes;
 * - a type named __proto__ (or constructor) draws, and is cached like any other (V3: per-box maps are Map or Set, never object literals).
 *
 * Signatures (chosen here; the plan names the module and its key, not its calls):
 *   createFaceAtlas(onStale: () => void): FaceAtlas -> { face(content: FaceContent, env: FaceEnv): FaceSlot, dispose(): void }
 *   FaceContent { id, name, count, selfJoin, rows, more, pencil, declared }
 *   FaceEnv { language, ratio, rasterStep, themeEpoch, forcedColours, canEdit }
 * `onStale` asks the scene for a frame when a listener has made faces stale.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { install2d, type Ctx2dRecord } from '../../../../core/graph-cloud/fake-2d.fixture';
import { WebGl2UnavailableError } from '../../../../core/graph-cloud/renderer';
import type { createFaceAtlas as CreateFaceAtlas, FaceContent, FaceEnv } from './face-texture';

const NAME = 'Phase';
const content = (id = NAME, name = id): FaceContent => ({ id, name, count: '17', selfJoin: false, rows: ['title', 'status'], more: null, pencil: true, declared: true }) as FaceContent;
const ENV: FaceEnv = { language: 'en', ratio: 1, rasterStep: 1, themeEpoch: 1, forcedColours: false, canEdit: true } as FaceEnv;

/** The resolution listeners the atlas added, and the document's font set as an event target. */
let mediaListeners: Map<string, Set<(e: unknown) => void>>;
let fonts: EventTarget;
let ctx: Ctx2dRecord;
const undo: (() => void)[] = [];

async function atlas(onStale: () => void = () => undefined) {
  // imported per case through a computed name (vite resolves a literal one when it collects the file), so the file collects and each case fails
  // while the module does not exist yet
  const name = './face-texture';
  const { createFaceAtlas } = (await import(/* @vite-ignore */ name)) as { createFaceAtlas: typeof CreateFaceAtlas };
  return createFaceAtlas(onStale);
}

beforeEach(() => {
  const { rec, undo: off } = install2d();
  ctx = rec;
  undo.push(off);
  mediaListeners = new Map();
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false, media: query,
    addEventListener: (_t: string, l: (e: unknown) => void) => { const s = mediaListeners.get(query) ?? new Set(); s.add(l); mediaListeners.set(query, s); },
    removeEventListener: (_t: string, l: (e: unknown) => void) => { mediaListeners.get(query)?.delete(l); },
  }));
  fonts = new EventTarget();
  Object.defineProperty(document, 'fonts', { configurable: true, get: () => fonts });
});
afterEach(() => {
  while (undo.length) undo.pop()!();
  vi.unstubAllGlobals();
  delete (document as unknown as Record<string, unknown>)['fonts'];
});

const resolutionListeners = (): ((e: unknown) => void)[] => [...mediaListeners].filter(([q]) => /resolution/.test(q)).flatMap(([, s]) => [...s]);

describe('face-texture: drawn once per state (D3, V3)', () => {
  it('a face asked twice under the same state is drawn once', async () => {
    const a = await atlas();
    a.face(content(), ENV);
    a.face(content(), ENV);
    expect(ctx.drawsOf(NAME), 'the face was not drawn exactly once for one state').toBe(1);
  });
});

describe('face-texture: each redraw trigger draws the face again (D3, V3)', () => {
  const envChanges: [string, Partial<FaceEnv>][] = [
    ['the theme epoch', { themeEpoch: 2 }],
    ['forced colours', { forcedColours: true }],
    ['canEdit', { canEdit: false }],
    ['the language', { language: 'de' }],
  ];
  for (const [what, change] of envChanges) {
    it(`a change of ${what} draws the face again`, async () => {
      const a = await atlas();
      a.face(content(), ENV);
      a.face(content(), ENV);
      a.face(content(), { ...ENV, ...change } as FaceEnv);
      expect(ctx.drawsOf(NAME), `a change of ${what} did not draw the face again`).toBe(2);
    });
  }

  it('the fonts finishing loading (document.fonts loadingdone) make the faces stale: the scene is asked for a frame and the face is drawn again', async () => {
    const stale = vi.fn();
    const a = await atlas(stale);
    a.face(content(), ENV);
    fonts.dispatchEvent(new Event('loadingdone'));
    expect(stale, 'fonts loadingdone asked the scene for no frame').toHaveBeenCalled();
    a.face(content(), ENV);
    expect(ctx.drawsOf(NAME), 'the face was not drawn again in the loaded font').toBe(2);
  });

  it('a device-pixel-ratio change with no resize (a resolution matchMedia listener) makes the faces stale and draws them again', async () => {
    const stale = vi.fn();
    const a = await atlas(stale);
    a.face(content(), ENV);
    const listeners = resolutionListeners();
    expect(listeners.length, 'the atlas does not listen for a device-pixel-ratio change (a resolution media query)').toBeGreaterThan(0);
    listeners.forEach((l) => l({ matches: false }));
    expect(stale, 'a ratio change asked the scene for no frame').toHaveBeenCalled();
    a.face(content(), ENV);
    expect(ctx.drawsOf(NAME), 'the face was not drawn again at the new ratio').toBe(2);
  });

  it('dispose removes the fonts and the resolution listeners', async () => {
    const stale = vi.fn();
    const a = await atlas(stale);
    a.face(content(), ENV);
    const listeners = resolutionListeners();
    expect(listeners.length, 'the atlas does not listen for a device-pixel-ratio change').toBeGreaterThan(0);
    a.dispose();
    expect(resolutionListeners(), 'the resolution listener outlived dispose').toEqual([]);
    fonts.dispatchEvent(new Event('loadingdone'));
    expect(stale, 'the fonts listener outlived dispose').not.toHaveBeenCalled();
  });
});

describe('face-texture: no 2D context, and names that are object keys (V3)', () => {
  it('a browser that gives no 2D context raises WebGl2UnavailableError', async () => {
    ctx.refuse = true;
    let thrown: unknown;
    try { (await atlas()).face(content(), ENV); } catch (e) { thrown = e; }
    expect(thrown, 'no 2D context was not refused with WebGl2UnavailableError').toBeInstanceOf(WebGl2UnavailableError);
  });

  it('a type named __proto__ draws, is cached like any other, and pollutes nothing', async () => {
    const a = await atlas();
    a.face(content('__proto__'), ENV);
    a.face(content('constructor'), ENV);
    a.face(content('__proto__'), ENV);
    expect(ctx.drawsOf('__proto__'), 'a type named __proto__ was not drawn once').toBe(1);
    expect(ctx.drawsOf('constructor'), 'a type named constructor was not drawn once').toBe(1);
    expect(Object.keys(Object.prototype), 'drawing a face wrote onto Object.prototype').toEqual([]);
  });
});
