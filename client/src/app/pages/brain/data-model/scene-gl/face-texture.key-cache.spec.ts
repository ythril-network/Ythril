/**
 * A face's content part of the atlas key is made once per content object (Q-1118 pre-ship lens, L-P1). The atlas asks "is this face drawn as it is
 * now?" for every box in the view in every frame, and the answer used to start with `JSON.stringify` of the box's rows, so a still frame of a
 * large model stringified every row of every box in the view for nothing. The scene keeps one content object per box until its words or its pencil
 * right change (`faceContents`), so the part of the key made from it is kept by that object; only the environment and the scale are joined to it
 * each frame.
 *
 * - a face asked again with the same content object stringifies its rows no more;
 * - a new content object that says the same thing is the same face (drawn once), and one that says another thing is drawn again;
 * - a change of the environment still draws the face again.
 *
 * What it prevents: per-frame work, and garbage, that grows with the rows of the model and is spent when nothing changed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { install2d, type Ctx2dRecord } from '../../../../core/graph-cloud/fake-2d.fixture';
import { createFaceAtlas, type FaceContent, type FaceEnv } from './face-texture';

const ENV: FaceEnv = { language: 'en', ratio: 1, rasterStep: 1, themeEpoch: 1, forcedColours: false, canEdit: true };
const rows = (): FaceContent['rows'] => [{ name: 'title', type: 'string', required: true, enumMark: null }, { name: 'status', type: 'string', required: false, enumMark: null }];
const content = (id = 'Phase', r = rows()): FaceContent => ({ id, name: id, count: '17', selfJoin: false, rows: r, more: null, pencil: true, declared: true });

let ctx: Ctx2dRecord;
let undo: () => void;
beforeEach(() => { ({ rec: ctx, undo } = install2d()); });
afterEach(() => { undo(); vi.restoreAllMocks(); });

/** How many times `JSON.stringify` is handed a list holding `rows` while `work` runs. */
function stringifiedRows(rowsOf: unknown, work: () => void): number {
  const real = JSON.stringify.bind(JSON);
  let n = 0;
  vi.spyOn(JSON, 'stringify').mockImplementation(((v: unknown, ...rest: never[]) => { if (Array.isArray(v) && v.includes(rowsOf)) n++; return real(v, ...rest); }) as never);
  try { work(); } finally { vi.mocked(JSON.stringify).mockRestore(); }
  return n;
}

describe('the face key (L-P1)', () => {
  it('a face asked again with the same content object stringifies its rows no more', () => {
    const atlas = createFaceAtlas(() => undefined), c = content();
    atlas.face(c, ENV);
    const again = stringifiedRows(c.rows, () => { for (let frame = 0; frame < 5; frame++) { atlas.frame(); atlas.face(c, ENV); } });
    expect(again, 'five still frames stringified the rows again').toBe(0);
    expect(ctx.drawsOf('Phase'), 'the face was drawn again though nothing changed').toBe(1);
  });

  it('a new content object that says the same thing is the same face; one that says another thing is drawn again', () => {
    const atlas = createFaceAtlas(() => undefined);
    atlas.face(content(), ENV);
    atlas.face(content(), ENV);
    expect(ctx.drawsOf('Phase'), 'a new object with the same words drew the face again').toBe(1);
    const other = rows().map((r, i) => (i === 1 ? { name: 'status', type: 'string', required: true, enumMark: null } : r));
    atlas.face(content('Phase', other), ENV);
    expect(ctx.drawsOf('Phase'), 'a row that changed did not draw the face again').toBe(2);
  });

  it('a change of the environment draws the face again, though the content object is the same', () => {
    const atlas = createFaceAtlas(() => undefined), c = content();
    atlas.face(c, ENV);
    atlas.face(c, { ...ENV, themeEpoch: 2 });
    atlas.face(c, { ...ENV, rasterStep: 2 });
    expect(ctx.drawsOf('Phase'), 'a changed theme and a changed scale were not drawn again').toBe(3);
  });
});
