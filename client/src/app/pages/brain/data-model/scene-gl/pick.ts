/**
 * The Data model scene's pick (Q-1118, D4 and V4): which box or line the pointer is on, by the shared screen pick (core/webgl2/screen-pick.ts)
 * over the quads and segments the painter drew in the current frame. It only translates: the pointer to the centre of its device pixel (where
 * the GPU samples, so the pick and the picture agree at a fractional device pixel ratio), and the pick's owner numbers to the scene's type ids
 * and line keys. Every rule of what wins lives in the screen pick.
 *
 * What it prevents: an id taken from anything but the drawn frame (the test hook or the face texture, V4): the frame carries its own id lists,
 * written by the painter with the buffers it drew from. The owner numbers are indexes into those lists, so the pick's "lower id" tie break is
 * the lists' order; the painter writes them in a stable order (the scene's own order of boxes and lines), so a tie goes the same way each frame.
 */
import { PICK_BOX, PICK_LINE, createPickOut, pickScreen, type PickOut, type PickQuads, type PickSegments } from '../../../../core/webgl2/screen-pick';

/** What the pointer is on: a box by its type id, or a line by its key. */
export type SceneTarget = { readonly kind: 'box'; readonly id: string } | { readonly kind: 'line'; readonly key: string };

/** One drawn frame as the pick reads it: the screen pick's buffers, and the id of each owner number. */
export interface ScenePickFrame {
  readonly quads: PickQuads;
  readonly segments: PickSegments;
  /** `quads.owner[i]` indexes this list. */
  readonly boxIds: readonly string[];
  /** `segments.owner[i]` indexes this list. */
  readonly lineKeys: readonly string[];
}

/** The lines a pick keeps in its ties unless the caller says: the winner and the lines tied with it. */
const DEFAULT_MAX_TIES = 16;

/** The pick of one scene: it keeps its out-buffer, so a pointer move makes no buffer. */
export class ScenePick {
  private readonly out: PickOut;
  private frame: ScenePickFrame | null = null;

  constructor(maxTies = DEFAULT_MAX_TIES) {
    this.out = createPickOut(maxTies);
  }

  /** The target at (x, y), CSS px from the canvas's top left, in `frame` drawn at device pixel `ratio`; null where nothing is in reach. */
  at(frame: ScenePickFrame, x: number, y: number, ratio: number): SceneTarget | null {
    const k = ratio > 0 ? ratio : 1;
    const r = pickScreen(frame.quads, frame.segments, (Math.floor(x * k) + 0.5) / k, (Math.floor(y * k) + 0.5) / k, this.out);
    this.frame = frame;
    if (r.kind === PICK_BOX) { const id = frame.boxIds[r.id]; return id === undefined ? null : { kind: 'box', id }; }
    if (r.kind === PICK_LINE) { const key = frame.lineKeys[r.id]; return key === undefined ? null : { kind: 'line', key }; }
    return null;
  }

  /** The keys of the lines tied with the last line pick, winner first (none after a box or no pick); written into `into`, which is answered. */
  tiedKeys(into: string[]): string[] {
    into.length = 0;
    const out = this.out, frame = this.frame;
    if (!frame || out.kind !== PICK_LINE) return into;
    for (let i = 0; i < out.tieCount; i++) {
      const key = frame.lineKeys[out.ties[i]];
      if (key !== undefined) into.push(key);
    }
    return into;
  }
}
