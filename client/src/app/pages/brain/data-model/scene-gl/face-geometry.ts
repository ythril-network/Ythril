/**
 * Where things stand on a box's face (Q-1118): the pencil's square and the row a face's y is on. The face atlas draws a face by these measures and
 * the scene's pointer reads the same ones, so a pencil is where it is drawn.
 *
 * What it prevents: the scene's main chunk carrying the face atlas's raster code only for two measures; the atlas (face-texture.ts) loads with the
 * painter as a lazy chunk (scene-gl-modules.ts) and re-exports these.
 */
import { BODY_PAD_TOP, BOX_W, HEAD_H, ROW_H } from '../look-defaults';
import { HALF } from '../vec3';

/** The size a box's name is written at on its face, CSS px at the face's own scale: the hook reports a name's height on the screen from it. */
export const NAME_FONT_PX = 13;
/** The face's right padding (the head's), CSS px. */
export const FACE_PAD_RIGHT = 12;
/** The pencil's square and its distance from the face's right edge (the head's right padding). */
export const PEN_SIZE = 20, PEN_RIGHT = FACE_PAD_RIGHT;
/** The pencil's rectangle on a face of `width`, in the face's own px: where the atlas draws it and where the scene's pointer reads it. */
export const penRectOf = (width: number = BOX_W): { x: number; y: number; w: number; h: number } =>
  ({ x: width - PEN_RIGHT - PEN_SIZE, y: (HEAD_H - PEN_SIZE) * HALF, w: PEN_SIZE, h: PEN_SIZE });
/** The row a face's own y is on (0 first; under 0 above the first row, and past the last row's count where there is none): rows start where the atlas puts the first. */
export const rowAtY = (y: number): number => Math.floor((y - HEAD_H - BODY_PAD_TOP) / ROW_H);
