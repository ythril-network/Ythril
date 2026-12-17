/**
 * The face atlas under its byte budget (Q-1118 review 1, R1): a face placed earlier in a frame is never given to another face in that frame.
 *
 * Each case is a rule:
 * - with more faces asked for in one frame than the pages hold, no two faces of that frame share a place, and a face that does not fit is
 *   answered null (the scene draws the box's plain fill), never another face's cell;
 * - a face placed earlier in the frame keeps its slot and is not drawn again by a later ask of the same frame;
 * - the next frame may give the cells of faces nobody asked for in it to faces that were not placed.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { install2d, type Ctx2dRecord } from '../../../../core/graph-cloud/fake-2d.fixture';
import { createFaceAtlas, type FaceContent, type FaceEnv, type FaceSlot } from './face-texture';

const ENV: FaceEnv = { language: 'en', ratio: 1, rasterStep: 1, themeEpoch: 1, forcedColours: false, canEdit: true };
const SIDE = 256;
/** One page of 256 px and faces of 100 x 40 px: 2 faces to a shelf, 5 shelves, so 10 faces to the page. */
const content = (id: string): FaceContent => ({ id, name: id, count: '1', selfJoin: false, rows: [], more: null, pencil: false, declared: true, width: 100, height: 40 });
const place = (s: FaceSlot): string => `${s.page}:${s.x}:${s.y}`;

let ctx: Ctx2dRecord;
let undo: () => void;
beforeEach(() => { ({ rec: ctx, undo } = install2d()); });
afterEach(() => undo());

describe('face-texture: a full page never gives one frame\'s face to another (R1)', () => {
  it('faces asked in one frame beyond what the page holds: no shared place, the ones that do not fit are null, the placed keep their slot', () => {
    const atlas = createFaceAtlas(() => undefined, { maxTextureSize: SIDE, budgetBytes: SIDE * SIDE * 4 });
    atlas.frame();
    const ids = Array.from({ length: 14 }, (_, i) => `box${i}`);
    const got = new Map<string, FaceSlot | null>(ids.map((id) => [id, atlas.face(content(id), ENV) as FaceSlot | null]));
    const placed = [...got].filter((e): e is [string, FaceSlot] => e[1] !== null);
    expect(new Set(placed.map(([, s]) => place(s))).size, 'two faces asked in one frame were given the same place in the page').toBe(placed.length);
    expect(placed.length, 'a page that holds ten of these faces placed none').toBeGreaterThan(0);
    expect(placed.length, 'no face was answered null though the page cannot hold them all').toBeLessThan(ids.length);
    const drawnBefore = ctx.texts().length;
    for (const [id, slot] of placed) expect(atlas.face(content(id), ENV), `${id}: a face placed earlier in the frame lost its slot`).toBe(slot);
    expect(ctx.texts().length, 'a face placed earlier in the frame was drawn again in the same frame').toBe(drawnBefore);
  });

  it('the next frame gives the cells of faces nobody asked for to faces that did not fit', () => {
    const atlas = createFaceAtlas(() => undefined, { maxTextureSize: SIDE, budgetBytes: SIDE * SIDE * 4 });
    atlas.frame();
    for (let i = 0; i < 14; i++) atlas.face(content(`box${i}`), ENV);
    atlas.frame();
    const next = Array.from({ length: 3 }, (_, i) => atlas.face(content(`next${i}`), ENV) as FaceSlot | null);
    expect(next.map((s) => s !== null), 'faces asked in a new frame found no cell although the last frame\'s faces are not asked for again').toEqual([true, true, true]);
    expect(new Set(next.map((s) => place(s!))).size, 'two faces of the new frame share a place').toBe(3);
  });
});
